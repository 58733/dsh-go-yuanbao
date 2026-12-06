// 风格库 / 生成链路冒烟：真造权重文件、真起本地图像服务、真走 SSE 状态机。
// 不联网、不下载 LoRA、不打包；只验证「识别是真的、拒绝假挂载是真的、预览是真的」。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MEDIA = join(ROOT, 'runtime/bridge/dsh-go-bridge/fork-native/media');
const tmp = mkdtempSync(join(tmpdir(), 'fork-media-'));
const store = join(tmp, 'store'), ws = join(tmp, 'workspace');
mkdirSync(store, { recursive: true }); mkdirSync(ws, { recursive: true });
process.env.DSH_LORA_STORE = store;
process.env.DSH_WORKSPACE = ws;

let pass = 0, fail = 0;
const ok = (n, e = '') => { pass++; console.log('  PASS  ' + n + (e ? ' · ' + e : '')); };
const bad = (n, e = '') => { fail++; console.log('  FAIL  ' + n + (e ? ' · ' + e : '')); };
const check = (c, n, e = '') => c ? ok(n, e) : bad(n, e);

const { identifyFile, makeSampleHeader } = await import(pathToFileURL(join(MEDIA, 'safetensors.js')).href);
const { licenseGate, qualityGate } = await import(pathToFileURL(join(MEDIA, 'catalog-sources.js')).href);
const { createLibrary } = await import(pathToFileURL(join(MEDIA, 'lora-library.js')).href);
const { createGenerator } = await import(pathToFileURL(join(MEDIA, 'image-gen.js')).href);

// ---- 1. 真识别：造一个最小合法 safetensors ----
console.log('=== 1. 真识别（纯 Node 读头，不依赖 PyTorch）===');
function sampleFile(name, header) {
  const h = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(h.length));
  const data = Buffer.alloc(10244);
  data.writeFloatLE(16, 10240); // alpha 标量
  const p = join(tmp, name);
  writeFileSync(p, Buffer.concat([len, h, data]));
  return p;
}
const good = identifyFile(sampleFile('good.safetensors', makeSampleHeader(8)));
check(good.ok && good.format === 'safetensors', '合法 LoRA 识别通过', good.summary);
check(good.rank === 8 && good.alpha === 16, 'rank / alpha 从权重真读出', `rank=${good.rank} alpha=${good.alpha}`);
check(good.trigger === 'ink wash' && good.license === 'cc-by-4.0', '触发词与许可从 __metadata__ 读出');
check(!good.baseHint, '精确基座版本不从权重硬猜，标 null 由目录校验');

const htmlErr = join(tmp, 'error.html');
writeFileSync(htmlErr, '<!doctype html><html><body>429 Too Many Requests</body></html>');
const e1 = identifyFile(htmlErr);
check(!e1.ok && /头长度异常|不是合法 JSON/.test(e1.reason), '错误页不会被当成可用权重', e1.reason);

const nonLora = sampleFile('plain.safetensors', {
  __metadata__: { format: 'pt' },
  'model.layers.0.weight': { dtype: 'F16', shape: [16, 16], data_offsets: [0, 512] },
});
const e2 = identifyFile(nonLora);
check(!e2.ok && /不是 LoRA/.test(e2.reason), '普通权重被明确拒绝，不静默挂载', e2.reason);

const gguf = join(tmp, 'a.gguf');
const g = Buffer.alloc(24); g.write('GGUF', 0, 'ascii'); g.writeUInt32LE(3, 4);
g.writeBigUInt64LE(12n, 8); g.writeBigUInt64LE(8n, 16);
writeFileSync(gguf, g);
const e3 = identifyFile(gguf);
check(!e3.ok && e3.format === 'gguf', 'GGUF 识别为待校验而非假装可用', e3.reason);

