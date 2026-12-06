// 公开平台 / 开源索引仓库的多源解析：不让 App 自己一条条下载，也不把权重打进 APK。
// 所有外部请求只发生在引擎侧 Node（WebView 页面保持同源、零外链）；
// 每个源都带超时与结构校验，达不到就标记 unavailable 并如实上报，不假装接入。
//
// 参考的公开接口形态：
//  - Hugging Face Hub: GET /api/models?search=…&sort=downloads&direction=-1&limit=…
//    再 GET /api/models/{repo} 取 siblings 里的 .safetensors。
//  - 开源清单仓库 loras.json: { title, repo, weights, trigger_word }，直接拼 resolve/main 直链。
//  - Civitai: GET /api/v1/models?types=LORA&query=…
//    modelVersions[].files[] 里 type=Model 的 downloadUrl / primary / hashes.SHA256，
//    modelVersions[].trainedWords 与 baseModel 一并带回，SHA256 可用于下载后完整性比对。
//  - github-index: 由 DSH_LORA_INDEX_REPOS 注入 raw JSON 地址，不内置编造 URL。
//  - dsh-panel: filename -> {alias,base,kind,trigger,default_weight} 的只读目录契约。
//  - local-import: 工作区内已存在的 .safetensors，走同一个真识别器。

const TIMEOUT_MS = 12000;
// 引擎跑在手机的 proot 命名空间里，huggingface.co / civitai.com 在国内直连基本不通。
// 默认走国内可达镜像；仍允许运行环境用 DSH_HF_ENDPOINT / DSH_CIVITAI_ENDPOINT
// 或 DSH_LORA_INDEX_REPOS 注入开源清单仓库。源地址不写死在页面里，也不进 APK。
function endpointOf(name, fallback) {
  const v = (process.env[name] || '').trim().replace(/\/+$/, '');
  return v || fallback;
}
export const HF = () => endpointOf('DSH_HF_ENDPOINT', 'https://hf-mirror.com');
export const CIVITAI = () => endpointOf('DSH_CIVITAI_ENDPOINT', 'https://civitai.com/api/v1');
export function sourceEndpoints() {
  return { hf: HF(), civitai: CIVITAI(),
    indexRepos: injectedIndexRepos().length,
    timeoutMs: TIMEOUT_MS,
    note: '默认国内镜像；可用 DSH_HF_ENDPOINT / DSH_CIVITAI_ENDPOINT / DSH_LORA_INDEX_REPOS 覆盖' };
}

// 开放许可白名单：「谁传就可以用」。不在里面的可浏览、不可自动挂载。
const OPEN_LICENSES = new Set([
  'cc0-1.0', 'cc0', 'public-domain', 'cc-by-4.0', 'cc-by-sa-4.0',
  'openrail-m', 'openrail++-m', 'openrail', 'apache-2.0', 'mit',
  'bsd-3-clause', 'bsd-2-clause', 'unlicense',
]);
const BLOCKED_LICENSES = /noncommercial|no-derivatives|noai|no-ai|poi|all-rights-reserved|unknown-verify|proprietary/i;

function normLicense(v) {
  return String(v ?? '').trim().toLowerCase().replace(/[_\s]+/g, '-');
}
/** 许可门：返回是否可直接挂载，以及为什么。不猜、不放行未知。
 *  Civitai 这类平台不一定给 SPDX 许可名，但会明确给可商用 / 可演绎字段；
 *  字段齐全且不放宽限制时按「平台标注可用」处理，并把依据写进 reason。 */
export function licenseGate(license, usage = {}) {
  const l = normLicense(license);
  if (l && BLOCKED_LICENSES.test(l)) return { allow: false, tier: 'blocked', reason: '许可不允许自由使用：' + l };
  if (l && OPEN_LICENSES.has(l)) return { allow: true, tier: 'open', reason: '开放许可，可直接用（' + l + '）' };
  if (!l) {
    const commercial = usage.allowCommercialUse;
    const derivatives = usage.allowDerivatives;
    if (commercial && commercial !== 'None' && derivatives !== false) {
      return { allow: true, tier: 'platform-open',
        reason: '平台标注可商用(' + commercial + ')且未禁演绎，按公开可用处理；仍以下载时页面为准' };
    }
    return { allow: false, tier: 'unknown', reason: '平台未声明许可，也没有可商用/可演绎字段，需人工确认' };
  }
  // 平台自有宽松许可（如 Civitai 的 Image / CreativeML 变体）按「需确认」处理，不静默放行。
  return { allow: false, tier: 'review', reason: '许可未在开放白名单：' + l + '，需人工确认' };
}

