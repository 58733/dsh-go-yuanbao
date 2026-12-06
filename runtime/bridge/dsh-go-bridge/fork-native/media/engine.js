// 出图引擎适配层：把「本机没有扩散引擎」这条缺口真正补上。
//
// 三个引擎都按公开文档的真实协议接，不编字段：
//  ① fal-flux-lora   POST https://fal.run/fal-ai/flux-lora
//     Authorization: Key <FAL_KEY>；loras:[{ path:<可访问 URL>, scale:<0.1-1.0> }]
//     返回 images:[{url, content_type}]。真·服务端 LoRA 合并。
//  ② sdcpp-local     stable-diffusion.cpp sd-server（同机/本机进程）
//     GET /sdcpp/v1/capabilities 真探测；GET /sdapi/v1/loras 真发现可用权重；
//     POST /sdcpp/v1/img_gen 带 lora:[{ path:<相对 --lora-model-dir>, multiplier, is_high_noise }]
//     → {id}；GET /sdcpp/v1/jobs/{id} → result.images[0].b64_json。
//     本地 .safetensors 直接被本机引擎读到，是真正的「本地挂载生效」。
//  ③ openai-image    /v1/images/generations 兼容端点（硅基流动 / 自托管等）
//     只出基础图，不声明支持 LoRA；挂了风格时绝不假装权重生效。
//
// 硬规矩：本机 Node 仍不自己算扩散像素。要么连本机 sd-server 进程，要么连
// 托管图像服务；没引擎就明确报「未接入」，绝不把触发词拼进提示词冒充出图。
import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

export const ENGINE_DEFS = Object.freeze([
  { id: 'fal-flux-lora', label: 'fal.ai · FLUX.1 [dev] LoRA', loras: true,
    kind: 'hosted', note: '按请求把 LoRA URL + scale 交给服务端合并，权重真参与计算' },
  { id: 'sdcpp-local', label: 'stable-diffusion.cpp · 本机引擎', loras: true,
    kind: 'local', note: '本机 sd-server 直接读本地 .safetensors，结构化 lora 字段生效' },
  { id: 'openai-image', label: '通用图像端点', loras: false,
    kind: 'basic', note: '只出基础图；未声明支持 LoRA，挂风格时绝不假生效' },
]);

