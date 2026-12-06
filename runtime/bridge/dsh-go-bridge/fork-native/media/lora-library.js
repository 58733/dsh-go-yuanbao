// 免费 LoRA 风格库：多源解析 → 许可门 → 真识别 → 质量门 → 挂载 → 多选 → 固定到对话。
// 颜色 / 画风就是 LoRA 权重本身，不是提示词标签；目录是索引，权重按需从公开平台取。
// 不训练、不练习、不攒偏好数据；存储目录由运行环境注入，不让用户手填 endpoint / bucket / 凭据。
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, rmSync, renameSync, copyFileSync,
  readdirSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename, dirname, resolve as resolvePath, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { identifyFile } from './safetensors.js';
import { recognitionOf, identifyImage } from './recognition.js';
import { resolveCandidate, searchOnline, probeSources, lookupByHash, licenseGate, qualityGate } from './catalog-sources.js';

const CATALOG = new URL('./catalog.json', import.meta.url);
const MAX_SELECT = 3;
const MAX_TOTAL_SCALE = 1.5;
const SCALE_MIN = 0.1;
const SCALE_MAX = 1.0;
const SCALE_STEP = 0.1;
const KIND_ORDER = { character: 0, concept: 1, color: 2, style: 3 };
// 下载是真异步的；AI 端工具必须能「等」到识别结果再回话，
// 而不是丢一句「已提交」就假装做完。每个 id 一个可落定的句柄。
const pending = new Map();
// 用户擦除时若下载还在飞，必须阻止它写回磁盘，否则「擦掉」会被后台覆盖回来。
const cancelled = new Set();
// 用户端重连补齐用：最近若干条 AI 动作，存在内存，不写进权重目录。
let aiLog = [];
function pushAiLog(type, text, extra = {}) {
  aiLog.push({ type, text, at: new Date().toISOString(), ...extra });
  if (aiLog.length > 40) aiLog = aiLog.slice(-40);
}

// 环境在模块加载之后才注入，绝不在顶层固化 DSH_HOME（曾因固化写错目录）。
function home() {
  return process.env.DSH_LORA_STORE || join(process.env.DSH_HOME || '/root/.dsh', 'fork-lora');
}
function store() { const d = home(); mkdirSync(d, { recursive: true }); return d; }
function stateFile() { return join(store(), 'library.json'); }
function tmpFile(id) { return join(store(), '.' + basename(id) + '.part'); }
function finalFile(id) { return join(store(), basename(id) + '.safetensors'); }
function viewsDir() { const d = join(store(), 'views'); mkdirSync(d, { recursive: true }); return d; }
function viewFile(id, ext) { return join(viewsDir(), basename(id) + '.' + ext); }
function workspace() {
  return process.env.DSH_WORKSPACE || join(process.env.DSH_HOME || '/root/.dsh', 'workspace');
}

/** 三项以上时按比例压回 ≤1.5，且每项不低于 0.1；避免第 3 个加入后总强度越界。 */
function clampScales(s) {
  const sum = () => s.ids.reduce((a, k) => a + (s.scales[k] || 0), 0);
  let t = sum();
  if (t <= MAX_TOTAL_SCALE + 1e-9) return;
  const f = MAX_TOTAL_SCALE / t;
  for (const k of s.ids) s.scales[k] = Math.max(SCALE_MIN, Math.min(SCALE_MAX, +((s.scales[k] || 0) * f).toFixed(2)));
  t = sum();
  if (t > MAX_TOTAL_SCALE + 1e-9) {
    const big = s.ids.slice().sort((a, b) => (s.scales[b] || 0) - (s.scales[a] || 0))[0];
    if (big) s.scales[big] = Math.max(SCALE_MIN, +(s.scales[big] - (t - MAX_TOTAL_SCALE)).toFixed(2));
  }
}
function quant(v) {
  const num = Number(v);
  // 不能用 `|| SCALE_MAX`：0 会被当成 falsy 错跳到 1.0（点最小格子时踩过）。
  const base = Number.isFinite(num) ? num : SCALE_MAX;
  const n = Math.round(base / SCALE_STEP) * SCALE_STEP;
  return Math.max(SCALE_MIN, Math.min(SCALE_MAX, +n.toFixed(1)));
}
function loadState() {
  try {
    const s = JSON.parse(readFileSync(stateFile(), 'utf8'));
    if (!s || !Array.isArray(s.mounted) || !Array.isArray(s.ids)) throw new Error('shape');
    if (!s.scales || typeof s.scales !== 'object') s.scales = {};
    return s;
  } catch {
    return { mounted: [], ids: [], scales: {}, pinned: false, tier: 'curated', updatedAt: null };
  }
}
function saveState(s) {
  s.updatedAt = new Date().toISOString();
  writeFileSync(stateFile(), JSON.stringify(s, null, 2));
}
function catalogData() { return JSON.parse(readFileSync(fileURLToPath(CATALOG), 'utf8')); }
const byId = (id) => catalogData().items.find(x => x.id === id) || null;