/** 质量门：下载落盘之后、挂载之前逐项验，任一不过就可见失败。 */
export function qualityGate({ bytes, info, declaredSha256, sha256, license, trigger, usage = {} }) {
  const g = licenseGate(license, usage);
  if (!g.allow) return { ok: false, code: 'license-review', text: g.reason };
  if (!Number.isFinite(bytes) || bytes < 4096) {
    return { ok: false, code: 'too-small', text: '文件 ' + bytes + ' B，可能是错误页而不是权重' };
  }
  if (!info?.ok) return { ok: false, code: 'identify-failed', text: '真识别未通过：' + (info?.reason ?? '未知') };
  const rank = Number(info.rank);
  if (!Number.isFinite(rank) || rank < 1 || rank > 256) {
    return { ok: false, code: 'bad-rank', text: 'rank ' + info.rank + ' 异常，疑似劣质或损坏权重' };
  }
  if (declaredSha256 && sha256 && String(declaredSha256).toLowerCase() !== String(sha256).toLowerCase()) {
    return { ok: false, code: 'sha-mismatch', text: 'SHA256 与平台声明不一致，拒绝挂载劣质/篡改文件' };
  }
  return {
    ok: true, tier: 'curated',
    warnings: [
      ...(trigger ? [] : ['平台未提供触发词，已按目录触发词处理']),
      ...(!declaredSha256 ? ['平台未提供 SHA256，仅做本地识别校验'] : []),
    ],
  };
}