function localEndpoint(u) {
  try { const h = new URL(String(u || '')).hostname;
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch { return false; }
}

export function readConfig() {
  const home = (process.env.DSH_LORA_STORE || '').trim()
    || join((process.env.DSH_HOME || '/root/.dsh').trim() || '/root/.dsh', 'fork-lora');
  let cfg = {};
  try {
    const p = join(home, 'capabilities.json');
    if (existsSync(p)) cfg = JSON.parse(readFileSync(p, 'utf8'));
  } catch { /* 未注入或坏文件：按空配置走，不假装 */ }
  const env = (k) => (process.env[k] || '').trim();
  return {
    explicit: cfg.engine || env('DSH_IMAGE_ENGINE') || null,
    falKey: cfg.falKey || cfg.fal_key || env('DSH_FAL_KEY') || null,
    falEndpoint: (cfg.falEndpoint || env('DSH_FAL_ENDPOINT') || 'https://fal.run/fal-ai/flux-lora').replace(/\/+$/, ''),
    sdcppBase: (cfg.sdcppBase || env('DSH_SDCPP_BASE') || 'http://127.0.0.1:1234').replace(/\/+$/, ''),
    sdcppKey: cfg.sdcppKey || env('DSH_SDCPP_KEY') || null,
    endpoint: cfg.endpoint || env('DSH_MEDIA_ENDPOINT') || null,
    key: cfg.key || env('DSH_MEDIA_KEY') || null,
    model: cfg.model || env('DSH_MEDIA_MODEL') || null,
    label: cfg.label || (cfg.endpoint ? '环境注入的图像服务' : ''),
    loras: cfg.loras === true || env('DSH_MEDIA_LORAS') === '1',
    noAuth: cfg.noAuth === true || env('DSH_MEDIA_NOAUTH') === '1',
    maxLoras: Number(cfg.maxLoras || 3),
    timeoutMs: Number(cfg.timeoutMs || 180000),
    pollMs: Number(cfg.pollMs || 1200),
    probeMs: Number(cfg.probeMs || 1200),
    imageSize: cfg.imageSize || '1024x1024',
    steps: Number(cfg.steps || 8),
  };
}

/** 同步可见清单：凭据 / 端点是否配置，本机引擎是否已真探测到。 */
export function visibleEngines(cfg = readConfig(), probe = null) {
  return ENGINE_DEFS.map(d => {
    let configured = false, available = false, reason = '';
    if (d.id === 'fal-flux-lora') {
      configured = !!cfg.falKey;
      available = !!cfg.falKey;
      reason = cfg.falKey ? '已注入 FAL_KEY，可真传 loras' : '未注入 FAL_KEY（可由运行环境绑定，不需要用户手填 endpoint）';
    } else if (d.id === 'sdcpp-local') {
      configured = true; // 本机引擎不需要 Key，靠真探测
      available = !!(probe?.sdcpp?.ok);
      reason = probe?.sdcpp?.ok
        ? `本机 sd-server 可达 · ${probe.sdcpp.loraCount ?? 0} 个已发现 LoRA`
        : (probe?.sdcpp?.reason || '尚未探测到本机 sd-server（不假装可用）');
    } else {
      configured = !!cfg.endpoint;
      // 没有 Key 的通用端点几乎必然 401；不把它画成绿灯。
      // 自建无鉴权端点需要显式声明 DSH_MEDIA_NOAUTH=1，不能靠猜。
      // env() 是 readConfig() 的局部函数，这里只能读它已经合进 cfg 的值。
      const noAuth = cfg.noAuth === true || localEndpoint(cfg.endpoint);
      available = !!cfg.endpoint && (!!cfg.key || noAuth);
      // 通用端点是否支持按请求传 loras，只认环境里的显式声明；
      // 没声明就是不支持，挂风格会被拒绝，绝不靠猜。
      d = { ...d, loras: cfg.loras === true };
      reason = cfg.endpoint
        ? ((cfg.key || noAuth) ? '' : '端点已填但缺 API Key，判为未就绪；') +
          (cfg.loras ? '配置显式声明支持按请求传 loras' : '未声明支持 LoRA：挂风格会明确拒绝')
        : '未注入通用图像端点';
    }
    return { ...d, configured, available, reason };
  });
}

/** 真探测本机 sd-server：GET capabilities + GET loras，短超时，不产生费用。 */
export async function detectEngines(cfg = readConfig(), fetchImpl = globalThis.fetch) {
  const sdcpp = { ok: false, reason: '', loraCount: 0, loras: [], capabilities: null };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), cfg.probeMs);
    let resp;
    try {
      resp = await fetchImpl(cfg.sdcppBase + '/sdcpp/v1/capabilities', { signal: ctrl.signal });
    } finally { clearTimeout(timer); }
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const caps = await resp.json().catch(() => ({}));
    sdcpp.capabilities = caps && typeof caps === 'object' ? caps : null;
    // 真发现服务端可见的 LoRA：这些 path 才是 sdcpp 结构化字段能用的值。
    try {
      const ctrl2 = new AbortController();
      const t2 = setTimeout(() => ctrl2.abort(), cfg.probeMs);
      let r2;
      try { r2 = await fetchImpl(cfg.sdcppBase + '/sdapi/v1/loras', { signal: ctrl2.signal }); }
      finally { clearTimeout(t2); }
      if (r2.ok) {
        const list = await r2.json().catch(() => []);
        if (Array.isArray(list)) sdcpp.loras = list.filter(x => x && typeof x.path === 'string');
      }
    } catch { /* loras 列表读不到不影响 capabilities 探测结论 */ }
    sdcpp.loraCount = sdcpp.loras.length;
    sdcpp.ok = true;
    sdcpp.reason = '真 GET /sdcpp/v1/capabilities 通过';
  } catch (e) {
    sdcpp.reason = '本机 sd-server 不可达：' + String(e?.message ?? e);
  }
  const list = visibleEngines(cfg, { sdcpp });
  return { ok: true, at: new Date().toISOString(), sdcpp, engines: list };
}

