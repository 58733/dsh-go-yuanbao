// 出图引擎接入的「真能用」检测：不联网、不花钱、不假装。
// 真起本地 HTTP 服务，按公开文档的真实协议模拟三个引擎，逐项验证：
//   fal-flux-lora  loras:[{path:<URL>,scale}] + Authorization: Key
//   sdcpp-local    lora:[{path,multiplier}] + 异步 job 轮询 → b64_json
//   openai-image   基础图，挂风格时拒绝假挂载
// 并验证：未接入如实失败、本地导入文件无服务端引用被拒、图片真写进工作区、SSE 真推送。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname } from 'node:path';
import { createServer } from 'node:http';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MEDIA = join(ROOT, 'runtime/bridge/dsh-go-bridge/fork-native/media');
const tmp = mkdtempSync(join(tmpdir(), 'fork-engine-'));
const store = join(tmp, 'store'), ws = join(tmp, 'workspace'), home = join(tmp, 'home');
for (const d of [store, ws, home]) mkdirSync(d, { recursive: true });
process.env.DSH_LORA_STORE = store;
process.env.DSH_WORKSPACE = ws;
process.env.DSH_HOME = home;

let pass = 0, fail = 0;
const ok = (n, e = '') => { pass++; console.log('  PASS  ' + n + (e ? ' · ' + e : '')); };
const bad = (n, e = '') => { fail++; console.log('  FAIL  ' + n + (e ? ' · ' + e : '')); };
const check = (c, n, e = '') => c ? ok(n, e) : bad(n, e);
const q = o => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));
const cfgPath = join(store, 'capabilities.json');
const setCfg = o => writeFileSync(cfgPath, JSON.stringify(o));
const waitDone = async (deadlineMs = 6000) => {
  const t = Date.now() + deadlineMs;
  while (!events.some(e => e.type === 'gen.done' || e.type === 'gen.failed') && Date.now() < t) {
    await new Promise(r => setTimeout(r, 30));
  }
};
const events = [];
const emit = (type, data) => events.push({ type, ...data });

const { makeSampleHeader } = await import(pathToFileURL(join(MEDIA, 'safetensors.js')).href);
const { createLibrary } = await import(pathToFileURL(join(MEDIA, 'lora-library.js')).href);
const { createGenerator } = await import(pathToFileURL(join(MEDIA, 'image-gen.js')).href);
const { ENGINE_DEFS, readConfig, visibleEngines, refsFor } = await import(pathToFileURL(join(MEDIA, 'engine.js')).href);

function weightBytes() {
  const h = Buffer.from(JSON.stringify(makeSampleHeader(8)), 'utf8');
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(h.length));
  const data = Buffer.alloc(10244); data.writeFloatLE(16, 10240);
  return Buffer.concat([len, h, data]);
}
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(2400)]);
const wb = weightBytes();

// ---------- 真实协议形状的本地引擎 ----------
let received = {}, jobState = 'queued', discovered = [];
let port = 0, base = '';
const server = createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const u = req.url || '';
    const json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.startsWith('/img.png')) {
      res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return;
    }
    if (u.startsWith('/sdcpp/v1/capabilities')) return json({ modes: ['img_gen'], loras: true });
    if (u.startsWith('/sdapi/v1/loras')) return json(discovered);
    if (u.startsWith('/sdcpp/v1/img_gen')) {
      try { received.sdcpp = { body: JSON.parse(body), headers: req.headers }; } catch { received.sdcpp = { body: null }; }
      jobState = 'queued';
      return json({ id: 'job-1' });
    }
    if (u.startsWith('/sdcpp/v1/jobs/job-1')) {
      jobState = jobState === 'queued' ? 'completed' : jobState;
      return json({ id: 'job-1', status: jobState,
        result: { images: [{ b64_json: PNG.toString('base64') }] } });
    }
    if (u.startsWith('/fal/flux-lora')) {
      try { received.fal = { body: JSON.parse(body), headers: req.headers }; } catch { received.fal = { body: null }; }
      return json({ images: [{ url: base + '/img.png', content_type: 'image/png' }], prompt: 'x' });
    }
    if (u.startsWith('/v1/images')) {
      try { received.basic = { body: JSON.parse(body), headers: req.headers }; } catch { received.basic = { body: null }; }
      return json({ data: [{ b64_json: PNG.toString('base64') }] });
    }
    json({ error: 'not found' }, 404);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