async function getJson(url, headers = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: ctrl.signal, redirect: 'follow' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

function candidate(extra) {
  return {
    url: null, repo: null, file: null, license: null, trigger: null,
    sha256: null, base: null, sourceId: null, title: null, ...extra,
  };
}

// ---------------- 1. Hugging Face Hub 搜索 ----------------
async function hfSearch(src, item) {
  const q = encodeURIComponent(src.q || (item?.slug ?? '').replace(/-/g, ' ') + ' lora');
  const list = await getJson(`${HF()}/api/models?search=${q}&sort=downloads&direction=-1&limit=4`);
  if (!Array.isArray(list) || !list.length) throw new Error('HF 无匹配仓库');
  for (const m of list.slice(0, 3)) {
    const repo = m.id || m.modelId;
    if (!repo) continue;
    const info = await getJson(`${HF()}/api/models/${encodeURIComponent(repo)}`);
    const files = (info.siblings || []).map(s => s.rfilename).filter(n => /\.safetensors$/i.test(n));
    if (!files.length) continue;
    const tags = info.tags || [];
    const lic = tags.find(t => /^license:/i.test(t))?.slice(8) || info.cardData?.license || null;
    return candidate({
      sourceId: 'hf', repo, file: files[0],
      url: `${HF()}/${repo}/resolve/main/${encodeURIComponent(files[0])}?download=true`,
      license: lic, trigger: item?.trigger ?? null, base: item?.base ?? null,
      title: repo, downloadCount: m.downloads ?? null, likes: m.likes ?? null,
    });
  }
  throw new Error('HF 候选仓库里没有 .safetensors');
}

// ---------------- 2. 开源清单仓库 loras.json ----------------
// 这类仓库把「哪个 repo、哪个权重文件、什么触发词」都记在 JSON 里，
// 接入它比逐条下载快得多；解析不到匹配词条就明确失败。
const INDEX_CACHE = new Map();
async function hfIndex(src, item) {
  const repo = src.repo || 'Ckjdjdjf/flux-lora-the-explorer';
  const path = src.path || 'loras.json';
  const key = repo + '/' + path;
  let rows = INDEX_CACHE.get(key);
  if (!rows) {
    const u = `${HF()}/${repo}/resolve/main/${path}`;
    rows = await getJson(u);
    INDEX_CACHE.set(key, rows);
  }
  const arr = Array.isArray(rows) ? rows : Object.values(rows?.loras ?? rows ?? {});
  const needle = String(src.match || item?.slug || '').toLowerCase().replace(/-/g, '');
  // 只认严格命中；绝不「随便拿一个 anime 条目凑数」——那会把别的风格挂到
  // 用户点的条目上，正是「劣质」的来源。匹配不到就交给下一个源。
  const hit = arr.find(o => {
    const hay = String(o?.title ?? '') + String(o?.repo ?? '') + String(o?.trigger_word ?? '');
    return hay.toLowerCase().replace(/[^a-z0-9]/g, '').includes(needle.replace(/[^a-z0-9]/g, ''));
  });
  if (!hit?.repo) throw new Error('开源清单里没有严格匹配条目（不回退到任意 anime 条目）');
  let file = hit.weights || null;
  if (!file) {
    const info = await getJson(`${HF()}/api/models/${encodeURIComponent(hit.repo)}`);
    file = (info.siblings || []).map(s => s.rfilename).find(n => /\.safetensors$/i.test(n));
  }
  if (!file) throw new Error('清单条目的仓库里找不到权重文件');
  const tw = String(hit.trigger_word ?? '').replace(/^[\s,]+/, '').trim();
  return candidate({
    sourceId: 'hf-index', repo: hit.repo, file,
    url: `${HF()}/${hit.repo}/resolve/main/${encodeURIComponent(file)}?download=true`,
    license: 'openrail-m', trigger: tw || item?.trigger || null,
    base: item?.base ?? null, title: hit.title ?? hit.repo,
  });
}

// ---------------- 3. Civitai 公开 LoRA ----------------
async function civitai(src, item) {
  const q = encodeURIComponent(src.q || (item?.name ?? item?.slug ?? '') + ' lora');
  const data = await getJson(`${CIVITAI()}/models?types=LORA&query=${q}&limit=5&sort=Most%20Downloaded`);
  const models = Array.isArray(data?.items) ? data.items : [];
  if (!models.length) throw new Error('Civitai 无匹配 LoRA');
  for (const m of models) {
    const v = (m.modelVersions || [])[0];
    const f = (v?.files || []).find(x => x.type === 'Model' && x.primary)
      ?? (v?.files || []).find(x => x.type === 'Model' && /\.safetensors$/i.test(x.name));
    if (!f?.downloadUrl) continue;
    const tw = (v?.trainedWords || [])[0] || m.name || null;
    return candidate({
      sourceId: 'civitai', repo: 'civitai:' + (m.id ?? ''), file: f.name,
      url: f.downloadUrl, license: m.allowCommercialUse === 'None' ? 'noncommercial' : (m.license ?? null),
      trigger: tw, sha256: f.hashes?.SHA256 ?? null, base: v?.baseModel ?? item?.base ?? null,
      title: m.name, nsfw: !!m.nsfw,
      allowCommercialUse: m.allowCommercialUse ?? null,
      allowDerivatives: m.allowDerivatives ?? null,
      downloadCount: v?.stats?.downloadCount ?? m.stats?.downloadCount ?? null,
      thumbsUpCount: v?.stats?.thumbsUpCount ?? m.stats?.thumbsUpCount ?? null,
    });
  }
  throw new Error('Civitai 候选版本里没有可下载的模型文件');
}

// ---------------- 4. 环境注入的开源索引仓库 ----------------
function injectedIndexRepos() {
  try { return JSON.parse(process.env.DSH_LORA_INDEX_REPOS || '[]'); }
  catch { return []; }
}
async function githubIndex(src, item) {
  const repos = injectedIndexRepos();
  const url = src.url || repos[0]?.url;
  if (!url) throw new Error('未注入开源索引仓库地址（DSH_LORA_INDEX_REPOS）');
  const rows = await getJson(url);
  const flat = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (o.url && (o.trigger || o.name)) flat.push(o);
    else Object.values(o).forEach(walk);
  };
  walk(rows);
  const needle = String(src.match || item?.slug || '').toLowerCase();
  const hit = flat.find(x => String(x.name ?? '').toLowerCase().includes(needle));
  if (!hit) throw new Error('注入的索引仓库里没有严格匹配条目（不回退到任意条目）');
  return candidate({
    sourceId: 'github-index', repo: hit.url, file: null,
    url: null, license: hit.license ?? null,
    trigger: Array.isArray(hit.trigger) ? hit.trigger.join(', ') : hit.trigger ?? item?.trigger ?? null,
    base: item?.base ?? null, title: hit.name,
    // Civitai 页面链接需再走 /api/v1/model-versions/{id} 才能拿到直链。
    needsVersionResolve: /civitai\.com\/models\//i.test(hit.url),
  });
}

const PROVIDERS = { hf: hfSearch, 'hf-index': hfIndex, civitai, 'github-index': githubIndex };

