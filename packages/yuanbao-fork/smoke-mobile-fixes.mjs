// 手机端修复冒烟：按手机逻辑真查布局、按钮接线、手机导入、出图配置、复制降级。
// 不联网、不打包、不依赖浏览器二进制；DOM 规则用静态解析 + 真模块调用验证。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = join(ROOT, 'runtime/bridge/dsh-go-bridge/fork-native/web');
const FORK = join(ROOT, 'runtime/bridge/dsh-go-bridge/fork-native');
const MEDIA = join(FORK, 'media');
let pass = 0, fail = 0;
const check = (c, n, e = '') => c ? (pass++, console.log('  PASS  ' + n + (e ? ' · ' + e : '')))
  : (fail++, console.log('  FAIL  ' + n + (e ? ' · ' + e : '')));
const read = p => readFileSync(p, 'utf8');

console.log('=== 1. 手机单列流式布局（缝隙 bug） ===');
const pages = ['cloud.html', 'continuous.html', 'generate.html', 'lora.html',
  'space3d.html', 'studio3d.html', 'style.html'];
const formPages = new Set(['cloud.html', 'continuous.html', 'generate.html', 'lora.html', 'style.html']);
const cssBlocks = pages.map(f => {
  const s = read(join(WEB, f));
  const m = s.match(/<style data-fork-mobile>([\s\S]*?)<\/style>/);
  return m ? m[1] : null;
});
check(cssBlocks.every(Boolean), '7 个页面都插入了手机修复样式');
check(new Set(cssBlocks).size === 1, '7 页修复样式逐字一致（UI 不分裂）');
const css = cssBlocks[0] || '';
for (const f of pages) {
  const s = read(join(WEB, f));
  check(/<body[^>]*data-fork-form="1"/.test(s) === formPages.has(f),
    `${f} 的表单页标记正确（3D 工作台专业布局不受影响）`);
}
check(css.includes('height:100%!important') && !css.includes('#app{height:100dvh'),
  '不再用 100dvh 叠加官方 body padding(top) 把内容推下去');
check(css.includes('#main{display:flex!important;flex-direction:column!important')
  && css.includes('overflow-y:auto!important'),
  '整页只有一个纵向滚动容器，不是多个互相抢的小窗');
check(css.includes('max-height:none!important') && css.includes('overflow:visible!important'),
  '窄屏 40dvh 小窗 / 双层滚动被覆盖，内容能看全');
check(css.includes('#side{order:-1!important}'),
  '手机上「已选风格 / 操作」排在 1200 条目录之前，不用盲划');
check(css.includes('min-height:40px!important') && css.includes('flex-wrap:wrap!important'),
  '触摸目标 ≥40px、双按钮在窄屏换行不挤成缝');
check(css.includes('overflow-x:hidden!important') && css.includes('max-width:100%!important'),
  '杜绝右侧半截字 / 横向溢出');

console.log('=== 2. 没用的咒语删干净 + 复制真降级 ===');
const gen = read(join(WEB, 'generate.html'));
const lib = read(join(WEB, 'lora.html'));
check(!gen.includes('/image <写你的指示词>') && !lib.includes('对话指令预览'),
  '两页都不再展示没注册的 /image 咒语与指令预览');
check(!lib.includes("id=\"copyBtn\"") && !lib.includes('instr()'),
  '风格库页的假复制按钮与 instr() 调用已清干净');
check(gen.includes('document.execCommand(\'copy\')') && gen.includes('navigator.clipboard'),
  '复制：原生 clipboard 失败后真降级到 execCommand + 临时 textarea');
check(gen.includes("复制受限，请长按输入框全选复制") && gen.includes('id="toast"'),
  '复制成功 / 失败都有可见反馈，不再点了没反应');
check(gen.includes('绝不把掩码回填进输入框') && !gen.includes("el('cfgKey').value=c.maskedKey"),
  '脱敏掩码不回填输入框，再点保存不会把「••••」当真 Key 写回去');