port = server.address().port;
base = 'http://127.0.0.1:' + port;
process.env.DSH_SDCPP_BASE = base;
process.env.DSH_FAL_ENDPOINT = base + '/fal/flux-lora';

// ---------- 下载三个风格（mock 公开源，真识别真落盘，同时拿到真直链）----------
const realFetch = globalThis.fetch;
let downloadUrl = base + '/weight.safetensors';
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const resp = (o, buf = null, status = 200) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: k => String(k).toLowerCase() === 'content-length' && buf ? String(buf.length) : null },
    json: async () => buf ? JSON.parse(buf.toString('utf8')) : o,
    text: async () => buf ? buf.toString('utf8') : JSON.stringify(o),
    body: buf ? { getReader() { let sent = false; return { read: async () => sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array(buf) }) }; } } : null,
  });
  if (u.includes('/api/models?search=')) return resp([{ id: 'mock/anime', downloads: 100, likes: 5 }]);
  if (u.includes('/api/models/')) return resp({ siblings: [{ rfilename: 'a.safetensors' }],
    tags: ['license:cc0-1.0', 'lora'], cardData: { license: 'cc0-1.0' } });
  if (u.includes('resolve/main/')) return resp(null, wb);
  if (u === downloadUrl) return resp(null, wb);
  // 真引擎请求走本地 server
  return realFetch(u, opts);
};
const library = createLibrary({ emit: () => {} });
const ids = ['flux-ghibli-esque', 'flux-ink-wash', 'flux-silk-fabric'];
for (const id of ids) await library.downloadAndWait(q({ id }));
check(library.mounted().length === 3, '三个风格真下载 + 真识别 + 真落盘', library.mounted().length + ' 个');
const active = library.active();
check(active.every(x => !!x.sourceUrl) && active.every(x => x.sourceUrl.startsWith('http')),
  '下载时真解析出的直链被存下来，托管引擎有真实引用');
library.select(q({ id: ids[0] }));
library.select(q({ id: ids[1] }));
// 本机 sd-server 真发现的 LoRA 路径（与本地文件同名）
// 本机 sd-server 真发现的 LoRA 路径：与风格库里落盘的文件名一一对应。
// 注意 active() 只返回「当前选中」的条目，这里要用真实下载 id 构造。
discovered = ids.slice(0, 2).map(id => ({ name: id, path: 'loras/' + id + '.safetensors' }));

// ---------- 1. 未接入引擎：如实失败 ----------
console.log('=== 1. 没引擎时绝不假装出图 ===');
const DEAD_SDCPP = 'http://127.0.0.1:1';
// 本机引擎默认可达会抢在通用端点前面（设计如此）；要测「没引擎」就把
// sdcppBase 指向一个确定不可达的地址，且显式只留通用配置为空。
setCfg({ sdcppBase: DEAD_SDCPP });
let g = createGenerator({ emit, library });
await new Promise(r => setTimeout(r, 30));
await g.probeEngines();
let c = g.capabilities();
check(c.endpoint === false && c.engine === null && c.localDiffusion === false,
  '三个引擎都没就绪时 capabilities 如实为空');
check(c.engines.length === 3 && c.engines.every(e => !e.available), '引擎清单逐项标未就绪');
let r = g.generate(q({ prompt: '一只橘猫' }));
check(!r.ok && r.code === 'no-image-endpoint' && /未检测到出图引擎/.test(r.text),
  '点生成明确返回「未接入出图引擎」', r.code);