function emitDownload(emit, id, pct) { try { emit('download.progress', { id, pct }); } catch { /* ignore */ } }

/** 把源给的候选整理成真正可下载直链（Civitai 页面链接需换成版本下载端点）。 */
function normalizeUrl(c) {
  if (c.url && /^https?:\/\//i.test(c.url)) return c.url;
  if (c.needsVersionResolve && c.repo) {
    const m = String(c.repo).match(/modelVersionId=(\d+)/) || String(c.repo).match(/\/models\/(\d+)/);
    if (m) return 'https://civitai.com/api/download/models/' + m[1];
  }
  return null;
}

/** 后台下载：进度实时推 → 落地 → 许可门 → 真识别 → 质量门 → 入库。 */
async function runDownload(id, emit, running) {
  const item = byId(id);
  const tmp = tmpFile(id), out = finalFile(id);
  try {
    emitDownload(emit, id, 1);
    const r = await resolveCandidate(item);
    if (!r.ok) throw new Error('公开源全部解析失败：' + r.tried.join(' | '));
    const c = r.candidate;
    const url = normalizeUrl(c);
    if (!url) throw new Error('候选没有可下载直链（' + c.sourceId + '）');
    // 许可门在下载之前就拦，省下流量。平台声明优先；平台没给许可名时，
    // 用目录里登记的开放许可，并把「依据来自目录还是平台」如实标出来。
    const usage = { allowCommercialUse: c.allowCommercialUse, allowDerivatives: c.allowDerivatives };
    const effectiveLicense = c.license ?? item.license;
    const licenseSource = c.license ? 'platform' : 'catalog';
    const pre = licenseGate(effectiveLicense, usage);
    if (!pre.allow) throw new Error('许可门拦截：' + pre.reason);

    const resp = await fetch(url, { redirect: 'follow' });
    if (!resp.ok) throw new Error('权重下载 HTTP ' + resp.status);
    const total = Number(resp.headers.get('content-length')) || 0;
    const reader = resp.body?.getReader?.();
    if (!reader) throw new Error('运行环境不支持流式下载');
    const chunks = [];
    let got = 0, last = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      got += value.length;
      const pct = total ? Math.min(99, Math.floor(got / total * 100)) : Math.min(95, got / 8192);
      if (pct - last >= 4) { last = pct; emitDownload(emit, id, pct); }
    }
    writeFileSync(tmp, Buffer.concat(chunks));
    const bytes = statSync(tmp).size;
    const info = identifyFile(tmp);
    const raw = readFileSync(tmp);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    // 质量门：许可 / 大小 / 识别 / rank / SHA256 一致性，任一不过可见失败。
    const gate = qualityGate({ bytes, info, declaredSha256: c.sha256, sha256,
      license: effectiveLicense, usage, trigger: c.trigger });
    if (!gate.ok) { rmSync(tmp, { force: true }); throw new Error('质量门拦截 [' + gate.code + ']：' + gate.text); }
    if (cancelled.has(id)) {
      rmSync(tmp, { force: true });
      const p = pending.get(id);
      if (p) { pending.delete(id); p.resolve({ ok: false, id, code: 'cancelled', text: '用户已擦除这个风格，下载结果不再写回' }); }
      emit('download.failed', { id, text: '用户已擦除，下载结果已丢弃' });
      return;
    }
    rmSync(out, { force: true });
    renameSync(tmp, out);

    const s = loadState();
    const row = {
      id, name: item.name, base: item.base, kind: item.kind, color: !!item.color,
      trigger: info.trigger || c.trigger || item.trigger, license: effectiveLicense,
      licenseSource, licenseReason: pre.reason, licenseAllow: true, free: true,
      rank: info.rank, alpha: info.alpha,
      baseHint: info.baseHint ?? c.base ?? null, triggerFromWeight: info.trigger ?? null,
      format: info.format, bytes, sha256, repo: c.repo, file: c.file ?? basename(url),
      // 下载当时真解析出来、真下成功的直链：托管引擎用得到。
      // 只是引用，不是权重本体；本地文件仍在 finalFile(id)。
      sourceUrl: url, sourceUrlKind: c.sourceId, sourceUrlOkAt: new Date().toISOString(),
      sourceId: c.sourceId, summary: info.summary, quality: gate.tier, warnings: gate.warnings,
      recommendedWeight: item.recommendedWeight ?? 0.8,
      verifiedBy: 'safetensors-header+quality-gate', mountedAt: new Date().toISOString(),
    };
    // 识别率是真数出来的字段覆盖率，行里存一份，UI 不自己编百分比。
    row.recognition = recognitionOf(info, row);
    s.mounted = [...s.mounted.filter(x => x.id !== id), row];
    saveState(s);
    emitDownload(emit, id, 100);
    const summaryText = `${item.name} 已下载到本机并识别通过（${row.recognition.wLabel} · 识别率 ${(row.recognition.confidence * 100).toFixed(0)}%）`;
    pushAiLog('recognize.done', summaryText, { id, sourceId: c.sourceId });
    emit('recognize.done', {
      id, name: item.name, summary: row.summary, bytes, sha256: sha256.slice(0, 16),
      sourceId: c.sourceId, license: row.license, licenseSource, licenseReason: pre.reason,
      recognition: row.recognition, warnings: gate.warnings,
      summaryText, path: out,
      mounted: s.mounted.map(x => ({ id: x.id, rank: x.rank, recognition: x.recognition?.confidence ?? null })),
    });
    // AI 工具拿到的是真实落盘 + 真实识别结果，不是「已提交」。
    const p = pending.get(id);
    if (p) { pending.delete(id); p.resolve({ ok: true, id, row, text: summaryText, path: out }); }
  } catch (e) {
    rmSync(tmp, { force: true });
    const text = String(e?.message ?? e);
    pushAiLog('download.failed', `${id} 下载失败：${text}`, { id });
    emit('download.failed', { id, text });
    const p = pending.get(id);
    if (p) { pending.delete(id); p.resolve({ ok: false, id, text, code: 'download-failed' }); }
  } finally {
    running.delete(id);
    cancelled.delete(id);
    // 兜底：任何没走到 resolve 的路径都给 AI 一个明确结果，绝不永远挂着。
    const p = pending.get(id);
    if (p) {
      pending.delete(id);
      p.resolve({ ok: false, id, code: 'download-incomplete', text: '下载未落定，请检查本机存储或重试' });
    }
  }
}