// ---- 2. 目录与多选硬规则 ----
console.log('=== 2. 目录 / 挂载 / 多选硬规则 ===');
const events = [];
const emit = (type, data) => events.push({ type, data });
const library = createLibrary({ emit });
const cat = JSON.parse(readFileSync(join(MEDIA, 'catalog.json'), 'utf8'));
check(cat.count >= 200 && cat.items.length === cat.count, '大量免费风格可浏览', cat.count + ' 条');
check(cat.items.every(x => x.free === true), '目录条目全部标免费');
check(cat.items.every(x => Array.isArray(x.sources) && x.sources.length >= 2
  && x.sources.every(y => !/https?:\/\//.test(JSON.stringify(y)))), '每条挂多个公开源，源里不编造直链');
check(cat.items.filter(x => x.color).length >= 200, '颜色 / 色调 LoRA 单独成类', cat.items.filter(x => x.color).length + ' 条');
check(cat.items.filter(x => x.tier === 'curated').length >= 200, '精选 / 高级分层', cat.items.filter(x => x.tier === 'curated').length + ' 条');
check(cat.sources.length >= 6, '接入 6 类公开源', cat.sources.map(x => x.id).join(', '));
check(!!cat.disclaimer, '目录带许可/可用性免责说明');

// 直接构造 4 个已识别条目（同基座 3 个 + 跨基座 1 个），模拟「下载完挂在这里」。
const rows = [
  { id: 'flux-ink-wash', name: '水墨国风', base: 'flux', kind: 'style', trigger: 'ink wash', recommendedWeight: 0.7, sha256: createHash('sha256').update('a').digest('hex') },
  { id: 'flux-silk-fabric', name: '丝绸布料', base: 'flux', kind: 'concept', trigger: 'silk', recommendedWeight: 0.5, sha256: createHash('sha256').update('b').digest('hex') },
  { id: 'flux-lash-detail', name: '睫毛细节', base: 'flux', kind: 'concept', trigger: 'lash', sha256: createHash('sha256').update('c').digest('hex') },
  { id: 'flux-cel-shading', name: '赛璐璐', base: 'flux', kind: 'style', trigger: 'cel', sha256: createHash('sha256').update('e').digest('hex') },
  { id: 'sdxl-ghibli-esque', name: '吉卜力', base: 'sdxl', kind: 'style', trigger: 'ghibli', sha256: createHash('sha256').update('d').digest('hex') },
];
for (const r of rows) copyFileSync(join(tmp, 'good.safetensors'), join(store, r.id + '.safetensors'));
writeFileSync(join(store, 'library.json'), JSON.stringify({ mounted: rows, ids: [], scales: {}, pinned: false }, null, 2));

const q = o => ({ get: k => o[k] ?? null });
let s = library.select(q({ id: 'flux-ink-wash' }));
check(s.ok && s.ids.length === 1, '未识别通过的不能选，已识别的能选');
s = library.select(q({ id: 'flux-pixel-art' }));
check(!s.ok && s.code === 'not-mounted', '目录里有但没下载识别的风格不会假装可选', s.text);
s = library.select(q({ id: 'no-such-style' }));
check(!s.ok && s.code === 'unknown-id', '完全不存在的 id 被拒绝');
s = library.select(q({ id: 'sdxl-ghibli-esque' }));
check(!s.ok && s.code === 'base-mismatch', '跨基座硬校验生效', s.text);
library.select(q({ id: 'flux-silk-fabric' }));
library.select(q({ id: 'flux-lash-detail' }));
const s3 = library.state();
const total = s3.ids.reduce((a, k) => a + (s3.scales[k] || 0), 0);
check(s3.ids.length === 3 && total <= 1.5 + 1e-9, '最多 3 个且总强度 ≤ 1.5', 'total=' + total.toFixed(2));
check(s3.ids.at(-1) === 'flux-ink-wash', '组合顺序：画风排在材质/细节之后', s3.ids.join(' → '));
s = library.select(q({ id: 'flux-cel-shading' }));
check(!s.ok && s.code === 'too-many', '第 4 个风格被拒绝', s.text);
// ---- 0.1–1.0 精度（用户明确要求）----
let sc = library.scale(q({ id: 'flux-silk-fabric', a: 'set', v: '0.7' }));
check(sc.ok && sc.scale === 0.7, '点格子直接设 0.7', 'scale=' + sc.scale);
sc = library.scale(q({ id: 'flux-silk-fabric', a: 'hi' }));
check(sc.ok && sc.scale === 0.8, '步进 +0.1');
sc = library.scale(q({ id: 'flux-silk-fabric', a: 'lo' }));
check(sc.ok && sc.scale === 0.7, '步进 -0.1');
sc = library.scale(q({ id: 'flux-silk-fabric', a: 'set', v: '9' }));
check(sc.ok && sc.scale === 1.0, '单项上限硬钳到 1.0');
sc = library.scale(q({ id: 'flux-silk-fabric', a: 'set', v: '0' }));
check(sc.ok && sc.scale === 0.1, '单项下限硬钳到 0.1');
check(library.state().scaleMin === 0.1 && library.state().scaleMax === 1.0
  && library.state().scaleStep === 0.1, '精度口径由服务端统一暴露给 UI');

// ---- 许可门 / 质量门（高级不是劣质、谁传就可以用）----
check(licenseGate('cc0-1.0').allow && licenseGate('openrail-m').allow
  && licenseGate('apache-2.0').allow, '开放许可直接放行');
check(!licenseGate('noncommercial').allow && !licenseGate('unknown-verify').allow
  && !licenseGate(null).allow, '限用 / 未知许可不放行');
check(!licenseGate('no-derivatives').allow, '禁演绎许可被拦');
check(licenseGate(null, { allowCommercialUse: 'Image', allowDerivatives: true }).allow,
  '平台没给 SPDX 名但明确可商用/可演绎时按公开可用处理');
check(!licenseGate(null, { allowCommercialUse: 'None' }).allow
  && !licenseGate(null, {}).allow, '平台字段不全或禁商用时不放行');
const goodInfo = identifyFile(join(tmp, 'good.safetensors'));
check(qualityGate({ bytes: 20000, info: goodInfo, declaredSha256: null, sha256: 'x'.repeat(64),
  license: 'cc-by-4.0', trigger: 'ink' }).ok, '合法权重过质量门');
check(!qualityGate({ bytes: 1000, info: goodInfo, license: 'cc0-1.0', trigger: 'x' }).ok, '文件过小被拦');
check(!qualityGate({ bytes: 20000, info: { ok: false, reason: '不是 LoRA' }, license: 'cc0-1.0' }).ok, '识别失败被拦');
check(!qualityGate({ bytes: 20000, info: goodInfo, license: 'noncommercial' }).ok, '许可门在质量门里再拦一次');
check(!qualityGate({ bytes: 20000, info: { ...goodInfo, rank: 9999 }, license: 'mit' }).ok, '异常 rank 被拦');
check(!qualityGate({ bytes: 20000, info: goodInfo, declaredSha256: 'a'.repeat(64),
  sha256: 'b'.repeat(64), license: 'mit' }).ok, 'SHA256 与平台声明不一致被拦');

// ---- AI / 用户自行上传：工作区相对路径 ----
mkdirSync(join(ws, 'loras'), { recursive: true });
copyFileSync(join(tmp, 'good.safetensors'), join(ws, 'loras', 'my-color.safetensors'));
const imp = library.importLocal(q({ path: 'loras/my-color.safetensors', name: '我的颜色', base: 'flux', kind: 'color', color: '1', trigger: 'my color', weight: '0.6' }));
check(imp.ok && imp.row.rank === 8 && imp.row.recommendedWeight === 0.6,
  '自行上传过真识别 + 许可门 + 质量门才挂载', imp.ok ? imp.row.summary : imp.text);
check(!library.importLocal(q({ path: '../../etc/passwd' })).ok, '导入拒绝目录穿越');
check(!library.importLocal(q({ path: 'loras/absent.safetensors' })).ok, '导入拒绝不存在的文件');

const pin = library.pin(q({ on: '1' }));
check(pin.pinned === true, '固定到对话开关可持久化');
const ins = library.instruction(q({ prompt: '一只橘猫' }));
check(ins.text === '/image 一只橘猫', '对话指令只有纯指示词，无任何风格/触发词/强度字样', ins.text);
check(!/风格=|强度=|触发词|ink wash|silk/.test(ins.text), '触发词与内部参数一个字都不露给用户', ins.text);
check(Array.isArray(ins.internal?.loras) && ins.internal.loras.length >= 2 && ins.internal.loras.length <= 3
  && ins.internal.loras.every(l => Number.isFinite(l.scale) && Math.abs(l.scale * 10 - Math.round(l.scale * 10)) < 1e-6),
  '风格与 0.1 精度强度在服务端内部注入，不靠用户填', JSON.stringify(ins.internal?.loras));
const active = library.active();
check(active.length === 3 && active.every(x => !!x.sha256 && !!x.scale), '生成器只拿到已识别、有权重哈希的条目');

// ---- 3. 能力协商：三处都不许假生效 ----
console.log('=== 3. 能力协商 / 生成状态机 / 本机预览 ===');
const generator = createGenerator({ emit, library });
const cap0 = generator.capabilities();
check(cap0.endpoint === false && cap0.localDiffusion === false, '未注入端点时如实说明本机无扩散引擎');
let r = generator.generate(q({ prompt: '一只橘猫' }));
check(!r.ok && r.code === 'no-image-endpoint', '缺少端点不假装出图', r.text);
check(events.some(e => e.type === 'gen.failed'), '失败也通过实时总线推给用户');

writeFileSync(join(store, 'capabilities.json'), JSON.stringify({ endpoint: 'http://127.0.0.1:1/v1/images', label: '不支持 loras 的端点', loras: false }));
r = generator.generate(q({ prompt: '一只橘猫' }));
check(!r.ok && r.code === 'loras-unsupported', '端点不支持 loras 时阻止「只拼触发词」的假挂载', r.text);

// 真起一个本地图像服务，验证权重真的按请求传过去、结果真的写进工作区。
let received = null;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(2400)]);
const server = createServer((req, res) => {
  let b = '';
  req.on('data', c => { b += c; });
  req.on('end', () => {
    try { received = JSON.parse(b); } catch { received = null; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
writeFileSync(join(store, 'capabilities.json'), JSON.stringify({
  endpoint: `http://127.0.0.1:${port}/v1/images`, label: '本地模拟服务', loras: true, maxLoras: 3,
}));
r = generator.generate(q({ prompt: '一只橘猫' }));
check(r.ok && r.state === 'queued' && r.effective === true, '支持 loras 时生成请求被接受', r.rid);
const deadline = Date.now() + 6000;
while (!events.some(e => e.type === 'gen.done') && Date.now() < deadline) {
  await new Promise(res => setTimeout(res, 40));
}
check(!!received && Array.isArray(received.loras) && received.loras.length === 3,
  '选中风格真的按请求传 loras（不是只拼提示词）', received ? 'loras=' + received.loras.length : 'no request');
check(received && received.loras.every(x => x.scale > 0 && !!x.sha256), '每个 LoRA 带 scale 与完整性哈希');
const done = events.find(e => e.type === 'gen.done');
check(!!done && done.data.effective === true, '实时总线收到 gen.done');
check(!!done && !!done.data.asset, '结果写入工作区并给出预览资源名', done?.data?.asset);
const asset = generator.asset(q({ name: done?.data?.asset }));
check(!!asset && asset.bytes > 1024 && asset.mime === 'image/png', '同源预览路由能读回图片字节', asset ? asset.bytes + ' B' : 'null');
check(generator.asset(q({ name: '../../etc/passwd' })) === null, '预览资源防目录穿越');
const st = generator.status(q({ rid: r.rid }));
check(st.job && st.job.state === 'done', '状态机可回查', st.job?.state);
const compat = generator.catalogCompat();
check(compat.contract === 'dsh-go/media/catalog' && compat.services.length === 1, '官方 media catalog 兼容形状已提供');
server.close();

// 降级：用户明确选「仅提示词」时必须标权重未生效
const before = events.length;
writeFileSync(join(store, 'capabilities.json'), JSON.stringify({
  endpoint: `http://127.0.0.1:${port}/v1/images`, label: '不支持 loras', loras: false,
}));
r = generator.generate(q({ prompt: '一只橘猫', promptOnly: '1' }));
check(r.ok && r.effective === false && /权重未生效/.test(r.note), '仅提示词降级被明确标注，不包装成挂载成功');
void before;

console.log(`\n=== 冒烟结果：${pass} PASS / ${fail} FAIL ===`);
rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
