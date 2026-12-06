// AI 端风格库工具端到端冒烟：不联网、不打包、不假装。
// 用可控的本地响应模拟公开平台，让「AI 自己下载 → 真识别 → 存进本机 →
// 备注风格视图 → 用户端实时看到 → 挂上 → 擦掉 → 零残留」整条链路真跑一遍。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FORK = join(ROOT, 'runtime/bridge/dsh-go-bridge/fork-native');
const MEDIA = join(FORK, 'media');
const tmp = mkdtempSync(join(tmpdir(), 'fork-lora-ai-'));
const store = join(tmp, 'store'), ws = join(tmp, 'workspace'), home = join(tmp, 'home');
for (const d of [store, ws, home]) mkdirSync(d, { recursive: true });
process.env.DSH_LORA_STORE = store;
process.env.DSH_WORKSPACE = ws;
process.env.DSH_HOME = home;
process.env.DSH_MEDIA_ENDPOINT = 'https://mock.image.local/v1/images';
process.env.DSH_MEDIA_KEY = 'mock-test-key';
process.env.DSH_MEDIA_LORAS = '1';

let pass = 0, fail = 0;
const ok = (n, e = '') => { pass++; console.log('  PASS  ' + n + (e ? ' · ' + e : '')); };
const bad = (n, e = '') => { fail++; console.log('  FAIL  ' + n + (e ? ' · ' + e : '')); };
const check = (c, n, e = '') => c ? ok(n, e) : bad(n, e);
const q = o => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));

const { makeSampleHeader, identifyFile } = await import(pathToFileURL(join(MEDIA, 'safetensors.js')).href);
const { recognitionOf, identifyImage, makeSamplePng } = await import(pathToFileURL(join(MEDIA, 'recognition.js')).href);
const { createLibrary } = await import(pathToFileURL(join(MEDIA, 'lora-library.js')).href);
const { createLoraAiTool } = await import(pathToFileURL(join(MEDIA, 'lora-ai-tool.js')).href);
const { createGenerator } = await import(pathToFileURL(join(MEDIA, 'image-gen.js')).href);

// ---- 可控的公开源：返回最小合法 safetensors，不真联网 ----
function weightBytes() {
  const h = Buffer.from(JSON.stringify(makeSampleHeader(8)), 'utf8');
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(h.length));
  const data = Buffer.alloc(10244); data.writeFloatLE(16, 10240);
  return Buffer.concat([len, h, data]);
}
const PNG = makeSamplePng(8, 8);
function fakeResponse(payload, { status = 200, headers = {} } = {}) {
  const isBuf = Buffer.isBuffer(payload);
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: k => headers[String(k).toLowerCase()] ?? null },
    json: async () => isBuf ? JSON.parse(payload.toString('utf8')) : payload,
    text: async () => isBuf ? payload.toString('utf8') : JSON.stringify(payload),
    body: isBuf ? { getReader() {
      let sent = false;
      return { read: async () => sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array(payload) }) };
    } } : null,
  };
}
const realFetch = globalThis.fetch;
let fetchLog = [];
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  fetchLog.push(u);
  if (u.includes('/api/models?search=')) {
    return fakeResponse([{ id: 'mock/anime-lora', downloads: 4321, likes: 88 }]);
  }
  if (u.includes('/api/models/') && !u.includes('?search=')) {
    return fakeResponse({ siblings: [{ rfilename: 'anime.safetensors' }],
      tags: ['license:cc0-1.0', 'lora', 'anime'], cardData: { license: 'cc0-1.0' } });
  }
  if (u.includes('resolve/main/anime.safetensors')) {
    const b = weightBytes();
    return fakeResponse(b, { headers: { 'content-length': String(b.length) } });
  }
  if (u.includes('mock.image.local')) {
    return fakeResponse({ data: [{ b64_json: PNG.toString('base64') }] });
  }
  if (u.includes('loras.json')) {
    return fakeResponse([{ title: 'Pastel Anime', repo: 'mock/anime-lora',
      weights: 'anime.safetensors', trigger_word: 'pastel anime' }]);
  }
  throw new Error('unexpected mock url: ' + u);
};

// ---- 真识别率模块 ----
console.log('=== 1. 识别率是真数出来的，不是编的 ===');
const good = identifyFile((() => {
  const p = join(tmp, 'good.safetensors'); writeFileSync(p, weightBytes()); return p;
})());
const rec = recognitionOf(good, { base: 'flux', trigger: 'ink wash', license: 'cc0-1.0',
  licenseSource: 'platform', sha256: 'a'.repeat(64) });
check(rec.ok && rec.confidence > 0.5 && rec.confidence <= 1, '合法权重给出真实覆盖率', 'confidence=' + rec.confidence);
check(rec.weight.known === rec.weight.fields.filter(f => f.ok).length
  && rec.meta.known === rec.meta.fields.filter(f => f.ok).length,
  'known 数与逐字段 ok 数一致，不是写死数字', rec.wLabel + ' / ' + rec.mLabel);
check(rec.unknown.length > 0 && rec.unknown.every(x => typeof x === 'string'),
  '读不出的字段明确列在 unknown，不含糊', rec.unknown.join('、'));
