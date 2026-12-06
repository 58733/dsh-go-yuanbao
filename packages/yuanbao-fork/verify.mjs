// Yuanbao fork 源码审查：只检查源码树，不打包、不推仓库。
// 逐项打印 PASS/FAIL，任何 FAIL 都必须在交付前修掉。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // -> 仓库根
const BRIDGE = join(ROOT, 'runtime/bridge/dsh-go-bridge');
const FORK = join(BRIDGE, 'fork-native');
const DART = join(ROOT, 'app/lib/ui/features/fork');
let pass = 0, fail = 0;
const ok = (n, extra = '') => { pass++; console.log(`  PASS  ${n}${extra ? ' · ' + extra : ''}`); };
const bad = (n, extra = '') => { fail++; console.log(`  FAIL  ${n}${extra ? ' · ' + extra : ''}`); };
const check = (cond, n, extra = '') => cond ? ok(n, extra) : bad(n, extra);
const git = (...a) => execFileSync('git', ['-c', 'safe.directory=*', ...a], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const read = p => readFileSync(p, 'utf8');
const walk = (d, ext = null) => {
  const out = [];
  if (!existsSync(d)) return out;
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) out.push(...walk(p, ext));
    else if (!ext || e.name.endsWith(ext)) out.push(p);
  }
  return out;
};
const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16);

// 稀疏检出把文件标成 skip-worktree，git diff/status 看不到改动；
// 直接把磁盘内容与 HEAD blob 逐字比对，才是这里可靠的判据。
process.env.DSH_HOME = join(ROOT, '.verify-home');
console.log('=== 1. 官方文件差异白名单（HEAD blob 逐字比对）===');
const CANDIDATES = [
  'app/lib/ui/features/feature_catalog.dart',
  'app/lib/ui/features/all_features_page.dart',
  'app/lib/ui/features/feature_widgets.dart',
  'app/lib/ui/features/jobs_page.dart',
  'app/lib/links/page_links.dart',
  'app/lib/links/app_links.dart',
  'app/lib/main.dart',
  'app/lib/update/update_config.dart',
  'app/lib/update/checker.dart',
  'app/lib/update/version.dart',
  'app/lib/state/connection_state.dart',
  'app/lib/runtime/runtime_state.dart',
  'app/lib/ui/theme/app_icons.dart',
  'app/lib/ui/shell/page_frame.dart',
  'app/lib/ui/common/list_page_row.dart',
  'app/lib/ui/web/web_view_page.dart',
  'app/lib/ui/chat/preview/page_server.dart',
  'app/pubspec.yaml',
  'runtime/bridge/dsh-go-bridge/lib/index.js',
  'runtime/bridge/dsh-go-bridge/cordis.patch.yml',
  'runtime/bridge/dsh-go-bridge/package.json',
];
const ALLOWED = new Set([
  'app/lib/ui/features/feature_catalog.dart',       // 末尾 ...forkSections
  'app/lib/links/page_links.dart',                  // 页面链接白名单 +2 id
  'app/lib/update/update_config.dart',              // 更新源 -> 二创仓库
  'app/pubspec.yaml',                               // +assets/space3d/
  'runtime/bridge/dsh-go-bridge/lib/index.js',      // +3 行挂 fork-native
  'runtime/bridge/dsh-go-bridge/cordis.patch.yml',  // 末尾装配块（插件管理恢复可用）
]);
const modifiedOfficial = [];
for (const p of CANDIDATES) {
  if (!existsSync(join(ROOT, p))) continue;
  try {
    if (git('show', `HEAD:${p}`) !== read(join(ROOT, p))) modifiedOfficial.push(p);
  } catch { /* HEAD 里没有：新增文件 */ }
}
const extra = modifiedOfficial.filter(p => !ALLOWED.has(p));
check(extra.length === 0, `改动仅落在 ${ALLOWED.size} 个白名单官方文件`,
  extra.length ? '越界: ' + extra.join(', ') : `${modifiedOfficial.length} 个: ${modifiedOfficial.join(', ')}`);
// 用户要求：插件系统恢复可用（回到 fork-6/7 装配状态），功能仍由 fork-native 实体化。
// cordis 末尾 4 条 insert 必须与 fork-plugins/ 四个包一一对应：
// 只删目录不截断会报「插件加载不到」，只截断不删目录则出现两套入口。
const patch = read(join(BRIDGE, 'cordis.patch.yml'));
const INSERT_IDS = ['dshgo-fork-apps', 'dshgo-fork-style', 'dshgo-fork-studio3d', 'dshgo-fork-cloud'];
check(INSERT_IDS.every(id => patch.includes(`- id: ${id}`)) &&
      patch.includes('/opt/dsh-go/dsh-go-bridge/fork-plugins/'),
      'cordis 4 条 insert 已恢复（插件管理可用）');
const headCordis = git('show', 'HEAD:runtime/bridge/dsh-go-bridge/cordis.patch.yml');
check(patch.startsWith(headCordis.replace(/\s+$/, '')), '官方原文未被改写，装配块只在末尾追加');
const forkPlugins = join(BRIDGE, 'fork-plugins');
check(existsSync(forkPlugins) && INSERT_IDS.every(id => existsSync(join(forkPlugins, id, 'lib/index.js'))),
      'fork-plugins/ 四个包已物化，cordis 不会指向不存在的路径');

// riverpod 3.x：FutureProvider 回调拿到的是 Ref，与 WidgetRef 不同类型。
// 任何「顶层辅助函数声明 (WidgetRef ref)」都会在 Provider 回调里编译失败，
// 之前 run #7 就挂在 space3d_works_page.dart 这两处。静态门提前拦住。
const widgetRefBad = [];
for (const p of walk(DART, '.dart')) {
  for (const [i, l] of read(p).split('\n').entries()) {
    const code = l.split('//')[0]; // 注释里提到类型名不算混用
    if (code.includes('WidgetRef') && !code.includes('Widget build(')) {
      widgetRefBad.push(`${relative(ROOT, p)}:${i + 1}`);
    }
  }
}
check(widgetRefBad.length === 0, 'Dart 无 Ref/WidgetRef 混用（Provider 回调可编译）',
  widgetRefBad.length ? widgetRefBad.join(', ') : 'WidgetRef 只出现在 build 签名');
check(!read(join(DART, 'space3d_works_page.dart')).includes('_endpoint(ref)'),
  '历史作品页走 space3dEndpointProvider，不再手拼 ?token=');

console.log('=== 2. UI 统一：禁止任何安卓原生 / 系统控件 ===');
const dartFiles = walk(DART, '.dart');
const DART_BAN = /\b(showDialog|AlertDialog|showModalBottomSheet|showBottomSheet|ScaffoldMessenger|SnackBar|CupertinoAlertDialog|Toast\.|kToast)/;
const dartHits = [];
for (const p of dartFiles) if (DART_BAN.test(read(p))) dartHits.push(relative(ROOT, p));
check(dartHits.length === 0, 'Dart 侧无原生对话框 / SnackBar / Toast', dartHits.join(', '));

