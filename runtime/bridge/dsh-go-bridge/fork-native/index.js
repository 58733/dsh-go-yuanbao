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
import { createLibrary } from './media/lora-library.js';
import { createLoraAiTool } from './media/lora-ai-tool.js';
import { createGenerator } from './media/image-gen.js';
import * as imageConfig from './media/config.js';
import { probeEnvironment, envSignature } from './media/environment.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const HTML = f => readFileSync(join(HERE, 'web', f), 'utf8');
const PREFIX = '/dsh-go/fork';

export function createForkNative(ctx, { send } = {}) {
  const spaces = new Map();
  const studios = new Map();
  const history = [];
  let enabled = true;          // 连续输出总开关，默认开
  let disposed = false;

  // ---- 风格库 / 生成链路的实时总线 ----
  // 下载进度、识别结果、选择变化、生成状态全部由 SSE 推给所有打开的页面，
  // 不需要页面轮询猜状态；页面掉线重连后会收到 hello，再读一次 /api/state 补齐。
  const mediaListeners = new Set();
  // AI 每真调一次工具就立刻触发一次环境重测（400ms 节流），
  // 这样「AI 调取 / 连接」是实时反映真实调用，不是页面假心跳、也不是只等定时轮询。
  let onAiActivity = () => {};
  const emit = (type, data) => {
    if (disposed) return;
    if (type === 'ai.tool' || type === 'ai.activity') { try { onAiActivity(); } catch { /* 不影响主链路 */ } }
    const line = 'event: lora\ndata: ' + JSON.stringify({ type, at: Date.now(), ...data }) + '\n\n';
    for (const r of mediaListeners) { try { r.write(line); } catch { mediaListeners.delete(r); } }
  };
  const library = createLibrary({ emit });
  const generator = createGenerator({ emit, library });
  // AI 端风格库专属工具：与 3D 空间那套并列，走同一条 emit，
  // AI 每次下载 / 备注 / 挂载都实时推到用户端风格库页。
  const loraAi = createLoraAiTool({ ctx, emit, invoke: (p, q) => table.get(PREFIX + p)?.get?.(q) });

  // ---- 自动环境自检：不用用户点任何按钮，引擎自己定时真测 ----
  // 四层真话（有没有本地 / AI 能不能调工具 / 能不能挂载 / 能不能真出图）
  // 全来自真实探测；只在状态变化时推 SSE，页面订阅到就自动渲染。
  let envSnapshot = null, envSig = '';
  const envInvoke = (p, q) => table.get(PREFIX + p)?.get?.(q);
  function environmentNow() {
    return probeEnvironment({ ctx, library, generator, loraAi, invoke: envInvoke });
  }
  function autoEnvironment() {
    // 出图引擎也要真探测：本机 sd-server 是否可达、托管 Key 有没有注入。
    // 探测是异步且带单例保护的，不阻塞自检返回。
    try { generator.probeEngines?.(); } catch { /* 探测失败由引擎状态如实回报 */ }
    let e;
    try { e = environmentNow(); }
    catch (err) {
      e = { ok: false, checkedAt: new Date().toISOString(), auto: true,
        items: [], layers: [], summary: '环境自检异常：' + String(err?.message ?? err),
        blocking: ['自检异常'], ai: { registration: 'unknown', tools: 0, calls: 0, failed: 0, active: false },
        caps: { endpoint: false, loras: false }, weights: { count: 0 },
        note: '真失败也如实推，不伪装成可用' };
    }
    const sig = envSignature(e);
    if (sig !== envSig) {
      envSig = sig;
      emit('environment', { environment: e, changed: true });
    }
    envSnapshot = e;
    return e;
  }
  // 官方「生成模式」读 settings/describe 里的 media catalog。宿主暴露了就补上，
  // 没暴露就如实跳过：独立「生成图片」页不依赖插件 catalog，也不伪装已点亮。
  try {
    ctx.settings?.registerMeta?.('dsh-go/media/catalog', generator.catalogCompat());
  } catch { /* 宿主无此能力时静默降级，不影响主链路 */ }
  function mediaStream(req, res, q) {
    try {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform', 'connection': 'keep-alive',
        'x-accel-buffering': 'no' });
    } catch { return; }
    try {
      res.write('retry: 1200\n\n');
      const snap = library.state();
      res.write('event: hello\ndata: ' + JSON.stringify({
        ok: true, pinned: !!snap.pinned, ids: snap.ids, running: snap.running,
        jobs: generator.snapshot().jobs,
        // 掉线重连补齐：AI 做到哪一步、哪些风格有视图、识别率如何，
        // 页面不用猜，也不用等下一次事件才亮出来。
        aiSteps: snap.aiSteps, views: snap.views,
        mounted: snap.mounted.map(x => ({ id: x.id, name: x.name,
          recognition: x.recognition?.confidence ?? null, view: !!x.view?.image })),
        // 环境自检也随重连补齐：用户一打开就看到真实状态，不用点「检查」。
        environment: envSnapshot || autoEnvironment(),
        note: '重连已补齐当前风格库状态与真实环境自检',
      }) + '\n\n');
    } catch { return; }
    mediaListeners.add(res);
    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(hb); } }, 15000);
    const bye = () => { clearInterval(hb); mediaListeners.delete(res); };
    req.on?.('close', bye); res.on?.('close', bye);
  }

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

    // ---------------- 风格库：大量免费风格 / 真识别 / 多选挂载 ----------------
    // 不是插件、不需要市场下载；实体化在引擎里，入口收进官方「全部功能」。
    { path: '/lora', page: 'lora.html' },
    { path: '/generate', page: 'generate.html' },
    { path: '/lora/api/catalog', get: q => library.catalog(q) },
    { path: '/lora/api/state', get: () => library.state() },
    { path: '/lora/api/download', get: q => library.download(q) },
    { path: '/lora/api/remove', get: q => library.remove(q) },
    { path: '/lora/api/select', get: q => library.select(q) },
    { path: '/lora/api/scale', get: q => library.scale(q) },
    { path: '/lora/api/pin', get: q => library.pin(q) },
    { path: '/lora/api/instruction', get: q => library.instruction(q) },
    { path: '/lora/api/events', stream: (req, res, q) => mediaStream(req, res, q) },
    // 多源：公开平台 + 开源索引仓库，按需解析，不逐条预下载、不把权重塞进 APK。
    { path: '/lora/api/sources', get: () => library.sources() },
    { path: '/lora/api/set-tier', get: q => library.setTier(q) },
    { path: '/lora/api/probe', get: q => library.probe() },
    { path: '/lora/api/search', get: q => library.online(q) },
    { path: '/lora/api/lookup', get: q => library.lookup(q) },
    { path: '/lora/api/import', get: q => library.importLocal(q) },
    // 手机公共存储导入：外网全断也能用，不弹系统选文件窗口。
    { path: '/lora/api/phone-files', get: () => library.phoneFiles() },
    { path: '/lora/api/phone-import', get: q => library.importPhone(q) },
    // AI 端专属：fetch 会真等下载+识别+落盘完成才返回，不是提交回执。
    { path: '/lora/api/fetch', get: q => library.downloadAndWait(q) },
    { path: '/lora/api/clear', get: q => { q.set('clear', '1'); return library.select(q); } },
    { path: '/lora/api/annotate', get: q => library.annotate(q) },
    { path: '/lora/api/view/asset', binary: q => library.viewAsset(q) },
    { path: '/lora/api/recognition', get: q => {
        const row = library.mounted().find(x => x.id === q.get('id'));
        return row?.recognition ? { ok: true, id: row.id, name: row.name, recognition: row.recognition }
          : { ok: false, code: 'not-mounted', text: '这个风格还没下载识别，或识别已失败' };
      } },
    { path: '/lora/api/ai-steps', get: () => library.aiSteps() },
    // 环境自检：页面加载自动读，引擎也定时自动重测；这个路由不要求用户点击。
    { path: '/lora/api/environment', get: () => envSnapshot || autoEnvironment() },
    { path: '/lora/api/environment/refresh', get: () => autoEnvironment() },
    { path: '/lora/ai/tools', get: () => loraAi.schema() },
    { path: '/lora/ai/status', get: () => loraAi.status() },
    { path: '/lora/ai/call', get: q => loraAi.call(q.get('name'), q.get('args')) },
    { path: '/lora/ai/recent', get: () => ({ ok: true, frames: loraAi.recent() }) },

    // ---------------- 生成图片：能力协商 / 按请求传 loras / 本机预览 ----------------
    { path: '/media/api/capabilities', get: () => generator.capabilities() },
    // 出图服务：页面填一次就真能用；保存后立即触发真探测，Key 只留本机。
    { path: '/media/api/config', get: () => imageConfig.status(),
      post: (q, body) => imageConfig.save(body, () => {
        try { generator.probeEngines?.(); } catch { /* 探测失败由状态如实回报 */ }
        emit('engine.changed', { reason: '本机出图配置已更新，正在真探测' });
      }) },
    { path: '/media/api/engines', get: () => generator.engines() },
    { path: '/media/api/engines/probe', get: () => { generator.probeEngines(); return { ok: true, started: true, note: '引擎启动已自动探测；此处只触发一次真重测，不要求用户点按钮' }; } },
    { path: '/media/api/catalog', get: () => generator.catalogCompat() },
    { path: '/media/api/generate', get: q => generator.generate(q) },
    { path: '/media/api/status', get: q => generator.status(q) },
    { path: '/media/api/asset', binary: q => generator.asset(q) },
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
    '/lora/api/download', '/lora/api/fetch', '/lora/api/import', '/lora/api/annotate',
    '/lora/api/select', '/lora/api/clear', '/lora/api/remove', '/lora/api/scale',
    '/lora/api/pin', '/lora/ai/call', '/lora/api/phone-import', '/media/api/config',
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
      if (r.binary) {
        const b = r.binary(q);
        if (!b) { json(res, 404, { ok: false, error: 'asset-not-found' }); return true; }
        res.writeHead(200, { 'content-type': b.mime, 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff' });
        res.end(b.buf);
        return true;
      }
      if (r.post && req.method === 'POST') {
        // 只收 32KB 内的 JSON；Key 走请求体，不进 URL、不进访问日志。
        let raw = '';
        req.on('data', c => { raw += c; if (raw.length > 32768) req.destroy(); });
        req.on('end', () => {
          let b = {};
          try { b = raw ? JSON.parse(raw) : {}; }
          catch { json(res, 400, { ok: false, code: 'bad-json', text: '请求体不是合法 JSON' }); return; }
          try {
            const out = r.post(q, b);
            Promise.resolve(out).then(x => json(res, 200, x))
              .catch(e => json(res, 500, { ok: false, error: String(e?.message ?? e) }));
            markDirty(null);
          } catch (e) { json(res, 500, { ok: false, error: String(e?.message ?? e) }); }
        });
        return true;
      }
      const body = r.get(q);
      // 在线源探测 / 搜索是异步的；返回 Promise 时等它落定再回写，
      // 不把同步路由模型改成全局 async，避免影响既有 40+ 条路由。
      if (body && typeof body.then === 'function') {
        body.then(b => json(res, 200, b))
            .catch(e => json(res, 502, { ok: false, error: String(e?.message ?? e) }));
        return true;
      }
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
          '【风格库】用户要「按某个风格生图」时，不要自己编一个 LoRA、也不要把成品写成 json 代码块。',
          '用户会在「全部功能 → 图像与风格 → 风格库」下载并挂上风格，然后只写一句画面指示词，',
          '在「生成图片」页点按钮，或由你调 media.generate {"prompt":"…"} 真出图；风格与强度由服务端注入。',
          '不要再给用户 /image 咒语当「功能」：界面里已删掉那块，改用上面的真按钮与真工具。',
          '风格由服务端在生成请求里自动注入（支持 loras 的端点会真传权重），不依赖你支持工具调用，也不要让用户手填端点或 Key。',
          '若用户问有哪些风格，让他去风格库看；若生成被拒（缺少端点 / 端点不支持 loras），按返回的错误如实说，不要改写成「已生成」。',
          '【风格库补充】用户说的「颜色风格」就是 LoRA 权重本身，不是提示词标签：青橙、粉紫、胶片、低饱和、吉卜力、赛璐璐等都是可挂载的 LoRA。',
          '目录是索引不是权重本体；引擎按 Hugging Face Hub、开源清单仓库 loras.json、Civitai 公开 LoRA 等源按需解析直链，下载后过许可门、真识别与质量门才挂载。',
          '用户或你可以自行上传 .safetensors：把工作区相对路径交给 /lora/api/import，走同一套识别与校验，不要弹系统文件选择器。',
          '每个 LoRA 的强度可在 0.1–1.0 之间以 0.1 精度调节（例如 0.7），这就是真正传给图像服务的 strength；不要自己编一个权重数字，也不要把它写成提示词。',
          '只选开放许可（CC0 / CC-BY / OpenRAIL / Apache / MIT 等）的条目；标「需确认」的不自动挂载，如实告诉用户。',
          '【风格库 · AI 端专属工具】你另有 17 个实体工具（lora.state / find / fetch / import / annotate / use /',
          'clear / erase / scale / instruction / probe / env / engine / phoneFiles / phoneImport，以及 media.generate / media.config），',
          '清单在 $DSH_HOME/skills/yuanbao-lora/SKILL.md 与 tools.json。',
          '用户说「找个某风格 / 帮我下载 / 挂上」时：用 lora.find 找候选，再用 lora.fetch 下载——',
          '它会真等下载、许可门、真识别、落盘全部完成才返回，拿到结果再回一句中文；严禁只回「已提交」或吐一段 JSON。',
          '也可以你自己把 .safetensors 放到工作区，再 lora.import 存进本机风格库，用户端实时看到。',
          '下载完可用 lora.annotate 写备注并上传风格视图图片（工作区相对路径），图片经真识别后用户端卡片立刻显示、直接能用。',
          '【严禁】把触发词、rank、alpha、推荐权重、权重文件名写给用户，也不要要求用户填触发词——',
          '用户只做三件事：勾风格、调强度、写一句画面指示词。风格与强度由服务端注入，触发词只在引擎内部补。',
          '用户擦掉 / 换风格时用 lora.use off / lora.clear / lora.erase；生成时引擎每次现读当前选择，旧风格零残留。',
          '出图引擎已真正接入两条可用路径：本机 stable-diffusion.cpp sd-server（直接读本地 .safetensors，结构化 lora 字段生效），或 fal.ai FLUX.1 [dev] LoRA（按请求传可访问 URL + scale）。引擎由启动自动真探测选出，用户不需要点按钮、不需要手填 endpoint。',
          '第三条是通用图像端点，只出基础图、不声明支持 LoRA：挂了风格会明确拒绝，绝不拼触发词冒充生效。',
          '用户自行导入的本地文件没有服务端可访问引用，托管引擎用不了、本机 sd-server 可以；如实说，不要骗。',
          '没有 FAL_KEY、没探测到本机 sd-server、也没有通用端点时，如实说「未接入出图引擎」，不要假装出图。',
          '用户可在「生成图片」页填一次 Key 让引擎真可用；你用 media.config 真读状态，别凭印象说「本机不支持」。',
          '【外网不通就走手机导入】公开源默认国内镜像（hf-mirror.com），仍全部失败时不要说「网络通了再试」：',
          '调 lora.phoneFiles 真扫手机「下载」目录，再调 lora.phoneImport {"path":"<扫描返回的绝对路径>"}，',
          '引擎自己拷进工作区并过同一套许可门 + safetensors 真识别 + 质量门，用户端实时看到卡片。',
          '严禁为了「链路跑通」合成一个假 .safetensors 交给用户当风格。',
          '【先查环境再回答】用户问「有没有本地 / 支不支持下载 / 能不能挂载 / 为什么之前说不行」时，',
          '第一步必须调 lora.env（自动真探测，不需要用户点按钮），按 layers / items / blocking / summary 如实答；',
          '严禁凭印象说「本机部署不支持 / 我这边没法挂载」，也严禁把没闭环的层包装成「全部可用」。',
          '引擎启动自动自检、状态变化自动推页面，用户端看到的也是这份真实结果，不是假 UI。',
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
  loraAi.register(ctx);
  loraAi.installSkill();

  // 环境自检：启动立刻跑一次，之后每 15 秒自动真测一次。
  // 状态变化才推 SSE，页面不用点任何按钮就能看到「AI 到底有没有在调、链路通不通」。
  autoEnvironment();
  const envTimer = setInterval(() => { if (!disposed) autoEnvironment(); }, 15000);
  if (typeof envTimer?.unref === 'function') envTimer.unref();
  let envRefreshTimer = null;
  onAiActivity = () => {
    if (disposed || envRefreshTimer) return;
    envRefreshTimer = setTimeout(() => {
      envRefreshTimer = null;
      if (!disposed) autoEnvironment();
    }, 400);
    if (typeof envRefreshTimer?.unref === 'function') envRefreshTimer.unref();
  };

  // 对话里直接发 /image 加一句指示词：宿主暴露命令注册就真接上；
  // 没暴露就如实跳过（「生成图片」页始终可用），不假装对话一定能用。
  try {
    const cmds = ctx.commands;
    if (cmds && typeof cmds.register === 'function') {
      cmds.register({
        name: 'image',
        description: '按当前选中风格生成图片；风格由服务端注入，不依赖模型工具调用',
        input: { attachments: false },
        execute: async (input) => {
          try {
            const raw = String(input?.text ?? input?.args ?? '');
            const text = raw.replace(/^\/image\s*/, '').trim();
            // 不再拿「没选风格 / 没固定到对话」把命令挡在门外：那正是用户实测
            // 「/image 发了没反应、这功能没用」的根因之一。有风格就带、没有就出基础图，
            // 引擎没接入就如实报「未接入」，绝不假装。
            const clean = text
              .replace(/风格\s*=\s*[\w,-]+/, '')
              .replace(/强度\s*=\s*[\d./]+/, '')
              .replace(/^[\s·,]+/, '').trim();
            if (!clean) return { ok: false, text: '写一句画面描述，例如 /image 一只在窗台打盹的橘猫' };
            const r = generator.generate(new URLSearchParams({ prompt: clean }));
            return {
              ok: r.ok, rid: r.rid,
              text: r.ok
                ? '已开始生成（' + r.rid + '）。实时状态与成图在「全部功能 → 生成图片」；完成后图片写进工作区 generated/，回复里可直接引用。'
                : '未生成：' + r.text,
            };
          } catch (e) {
            return { ok: false, text: '生成指令执行失败：' + String(e?.message ?? e) };
          }
        },
      });
    }
  } catch { /* 宿主未暴露命令注册：如实跳过，不影响主链路 */ }

  return {
    handle,
    dispose() {
      if (!disposed) flushCheckpoints('dispose'); // 引擎退出前把最后进度写盘
      disposed = true;
      clearInterval(envTimer);
      if (envRefreshTimer) { clearTimeout(envRefreshTimer); envRefreshTimer = null; }
      for (const r of mediaListeners) { try { r.end?.(); } catch { /* 退出阶段不阻断 */ } }
      mediaListeners.clear();
      try { ai.dispose(); } catch { /* 退出阶段不阻断 */ }
      try { loraAi.dispose(); } catch { /* 退出阶段不阻断 */ }
      try { offSession?.(); } catch { /* 宿主没返回取消器时忽略 */ }
      spaces.clear(); studios.clear();
    },
  };
}