check(!recognitionOf({ ok: false, reason: '不是 safetensors' }, {}).ok, '识别失败给 ok:false + 原因');
check(recognitionOf({ ok: false, reason: 'x' }, {}).confidence === 0, '识别失败不编一个好看的百分比');

console.log('=== 2. 风格视图图片也是真识别 ===');
const imgOk = identifyImage(PNG);
check(imgOk.ok && imgOk.mime === 'image/png' && imgOk.w === 8 && imgOk.h === 8,
  '合法 PNG 通过 magic bytes + 尺寸解析', `${imgOk.w}×${imgOk.h} ${imgOk.mime}`);
check(!identifyImage(Buffer.from('<!doctype html><html>429</html>')).ok, 'HTML 错误页被拒绝');
check(!identifyImage(Buffer.from('{"error":"denied"}')).ok, 'JSON 错误页被拒绝');
check(!identifyImage(Buffer.alloc(64)).ok, '全零字节被拒绝');
const badPng = Buffer.from(PNG); badPng.writeUInt32BE(99999, 16);
check(!identifyImage(badPng).ok, '尺寸异常被拒绝，不挂坏图');

// ---- 组装：库 / 生成器 / AI 工具共用一条 SSE 总线 ----
const frames = [];
const emit = (type, data) => frames.push({ type, ...data });
const library = createLibrary({ emit });
const generator = createGenerator({ emit, library });
const routes = {
  '/lora/api/state': qq => library.state(),
  '/lora/api/search': qq => library.online(qq),
  '/lora/api/fetch': qq => library.downloadAndWait(qq),
  '/lora/api/import': qq => library.importLocal(qq),
  '/lora/api/annotate': qq => library.annotate(qq),
  '/lora/api/select': qq => library.select(qq),
  '/lora/api/clear': qq => { qq.set('clear', '1'); return library.select(qq); },
  '/lora/api/remove': qq => library.remove(qq),
  '/lora/api/scale': qq => library.scale(qq),
  '/lora/api/instruction': qq => library.instruction(qq),
  '/lora/api/probe': qq => library.probe(),
};
const ai = createLoraAiTool({ ctx: { get: () => null }, emit,
  invoke: (p, qq) => routes[p]?.(qq) });

console.log('=== 3. AI 工具真下载：等到落盘 + 识别完成才回话 ===');
const id = 'flux-ghibli-esque';
const t0 = Date.now();
const fetched = await ai.call('lora.fetch', { id });
const dt = Date.now() - t0;
check(fetched.ok && fetched.result?.ok, 'lora.fetch 返回真成功，不是「已提交」', fetched.summary);
check(!!fetched.result?.row?.recognition?.ok, '返回结果里带真识别率',
  fetched.result?.row?.recognition?.wLabel ?? '');
check(existsSync(fetched.result?.path || join(tmp, 'NOPE')), '权重文件真的落到本机');
check(!!fetched.summary && /下载到本机|识别通过|已在本机/.test(fetched.summary),
  '回给 AI 的是一句中文结果，不是 JSON 代码块', fetched.summary);
check(dt < 5000, '下载在可控时间内落定，没有悬挂 Promise', dt + 'ms');
check(frames.some(f => f.type === 'download.start') && frames.some(f => f.type === 'download.progress'),
  'SSE 推了下载开始与进度');
check(frames.some(f => f.type === 'recognize.done' && f.recognition?.ok),
  'SSE 推了识别完成（带识别率）');
check(frames.some(f => f.type === 'ai.tool' && f.tool === 'lora.fetch' && f.ok),
  'SSE 推了 AI 工具调用，用户端能看到 AI 在做什么');

console.log('=== 4. AI 第二次下载同一个不会重复写盘 ===');
const again = await ai.call('lora.fetch', { id });
check(again.ok && again.result?.alreadyMounted === true, '已在本机直接复用，不重复下载', again.summary);

console.log('=== 5. AI 备注 + 上传风格视图，用户端直接看到 ===');
mkdirSync(join(ws, 'views'), { recursive: true });
writeFileSync(join(ws, 'views', 'sample.png'), PNG);
const ann = await ai.call('lora.annotate', { id, note: '柔光手绘背景，适合田园场景',
  image: 'views/sample.png', by: 'AI' });
check(ann.ok && !!ann.result?.view?.image, '备注与视图真写入', ann.summary);
check(existsSync(ann.result?.view?.asset || join(tmp, 'NOPE')), '图片复制进风格库自己的目录');
const asset = library.viewAsset(q({ id }));
check(!!asset && asset.mime === 'image/png' && identifyImage(asset.buf).ok,
  '同源读出的视图是真 PNG，不是坏图');
check(frames.some(f => f.type === 'view.updated'), 'SSE 推了风格视图更新');
check(library.state().views === 1, 'state 里风格视图计数真实');
const rejected = await ai.call('lora.annotate', { id, image: '../../etc/passwd' });
check(!rejected.ok && rejected.result?.code === 'bad-image-path', '目录穿越被拒绝');
writeFileSync(join(ws, 'views', 'bad.png'), Buffer.from('<html>error</html>'));
const rejected2 = await ai.call('lora.annotate', { id, image: 'views/bad.png' });
check(!rejected2.ok && rejected2.result?.code === 'image-identify-failed',
  '坏图被真识别拦下，不会挂到卡片上', rejected2.result?.text);

