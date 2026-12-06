// AI 端风格库专属工具（实体化，不是插件、不需要发布/下载）。
// 三条通路按宿主真实能力自动选，绝不伪造「已注册」：
//   ① 原生工具：宿主暴露 agentTools / tools 注册接口时注册 TOOLS；
//   ② 文件队列：AI 往 $DSH_HOME/skills/yuanbao-lora/queue/ 写 JSON 指令，
//      250ms 取走执行、结果写回 done/*.result.json；不依赖 token / cookie / origin；
//   ③ 同源 HTTP：/dsh-go/fork/lora/ai/call?name=…&args=…。
// 每次调用都通过 index.js 的 emit 推到风格库 SSE，用户端实时看到 AI 在做什么。
//
// 关键：lora.fetch 会「真等」下载 + 许可门 + 真识别 + 落盘全部完成才回话，
// 绝不丢一句「已提交」就假装做完。这是用户明确要求的「不能出现假功能」。
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_SRC = join(HERE, '..', 'skills', 'lora', 'SKILL.md');
const dshHome = () => (process.env.DSH_HOME || join(homedir(), '.dsh')).trim() || join(homedir(), '.dsh');

export const TOOLS = Object.freeze([
  { name: 'lora.state',       route: '/lora/api/state',        desc: '读当前已下载 / 已挂载 / 强度 / 识别率 / AI 步骤', params: [] },
  { name: 'lora.find',        route: '/lora/api/search',       desc: '按名字或画风搜公开平台与开源清单，列候选（不自动挂载）', params: ['q','base'] },
  { name: 'lora.fetch',       route: '/lora/api/fetch',        desc: '按目录 id 下载风格到本机，等真识别通过才返回', params: ['id'] },
  { name: 'lora.import',      route: '/lora/api/import',       desc: '把你自己下载到工作区的 .safetensors 存进本机风格库', params: ['path','name','base','kind','color','trigger','weight'] },
  { name: 'lora.annotate',    route: '/lora/api/annotate',     desc: '给风格写备注 + 上传风格视图图片，用户端直接看到就能用', params: ['id','note','image','by'] },
  { name: 'lora.use',         route: '/lora/api/select',       desc: '把已下载风格挂到本次生成（换风格时先擦掉旧的）', params: ['id','off'] },
  { name: 'lora.clear',       route: '/lora/api/clear',        desc: '清空当前选择；本地权重文件留着复用，旧风格零残留', params: [] },
  { name: 'lora.erase',       route: '/lora/api/remove',       desc: '彻底擦除某个风格的选择 + 本地权重文件 + 视图', params: ['id'] },
  { name: 'lora.scale',       route: '/lora/api/scale',        desc: '调 LoRA 强度 0.1–1.0，精度 0.1', params: ['id','a','v'] },
  { name: 'lora.instruction', route: '/lora/api/instruction',  desc: '取可直接粘进对话的纯指示词指令', params: ['prompt'] },
  { name: 'lora.probe',       route: '/lora/api/probe',        desc: '检查公开源可达性，不可达如实降级', params: [] },
  // 用户问「能不能下载 / 本机支不支持 / 为什么挂载不了」时，AI 必须先查这个，
  // 按真实返回回答，不许凭印象说「本地不行」，也不许假装全部可用。
  { name: 'lora.env',         route: '/lora/api/environment',  desc: '查真实环境：本机目录 / AI 工具通路 / 挂载状态 / 出图引擎 / 调用连接', params: [] },
  { name: 'lora.engine',      route: '/media/api/engines',     desc: '查出图引擎：哪个可用、是否支持 LoRA、本机 sd-server 是否可达', params: [] },
  // 外网全断时的完整闭环：手机公共存储 -> 工作区 -> 真识别 -> 挂载。
  { name: 'lora.phoneFiles',  route: '/lora/api/phone-files',  desc: '扫描手机「下载」目录里的 .safetensors（引擎侧真读，不弹系统选文件窗口）', params: [] },
  { name: 'lora.phoneImport', route: '/lora/api/phone-import', desc: '把扫描到的手机文件拷进工作区，走同一套真识别 + 许可门 + 质量门并挂载', params: ['path','name','base','kind','weight'] },
  // 出图：不再是「给一段咒语」，而是直接调用真实引擎，结果落工作区并推 SSE。
  { name: 'media.generate',   route: '/media/api/generate',    desc: '用当前已挂载风格 + 指示词真出图；没配置服务会明确拒绝，不假装成功', params: ['prompt','promptOnly'] },
  { name: 'media.config',     route: '/media/api/config',      desc: '读出图服务是否已配置（只读，不回显 Key）', params: [] },
]);
const BY_NAME = new Map(TOOLS.map(t => [t.name, t]));