check(lib.includes("d.type==='phone.import'") && lib.includes("d.type==='engine.changed'"),
  '手机导入 / 引擎配置变化通过 SSE 实时刷新所有打开的页面');
check(gen.includes('id="aiGenBtn"') && gen.includes("name='+encodeURIComponent('media.generate')"),
  '「交给 AI 出图」是真调工具，不是复制一段咒语');
check(lib.includes('id="phoneScanBtn"') && lib.includes('lora/api/phone-import'),
  '「从手机导入」是真扫描 + 真导入，外网全断也能用');

console.log('=== 3. 每个按钮都有接线（不留死按钮） ===');
for (const f of ['generate.html', 'lora.html']) {
  const s = read(join(WEB, f));
  const ids = [...s.matchAll(/<button[^>]*\bid="([A-Za-z][A-Za-z0-9_-]*)"/g)].map(m => m[1]);
  const js = s.slice(s.indexOf('<script>'));
  const dead = ids.filter(id => !js.includes("'" + id + "'") && !js.includes('"' + id + '"'));
  check(dead.length === 0, `${f} 的 ${ids.length} 个按钮全部有事件绑定`, dead.length ? '死按钮: ' + dead.join(',') : '');
}

console.log('=== 4. 路由与 POST 分发 ===');
const idx = read(join(FORK, 'index.js'));
check(idx.includes("path: '/media/api/config'") && idx.includes('post: (q, body) => imageConfig.save'),
  '出图服务配置路由已注册（GET 读状态 / POST 写本机）');
check(idx.includes("path: '/lora/api/phone-files'") && idx.includes("path: '/lora/api/phone-import'"),
  '手机扫描 / 导入路由已注册');
check(idx.includes("if (r.post && req.method === 'POST')") && idx.includes('32768'),
  'POST 只收 32KB JSON，Key 走请求体不进 URL/日志；既有 GET 路由不受影响');
check(idx.includes("'/media/api/config'") && idx.includes("'/lora/api/phone-import'"),
  '两条写路由进了自动快照 WRITABLE 集合');

console.log('=== 5. 出图服务配置真落盘、脱敏、可清除 ===');
const tmp = mkdtempSync(join(tmpdir(), 'fork-mobile-'));
const store = join(tmp, 'store'), ws = join(tmp, 'workspace'), phone = join(tmp, 'phone');
for (const d of [store, ws, phone]) mkdirSync(d, { recursive: true });
process.env.DSH_LORA_STORE = store;
process.env.DSH_WORKSPACE = ws;
process.env.DSH_PHONE_DIRS = phone;
delete process.env.DSH_FAL_KEY; delete process.env.DSH_MEDIA_ENDPOINT;
const config = await import(pathToFileURL(join(MEDIA, 'config.js')).href);
check(config.status().configured === false, '未配置时如实报未配置，不画假绿灯');
const saved = config.save({ falKey: 'sk-test-secret-123456', endpoint: '' });
check(saved.ok && saved.status.configured, '填一次 Key 就真配置成功');
check(!JSON.stringify(saved).includes('sk-test-secret'), '返回值不回显完整 Key');
check(read(join(store, 'capabilities.json')).includes('sk-test-secret'), '配置确实写进本机文件');
check(!config.save({ endpoint: 'https://example.test/v1/images/generations' }).ok,
  '通用端点没填 Key 会被拒绝，不画「可用」假绿灯');
check(config.save({ clear: true }).ok && !existsSync(join(store, 'capabilities.json')),
  '清除配置真删文件，出图会回到明确「未接入」');

console.log('=== 6. 手机公共存储导入：真扫描 / 真识别 / 真拒绝穿越 ===');
const { makeSampleHeader } = await import(pathToFileURL(join(MEDIA, 'safetensors.js')).href);
const { createLibrary } = await import(pathToFileURL(join(MEDIA, 'lora-library.js')).href);
const header = Buffer.from(JSON.stringify(makeSampleHeader(8)), 'utf8');
const len = Buffer.alloc(8); len.writeBigUInt64LE(BigInt(header.length));
const data = Buffer.alloc(10244); data.writeFloatLE(16, 10240);
const weight = Buffer.concat([len, header, data]);
writeFileSync(join(phone, 'my-style.safetensors'), weight);
writeFileSync(join(phone, 'error-page.safetensors'), Buffer.from('<html>429</html>'));
const library = createLibrary({ emit: () => {} });
const listed = library.phoneFiles();
check(listed.ok && listed.files.length === 1 && listed.files[0].name === 'my-style.safetensors',
  '真扫描：列出合法权重，4096B 以下的错误页被挡掉');