console.log('=== 6. 挂上 / 调强度 / 纯指示词 ===');
const used = await ai.call('lora.use', { id });
check(used.ok && library.state().ids.includes(id), '风格真挂到本次生成');
const scaled = await ai.call('lora.scale', { id, a: 'set', v: '0.7' });
check(scaled.ok && library.state().scales[id] === 0.7, '强度 0.7 真写进状态');
const ins = await ai.call('lora.instruction', { prompt: '一只在窗台打盹的橘猫' });
const text = ins.result?.result?.text ?? ins.result?.text ?? '';
check(text === '/image 一只在窗台打盹的橘猫', '指令只有纯指示词', text);
check(!/风格=|强度=|触发词|rank|ink wash/.test(text), '触发词 / rank / 强度一个字都不露给用户');
check(library.active().length === 1 && library.active()[0].scale === 0.7,
  '生成请求取到的是当前挂载 + 0.7 强度');

console.log('=== 7. 擦掉换风格：零残留 ===');
const gen1 = generator.generate(q({ prompt: '第一张' }));
check(gen1.ok && (gen1.loras || []).length === 1, '第一张带着挂上的风格出图');
const cleared = await ai.call('lora.clear', {});
check(cleared.ok && library.state().ids.length === 0, '清空后选择为空');
check((cleared.result?.cleared || []).includes(id), '广播里带 cleared 列表');
const gen2 = generator.generate(q({ prompt: '第二张' }));
check(gen2.ok && (gen2.loras || []).length === 0, '第二张完全不带旧风格');
check(frames.filter(f => f.type === 'selection.changed' && (f.cleared || []).length).length >= 1,
  'SSE 推了擦除事件，用户端能看到');
// 重新挂上，再彻底擦除（连文件删掉）
await ai.call('lora.use', { id });
const erased = await ai.call('lora.erase', { id });
check(erased.ok && !existsSync(join(store, id + '.safetensors')), '彻底擦除连本地权重文件一起删');
check(!library.mounted().some(x => x.id === id), '挂载列表里也没有残留');
check(library.active().length === 0, '擦除后生成请求不会带不存在的路径');

console.log('=== 8. AI 自己导入工作区文件，走同一套识别 ===');
mkdirSync(join(ws, 'loras'), { recursive: true });
writeFileSync(join(ws, 'loras', 'my.safetensors'), weightBytes());
const imp = await ai.call('lora.import', { path: 'loras/my.safetensors', name: '我的颜色',
  base: 'flux', kind: 'color', color: '1', weight: '0.6' });
check(imp.ok && !!imp.result?.row?.recognition?.ok, 'AI 自行导入也过真识别', imp.summary);
check(existsSync(join(store, 'local-' + imp.result?.row?.sha256?.slice(0, 12) + '.safetensors')),
  '导入的文件真的存进本机风格库');

console.log('=== 9. 文件队列通路：写一条 JSON，真执行完再写结果 ===');
ai.installSkill();
const queueDir = join(home, 'skills', 'yuanbao-lora', 'queue');
check(existsSync(join(home, 'skills', 'yuanbao-lora', 'SKILL.md')), 'SKILL.md 装进引擎可读目录');
check(existsSync(join(home, 'skills', 'yuanbao-lora', 'tools.json')), 'tools.json 装好');
writeFileSync(join(queueDir, 'job-1.json'), JSON.stringify({ tool: 'lora.state', args: {} }));
await ai.tick();
const done = join(queueDir, 'done', 'job-1.result.json');
check(existsSync(done), '队列指令被取走并写出结果文件');
if (existsSync(done)) {
  const out = JSON.parse(readFileSync(done, 'utf8'));
  check(out.out?.ok === true && !!out.out?.result?.ok, '结果文件里是真执行结果，不是提交回执', out.out?.summary);
  check(!existsSync(join(queueDir, 'job-1.json')), '原指令文件已消费，不会重复执行');
}

console.log('=== 10. 重连补齐：AI 步骤 / 视图 / 识别率都在 state 里 ===');
const st = library.state();
check(Array.isArray(st.aiSteps) && st.aiSteps.length >= 5, 'state 带最近 AI 步骤', st.aiSteps.length + ' 步');
check(st.aiSteps.some(x => x.type === 'recognize.done'), '步骤里有识别完成');
check(st.mounted.some(x => x.recognition?.ok), '挂载条目带真识别率，页面重连能补齐');
check(library.aiSteps().steps.length >= 5, '独立 ai-steps 路由也能读到');
check(ai.schema().tools.length === 17, 'AI 端工具清单 17 项（含 lora.env / lora.engine）', ai.schema().tools.map(t => t.name).join(', '));
check(ai.status().tools === 17, 'status 如实回报工具数');

globalThis.fetch = realFetch;
rmSync(tmp, { recursive: true, force: true });
console.log(`\n=== AI 风格库工具冒烟结果：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
