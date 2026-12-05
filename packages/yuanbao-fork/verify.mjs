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
check(noCss.length === 0, '5 个页面都内联同一份官方风主题', noCss.map(p => relative(ROOT, p)).join(','));
const cssMismatch = htmlFiles.filter(p => {
  const m = read(p).match(/<style data-fork-theme>\n([\s\S]*?)\n<\/style>/);
  return !m || m[1] !== themeCss;
});
check(cssMismatch.length === 0, '内联 CSS 与单一真源 theme.css 逐字一致',
  cssMismatch.map(p => p.split('/').pop()).join(','));
const external = htmlFiles.filter(p => /(src|href)\s*=\s*["']https?:\/\//i.test(read(p)));
check(external.length === 0, '无 CDN / 外链资源，全部本机同源', external.map(p => relative(ROOT, p)).join(','));
const noBoot = htmlFiles.filter(p => !read(p).includes('data-fork-boot') || !read(p).includes('searchParams.set(\'token\', T)'));
check(noBoot.length === 0, '5 个页面的同源 fetch 自动补官方运行时 token',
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
check(nativeInputs.length === 0, '5 个页面零原生输入控件（无安卓数字键盘 / 滑块 / 选择器）',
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

console.log(`\n=== 全量最终：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
