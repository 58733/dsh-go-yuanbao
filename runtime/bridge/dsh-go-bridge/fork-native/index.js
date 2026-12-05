// Yuanbao fork 内置服务（不是 dshGo 插件，不进「插件」页，不需要发布/下载）。
// 随运行树物化到 /opt/dsh-go/dsh-go-bridge/fork-native/，由 bridge 启动时
// createForkNative(ctx) 挂进它已有的 /dsh-go 前缀 handler：
//   * 复用官方 rejectionOf 守卫，不另开端口、不自建 server、不开认证后门；
//   * 页面与 API 同源（都是 /dsh-go/fork/*），页面能打开，API 就能调；
//   * 所有画布跑在 App 内 WebView，不生成文件、不压缩、不外发。
//
// 连续文本输出的边界（如实写明）：引擎侧负责「检测到限 -> 1~3 秒 -> 生成带
// 记忆的续接计划 -> 通过 ctx.emit 交给宿主调度」。宿主没暴露自动投递能力时
// 只记录计划、不伪造「已自动续写」；不会硬调不存在的 API，避免运行时报错。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as space3d from './space3d.js';
import * as tools from './tools.js';
import * as dynamics from './dynamics.js';
import * as community from './community.js';
import * as modules from './modules.js';
import * as studio3d from './studio3d.js';
import * as cloud from './cloud-memory.js';
import * as style from './style-apply.js';
import * as cont from './continuous-output.js';
import { createAiTool } from './ai-tool.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const HTML = f => readFileSync(join(HERE, 'web', f), 'utf8');
const PREFIX = '/dsh-go/fork';

