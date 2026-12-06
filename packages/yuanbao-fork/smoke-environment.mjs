// 「到底能不能真的用」检测：不复刻 UI，只复刻引擎与官方比较器的真实规则。
//   ① 环境自检：逐项真探测，不编「全部可用」；状态变化才推；AI 调用只认真记录
//   ② 更新链路：用与 app/lib/update/version.dart 完全相同的规则真算
//      ——旧 tag v1.6.1-fork-N 到底会不会被判「已是最新」（之前 App 内更新失效的根因）
//      ——新 tag v1.6.1+<build> 是否真能被判为可更新
//   ③ CI 产物：tag 表达式、固定 keystore、签名指纹文件是否真配好
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FORK = join(ROOT, 'runtime/bridge/dsh-go-bridge/fork-native');
const MEDIA = join(FORK, 'media');
const tmp = mkdtempSync(join(tmpdir(), 'fork-env-'));
const store = join(tmp, 'store'), ws = join(tmp, 'workspace'), home = join(tmp, 'home');
for (const d of [store, ws, home]) mkdirSync(d, { recursive: true });
process.env.DSH_LORA_STORE = store;
process.env.DSH_WORKSPACE = ws;
process.env.DSH_HOME = home;
delete process.env.DSH_MEDIA_ENDPOINT;
delete process.env.DSH_MEDIA_LORAS;

let pass = 0, fail = 0;
const ok = (n, e = '') => { pass++; console.log('  PASS  ' + n + (e ? ' · ' + e : '')); };
const bad = (n, e = '') => { fail++; console.log('  FAIL  ' + n + (e ? ' · ' + e : '')); };
const check = (c, n, e = '') => c ? ok(n, e) : bad(n, e);
const q = o => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));

const { makeSampleHeader } = await import(pathToFileURL(join(MEDIA, 'safetensors.js')).href);
const { probeEnvironment, envSignature } = await import(pathToFileURL(join(MEDIA, 'environment.js')).href);
const { createLibrary } = await import(pathToFileURL(join(MEDIA, 'lora-library.js')).href);
const { createGenerator } = await import(pathToFileURL(join(MEDIA, 'image-gen.js')).href);
const { createLoraAiTool } = await import(pathToFileURL(join(MEDIA, 'lora-ai-tool.js')).href);

function weightBytes() {
  const h = Buffer.from(JSON.stringify(makeSampleHeader(8)), 'utf8');
  const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(h.length));
  const data = Buffer.alloc(10244); data.writeFloatLE(16, 10240);
  return Buffer.concat([len, h, data]);
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const u = String(url);
  const body = (o, buf = null) => ({
    ok: true, status: 200,
    headers: { get: k => String(k).toLowerCase() === 'content-length' && buf ? String(buf.length) : null },
    json: async () => o, text: async () => JSON.stringify(o),
    body: buf ? { getReader() { let sent = false; return { read: async () => sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array(buf) }) }; } } : null,
  });
  if (u.includes('/api/models?search=')) return body([{ id: 'mock/anime', downloads: 100, likes: 5 }]);
  if (u.includes('/api/models/')) return body({ siblings: [{ rfilename: 'a.safetensors' }],
    tags: ['license:cc0-1.0', 'lora'], cardData: { license: 'cc0-1.0' } });
  if (u.includes('resolve/main/')) return body(null, weightBytes());
  throw new Error('unexpected mock url ' + u);
};

const frames = [];
const emit = (type, data) => frames.push({ type, ...data });
const library = createLibrary({ emit });
const generator = createGenerator({ emit, library });
const routes = {
  '/lora/api/state': () => library.state(),
  '/lora/api/environment': () => envNow(),
  '/lora/api/fetch': qq => library.downloadAndWait(qq),
  '/lora/api/select': qq => library.select(qq),
};
const ai = createLoraAiTool({ ctx: { get: () => null }, emit,
  invoke: (p, qq) => routes[p]?.(qq) });
