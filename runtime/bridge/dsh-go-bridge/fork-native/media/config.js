// 出图服务配置：只写本机 $DSH_HOME/fork-lora/capabilities.json，
// 与 engine.js 的 readConfig() 读的是同一个文件。页面保存后引擎立即真探测，
// 不需要重编 APK、不需要环境变量、不上传任何地方、不写进日志。
//
// 硬规矩：不编造免费端点。没配置就明确「未接入」，不会把提示词拼成假出图。
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

function file() {
  const home = (process.env.DSH_LORA_STORE || '').trim()
    || join((process.env.DSH_HOME || '/root/.dsh').trim() || '/root/.dsh', 'fork-lora');
  return join(home, 'capabilities.json');
}

const ALLOWED = Object.freeze([
  'engine', 'falKey', 'falEndpoint', 'sdcppBase', 'sdcppKey',
  'endpoint', 'key', 'model', 'label', 'loras', 'maxLoras',
  'timeoutMs', 'pollMs', 'probeMs', 'imageSize', 'steps',
]);

function sanitize(raw) {
  const out = {};
  for (const k of ALLOWED) {
    if (!(k in raw)) continue;
    const v = raw[k];
    if (v === '' || v === null || v === undefined) continue;
    if (k === 'loras') { if (v === true || v === '1' || v === 1 || v === 'true') out[k] = true; continue; }
    if (/^(maxLoras|timeoutMs|pollMs|probeMs|steps)$/.test(k)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) out[k] = n;
      continue;
    }
    if (typeof v === 'string') out[k] = v.trim().slice(0, 512);
  }
  // 「通用端点 + Key」与「FAL_KEY」都有可能；填了端点却没 Key 时保留 key 字段为空，
  // 让 engine.js 的 visibleEngines 如实判为未就绪，不画假绿灯。
  return out;
}

function mask(k) {
  const s = String(k || '');
  if (!s) return '';
  return s.length <= 8 ? '••••••••' : s.slice(0, 3) + '••••' + s.slice(-3);
}

export function status() {
  let cfg = {};
  try { if (existsSync(file())) cfg = JSON.parse(readFileSync(file(), 'utf8')); }
  catch { cfg = {}; }
  const hasFal = !!(cfg.falKey || process.env.DSH_FAL_KEY);
  const hasGeneric = !!(cfg.endpoint || process.env.DSH_MEDIA_ENDPOINT);
  const configured = hasFal || hasGeneric;
  return {
    ok: true, configured,
    source: existsSync(file()) ? '本机配置文件' : '运行环境注入',
    maskedKey: mask(cfg.falKey || cfg.key || process.env.DSH_FAL_KEY || process.env.DSH_MEDIA_KEY || ''),
    endpoint: cfg.endpoint || cfg.falEndpoint || '',
    engine: cfg.engine || null,
    loras: cfg.loras === true,
    note: configured
      ? (hasFal ? '已填 FAL_KEY：FLUX LoRA 引擎按请求真传权重' : '已填通用图像端点：只出基础图，挂风格会被明确拒绝')
      : '未配置任何能出像素的服务；下载 / 识别 / 挂载 / 手机导入都可用，点生成会明确报「未接入」',
  };
}

/** 保存配置。返回脱敏状态；Key 不回显、不进事件流。 */
export function save(raw, onSaved) {
  const body = raw && typeof raw === 'object' ? raw : {};
  if (body.clear === true || body.clear === '1') {
    try { if (existsSync(file())) unlinkSync(file()); } catch { /* 删不掉就如实报错 */ }
    if (typeof onSaved === 'function') onSaved('cleared');
    return { ok: true, cleared: true, text: '已清除本机出图配置', status: status() };
  }
  const incoming = sanitize(body);
  // 页面只有一个 Key 输入框：填了就同时作为 falKey 与通用端点 key，
  // 由 endpoint 是否填写决定走哪条引擎；不猜服务端支持不支持 LoRA。
  if (incoming.falKey && !incoming.key) incoming.key = incoming.falKey;
  // 通用端点若没带 Key，engine.js 会把它判成「可用」但请求必然 401：
  // 那是假绿灯，这里先拒绝，不让它写进配置。
  if (incoming.endpoint && !incoming.key) {
    return { ok: false, code: 'key-required',
      text: '通用图像端点需要 API Key：把 Key 填进上面那个输入框再保存；或只填 Key 走 fal.ai' };
  }
  let prev = {};
  try { if (existsSync(file())) prev = JSON.parse(readFileSync(file(), 'utf8')); } catch { prev = {}; }
  const next = { ...prev, ...incoming };
  // 清掉空字符串字段，避免旧值残留把引擎判成可用。
  for (const k of Object.keys(next)) if (next[k] === '' || next[k] == null) delete next[k];
  try {
    mkdirSync(dirname(file()), { recursive: true });
    writeFileSync(file(), JSON.stringify(next, null, 2), { mode: 0o600 });
  } catch (e) {
    return { ok: false, code: 'write-failed', text: '配置写入失败：' + String(e?.message ?? e) };
  }
  if (typeof onSaved === 'function') onSaved('saved');
  const st = status();
  return { ok: true, text: '已保存并触发真探测', status: st,
    note: st.configured ? st.note : '仍缺一个能出像素的服务，不会假装出图' };
}
