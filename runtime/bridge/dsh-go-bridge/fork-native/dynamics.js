// 3D 空间动态解算器（零依赖、确定性、引擎与前端共用同一份）。
//
// 用户要的「身体固定，但头发 / 布料随身体转动晃动」在这里真跑物理：
//   * 固定步长 Verlet 积分（1/60s，最多 4 子步），不用 requestAnimationFrame 的
//     帧长直接积分 —— 30/60/144Hz 下结果一致，长帧不会把布料炸开；
//   * 发束链 + 布料网格各自有结构 / 剪切 / 弯曲约束，迭代松弛；
//   * 身体转动的角速度 ω 转成切向惯性力，锚点跟着头骨走，自由节点滞后甩动；
//   * 风、重力、阻尼、球形碰撞（头 / 躯干）全部进解算；
//   * 参数由 tools.js 的 ai-hair / ai-cloth / ai-physics / u-view / u-output 给出，
//     AI 只调参数，不需要写代码；每次调参都会进对话事件流让用户实时看到。
//
// 方法参考：three.js webgpu_compute_cloth 的 Verlet、@tunakite03/oxygen 的
// VerletWorld（固定步长 + 约束松弛）、VRM spring-bone 的骨骼驱动弹簧。
// 不引入 Rapier / Cannon / Ammo 等 WASM 或 CDN 依赖：本机同源、离线可跑。

const FD_HAIR = 8;        // 发束数
const FD_HAIR_N = 7;      // 每束节点数
const FD_CLOTH_W = 8;     // 布料网格宽
const FD_CLOTH_H = 6;     // 布料网格高
const FD_DT = 1 / 60;
const FD_ITER = 10;       // 约束松弛迭代

function fdAvg(_obj, vals, fallback) {
  // vals 已经是取出来的数值数组（见 pick），不能再拿它当键回查对象。
  const nums = (vals ?? []).map(Number).filter(Number.isFinite);
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : fallback;
}

/** 从工具状态读出真实物理参数（AI 端 1735 项 / 用户端开关都落到这里）。 */
export function fdParamsFromTools(ts = {}) {
  const hair = ts['ai-hair'] ?? {};
  const cloth = ts['ai-cloth'] ?? {};
  const phys = ts['ai-physics'] ?? {};
  const view = ts['u-view'] ?? {};
  const out = ts['u-output'] ?? {};
  const hairKeys = Object.keys(hair);
  const clothKeys = Object.keys(cloth);
  const pick = (o, keys, suffix) => keys.filter(k => k.endsWith(suffix)).map(k => o[k]);
  return {
    enabled: view.dynamics !== false,
    amp: Math.max(0, Number(view.motionAmp ?? 60)) / 100,
    action: out.action ?? 'idle',
    hairGravity: fdAvg(hair, pick(hair, hairKeys, '_gravity'), 100) / 100,
    hairWind: fdAvg(hair, pick(hair, hairKeys, '_wind'), 25) / 100,
    hairCurl: fdAvg(hair, pick(hair, hairKeys, '_curl'), 20) / 100,
    hairLength: fdAvg(hair, pick(hair, hairKeys, '_length'), .6),
    clothStiff: fdAvg(cloth, pick(cloth, clothKeys, '_stiff'), 40) / 100,
    clothDamp: fdAvg(cloth, pick(cloth, clothKeys, '_damp'), 30) / 100,
    clothWind: fdAvg(cloth, pick(cloth, clothKeys, '_wind'), 20) / 100,
    clothMass: fdAvg(cloth, pick(cloth, clothKeys, '_mass'), 20) / 100,
    selfCollide: clothKeys.filter(k => k.endsWith('_selfCollide')).some(k => cloth[k] === true),
    physDamp: Number(phys['布料体_damp'] ?? 20) / 100,
    bounce: Number(phys['布料体_bounce'] ?? 20) / 100,
  };
}

const fdNode = (x, y, z, pinned = false) => ({ x, y, z, px: x, py: y, pz: z, pinned });