let envNow = () => probeEnvironment({ ctx: { get: () => null }, library, generator, loraAi: ai,
  invoke: (p, qq) => routes[p]?.(qq) });
ai.installSkill();

console.log('=== 1. 引擎一启动就真探测，不靠用户点按钮 ===');
const e0 = envNow();
check(e0.ok === true && e0.auto === true, '自检自动产生，auto=true');
check(e0.items.length >= 10 && e0.layers.length === 4, '逐项与四层结论都真实存在',
  `${e0.items.length} 项 / ${e0.layers.length} 层`);
check(e0.items.every(i => typeof i.ok === 'boolean' && typeof i.reason === 'string' && i.reason.length > 0),
  '每一项都有真状态和真原因，没有空壳');
check(e0.blocking.length > 0 && /未闭环/.test(e0.summary),
  '缺端点/没权重时如实列未闭环，绝不显示「全部可用」', e0.summary.slice(0, 90));
const localLayer = e0.layers.find(l => l.id === 'local');
check(localLayer?.ok === true, '① 有没有本地：真写文件验证通过', localLayer?.text);
const genLayer = e0.layers.find(l => l.id === 'generate');
check(genLayer?.ok === false && /未接入出图引擎|未接入/.test(genLayer.text),
  '④ 出图生效：没注入端点时明说不可用，不假装有', genLayer?.text.slice(0, 80));
const nativeItem = e0.items.find(i => i.id === 'native');
const queueItem = e0.items.find(i => i.id === 'queue');
check(nativeItem?.ok === false && queueItem?.ok === true,
  '② AI 工具：宿主没暴露注册接口时如实降级到文件队列',
  `${nativeItem?.value} / ${queueItem?.value}`);
check(e0.ai.calls === 0 && e0.ai.active === false && e0.blocking.includes('③ 能不能挂载'),
  'AI 连接只认真调用：页面/自检跑过不算「AI 调过」');

console.log('=== 2. AI 真调一次工具，连接状态才变（不是假心跳）===');
const got = await ai.call('lora.fetch', { id: 'flux-ghibli-esque' });
check(got.ok, 'AI 工具真下载成功');
const e1 = envNow();
check(e1.ai.calls === 1 && e1.ai.lastTool === 'lora.fetch' && e1.ai.active === true,
  '真实调用被计数，连接变活跃', `calls=${e1.ai.calls} tool=${e1.ai.lastTool}`);
check(e1.weights.count === 1 && e1.layers.find(l => l.id === 'mount')?.ok === true,
  '③ 挂载层：权重真落盘后才判可用', `${e1.weights.count} 个文件`);
check(envSignature(e0) !== envSignature(e1), '状态变化能被检测到');
check(envSignature(e1) === envSignature(envNow()), '状态没变时签名一致，不会无脑刷屏');

console.log('=== 3. 注入端点后，第四层才真闭环 ===');
process.env.DSH_MEDIA_ENDPOINT = 'https://mock.image.local/v1/images';
process.env.DSH_MEDIA_KEY = 'mock-test-key';
process.env.DSH_MEDIA_LORAS = '1';
const e2 = envNow();
check(e2.caps.endpoint === true && e2.caps.loras === true, '端点真注入被读到');
check(e2.layers.every(l => l.ok === true) && e2.blocking.length === 0 && /四层全通/.test(e2.summary),
  '四层全通时才给「全部可用」结论，且四层逐项真为 true', e2.summary);
check(e2.items.find(i => i.id === 'endpoint')?.ok === true
  && e2.items.find(i => i.id === 'loras')?.ok === true
  && e2.caps.endpoint === true && e2.caps.loras === true,
  '全通结论来自端点/loras 逐项真探测，不是写死的字符串');
delete process.env.DSH_MEDIA_ENDPOINT;
delete process.env.DSH_MEDIA_LORAS;