export function createLoraAiTool({ ctx, invoke, emit }) {
  let registration = 'http+file-queue';
  let skillInstalled = false, disposed = false, seq = 0;
  // 真实累计调用：只由 call() 增加，页面打开、SSE 连接都不算。
  // 环境自检用它判断「AI 到底有没有真调过工具」，不靠前端假心跳。
  let totalCalls = 0, totalFailed = 0, lastCallAt = 0, lastTool = null;
  const recent = [];
  const queueDir = () => join(dshHome(), 'skills', 'yuanbao-lora', 'queue');

  const status = () => ({ ok: true, registration, skillInstalled, tools: TOOLS.length,
    queueDir: queueDir(), recent: recent.length,
    totalCalls, totalFailed, lastCallAt: lastCallAt || null, lastTool,
    note: registration === 'native' ? '已注册为宿主原生工具'
      : '宿主未暴露注册接口，走文件队列 / 同源 HTTP，如实降级' });
  const schema = () => ({ ok: true, registration, tools: TOOLS.map(t => ({
    name: t.name, description: t.desc, parameters: t.params, route: t.route })) });

  function broadcast(type, data) {
    const frame = { type, seq: ++seq, at: Date.now(), ...data };
    if ((type === 'ai.tool' || type === 'ai.activity') && data?.tool) {
      totalCalls++;
      if (data.ok === false) totalFailed++;
      lastCallAt = frame.at;
      lastTool = data.tool;
    }
    recent.push(frame); if (recent.length > 30) recent.shift();
    try { emit?.('ai.tool', frame); } catch { /* 页面没开也不影响工具执行 */ }
    return frame;
  }
  function parseArgs(raw) {
    if (raw == null || raw === '') return {};
    if (typeof raw === 'object') return raw;
    try { const v = JSON.parse(raw); return (v && typeof v === 'object') ? v : {}; } catch { return {}; }
  }
  function oneLine(t, args, r) {
    const id = args.id || args.path || args.q || '';
    if (t.name === 'lora.fetch') return r?.ok
      ? (r.text || `已把 ${id} 下载到本机并识别通过`)
      : `下载 ${id} 失败：${r?.text || r?.code || '未知原因'}`;
    if (t.name === 'lora.import') return r?.ok ? (r.text || `已把 ${id} 存进风格库`) : `导入失败：${r?.text || r?.code}`;
    if (t.name === 'lora.phoneFiles') return `手机目录扫到 ${r?.files?.length ?? 0} 个权重文件${r?.reason ? ' · ' + r.reason : ''}`;
    if (t.name === 'lora.phoneImport') return r?.ok ? (r.text || `已从手机导入 ${id} 并识别通过`) : `手机导入失败：${r?.text || r?.code}`;
    if (t.name === 'media.generate') return r?.ok
      ? `已发起出图 ${r?.rid || ''} · ${r?.engineLabel || ''}` : `出图未发起：${r?.text || r?.code}`;
    if (t.name === 'media.config') return r?.configured ? '出图服务已配置' : '未配置出图服务';
    if (t.name === 'lora.annotate') return r?.ok ? (r.text || `已更新 ${id} 的风格视图`) : `备注失败：${r?.text || r?.code}`;
    if (t.name === 'lora.use') return r?.ok ? `已挂载 ${id} 到本次生成` : `挂载失败：${r?.text || r?.code}`;
    if (t.name === 'lora.clear') return `已清空当前选择（${(r?.cleared || []).length} 个），旧风格不会残留`;
    if (t.name === 'lora.erase') return `已彻底擦除 ${id} 的选择与本地文件`;
    if (t.name === 'lora.find') return `搜到 ${r?.items?.length ?? 0} 个候选（仅列候选，未下载）`;
    if (t.name === 'lora.probe') return `公开源探测：${(r?.sources || []).filter(s => s.available).length}/${(r?.sources || []).length} 可达`;
    if (t.name === 'lora.env') return r?.summary || '环境自检完成';
    if (t.name === 'lora.engine') {
      const es = r?.engines || [];
      const av = es.filter(e => e.available);
      return av.length
        ? `出图引擎：${av.map(e => e.label + (e.loras ? '（支持 LoRA）' : '（仅基础图）')).join(' / ')}；未就绪 ${es.length - av.length} 个`
        : '没有可用出图引擎：未注入 FAL_KEY、没探测到本机 sd-server、也没有通用端点';
    }
    return `${t.desc}${id ? ' · ' + id : ''}`;
  }

  /** 所有通路共用：返回的一定是「真做完」的结果，不是提交回执。 */
  async function call(name, rawArgs = {}) {
    const t = BY_NAME.get(String(name || ''));
    if (!t) return { ok: false, error: 'unknown tool', available: TOOLS.map(x => x.name) };
    const args = parseArgs(rawArgs);
    const q = new URLSearchParams();
    // clear / probe 不需要额外参数；其余按工具声明传。
    for (const [k, v] of Object.entries(args)) {
      if (v == null) continue;
      q.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    if (t.name === 'lora.clear') q.set('clear', '1');
    let result;
    try { result = await invoke(t.route, q); }
    catch (e) { result = { ok: false, error: String(e?.message ?? e) }; }
    if (result == null) result = { ok: false, error: 'route unavailable' };
    const summary = oneLine(t, args, result);
    const frame = broadcast('ai.tool', {
      tool: t.name, args, summary, ok: result?.ok !== false,
      // 给页面的精简结果：识别率、视图、选择，够渲染一行中文 + 卡片状态。
      result: {
        ok: result?.ok !== false, id: result?.id ?? args.id ?? null,
        recognition: result?.row?.recognition ?? result?.recognition ?? null,
        view: result?.view ?? result?.row?.view ?? null,
        ids: result?.ids ?? null, scales: result?.scales ?? null,
        cleared: result?.cleared ?? null, text: result?.text ?? null,
      },
    });
    return { ok: result?.ok !== false, tool: t.name, result, summary, seq: frame.seq };
  }

  /** 文件队列：AI 写一条 JSON，250ms 内真执行完再把结果写回。 */
  async function tick() {
    const dir = queueDir(), doneDir = join(dir, 'done');
    if (disposed || !existsSync(dir)) return;
    let files;
    try { files = readdirSync(dir).filter(f => f.endsWith('.json')).sort().slice(0, 8); }
    catch { return; }
    for (const f of files) {
      const p = join(dir, f);
      try {
        const job = JSON.parse(readFileSync(p, 'utf8'));
        const out = await call(job?.tool ?? job?.name, job?.args ?? {});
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
        hostCtx.on('fork/lora-ai/call', payload => call(payload?.tool, payload?.args));
      }
    } catch { registration = 'http+file-queue'; }
    return registration;
  }
  function installSkill() {
    try {
      const dir = join(dshHome(), 'skills', 'yuanbao-lora');
      mkdirSync(dir, { recursive: true });
      mkdirSync(join(dir, 'queue'), { recursive: true });
      if (existsSync(SKILL_SRC)) writeFileSync(join(dir, 'SKILL.md'), readFileSync(SKILL_SRC));
      writeFileSync(join(dir, 'tools.json'), JSON.stringify(schema(), null, 2));
      writeFileSync(join(dir, 'README.txt'), [
        'yuanbao-lora · AI 端风格库专属工具（二创内置，不是插件）',
        '调用方式见 SKILL.md；工具清单见 tools.json；',
        '把一条 JSON 指令写进 queue/*.json，250ms 内真执行完，结果在 queue/done/*.result.json。',
        '用户端实时同步：/dsh-go/fork/lora/api/events（SSE）。',
      ].join('\n'));
      skillInstalled = true;
    } catch { skillInstalled = false; }
    return skillInstalled;
  }
  // tick 是 async，串行化避免同一条队列文件被两个 tick 同时取走。
  let ticking = false;
  const timer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try { await tick(); } finally { ticking = false; }
  }, 250);
  if (typeof timer?.unref === 'function') timer.unref();
  return { TOOLS, schema, status, call, register, installSkill, tick, broadcast,
    recent: () => recent.slice(-24),
    dispose() { disposed = true; clearInterval(timer); } };
}
