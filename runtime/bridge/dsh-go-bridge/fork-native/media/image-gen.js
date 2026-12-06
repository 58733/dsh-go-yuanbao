// 图像生成链路：自动探测真实出图引擎 → 按引擎协议传 LoRA → 实时状态 → 工作区落图。
// 本机 Node 不自算扩散像素：要么连本机 stable-diffusion.cpp sd-server，要么连
// 托管图像服务。没引擎就明确失败，绝不把触发词拼进提示词冒充出图。
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { readConfig, visibleEngines, detectEngines, selectEngine, refsFor,
  buildRequest, execute, ENGINE_DEFS } from './engine.js';

function workspace() {
  const d = process.env.DSH_WORKSPACE || join(process.env.DSH_HOME || '/root/.dsh', 'workspace');
  const g = join(d, 'generated');
  mkdirSync(g, { recursive: true });
  return g;
}
function rid() {
  return 'img-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}
function safeName(n) {
  const b = basename(String(n || ''));
  return /^[A-Za-z0-9._-]+\.(png|jpg|jpeg|webp|gif)$/i.test(b) ? b : null;
}

export function createGenerator({ emit, library }) {
  const jobs = new Map();
  let detection = null;      // 真探测结果；启动时自动跑一次，之后定时刷新
  let probing = null;
  // 引擎清单永远按「当前配置」实时算：只有本机 sd-server 的可达性来自最近一次
  // 真探测。否则启动时那次探测的旧快照会把后来注入的端点/Key 判成不可用。
  const currentEngines = (cfg) => visibleEngines(cfg,
    detection?.sdcpp ? { sdcpp: detection.sdcpp } : null);
  const currentEngine = (cfg) => selectEngine(cfg,
    { engines: currentEngines(cfg) });

  /** 真探测并广播；页面与自检都不用用户点按钮。 */
  function probeEngines() {
    if (probing) return probing;
    const cfg = readConfig();
    probing = detectEngines(cfg).then(d => {
      const changed = !detection || JSON.stringify(d.engines.map(e => [e.id, e.available]))
        !== JSON.stringify(detection.engines.map(e => [e.id, e.available]));
      detection = d;
      probing = null;
      if (changed) emit('engine.changed', { engines: currentEngines(cfg), selected: currentEngine(cfg)?.id ?? null });
      return d;
    }).catch(e => {
      probing = null;
      detection = { ok: false, at: new Date().toISOString(), sdcpp: { ok: false, reason: String(e?.message ?? e), loras: [] },
        engines: visibleEngines(cfg, null) };
      return detection;
    });
    return probing;
  }
  // 不阻塞引擎启动：后台自动探测一次。
  probeEngines();

  function capabilities() {
    const c = readConfig();
    const engine = currentEngine(c);
    const engines = currentEngines(c);
    return {
      ok: true, endpoint: !!engine, label: engine?.label || null,
      loras: !!engine?.loras, format: engine?.id || 'openai-image',
      maxLoras: c.maxLoras, injectedStore: true,
      // 本机 sd-server 才是真在本地算像素；托管服务是远端算。
      localDiffusion: engine?.id === 'sdcpp-local',
      engine: engine ? { id: engine.id, label: engine.label, loras: !!engine.loras,
        kind: engine.kind, selectedBy: engine.selectedBy, reason: engine.reason } : null,
      engines,
      probedAt: detection?.at ?? null,
      note: engine
        ? (engine.loras
          ? `已接入 ${engine.label}：选中风格会按引擎协议真传权重，不是只拼提示词`
          : `已接入 ${engine.label}：只出基础图，未声明支持 LoRA，挂风格时会明确拒绝`)
        : '未检测到出图引擎：既没有注入 FAL_KEY，也没探测到本机 sd-server，也没有通用图像端点；不会假装出图',
    };
  }
  function engines() { return { ok: true, engines: currentEngines(readConfig()),
    definitions: ENGINE_DEFS, probedAt: detection?.at ?? null }; }
  /** 官方 media catalog 兼容形状；主链路不依赖插件 catalog。 */
  function catalogCompat() {
    const c = capabilities();
    return {
      v: 1, contract: 'dsh-go/media/catalog', source: 'fork-native',
      services: c.engine ? [{ id: c.engine.id, label: c.engine.label, loras: c.engine.loras, maxLoras: c.maxLoras }] : [],
      models: c.engine ? [{ id: c.engine.id + '-image', label: c.engine.label, kind: 'image' }] : [],
      note: '提供兼容目录；独立「生成图片」页直接走真实引擎适配层，不依赖插件。',
    };
  }
  function status(q) {
    const id = q.get('rid');
    if (id && jobs.has(id)) return { ok: true, job: jobs.get(id) };
    return { ok: true, jobs: [...jobs.values()].slice(-12) };
  }
  function snapshot() { return { ok: true, jobs: [...jobs.values()].slice(-6) }; }
  function asset(q) {
    const name = safeName(q.get('name'));
    if (!name) return null;
    const p = join(workspace(), name);
    if (!existsSync(p)) return null;
    const mime = /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.webp$/i.test(name) ? 'image/webp'
      : /\.gif$/i.test(name) ? 'image/gif' : 'image/png';
    return { buf: readFileSync(p), mime, bytes: statSync(p).size };
  }

  async function run(id, prompt, loras, opts) {
    const job = jobs.get(id);
    const at = (state, text, extra = {}) => {
      Object.assign(job, { state, text, at: new Date().toISOString(), ...extra });
      emit('gen.state', { rid: id, state, text: text || '' });
      if (state === 'done') emit('gen.done', { rid: id, path: job.path, asset: job.asset,
        effective: job.effective, weightEffective: job.weightEffective,
        engine: job.engine, engineLabel: job.engineLabel, refs: job.refs });
      if (state === 'failed') emit('gen.failed', { rid: id, code: job.code, text: job.text });
    };
    try {
      const cfg = readConfig();
      // 本机引擎的 LoRA 发现列表可能刚变化，出图前再真探一次，不拿旧缓存硬凑。
      let engine = currentEngine(cfg);
      if (!engine) throw new Error('出图引擎在排队期间变得不可用，已停止');
      if (engine.id === 'sdcpp-local' && !(detection?.sdcpp?.loras?.length)) {
        detection = await detectEngines(cfg);
        engine = currentEngine(cfg);
      }
      const wantLoras = loras.length > 0 && !opts.promptOnly;
      let refs = { ok: true, refs: [], missing: [] };
      if (wantLoras && engine.loras) {
        refs = refsFor(engine, loras, detection);
        if (!refs.ok) {
          throw new Error('有风格没有引擎可访问引用：' + refs.missing.map(m =>
            `${m.name}（${m.reason}）`).join('；') + '。已阻止「只拼触发词」的假挂载');
        }
      }
      at('running', `已提交到 ${engine.label} · 等待出图`);
      const req = buildRequest(engine, {
        prompt, loras: wantLoras ? loras : [], refs: refs.refs, cfg,
      });
      const { buf, meta } = await execute(engine, req, { cfg,
        onState: (state, text) => { if (state === 'running') at('running', text); } });
      if (buf.length < 1024) throw new Error('返回的图片字节过小，可能是错误页');
      const name = id + '.png';
      writeFileSync(join(workspace(), name), buf);
      const effective = !!(wantLoras && engine.loras);
      at('done', '出图完成 · ' + buf.length + ' B', {
        path: 'generated/' + name, asset: name, bytes: buf.length,
        effective, weightEffective: effective,
        engine: engine.id, engineLabel: engine.label, meta,
        refs: refs.refs.map(r => ({ id: r.id, source: r.source, scale: r.scale })),
        markdown: '![](' + 'generated/' + name + ')',
      });
    } catch (e) {
      at('failed', String(e?.message ?? e), { code: 'upstream' });
    }
  }

  function generate(q) {
    const prompt = (q.get('prompt') || '').trim();
    const cfg = readConfig();
    const engine = currentEngine(cfg);
    const loras = library.active();
    const promptOnly = q.get('promptOnly') === '1';
    const id = rid();
    jobs.set(id, { rid: id, state: 'queued', prompt,
      loras: loras.map(x => x.id), engine: engine?.id ?? null, at: new Date().toISOString() });
    const fail = (code, text) => {
      const j = { ok: false, code, state: 'failed', rid: id, text };
      jobs.set(id, { ...jobs.get(id), ...j });
      emit('gen.failed', { rid: id, code, text });
      return j;
    };
    if (!prompt) return fail('empty-prompt', '请先写指示词');
    const wanted = library.state().ids;
    if (loras.length !== wanted.length) {
      const missing = wanted.filter(x => !loras.some(y => y.id === x));
      return fail('missing-weight-file',
        '有 ' + missing.length + ' 个已选风格的权重文件不在本机（' + missing.join(', ') + '）；请回风格库重新下载识别，不会带着不存在的路径去出图');
    }
    if (!engine) {
      return fail('no-image-endpoint',
        '未检测到出图引擎：没有注入 FAL_KEY，也没探测到本机 sd-server，也没有通用图像端点；风格仍可下载 / 识别 / 挂载，但不会假装出图');
    }
    if (loras.length && !engine.loras && !promptOnly) {
      return fail('loras-unsupported',
        `当前引擎「${engine.label}」未声明支持 LoRA；已阻止「只拼触发词」的假挂载。可切换支持 LoRA 的引擎，或明确选择「仅提示词 · 权重未生效」`);
    }
    // fal 托管引擎需要可公开访问的权重 URL：本地文件在服务期读不到，提前拒绝。
    if (loras.length && engine.id === 'fal-flux-lora' && !promptOnly) {
      const r = refsFor(engine, loras, detection);
      if (!r.ok) {
        return fail('missing-lora-ref',
          '这些风格只有本机文件、没有服务端可访问引用：' + r.missing.map(m => m.name).join('、')
          + '。托管引擎读不到手机里的本地路径；请改用本机 sd-server 引擎，或选择带公开直链的风格');
      }
    }
    emit('gen.state', { rid: id, state: 'queued', text: '已排队 · ' + engine.label });
    const effective = !!(loras.length && engine.loras && !promptOnly);
    setImmediate(() => { run(id, prompt, loras, { promptOnly }).catch(e => {
      jobs.set(id, { ...jobs.get(id), state: 'failed', text: String(e?.message ?? e) });
      emit('gen.failed', { rid: id, code: 'internal', text: String(e?.message ?? e) });
    }); });
    return {
      ok: true, rid: id, state: 'queued', loras: loras.map(x => ({ id: x.id, scale: x.scale })),
      effective, engine: engine.id, engineLabel: engine.label,
      note: promptOnly ? '仅提示词 · 权重未生效（用户明确选择的降级）' : '状态由 SSE 实时推送',
    };
  }
  return { capabilities, catalogCompat, engines, probeEngines, status, snapshot, asset, generate };
}
