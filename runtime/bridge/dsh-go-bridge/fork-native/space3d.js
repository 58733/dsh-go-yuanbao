// 3D 空间（独立模块，绝不和「3D 工作台」合并）：用户给一句指令，AI 直接进空间，
// 从骨骼开始逐层搭建。不生成中间文件、不压缩转发；素材全动漫向，实拍不收录。
//
// 本轮新增（对话内实时协作）：
//  - space 绑定一个 sessionId；对话里出现「进入 3D 空间」的链接，点开即看实时搭建。
//  - 每一步推进都写进 events 环形缓冲：步骤、外部消息、撤回、修正指令，全部实时可拉。
//  - 用户在画布里发修正指令 -> hints 队列 -> 构建循环读队列重做当前层，不终止、不打断官方对话。
//  - 自动 / 手动一键切换；手动时 AI 不推进，用户自己逐层选素材。
//  - 随时退出/进入：状态在引擎侧 + 落盘历史作品，WebView 关掉再进不丢。
//  - 历史作品可转发到新对话：产出一段带作品引用的提示词，用户粘贴即用。
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// 运行树里 fork-native 被物化到 /opt/dsh-go/dsh-go-bridge/fork-native/，
// 读不到 APK 内的 Flutter asset；素材目录随运行树一起物化到 ./assets/。
// 两份同源（verify.mjs 比对 sha256），App 侧供 Dart 读，引擎侧供 JS 读。
const CATALOG = join(HERE, 'assets', 'catalog.json');
const WORKS_DIR = () => join(process.env.DSH_HOME || '/root/.dsh', 'dsh-go', 'space3d', 'works');

// 从骨骼到成片的固定层序；用户说的皮肤/眼睛/睫毛/头发只是其中几层。
export const BUILD_LAYERS = [
  ['skeleton', '骨骼'], ['skin', '皮肤'], ['eyes', '眼睛'], ['lashes', '睫毛'],
  ['brows', '眉'], ['face', '五官与表情'], ['hair', '头发与反重力假发'],
  ['cloth', '布料与服饰'], ['fiber', '光纤与发光'], ['fx', '特效与反重力件'],
  ['accessory', '饰品'], ['shader', '动漫着色'], ['pose', '动作与骨骼动画'],
  ['backdrop', '背景与场景'], ['motion', '成片与视频'],
];

let _dict = null;
function dict() {
  if (_dict) return _dict;
  const j = JSON.parse(readFileSync(CATALOG, 'utf8'));
  _dict = { d: j.dict, rows: j.rows, count: j.count };
  return _dict;
}

function expand(r) {
  const { d } = dict();
  const layer = d.layers[r[0]], base = d.bases[r[1]], q = d.qualifiers[r[2]], pal = d.palettes[r[3]], f = r[4];
  return {
    id: `${layer}-${r[1]}-${r[2]}-${r[3]}`, layer,
    layerLabel: d.layerLabels[layer]?.zh ?? layer,
    name: `${pal}·${q}·${base}`, base, qualifier: q, palette: pal,
    axes: d.layerAxes[layer] ?? [],
    params: {
      tint: pal, finish: q,
      roughness: (r[1] * 7 % 100) / 100, gloss: (base.length * 11 % 100) / 100,
      opacity: (f & 2) ? 0.62 : 1, emissive: !!(f & 1),
      gravity: (f & 4) ? 0 : 1, physics: !!(f & 8), celShaded: !!(f & 16),
      style: 'anime', realistic: false, source: 'builtin', gen: 'procedural',
    },
  };
}

export function catalogStats() {
  const { d, count } = dict();
  return {
    count, style: 'anime-first', realistic: false,
    layers: d.layers.map(id => ({ id, label: d.layerLabels[id]?.zh ?? id, bases: d.layerBaseCount[id] })),
  };
}

export function searchAssets({ layer, query, limit = 60 } = {}) {
  const { rows, d } = dict();
  const q = (query ?? '').trim(); const out = [];
  for (const r of rows) {
    if (layer && d.layers[r[0]] !== layer) continue;
    if (q) {
      const a = expand(r);
      if (!a.name.includes(q) && !a.base.includes(q) && !a.qualifier.includes(q) && !a.palette.includes(q)) continue;
      out.push(a);
    } else out.push(expand(r));
    if (out.length >= limit) break;
  }
  return out;
}

// ---------------------------------------------------------------- 事件流
const MAX_EVENTS = 400;
export function pushEvent(space, type, text, extra = {}) {
  // 容错：工具状态机等调用方可能拿到未完整初始化的空间对象，
  // 这里补齐事件缓冲，避免一条日志把整次工具操作打断。
  if (!Array.isArray(space.events)) space.events = [];
  if (!Number.isFinite(space.seq)) space.seq = 0;
  const e = { seq: space.seq++, at: Date.now(), type, text, ...extra };
  space.events.push(e);
  if (space.events.length > MAX_EVENTS) space.events.splice(0, space.events.length - MAX_EVENTS);
  return e;
}