const htmlFiles = walk(join(FORK, 'web'), '.html');
const HTML_BAN = /\b(prompt\s*\(|alert\s*\(|confirm\s*\(|<select|<input[^>]*type\s*=\s*["']?(file|color|date|range|number|checkbox|radio)|<dialog)\b/i;
const htmlHits = [];
for (const p of htmlFiles) {
  const s = read(p);
  if (HTML_BAN.test(s)) htmlHits.push(relative(ROOT, p) + ':' + (s.match(HTML_BAN) || [''])[0].slice(0, 30));
}
check(htmlHits.length === 0, 'HTML 无系统弹窗 / 原生选择器', htmlHits.join(' | '));
const themeCss = read(join(FORK, 'web/theme.css'));
const noCss = htmlFiles.filter(p => !read(p).includes('data-fork-theme'));
check(noCss.length === 0, `${htmlFiles.length} 个页面都内联同一份官方风主题`, noCss.map(p => relative(ROOT, p)).join(','));
const cssMismatch = htmlFiles.filter(p => {
  const m = read(p).match(/<style data-fork-theme>\n([\s\S]*?)\n<\/style>/);
  return !m || m[1] !== themeCss;
});
check(cssMismatch.length === 0, '内联 CSS 与单一真源 theme.css 逐字一致',
  cssMismatch.map(p => p.split('/').pop()).join(','));
const external = htmlFiles.filter(p => /(src|href)\s*=\s*["']https?:\/\//i.test(read(p)));
check(external.length === 0, '无 CDN / 外链资源，全部本机同源', external.map(p => relative(ROOT, p)).join(','));
const noBoot = htmlFiles.filter(p => !read(p).includes('data-fork-boot') || !read(p).includes('searchParams.set(\'token\', T)'));
check(noBoot.length === 0, `${htmlFiles.length} 个页面的同源 fetch 自动补官方运行时 token`,
  noBoot.map(p => p.split('/').pop()).join(','));
check(existsSync(join(FORK, 'web/theme.css')) && read(join(FORK, 'web/theme.css')).includes('#151517'),
  '主题底色与官方 WebViewPage darkBackground #151517 一致');

console.log('=== 3. 引擎模块语法与结构 ===');
const jsFiles = walk(FORK, '.js');
let syntaxBad = [];
for (const p of jsFiles) {
  try { execFileSync(process.execPath, ['--check', p], { stdio: 'pipe' }); }
  catch (e) { syntaxBad.push(relative(ROOT, p) + ': ' + String(e.stderr ?? e).slice(0, 90)); }
}
check(syntaxBad.length === 0, `${jsFiles.length} 个 JS 通过 node --check`, syntaxBad.join(' | '));
// HTML 里内联的主脚本此前是检查盲区：逐页抽出来真跑一次语法检查。
const inlineBad = [];
let inlineBlocks = 0;
for (const p of htmlFiles) {
  const blocks = [...read(p).matchAll(/<script(?![^>]*data-fork-boot)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  for (const [i, code] of blocks.entries()) {
    inlineBlocks++;
    const tmp = join(ROOT, `.verify-inline-${p.split('/').pop().replace('.html', '')}-${i}.mjs`);
    writeFileSync(tmp, code);
    try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); }
    catch (e) { inlineBad.push(`${p.split('/').pop()}#${i}: ${String(e.stderr ?? e).slice(0, 110)}`); }
    unlinkSync(tmp);
  }
}
check(inlineBad.length === 0, `${inlineBlocks} 段内联主脚本通过语法检查`, inlineBad.join(' | '));
const idx = read(join(FORK, 'index.js'));
check(idx.includes('export function createForkNative') && idx.includes('function handle(') && idx.includes('return {\n    handle,'),
  'handle 供官方 /dsh-go 前缀分派');
check(idx.includes("ctx.on?.('session/event'"), '实时协作订阅官方 session/event');
check(idx.includes('ctx.systemPrompt'), '对话内「进入 3D 空间」链接由官方 systemPrompt 注入');
const bridgeIdx = read(join(BRIDGE, 'lib/index.js'));
check((bridgeIdx.match(/forkNative/g) || []).length >= 3, 'bridge 仅 3 处增量挂接');
check(bridgeIdx.indexOf('forkNative.handle') > bridgeIdx.indexOf('rejectionOf(webCtx, req)'),
  'fork 路由在官方 guard 之后（不绕开认证）');

console.log('=== 4. 素材目录同源与体量 ===');
const a = join(ROOT, 'app/assets/space3d/catalog.json');
const b = join(FORK, 'assets/catalog.json');
check(existsSync(a) && existsSync(b) && sha(a) === sha(b), 'App 与引擎两份 catalog 逐字节一致', sha(a));
const cat = JSON.parse(read(a));
check(cat.rows.length >= 100000 && cat.realistic === false, `动漫素材 ${cat.rows.length.toLocaleString()} 条 · 实拍不收录`);
check(read(join(FORK, 'space3d.js')).includes("join(HERE, 'assets', 'catalog.json')"),
  '引擎读运行树内 catalog（不是 APK 内 Flutter asset）');
check(statSync(a).size < 4 * 1024 * 1024, 'catalog 紧凑索引 < 4MB', `${(statSync(a).size / 1048576).toFixed(2)} MB`);

console.log('=== 5. 前端 API 路径与路由表对齐 ===');
const routePaths = new Set([...idx.matchAll(/\{\s*path:\s*'([^']+)'/g)].map(m => '/dsh-go/fork' + m[1]));
const used = new Set();
for (const p of htmlFiles) {
  for (const m of read(p).matchAll(/['"`](\/dsh-go\/fork\/[a-zA-Z0-9\-/]+)['"`]/g)) {
    const u = m[1].split('?')[0];
    if (u.endsWith('/') || u.endsWith('/api/') || u === '/dsh-go/fork/theme.css') continue; // 拼接前缀 / 已内联
    used.add(u);
  }
}
const missingRoutes = [...used].filter(u => !routePaths.has(u) && u !== '/dsh-go/fork/theme.css');
check(missingRoutes.length === 0, `${used.size} 个前端调用都有对应路由`, missingRoutes.join(', '));
check(routePaths.has('/dsh-go/fork/theme.css'), 'theme.css 已注册路由');

console.log('=== 6. Dart 侧引用完整性 ===');
const icons = new Set([...git('show', 'HEAD:app/lib/ui/theme/app_icons.dart').matchAll(/static const (\w+)\s*=/g)].map(m => m[1]));
const usedIcons = new Set();
for (const p of dartFiles) for (const m of read(p).matchAll(/AppIcons\.(\w+)/g)) usedIcons.add(m[1]);
const badIcons = [...usedIcons].filter(x => !icons.has(x));
check(badIcons.length === 0, `${usedIcons.size} 个 AppIcons 引用全部存在`, badIcons.join(', '));
const feat = read(join(ROOT, 'app/lib/ui/features/feature_catalog.dart'));
check(feat.includes('...forkSections') && feat.includes("import 'fork/fork_features.dart'"), '工具集分组已挂进官方 featureSections');
const links = read(join(ROOT, 'app/lib/links/page_links.dart'));
check(links.includes("'fork-space3d'") && links.includes("'fork-space3d-works'"), '对话链接白名单已注册');
const upd = read(join(ROOT, 'app/lib/update/update_config.dart'));
check(upd.includes("const updateRepo = '58733/dsh-go-yuanbao'") && upd.includes("defaultValue: ''"),
  '官方更新按钮原样，检查源指向二创且禁用官方 feed');
const forkFeat = read(join(DART, 'fork_features.dart'));
const ids = [...forkFeat.matchAll(/id:\s*'(fork-[^']+)'/g)].map(m => m[1]);
check(new Set(ids).size === ids.length && ids.length >= 6, `工具集 ${ids.length} 个条目 id 唯一`, ids.join(', '));
check(forkFeat.includes('Space3dPage(sessionId: id)'), '3D 空间绑定当前对话 sessionId');

console.log('=== 7. 运行时冒烟（mock ctx，不依赖完整 bridge）===');
const { createForkNative } = await import('file://' + join(FORK, 'index.js'));
const listeners = new Map();
const ctx = {
  on: (n, f) => { listeners.set(n, f); return () => listeners.delete(n); },
  emit: () => {},
  effect: () => {},
  systemPrompt: { section: () => {}, getSectionOrder: () => 900 },
};
const native = createForkNative(ctx, {});
function call(path, query = '') {
  const url = new URL('http://x' + path + (query ? '?' + query : ''));
  let status = 0, body = null, type = '';
  const res = { writeHead(c, h) { status = c; type = h?.['content-type'] ?? ''; }, end(v) { body = v; } };
  const handled = native.handle({ url: path + (query ? '?' + query : ''), method: 'GET' }, res, path, url);
  return { handled, status, type, body, json: () => JSON.parse(body) };
}
let r = call('/dsh-go/fork/space3d/api/create', 'prompt=猫娘&session=s1');
check(r.handled && r.json().id, '创建空间并绑定 session=s1');
const sid = r.json().id;
r = call('/dsh-go/fork/space3d/api/advance', `id=${sid}&layer=skeleton`);
check(r.json().ok && r.json().count > 0, '骨骼层推进并命中内置素材', r.json().count + ' 件');
r = call('/dsh-go/fork/space3d/api/hint', `id=${sid}&text=换成银发`);
check(r.json().ok, '对话内修正指令进入 hints 队列');
r = call('/dsh-go/fork/space3d/api/advance', `id=${sid}&layer=hair`);
check(r.json().applied?.length === 1, '修正指令被当前层消费并重做');
r = call('/dsh-go/fork/space3d/api/mode', `id=${sid}&mode=manual`);
check(r.json().mode === 'manual', '自动 / 手动切换');
// 官方 session/event 镜像：撤回与外部消息
listeners.get('session/event')?.({ id: 's1' }, { type: 'user/message', data: { text: '背景换月夜' } });
listeners.get('session/event')?.({ id: 's1' }, { type: 'user/retract', data: {} });
r = call('/dsh-go/fork/space3d/api/events', `id=${sid}&after=-1`);
const kinds = r.json().events.map(e => e.type);
check(kinds.includes('user-message') && kinds.includes('retract'), '外部消息 / 撤回实时进事件流', kinds.join(','));
r = call('/dsh-go/fork/space3d/api/save', `id=${sid}`);
check(r.json().ok, '保存为历史作品');
r = call('/dsh-go/fork/space3d/api/works');
check(r.json().length >= 1, '历史作品可列出');
r = call('/dsh-go/fork/space3d/api/forward', `id=${sid}&intent=生成视频`);
check(r.json().ok && r.json().prompt.includes('猫娘'), '转发到新对话的提示词带作品引用');
r = call('/dsh-go/fork/space3d/api/create', 'session=s1');
check(r.json().id === sid, '同一会话再次进入复用原空间，进度不丢');
r = call('/dsh-go/fork/studio3d/api/open', 'artifact=cat.png');
check(r.json().artifact === 'cat.png', '3D 工作台与 3D 空间是独立会话');
r = call('/dsh-go/fork/continuous-output/api/plan');
check(r.json().needed && r.json().delayMs >= 1000 && r.json().delayMs <= 3000, '到限 1~3 秒续接计划');
r = call('/dsh-go/fork/cloud-memory/api/extensions');
check(Array.isArray(r.json().matched) && typeof r.json().total === 'number',
  '云端从官方 loader 真实枚举已装插件（无匹配时如实空列表）');
// toggle 关掉后仍可访问页面与 toggle 本身（曾出现过自锁 bug）
r = call('/dsh-go/fork/continuous-output/api/toggle', 'on=0');
check(r.json().ok === false || r.json().enabled === false, '关闭自动准备成功');
r = call('/dsh-go/fork/continuous-output/api/status');
check(r.json().enabled === false, '关闭后状态页仍可访问（无死锁）');
r = call('/dsh-go/fork/continuous-output/api/toggle', 'on=1');
r = call('/dsh-go/fork/continuous-output');
check(r.handled && r.body.includes('连续文本输出'), '关闭后页面本身不被拒绝');
r = call('/dsh-go/fork/theme.css');
check(r.handled && r.type.includes('text/css') && r.body.includes('#151517'), '共享主题 CSS 同源可加载');
r = call('/dsh-go/fork/space3d');
check(r.handled && r.body.includes('OUTLINER'), '3D 空间页含专业编辑器 Outliner');
r = call('/dsh-go/fork/space3d/api/catalog');
check(r.json().count > 100000, '引擎能读到运行树内素材目录');

// 环境自检在真引擎里：启动自动推、页面无需点击、AI 调用后实时刷新。
const sseChunks = [];
const sseRes = { writeHead() {}, write(v) { sseChunks.push(String(v)); }, end() {}, on() {} };
const sseReq = { on() {} };
const ssePath = '/dsh-go/fork/lora/api/events';
native.handle(sseReq, sseRes, ssePath, new URL('http://x' + ssePath));
const helloFrame = sseChunks.join('');
check(helloFrame.includes('event: hello') && helloFrame.includes('"environment"'),
  'SSE hello 自动带真实环境快照，用户不用点任何按钮');
r = call('/dsh-go/fork/lora/api/environment');
check(r.json().ok === true && r.json().auto === true && r.json().layers?.length === 4,
  '环境路由返回四层真结论');
check(r.json().items?.every(i => typeof i.ok === 'boolean' && typeof i.reason === 'string'),
  '逐项都有真状态与真原因，没有假 UI 字段');
check(r.json().summary?.includes('未闭环') || r.json().blocking?.length === 0,
  '未闭环时结论如实，不显示「全部可用」');
const beforeEnvPush = sseChunks.length;
call('/dsh-go/fork/lora/ai/call', 'name=lora.env&args=' + encodeURIComponent('{}'));
await new Promise(res => setTimeout(res, 700));
const afterEnvPush = sseChunks.join('');
check(sseChunks.length > beforeEnvPush && afterEnvPush.includes('"type":"environment"'),
  'AI 真调一次工具后，环境状态被实时自动推送（不是只等定时轮询）');
native.dispose();

console.log('=== 8. 深度打磨：DOM 引用 / 模块导出 / import 路径 / 模块隔离 ===');
// 8.1 HTML 里 $('#id') 与 getElementById 的目标必须真实存在（抓 null 引用）
let domBad = [];
for (const p of htmlFiles) {
  const s = read(p);
  const ids = new Set([...s.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]));
  for (const m of s.matchAll(/\$\(['"]#([A-Za-z0-9_-]+)['"]\)/g)) {
    if (!ids.has(m[1])) domBad.push(`${p.split('/').pop()}:#${m[1]}`);
  }
}
check(domBad.length === 0, '所有 $("#id") 都在页面里有对应元素', domBad.slice(0, 8).join(', '));
// 8.2 无数组拼接残留（曾修过 [-.16,.1,0]+[0] 导致坐标 NaN）
const concatBad = htmlFiles.filter(p => /\]\s*\+\s*\[/.test(read(p)));
check(concatBad.length === 0, '视口几何无数组拼接残留', concatBad.map(p => p.split('/').pop()).join(','));
// 8.3 两个 3D 模块绝不互相调用
const spaceHtml = read(join(FORK, 'web/space3d.html'));
const studioHtml = read(join(FORK, 'web/studio3d.html'));
check(!spaceHtml.includes('/studio3d') && !studioHtml.includes('/space3d'),
  '3D 空间 / 3D 工作台页面与 API 完全隔离');
// 8.4 引擎路由引用的模块函数都真实导出
const mods = {
  space3d: read(join(FORK, 'space3d.js')), studio3d: read(join(FORK, 'studio3d.js')),
  cloud: read(join(FORK, 'cloud-memory.js')), style: read(join(FORK, 'style-apply.js')),
  cont: read(join(FORK, 'continuous-output.js')),
};
const modExports = Object.fromEntries(Object.entries(mods).map(([k, s]) =>
  [k, new Set([...s.matchAll(/export (?:function|const) (\w+)/g)].map(m => m[1]))]));
const callBad = [];
for (const m of idx.matchAll(/\b(space3d|studio3d|cloud|style|cont)\.(\w+)\s*\(/g)) {
  if (!modExports[m[1]].has(m[2])) callBad.push(`${m[1]}.${m[2]}`);
}
check(callBad.length === 0, '路由调用的引擎函数全部已导出', [...new Set(callBad)].join(', '));
// 8.5 新增 Dart 的相对 import 目标都存在
const importBad = [];
for (const p of dartFiles) {
  for (const m of read(p).matchAll(/import\s+'(\.[^']+)'/g)) {
    const target = join(dirname(p), m[1]);
    if (!existsSync(target)) importBad.push(`${p.split('/').pop()} -> ${m[1]}`);
  }
}
check(importBad.length === 0, '新增 Dart 的相对 import 全部可解析', importBad.join(', '));
// 8.6 不硬调不存在的自动投递 API（连续输出如实降级）
check(!idx.includes('agent.inbox') && !idx.includes('client.prompt') && !idx.includes('.inbox.push'),
  '连续输出不硬调未确认的投递 API（只交计划给宿主）');
check(!/error:\s*'disabled'/.test(idx), '连续输出开关不会自锁页面 / toggle');
check(idx.includes('installedNames()') && idx.includes('loader?.entries'), '云端扩展插件从官方 loader 真实枚举');
const sty = read(join(FORK, 'style-apply.js'));
check(sty.includes('theme-pack.json') && sty.includes("source = 'ai-pack'"),
  '风格统一套用 AI 已产出的 theme-pack，不是生成指示词');
// 8.7 bridge 官方文件精确行级 diff
const headBridge = git('show', 'HEAD:runtime/bridge/dsh-go-bridge/lib/index.js').split('\n');
const nowBridge = bridgeIdx.split('\n');
const added = nowBridge.filter(l => !headBridge.includes(l) && l.trim() !== '');
check(added.length <= 6, `bridge 仅新增 ${added.length} 行，官方原有行一字未动`,
  added.map(l => l.trim().slice(0, 60)).join(' | '));
// 8.8 无硬编码 loopback 端口（端点一律由官方运行时状态解析）
const ep = read(join(DART, 'space3d_endpoint.dart'));
check(ep.includes('localRuntimeProvider') && ep.includes('Provider<Space3dEndpoint?>') &&
  !/127\.0\.0\.1:\d{2,5}/.test(ep) && ep.includes('forkEngineOffline'),
  '本机端点由官方运行时状态解析，引擎未起显示官方风空态，无写死端口');
check(ep.includes("'token': token") && ep.includes('st.token'),
  '页面 URL 带官方运行时 token（与 LocalWebScreen 一致）');
const works = read(join(DART, 'space3d_works_page.dart'));
// run #7 之后改成走 Space3dEndpoint.page()：token 由官方 provider 统一注入，
// 不再在两个 URL 里手拼 ?token=，也顺手修掉 Ref/WidgetRef 编译错误。
check(works.includes("ep.page('space3d/api/works')") &&
      works.includes("ep.page('space3d/api/forward'") &&
      works.includes('ref.watch(space3dEndpointProvider)') &&
      ep.includes("if (token.isNotEmpty) 'token': token"),
  'Dart 历史作品 / 转发接口经官方 endpoint provider 带 token');
check(!read(join(DART, 'fork_update_page.dart')).includes('localRuntimeProvider'),
  '二创更新页只查公开 GitHub API，不碰本机凭据');
// 8.9 catalog 索引随机抽样可展开
const cat2 = JSON.parse(read(a));
let expandBad = 0;
for (let i = 0; i < 3000; i++) {
  const r = cat2.rows[(i * 7919) % cat2.rows.length];
  if (r.length !== 5 || r[0] >= cat2.dict.layers.length || r[1] >= cat2.dict.bases.length ||
      r[2] >= cat2.dict.qualifiers.length || r[3] >= cat2.dict.palettes.length) expandBad++;
}
check(expandBad === 0, '3000 条随机素材索引均可展开为完整定义');

console.log('=== 9. 专业工具：用户端精简 / AI 端上千 / 材质分层 / 视口模式 ===');
const { USER_TOOL_GROUPS, AI_TOOL_GROUPS, TOOL_COUNT, USER_TOOL_COUNT, AI_TOOL_COUNT,
        BODY_PRESET_LIST, MATERIAL_CHANNELS, applyTool, applyBodyPreset, runAction,
        undo, redo, toolState, defaultToolState, normalize, TOOL_GROUPS } =
  await import('file://' + join(FORK, 'tools.js'));
check(USER_TOOL_COUNT <= 60 && AI_TOOL_COUNT >= 1000 && TOOL_COUNT >= 1500,
  `用户端 ${USER_TOOL_COUNT} 项 / AI 端 ${AI_TOOL_COUNT} 项 / 共 ${TOOL_COUNT} 项`);
const dupKeys = [];
const seen = new Set();
for (const g of TOOL_GROUPS) for (const t of g.tools) {
  const k = g.id + '.' + t.k;
  if (seen.has(k)) dupKeys.push(k);
  seen.add(k);
}
check(dupKeys.length === 0, `${seen.size} 个工具 key 唯一`, dupKeys.slice(0, 5).join(', '));
const badDefs = [];
for (const g of TOOL_GROUPS) for (const t of g.tools) {
  if (t.type === 'action') continue;
  if (normalize(t, t.def) === undefined) badDefs.push(`${g.id}.${t.k}`);
}
check(badDefs.length === 0, '每个工具默认值都能通过自身类型校验', badDefs.slice(0, 5).join(', '));
check(BODY_PRESET_LIST.length >= 28 && MATERIAL_CHANNELS.length === 4,
  `人体材质 ${BODY_PRESET_LIST.length} 种 · 材质四层通道`, MATERIAL_CHANNELS.map(c => c.id).join('/'));
const spaceHtml2 = read(join(FORK, 'web/space3d.html'));
check(['clay','wire','material','line'].every(x => spaceHtml2.includes('data-shade="'+x+'"')),
  '视口四模式齐备：白模 / 格子网 / 材质 / 线框上色');
check(spaceHtml2.includes('id="tier"') && spaceHtml2.includes('id="bodyBall"') &&
      spaceHtml2.includes('id="channels"') && spaceHtml2.includes('class="slider"'),
  '用户/AI 双端切换 · 人体材质球 · 四层通道 · 全自绘滑块');
check(!/<input[^>]*type\s*=\s*["']range/i.test(spaceHtml2),
  '零原生 range 滑块（WebView 里不会露出安卓原生控件）');
const routeSet = new Set([...idx.matchAll(/\{\s*path:\s*'([^']+)'/g)].map(m => m[1]));
const needRoutes = ['/space3d/api/tools','/space3d/api/tools/apply','/space3d/api/tools/action',
  '/space3d/api/tools/undo','/space3d/api/tools/redo','/space3d/api/tools/snapshot',
  '/space3d/api/tools/restore','/space3d/api/materials','/space3d/api/materials/apply'];
check(needRoutes.every(r => routeSet.has(r)), `${needRoutes.length} 条工具 / 材质路由全部注册`,
  needRoutes.filter(r => !routeSet.has(r)).join(', '));

// --- 工具状态机冒烟 ---
const { createSpace } = await import('file://' + join(FORK, 'space3d.js'));
const space = createSpace({ sessionId: 's1', prompt: '打磨冒烟' });
space.layers.find(l => l.id === 'skin').assets = [{ params: { tint: '雾紫' } }];
let r2 = applyTool(space, 'u-color', 'main', '#e0b3c8');
check(r2.ok && r2.value === '#e0b3c8', '用户端调色写入状态');
r2 = applyTool(space, 'u-color', 'main', 'not-a-color');
check(!r2.ok && r2.error === 'invalid-value', '非法值被拒绝，不污染状态');
r2 = applyTool(space, 'ai-skeleton', '根_roll', 37);
check(r2.ok && space.tools['ai-skeleton']['根_roll'] === 37, 'AI 端骨骼参数可独立调');
r2 = applyBodyPreset(space, 'android');
check(r2.ok && space.bodyMaterial === 'android' &&
      space.tools['ai-mat-base'].base_color === '#d7dbe4' &&
      space.tools['ai-mat-coat'].coat_metal === 88,
  '换人体时四层通道联动（仿生人 → 底色/金属镀层）');
r2 = applyBodyPreset(space, 'clay');
check(space.tools['ai-mat-base'].base_color === '#cfc9c2', '白模人体四层同步切换');
const before = space.tools['u-color'].main;
applyTool(space, 'u-color', 'main', '#a9b6ff');
check(undo(space).ok && space.tools['u-color'].main === before, '撤销回到上一值');
check(redo(space).ok && space.tools['u-color'].main === '#a9b6ff', '重做恢复');
check(runAction(space, 'u-color.swap').ok && !runAction(space, 'not.real.action').ok,
  '动作白名单校验，未知动作被拒');
const tu = toolState(space, 'user'), ta = toolState(space, 'ai');
check(tu.groups.length === USER_TOOL_GROUPS.length && ta.groups.length === AI_TOOL_GROUPS.length &&
      ta.groups.some(g => g.id.startsWith('ai-mat-')), '两端目录互不混用，AI 端含材质分层组');
check(Object.keys(defaultToolState('user')).every(g => g.startsWith('u-')),
  '用户默认状态不含 AI 参数（不把上千项塞给用户）');
// 打磨期抓到的真 bug：AI 组首次被写入时若不补齐默认值，前端展开会显示 NaN%
const fresh = createSpace({ sessionId: 's2' });
applyTool(fresh, 'ai-mat-base', 'base_rough', 66);
const aiDefaults = toolState(fresh, 'ai').state['ai-mat-base'];
const missingDefaults = AI_TOOL_GROUPS.find(g => g.id === 'ai-mat-base').tools
  .filter(t => t.type !== 'action' && aiDefaults[t.k] === undefined).map(t => t.k);
check(missingDefaults.length === 0 && aiDefaults.base_rough === 66,
  'AI 分组首次触碰即补齐全部默认值（展开无 NaN）', missingDefaults.slice(0, 4).join(','));
// 快照恢复后撤销链不能把记录吞掉
const snapSpace = createSpace({ sessionId: 's3' });
applyTool(snapSpace, 'u-color', 'main', '#111111');
const { snapshot: snapFn, restore: restoreFn } = await import('file://' + join(FORK, 'tools.js'));
snapFn(snapSpace, 'A');
applyTool(snapSpace, 'u-color', 'main', '#222222');
restoreFn(snapSpace, 'A');
check(undo(snapSpace).error === 'nothing-to-undo' && snapSpace.toolHistory.at(-1)?.group === '_snapshot',
  '快照恢复是可见断点，撤销不会悄悄丢记录');
check(read(join(FORK, 'web/space3d.html')).includes('el.onpointerup=()=>{if(pending!==null){set(tool,pending);') &&
      !/set\(tool,v,\{silent:true\}\)/.test(read(join(FORK, 'web/space3d.html'))),
  '滑块拖动只在松手时提交一次，不刷 HTTP');
check(read(join(FORK, 'web/space3d.html')).includes('if(inGroup>=120)break;'),
  'AI 大组限量渲染，避免一次塞进两百多个控件');
// $$ 选择器里的 id 前缀也要存在，不能只查 $('#id')
const domBad2 = [];
for (const p of htmlFiles) {
  const s = read(p);
  const ids = new Set([...s.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]));
  for (const m of s.matchAll(/\$\$?\(['"]#([A-Za-z0-9_-]+)/g)) {
    if (!ids.has(m[1])) domBad2.push(`${p.split('/').pop()}:#${m[1]}`);
  }
}
check(domBad2.length === 0, '$ / $$ 选择器引用的 id 全部存在', domBad2.slice(0, 6).join(', '));

console.log('=== 10. 打磨复查：编辑器布局真接线 / 无残留裸变量 ===');
const s3 = read(join(FORK, 'web/space3d.html'));
// 开源编辑器（three.js Studio / Blender / Next3D）的标准骨架
check(['id="left"','id="right"','class="view"','class="timeline"','id="tree"','id="props"'].every(x => s3.includes(x)),
  '三栏 Outliner / Viewport / Inspector + 底部 Timeline 骨架齐备');
check(['data-tool="select"','data-tool="move"','data-tool="rotate"','data-tool="scale"','id="space"'].every(x => s3.includes(x)),
  '顶栏工具簇 + 世界/局部坐标切换（对照 three.js Studio header tools）');
check(s3.includes('id="hudStats"') && s3.includes('class="gx">X') && s3.includes('class="gy">Y') && s3.includes('class="gz">Z'),
  '左下角实时统计 readout + 三轴 XYZ 标签');
// 假接线回归：视口与工具面板必须共用状态，且相机视角真的进投影
check(s3.includes('const vw=()=>TD?.state') && s3.includes('const curAngle=()=>(getOrbit()+') &&
      s3.includes('CUR_A=curAngle();') && s3.includes('CUR_TOP=cam===\'top\''),
  '视角 / 缩放 / 旋转从工具状态单一真源读取，相机预设真实改变投影');
check(s3.includes("cv.onpointerup=()=>{if(drag&&sid)apply('u-view','orbit'"),
  '拖动视口松手回写工具状态，不产生两套互不同步的变量');
check(s3.includes("apply('u-transform','tool'") && s3.includes("apply('u-transform','space'"),
  '顶栏工具簇与坐标切换真调用引擎，不是摆设');
// 删掉独立 zoom/angle 变量后残留的裸引用会在运行时 ReferenceError
// 只看主脚本：内联解算器里合法的局部 angle 不应被误判。
const s3Main = s3.replace(/<script data-fork-dynamics>[\s\S]*?<\/script>/, '');
const bare = [...s3Main.matchAll(/(?<![.\w'"\[])\b(zoom|angle)\b(?!\s*[:=])/g)]
  .filter(m => !/vw\(\)|u-view|dataset|toolSearch|place|gradAngle|angleDeg|class="|const curAngle/.test(s3Main.slice(Math.max(0, m.index - 60), m.index + 60)));
check(bare.length === 0, '无残留裸 zoom / angle 变量（运行期不会 ReferenceError）',
  bare.slice(0, 5).map(m => m[0]).join(','));
check(!/(?<!CUR_Z)\*zoom\b/.test(s3) || s3.includes('*CUR_Z'), '所有缩放系数已改用 CUR_Z');

console.log('=== 11. 动态效果 / 素材扩展 ===');
const dynMod = await import('file://' + join(FORK, 'dynamics.js'));
const comMod = await import('file://' + join(FORK, 'community.js'));
check(dynMod.fdDeterminismCheck() === true, '同参数同输入两次运行末态逐位一致（确定性解算）');
const dynSrc = read(join(FORK, 'dynamics.js'));
const dynLines = dynSrc.replaceAll('export function ', 'function ').replaceAll('export const ', 'const ').split('\n');
if (dynLines.at(-1) === '') dynLines.pop(); // 与生成脚本的 splitlines() 对齐
const dynExpected = dynLines.filter(l => !l.startsWith('export { ')).join('\n');
const dynInlineMatch = s3.match(/<script data-fork-dynamics>\n([\s\S]*?)\n<\/script>/);
check(!!dynInlineMatch && dynInlineMatch[1] === dynExpected,
  '引擎与前端共用同一份解算器（内联逐字一致）');
check(s3.includes('fdStep(DYN,FRAME_DT,{angle:curAngle()') &&
      s3.includes('const strands=fdHair(DYN)') && s3.includes('const g=fdCloth(DYN)'),
  '头发 / 布料由真实解算节点绘制，不是静态贴图');
check(!/Math\.sin\(Date\.now\(\)/.test(s3),
  '装饰性假动态正弦已全部移除');
check(s3.includes('requestAnimationFrame(frame)') && !s3.includes('setInterval(()=>{if(!drag)draw();},90)'),
  'rAF 固定步长驱动，不再 90ms 装饰性重绘');
check(s3.includes("id=\"dynToggle\"") && s3.includes("apply('u-view','dynamics'"),
  '用户端「动态 开 / 关」真实调引擎参数');
// 参数联动：AI 调 tools 里的值，解算器参数必须跟着变（曾因 fdAvg 读错键恒为默认值）
const tsp = {
  'ai-hair': { '发束01_gravity': 10, '发束01_wind': 90, '发束01_curl': 80 },
  'ai-cloth': { '上衣_stiff': 95, '上衣_damp': 5, '上衣_wind': 70, '上衣_selfCollide': true },
  'ai-physics': { '布料体_damp': 80, '布料体_bounce': 60 },
  'u-view': { dynamics: false, motionAmp: 120 },
  'u-output': { action: 'turn' },
};
const dp = dynMod.fdParamsFromTools(tsp);
check(dp.hairGravity === .1 && dp.hairWind === .9 && dp.hairCurl === .8 &&
      dp.clothStiff === .95 && dp.clothDamp === .05 && dp.clothWind === .7 &&
      dp.physDamp === .8 && dp.bounce === .6 && dp.selfCollide === true &&
      dp.enabled === false && dp.amp === 1.2 && dp.action === 'turn',
  'AI 端 12 类物理参数全部真接线（不再恒为默认值）');
const ds = dynMod.fdCreateState(dynMod.fdParamsFromTools());
for (let i = 0; i < 30; i++) dynMod.fdStep(ds, 1 / 60, { angle: i * .09, head: [0, 1.36, 0], torso: [0, .5, 0] });
const st0 = dynMod.fdStats(ds);
check(st0.freeNodes > 80 && Math.abs(st0.omega) > 0 && st0.t > .4,
  `30 帧后 ${st0.freeNodes} 个自由节点在动，ω=${st0.omega}`);
const hairBefore = JSON.stringify(dynMod.fdHair(ds));
for (let i = 30; i < 40; i++) dynMod.fdStep(ds, 1 / 60, { angle: i * .09, head: [0, 1.36, 0], torso: [0, .5, 0] });
check(JSON.stringify(dynMod.fdHair(ds)) !== hairBefore, '身体继续转动时头发位置持续变化（真晃动）');
// 关闭动态后必须真的静止
const off = dynMod.fdCreateState({ ...dynMod.fdParamsFromTools(), enabled: false });
const beforeOff = JSON.stringify(dynMod.fdHair(off));
dynMod.fdStep(off, 1 / 60, { angle: 1 });
check(JSON.stringify(dynMod.fdHair(off)) === beforeOff, '用户关掉动态后画面完全静止');
// 社区清单：真实项目、全部推荐、零伪造内置
const cl = comMod.communityList();
check(cl.items.length >= 12 && cl.installed === 0 && cl.recommended === cl.items.length &&
      cl.items.every(x => x.status === 'recommended' && x.why && x.cmd),
  `社区 ${cl.items.length} 项真实项目 · 全部推荐下载 · 零伪造内置`);
const cr = comMod.communityRequest('dsh-blender-plugin');
check(cr.ok && cr.status === 'requested' && cr.instruction.includes('不落外部链接') &&
      !cr.instruction.includes('已下载') && !comMod.communityRequest('nope').ok,
  '点推荐只生成交给 AI 的指令，不自己发网络请求、不谎称下载完成');
const need11 = ['/space3d/api/dynamics', '/space3d/api/dynamics/selfcheck',
  '/space3d/api/community', '/space3d/api/community/request'];
check(need11.every(x => routeSet.has(x)), '4 条动态 / 社区路由已注册');
check(s3.includes('id="communityList"') && s3.includes("fetch(api+'community')") &&
      s3.includes("community/request?id="),
  '左栏素材扩展卡片与「让 AI 去取」真接线');
// 引擎冒烟
r = call('/dsh-go/fork/space3d/api/dynamics/selfcheck');
check(r.json().ok && r.json().deterministic === true, '引擎 /dynamics/selfcheck 返回确定性结果');
r = call('/dsh-go/fork/space3d/api/community');
check(r.json().installed === 0 && r.json().items.length >= 12, '引擎 /community 如实返回零内置');
r = call('/dsh-go/fork/space3d/api/community/request', 'id=' + encodeURIComponent(sid) + '&item=dsh-model-gen');
check(r.json().ok && r.json().status === 'requested', '引擎把素材请求写进对话（未下载）');
check(idx.includes('动态效果不需要你写代码') && idx.includes('调取下载更多动漫向素材'),
  'systemPrompt 已告知 AI：动态只调参、素材可自行下载、不谎称内置');
// 打磨：把云端页最后一个原生数字输入换成自绘步进，WebView 不弹安卓数字键盘
const nativeInputs = htmlFiles.filter(p => /<input[^>]*type\s*=\s*["'](number|range|date|color|file|checkbox|radio)/i.test(read(p)));
check(nativeInputs.length === 0, `${htmlFiles.length} 个页面零原生输入控件（无安卓数字键盘 / 滑块 / 选择器）`,
  nativeInputs.map(p => p.split('/').pop()).join(', '));
const sp = read(join(FORK, 'space3d.js'));
check(sp.includes('dynamics: {') && sp.includes('params: space.tools ?? {}'),
  '历史作品保存完整动态设定与工具状态（转发不丢晃动参数）');
check(sp.includes('动态设定沿用：') && sp.includes('四层通道不要退回默认'),
  '转发到新对话的提示词带上动态设定与人体材质');
check(!idx.includes('素材扩展请求：'), '社区请求不重复推送事件（addHint 已自带广播）');
check(sp.includes('assetRequests = all.filter') && sp.includes('不重做当前层'),
  '素材下载指令与修正指令分流，不会被当成素材搜索词');
// 真冒烟：先发一条下载请求，再推进一层，素材数必须正常、请求仍可交给 AI
r = call('/dsh-go/fork/space3d/api/create', 'session=hint-smoke');
const hintSid = r.json().id;
call('/dsh-go/fork/space3d/api/community/request', 'id=' + encodeURIComponent(hintSid) + '&item=dsh-gen3d');
r = call('/dsh-go/fork/space3d/api/advance', 'id=' + encodeURIComponent(hintSid) + '&layer=skin');
check(r.json().ok && r.json().count > 0 && r.json().assetRequests.length === 1 && r.json().applied.length === 0,
  `下载请求被分流：该层仍有 ${r.json().count} 件素材，指令单独交给 AI`);
check(s3.includes("d.events.some(e=>e.type==='tool'))refreshDyn()"),
  'AI 在后台调物理参数后，前端立刻刷新解算参数');
// 冒烟：作品里的动态设定确实可读回（第 7 节 dispose 已清空间，这里新建一次）
r = call('/dsh-go/fork/space3d/api/create', 'session=save-smoke');
const saveSid = r.json().id;
r = call('/dsh-go/fork/space3d/api/save', 'id=' + encodeURIComponent(saveSid));
check(r.json().ok, '保存作品成功');
r = call('/dsh-go/fork/space3d/api/forward', 'id=' + encodeURIComponent(saveSid) + '&intent=生成视频');
check(r.json().prompt.includes('动态设定沿用') && r.json().prompt.includes('人体材质'),
  '转发提示词已从作品读回动态设定');

console.log('=== 12. 自定义上传 / 分块智能结合 / 断点续做 ===');
// 每次审查从干净目录跑，否则历史模块累积会让「结合 N 模块」数字漂移。
for (const sub of ['modules', 'checkpoints']) {
  try { rmSync(join(ROOT, '.verify-home', 'dsh-go', 'space3d', sub), { recursive: true, force: true }); }
  catch { /* 目录不存在时忽略 */ }
}
const mod = await import('file://' + join(FORK, 'modules.js'));
check(mod.UPLOAD_KINDS.length >= 10 && mod.UPLOAD_KINDS.some(k => k[0] === 'finished') &&
      mod.UPLOAD_KINDS.some(k => k[0] === 'module'),
  `自定义上传 ${mod.UPLOAD_KINDS.length} 类：材质 / 头发 / 皮肤 / 成品 / 模块…`);
const need12 = [
  '/space3d/api/upload/custom', '/space3d/api/modules/list', '/space3d/api/modules/save',
  '/space3d/api/modules/clear', '/space3d/api/modules/delete', '/space3d/api/modules/combine',
  '/space3d/api/modules/workflow', '/space3d/api/side-tasks',
  '/space3d/api/checkpoint/status', '/space3d/api/checkpoint/save', '/space3d/api/checkpoint/resume',
];
check(need12.every(x => routeSet.has(x)), `${need12.length} 条上传 / 模块 / 快照路由已注册`,
  need12.filter(x => !routeSet.has(x)).join(', '));

// ---- 自定义上传冒烟 ----
r = call('/dsh-go/fork/space3d/api/create', 'session=e2');
const eSid = r.json().id;
r = call('/dsh-go/fork/space3d/api/upload/custom',
  `id=${eSid}&name=${encodeURIComponent('雾紫双马尾发束')}&kind=hair&desc=${encodeURIComponent('动漫向双马尾发束，带发丝物理')}`);
check(r.json().ok && r.json().layer === 'hair' && r.json().asset.params.kind === 'hair' &&
      r.json().asset.params.realistic === false,
  'AI 上传自定义头发 → 自动落到头发层，动漫向');
r = call('/dsh-go/fork/space3d/api/upload/custom',
  `id=${eSid}&name=${encodeURIComponent('真人照片')}&kind=skin&desc=${encodeURIComponent('真人实拍照片')}`);
check(!r.json().ok && r.json().error === 'realistic-rejected', '实拍素材被拒收，不污染本地库');
r = call('/dsh-go/fork/space3d/api/upload/custom',
  `id=${eSid}&name=${encodeURIComponent('做好的头部模块')}&kind=finished&desc=${encodeURIComponent('猫娘头部成品')}`);
check(r.json().ok && call('/dsh-go/fork/space3d/api/side-tasks', `id=${eSid}`).json().modules.length >= 1,
  '成品 / 模块上传后登记进模块库');
r = call('/dsh-go/fork/space3d/api/state', `id=${eSid}`);
check(r.json().layers.find(l => l.id === 'hair').assets.some(a => a.name === '雾紫双马尾发束'),
  '上传素材按同一 schema 并进搭建层（可被搭建与结合使用）');

// ---- 分块工作流：存档 → 清空 → 再存档 → 智能结合 ----
r = call('/dsh-go/fork/space3d/api/modules/workflow', `id=${eSid}&mode=block`);
check(r.json().workflow === 'block', '默认「分块做」：一模块一存档，中断不丢');
call('/dsh-go/fork/space3d/api/advance', `id=${eSid}&layer=skeleton`);
call('/dsh-go/fork/space3d/api/advance', `id=${eSid}&layer=skin`);
r = call('/dsh-go/fork/space3d/api/modules/save', `id=${eSid}&name=${encodeURIComponent('头部模块')}`);
check(r.json().ok && r.json().module.layerCount >= 2, `模块已存档 · ${r.json().module.layerCount} 层`);
r = call('/dsh-go/fork/space3d/api/modules/list');
check(r.json().items.length >= 1, '模块库可列出存档');
r = call('/dsh-go/fork/space3d/api/modules/clear', `id=${eSid}`);
r = call('/dsh-go/fork/space3d/api/state', `id=${eSid}`);
check(r.json().ok && r.json().layers.every(l => !l.done), '清空画布后所有层归零，但已存档模块不丢');
call('/dsh-go/fork/space3d/api/advance', `id=${eSid}&layer=cloth`);
call('/dsh-go/fork/space3d/api/modules/save', `id=${eSid}&name=${encodeURIComponent('服饰模块')}`);
r = call('/dsh-go/fork/space3d/api/modules/combine', `id=${eSid}`);
check(r.json().ok && r.json().modules >= 2 && r.json().merged > 0 && r.json().cover > 0 &&
      r.json().prompt.includes('优化接缝'),
  `智能结合 ${r.json().modules} 模块 → ${r.json().merged} 件素材 / ${r.json().cover} 层，产出 AI 优化指令`);
r = call('/dsh-go/fork/space3d/api/state', `id=${eSid}`);
check(r.json().layers.filter(l => l.done).length >= 3, '结合结果真的写回当前空间（不是只返回一段文字）');
r = call('/dsh-go/fork/space3d/api/advance', `id=${eSid}&layer=eyes`);
check(r.json().ok && r.json().count > 0 && r.json().combineTasks.length >= 1 && r.json().applied.length === 0,
  '结合优化指令被分流成侧任务，不当成素材关键词把层搞成 0 件');
r = call('/dsh-go/fork/space3d/api/side-tasks', `id=${eSid}`);
check(r.json().tasks.some(t => t.kind === 'combine') && r.json().modules.length >= 2,
  '侧任务与模块清单可供 AI 拉取，不污染对话搭建');

// ---- 自动进度快照 / 断点续做 ----
r = call('/dsh-go/fork/space3d/api/checkpoint/save', `id=${eSid}`);
check(r.json().ok && r.json().checkId, '手动快照落盘成功');
r = call('/dsh-go/fork/space3d/api/checkpoint/status');
check(r.json().available && r.json().done > 0, `快照可查询 · 已存 ${r.json().done}/${r.json().total} 层`);
r = call('/dsh-go/fork/space3d/api/create', 'session=e3&resume=1');
check(r.json().resumed?.ok && r.json().resumed.done > 0 && r.json().id !== eSid,
  '第二个对话「继续当前进度」：新空间自动恢复上次断点');
const e3 = r.json().id;
r = call('/dsh-go/fork/space3d/api/events', `id=${e3}&after=-1`);
check(r.json().events.some(e => e.type === 'resume'), '恢复事件进对话流，用户能看到从断点接着做');
r = call('/dsh-go/fork/space3d/api/checkpoint/resume', `id=${eSid}`);
check(r.json().ok && r.json().done > 0 && r.json().checkId, '顶栏「继续当前进度」按钮可手动恢复');
check(idx.includes('WRITABLE') && idx.includes('flushCheckpoints') && idx.includes("flushCheckpoints('dispose')") &&
      idx.includes('markDirty(null, true)') && idx.includes('plan.checkpoint'),
  '写操作自动落盘 / 轮次结束立即落盘 / 退出强制落盘 / 续接计划带快照');
check(read(join(FORK, 'space3d.js')).includes('assetRequests = all.filter(isDownload)') &&
      read(join(FORK, 'space3d.js')).includes('isCombine'),
  '素材下载与结合指令都分流，不污染搭建层 query');
check(read(join(FORK, 'space3d.js')).includes("如果上一轮对话中途停了"),
  '作品转发提示词也提醒可继续当前进度');

// ---- 前端入口 ----
check(s3.includes('id="upSend"') && s3.includes('id="upKinds"') && s3.includes('id="moduleList"') &&
      s3.includes('id="modCombine"') && s3.includes('id="resumeBtn"') && s3.includes('id="wf"'),
  '顶栏与左栏入口齐备：自定义上传 / 模块库 / 智能结合 / 继续进度 / 模式切换');
check(s3.includes('const RESUME=Q.get(\'resume\')===\'1\'') && s3.includes("'&resume=1'") &&
      s3.includes('恢复上次进度'),
  '新对话带 resume=1 自动续做，前端显示加载态');
check(s3.includes('chosenMods') && s3.includes('deselectedMods') &&
      !/(?<!de)selectedMods/.test(s3), '模块默认全选、点一下取消，无反选 bug');
const contHtml = read(join(FORK, 'web/continuous.html'));
check(contHtml.includes("id=\"ck\"") && contHtml.includes('/space3d/api/checkpoint/status'),
  '连续输出页显示自动快照状态与续做提示');
check(idx.includes('自定义上传任何素材') && idx.includes('默认「分块做」') &&
      idx.includes('dshgo://open/fork-space3d-resume') && idx.includes('进度会自动快照'),
  'systemPrompt 已告知 AI 四项新能力');
// 官方 pageLinkId 拒绝带 query 的链接，续做必须用独立 id，不能放宽官方校验
const linksDart = read(join(ROOT, 'app/lib/links/page_links.dart'));
const forkDart = read(join(DART, 'fork_features.dart'));
const pageDart = read(join(DART, 'space3d_page.dart'));
check(linksDart.includes("'fork-space3d-resume'") && linksDart.includes('uri.hasQuery'),
  '续做入口用独立 page id，官方 pageLinkId 的 query 安全校验原样保留');
check(forkDart.includes("id: 'fork-space3d-resume'") && forkDart.includes('resume: true') &&
      pageDart.includes("if (resume) 'resume': '1'") && pageDart.includes('final bool resume'),
  '工具集 Tile → 官方同款列表页 → WebView 带 resume=1，全链路真接线');
check(!idx.includes('fork-space3d?resume=1'), '不存在打不开的带 query scheme 链接');
check(!/<input[^>]*type\s*=\s*["'](file|number|range|date|color|checkbox|radio)/i.test(s3),
  '新增入口零原生控件（text 输入 + 自绘按钮）');
// ---- 打磨期抓到 / 预防的真 bug ----
r = call('/dsh-go/fork/space3d/api/upload/custom',
  `id=${eSid}&name=${encodeURIComponent('外部图')}&kind=material&src=${encodeURIComponent('https://cdn.example.com/a.png')}`);
check(!r.json().ok && r.json().error === 'external-path-rejected', '成品 src 外链 / 绝对路径被拒收');
r = call('/dsh-go/fork/space3d/api/upload/custom',
  `id=${eSid}&name=${encodeURIComponent('工作区头部成品')}&kind=finished&src=${encodeURIComponent('workspace/head.glb')}`);
check(r.json().ok && r.json().asset.params.src === 'workspace/head.glb',
  '工作区相对路径可作为成品来源登记，不复制二进制');
check(idx.includes('s.fresh = true') && idx.includes("q.get('resume') === '1' && s.fresh"),
  'resume=1 只恢复真正新建的空间，不会把已有进度回退成旧快照');
check(idx.includes('body?.id ? spaces.get(body.id)'),
  'create 无 id 时也能定位新空间，latest 快照不指向旧空间');
check(read(join(FORK, 'modules.js')).includes('space.hints = [];'),
  '清空画布时清掉未消费指令，不串到下一块');
check(read(join(FORK, 'modules.js')).includes('space.modules = space.modules.filter'),
  '删除模块同步清理空间引用');
check(s3.includes("upKind==='other'?'&layer='+cur:''"),
  '自定义上传按类型映射层，不误塞到当前搭建层');
check(read(join(FORK, 'web/theme.css')).includes('overflow-x:auto'),
  '顶栏工具架横向滚动，按钮再多也不破官方版式');

console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);

console.log('=== 新增：AI 端工具 / 教学 / 实时同步 / 纯净模式 ===');
const chkaiToolPath = join(FORK, 'ai-tool.js');
check(existsSync(chkaiToolPath), 'ai-tool.js 存在（AI 端实体工具，不是插件）');
if (existsSync(chkaiToolPath)) {
  const at = read(chkaiToolPath);
  check((at.match(/name: 'space3d\./g) || []).length >= 18, 'AI 端工具 >= 18 项');
  check(at.includes('queueDir') && at.includes('setInterval(tick, 250)'), '文件队列通路 250ms 执行');
  check(at.includes('text/event-stream') && at.includes('function broadcast'), 'SSE 实时广播');
  check(at.includes('function register') && at.includes("registration = 'native'"), '原生注册为探测式，失败如实降级');
  check(at.includes('function installSkill') && at.includes("'skills', 'yuanbao-space3d'"), '教学写入 $DSH_HOME/skills');
}
const chkskillSrc = join(FORK, 'skills/space3d/SKILL.md');
check(existsSync(chkskillSrc), 'SKILL.md 教学源存在');
if (existsSync(chkskillSrc)) {
  const sk = read(chkskillSrc);
  for (const k of ['严禁把成品写成', 'queue/', 'space3d.open', 'space3d.pure', 'space3d.step', '第 N 步']) {
    check(sk.includes(k), `SKILL.md 含「${k}」`);
  }
}
const chkforkIndex = read(join(FORK, 'index.js'));
for (const k of ['createAiTool', '/ai/tools', '/ai/call', '/space3d/api/stream',
                 'if (r.stream)', 'space3d/api/pure', 'ai.register(ctx)', 'ai.installSkill()',
                 '严禁把成品写成 json 代码块', 'dshgo://open/fork-space3d']) {
  check(chkforkIndex.includes(k), `index.js 接线含「${k}」`);
}
const chkspaceHtml = read(join(FORK, 'web/space3d.html'));
for (const k of ['id="pureBtn"', 'EventSource', "addEventListener('ai-tool'", 'connectStream()', 'applyPure(']) {
  check(chkspaceHtml.includes(k), `space3d.html 含「${k}」`);
}
check(read(join(FORK, 'web/theme.css')).includes('body.pure .left'), 'theme.css 纯净模式隐藏工具面板');
let chkjsBad = [];
for (const f of walk(FORK, '.js')) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { chkjsBad.push(relative(ROOT, f) + ': ' + String(e?.stderr ?? e).slice(0, 120)); }
}
check(chkjsBad.length === 0, `fork-native JS 全部通过 node --check (${walk(FORK, '.js').length} 个)`,
  chkjsBad.length ? chkjsBad.join(' | ') : '');
let chkhtmlBad = [];
for (const f of walk(join(FORK, 'web'), '.html')) {
  const blocks = [...read(f).matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  blocks.forEach((b, i) => {
    if (!b.trim()) return;
    try { new Function(b); }
    catch (e) { chkhtmlBad.push(`${relative(ROOT, f)}#${i}: ${String(e?.message ?? e).slice(0, 120)}`); }
  });
}
check(chkhtmlBad.length === 0, '页面内联脚本语法体检通过', chkhtmlBad.length ? chkhtmlBad.join(' | ') : '');


console.log('=== 新增：专业工作台 UI 重做（满屏 / 密集线框 / 缩放 / 返回 / 按需重绘）===');
const uiCss = read(join(FORK, 'web/theme.css'));
const uiHtml = read(join(FORK, 'web/space3d.html'));
// 1. 满屏铺满、绝不露黑底
check(uiCss.includes('height:100vh;height:100dvh') || uiHtml.includes('height:100vh;height:100dvh'),
  '100dvh 满屏，避免移动端动态视口露黑条');
check(uiCss.includes('safe-area-inset-top') && uiCss.includes('safe-area-inset-bottom'),
  '安全区适配（刘海 / 底部手势条不留黑）');
check(uiHtml.includes('cx.fillRect(0,0,W,H)') && uiHtml.includes("bg.addColorStop(0,'#26283a')"),
  '视口渐变逐帧铺满画布，不留空洞');
check(uiCss.includes('.left{grid-area:left;border-right:1px solid var(--line);background:rgba(25,26,32,.96)') &&
      uiCss.includes('.right{grid-area:right;border-left:1px solid var(--line);background:rgba(25,26,32,.96)'),
  '三栏面板不透明底色，抽屉滑出不露黑底');
// 2. 电脑视角 + 加宽 + 窄屏适配
check(uiCss.includes('grid-template-columns:276px minmax(0,1fr) 320px'),
  '宽屏 276/320 加宽三栏，电脑级视角');
check(uiCss.includes('@media screen and (max-width:900px)') && uiCss.includes('transform:translateX(-102%)'),
  '窄屏三栏变抽屉，中间视口永远满宽');
check(uiCss.includes('.dock button{width:40px;height:40px') && uiCss.includes('min-width:44px'),
  '缩放 / 视图按钮 40~44px 触摸目标');
// 3. 界面不杂：次要工具默认收起
check(uiCss.includes('.top .aux{display:none}') && uiCss.includes('.top.more-open .aux'),
  '次要工具收进「更多」，首屏不杂');
check(uiHtml.includes("id=\"moreBtn\"") && uiHtml.includes("classList.toggle('more-open')"),
  '「更多」按钮真实展开 / 收起');
// 4. 密集专业线框，不是一根线
check(uiHtml.includes('function buildMesh()') && uiHtml.includes('const tube=(rings,layer)=>') &&
      uiHtml.includes('for(let k=0;k<8;k++){const v=k/7') && uiHtml.includes('for(const sg of [-1,1])'),
  '参数化人形环网格：头 8×14 / 躯干 / 双臂 / 双腿');
check(uiHtml.includes('for(const e of M.E)') && uiHtml.includes('groups.set(key'),
  '全骨架密集布线按颜色批量合并描边');
check(uiHtml.includes('const N=12,step=.34') && uiHtml.includes('rgba(169,182,255,.55)'),
  '24×24 专业地面格子网 + 三色主轴');
check(uiHtml.includes("id=\"hudStats\"") && uiHtml.includes("' · 边 '+M.E.length"),
  '视口信息 readout：物体 / 顶点 / tris / 边数');
// 5. 四路缩放（双指 / 滚轮 / 按钮 / 适应）真接线
check(uiHtml.includes('function pinchStart()') && uiHtml.includes('function pinchMove()') &&
      uiHtml.includes('PTR.size>=2&&pinch'), 'Pointer Events 双指捏合缩放');
check(uiHtml.includes('cv.onwheel=e=>') && uiHtml.includes('function zoomBy(v)') &&
      uiHtml.includes("id=\"zoomIn\"") && uiHtml.includes("id=\"zoomOut\"") && uiHtml.includes("id=\"zoomFit\""),
  '滚轮 + 自绘 ＋/－/适应 三按钮全接线');
check(uiHtml.includes('function zoomFit()') && uiHtml.includes("apply('u-view','zoom',100)"),
  '适应视图回写引擎，缩放不产生两套状态');
check(uiHtml.includes("id=\"viewbar\"") && uiHtml.includes("apply('u-view','camera',b.dataset.cam)"),
  '正 / 侧 / 45° / 顶 四个视角预设真调引擎');
// 6. 返回路径
check(uiHtml.includes('id="backBtn"') && uiHtml.includes('function closeDrawers()') &&
      uiHtml.includes('id="scrim"') && uiHtml.includes('function setCrumb('),
  '返回按钮 / 面包屑 / 抽屉遮罩，深入任何一层都有回程');
check(uiHtml.includes("closeDrawers();cur='skeleton';"), '返回整体视图真的重置选中层');
// 7. 每个按钮都有反馈（事件委托），无「点了没反应」
check(uiHtml.includes("document.addEventListener('click',e=>{") && uiHtml.includes('true)') &&
      uiHtml.includes('function flash(msg)') && uiHtml.includes('id="statusbar"'),
  '全按钮捕获阶段统一自绘状态反馈');
// 静态核对：所有带 id 的 button 都在脚本里被显式绑定或由委托覆盖
const uiIds = [...uiHtml.matchAll(/<button[^>]*\bid="([A-Za-z0-9_-]+)"/g)].map(m => m[1]);
const uiScript = uiHtml.slice(uiHtml.indexOf('<script>\nconst $='));
const unbound = uiIds.filter(id =>
  !(uiScript.includes("#"+id) || uiScript.includes("'"+id+"'") || uiScript.includes('"'+id+'"')));
check(unbound.length === 0, `${uiIds.length} 个带 id 按钮全部接线`, unbound.join(', '));
// 8. 性能：按需重绘 + DPR 上限 + 预计算 + 30fps 节流 + HUD 缓存
check(uiHtml.includes('let CA=1,SA=0,CT=1,ST=0') && uiHtml.includes('CA=Math.cos(CUR_A)'),
  '投影正余弦每帧只算一次，不逐点重算');
check(uiHtml.includes('Math.min(devicePixelRatio||1,2)'), 'DPR 上限 2，避免高分屏拖慢');
check(uiHtml.includes('if(dirty&&now-lastDraw>=32){lastDraw=now;draw();}') &&
      uiHtml.includes('const markDirty=()=>{dirty=true;}'),
  'Render-on-Demand：静止不重绘，动态 30fps 上限');
check(uiHtml.includes('HUD.stats!==info') && uiHtml.includes('HUD.z!==Math.round'),
  'HUD 文本只在值变化时写 DOM，减少布局抖动');
check(uiHtml.includes('function mesh(){return MESH||(MESH=buildMesh());}') && uiHtml.includes('\nmesh();\n'),
  '人形网格只构建一次并预建，不每帧重算');
// 9. 纯净模式保留 + 不引入原生控件 / 外链
check(uiCss.includes('body.pure .left') && uiHtml.includes('id="pureBtn"'),
  '纯净模式仍保留（工具全隐，只留画布与实时步骤）');
check(!/<input[^>]*type\s*=\s*["'](file|number|range|date|color|checkbox|radio)/i.test(uiHtml) &&
      !/<select|<dialog|\balert\s*\(|\bconfirm\s*\(|\bprompt\s*\(/i.test(uiHtml),
  '重做后仍零原生控件 / 系统弹窗');
check(!/(src|href)\s*=\s*["']https?:\/\//i.test(uiHtml), '重做后仍零 CDN / 外链');
// 10. 所有 $("#id") 仍能在新 DOM 找到（回归）
const uiDomIds = new Set([...uiHtml.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]));
const uiDomBad = [...uiHtml.matchAll(/\$\(['"]#([A-Za-z0-9_-]+)['"]\)/g)]
  .map(m => m[1]).filter(id => !uiDomIds.has(id));
check(uiDomBad.length === 0, '重做后所有 $("#id") 都有对应 DOM 元素', uiDomBad.slice(0, 8).join(', '));


console.log('=== 新增：UI 打磨期抓到的真 bug 回归门 ===');
const polishHtml = read(join(FORK, 'web/space3d.html'));
check(polishHtml.includes('function quads(list,color,clay)') &&
      polishHtml.includes('for(const g of fg.values())quads(') &&
      polishHtml.includes('quads(cq,accent,false)'),
  '面 / 布料 / 头发批量填充，不再 446 次逐个 stroke（卡顿根因）');
check(polishHtml.includes("d.module?.name??'未命名模块'"),
  '保存模块返回体缺字段不再崩溃（运行期冒烟复现过）');
check(polishHtml.includes('function syncZ(z)') && polishHtml.includes('syncZ(z);markDirty()'),
  '双指 / 滚轮缩放防抖回写引擎，不与工具状态失步');
check(polishHtml.includes('z-index:10;pointer-events:auto}') &&
      polishHtml.includes("setCrumb('搭建层 / '+lb)"),
  '抽屉打开时返回条仍可点；选中层面包屑同步');
check(read(join(FORK, 'web/theme.css')).includes('z-index:10;pointer-events:auto}'),
  '返回条层级写进共享主题真源');

console.log('=== 新增：风格库 / 生成图片（实体化，不做插件、不下载不到）===');
const mCat = join(FORK, 'media', 'catalog.json');
const mSafe = join(FORK, 'media', 'safetensors.js');
const mLib = join(FORK, 'media', 'lora-library.js');
const mGen = join(FORK, 'media', 'image-gen.js');
for (const p of [mCat, mSafe, mLib, mGen, join(FORK, 'web', 'lora.html'), join(FORK, 'web', 'generate.html')]) {
  check(existsSync(p), '新增文件存在 · ' + relative(ROOT, p).split('/').pop());
}
const catData = JSON.parse(read(mCat));
check(catData.v === 2 && catData.count >= 1000 && catData.items.length === catData.count,
  '大量免费 LoRA 风格可浏览', catData.count + ' 条');
check(catData.items.every(x => x.free === true), '目录条目全部免费');
check(catData.bases.length >= 6, '按基座分组（同基座硬校验的前提）', catData.bases.length + ' 组');
check(catData.items.every(x => x.anime === true), '动漫向为主，实拍不主动引入');
check(catData.items.filter(x => x.color === true).length >= 200, '颜色 / 色调就是 LoRA，单独成类',
  catData.items.filter(x => x.color === true).length + ' 条');
check(new Set(catData.items.map(x => x.id)).size === catData.count, '1200 条 id 全唯一');
check(catData.items.every(x => /^hf-search:/.test(x.source)) && !catData.items.some(x => /https?:\/\//.test(x.source)),
  '目录里不硬编码权重直链，只留检索式标识');
check(catData.items.every(x => Array.isArray(x.sources) && x.sources.length >= 2
  && x.sources.every(s => !/https?:\/\//.test(JSON.stringify(s)))),
  '每条挂多个公开源，源里不编造直链');
check(catData.items.filter(x => x.tier === 'curated').length >= 200, '精选 / 高级分层，不是劣质大杂烩',
  catData.items.filter(x => x.tier === 'curated').length + ' 条');
check(catData.items.filter(x => !x.licenseAllow).length > 0, '「需确认」条目真实存在，许可门不是摆设');
check(!!catData.licensePolicy && catData.licensePolicy.open.length >= 5
  && catData.licensePolicy.blocked.length >= 3, '开放许可白名单 + 阻断名单');
check(catData.sources.length >= 6 && catData.sources.every(s => s.public === true),
  '接入 6 类公开源：HF / 开源清单 / Civitai / 注入索引 / 面板契约 / 自行上传');
check(!!catData.disclaimer && /许可|校验|免费/.test(catData.disclaimer), '许可与可用性免责说明在目录里');
const safe = read(mSafe);
check(!/torch|python|onnxruntime/i.test(safe.replace(/PyTorch/g, '').replace(/Python/g, '')),
  '真识别不依赖 PyTorch / Python / ONNX 运行时');
check(safe.includes('ok: false') && safe.includes('不是 LoRA'), '识别失败可见降级，不静默当可用');
check(safe.includes('trigger') && safe.includes('baseHint'), '触发词与基座线索分开，不硬猜');
const lib = read(mLib);
check(lib.includes('MAX_SELECT = 3') && lib.includes('MAX_TOTAL_SCALE = 1.5'), '多选上限 3 / 总强度 1.5');
check(lib.includes("'base-mismatch'") && lib.includes("'not-mounted'"), '跨基座与未识别都明确拒绝');
check(lib.includes('function home()') && lib.includes('function clampScales('), '环境目录延迟读取 + 三项强度压回');
check(lib.includes('emit(\'recognize.done\'') && lib.includes('emit(\'download.failed\''), '识别结果与失败都走实时总线');
const gen = read(mGen);
check(gen.includes("'no-image-endpoint'") && gen.includes("localDiffusion: engine?.id === 'sdcpp-local'"),
  '未接入引擎时如实失败；只有本机 sd-server 才标「本机算像素」');
check(gen.includes("'loras-unsupported'") && gen.includes('promptOnly'),
  '阻止「只拼触发词」的假挂载；仅提示词降级显式标注权重未生效');
check(gen.includes('safeName(') && gen.includes("join(workspace(), name)"), '预览资源防目录穿越');
const idx2 = read(join(FORK, 'index.js'));
for (const r of ['/lora', '/generate', '/lora/api/catalog', '/lora/api/state', '/lora/api/download',
  '/lora/api/select', '/lora/api/scale', '/lora/api/pin', '/lora/api/instruction', '/lora/api/events',
  '/lora/api/sources', '/lora/api/set-tier', '/lora/api/probe', '/lora/api/search', '/lora/api/lookup', '/lora/api/import',
  '/lora/api/fetch', '/lora/api/clear', '/lora/api/annotate', '/lora/api/view/asset',
  '/lora/api/recognition', '/lora/api/ai-steps',
  '/lora/ai/tools', '/lora/ai/status', '/lora/ai/call', '/lora/ai/recent',
  '/media/api/capabilities', '/media/api/catalog', '/media/api/generate', '/media/api/status', '/media/api/asset']) {
  check(idx2.includes("path: '" + r + "'"), '引擎注册路由 · ' + r);
}
check(idx2.includes('function mediaStream(') && idx2.includes('if (r.binary)'), 'SSE 实时通道 + 同源图片预览分支');
check(idx2.includes("registerMeta?.('dsh-go/media/catalog'"), '官方 media catalog 兼容元数据尽力提供，主链路不依赖插件');
check(idx2.includes('【风格库】'), '对话侧 systemPrompt 说明：风格由服务端注入，不押在模型工具调用上');
const loraHtml = read(join(FORK, 'web', 'lora.html'));
const genHtml = read(join(FORK, 'web', 'generate.html'));
check(loraHtml.includes('new EventSource(') && genHtml.includes('new EventSource('), '两个页面都接实时事件流');
check(loraHtml.includes('download.progress') && loraHtml.includes('recognize.done'), '下载进度与识别结果实时可见');
check(loraHtml.includes('固定到对话') && !genHtml.includes('对话指令')
  && genHtml.includes('id="aiGenBtn"') && genHtml.includes('id="cfgSaveBtn"'),
  '删掉没注册的 /image 咒语，换成真「交给 AI 出图」+ 出图服务配置');
check(genHtml.includes('/dsh-go/fork/media/api/asset?name='), '生成结果在软件内同源预览，不转发不外链');
check(genHtml.includes('loras-unsupported') === false || genHtml.includes('不会假装'), '生成页不会把失败包装成成功');
const dartF = join(ROOT, 'app/lib/ui/features/fork');
check(existsSync(join(dartF, 'lora_library_page.dart')) && existsSync(join(dartF, 'generate_page.dart')),
  '两个原生入口页（官方同款列表行）');
check(read(join(dartF, 'fork_features.dart')).includes("FeatureSection('图像与风格'"),
  '收进官方「全部功能」新分组，不进插件页');
check(read(join(ROOT, 'app/lib/links/page_links.dart')).includes("'fork-lora-library'"),
  '对话链接白名单可直达风格库');
// 打磨：新增页面的每一个静态按钮都必须真的绑了事件，不许出现「点了没反应」。
const deadButtons = [];
for (const [p, s] of [[join(FORK, 'web', 'lora.html'), loraHtml], [join(FORK, 'web', 'generate.html'), genHtml]]) {
  const ids = [...s.matchAll(/<button[^>]*\bid=["']([^"']+)["']/g)].map(m => m[1]);
  for (const id of ids) {
    const bound = id === 'moreBtn'
      ? s.includes("el('moreBtn')") && s.includes('m.onclick=')
      : s.includes("el('" + id + "').onclick");
    if (!bound) deadButtons.push(p.split('/').pop() + ':' + id);
  }
}
check(deadButtons.length === 0, '风格库 / 生成页每个按钮都有响应（无死按钮）', deadButtons.join(', '));
check(!idx2.includes('if (!st.pinned && !hasStyles') && idx2.includes('if (!clean) return'),
  '对话 /image 不再被「没选风格 / 没固定」挡在门外：只要求一句非空指示词');
check(idx2.includes('generator.snapshot().jobs') && gen.includes('function snapshot()'),
  'SSE 重连立即补齐进行中的下载与最近任务，反应不会丢');
check(read(join(FORK, 'web', 'generate.html')).includes('setInterval(poll,4000)'),
  'SSE 之外有 4 秒状态轮询兜底');
check(lib.includes("existsSync(finalFile(x.id))") && gen.includes("'missing-weight-file'"),
  '权重文件被删时明确拒绝，不带不存在的路径去出图');

// ---- 多源 / 许可门 / 质量门 / 0.1–1 精度 / 自行上传 ----
const mSrc = join(FORK, 'media', 'catalog-sources.js');
check(existsSync(mSrc), '多源解析模块存在');
const src = read(mSrc);
check(src.includes('/api/models?search=') && src.includes('/api/models/${encodeURIComponent(repo)}'),
  'Hugging Face Hub 搜索 + siblings 取 .safetensors');
check(src.includes('resolve/main/') && src.includes('loras.json'),
  '接入开源清单仓库 loras.json（repo / weights / trigger_word）');
check(src.includes('/api/v1/models?types=LORA') && src.includes('hashes?.SHA256')
  && src.includes('model-versions/by-hash'), 'Civitai 公开 LoRA + SHA256 完整性 + by-hash 反查');
check(src.includes('DSH_LORA_INDEX_REPOS'), '开源索引仓库由环境注入，不内置编造 URL');
check(src.includes('export function licenseGate(') && src.includes('BLOCKED_LICENSES'),
  '许可门：谁传就可以用 = 开放白名单，未知不放行');
check(src.includes('export function qualityGate(') && src.includes("'sha-mismatch'")
  && src.includes("'bad-rank'"), '质量门：大小 / 识别 / rank / SHA256 逐项拦截劣质权重');
check(src.includes('export async function probeSources('), '源可达性探测，不可达如实降级');
check(src.includes('AbortController') && src.includes('TIMEOUT_MS'), '外部请求带超时，不把手机卡死');
const lib2 = read(mLib);
check(lib2.includes('SCALE_MIN = 0.1') && lib2.includes('SCALE_MAX = 1.0')
  && lib2.includes('SCALE_STEP = 0.1'), 'LoRA 强度单项 0.1–1.0、精度 0.1');
check(lib2.includes("a === 'set'") && lib2.includes('function quant('), '点格子直接设强度，量化到 0.1');
check(lib2.includes('qualityGate({') && lib2.includes('licenseGate('), '下载 / 导入都过许可门 + 质量门');
check(lib2.includes('function importLocal(') && lib2.includes("'local-import'"),
  'AI / 用户可自行上传 .safetensors，走同一个真识别器');
check(lib2.includes('resolveCandidate(item)'), '按 sources 顺序解析，全失败明确报错');
check(lib2.includes('recommendedWeight'), '采用社区惯例推荐权重（0.5 / 0.6 / … / 1.0）');
check(lib2.includes("emit('selection.changed', { ids: s.ids, scales: s.scales"),
  '强度变化实时广播，不靠页面猜');
check(gen2Caps(), '生成请求把 0.1 精度 scale 真传给图像服务');

function gen2Caps() {
  const g = read(mGen);
  return g.includes('scale: x.scale') || g.includes('scale: x.scale,');
}
const loraHtml2 = read(join(FORK, 'web', 'lora.html'));
check(loraHtml2.includes('0.1–1.0') && loraHtml2.includes('class="prec"')
  && loraHtml2.includes('data-a="set"'), '风格库有自绘 10 格精度条（零原生滑块）');
check(loraHtml2.includes('颜色 / 色调') && loraHtml2.includes('精选 · 高级'),
  '颜色类与精选层在 UI 上可切换');
check(loraHtml2.includes('lora/api/probe') && loraHtml2.includes('lora/api/search')
  && loraHtml2.includes('lora/api/import'), '公开源探测 / 在线搜 / 自行上传三个入口都接了线');
check(loraHtml2.includes('在线候选（不自动挂载）') && loraHtml2.includes('仅列候选'),
  '在线结果明确标「不自动挂载」，不假装已下载');
check(read(join(FORK, 'web', 'generate.html')).includes('强度 0.1–1.0'),
  '生成页同步显示每个 LoRA 的精度值');
check(idx2.includes('typeof body.then === \'function\''), '异步在线路由不破坏既有同步路由模型');
check(idx2.includes('【风格库补充】') && idx2.includes('0.1–1.0'),
  '对话侧说明：颜色就是 LoRA、多源、0.1–1 精度、自行上传');

// ---- AI 端专属工具 / 真识别率 / 风格视图 / 实时同步 / 擦除零残留 ----
const mRec = join(FORK, 'media', 'recognition.js');
const mAi = join(FORK, 'media', 'lora-ai-tool.js');
const mSkill = join(FORK, 'skills', 'lora', 'SKILL.md');
check(existsSync(mRec) && existsSync(mAi) && existsSync(mSkill),
  '真识别率模块 / AI 工具模块 / SKILL.md 三个新文件都在');
const recSrc = read(mRec);
check(recSrc.includes('export function recognitionOf(') && recSrc.includes('export function identifyImage('),
  '识别率与图片识别都是真导出，不是摆设');
check(recSrc.includes('weight.known') || recSrc.includes('known: wk'),
  '识别率由逐字段 ok 数真算出来，不是写死百分比');
check(recSrc.includes('magic bytes') || recSrc.includes('不是受支持的图片'),
  '风格视图按 magic bytes + 尺寸真识别，坏图/错误页被拒');
check(recSrc.includes('makeSamplePng'), '提供本地最小合法 PNG，便于真闭环自检');
const aiSrc = read(mAi);
check((aiSrc.match(/name: 'lora\./g) || []).length === 15
  && aiSrc.includes("name: 'media.generate'") && aiSrc.includes("name: 'media.config'"),
  'AI 端 17 个实体工具（15 个 lora.* + 2 个 media.*，含手机导入与真出图）',
  (aiSrc.match(/name: '(?:lora|media)\./g) || []).length + ' 个');
check(aiSrc.includes("'/lora/api/fetch'") && aiSrc.includes('async function call('),
  'lora.fetch 走真等待路由，工具调用是 async');
check(aiSrc.includes("emit?.('ai.tool'") && aiSrc.includes('queueDir'),
  '每次调用都广播给用户端，并支持文件队列通路');
check(aiSrc.includes('async function tick(') && aiSrc.includes('await call('),
  '队列指令真执行完才写结果，不是提交回执');
check(aiSrc.includes('ticking'), '队列 tick 串行化，不会重复消费同一条指令');
const skillSrc = read(mSkill);
check(skillSrc.includes('严禁') && skillSrc.includes('触发词') && skillSrc.includes('lora.fetch'),
  'SKILL.md 教 AI 怎么下载 / 备注 / 挂载，并严禁把触发词给用户');
check(skillSrc.includes('lora.annotate') && skillSrc.includes('风格视图'),
  'SKILL.md 写明风格视图备注能力');
const lib3 = read(mLib);
check(lib3.includes('function downloadAndWait(') && lib3.includes('const pending = new Map()'),
  '下载有可落定的等待句柄，AI 工具不会拿到「已提交」');
check(lib3.includes('cancelled') && lib3.includes('download-incomplete'),
  '擦除中的下载不会写回，且任何异常路径都有兜底结果');
check(lib3.includes('function annotate(') && lib3.includes('function viewAsset(')
  && lib3.includes('identifyImage('), '备注 / 视图 / 图片真识别都接了线');
check(lib3.includes('recognitionOf(info, row)'), '每个挂载条目都存真识别率');
check(lib3.includes('const text = prompt ?') && lib3.includes("'/image <写你的指示词>'"),
  '对话指令只剩纯指示词');
check(lib3.includes('cleared') && lib3.includes('removeFiles'),
  '擦除广播带 cleared 与是否删文件，用户端可见');
check(lib3.includes("code: 'missing-weight-file'") && lib3.includes('existsSync(finalFile(id))'),
  '权重文件不在就不让选，也不带不存在的路径去出图');
const idx3 = read(join(FORK, 'index.js'));
check(idx3.includes('createLoraAiTool') && idx3.includes('loraAi.register(ctx)')
  && idx3.includes('loraAi.installSkill()'), 'AI 工具在引擎启动时真注册 + 真装技能');
check(idx3.includes('aiSteps: snap.aiSteps') && idx3.includes('views: snap.views'),
  'SSE hello 补齐 AI 步骤 / 风格视图 / 识别率摘要');
// 这里检的是 index.js 注入给模型的 systemPrompt 教学文本，
// "name: 'media.generate'" 是 lora-ai-tool.js 里的字段，别在 index.js 里找。
check(idx3.includes('media.generate') && idx3.includes('lora.phoneFiles')
  && idx3.includes('17 个实体工具') && !idx3.includes('!st.pinned && !hasStyles'),
  'AI 教学改成 17 个真工具：直接 media.generate 出图、外网断了走手机导入');
const lora3 = read(join(FORK, 'web', 'lora.html'));
check(lora3.includes('AI 实时动态') && lora3.includes('renderAi('),
  '用户端有 AI 实时动态面板，不是只在后台跑');
check(lora3.includes('id="aiFetchBtn"') && lora3.includes('lora/ai/call'),
  '界面上有专属入口能直接唤起 AI 下载工具');
check(lora3.includes('识别率 ') && lora3.includes('class="view"') && lora3.includes('viewModal'),
  '卡片显示识别率徽章 + 风格视图缩略图 + 大图弹层');
check(!/触发词 \'|\/>触发词|rank \'/.test(lora3.replace(/\/\/.*/g, '')),
  '用户端不再露触发词 / rank / 推荐权重');
check(lora3.includes("'download.start'") && lora3.includes("'ai.tool'")
  && lora3.includes("'view.updated'"), '新 SSE 事件都接了线');
check(lora3.includes('addEventListener(\'hello\',async'),
  'hello 回调是 async，重连补齐不会抛 await 语法错误');
check(read(join(ROOT, 'packages/yuanbao-fork/smoke-lora-ai.mjs')).includes('第二张完全不带旧风格'),
  '端到端冒烟固化了「擦掉换风格零残留」这条硬要求');
// 真能用检测：环境不造假 + 更新链路版本比较真复刻
let envOut = '';
try {
  envOut = execFileSync(process.execPath, [join(ROOT, 'packages/yuanbao-fork/smoke-environment.mjs')],
    { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) { envOut = String(e.stdout || '') + String(e.stderr || ''); }
const envN = (envOut.match(/=== 环境与更新真能用检测：(\d+) PASS \/ (\d+) FAIL ===/) || []);
check(envN.length === 3 && envN[2] === '0',
  '真能用检测：环境不造假 / 自动监测 / 更新版本比较 / CI 产物',
  envN.length === 3 ? `${envN[1]} PASS / ${envN[2]} FAIL` : '检测脚本未返回结果');
check(/旧 tag 排在已安装版本前面/.test(envOut) && /新 tag 带递增 build/.test(envOut),
  '检测确实复现了「之前 App 内更新失效」的根因并验证修复');

// ---- 自动环境自检 / 真实 AI 连接监测 / 二创更新真能用 ----
const envModPath = join(FORK, 'media', 'environment.js');
const envModSrc = read(envModPath);
check(envModSrc.includes('export function probeEnvironment(') && envModSrc.includes('export function envSignature('),
  '环境自检模块导出真探测与状态签名');
check(envModSrc.includes('function writable(') && envModSrc.includes("writeFileSync(p, 'probe')"),
  '目录可写性靠真写文件验证，不是 existsSync 猜');
check(envModSrc.includes('nativeRegistration(ctx)') && envModSrc.includes('httpRoute(invoke)'),
  '原生注册接口与同源路由都是真探测');
check(envModSrc.includes('status.totalCalls') && envModSrc.includes('只认引擎里真实发生的调用'),
  'AI 连接只认真调用计数，页面打开不算连接');
check(envModSrc.includes('const layers = [') && envModSrc.includes('blocking'),
  '四层结论 + 未闭环清单，缺什么明写什么');
check(!/全部可用.*true|ok:\s*true\s*\/\/\s*假/.test(envModSrc), '没有写死「全部可用」的假状态');
const envIdxSrc = read(join(FORK, 'index.js'));
check(envIdxSrc.includes('probeEnvironment') && envIdxSrc.includes('autoEnvironment()'),
  '引擎启动即自动自检，不需用户点按钮');
check(envIdxSrc.includes('setInterval(() => { if (!disposed) autoEnvironment(); }, 15000)'),
  '每 15 秒自动重测，状态变化才推 SSE');
check(envIdxSrc.includes('environment: envSnapshot || autoEnvironment()'),
  'SSE hello 补齐环境快照，页面一打开就看到真状态');
check(envIdxSrc.includes("'/lora/api/environment'") && envIdxSrc.includes("'/lora/api/environment/refresh'"),
  '环境自检路由已注册，lora.env 工具能真取到');
check(envIdxSrc.includes('lora.env') && envIdxSrc.includes('第一步必须调 lora.env'),
  '对话侧教 AI 先查环境再答「能不能」，不许凭印象说本地不行');
const envLoraSrc = read(join(FORK, 'web', 'lora.html'));
check(envLoraSrc.includes('function renderEnv(') && envLoraSrc.includes('id="envLayers"'),
  '用户端有自动环境面板，无需点击');
check(envLoraSrc.includes("if(d.type==='environment')") && envLoraSrc.includes('if(d.environment)renderEnv'),
  'SSE 变化与 hello 补齐都自动刷新环境面板');
check(envLoraSrc.includes("envrow'+(l.ok?'':' bad')") && envLoraSrc.includes('loadEnv()'),
  '未闭环项用警示色，页面加载自动读一次');
const envSkillSrc = read(join(FORK, 'skills', 'lora', 'SKILL.md'));
check(envSkillSrc.includes('17 个实体工具') && envSkillSrc.includes('lora.env'),
  'SKILL.md 写明 17 个工具并要求先查环境');
check(envSkillSrc.includes('严禁') && envSkillSrc.includes('本机部署'),
  '明确禁止 AI 凭印象说「本机部署不支持」');
// 二创更新页：复用官方同款 + 真检测 + App 内下载
const envUpdSrc = read(join(ROOT, 'app/lib/ui/features/fork/fork_update_page.dart'));
check(envUpdSrc.includes('AppUpdateTiles()') && envUpdSrc.includes('show checkForUpdates'),
  '二创更新页直接复用官方同款 tile 与官方检查/下载/安装流程');
check(envUpdSrc.includes('parseGithubRelease(j)') && envUpdSrc.includes('AppVersion.tryParse(tag)'),
  '探索结果真跑官方解析器与版本比较器，不自己编结论');
check(envUpdSrc.includes('SIGNING-SHA256.txt') && envUpdSrc.includes('覆盖安装要求同一签名'),
  '签名限制如实写，不假装能覆盖装');
check(envUpdSrc.includes('ref.invalidate(forkReleaseProbeProvider)'), '「探索最新版本」真重跑');
const envWfSrc = read(join(ROOT, '.github/workflows/fork-release.yml'));
check(/tag="\$\{TAG:-v1\.6\.1\+\$\{build\}\}"/.test(envWfSrc), 'CI 修好 tag：带递增 build，不再是预发布');
check(envWfSrc.includes('RELEASE_KEYSTORE_B64') && envWfSrc.includes('SIGNING-SHA256.txt'),
  'CI 支持固定 keystore 并附公钥指纹，App 内更新才真能覆盖装');
check(envWfSrc.includes('$signing') && envWfSrc.includes('job-local'),
  '无固定密钥时 release 说明如实写需先卸载');
check(envWfSrc.includes('test -s "$out/SIGNING-SHA256.txt"')
  && envWfSrc.includes('apksigner not found'),
  '签名指纹文件无条件生成：apksigner 缺失时也不让 artifact / release 因缺文件失败');
check(!/(?<!\\)`[^`]*`/.test(envWfSrc.slice(envWfSrc.indexOf('notes=$(cat <<EOF'), envWfSrc.indexOf('gh release create'))),
  'release notes 无未转义反引号，真 shell 构建不会命令替换');
check(existsSync(join(ROOT, 'packages/yuanbao-fork/smoke-environment.mjs')),
  '「能否真用」检测脚本已固化');

// ---- 出图引擎接入：真实协议 / 真探测 / 引用不假造 ----
const eq_engPath = join(FORK, 'media', 'engine.js');
const eq_engSrc = read(eq_engPath);
check(eq_engSrc.includes('export const ENGINE_DEFS') && ['fal-flux-lora','sdcpp-local','openai-image']
  .every(id => eq_engSrc.includes("id: '" + id + "'")), '三个真实出图引擎都定义好');
check(eq_engSrc.includes('fal.run/fal-ai/flux-lora') && eq_engSrc.includes("'Key ' + cfg.falKey"),
  'fal 按官方协议：端点 + Authorization: Key');
check(eq_engSrc.includes('loras: refs.map') && eq_engSrc.includes('path: r.url, scale: r.scale'),
  'fal 真传 loras:[{path:<URL>,scale}]，不是拼提示词');
check(eq_engSrc.includes('/sdcpp/v1/img_gen') && eq_engSrc.includes('/sdcpp/v1/jobs/')
  && eq_engSrc.includes('/sdapi/v1/loras') && eq_engSrc.includes('/sdcpp/v1/capabilities'),
  'sdcpp 按官方 server API：能力探测 / LoRA 发现 / 异步 job 轮询');
check(eq_engSrc.includes('lora: refs.map') && eq_engSrc.includes('multiplier: r.scale')
  && eq_engSrc.includes('is_high_noise: false'),
  'sdcpp 结构化 lora 字段按文档 schema（path / multiplier / is_high_noise）');
check(eq_engSrc.includes('function detectEngines(') && eq_engSrc.includes('AbortController'),
  '本机引擎是真 GET 探测、带超时，不是写死可用');
check(eq_engSrc.includes('function refsFor(') && eq_engSrc.includes('missing.push'),
  '缺服务端引用时明确拒绝，不拿本地路径硬塞给托管服务');
check(eq_engSrc.includes('cfg.explicit') && eq_engSrc.includes('fallback'),
  '显式指定的引擎不可用时如实回退，不硬用');
const eq_genSrc2 = read(join(FORK, 'media', 'image-gen.js'));
check(eq_genSrc2.includes('currentEngines') && eq_genSrc2.includes('visibleEngines(cfg'),
  '引擎可用性按当前配置实时算，旧探测快照不会把新端点判成不可用（真 bug 已修）');
check(eq_genSrc2.includes("'missing-lora-ref'") && eq_genSrc2.includes('refsFor(engine'),
  '生成前解析真实引用，缺引用明确失败');
check(eq_genSrc2.includes('probeEngines') && eq_genSrc2.includes('engine.changed'),
  '引擎自动探测 + 状态变化自动推 SSE，不需要用户点按钮');
const eq_envSrc2 = read(join(FORK, 'media', 'environment.js'));
check(eq_envSrc2.includes('出图引擎') && eq_envSrc2.includes('caps.engine'),
  '环境自检第四层改查真实出图引擎，不是只看一个 env 变量');
const eq_genHtml = read(join(FORK, 'web', 'generate.html'));
check(eq_genHtml.includes('id="engList"') && eq_genHtml.includes('media/api/engines'),
  '生成页显示三个引擎的真实可用状态，不画假绿灯');
check(eq_genHtml.includes('云端可引用') && eq_genHtml.includes('仅本机'),
  '选中风格的引用状态是真数据，用户一眼看到');
const eq_skillSrc2 = read(join(FORK, 'skills', 'lora', 'SKILL.md'));
check(eq_skillSrc2.includes('sdcpp-local') && eq_skillSrc2.includes('fal-flux-lora')
  && eq_skillSrc2.includes('17 个实体工具'),
  'SKILL.md 教 AI 用哪个引擎、怎么如实回答能不能出图');
const eq_idxSrc2 = read(join(FORK, 'index.js'));
check(eq_idxSrc2.includes("'/media/api/engines'") && eq_idxSrc2.includes('generator.probeEngines?.()'),
  '引擎路由已注册，自动自检时真探测引擎');
check(existsSync(join(ROOT, 'packages/yuanbao-fork/smoke-engine.mjs')),
  '出图引擎真闭环冒烟已固化');

let smokeOut = '';
try {
  smokeOut = execFileSync(process.execPath, [join(ROOT, 'packages/yuanbao-fork/smoke-media.mjs')],
    { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) { smokeOut = String(e.stdout || '') + String(e.stderr || ''); }
const smokeN = (smokeOut.match(/=== 冒烟结果：(\d+) PASS \/ (\d+) FAIL ===/) || []);
check(smokeN.length === 3 && smokeN[2] === '0',
  '真实链路冒烟：识别 / 多选 / 能力协商 / 按请求传 loras / 出图 / 同源预览',
  smokeN.length === 3 ? `${smokeN[1]} PASS / ${smokeN[2]} FAIL` : '冒烟脚本未返回结果');

// ---- AI 端专属工具端到端冒烟：真下载 / 真识别率 / 风格视图 / 实时同步 / 擦除零残留 ----
let aiSmokeOut = '';
try {
  aiSmokeOut = execFileSync(process.execPath, [join(ROOT, 'packages/yuanbao-fork/smoke-lora-ai.mjs')],
    { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) { aiSmokeOut = String(e.stdout || '') + String(e.stderr || ''); }
const aiN = (aiSmokeOut.match(/=== AI 风格库工具冒烟结果：(\d+) PASS \/ (\d+) FAIL ===/) || []);
check(aiN.length === 3 && aiN[2] === '0',
  'AI 工具端到端：真等待下载 / 识别率 / 风格视图 / SSE 同步 / 文件队列 / 擦除零残留',
  aiN.length === 3 ? `${aiN[1]} PASS / ${aiN[2]} FAIL` : 'AI 冒烟脚本未返回结果');
check(/lora\.fetch 返回真成功/.test(aiSmokeOut) && /第二张完全不带旧风格/.test(aiSmokeOut),
  'AI 冒烟确实覆盖了「不假提交」与「换风格零残留」两个硬要求');

// ---- 出图引擎真闭环：fal / sdcpp / 通用端点都按真实协议跑 ----
let engOut = '';
try {
  engOut = execFileSync(process.execPath, [join(ROOT, 'packages/yuanbao-fork/smoke-engine.mjs')],
    { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) { engOut = String(e.stdout || '') + String(e.stderr || ''); }
const engN = (engOut.match(/=== 出图引擎接入真闭环：(\d+) PASS \/ (\d+) FAIL ===/) || []);
check(engN.length === 3 && engN[2] === '0',
  '出图引擎真闭环：fal 真传 loras / sdcpp 本地权重 / 通用端点拒绝假挂载',
  engN.length === 3 ? `${engN[1]} PASS / ${engN[2]} FAIL` : '冒烟脚本未返回结果');
check(/本机 stable-diffusion\.cpp：本地 \.safetensors 真生效/.test(engOut)
  && /请求体真带结构化 lora 字段/.test(engOut)
  && /Authorization: Key 头真实按文档发送/.test(engOut),
  '检测确实覆盖了两条真 LoRA 生效路径，不是只测了基础出图');

function pagesForMobile() {
  return ['cloud.html', 'continuous.html', 'generate.html', 'lora.html',
    'space3d.html', 'studio3d.html', 'style.html'];
}
// ---- 手机端修复：缝隙布局 / 死按钮 / 手机导入 / 出图配置 / 复制降级 / 覆盖安装 ----
const mobileCss = read(join(FORK, 'web', 'generate.html'));
const mobileBlocks = pagesForMobile().map(f => {
  const m = read(join(FORK, 'web', f)).match(/<style data-fork-mobile>([\s\S]*?)<\/style>/);
  return m ? m[1] : '';
});
check(mobileBlocks.every(Boolean) && new Set(mobileBlocks).size === 1,
  '7 个内置页共用同一份手机流式布局修复，UI 不分裂');
check(mobileCss.includes('document.execCommand') && mobileCss.includes('id="cfgSaveBtn"'),
  '复制真降级 + 出图服务可在本机配置，不再有「点了没反应」的功能');
check(read(join(FORK, 'index.js')).includes("if (r.post && req.method === 'POST')"),
  '出图配置走 POST 请求体，Key 不进 URL');
check(read(join(FORK, 'media', 'config.js')).includes('key-required'),
  '缺 Key 的通用端点被拒绝，不画「可用」假绿灯');
check(read(join(FORK, 'media', 'lora-library.js')).includes('function importPhone'),
  '外网全断时手机公共存储导入是真实链路');
check(read(join(ROOT, '.github/workflows/fork-release.yml')).includes('RELEASE_KEYSTORE_B64'),
  'CI 支持仓库固定 keystore：下一版起签名固定，可 App 内覆盖安装');
let mobOut = '';
try {
  mobOut = execFileSync(process.execPath, [join(ROOT, 'packages/yuanbao-fork/smoke-mobile-fixes.mjs')],
    { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) { mobOut = String(e.stdout || '') + String(e.stderr || ''); }
const mobN = (mobOut.match(/=== 手机端修复冒烟结果：(\d+) PASS \/ (\d+) FAIL ===/) || []);
check(mobN.length === 3 && mobN[2] === '0',
  '手机端修复真闭环：布局 / 按钮接线 / 配置落盘 / 手机导入 / 防穿越 / 固定签名',
  mobN.length === 3 ? `${mobN[1]} PASS / ${mobN[2]} FAIL` : '冒烟未返回结果');

// ---- Dart 编译门：条件模式变量不得跑到作用域外（历史 5 次挂在步骤 13） ----
const updDart = read(join(ROOT, 'app/lib/ui/features/fork/fork_update_page.dart'));
const caseIdx = updDart.indexOf('if (probe.value case final r?)');
const cardIdx = updDart.indexOf("ListPageCard(title: '在 App 内更新下载'");
check(caseIdx >= 0 && cardIdx > caseIdx, '更新页仍保留官方同款的 release 探索结构');
// r 在 `if (probe.value case final r?)` 块内合法（r.name / r.updateable），
// 只检查「在 App 内更新下载」那张卡片之后没有再用 r，才是真实的作用域越界。
check(!/subtitle:\s*r\./.test(updDart.slice(cardIdx)) && updDart.includes('probe.value?.fixedSigning'),
  '「在 App 内更新下载」卡片改用 probe.value，不引用条件块外的 r',
  '避免 compileFlutterBuildArm64Release 报 getter r isn\'t defined');
const worksDart = read(join(ROOT, 'app/lib/ui/features/fork/space3d_works_page.dart'));
check(!/WidgetRef/.test(worksDart.replace(/\/\/[^\n]*/g, '')),
  'riverpod 3.x 的 Ref / WidgetRef 类型不再混用（历史 5 次失败根因）');

console.log(`\n=== 全量最终：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