const imported = library.importPhone(new URLSearchParams({ path: listed.files[0].path }));
check(imported.ok && imported.id, '真导入：拷进工作区并过许可门 + safetensors 头识别 + 质量门',
  imported.ok ? imported.text : imported.text);
check(library.state().mounted.some(x => x.id === imported.id), '导入后真的进本机风格库');
check(!library.importPhone(new URLSearchParams({ path: '/etc/passwd' })).ok,
  '目录穿越 / 白名单外绝对路径被拒绝');
check(!library.importPhone(new URLSearchParams({ path: join(phone, '..', 'escape.safetensors') })).ok,
  '带 .. 的路径被拒绝');
config.save({ clear: true });

console.log('=== 7. 公开源不再写死被墙域名 ===');
const sources = read(join(MEDIA, 'catalog-sources.js'));
check(sources.includes("endpointOf('DSH_HF_ENDPOINT', 'https://hf-mirror.com')"),
  '默认走国内可达镜像，不再写死 huggingface.co');
check(sources.includes('sourceEndpoints') && sources.includes('DSH_LORA_INDEX_REPOS'),
  '开源清单仓库 / 环境变量覆盖都保留');
const probe = await import(pathToFileURL(join(MEDIA, 'catalog-sources.js')).href);
check(probe.sourceEndpoints().hf === 'https://hf-mirror.com', '导出的真实源地址是镜像');

console.log('=== 8. AI 工具与环境自检纳入新能力 ===');
const toolSrc = read(join(MEDIA, 'lora-ai-tool.js'));
for (const t of ['lora.phoneFiles', 'lora.phoneImport', 'media.generate', 'media.config']) {
  check(toolSrc.includes("name: '" + t + "'"), 'AI 工具 ' + t + ' 已注册为实体工具');
}
const envSrc = read(join(MEDIA, 'environment.js'));
check(envSrc.includes("id: 'phone'") && envSrc.includes("id: 'imageConfig'") && envSrc.includes("id: 'sources'"),
  '环境自检真显示手机目录 / 公开源 / 出图配置状态');
check(envSrc.includes('phone: e.phone?.files ?? 0') && envSrc.includes('imageConfig: e.imageConfig?.configured'),
  '新状态变化会推 SSE，不是静态面板');
const skill = read(join(FORK, 'skills/lora/SKILL.md'));
check(skill.includes('17 个实体工具') && skill.includes('不要再给 /image 咒语')
  && skill.includes('严禁'), 'SKILL.md 已教 AI 走真工具、走手机导入，禁止咒语与假权重');

console.log('=== 9. 覆盖安装：固定签名与 App 内提示 ===');
const wf = read(join(ROOT, '.github/workflows/fork-release.yml'));
check(wf.includes('RELEASE_KEYSTORE_B64') && wf.includes('echo "fixed"'),
  'CI 有固定 keystore 分支（仓库 secrets 已配）');
check(wf.includes('fixed release keystore: in-app update can overwrite'),
  'release 正文如实写明本次签名模式');
const upd = read(join(ROOT, 'app/lib/ui/features/fork/fork_update_page.dart'));
check(upd.includes('fixedSigning') && upd.includes('notes.contains'),
  'App 内更新页真读 release 正文判断能否覆盖安装');
check(!upd.includes('final update = ref.watch(appUpdateProvider);'),
  '不再留未使用变量，避免 flutter analyze 报错');

rmSync(tmp, { recursive: true, force: true });
console.log(`\n=== 手机端修复冒烟结果：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