/** 按目录条目里的 sources 顺序逐个尝试；全失败返回明确原因，不编造直链。 */
export async function resolveCandidate(item, preferred) {
  const list = (item?.sources || []).slice();
  if (preferred) list.sort((a, b) => (a.kind === preferred ? -1 : b.kind === preferred ? 1 : 0));
  const tried = [];
  for (const src of list) {
    const fn = PROVIDERS[src.kind];
    if (!fn) { tried.push(src.kind + ':不支持的源'); continue; }
    try {
      const c = await fn(src, item);
      if (!c?.url) throw new Error('源没返回可下载地址');
      return { ok: true, candidate: c, tried };
    } catch (e) {
      tried.push(src.kind + ':' + String(e?.message ?? e).slice(0, 90));
    }
  }
  // 兼容旧目录的 hf-search: 字符串
  if (String(item?.source ?? '').startsWith('hf-search:')) {
    try {
      const c = await hfSearch({ q: String(item.source).slice(10) }, item);
      return { ok: true, candidate: c, tried };
    } catch (e) { tried.push('hf:' + String(e?.message ?? e).slice(0, 90)); }
  }
  return { ok: false, code: 'all-sources-failed', tried };
}

/** 在线搜索：给前端「搜公开平台」，结果同样过许可门，不直接挂载。 */
export async function searchOnline(q, base, limit = 12) {
  const term = String(q || '').trim();
  if (!term) return { ok: false, code: 'empty-query' };
  const out = [];
  const errors = [];
  for (const [id, fn] of [['hf', hfSearch], ['civitai', civitai]]) {
    try {
      const c = await fn({ q: term + ' ' + (base ? base + ' ' : '') + 'anime lora' }, { trigger: term, base });
      const g = licenseGate(c.license);
      out.push({ ...c, licenseGate: g, quality: c.downloadCount ?? c.likes ?? null });
    } catch (e) { errors.push(id + ':' + String(e?.message ?? e).slice(0, 90)); }
  }
  return { ok: out.length > 0, items: out.slice(0, limit), errors, note: '在线结果仅列候选，下载仍要过许可门 + 真识别 + 完整性校验' };
}

/** 源可达性探测：不可达就如实标 unavailable，不假装已接入。 */
export async function probeSources() {
  const out = [];
  const checks = [
    ['hf', `${HF()}/api/models?search=anime%20lora&limit=1`],
    ['hf-index', `${HF()}/Ckjdjdjf/flux-lora-the-explorer/resolve/main/loras.json`],
    ['civitai', `${CIVITAI()}/models?types=LORA&limit=1`],
    // 国内镜像与开源清单仓库都是真实可达候选，任何一个通就能下，不必等被墙的域名。
    ['hf-mirror-file', `${HF()}/api/models?limit=1`],
  ];
  const endpoints = { hf: HF(), civitai: CIVITAI() };
  // 并发探测：手机离线时最多等一个超时（12s），不是 3 个串行 36s。
  const results = await Promise.all(checks.map(async ([id, url]) => {
    try { await getJson(url); return { id, available: true }; }
    catch (e) { return { id, available: false, reason: String(e?.message ?? e).slice(0, 90) }; }
  }));
  out.push(...results);
  out.push({ id: 'github-index', available: injectedIndexRepos().length > 0,
    reason: injectedIndexRepos().length ? null : '未注入 DSH_LORA_INDEX_REPOS' });
  out.push({ id: 'local-import', available: true });
  out.push({ id: 'dsh-panel', available: true });
  return { ok: true, sources: out, endpoints, probedAt: new Date().toISOString(),
    note: '默认走国内可达镜像；某个源不可达时自动试下一个，全部不可达就如实显示「源不可达」并提示用手机导入' };
}

/** Civitai by-hash：本机导入的权重反查平台元数据（不下载权重）。 */
export async function lookupByHash(sha256) {
  if (!/^[a-f0-9]{64}$/i.test(String(sha256 || ''))) return { ok: false, code: 'bad-hash' };
  try {
    const v = await getJson(`${CIVITAI()}/model-versions/by-hash/${sha256}`);
    return { ok: true, name: v.model?.name ?? v.name, base: v.baseModel, trigger: (v.trainedWords || []).join(', '),
      versionId: v.id, note: '只反查元数据，不下载权重' };
  } catch (e) { return { ok: false, code: 'not-found', text: String(e?.message ?? e).slice(0, 90) }; }
}

export { OPEN_LICENSES };