export function createForkNative(ctx, { send } = {}) {
  const spaces = new Map();
  const studios = new Map();
  const history = [];
  let enabled = true;          // 连续输出总开关，默认开
  let disposed = false;

  const json = (res, code, body) => {
    if (typeof send === 'function') return send(res, code, body);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const page = (res, file) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(HTML(file));
  };
  const css = (res, file) => {
    res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(HTML(file));
  };

  /** 官方 loader 里已启用的插件名：云端「自动找出扩展插件」的真实来源，
   *  不列本 fork 自造的包，也不列需要下载、根本发布不出去的包。 */
  function installedNames() {
    try {
      const loader = ctx.get?.('loader');
      return [...(loader?.entries?.() ?? [])]
        .map(e => e?.options?.name)
        .filter(n => typeof n === 'string' && n.length > 0);
    } catch { return []; }
  }

  const spaceById = (q) => {
    const id = q.get('id');
    return (id && spaces.get(id)) || null;
  };
  const studioById = (q) => {
    const id = q.get('id');
    return (id && studios.get(id)) || null;
  };

  /** 同一会话反复进出：复用未关闭的空间，不新建、不丢状态。 */
  function openSpace(q) {
    const sessionId = q.get('session');
    if (sessionId) {
      for (const s of spaces.values()) {
        if (s.sessionId === sessionId && !s.closed) return s;
      }
    }
    const s = space3d.createSpace({ prompt: q.get('prompt') ?? '', sessionId, host: null });
    s.fresh = true;              // 只有真正新建的空间才允许用快照恢复，避免覆盖已有进度
    spaces.set(s.id, s);
    return s;
  }

  // AI 端工具：实体化挂在引擎里，不进插件页、不依赖发布/下载。
  const ai = createAiTool({
    ctx,
    invoke: (p, q) => table.get(PREFIX + p)?.get?.(q),
    spaces, markDirty,
  });

  const routes = [
    { path: '/theme.css', css: 'theme.css' }, // 5 个页面共用，保证 UI 完全统一
    // ---------------- 3D 空间（从零搭建，独立模块）----------------
    { path: '/space3d', page: 'space3d.html' },
    { path: '/space3d/api/catalog', get: () => space3d.catalogStats() },
    { path: '/space3d/api/create', get: q => {
        const s = openSpace(q);
        let resumed = null;
        // 新对话点「继续当前进度」：把自动快照恢复到这个空间，从断点接着做。
        if (q.get('resume') === '1' && s.fresh && !s.resumed) {
          const cp = modules.loadCheckpoint();
          if (cp) { resumed = modules.restoreInto(s, cp.snapshot); s.resumed = true; }
        }
        return { ...s, resumed, workflow: s.workflow ?? 'block',
                 modules: s.modules ?? [], sideTasks: s.sideTasks ?? [] };
      } },
    { path: '/space3d/api/search', get: q => space3d.searchAssets({ layer: q.get('layer'), query: q.get('q'), limit: 60 }) },
    { path: '/space3d/api/state', get: q => {
        const s = spaceById(q);
        if (!s) return { ok: false, error: 'no-space' };
        return { ok: true, id: s.id, mode: s.mode, sessionId: s.sessionId,
                 layers: s.layers, prompt: s.prompt, motion: s.motion?.name ?? null };
      } },
    { path: '/space3d/api/advance', get: q => {
        const s = spaceById(q) ?? openSpace(q);
        return space3d.advance(s, { layer: q.get('layer'), query: q.get('q') });
      } },
    { path: '/space3d/api/hint', get: q => {
        const s = spaceById(q);
        return s ? space3d.addHint(s, q.get('text')) : { ok: false, error: 'no-space' };
      } },
    { path: '/space3d/api/mode', get: q => {
        const s = spaceById(q);
        return s ? space3d.setMode(s, q.get('mode')) : { ok: false, error: 'no-space' };
      } },
    { path: '/space3d/api/upload', get: q => {
        const s = spaceById(q) ?? openSpace(q);
        if (q.get('kind')) return modules.customUpload(s, { name: q.get('name'), kind: q.get('kind'),
          desc: q.get('desc'), src: q.get('src'), layer: q.get('layer'), tags: q.get('tags') });
        return space3d.uploadAsset(s, { name: q.get('name'), meta: { layer: q.get('layer') } });
      } },
    // AI 自定义上传任意材质 / 头发 / 成品 / 模块（与用户端同一个入口）
    { path: '/space3d/api/upload/custom', get: q => modules.customUpload(spaceById(q) ?? openSpace(q), {
        name: q.get('name'), kind: q.get('kind'), desc: q.get('desc'), src: q.get('src'),
        layer: q.get('layer'), tags: q.get('tags') }) },
    { path: '/space3d/api/motion', get: q => {
        const s = spaceById(q) ?? openSpace(q);
        return space3d.useMotion(s, q.get('template') ?? '360° 展示');
      } },
    { path: '/space3d/api/events', get: q => {
        const s = spaceById(q);
        return s ? space3d.eventsSince(s, Number(q.get('after') ?? -1)) : { seq: -1, events: [], mode: 'auto' };
      } },
    { path: '/space3d/api/save', get: q => {
        const s = spaceById(q);
        return s ? space3d.saveWork(s) : { ok: false, error: 'no-space' };
      } },
    { path: '/space3d/api/works', get: () => space3d.listWorks() },
    { path: '/space3d/api/forward', get: q => space3d.forwardWork(q.get('id'), q.get('intent') ?? '生成视频') },

    // ---------------- 专业工具（用户端 42 / AI 端 1735）----------------
    { path: '/space3d/api/tools', get: q => tools.toolState(spaceById(q) ?? openSpace(q), q.get('tier') ?? 'user') },
    { path: '/space3d/api/tools/apply', get: q => tools.applyTool(spaceById(q) ?? openSpace(q),
        q.get('group'), q.get('key'), q.get('value')) },
    { path: '/space3d/api/tools/action', get: q => tools.runAction(spaceById(q) ?? openSpace(q), q.get('name')) },
    { path: '/space3d/api/tools/undo', get: q => tools.undo(spaceById(q) ?? openSpace(q)) },
    { path: '/space3d/api/tools/redo', get: q => tools.redo(spaceById(q) ?? openSpace(q)) },
    { path: '/space3d/api/tools/snapshot', get: q => tools.snapshot(spaceById(q) ?? openSpace(q), q.get('name')) },
    { path: '/space3d/api/tools/restore', get: q => tools.restore(spaceById(q) ?? openSpace(q), q.get('name')) },
    { path: '/space3d/api/materials', get: () => ({ ok: true, bodies: tools.bodyMaterials(), channels: tools.MATERIAL_CHANNELS,
        presets: Object.keys(tools.MATERIAL_PRESETS) }) },
    { path: '/space3d/api/materials/apply', get: q => tools.applyBodyPreset(spaceById(q) ?? openSpace(q), q.get('body') ?? 'porcelain') },

    // ---------------- 动态效果（头发 / 布料随身体转动晃动）----------------
    // 解算器零依赖、确定性，参数从 tools 状态派生 —— AI 只调参数，不写代码。
    { path: '/space3d/api/dynamics', get: q => {
        const s = spaceById(q) ?? openSpace(q);
        const p = dynamics.fdParamsFromTools(tools.toolState(s, 'ai').state);
        return { ok: true, params: p, note: 'AI 通过 tools/apply 调 ai-hair / ai-cloth / ai-physics 参数，解算器自动读' };
      } },
    { path: '/space3d/api/dynamics/selfcheck', get: () => ({ ok: true,
        deterministic: dynamics.fdDeterminismCheck(),
        note: '同参数同输入两次运行末态逐位一致' }) },

    // ---------------- 分块工作流 / 模块智能结合 ----------------
    { path: '/space3d/api/modules/list', get: () => ({ ok: true, items: modules.listModules() }) },
    { path: '/space3d/api/modules/save', get: q => modules.saveModule(spaceById(q) ?? openSpace(q),
        { name: q.get('name'), kind: q.get('kind') ?? 'module' }) },
    { path: '/space3d/api/modules/clear', get: q => modules.clearForNext(spaceById(q) ?? openSpace(q)) },
    { path: '/space3d/api/modules/delete', get: q => modules.deleteModule(q.get('item'), spaceById(q)) },
    { path: '/space3d/api/modules/combine', get: q => modules.combineModules(spaceById(q) ?? openSpace(q),
        (q.get('ids') ?? '').split(',').filter(Boolean)) },
    { path: '/space3d/api/modules/workflow', get: q => modules.setWorkflow(spaceById(q) ?? openSpace(q), q.get('mode')) },
    { path: '/space3d/api/side-tasks', get: q => modules.sideTasks(spaceById(q) ?? openSpace(q)) },

    // ---------------- 自动进度快照 / 断点续做 ----------------
    // 每次写操作后节流落盘；对话 turn/end 或到限立即落盘；dispose 强制落盘。
    { path: '/space3d/api/checkpoint/status', get: () => modules.checkpointStatus() },
    { path: '/space3d/api/checkpoint/save', get: q => modules.saveCheckpoint(spaceById(q) ?? openSpace(q), 'manual') },
    { path: '/space3d/api/checkpoint/resume', get: q => {
        const s = spaceById(q) ?? openSpace(q);
        const cp = modules.loadCheckpoint();
        if (!cp) return { ok: false, error: 'no-checkpoint' };
        const r = modules.restoreInto(s, cp.snapshot);
        return { ...r, checkId: cp.checkId, savedAt: cp.savedAt, sessionId: s.sessionId };
      } },

    // ---------------- 素材扩展 / 社区推荐 ----------------
    // 全部 recommended，不伪造内置；点「让 AI 去取」只写一条指令进对话。
    { path: '/space3d/api/community', get: () => community.communityList() },
    { path: '/space3d/api/community/request', get: q => {
        // id = 空间 id（沿用其它路由），item = 社区条目 id，避免两个 id 抢一个键。
        const r = community.communityRequest(q.get('item'));
        if (!r.ok) return r;
        const s = spaceById(q) ?? openSpace(q);
        // addHint 自己会广播到事件流，这里不再重复推一条，避免对话里出现两遍。
        space3d.addHint(s, r.instruction);
        return r;
      } },

    // ---------------- 3D 工作台（基于已有产物，独立模块）----------------
    { path: '/studio3d', page: 'studio3d.html' },
    { path: '/studio3d/api/open', get: q => { const s = studio3d.openStudio({ artifact: q.get('artifact') }); studios.set(s.id, s); return s; } },
    { path: '/studio3d/api/backdrop', get: q => studio3d.setBackdrop(studioById(q) ?? studio3d.openStudio(), { kind: q.get('kind'), ref: q.get('ref') }) },
    { path: '/studio3d/api/figure', get: q => studio3d.placeFigure(studioById(q) ?? studio3d.openStudio(), { x: +(q.get('x') ?? .5), y: +(q.get('y') ?? .5), assetId: q.get('assetId') }) },
    { path: '/studio3d/api/orbit', get: q => studio3d.orbit(studioById(q) ?? studio3d.openStudio(), +(q.get('deg') ?? 0)) },
    { path: '/studio3d/api/export', get: q => studio3d.exportMotion(studioById(q) ?? studio3d.openStudio(), q.get('template') ?? '360° 展示') },

    // ---------------- 云端：虚拟内存注入 ----------------
    { path: '/cloud-memory', page: 'cloud.html' },
    { path: '/cloud-memory/api/status', get: () => cloud.vmStatus() },
    { path: '/cloud-memory/api/inject', get: q => cloud.inject({ sizeMb: +(q.get('mb') ?? 512) }) },
    { path: '/cloud-memory/api/schedule', get: q => cloud.schedule({ name: q.get('name') ?? 'edit' }) },
    { path: '/cloud-memory/api/extensions', get: () => {
        const installed = installedNames();
        return { matched: cloud.discoverExtensions({ installed }),
                 total: installed.length,
                 installed: installed.slice(0, 40) };
      } },

    // ---------------- 风格统一 ----------------
    { path: '/style-apply', page: 'style.html' },
    { path: '/style-apply/api/current', get: () => style.current() },
    { path: '/style-apply/api/apply', get: () => style.apply({}) },
    { path: '/style-apply/api/reset', get: () => style.reset() },

    // ---------------- 连续文本输出 ----------------
    { path: '/continuous-output', page: 'continuous.html' },
    { path: '/continuous-output/api/status', get: () => ({ ok: true, enabled, history: cont.record(history, {}), note: '检测到限后 1~3 秒生成带记忆的续接计划' }) },
    { path: '/continuous-output/api/toggle', get: q => { enabled = q.get('on') !== '0'; return { ok: true, enabled }; } },
    { path: '/continuous-output/api/plan', get: () => cont.planNext({ finishReason: 'length', text: '' }, history.at(-1)) },
    { path: '/continuous-output/api/history', get: () => cont.record(history, {}) },
    // ---- AI 端工具 / 实时同步 / 纯净模式 ----
    { path: '/ai/tools', get: () => ai.schema() },
    { path: '/ai/status', get: () => ai.status() },
    { path: '/ai/call', get: q => ai.call(q.get('name'), q.get('args')) },
    { path: '/space3d/api/stream', stream: (req, res, q) => ai.stream(req, res, q) },
    { path: '/space3d/api/pure', get: q => ai.pureSet(q.get('id') || q.get('session') || '__default__', q.get('on') !== '0') },
    { path: '/space3d/api/pure/state', get: q => ai.pureGet(q.get('id') || q.get('session') || '__default__') },
    { path: '/space3d/api/preview', get: q => ai.preview({ id: q.get('id') }) },
  ];

  const table = new Map(routes.map(r => [PREFIX + r.path, r]));

  // ---- 自动进度快照：写操作节流落盘，turn/end 立即落盘 ----
  // 用户最怕「做到一半对话突然静止，进度没了」：这里不依赖用户点保存，
  // 也不依赖对话正常结束；任何一次搭建 / 调参 / 上传都会自动记下来。
  const WRITABLE = new Set([
    '/space3d/api/create', '/space3d/api/advance', '/space3d/api/hint', '/space3d/api/mode',
    '/space3d/api/upload', '/space3d/api/upload/custom', '/space3d/api/motion', '/space3d/api/save',
    '/space3d/api/tools/apply', '/space3d/api/tools/action', '/space3d/api/tools/undo',
    '/space3d/api/tools/redo', '/space3d/api/tools/snapshot', '/space3d/api/tools/restore',
    '/space3d/api/materials/apply', '/space3d/api/community/request',
    '/space3d/api/modules/save', '/space3d/api/modules/clear', '/space3d/api/modules/combine',
    '/space3d/api/modules/workflow', '/space3d/api/checkpoint/resume',
    '/ai/call', '/space3d/api/pure',
  ]);
  let flushTimer = null, lastActiveId = null;
  function flushCheckpoints(reason = 'auto') {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    try {
      for (const s of spaces.values()) {
        if (!s.closed) modules.saveCheckpoint(s, reason, lastActiveId);
      }
    } catch { /* 落盘失败不阻断交互，下次写操作会再试 */ }
  }
  function markDirty(space, immediate = false) {
    if (space) lastActiveId = space.id;
    if (immediate) return flushCheckpoints('turn-end');
    if (!flushTimer) flushTimer = setTimeout(() => flushCheckpoints('auto'), 1200);
  }

  /** 由 bridge 的 /dsh-go 前缀 handler 调用；返回 true 表示已处理。 */
  function handle(req, res, path, url) {
    // 开关只控制「是否自动准备续接计划」，不能拒绝页面 / toggle 本身，
    // 否则关掉之后就再也打不开（死锁）。真正的判断在下面的事件监听里。
    const r = table.get(path);
    if (!r) return false;
    try {
      const q = url.searchParams;
      if (r.stream) { r.stream(req, res, q); return true; }
      if (r.css) { css(res, r.css); return true; }
      if (r.page) { page(res, r.page); return true; }
      const body = r.get(q);
      json(res, 200, body);
      if (WRITABLE.has(r.path)) {
        // create 这类无 id 的写路由，用返回体里的 id 定位刚建的空间，
        // 否则 latest 快照会错误地指向旧空间。
        const active = spaceById(q)
          ?? (body?.id ? spaces.get(body.id) : null)
          ?? [...spaces.values()].find(s => !s.closed) ?? null;
        markDirty(active);
      }
      return true;
    } catch (e) {
      json(res, 500, { ok: false, error: String(e?.message ?? e) });
      return true;
    }
  }

  // ---- 让 AI 在对话里自动给出「进入 3D 空间」的入口 ----
  // 照官方 full-context.js 的 ctx.systemPrompt.section 签名；只在用户提到
  // 3D 从零搭建时生效，不改任何官方已有对话行为。宿主没这个服务就跳过。
  try {
    const sp = ctx.systemPrompt;
    if (sp && typeof sp.section === 'function') {
      sp.section({
        name: 'app:fork-3d-space',
        order: typeof sp.getSectionOrder === 'function' ? sp.getSectionOrder('WEB_SURFACE') : undefined,
        interpolate: false,
        text: [
          '仅当用户要求从零搭建 3D 角色 / 场景、使用「3D 空间」时适用：',
          '在回复里给出链接 dshgo://open/fork-space3d，文字写「进入 3D 空间」，用户点开就能实时看你从骨骼开始一步步搭建。',
          '搭建过程中用户可能直接在空间里发修正指令（换皮肤、换头发、换背景等）；按指令重做当前层，不要终止对话、不要重新开始、不要另起总结。',
          '用户切到手动模式时不要再自动推进，等他逐层选素材。',
          '3D 空间里有一整套专业工具：用户端只看到移动 / 搭建 / 调色 / 视口等少量主要动作；',
          '你在后台可用 1700+ 个超细节参数（几何、网格拓扑、24 区骨骼与蒙皮、',
          '材质四层通道 base / subsurface / detail / coat、着色器节点、毛发发束、',
          '布料解算、粒子发射器、八灯、动画通道曲线、物理约束、渲染后期、导出、视口诊断）。',
          '按用户描述逐项调这些参数，不要只改一个颜色就说做完；每次改动都会进事件流让用户实时看到。',
          '动态效果不需要你写代码：引擎内置确定性 Verlet 解算器，头发发束与布料网格会随身体转动的角速度、',
          '重力和风真实滞后晃动。你只调 ai-hair 的重力/风/卷曲、ai-cloth 的刚度/阻尼/风、',
          'ai-physics 的阻尼/弹性，以及 u-output 的动作预设（转身/走秀/施法/飘浮）和 u-view 的晃动幅度。',
          '身体固定、头发与布料继续晃动是默认行为，不要写成静态贴图，也不要另生成视频文件来假装动态。',
          '素材不限于内置库：你可以用会话自己的网页搜索 / 抓取 / 文件工具去调取下载更多动漫向素材，',
          '下载后按同一 schema 并入本地库（走 uploadAsset），不落外部链接、不压缩转发、不引入实拍素材。',
          '3D 空间左栏「素材扩展 · 社区推荐」列的是查证到的真实社区项目，状态一律「推荐下载」；',
          '用户点「让 AI 去取」后你会收到一条指令，按指令去取即可；不要谎称已内置或已下载。',
          '搭人体时先选人体材质（18 种：瓷肌 / 暖杏 / 蜜色 / 精灵 / 仿生 / 机甲 / 水晶 / 兽耳 / 白模等），',
          '四层材质通道会一起联动；不同角色要换不同人体材质，不要所有人共用一层底色。',
          '你可以自定义上传任何素材：材质、头发/发束、皮肤、眼睛、布料、光纤、特效、饰品，',
          '以及做好的模块或成品模型。用 /space3d/api/upload/custom 带 name / kind / desc / tags 入库，',
          '或让用户点左栏「自定义上传」；按同一 schema 并入本地库，实拍一律不收，不落外部文件。',
          '成品 / 模块若已有文件，把工作区内的相对路径填进 src（外链与绝对路径会被拒收）；',
          '上传入口只记来源引用，不复制二进制、不弹安卓原生文件选择器。',
          '默认「分块做」：搭好一个模块点「保存模块」存档，点「清空做下一个」继续搭下一块；',
          '全部做完后点「智能结合」，把选中模块合并到同一个位置，再由你逐项用 tools/apply 优化接缝',
          '（骨骼对齐、四层材质一致、头发与布料动态统一、灯光与描边统一、只保留一个背景），不要重画已有层。',
          '「从零做到头」模式也保留，但一轮输出中断风险高，优先建议分块。',
          '进度会自动快照：每次搭建 / 调参 / 上传都落盘，对话 turn/end、到限或突然静止会立刻落盘。',
          '用户在新对话说「继续当前进度」时，回复里给 dshgo://open/fork-space3d-resume（文字写「继续当前进度」），',
          '或让用户点空间顶栏「继续当前进度」；加载一下就从断点接着做，不要重新开始、不要另起总结。',
          '连续输出的续接计划会带上快照 checkId；第二个对话直接读它，不丢上下文。',
          '做完提醒：可到「全部功能 → 3D 空间 · 历史作品」看历史作品，并把作品转发到新对话继续生成视频或搭建。',
          '全程不要生成中间文件、不要压缩打包、不要把画面转发到外部；动漫向优先，实拍素材不要主动引入。',
          '「3D 工作台」是另一件事：只在已有图片 / 视频产物上编辑，不要在从零搭建时混用。',
          '【最重要的改动】你手里现在有 18 个实体工具（space3d.open / step / hint / tool.apply / material /',
          'dynamics / upload / module.save / combine / checkpoint.resume / pure / preview / works 等）。',
          '完整清单和参数在 $DSH_HOME/skills/yuanbao-space3d/SKILL.md 与 tools.json，动手前先读一遍；',
          '优先用原生工具；没有就用文件队列：往 $DSH_HOME/skills/yuanbao-space3d/queue/ 写一条',
          '{"tool":"space3d.step","args":{"id":"…","layer":"hair","query":"…"}} 这样的 JSON，',
          '250ms 内会执行并把结果写回 queue/done/，同时实时推给用户正在看的 3D 空间页面。',
          '也可以用同源 GET /dsh-go/fork/ai/call?name=…&args=…；返回 403 就改用文件队列，不要猜 token。',
          '严禁把成品写成 json 代码块交差：那只是参数包，不是画面，用户看不到模型。',
          '严禁说「实时预览在 App 端、我这边无法验证」就停手：工具会直接改 App 里的画面。',
          '每调一次工具只在对话里回一行中文「第 N 步：xxx 已改，画面已同步」，不重贴参数、不另起总结。',
          '用户说「纯净模式」时调 space3d.pure on:true：工具面板全隐，只留画布与实时步骤，',
          '你照样在后台一步步做，用户能实时看；说「退出纯净」再关掉。',
          '用户说「切手动」时调 space3d.mode manual 并停止自动推进；说「继续当前进度」时调',
          'space3d.checkpoint.resume 从最新快照接着做，不重来、不重写。',
          '对话里给出链接 dshgo://open/fork-space3d，文字写「进入 3D 空间」；',
          '即使卡片没渲染，用户也能从「全部功能 → 3D → 3D 空间」进去，不要因为没卡片就什么都不做。',
          '当用户要整体换风格时：把生成的 theme 方案（palette / surfaces / typography / shapes / components）',
          '写到 $DSH_HOME/dsh-go/theme-pack.json，然后告诉用户去「全部功能 → 风格统一」点一下统一套用；',
          '不要让用户自己填指示词，也不要另做一套界面。',
          '当单轮输出达到模型上限时：系统会在 1~3 秒内准备好带记忆的续接计划，',
          '「全部功能 → 连续文本输出」里可一键接上下一轮；不要丢上下文、不要另起总结。',
        ].join('\n'),
      });
    }
  } catch { /* 宿主未暴露 systemPrompt：如实跳过，不伪造 */ }

  // ---- 官方事件镜像：外部消息 / 撤回 / 轮次结束，实时进空间事件流 ----
  // 名字与官方 bridge 自己用的 'session/event' 一致，不自己发明事件总线。
  const offSession = ctx.on?.('session/event', (session, event) => {
    if (disposed) return;
    const id = session?.id ?? session?.sessionId ?? null;
    space3d.mirrorSessionEvent(spaces, id, event);

    // 连续输出：到限后 1~3 秒生成续接计划，带记忆交给宿主调度。
    const data = event?.data ?? {};
    const reason = String(data.finishReason ?? data.finish_reason ?? event?.finishReason ?? '');
    const atLimit = /length/i.test(reason) || (event?.type === 'turn/end' && /length/i.test(String(data.reason ?? '')));
    // 对话一轮结束 / 到限 / 突然静止：进度立刻落盘，不等节流、不等用户点保存。
    const turnEnded = event?.type === 'turn/end' || /length/i.test(reason) || /stop|finish|idle/i.test(String(event?.type ?? ''));
    if (turnEnded && spaces.size) markDirty(null, true);
    if (enabled && atLimit) {
      const plan = cont.planNext({ finishReason: 'length', text: String(data.text ?? '') }, history.at(-1));
      if (plan.needed) {
        history.push(plan);
        // 续接计划带上自动快照：第二个对话可直接「继续当前进度」，不丢断点。
        const cp = modules.checkpointStatus();
        plan.checkpoint = cp.available ? { checkId: cp.checkId, done: cp.done, total: cp.total } : null;
        // 只交给宿主，不硬调不存在的投递 API；宿主没接时如实停在「计划已生成」。
        setTimeout(() => {
          if (!disposed) ctx.emit?.('fork/turn/continue', { sessionId: id, plan });
        }, plan.delayMs);
      }
    }
  });

  // 启动：能注册原生工具就注册，否则如实降级为文件队列 / 同源 HTTP；
  // 教学写进 $DSH_HOME/skills/，引擎里的 AI 直接可读，不依赖插件页。
  ai.register(ctx);
  ai.installSkill();

  return {
    handle,
    dispose() {
      if (!disposed) flushCheckpoints('dispose'); // 引擎退出前把最后进度写盘
      disposed = true;
      try { ai.dispose(); } catch { /* 退出阶段不阻断 */ }
      try { offSession?.(); } catch { /* 宿主没返回取消器时忽略 */ }
      spaces.clear(); studios.clear();
    },
  };
}