/** 按真实可用性选一个引擎；explicit 指定的不可用时如实回退而不是硬用。 */
export function selectEngine(cfg = readConfig(), detection = null) {
  const list = detection?.engines || visibleEngines(cfg);
  const byId = (id) => list.find(x => x.id === id) || null;
  if (cfg.explicit) {
    const e = byId(cfg.explicit);
    if (e?.available) return { ...e, selectedBy: 'explicit' };
    // 显式指定但不可用：不假装，按自动顺序继续找，并把原因带上。
  }
  for (const id of ['fal-flux-lora', 'sdcpp-local', 'openai-image']) {
    const e = byId(id);
    if (e?.available) return { ...e, selectedBy: cfg.explicit ? 'fallback' : 'auto' };
  }
  return null;
}

/** 把本机 LoRA 解析成引擎真正认得的引用，缺引用就明说，绝不拼触发词糊弄。 */
export function refsFor(engine, loras, detection = null) {
  const refs = [], missing = [];
  for (const x of loras.slice(0, 3)) {
    if (engine.id === 'fal-flux-lora') {
      const url = x.sourceUrl;
      const usable = typeof url === 'string' && /^https?:\/\//i.test(url)
        && !/[?&](token|auth|sig|signature)=/i.test(url);
      if (!usable) {
        missing.push({ id: x.id, name: x.name,
          reason: '托管引擎要可公开访问的权重 URL；这个风格只有本机文件，没有服务端引用' });
        continue;
      }
      refs.push({ id: x.id, name: x.name, url, scale: x.scale, source: 'published-url' });
    } else if (engine.id === 'sdcpp-local') {
      const found = (detection?.sdcpp?.loras || []).find(d => {
        const a = basename(String(d.path || '')).replace(/\.safetensors$/i, '');
        const b = String(x.file || '').replace(/\.safetensors$/i, '');
        return a === b || String(d.name || '').replace(/\.safetensors$/i, '') === b;
      });
      if (!found) {
        missing.push({ id: x.id, name: x.name,
          reason: '本机 sd-server 的 /sdapi/v1/loras 里没发现这个权重文件；需把它放进 --lora-model-dir' });
        continue;
      }
      refs.push({ id: x.id, name: x.name, path: found.path, scale: x.scale, source: 'local-file' });
    } else {
      // 通用端点：保留旧链路的 loras 形状，但能力标称不支持，不进这里。
      refs.push({ id: x.id, name: x.name, path: x.path, file: x.file,
        sha256: x.sha256, scale: x.scale, source: 'local-file-unverified' });
    }
  }
  return { ok: missing.length === 0, refs, missing,
    note: missing.length ? '有风格没有引擎可访问引用，已阻止假挂载' : '每个选中风格都解析到了引擎认得的真实引用' };
}

/** 构造真实请求体；触发词只在引擎内部补，不给用户看。 */
export function buildRequest(engine, { prompt, loras, refs, cfg }) {
  const internalPrompt = (() => {
    const words = loras.map(x => x.trigger).filter(Boolean);
    return words.length ? prompt + ' · ' + words.join(', ') : prompt;
  })();
  if (engine.id === 'fal-flux-lora') {
    return {
      url: cfg.falEndpoint,
      headers: { 'content-type': 'application/json', authorization: 'Key ' + cfg.falKey },
      body: {
        prompt: internalPrompt, image_size: 'square_hd', num_inference_steps: 28,
        guidance_scale: 3.5, num_images: 1, output_format: 'png',
        loras: refs.map(r => ({ path: r.url, scale: r.scale })),
      },
      mode: 'single',
    };
  }
  if (engine.id === 'sdcpp-local') {
    const [w, h] = cfg.imageSize.split('x').map(Number);
    return {
      url: cfg.sdcppBase + '/sdcpp/v1/img_gen',
      headers: { 'content-type': 'application/json',
        ...(cfg.sdcppKey ? { authorization: 'Bearer ' + cfg.sdcppKey } : {}) },
      body: {
        prompt: internalPrompt, width: w || 1024, height: h || 1024,
        sample_params: { sample_steps: cfg.steps }, output_format: 'png',
        lora: refs.map(r => ({ path: r.path, multiplier: r.scale, is_high_noise: false })),
      },
      mode: 'job',
      jobUrl: (id) => cfg.sdcppBase + '/sdcpp/v1/jobs/' + encodeURIComponent(id),
    };
  }
  return {
    url: cfg.endpoint,
    headers: { 'content-type': 'application/json', ...(cfg.key ? { authorization: 'Bearer ' + cfg.key } : {}) },
    body: { prompt: internalPrompt, n: 1, size: cfg.imageSize, response_format: 'b64_json',
      ...(cfg.model ? { model: cfg.model } : {}),
      // 旧链路形状：引擎未声明 loras 支持时由 generate() 提前拒绝，不会走到这里带风格。
      ...(loras.length && cfg.loras ? { loras: loras.slice(0, cfg.maxLoras).map(x => ({
        path: x.path, file: x.file, id: x.id, scale: x.scale, sha256: x.sha256 })) } : {}) },
    mode: 'single',
  };
}