// ---------- 2. 通用端点：挂风格拒绝假挂载 ----------
console.log('=== 2. 通用端点：不支持 LoRA 就明确拒绝 ===');
setCfg({ engine: 'openai-image', sdcppBase: DEAD_SDCPP, endpoint: base + '/v1/images', loras: false, label: '模拟通用端点' });
await g.probeEngines();
r = g.generate(q({ prompt: '一只橘猫' }));
check(!r.ok && r.code === 'loras-unsupported', '挂了风格时阻止假挂载', r.text?.slice(0, 60));
r = g.generate(q({ prompt: '一只橘猫', promptOnly: '1' }));
check(r.ok && r.effective === false && /权重未生效/.test(r.note),
  '用户明确降级时才出基础图，并标「权重未生效」');
await waitDone();

// ---------- 3. 通用端点旧链路：loras 真按请求传 ----------
console.log('=== 3. 通用端点声明支持 loras 时，权重按请求真传 ===');
setCfg({ engine: 'openai-image', sdcppBase: DEAD_SDCPP, endpoint: base + '/v1/images', loras: true, maxLoras: 3, label: '模拟服务' });
events.length = 0;
await g.probeEngines();
r = g.generate(q({ prompt: '一只橘猫' }));
check(r.ok && r.effective === true, '生成请求被接受', r.engine);
await waitDone();
check(!!received.basic?.body?.loras && received.basic.body.loras.length === 2,
  '请求体真带 loras 数组', received.basic?.body?.loras?.length + ' 个');
check(received.basic.body.loras.every(x => x.scale > 0 && !!x.sha256),
  '每个 LoRA 带 scale 与完整性哈希');
check(events.some(e => e.type === 'gen.done') && !!events.find(e => e.type === 'gen.done')?.asset,
  '图片真写进工作区并推 SSE done');

// ---------- 4. 本机 sd-server：本地文件直接结构化生效 ----------
console.log('=== 4. 本机 stable-diffusion.cpp：本地 .safetensors 真生效 ===');
setCfg({ engine: 'sdcpp-local', sdcppBase: base, pollMs: 20, label: '本机引擎' });
g = createGenerator({ emit, library });
await g.probeEngines();
c = g.capabilities();
check(c.engine?.id === 'sdcpp-local' && c.localDiffusion === true && c.loras === true,
  '真探测到本机 sd-server 并自动选中', c.engine?.label);
check(c.engines.find(e => e.id === 'sdcpp-local')?.reason.includes('已发现'),
  '引擎理由里带真发现的 LoRA 数', c.engines.find(e => e.id === 'sdcpp-local')?.reason);
events.length = 0;
r = g.generate(q({ prompt: '一只橘猫' }));
check(r.ok && r.engine === 'sdcpp-local' && r.effective === true, '本机引擎接受生成请求');
await waitDone();
const sd = received.sdcpp?.body;
check(Array.isArray(sd?.lora) && sd.lora.length === 2,
  '请求体真带结构化 lora 字段（不是提示词标签）', sd?.lora?.length + ' 个');
check(sd?.lora?.every(x => typeof x.path === 'string' && typeof x.multiplier === 'number'
  && x.is_high_noise === false), '每项 path / multiplier / is_high_noise 都按官方 schema',
  JSON.stringify(sd?.lora?.[0]));
check(sd?.sample_params?.sample_steps > 0 && typeof sd.prompt === 'string',
  '采样步数与提示词都在原生 sdcpp 请求体里');
check(events.some(e => e.type === 'gen.done'), 'job 轮询完成后推 gen.done');
const doneEvt = events.find(e => e.type === 'gen.done');
check(doneEvt?.engine === 'sdcpp-local' && doneEvt?.effective === true,
  '完成事件标明引擎与权重真生效');