export function createLibrary({ emit }) {
  const running = new Set();
  const data = catalogData();

  function state() {
    const s = loadState();
    return {
      ok: true, count: data.count, bases: data.bases, kinds: data.kinds, tiers: data.tiers,
      licensePolicy: data.licensePolicy, sources: data.sources,
      mounted: s.mounted, ids: s.ids, scales: s.scales, pinned: !!s.pinned,
      tier: s.tier ?? 'curated', maxSelect: MAX_SELECT, maxTotalScale: MAX_TOTAL_SCALE,
      scaleMin: SCALE_MIN, scaleMax: SCALE_MAX, scaleStep: SCALE_STEP,
      running: [...running], aiSteps: aiLog.slice(-12),
      views: s.mounted.filter(x => x.view?.image).length,
    };
  }
  function catalog(q) {
    const base = q.get('base') || 'all', kind = q.get('kind') || 'all',
      tier = q.get('tier') || 'all', term = (q.get('q') || '').toLowerCase();
    let items = data.items.filter(x => (base === 'all' || x.base === base)
      && (kind === 'all' || x.kind === kind)
      && (tier === 'all' || x.tier === tier)
      && (!term || (x.name + x.slug + x.tags + x.trigger).toLowerCase().includes(term)));
    items = items.slice().sort((a, b) => b.score - a.score);
    return { ok: true, count: data.count, items, total: items.length,
      bases: data.bases, kinds: data.kinds, tiers: data.tiers, disclaimer: data.disclaimer };
  }
  function setTier(q) {
    const t = q.get('tier');
    if (!['curated', 'community', 'all'].includes(t)) return { ok: false, code: 'bad-tier' };
    const s = loadState(); s.tier = t; saveState(s);
    return { ok: true, tier: t };
  }
  function sources() { return { ok: true, sources: data.sources, policy: data.licensePolicy }; }
  async function online(q) { return searchOnline(q.get('q'), q.get('base')); }
  async function probe() { return probeSources(); }
  async function lookup(q) { return lookupByHash(q.get('sha256')); }

  /** AI / 用户自行上传：工作区相对路径 → 同一个真识别器 → 质量门 → 挂载。 */
  // ---- 手机导入：proot 把 /sdcard 绑定到手机公共存储，引擎侧能直接读。
  // 不弹系统选文件窗口、不走外网、不依赖 AI 有没有文件工具。
  const PHONE_DIRS = [
    '/sdcard/Download', '/storage/emulated/0/Download',
    '/sdcard/Documents', '/storage/emulated/0/Documents',
    '/sdcard', '/storage/emulated/0',
  ];
  function phoneRoots() {
    const extra = String(process.env.DSH_PHONE_DIRS || '').split(',').map(x => x.trim()).filter(Boolean);
    return [...new Set([...extra, ...PHONE_DIRS])];
  }
  function phoneFiles() {
    const files = [], seen = new Set();
    for (const root of phoneRoots()) {
      if (!existsSync(root)) continue;
      let names = [];
      try { names = readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const d of names) {
        if (!d.isFile() || !/\.safetensors$/i.test(d.name)) continue;
        // 二级目录也扫一层（浏览器常下到 Download/xxx/ 里）
        const p = join(root, d.name);
        if (seen.has(p)) continue;
        seen.add(p);
        let bytes = 0;
        try { bytes = statSync(p).size; } catch { continue; }
        if (bytes < 4096) continue;   // 错误页 / 未下完，不列出来骗人
        files.push({ name: d.name, path: p, dir: root, bytes,
          mb: +(bytes / 1048576).toFixed(1) });
        if (files.length >= 60) break;
      }
      // 一层子目录
      for (const d of names) {
        if (!d.isDirectory() || files.length >= 60) continue;
        const sub = join(root, d.name);
        let inner = [];
        try { inner = readdirSync(sub, { withFileTypes: true }); } catch { continue; }
        for (const f of inner) {
          if (!f.isFile() || !/\.safetensors$/i.test(f.name)) continue;
          const fp = join(sub, f.name);
          if (seen.has(fp)) continue;
          seen.add(fp);
          let bytes = 0;
          try { bytes = statSync(fp).size; } catch { continue; }
          if (bytes < 4096) continue;
          files.push({ name: f.name, path: fp, dir: sub, bytes,
            mb: +(bytes / 1048576).toFixed(1) });
          if (files.length >= 60) break;
        }
      }
      if (files.length >= 60) break;
    }
    return { ok: true, files, roots: phoneRoots().filter(existsSync),
      reason: files.length ? null : '手机公共存储里没找到 .safetensors；用浏览器下好一个放进「下载」目录，再点重新扫描' };
  }
  /** 只允许导入 phoneFiles() 列出来的绝对路径，防目录穿越。 */
  function importPhone(q) {
    const src = String(q.get('path') || '').trim();
    if (!src || !isAbsolute(src)) return { ok: false, code: 'bad-path', text: '只收扫描结果里的绝对路径' };
    if (!/\.safetensors$/i.test(src)) return { ok: false, code: 'bad-format', text: '只收 .safetensors' };
    let real = '';
    try { real = realpathSync(src); } catch { return { ok: false, code: 'not-found', text: '文件不存在或已被移走' }; }
    const allowed = phoneRoots().some(root => {
      if (!existsSync(root)) return false;
      let r = root; try { r = realpathSync(root); } catch { /* 用原路径 */ }
      return real === r || real.startsWith(r.endsWith(sep) ? r : r + sep);
    });
    if (!allowed) return { ok: false, code: 'outside-phone', text: '路径不在手机公共存储白名单内，已拒绝' };
    // 拷进工作区相对路径，再走与手动上传完全相同的真识别/许可/质量门。
    const dest = join(workspace(), 'loras');
    mkdirSync(dest, { recursive: true });
    const name = basename(real).replace(/[^A-Za-z0-9._-]/g, '_');
    const out = join(dest, name);
    try { copyFileSync(real, out); } catch (e) {
      return { ok: false, code: 'copy-failed', text: '拷进工作区失败：' + String(e?.message ?? e) };
    }
    const local = new URLSearchParams();
    local.set('path', 'loras/' + name);
    local.set('name', String(q.get('name') || name.replace(/\.safetensors$/i, '')).slice(0, 60));
    local.set('base', String(q.get('base') || 'flux'));
    local.set('kind', String(q.get('kind') || 'style'));
    local.set('weight', String(q.get('weight') || '0.7'));
    const r = importLocal(local);
    if (r.ok) {
      pushAiLog('phone.import', '从手机目录导入 ' + name + ' 并识别通过', { id: r.id });
      emit('phone.import', { id: r.id, name, text: '从手机下载目录导入成功' });
    }
    return r;
  }

  function importLocal(q) {
    const src = String(q.get('path') || '').trim();
    const name = String(q.get('name') || '').trim() || basename(src).replace(/\.safetensors$/i, '');
    if (!src) return { ok: false, code: 'missing-path' };
    if (isAbsolute(src) || src.includes('..')) return { ok: false, code: 'bad-path', text: '只收工作区相对路径，拒绝绝对路径 / 目录穿越' };
    if (!/\.safetensors$/i.test(src)) return { ok: false, code: 'bad-format', text: '只收 .safetensors' };
    const p = resolvePath(workspace(), src);
    if (!existsSync(p)) return { ok: false, code: 'not-found', text: '工作区里没有这个文件' };
    const info = identifyFile(p);
    const raw = readFileSync(p);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    const lic = q.get('license') || 'cc-by-4.0';
    const gate = qualityGate({ bytes: raw.length, info, sha256, license: lic,
      trigger: q.get('trigger') || info.trigger });
    if (!gate.ok) return { ok: false, code: gate.code, text: gate.text };
    const id = 'local-' + sha256.slice(0, 12);
    const out = finalFile(id);
    if (p !== out) copyFileSync(p, out);
    const s = loadState();
    const row = {
      id, name, base: q.get('base') || info.baseHint || 'unknown', kind: q.get('kind') || 'style',
      color: q.get('color') === '1', trigger: q.get('trigger') || info.trigger || '',
      license: lic, licenseAllow: true, free: true, rank: info.rank, alpha: info.alpha,
      baseHint: info.baseHint ?? null, triggerFromWeight: info.trigger ?? null,
      format: info.format, bytes: raw.length, sha256, repo: 'local-import', file: basename(src),
      sourceId: 'local-import', summary: info.summary, quality: gate.tier, warnings: gate.warnings,
      recommendedWeight: quant(q.get('weight') || 0.8),
      verifiedBy: 'safetensors-header+quality-gate', mountedAt: new Date().toISOString(),
      imported: true, sourceUrl: null, sourceUrlKind: null,
      note: '本机导入文件没有服务端可访问引用；托管引擎用不了，本机 sd-server 可以用',
    };
    row.recognition = recognitionOf(info, row);
    s.mounted = [...s.mounted.filter(x => x.id !== id), row];
    saveState(s);
    const summaryText = `${name} 已存入本机风格库并识别通过（${row.recognition.wLabel} · 识别率 ${(row.recognition.confidence * 100).toFixed(0)}%）`;
    pushAiLog('recognize.done', summaryText, { id, sourceId: 'local-import' });
    emit('recognize.done', { id, name, summary: row.summary, bytes: row.bytes,
      sha256: sha256.slice(0, 16), sourceId: 'local-import',
      recognition: row.recognition, summaryText, path: out,
      mounted: s.mounted.map(x => ({ id: x.id, rank: x.rank, recognition: x.recognition?.confidence ?? null })) });
    return { ok: true, id, row, text: summaryText, path: out,
      note: '自行上传的权重同样过了真识别 + 许可门 + 质量门，不是只读登记' };
  }

  /** AI 给某个已挂载风格备注 + 上传风格视图：图片必须真识别，不允许挂坏图。 */
  function annotate(q) {
    const id = q.get('id');
    const s = loadState();
    const row = s.mounted.find(x => x.id === id);
    if (!row) return { ok: false, code: 'not-mounted', text: '这个风格还没下载到本机，先下载或导入再备注' };
    const note = String(q.get('note') || '').trim().slice(0, 300);
    const src = String(q.get('image') || '').trim();
    if (!src) {
      // 只写文字备注也算一次真实更新，不假装换了图。
      row.view = { ...(row.view || {}), note, by: q.get('by') || 'AI', at: new Date().toISOString() };
      saveState(s);
      pushAiLog('view.updated', `AI 给「${row.name}」写了备注：${note || '（空）'}`, { id });
      emit('view.updated', { id, name: row.name, note, view: row.view });
      return { ok: true, id, view: row.view, text: `已给「${row.name}」写备注` };
    }
    if (isAbsolute(src) || src.includes('..') || /^https?:\/\//i.test(src)) {
      return { ok: false, code: 'bad-image-path', text: '只收工作区相对路径，拒绝绝对路径 / 外链 / 目录穿越' };
    }
    const p = resolvePath(workspace(), src);
    if (!existsSync(p)) return { ok: false, code: 'image-not-found', text: '工作区里没有这张图' };
    const buf = readFileSync(p);
    const img = identifyImage(buf);
    if (!img.ok) return { ok: false, code: 'image-identify-failed', text: '风格视图图片识别失败：' + img.reason };
    const ext = img.mime === 'image/jpeg' ? 'jpg' : img.mime === 'image/webp' ? 'webp'
      : img.mime === 'image/gif' ? 'gif' : 'png';
    // 复制进风格库自己的目录：原图删掉/换掉也不影响用户端卡片。
    const dest = viewFile(id, ext);
    writeFileSync(dest, buf);
    for (const old of ['png','jpg','webp','gif']) if (viewFile(id, old) !== dest) rmSync(viewFile(id, old), { force: true });
    row.view = {
      image: `/dsh-go/fork/lora/api/view/asset?id=${encodeURIComponent(id)}`,
      asset: dest, mime: img.mime, w: img.w, h: img.h, bytes: img.bytes,
      note, by: q.get('by') || 'AI', at: new Date().toISOString(),
      recognition: { ok: true, method: 'magic-bytes+dimension', w: img.w, h: img.h, mime: img.mime },
    };
    saveState(s);
    const text = `「${row.name}」的风格视图已更新（${img.w}×${img.h} ${img.mime}）${note ? ' · ' + note : ''}`;
    pushAiLog('view.updated', text, { id });
    emit('view.updated', { id, name: row.name, note, view: row.view, text });
    return { ok: true, id, view: row.view, text,
      note: '图片经 magic bytes + 尺寸真识别后复制到风格库自己的目录，用户端直接能看到、能直接用' };
  }
  /** 同源读风格视图，供卡片 <img> 直接用；不落外链、不经过 CDN。 */
  function viewAsset(q) {
    const id = q.get('id');
    const row = loadState().mounted.find(x => x.id === id);
    if (!row?.view?.asset || !existsSync(row.view.asset)) return null;
    return { buf: readFileSync(row.view.asset), mime: row.view.mime, bytes: statSync(row.view.asset).size };
  }
  function aiSteps() { return { ok: true, steps: aiLog.slice(-24), count: aiLog.length }; }

  function startDownload(id, item) {
    // 已经挂载就直接给真结果，不重复下载；已经有人在下载就复用同一个句柄，
    // 避免 AI 连点两次把同一个文件写两遍。
    const mountedRow = loadState().mounted.find(x => x.id === id);
    if (mountedRow && existsSync(finalFile(id))) {
      return Promise.resolve({ ok: true, id, row: mountedRow, alreadyMounted: true,
        text: `${item.name} 已在本机，直接可用`, path: finalFile(id) });
    }
    if (pending.has(id)) return pending.get(id).promise;
    if (!item.licenseAllow) {
      const g = licenseGate(item.license);
      return Promise.resolve({ ok: false, code: 'license-review', text: g.reason, id });
    }
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    pending.set(id, { promise, resolve });
    cancelled.delete(id);
    running.add(id);
    pushAiLog('download.start', `AI 正在下载 ${item.name}（${item.sources.map(s => s.kind).join(' / ')}）`, { id });
    emit('download.start', { id, name: item.name, sources: item.sources.map(s => s.kind) });
    setImmediate(() => { runDownload(id, emit, running).catch(() => {}); });
    return promise;
  }
  /** 用户端「点一下下载」：立即返回，进度走 SSE。 */
  function download(q) {
    const id = q.get('id');
    const item = byId(id);
    if (!id || !item) return { ok: false, code: 'unknown-id' };
    if (running.has(id) || pending.has(id)) return { ok: true, alreadyRunning: true, id };
    if (loadState().mounted.some(x => x.id === id)) return { ok: true, alreadyMounted: true, id };
    if (!item.licenseAllow) {
      const g = licenseGate(item.license);
      return { ok: false, code: 'license-review', text: g.reason };
    }
    startDownload(id, item).catch(() => {});
    return { ok: true, started: true, id, sources: item.sources.map(s => s.kind),
      note: '按源顺序尝试；进度、许可判定、识别与质量门结果都由 SSE 实时推送' };
  }
  /** AI 端专属：等下载 + 识别 + 落盘全部真做完，才回话。绝不「已提交」就算完。 */
  function downloadAndWait(q) {
    const id = q.get('id');
    const item = byId(id);
    if (!id || !item) return Promise.resolve({ ok: false, code: 'unknown-id', text: '目录里没有这个风格 id' });
    return startDownload(id, item);
  }
  function remove(q) {
    const id = q.get('id');
    const s = loadState();
    s.mounted = s.mounted.filter(x => x.id !== id);
    s.ids = s.ids.filter(x => x !== id);
    delete s.scales[id];
    rmSync(finalFile(id), { force: true });
    for (const ext of ['png','jpg','webp','gif']) rmSync(viewFile(id, ext), { force: true });
    // 同时删本地权重文件：擦掉就是真擦掉，下次生成绝不会还带着它。
    cancelled.add(id);
    const p = pending.get(id);
    if (p) { pending.delete(id); p.resolve({ ok: false, id, code: 'removed', text: '风格已被用户擦除' }); }
    saveState(s);
    pushAiLog('selection.cleared', `已擦除 ${id} 的本地权重与选择`, { id });
    emit('selection.changed', { ids: s.ids, scales: s.scales, cleared: [id], removeFiles: true });
    return { ok: true, ids: s.ids, cleared: [id] };
  }
  /** 多选硬规则：≤3、同基座、单项 0.1–1.0、默认总强度 ≤1.5、角色在前画风在后。 */
  function select(q) {
    const s = loadState();
    if (q.get('clear') === '1') {
      const cleared = s.ids.slice();
      s.ids = []; s.scales = {}; saveState(s);
      // 只清空「当前选择」，本地权重文件留着复用；生成时现读选择，旧风格零残留。
      pushAiLog('selection.cleared', cleared.length ? `已清空选择：${cleared.join(', ')}` : '选择本来就是空的', { cleared });
      emit('selection.changed', { ids: [], scales: {}, cleared, removeFiles: false });
      return { ok: true, ids: [], scales: {}, cleared };
    }
    const id = q.get('id');
    if (!id) return { ok: false, code: 'missing-id' };
    const total = () => +s.ids.reduce((a, k) => a + (s.scales[k] || 0), 0).toFixed(2);
    // 取消选择必须永远可用：哪怕权重文件被手工删了，也要能把选择擦干净，
    // 否则「擦掉换风格」会卡在 not-mounted，旧风格就赖着不走。
    if (q.get('off') === '1') {
      const cleared = s.ids.includes(id) ? [id] : [];
      s.ids = s.ids.filter(x => x !== id); delete s.scales[id];
      saveState(s);
      pushAiLog('selection.cleared', cleared.length ? `已擦除选择 ${id}` : `${id} 本来就没被选中`, { cleared });
      emit('selection.changed', { ids: s.ids, scales: s.scales, cleared, removeFiles: false });
      return { ok: true, ids: s.ids, scales: s.scales, cleared, totalScale: total() };
    }
    const mounted = s.mounted.find(x => x.id === id);
    if (!mounted) {
      if (!byId(id)) return { ok: false, code: 'unknown-id', text: '目录里没有这个风格 id' };
      return { ok: false, code: 'not-mounted', text: '请先下载并识别通过再选择，未挂载的风格不会假装生效' };
    }
    if (s.ids.includes(id)) {
      return { ok: true, ids: s.ids, scales: s.scales, cleared: [], totalScale: total() };
    }
    if (s.ids.length >= MAX_SELECT) return { ok: false, code: 'too-many', text: '一次最多 3 个风格，先取消一个' };
    const first = s.mounted.find(x => x.id === s.ids[0]);
    if (first && first.base !== mounted.base) {
      return { ok: false, code: 'base-mismatch', text: '同一次生成必须同基座：已选 ' + first.base + '，这个属于 ' + mounted.base };
    }
    // 权重文件不在本机就不让选：避免「看着选中了，出图时才报错」。
    if (!existsSync(finalFile(id))) {
      return { ok: false, code: 'missing-weight-file', text: '这个风格的本地权重文件不在了，请重新下载' };
    }
    s.ids.push(id);
    // 用社区惯例的推荐权重（0.5 / 0.6 / … / 1.0），量化到 0.1 精度。
    const rest = MAX_TOTAL_SCALE - s.ids.slice(0, -1).reduce((a, k) => a + (s.scales[k] || 0), 0);
    s.scales[id] = quant(Math.min(mounted.recommendedWeight ?? SCALE_MAX, Math.max(SCALE_MIN, rest)));
    const order = (a, b) => (KIND_ORDER[(s.mounted.find(x => x.id === a) || {}).kind] ?? 9)
      - (KIND_ORDER[(s.mounted.find(x => x.id === b) || {}).kind] ?? 9);
    s.ids.sort(order);
    clampScales(s);
    saveState(s);
    pushAiLog('selection.changed', `已挂载 ${mounted.name} 到当前生成（强度 ${s.scales[id].toFixed(1)}）`, { id });
    emit('selection.changed', { ids: s.ids, scales: s.scales, cleared: [], removeFiles: false });
    return { ok: true, ids: s.ids, scales: s.scales, cleared: [], totalScale: total() };
  }
  /** 精度 0.1–1.0：hi / lo 步进，set 直接点 10 格里的某一格。 */
  function scale(q) {
    const id = q.get('id'), a = q.get('a'), v = q.get('v');
    const s = loadState();
    if (!s.ids.includes(id)) return { ok: false, code: 'not-selected' };
    if (a === 'rm') return remove({ get: k => k === 'id' ? id : null });
    let next = s.scales[id] ?? SCALE_MAX;
    if (a === 'set') next = quant(v);
    else if (a === 'hi') next = quant(next + SCALE_STEP);
    else if (a === 'lo') next = quant(next - SCALE_STEP);
    else return { ok: false, code: 'bad-action' };
    s.scales[id] = next; saveState(s);
    const total = +s.ids.reduce((t, k) => t + (s.scales[k] || 0), 0).toFixed(2);
    const warning = total > MAX_TOTAL_SCALE ? '总强度已超过 1.5，出图可能过拟合；可自行调低' : null;
    emit('selection.changed', { ids: s.ids, scales: s.scales, warning });
    return { ok: true, scale: next, totalScale: total, warning,
      note: '单项精度 0.1–1.0，步进 0.1；这是真正传给图像服务的 LoRA strength' };
  }
  function pin(q) {
    const s = loadState();
    s.pinned = q.get('on') !== '0';
    saveState(s);
    return { ok: true, pinned: s.pinned, note: '固定后，任何生成请求由服务端自动带选中风格，不依赖模型支持工具调用' };
  }
  /** 给对话用的指令：只留用户写的指示词。
   *  风格、强度、触发词全部由服务端在生成时注入，用户一个字都不用填。
   *  触发词是引擎内部辅助，绝不再出现在指令 / 卡片 / 对话里。 */
  function instruction(q) {
    const s = loadState();
    const prompt = (q.get('prompt') || '').trim();
    const ids = s.ids;
    const rows = ids.map(id => s.mounted.find(x => x.id === id)).filter(Boolean);
    const text = prompt ? '/image ' + prompt : '/image <写你的指示词>';
    return {
      ok: true, text, ids, scales: s.scales, pinned: !!s.pinned,
      effective: rows.length > 0 && rows.every(x => !!x.sha256),
      // 下面是给引擎 / 自检用的内部字段，UI 不展示。
      internal: { loras: ids.map(id => ({ id, scale: quant(s.scales[id] ?? 1.0) })),
        triggers: rows.map(x => x.triggerFromWeight || x.trigger).filter(Boolean) },
      note: '已选风格与强度由服务端注入生成请求；用户只写指示词，不需要任何触发词',
    };
  }
  /** 供生成器取用：只返回已识别、已落盘、同基座的条目。 */
  function active() {
    const s = loadState();
    const rows = s.ids.map(id => s.mounted.find(x => x.id === id))
      .filter(Boolean)
      // 文件被手工删掉就不算「已挂载」，避免请求带一个不存在的 loras 路径。
      .filter(x => existsSync(finalFile(x.id)));
    return rows.map(x => ({
      id: x.id, name: x.name, base: x.base, kind: x.kind, color: !!x.color,
      trigger: x.triggerFromWeight || x.trigger, scale: quant(s.scales[x.id] ?? 1.0),
      path: finalFile(x.id), file: basename(finalFile(x.id)),
      sha256: x.sha256, license: x.license, bytes: x.bytes,
      // 托管引擎要可访问 URL；本机引擎直接读 path。两者都是真数据。
      sourceUrl: x.sourceUrl ?? null, sourceUrlKind: x.sourceUrlKind ?? null,
      imported: !!x.imported,
    }));
  }
  return { state, catalog, setTier, sources, online, probe, lookup, importLocal, phoneFiles, importPhone,
    download, downloadAndWait, remove, select, scale, pin, instruction, active,
    annotate, viewAsset, aiSteps, mounted: () => loadState().mounted };
}