async function bytesFromResult(d, fetchImpl) {
  if (!d || typeof d !== 'object') throw new Error('服务返回体不可解析');
  const first = Array.isArray(d.data) ? d.data[0]
    : Array.isArray(d.images) ? d.images[0]
    : Array.isArray(d.output?.images) ? d.output.images[0] : null;
  if (first == null) throw new Error('服务没返回图片');
  const take = async (v) => {
    if (typeof v !== 'string') return null;
    if (/^data:image\//i.test(v)) {
      const b64 = v.slice(v.indexOf(',') + 1);
      return Buffer.from(b64, 'base64');
    }
    if (/^https?:\/\//i.test(v)) {
      const r = await fetchImpl(v);
      if (!r.ok) throw new Error('结果图片下载 HTTP ' + r.status);
      return Buffer.from(await r.arrayBuffer());
    }
    // 裸 base64（b64_json 也可能直接放在字符串里）
    if (/^[A-Za-z0-9+/=]{128,}$/.test(v)) return Buffer.from(v, 'base64');
    return null;
  };
  if (typeof first === 'string') {
    const b = await take(first);
    if (b) return b;
  } else if (typeof first === 'object') {
    for (const k of ['b64_json', 'url', 'data', 'image']) {
      if (first[k]) { const b = await take(first[k]); if (b) return b; }
    }
  }
  throw new Error('不认识的图片返回形态');
}

/** 真执行：单请求 / sdcpp 异步 job 轮询，状态实时回推。 */
export async function execute(engine, req, { cfg, fetchImpl = globalThis.fetch, onState = () => {} }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
  let resp;
  try {
    resp = await fetchImpl(req.url, { method: 'POST', headers: req.headers,
      body: JSON.stringify(req.body), signal: ctrl.signal });
  } finally { clearTimeout(timer); }
  if (!resp.ok) {
    const t = await resp.text().catch(() => '');
    throw new Error('图像服务 HTTP ' + resp.status + ' · ' + t.slice(0, 160));
  }
  const json = await resp.json();
  if (req.mode !== 'job') {
    const buf = await bytesFromResult(json, fetchImpl);
    return { buf, meta: { mode: 'single', engine: engine.id } };
  }
  const id = json?.id || json?.job?.id || json?.job_id;
  if (!id) throw new Error('sdcpp 没返回 job id');
  onState('running', '本机引擎已接收任务 · ' + id);
  const deadline = Date.now() + cfg.timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, cfg.pollMs));
    const jr = await fetchImpl(req.jobUrl(id));
    if (!jr.ok) throw new Error('任务查询 HTTP ' + jr.status);
    const j = await jr.json();
    const status = String(j?.status || j?.state || '').toLowerCase();
    if (status !== last) { last = status; onState('running', '本机引擎：' + status); }
    if (['completed', 'succeeded', 'done', 'success'].includes(status)) {
      const buf = await bytesFromResult(j?.result ?? j, fetchImpl);
      return { buf, meta: { mode: 'job', engine: engine.id, jobId: id } };
    }
    if (['failed', 'cancelled', 'error'].includes(status)) {
      throw new Error('本机引擎任务失败：' + String(j?.error?.message ?? j?.error ?? status));
    }
  }
  throw new Error('本机引擎任务超时');
}