/** 建立发束链 + 布料网格的初始状态；同样的参数必得同样的状态。 */
export function fdCreateState(p = fdParamsFromTools()) {
  const hair = [];
  for (let i = 0; i < FD_HAIR; i++) {
    const a = (i / FD_HAIR) * Math.PI * 2;
    const ax = Math.cos(a) * .18, az = Math.sin(a) * .12;
    const len = Math.max(.15, Math.min(1.2, p.hairLength)) / FD_HAIR_N;
    const chain = [];
    for (let j = 0; j < FD_HAIR_N; j++) {
      chain.push(fdNode(ax, 1.36 - j * len, az - .02, j === 0));
    }
    hair.push({ chain, seg: len, ax, az, phase: i * .77 });
  }
  const cloth = [];
  for (let y = 0; y < FD_CLOTH_H; y++) {
    const row = [];
    for (let x = 0; x < FD_CLOTH_W; x++) {
      const u = x / (FD_CLOTH_W - 1) - .5;
      row.push(fdNode(u * .72, .62 - y * .19, -.08 - y * .01, y === 0));
    }
    cloth.push(row);
  }
  return {
    t: 0, acc: 0, hair, cloth,
    cw: .72 / (FD_CLOTH_W - 1), ch: .19,
    p: { ...p }, omega: 0, lastAngle: 0,
  };
}

function fdForce(st, node, i, wind) {
  const p = st.p, t = st.t;
  // 重力（-Y）
  let ax = 0, ay = -9.8 * (0.5 + p.hairGravity * .5), az = 0;
  // 确定性风场：不用 Math.random，正弦相位由节点序号决定
  const gust = Math.sin(t * 1.7 + i * .91) * .5 + Math.sin(t * .63 + i * 1.7) * .5;
  ax += gust * wind * 6;
  az += Math.cos(t * 1.31 + i * .53) * wind * 3;
  // 身体转动的惯性：ω 越大，自由节点越往转身反方向滞后
  ax += -st.omega * .9 * node.z;
  az += st.omega * .9 * node.x;
  return [ax, ay, az];
}

function fdIntegrate(st, nodes, dt, idxBase, wind) {
  const p = st.p;
  const damp = Math.max(.82, 1 - (p.clothDamp * .35 + p.physDamp * .15) * dt * 6);
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.pinned) { n.px = n.x; n.py = n.y; n.pz = n.z; continue; }
    const [ax, ay, az] = fdForce(st, n, idxBase + i, wind);
    const vx = (n.x - n.px) * damp, vy = (n.y - n.py) * damp, vz = (n.z - n.pz) * damp;
    n.px = n.x; n.py = n.y; n.pz = n.z;
    n.x += vx + ax * dt * dt * 60 * p.amp;
    n.y += vy + ay * dt * dt * 60 * p.amp;
    n.z += vz + az * dt * dt * 60 * p.amp;
  }
}

function fdRelax(a, b, rest, stiffness) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
  const diff = (d - rest) / d * stiffness * .5;
  const mx = dx * diff, my = dy * diff, mz = dz * diff;
  if (!a.pinned) { a.x += mx; a.y += my; a.z += mz; }
  if (!b.pinned) { b.x -= mx; b.y -= my; b.z -= mz; }
}

function fdCollide(n, cx, cy, cz, r, bounce = 0) {
  const dx = n.x - cx, dy = n.y - cy, dz = n.z - cz;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d >= r || d < 1e-6) return;
  const k = r / d;
  n.x = cx + dx * k; n.y = cy + dy * k; n.z = cz + dz * k;
  if (bounce > 0) {
    // Verlet 里 prev 决定速度：反向并衰减，就是一次带弹性的接触。
    n.px = n.x - (n.px - n.x) * bounce;
    n.py = n.y - (n.py - n.y) * bounce;
    n.pz = n.z - (n.pz - n.z) * bounce;
  }
}

