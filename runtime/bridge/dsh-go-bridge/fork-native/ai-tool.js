// Yuanbao fork · AI 端 3D 空间工具（实体化，不是插件、不需要发布/下载）。
// 三条通路按宿主真实能力自动选，绝不伪造「已注册」：
//   ① 原生工具：宿主暴露 tools/agentTools 注册接口时注册 TOOLS；
//   ② 文件队列：AI 往 $DSH_HOME/skills/yuanbao-space3d/queue/ 写 JSON 指令，
//      250ms 取走执行、结果写回 .result/、SSE 推页面；不依赖 token/cookie/origin；
//   ③ 同源 HTTP：/dsh-go/fork/ai/call?name=…&args=…。
// 所有通路复用 index.js 的 invoke()，不复制实现、不改官方文件。
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_SRC = join(HERE, 'skills', 'space3d', 'SKILL.md');
// 运行时读取，不在模块加载时固化：引擎的 DSH_HOME 可能晚于 bridge 加载才注入。
const dshHome = () => (process.env.DSH_HOME || join(homedir(), '.dsh')).trim() || join(homedir(), '.dsh');

export const TOOLS = Object.freeze([
  { name: 'space3d.open',            route: '/space3d/api/create',              desc: '新建或复用 3D 空间；先调这个拿 id', params: ['prompt','session','resume'] },
  { name: 'space3d.state',           route: '/space3d/api/state',              desc: '读层进度、材质、动态、纯净模式、步骤序号', params: ['id'] },
  { name: 'space3d.step',            route: '/space3d/api/advance',            desc: '推进一层，画面立刻变并广播', params: ['id','layer','query','hints'] },
  { name: 'space3d.hint',            route: '/space3d/api/hint',               desc: '把「第 N 步换掉」送进事件流，就地改不重开', params: ['id','text'] },
  { name: 'space3d.mode',            route: '/space3d/api/mode',               desc: '切自动 / 手动', params: ['id','mode'] },
  { name: 'space3d.tool.apply',      route: '/space3d/api/tools/apply',        desc: '改 AI 端超细节参数（1700+ 项）', params: ['id','tool','value','tier'] },
  { name: 'space3d.tool.undo',       route: '/space3d/api/tools/undo',         desc: '撤销', params: ['id'] },
  { name: 'space3d.tool.redo',       route: '/space3d/api/tools/redo',         desc: '重做', params: ['id'] },
  { name: 'space3d.material',        route: '/space3d/api/materials/apply',    desc: '换人体材质，四层通道联动', params: ['id','body'] },
  { name: 'space3d.dynamics',        route: '/space3d/api/dynamics',           desc: '头发/布料/物理动态参数', params: ['id','hair','cloth','physics'] },
  { name: 'space3d.upload',          route: '/space3d/api/upload/custom',      desc: '自定义上传素材/模块/成品，实拍拒收', params: ['id','name','kind','desc','tags','src'] },
  { name: 'space3d.module.save',     route: '/space3d/api/modules/save',       desc: '分块做：存档当前块', params: ['id','name'] },
  { name: 'space3d.module.clear',    route: '/space3d/api/modules/clear',      desc: '分块做：清空画布做下一块', params: ['id'] },
  { name: 'space3d.module.combine',  route: '/space3d/api/modules/combine',    desc: '智能结合全部模块', params: ['id','items'] },
  { name: 'space3d.checkpoint.resume', route: '/space3d/api/checkpoint/resume',desc: '新对话继续当前进度', params: ['id','resume'] },
  { name: 'space3d.pure',            route: '/space3d/api/pure',               desc: '纯净模式：隐藏全部工具，只留画布与实时步骤', params: ['id','on'] },
  { name: 'space3d.preview',         route: '/space3d/api/preview',            desc: '取「进入 3D 空间」可点开的本地入口', params: ['id'] },
  { name: 'space3d.works',           route: '/space3d/api/works',              desc: '历史作品，转发新对话做动作/视频', params: [] },
]);
const BY_NAME = new Map(TOOLS.map(t => [t.name, t]));