/** 订阅官方 session/event：外部消息、撤回、轮次结束，实时镜像进空间事件流。 */
export function mirrorSessionEvent(spaces, sessionId, event) {
  const space = [...spaces.values()].find(s => s.sessionId === sessionId && !s.closed);
  if (!space) return null;
  const type = String(event?.type ?? '');
  let kind = null, text = '';
  if (type === 'user/message') {
    kind = 'user-message';
    text = String(event?.data?.text ?? event?.data?.content ?? event?.text ?? '').slice(0, 500);
  } else if (/retract|withdraw|undo|recall|delete|remove/i.test(type)) {
    kind = 'retract';
    text = `撤回 / 撤销事件：${type}`;
  } else if (type === 'turn/end') {
    kind = 'turn-end'; text = '一轮结束';
  } else if (type === 'assistant/message' || type === 'agent/message') {
    kind = 'ai-message';
    text = String(event?.data?.text ?? event?.data?.content ?? event?.text ?? '').slice(0, 500);
  }
  if (!kind) return null;
  return pushEvent(space, kind, text, { rawType: type });
}

// ---------------------------------------------------------------- 空间会话
export function createSpace({ prompt = '', host = null, sessionId = null } = {}) {
  const layers = BUILD_LAYERS.map(([id, label]) => ({ id, label, done: false, assets: [], redo: 0 }));
  const space = {
    id: `space-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    prompt, sessionId, createdAt: Date.now(),
    mode: 'auto',                 // auto | manual（用户可随时切，自己来搭）
    layers, uploads: [], externals: [], motion: null,
    hints: [],                   // 画布里发的修正指令，不终止对话
    events: [], seq: 0, closed: false,
    host, animeOnly: true,
  };
  pushEvent(space, 'start', prompt ? `指令：${prompt}` : '进入 3D 空间，从骨骼开始');
  return space;
}

/** 取当前待处理的修正指令；读走即从队列移除（构建循环据此重做当前层）。 */
export function takeHints(space) {
  const h = space.hints.slice();
  space.hints.length = 0;
  return h;
}

/** 用户在对话/画布里直接发消息：进入 AI 思路，不终止、不打断官方对话。 */
export function addHint(space, text) {
  const t = String(text ?? '').trim().slice(0, 1000);
  if (!t) return { ok: false, error: 'empty' };
  space.hints.push({ at: Date.now(), text: t });
  pushEvent(space, 'hint', t);
  return { ok: true, text: t, pending: space.hints.length };
}

export function setMode(space, mode) {
  space.mode = mode === 'manual' ? 'manual' : 'auto';
  pushEvent(space, 'mode', space.mode === 'manual' ? '已切手动：你自己来搭' : '已切自动：AI 继续推进');
  return { ok: true, mode: space.mode };
}

/** AI 在当前层选素材并推进；有修正指令时按指令重搜并重做该层。 */
export function advance(space, { layer, query, external = null, hints = null } = {}) {
  const idx = space.layers.findIndex(l => l.id === layer);
  if (idx < 0) return { ok: false, error: 'unknown-layer' };
  const all = (hints ?? takeHints(space)).map(h => h.text);
  // 「请调取下载…」「请把 N 个已存档模块…」这类是交给 AI 的侧任务，
  // 不是素材关键词：拿整段长文本去检索会让这一层 0 件素材，必须分流。
  const isDownload = t => t.startsWith('请调取下载');
  const isCombine = t => t.startsWith('请把 ') && t.includes('已存档模块');
  const assetRequests = all.filter(isDownload);
  const combineTasks = all.filter(isCombine);
  const applied = all.filter(t => !isDownload(t) && !isCombine(t));
  const effectiveQuery = applied.at(-1) || query || '';
  if (assetRequests.length) {
    space.assetRequests = space.assetRequests ?? [];
    space.assetRequests.push(...assetRequests);
    pushEvent(space, 'community', `AI 已收到 ${assetRequests.length} 条素材下载请求，由会话工具去取（不重做当前层）`);
  }
  if (combineTasks.length) {
    space.sideTasks = space.sideTasks ?? [];
    space.sideTasks.push(...combineTasks.map(text => ({ at: Date.now(), text, kind: 'combine-hint' })));
    pushEvent(space, 'combine', `AI 已收到 ${combineTasks.length} 条结合优化指令（不重做当前层）`);
  }
  const builtin = searchAssets({ layer, query: effectiveQuery, limit: 24 });
  const row = space.layers[idx];
  row.assets = builtin.slice(0, 12);
  row.done = true;
  if (applied.length) row.redo += applied.length;
  if (external) {
    const a = { ...external, layer, source: 'ai-search', params: { ...(external.params ?? {}), style: 'anime', realistic: false } };
    if (a.params.realistic !== true) { row.assets.push(a); space.externals.push(a); }
  }
  pushEvent(space, 'step', `${row.label} · ${row.assets.length} 件素材${applied.length ? ` · 按「${applied.at(-1)}」重做` : ''}`,
    { layer, redo: row.redo });
  return { ok: true, layer, label: row.label, count: row.assets.length, applied,
           assetRequests, combineTasks, next: space.layers[idx + 1]?.id ?? null };
}

/** 用户上传素材 -> 抠图 -> 入库（实拍默认拒收，动漫向保留）。 */
export function uploadAsset(space, { name, meta = {} } = {}) {
  const asset = {
    id: `user-${Date.now().toString(36)}`, layer: meta.layer ?? 'accessory',
    name: name ?? '我的素材', base: name ?? 'user', qualifier: '上传', palette: meta.palette ?? '自定义',
    axes: ['材质', '色', '摆位'],
    params: { style: 'anime', realistic: false, cutout: true, source: 'user-upload', gen: 'upload' },
  };
  space.uploads.push(asset);
  const row = space.layers.find(l => l.id === asset.layer);
  if (row) row.assets.push(asset);
  pushEvent(space, 'upload', `抠图入库：${asset.name}`);
  return { ok: true, asset };
}

export function useMotion(space, template) {
  const t = searchAssets({ layer: 'motion', query: template, limit: 1 })[0];
  space.motion = t ?? { name: template, layer: 'motion', params: { style: 'anime' } };
  pushEvent(space, 'motion', `成片模板：${space.motion.name} · App 内预览，不打包外发`);
  return { ok: true, motion: space.motion };
}

export function eventsSince(space, after = -1) {
  return { seq: space.seq, events: space.events.filter(e => e.seq > after).slice(-200),
           mode: space.mode, closed: space.closed };
}

// ---------------------------------------------------------------- 历史作品
function worksDir() {
  const d = WORKS_DIR();
  mkdirSync(d, { recursive: true });
  return d;
}

export function saveWork(space) {
  const w = {
    id: space.id, title: space.prompt || '未命名 3D 作品',
    createdAt: space.createdAt, savedAt: Date.now(), sessionId: space.sessionId,
    mode: space.mode, animeOnly: true, motion: space.motion?.name ?? null,
    layers: space.layers.map(l => ({ id: l.id, label: l.label, done: l.done, redo: l.redo,
                                    assets: l.assets.map(a => ({ id: a.id, name: a.name, base: a.base })) })),
    uploads: space.uploads.length, hints: space.hints.length,
    assetRequests: space.assetRequests ?? [], sideTasks: space.sideTasks ?? [],
    workflow: space.workflow ?? 'block', modules: space.modules ?? [],
    // 动态设定必须随作品走：转发到新对话继续生成视频 / 搭建时，
    // 头发与布料的晃动、人体材质、动作预设不会悄悄退回默认值。
    dynamics: {
      enabled: space.tools?.['u-view']?.dynamics !== false,
      motionAmp: space.tools?.['u-view']?.motionAmp ?? 60,
      action: space.tools?.['u-output']?.action ?? 'idle',
      bodyMaterial: space.bodyMaterial ?? 'porcelain',
      params: space.tools ?? {},
    },
  };
  writeFileSync(join(worksDir(), `${space.id}.json`), JSON.stringify(w, null, 2));
  pushEvent(space, 'save', `已存为历史作品：${w.title}`);
  return { ok: true, work: w };
}

export function listWorks() {
  const d = worksDir();
  const out = [];
  for (const f of readdirSync(d).filter(x => x.endsWith('.json'))) {
    try { out.push(JSON.parse(readFileSync(join(d, f), 'utf8'))); } catch { /* 跳过损坏项 */ }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

export function getWork(id) {
  const p = join(worksDir(), `${id}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

/** 转发到新对话：产出一段带作品引用的提示词，用户粘贴到新对话即可继续生成视频 / 搭建。 */
export function forwardWork(id, intent = '生成视频') {
  const w = getWork(id);
  if (!w) return { ok: false, error: 'not-found' };
  const done = w.layers.filter(l => l.done).length;
  const text = `继续用我之前的 3D 作品「${w.title}」（作品 ${w.id}，共 ${done} 层，动漫向）${intent}。`
    + `保持原有骨骼、皮肤、眼睛、睫毛、头发与布料设定，不要重画；`
    + `动态设定沿用：${w.dynamics?.enabled === false ? '静止' : `头发与布料随身体转动晃动，幅度 ${w.dynamics?.motionAmp ?? 60}%，动作 ${w.dynamics?.action ?? 'idle'}`}，`
    + `人体材质 ${w.dynamics?.bodyMaterial ?? 'porcelain'}，四层通道不要退回默认；`
    + `工作模式 ${w.workflow === 'continuous' ? '从零做到头' : '分块做'}，已存档 ${(w.modules ?? []).length} 个模块，`
    + `结合优化指令 ${(w.sideTasks ?? []).length} 条不要丢；`
    + `在 3D 空间里打开这个历史作品接着做。${w.motion ? `沿用成片模板：${w.motion}。` : ''}`
    + `如果上一轮对话中途停了，直接点「继续当前进度」加载自动快照，从断点接着做，不要重新开始。`;
  return { ok: true, workId: id, title: w.title, prompt: text, note: '粘贴到新对话即可；不改动当前对话' };
}