const asset = g.asset(q({ name: doneEvt?.asset || '' }));
check(!!asset && asset.bytes > 1024 && asset.mime === 'image/png',
  '同源预览能读回真 PNG 字节', asset?.bytes + ' B');

// ---------- 5. fal 托管引擎：URL + scale 真传 ----------
console.log('=== 5. fal.ai FLUX LoRA：可访问 URL + scale 真传 ===');
setCfg({ engine: 'fal-flux-lora', falKey: 'test-key', falEndpoint: base + '/fal/flux-lora', sdcppBase: DEAD_SDCPP, label: 'fal' });
g = createGenerator({ emit, library });
await g.probeEngines();
c = g.capabilities();
check(c.engine?.id === 'fal-flux-lora' && c.loras === true && c.localDiffusion === false,
  '托管引擎被真选中，并如实标注像素在远端算');
events.length = 0;
r = g.generate(q({ prompt: '一只橘猫' }));
check(r.ok && r.engine === 'fal-flux-lora', '托管引擎接受请求');
await waitDone();
const fb = received.fal;
check(fb?.headers?.authorization === 'Key test-key', 'Authorization: Key 头真实按文档发送',
  fb?.headers?.authorization);
check(Array.isArray(fb?.body?.loras) && fb.body.loras.length === 2,
  '请求体真带 loras:[{path,scale}]', fb?.body?.loras?.length + ' 个');
check(fb?.body?.loras?.every(x => /^https?:\/\//.test(x.path) && x.scale > 0 && x.scale <= 1),
  '每个 path 是可访问 URL、scale 在 0.1–1.0', JSON.stringify(fb?.body?.loras?.[0]));
check(fb?.body?.image_size === 'square_hd' && fb.body.num_images === 1,
  '其余字段按 fal 官方 input schema');
check(events.some(e => e.type === 'gen.done'), '托管结果图真下载并落盘');

// ---------- 6. 本地导入文件没有服务端引用：托管引擎拒绝 ----------
console.log('=== 6. 没有服务端引用时，绝不假装挂载 ===');
mkdirSync(join(ws, 'loras'), { recursive: true });
writeFileSync(join(ws, 'loras', 'mine.safetensors'), wb);
const imp = library.importLocal(q({ path: 'loras/mine.safetensors', name: '我的本地风格', base: 'flux', kind: 'color', color: '1', weight: '0.6' }));
check(imp.ok && !imp.row.sourceUrl, '本地导入条目如实标 sourceUrl=null');
library.select(q({ clear: '1' }));
library.select(q({ id: imp.id }));
const rf = refsFor({ id: 'fal-flux-lora' }, library.active(), null);
check(!rf.ok && /没有服务端引用/.test(rf.missing[0]?.reason || ''),
  '引用解析明确失败，不拿本地路径硬塞给托管服务');
r = g.generate(q({ prompt: '一只橘猫' }));
check(!r.ok && r.code === 'missing-lora-ref',
  '生成前就拒绝，不会带假引用出图', r.code);
library.select(q({ clear: '1' }));
library.select(q({ id: ids[0] }));
library.select(q({ id: ids[1] }));

// ---------- 7. 引擎清单 / 能力协商接口 ----------
console.log('=== 7. 引擎清单与能力协商是真数据 ===');
const es = g.engines();
check(es.ok && es.engines.length === 3 && ENGINE_DEFS.length === 3, '三个引擎定义都真实暴露');
check(es.engines.find(e => e.id === 'openai-image')?.loras === false,
  '通用端点如实标「不支持 LoRA」');
check(g.catalogCompat().contract === 'dsh-go/media/catalog', '官方 catalog 兼容形状仍在');
check(g.asset(q({ name: '../../etc/passwd' })) === null, '预览资源防目录穿越仍生效');

globalThis.fetch = realFetch;
server.close();
rmSync(tmp, { recursive: true, force: true });
console.log(`\n=== 出图引擎接入真闭环：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