export function createAiTool({ ctx, invoke, spaces, markDirty }) {
  const listeners = new Set();
  const pure = new Map();
  const queueDir = () => join(dshHome(), 'skills', 'yuanbao-space3d', 'queue');
  let registration = 'http+file-queue';
  let skillInstalled = false, disposed = false, seq = 0;

  const status = () => ({ ok: true, registration, skillInstalled, tools: TOOLS.length,
    queueDir: queueDir(), listeners: listeners.size, pure: Object.fromEntries(pure),
    note: registration === 'native' ? '已注册为宿主原生工具' : '宿主未暴露注册接口，走文件队列 / 同源 HTTP，如实降级' });
  const schema = () => ({ ok: true, registration, tools: TOOLS.map(t => ({
    name: t.name, description: t.desc, parameters: t.params, route: t.route })) });

  function broadcast(type, data, spaceId = null) {
    const frame = { type, spaceId, seq: ++seq, at: Date.now(), data };
    for (const res of listeners) {
      try { res.write(`event: ${type}\ndata: ${JSON.stringify(frame)}\n\n`); }
      catch { listeners.delete(res); }
    }
    return frame;
  }
  const idOf = (a = {}) => String(a.id ?? a.session ?? '').trim();
  const pureKey = (a = {}) => idOf(a) || '__default__';
  function pureSet(key, on) {
    const k = key || '__default__'; pure.set(k, !!on);
    broadcast('pure', { on: !!on, key: k }, k);
    return { ok: true, pure: !!on, key: k };
  }
  function pureGet(key) { return { ok: true, pure: !!pure.get(key || '__default__') }; }
  function preview(a = {}) {
    const id = idOf(a);
    return { ok: true, id,
      link: 'dshgo://open/fork-space3d' + (id ? '?id=' + encodeURIComponent(id) : ''),
      text: '进入 3D 空间',
      path: '/dsh-go/fork/space3d' + (id ? '?id=' + encodeURIComponent(id) : ''),
      note: 'App 内 WebView 打开；不导出文件、不压缩、不外发。卡片未渲染时从「全部功能 → 3D → 3D 空间」进入。' };
  }
  function parseArgs(raw) {
    if (raw == null || raw === '') return {};
    if (typeof raw === 'object') return raw;
    try { const v = JSON.parse(raw); return (v && typeof v === 'object') ? v : {}; } catch { return {}; }
  }
  function call(name, rawArgs = {}) {
    const t = BY_NAME.get(String(name || ''));
    if (!t) return { ok: false, error: 'unknown tool', available: TOOLS.map(x => x.name) };
    const args = parseArgs(rawArgs);
    if (t.name === 'space3d.pure') return pureSet(pureKey(args), args.on !== false && args.on !== '0');
    if (t.name === 'space3d.preview') return preview(args);
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(args)) {
      if (v == null) continue;
      q.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    let result;
    try { result = invoke(t.route, q); }
    catch (e) { return { ok: false, tool: t.name, error: String(e?.message ?? e) }; }
    if (result == null) return { ok: false, tool: t.name, error: 'route unavailable' };
    // open 时 args 里没有 id，只有 session；必须优先用路由返回的真实空间 id。
    const id = String(result?.id ?? '') || idOf(args);
    const space = spaces.get(id) || null;
    if (space) markDirty?.(space);
    const label = String(args.layer ?? args.name ?? args.body ?? args.tool ?? args.mode ?? t.name);
    const summary = t.name === 'space3d.step'
      ? `第 ${Number(result?.done ?? result?.progress ?? 0) + 1} 步：${label} 已改，画面已同步`
      : `${t.desc} · ${label}`;
    const frame = broadcast('ai-tool', {
      tool: t.name, args, summary, ok: result?.ok !== false,
      state: result && typeof result === 'object' ? { id: result.id, layers: result.layers, progress: result.progress } : null,
    }, id || null);
    return { ok: result?.ok !== false, tool: t.name, id, result, summary, seq: frame.seq };
  }
  function stream(req, res, q) {
    try {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform', 'connection': 'keep-alive',
        'x-accel-buffering': 'no' });
    } catch { return; }
    try {
      res.write('retry: 1200\n\n');
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, tools: TOOLS.length, pure: !!pure.get(q.get('id') || '__default__') })}\n\n`);
    } catch { return; }
    listeners.add(res);
    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(hb); } }, 15000);
    const bye = () => { clearInterval(hb); listeners.delete(res); };
    req.on?.('close', bye); res.on?.('close', bye);
  }
  function tick() {
    const dir = queueDir(), doneDir = join(dir, 'done');
    if (disposed || !existsSync(dir)) return;
    let files;
    try { files = readdirSync(dir).filter(f => f.endsWith('.json')).sort().slice(0, 8); }
    catch { return; }
    for (const f of files) {
      const p = join(dir, f);
      try {
        const job = JSON.parse(readFileSync(p, 'utf8'));
        const out = call(job?.tool ?? job?.name, job?.args ?? {});
        mkdirSync(doneDir, { recursive: true });
        writeFileSync(join(doneDir, f.replace(/\.json$/, '.result.json')),
                      JSON.stringify({ job, out, at: new Date().toISOString() }, null, 2));
        rmSync(p, { force: true });
      } catch (e) {
        try { mkdirSync(doneDir, { recursive: true });
              writeFileSync(join(doneDir, f.replace(/\.json$/, '.error.json')), String(e));
              rmSync(p, { force: true }); } catch {}
      }
    }
  }
  function register(hostCtx = ctx) {
    try {
      const host = hostCtx?.get?.('agentTools') ?? hostCtx?.get?.('tools')
                   ?? hostCtx?.tools ?? hostCtx?.agentTools ?? null;
      if (host && typeof host.register === 'function') {
        for (const t of TOOLS) host.register({
          name: t.name, description: t.desc,
          parameters: Object.fromEntries(t.params.map(p => [p, { type: 'string' }])),
          run: args => call(t.name, args),
        });
        registration = 'native';
      } else if (typeof hostCtx?.on === 'function') {
        hostCtx.on('fork/ai-tool/call', payload => call(payload?.tool, payload?.args));
      }
    } catch { registration = 'http+file-queue'; }
    return registration;
  }
  function installSkill() {
    try {
      const dir = join(dshHome(), 'skills', 'yuanbao-space3d');
      mkdirSync(dir, { recursive: true });
      mkdirSync(join(dir, 'queue'), { recursive: true });
      if (existsSync(SKILL_SRC)) writeFileSync(join(dir, 'SKILL.md'), readFileSync(SKILL_SRC));
      writeFileSync(join(dir, 'tools.json'), JSON.stringify(schema(), null, 2));
      writeFileSync(join(dir, 'README.txt'), [
        'yuanbao-space3d · AI 端 3D 空间工具（二创内置，不是插件）',
        '调用方式见 SKILL.md；工具清单见 tools.json；',
        '把一条 JSON 指令写进 queue/*.json，250ms 内执行，结果在 queue/done/*.result.json。',
        '页面实时同步：/dsh-go/fork/space3d/api/stream（SSE）。',
      ].join('\n'));
      skillInstalled = true;
    } catch { skillInstalled = false; }
    return skillInstalled;
  }
  const timer = setInterval(tick, 250);
  if (typeof timer?.unref === 'function') timer.unref();
  return { TOOLS, schema, status, call, stream, register, installSkill, tick,
           pureSet, pureGet, preview, broadcast,
           dispose() { disposed = true; clearInterval(timer);
             for (const r of listeners) { try { r.end?.(); } catch {} } listeners.clear(); } };
}
