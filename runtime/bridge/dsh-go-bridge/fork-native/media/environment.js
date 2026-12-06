// AI 端环境 / 链路自检：每一项都真测，绝不编一个「全部可用」的假面板。
//
// 用户最在意的四个问题，逐层给真话：
//   ① 有没有「本地」      → home / store / workspace 真写文件验证
//   ② AI 能不能调工具    → 宿主注册接口真探测 + 文件队列真写 + 同源路由真调
//   ③ 能不能挂载          → library.state() 真读，权重文件真存在才算
//   ④ 能不能真出图生效    → capabilities() 真读端点 / loras / 本机扩散引擎
// 「AI 连接」只认真实调用记录（loraAi.recent()），页面打开不算连接。
//
// 由 index.js 启动时自动跑一次，之后定时自动重测；状态变化才推 SSE。
// 用户不需要点任何按钮，页面订阅到就渲染真实状态。
import { existsSync, mkdirSync, writeFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as imageConfig from './config.js';
import { sourceEndpoints } from './catalog-sources.js';

const WRITABLE_TTL = 30 * 1000;

/** 真写一次文件再删掉，验证目录可写。不靠 existsSync 猜。 */
function writable(dir) {
  if (!dir || typeof dir !== 'string') {
    return { ok: false, reason: '路径未注入（引擎还没设置 DSH_HOME）' };
  }
  try {
    mkdirSync(dir, { recursive: true });
    const p = join(dir, '.env-probe-' + process.pid + '-' + Date.now().toString(36));
    writeFileSync(p, 'probe');
    const ok = existsSync(p);
    rmSync(p, { force: true });
    return { ok, reason: ok ? '真实写入并删除成功' : '写入后读不到' };
  } catch (e) {
    return { ok: false, reason: '目录不可写：' + String(e?.message ?? e) };
  }
}

/** 宿主有没有暴露原生工具注册接口：真探测，不靠声明。 */
function nativeRegistration(ctx) {
  try {
    const host = ctx?.get?.('agentTools') ?? ctx?.get?.('tools')
      ?? ctx?.tools ?? ctx?.agentTools ?? null;
    if (host && typeof host.register === 'function') {
      return { ok: true, value: '原生工具注册接口可用', reason: '宿主暴露 register()' };
    }
    if (typeof ctx?.on === 'function') {
      return { ok: false, value: '仅事件总线', reason: '宿主未暴露 register()，工具走文件队列 / 同源 HTTP' };
    }
    return { ok: false, value: '未暴露', reason: '宿主没有原生工具注册接口，如实降级' };
  } catch (e) {
    return { ok: false, value: '探测失败', reason: String(e?.message ?? e) };
  }
}

/** 同源 HTTP 通路：真的 invoke 一次内部路由，看返回体是不是真数据。 */
function httpRoute(invoke) {
  try {
    const r = invoke('/lora/api/state', new URLSearchParams());
    if (r && typeof r === 'object' && Array.isArray(r.mounted)) {
      return { ok: true, value: '同源路由可用', reason: '内部调用 /lora/api/state 返回真实状态' };
    }
    return { ok: false, value: '路由无有效返回', reason: '内部调用没拿到状态对象' };
  } catch (e) {
    return { ok: false, value: '路由异常', reason: String(e?.message ?? e) };
  }
}

/** 本机已落盘的权重：真数文件，不拿 state 里的登记数充数。 */
function localWeights(store) {
  try {
    if (!existsSync(store)) return { ok: false, count: 0, reason: '风格库目录还没建立' };
    const files = readdirSync(store).filter(f => f.endsWith('.safetensors'));
    const bytes = files.reduce((a, f) => a + (statSync(join(store, f)).size || 0), 0);
    return { ok: true, count: files.length, bytes,
      reason: files.length ? `${files.length} 个权重文件真在本机` : '本机还没有下载过权重' };
  } catch (e) {
    return { ok: false, count: 0, reason: String(e?.message ?? e) };
  }
}

/**
 * 生成完整环境快照。全部字段来自真探测。
 * @param {object} o ctx / library / generator / loraAi / invoke / now
 */
export function probeEnvironment(o) {
  const { ctx, library, generator, loraAi, invoke } = o;
  const home = (process.env.DSH_HOME || '').trim() || '(未注入，使用默认)';
  const store = (process.env.DSH_LORA_STORE || '').trim()
    || (home.startsWith('/') ? join(home, 'fork-lora') : join('.dsh', 'fork-lora'));
  const workspace = (process.env.DSH_WORKSPACE || '').trim()
    || (home.startsWith('/') ? join(home, 'workspace') : join('.dsh', 'workspace'));

  const wHome = writable(home.startsWith('/') ? home : null);
  const wStore = writable(store);
  const wWorkspace = writable(workspace);
  const queue = (loraAi?.status?.()?.queueDir) || join(home.startsWith('/') ? home : '.dsh', 'skills', 'yuanbao-lora', 'queue');
  const wQueue = writable(queue);
  const native = nativeRegistration(ctx);
  const http = httpRoute(invoke);
  const weights = localWeights(store);
  const caps = (() => { try { return generator.capabilities(); } catch (e) { return { ok: false, note: String(e?.message ?? e) }; } })();
  const lib = (() => { try { return library.state(); } catch (e) { return { mounted: [], ids: [], running: [] }; } })();
  const status = (() => { try { return loraAi.status(); } catch { return { registration: 'unknown', tools: 0 }; } })();
  const frames = (() => { try { return loraAi.recent?.() ?? []; } catch { return []; } })();

  // 「AI 连接」只认真调用记录：页面开着不算，必须真有人调过工具。
  // 用 call() 的累计计数，不受 recent 只留最近 30 条影响。
  const last = frames.filter(f => f?.type === 'ai.tool').at(-1) || null;
  const lastAt = status.lastCallAt || last?.at || null;
  const ageMs = lastAt ? Date.now() - Number(lastAt) : null;
  const active = !!lastAt && ageMs != null && ageMs < WRITABLE_TTL;
  const calls = Number(status.totalCalls ?? 0);
  const failed = Number(status.totalFailed ?? 0);

  // 四层真话，逐层给结论；任何一层不满足都不包装成「整体可用」。
  const hasLocal = wStore.ok && wHome.ok;
  const hasToolPath = native.ok || wQueue.ok || http.ok;
  const canMount = hasLocal && (lib.mounted?.length ?? 0) > 0 && weights.count > 0;
  const canGenerate = !!caps.endpoint;
  const canWeightWork = !!caps.endpoint && !!caps.loras;
  const eng = caps.engine || null;
  const engineText = eng
    ? (eng.id === 'sdcpp-local' ? '本机 stable-diffusion.cpp sd-server'
       : eng.id === 'fal-flux-lora' ? 'fal.ai FLUX.1 [dev] LoRA（托管）'
       : '通用图像端点（基础出图）')
    : '未接入';
  const linkAlive = native.ok || wQueue.ok;
  // 外网全断时的兜底路：手机公共存储真读、源地址真显示、出图配置真读。
  const phone = (() => { try { return library.phoneFiles?.() ?? { files: [], roots: [] }; }
    catch (e) { return { ok: false, files: [], roots: [], reason: String(e?.message ?? e) }; } })();
  const cfg = (() => { try { return imageConfig.status(); } catch { return { configured: false, note: '读取失败' }; } })();
  const endpoints = (() => { try { return sourceEndpoints(); } catch { return { hf: '未知', civitai: '未知' }; } })();

  const items = [
    { id: 'home', label: '本机主目录', ok: wHome.ok, value: home, reason: wHome.reason },
    { id: 'store', label: '风格库本地目录', ok: wStore.ok, value: store, reason: wStore.reason },
    { id: 'workspace', label: '工作区目录', ok: wWorkspace.ok, value: workspace, reason: wWorkspace.reason },
    { id: 'weights', label: '已下载权重', ok: weights.count > 0, value: `${weights.count} 个文件`, reason: weights.reason },
    { id: 'native', label: 'AI 原生工具注册', ok: native.ok, value: native.value, reason: native.reason },
    { id: 'queue', label: 'AI 文件队列通路', ok: wQueue.ok, value: wQueue.ok ? '可写 · 不依赖模型工具调用' : '不可写', reason: wQueue.reason },
    { id: 'http', label: '同源 HTTP 通路', ok: http.ok, value: http.value, reason: http.reason },
    { id: 'mounted', label: '当前已挂载风格', ok: (lib.ids?.length ?? 0) > 0,
      value: `${lib.ids?.length ?? 0} 个`, reason: (lib.ids?.length ?? 0) ? '选择已写入本机状态，生成时现读' : '当前没选风格' },
    { id: 'engine', label: '出图引擎', ok: canGenerate, value: engineText,
      reason: eng ? `真探测选中（${eng.selectedBy || 'auto'}）：${eng.reason}`
        : '没有注入 FAL_KEY、没探测到本机 sd-server、也没有通用图像端点；如实报未接入' },
    { id: 'endpoint', label: '图像服务可用', ok: canGenerate,
      value: canGenerate ? (caps.label || engineText) : '未接入',
      reason: canGenerate ? '下载/识别/挂载/出图全链路可用' : '下载/识别/挂载仍可用，出图会明确返回「未接入出图引擎」' },
    { id: 'loras', label: '引擎支持 LoRA 权重', ok: canWeightWork,
      value: canWeightWork ? '支持，权重真参与计算' : '未声明支持',
      reason: canWeightWork
        ? (eng?.id === 'sdcpp-local'
            ? '本机 sd-server 结构化 lora 字段直接读本地 .safetensors'
            : '托管端点按请求收 loras:[{path,scale}]，权重在服务端合并')
        : '未声明支持时绝不静默把触发词拼进提示词冒充生效' },
    { id: 'localDiffusion', label: '本机算像素', ok: !!caps.localDiffusion,
      value: caps.localDiffusion ? '本机 sd-server 正在算' : '否',
      reason: caps.localDiffusion ? '扩散推理发生在本机进程，不是远端'
        : 'Node 桥接层本身不跑扩散；托管引擎在远端算，通用端点也只出基础图' },
    { id: 'link', label: 'AI → 工具链路', ok: linkAlive,
      value: status.registration === 'native' ? '原生注册' : wQueue.ok ? '文件队列' : '不可用',
      reason: linkAlive ? '链路真实可用，不需要用户点任何按钮' : '宿主未暴露注册接口且队列不可写，AI 确实调不到' },
    { id: 'phone', label: '手机公共存储导入', ok: (phone.files?.length ?? 0) > 0,
      value: `${phone.files?.length ?? 0} 个 .safetensors · ${phone.roots?.length ?? 0} 个可读目录`,
      reason: phone.files?.length ? '外网全断也能导入识别挂载，不弹系统选文件窗口'
        : (phone.reason || '下载目录里暂时没有权重文件；用浏览器下好一个放进去即可') },
    { id: 'sources', label: '公开源地址', ok: true,
      value: endpoints.hf || '未知',
      reason: `HF 镜像 ${endpoints.hf} · Civitai ${endpoints.civitai} · 开源清单 ${endpoints.indexRepos} 个；可用环境变量覆盖` },
    { id: 'imageConfig', label: '出图服务本机配置', ok: !!cfg.configured,
      value: cfg.configured ? '已配置' : '未配置',
      reason: cfg.configured ? cfg.note : '去「生成图片」页填一次 Key 即可真用；没配置不会假装出图' },
    { id: 'activity', label: 'AI 真实调用', ok: calls > 0,
      value: calls ? `${calls} 次 · 最近 ${last?.tool ?? ''}` : '还没有真实调用',
      reason: calls ? `最近一次 ${lastAt ? new Date(lastAt).toLocaleTimeString('zh-CN', { hour12: false }) : ''} · 失败 ${failed} 次`
        : '只认引擎里真实发生的调用，页面打开不算连接' },
  ];

  const layers = [
    { id: 'local', label: '① 有没有本地', ok: hasLocal,
      text: hasLocal ? '本机目录真实可写，权重会落到本地，不是云端临时缓存' : '本机目录不可写，下载会失败' },
    { id: 'tools', label: '② AI 能不能调工具', ok: hasToolPath,
      text: native.ok ? '宿主暴露了原生注册接口，模型支持工具调用时可直接调'
        : wQueue.ok ? '宿主没暴露原生注册接口；文件队列可写，AI 只要能写文件就能用，不依赖模型支持 tool calling'
        : '三条通路都不通，AI 确实调不到，会如实报不可用' },
    { id: 'mount', label: '③ 能不能挂载', ok: canMount,
      text: canMount ? `本机已有 ${weights.count} 个权重文件，识别通过的选择会真带进生成请求`
        : '下载 + 识别 + 挂载链路可用，但还没下载过风格；先让 AI 下载一个' },
    { id: 'generate', label: '④ 能不能真出图生效', ok: canWeightWork,
      text: canWeightWork
        ? (eng?.id === 'sdcpp-local'
            ? `已接入本机 sd-server：选中的本地 .safetensors 以结构化 lora 字段真参与计算`
            : `已接入 ${engineText}：选中风格按真实 URL + scale 传给服务端合并`)
        : canGenerate ? `已接入「${caps.label || engineText}」但只出基础图：挂风格会明确被拒，不拼触发词冒充`
        : '未接入出图引擎：没有 FAL_KEY、没探测到本机 sd-server、也没有通用端点；下载/识别/挂载/手机导入都真能用，出图会明确报「未接入」。去「生成图片」页填一次 Key 即可闭环' },
  ];

  const blocking = layers.filter(l => !l.ok).map(l => l.label);
  const summary = blocking.length
    ? `可用到「${layers.filter(l => l.ok).map(l => l.label).join(' / ') || '无'}」；未闭环：${blocking.join(' / ')}。不会伪装成全部可用。`
    : '四层全通：AI 能下载、能挂载、能带着权重真出图。';

  return {
    ok: true, checkedAt: new Date().toISOString(), auto: true,
    items, layers, summary, blocking,
    ai: { registration: status.registration, tools: status.tools ?? 0,
      calls, failed, lastTool: status.lastTool || last?.tool || null, lastAt, active,
      skillInstalled: !!status.skillInstalled },
    caps: { endpoint: !!caps.endpoint, loras: !!caps.loras, localDiffusion: !!caps.localDiffusion,
      maxLoras: caps.maxLoras ?? null, label: caps.label ?? null,
      engine: eng ? { id: eng.id, label: eng.label, loras: !!eng.loras, selectedBy: eng.selectedBy } : null,
      engines: (caps.engines || []).map(e => ({ id: e.id, available: !!e.available, loras: !!e.loras })) },
    weights: { count: weights.count, bytes: weights.bytes ?? 0 },
    phone: { files: phone.files?.length ?? 0, roots: phone.roots ?? [] },
    sources: endpoints,
    imageConfig: { configured: !!cfg.configured, note: cfg.note ?? '' },
    note: '全部由引擎真探测得出；状态变化才推送，用户无需点击，页面自动显示真实状态',
  };
}

/** 只比较会影响页面显示的字段，避免每 15 秒无脑刷屏。 */
export function envSignature(e) {
  return JSON.stringify({
    items: e.items.map(i => [i.id, i.ok, i.value]),
    layers: e.layers.map(l => [l.id, l.ok]),
    ai: [e.ai.registration, e.ai.calls, e.ai.active, e.ai.tools],
    caps: [e.caps.endpoint, e.caps.loras, e.caps.localDiffusion, e.caps.engine?.id, (e.caps.engines || []).map(x => [x.id, x.available])],
    weights: e.weights.count,
    phone: e.phone?.files ?? 0,
    imageConfig: e.imageConfig?.configured ?? false,
    sources: e.sources?.hf ?? '',
  });
}