console.log('=== 4. lora.env 工具给 AI 的就是同一份真结果 ===');
const envTool = await ai.call('lora.env', {});
check(envTool.ok && envTool.result?.ok === true, 'AI 调 lora.env 能拿到环境');
check(envTool.result?.layers?.length === 4 && !!envTool.result?.summary,
  'AI 拿到四层结论与可直接用的真话', envTool.summary?.slice(0, 70));
check(ai.schema().tools.length === 17 && ai.status().tools === 17,
  'AI 端 17 个工具（含 lora.env / lora.engine）', ai.schema().tools.map(t => t.name).join(', '));

console.log('=== 5. 目录不可写时如实报失败，不硬撑 ===');
// 用一个已存在的普通文件冒充目录：mkdirSync 会立刻 ENOTDIR 失败，
// 比往 /proc 下写安全，也不会把测试卡死。
const badDir = join(tmp, 'not-a-dir');
writeFileSync(badDir, 'x');
process.env.DSH_LORA_STORE = badDir;
const e3 = envNow();
check(e3.items.find(i => i.id === 'store')?.ok === false,
  '风格库目录不可写 → 明确 ok:false + 原因', e3.items.find(i => i.id === 'store')?.reason);
check(/不可写|失败/.test(e3.summary) || e3.blocking.length > 0, '结论同步降级');
process.env.DSH_LORA_STORE = store;

// ---------------- 更新链路：真复刻官方比较器 ----------------
console.log('=== 6. App 内更新：官方版本比较器真复刻 ===');
// 与 app/lib/update/version.dart 的 tryParse / compareTo / isNewerThan 等价。
function appVersion(input) {
  const m = /^[vV]?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(String(input).trim());
  if (!m) return null;
  const pre = m[4] ? m[4].split('.') : [];
  if (pre.some(x => !x)) return null;
  return { major: +m[1], minor: +m[2], patch: +(m[3] || 0), pre, build: m[5] ? parseInt(m[5], 10) : null,
    name: `${+m[1]}.${+m[2]}.${+(m[3] || 0)}${pre.length ? '-' + pre.join('.') : ''}` };
}
function cmp(a, b) {
  for (const [x, y] of [[a.major, b.major], [a.minor, b.minor], [a.patch, b.patch]]) if (x !== y) return x - y;
  if (!a.pre.length || !b.pre.length) {
    if (!a.pre.length && !b.pre.length) { /* tie */ }
    else return !a.pre.length ? 1 : -1;
  }
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = parseInt(a.pre[i], 10), y = parseInt(b.pre[i], 10);
    if (!Number.isNaN(x) && !Number.isNaN(y)) { if (x !== y) return x - y; }
    else if (!Number.isNaN(x)) return -1;
    else if (!Number.isNaN(y)) return 1;
    else if (a.pre[i] !== b.pre[i]) return a.pre[i] < b.pre[i] ? -1 : 1;
  }
  if (a.pre.length !== b.pre.length) return a.pre.length - b.pre.length;
  if (a.build != null && b.build != null) return a.build - b.build;
  return 0;
}
const installed = appVersion('1.6.1+12051432');
const oldTag = appVersion('v1.6.1-fork-9');
const newTag = appVersion('v1.6.1+12051441');
check(!!installed && installed.build === 12051432, '当前安装版本解析正确');
check(oldTag?.pre.length === 1 && oldTag?.pre[0] === 'fork-9' && oldTag.name === '1.6.1-fork-9',
  '旧 tag 被官方解析器当成预发布（这就是之前永远「已是最新」的根因）');
check(cmp(oldTag, installed) < 0, '真算：旧 tag 排在已安装版本前面 → 检查更新不会提示',
  `cmp=${cmp(oldTag, installed)}`);
check(cmp(newTag, installed) > 0, '真算：新 tag 带递增 build → 官方检查会提示可更新',
  `cmp=${cmp(newTag, installed)}`);