/** 推进一帧。body: { angle, head:[x,y,z], torso:[x,y,z], bob }。 */
export function fdStep(st, dtRaw, body = {}) {
  const p = st.p;
  if (!p.enabled) return st;
  const dt = Math.min(Math.max(dtRaw || FD_DT, 0), 1 / 20);
  // 角速度：身体转动越快，头发/布料甩得越明显；动作预设也会驱动
  const angle = Number(body.angle ?? 0);
  let omega = (angle - st.lastAngle) / Math.max(dt, 1e-3);
  st.lastAngle = angle;
  if (p.action === 'turn') omega += 2.2 * p.amp;
  if (p.action === 'walk') omega += Math.sin(st.t * 4) * .9 * p.amp;
  if (p.action === 'cast') omega += Math.sin(st.t * 2.3) * 1.6 * p.amp;
  st.omega = Math.max(-8, Math.min(8, omega));
  st.t += dt;
  st.acc += dt;
  let steps = 0;
  const head = body.head ?? [0, 1.36, 0];
  const torso = body.torso ?? [0, .5, 0];
  while (st.acc >= FD_DT && steps < 4) {
    st.acc -= FD_DT; steps++;
    // 发束：锚点绑头骨，随身体一起转
    for (const s of st.hair) {
      const c = Math.cos(angle), si = Math.sin(angle);
      const ax = s.ax * c - s.az * si, az = s.ax * si + s.az * c;
      s.chain[0].x = head[0] + ax; s.chain[0].y = head[1]; s.chain[0].z = head[2] + az;
      s.chain[0].px = s.chain[0].x; s.chain[0].py = s.chain[0].y; s.chain[0].pz = s.chain[0].z;
      fdIntegrate(st, s.chain, FD_DT, s.phase * 10, p.hairWind);
      for (let it = 0; it < FD_ITER; it++) {
        for (let j = 0; j < s.chain.length - 1; j++)
          fdRelax(s.chain[j], s.chain[j + 1], s.seg, .55 + p.hairCurl * .35);
        for (let j = 1; j < s.chain.length - 1; j++)
          fdRelax(s.chain[j - 1], s.chain[j + 1], s.seg * 1.8, .12 + p.hairCurl * .5);
        for (let j = 1; j < s.chain.length; j++) {
          fdCollide(s.chain[j], head[0], head[1], head[2], .22, p.bounce);
          fdCollide(s.chain[j], torso[0], torso[1], torso[2], .3, p.bounce);
        }
      }
    }
    // 布料：顶排固定，网格约束松弛
    const flat = st.cloth.flat();
    fdIntegrate(st, flat, FD_DT, 200, p.clothWind);
    for (let it = 0; it < FD_ITER; it++) {
      for (let y = 0; y < FD_CLOTH_H; y++) for (let x = 0; x < FD_CLOTH_W; x++) {
        const n = st.cloth[y][x];
        if (x + 1 < FD_CLOTH_W) fdRelax(n, st.cloth[y][x + 1], st.cw, .35 + p.clothStiff * .5);
        if (y + 1 < FD_CLOTH_H) fdRelax(n, st.cloth[y + 1][x], st.ch, .35 + p.clothStiff * .5);
        if (x + 1 < FD_CLOTH_W && y + 1 < FD_CLOTH_H)
          fdRelax(n, st.cloth[y + 1][x + 1], Math.hypot(st.cw, st.ch), .12 + p.clothStiff * .25);
      }
      for (let y = 1; y < FD_CLOTH_H; y++) for (let x = 0; x < FD_CLOTH_W; x++) {
        const n = st.cloth[y][x];
        fdCollide(n, torso[0], torso[1], torso[2], .3 + p.clothMass * .05, p.bounce);
        // 自碰撞：隔一个节点的同层顶点太近时推开，避免布料自己穿自己。
        if (p.selfCollide && x + 2 < FD_CLOTH_W)
          fdRelax(n, st.cloth[y][x + 2], st.cw * 1.1, .18);
      }
    }
  }
  return st;
}

/** 给渲染层用的只读采样。 */
export function fdHair(st) { return st.hair.map(s => s.chain.map(n => [n.x, n.y, n.z])); }
export function fdCloth(st) { return st.cloth.map(row => row.map(n => [n.x, n.y, n.z])); }
export function fdStats(st) {
  const free = st.hair.flatMap(s => s.chain).filter(n => !n.pinned).length +
               st.cloth.flat().filter(n => !n.pinned).length;
  return { t: Number(st.t.toFixed(2)), omega: Number(st.omega.toFixed(3)),
           freeNodes: free, hair: st.hair.length, cloth: `${FD_CLOTH_W}×${FD_CLOTH_H}`,
           enabled: st.p.enabled, action: st.p.action, amp: st.p.amp };
}

/** 确定性自检：同参数同输入跑两次，末态逐位一致。 */
export function fdDeterminismCheck(p) {
  const run = () => {
    const st = fdCreateState(p);
    for (let i = 0; i < 40; i++) fdStep(st, FD_DT, { angle: i * .05, head: [0, 1.36, 0], torso: [0, .5, 0] });
    return fdHair(st).flat().flat();
  };
  const a = run(), b = run();
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export { FD_HAIR, FD_HAIR_N, FD_CLOTH_W, FD_CLOTH_H, FD_DT };