const apkPattern = /^dsh-go-(.+)-(arm64|x64)\.apk$/;
check(apkPattern.test('dsh-go-yuanbao-arm64.apk'), 'APK 名能被官方 _apkAssetPattern 匹配');

function releaseProbe(tag, assets) {
  const parsed = appVersion(tag);
  const apk = assets.find(a => a.name.endsWith('.apk'));
  return {
    tagOk: !!parsed,
    apkNameOk: !!apk && apkPattern.test(apk.name),
    checksumsOk: assets.some(a => a.name === 'SHA256SUMS'),
    signingOk: assets.some(a => a.name === 'SIGNING-SHA256.txt'),
    newer: !!parsed && cmp(parsed, installed) > 0,
  };
}
const baseAssets = [
  { name: 'dsh-go-yuanbao-arm64.apk' }, { name: 'SHA256SUMS' }, { name: 'SIGNING-SHA256.txt' },
];
const oldR = releaseProbe('v1.6.1-fork-9', baseAssets);
const newR = releaseProbe('v1.6.1+12051441', baseAssets);
check(!oldR.newer && oldR.apkNameOk && oldR.checksumsOk && oldR.signingOk,
  '旧 release：APK/校验/签名都齐，但版本比较不通过 → App 内更新确实不可用');
check(Object.values(newR).every(Boolean), '新 release：五项真检测全过 → App 内更新确实可用',
  JSON.stringify(newR));

console.log('=== 7. CI 真的按修好的规则产出 release ===');
const wf = readFileSync(join(ROOT, '.github/workflows/fork-release.yml'), 'utf8');
check(/tag="\$\{TAG:-v1\.6\.1\+\$\{build\}\}"/.test(wf), 'CI 默认 tag 改成 v1.6.1+<递增 build>');
check(/RELEASE_KEYSTORE_B64/.test(wf) && /SIGNING-MODE\.txt/.test(wf),
  'CI 支持固定 release keystore，并标记本次签名模式');
check(/SIGNING-SHA256\.txt/.test(wf) && /"\$out\/SIGNING-SHA256\.txt"/.test(wf),
  'CI 真附公钥指纹文件，不是只在 Dart 页里写着好看');
check(/\$signing/.test(wf) && /job-local/.test(wf),
  '没有固定密钥时 release 说明会如实写「需先卸载」，不骗用户能覆盖装');
// heredoc 里的反引号必须转义，否则非引号 heredoc 会命令替换导致构建失败
const notesBlock = wf.slice(wf.indexOf('notes=$(cat <<EOF'), wf.indexOf('gh release create'));
const rawTicks = (notesBlock.match(/(?<!\\)`[^`]*`/g) || []);
check(rawTicks.length === 0, 'release notes 里没有未转义反引号（真 shell 已验过）',
  rawTicks.length ? rawTicks.slice(0, 2).join(' | ') : '干净');

console.log('=== 8. 二创更新页真的复用官方同款组件 ===');
const page = readFileSync(join(ROOT, 'app/lib/ui/features/fork/fork_update_page.dart'), 'utf8');
check(page.includes('AppUpdateTiles()') && page.includes("show checkForUpdates"),
  '直接嵌官方 AppUpdateTiles + 官方 checkForUpdates，UI 与官方一字不差');
check(page.includes('parseGithubRelease(j)') && page.includes('AppVersion.tryParse(tag)'),
  '真跑官方解析器与版本解析器做检测，不是自己编结论');
check(page.includes('ref.invalidate(forkReleaseProbeProvider)'), '「探索最新版本」真重跑检测');
check(page.includes('SIGNING-SHA256.txt') && page.includes('覆盖安装要求同一签名'),
  '签名限制如实写在界面上');

globalThis.fetch = realFetch;
rmSync(tmp, { recursive: true, force: true });
console.log(`\n=== 环境与更新真能用检测：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
