// 3D 空间：分块工作流 / 模块智能结合 / 自定义上传 / 自动进度快照。
//
// 用户要的三件事在这里统一实现：
//  1. AI 可上传任意材质、头发、成品、模块（不限内置库），按同一 schema 入库；
//  2. 分块做：做好一个模块 -> 存档 -> 清空画布做下一个 -> 全部做完点「智能结合」，
//     AI 把模块优化结合到同一个位置搭成完整模型；「从零做到头」也保留，
//     但分块是默认，避免一轮输出中断什么都没了；
//  3. 对话突然静止 / 单轮到限：进度自动落盘，不会消失；第二个对话可直接
//     「继续当前进度」，恢复加载一下就接着做。
//
// 全部落在本机 $DSH_HOME/dsh-go/space3d/ 下，不落外部链接、不压缩转发。
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pushEvent, addHint, BUILD_LAYERS } from './space3d.js';

const BASE = () => join(process.env.DSH_HOME || '/root/.dsh', 'dsh-go', 'space3d');
const DIR = {
  modules: () => join(BASE(), 'modules'),
  checkpoints: () => join(BASE(), 'checkpoints'),
};
const dir = (k) => { const d = DIR[k](); mkdirSync(d, { recursive: true }); return d; };
const safename = (s) => String(s ?? '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'anon';
const nowId = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/** 安全快照：host 是运行时对象不能 JSON 化，事件只留尾部避免文件膨胀。 */
export function snapshotOf(space) {
  return {
    id: space.id, sessionId: space.sessionId ?? null, prompt: space.prompt ?? '',
    createdAt: space.createdAt, mode: space.mode,
    workflow: space.workflow ?? 'block',
    layers: space.layers.map(l => ({ id: l.id, label: l.label, done: !!l.done,
      redo: l.redo ?? 0, assets: (l.assets ?? []).map(a => ({ ...a })) })),
    uploads: (space.uploads ?? []).map(a => ({ ...a })),
    externals: (space.externals ?? []).map(a => ({ ...a })),
    assetRequests: space.assetRequests ?? [],
    sideTasks: space.sideTasks ?? [],
    modules: space.modules ?? [],
    tools: space.tools ?? {}, bodyMaterial: space.bodyMaterial ?? 'porcelain',
    motion: space.motion ?? null,
    hints: (space.hints ?? []).map(h => ({ ...h })),
    events: (space.events ?? []).slice(-80),
    seq: space.seq ?? 0,
  };
}

/** 把快照写回一个活的 space（恢复进度，不新建一套界面）。 */
export function restoreInto(space, snap) {
  if (!snap || !Array.isArray(snap.layers)) return { ok: false, error: 'bad-snapshot' };
  const byId = new Map(snap.layers.map(l => [l.id, l]));
  space.layers = BUILD_LAYERS.map(([id, label]) => {
    const l = byId.get(id);
    return { id, label, done: !!l?.done, redo: l?.redo ?? 0, assets: l?.assets ?? [] };
  });
  space.mode = snap.mode === 'manual' ? 'manual' : 'auto';
  space.workflow = snap.workflow === 'continuous' ? 'continuous' : 'block';
  space.prompt = snap.prompt ?? space.prompt;
  space.uploads = snap.uploads ?? []; space.externals = snap.externals ?? [];
  space.assetRequests = snap.assetRequests ?? []; space.sideTasks = snap.sideTasks ?? [];
  space.modules = snap.modules ?? [];
  space.tools = snap.tools ?? {}; space.bodyMaterial = snap.bodyMaterial ?? 'porcelain';
  space.motion = snap.motion ?? null;
  space.hints = snap.hints ?? [];
  space.events = Array.isArray(space.events) ? space.events : [];
  space.seq = Math.max(space.seq ?? 0, snap.seq ?? 0);
  for (const e of snap.events ?? []) {
    space.events.push({ ...e, seq: space.seq++, restored: true });
  }
  pushEvent(space, 'resume', `已恢复上次进度 · ${space.layers.filter(l => l.done).length}/${BUILD_LAYERS.length} 层 · ${space.workflow === 'block' ? '分块' : '从零'}模式`,
    { resumedFrom: snap.id ?? null });
  return { ok: true, done: space.layers.filter(l => l.done).length, total: BUILD_LAYERS.length,
           workflow: space.workflow, modules: space.modules.length };
}

// ---------------------------------------------------------------- 自动进度快照
/** 每次写操作后调用；latest.json 永远指向最近一次活跃空间，供新对话续做。 */
export function saveCheckpoint(space, reason = 'auto', lastActiveId = null) {
  const snap = snapshotOf(space);
  const rec = { checkId: nowId('ck'), savedAt: Date.now(), reason, snapshot: snap };
  const d = dir('checkpoints');
  writeFileSync(join(d, `${safename(space.sessionId ?? 'anon')}.json`), JSON.stringify(rec));
  // 只有最近活跃空间才刷新 latest，避免多个空间互相覆盖。
  if (!lastActiveId || lastActiveId === space.id) {
    writeFileSync(join(d, 'latest.json'), JSON.stringify(rec));
  }
  return { ok: true, checkId: rec.checkId, reason, done: snap.layers.filter(l => l.done).length };
}

export function loadCheckpoint() {
  const p = join(dir('checkpoints'), 'latest.json');
  if (!existsSync(p)) return null;
  try {
    const r = JSON.parse(readFileSync(p, 'utf8'));
    return r?.snapshot ? r : null;
  } catch { return null; }
}

export function checkpointStatus() {
  const r = loadCheckpoint();
  if (!r) return { ok: true, available: false, note: '还没有进度快照' };
  return { ok: true, available: true, checkId: r.checkId, savedAt: r.savedAt, reason: r.reason,
           sessionId: r.snapshot.sessionId, prompt: r.snapshot.prompt,
           done: r.snapshot.layers.filter(l => l.done).length, total: BUILD_LAYERS.length,
           workflow: r.snapshot.workflow, modules: (r.snapshot.modules ?? []).length };
}

// ---------------------------------------------------------------- 自定义上传
export const UPLOAD_KINDS = [
  ['material', '材质'], ['hair', '头发 / 发束'], ['skin', '皮肤'], ['eyes', '眼睛'],
  ['cloth', '布料'], ['fiber', '光纤 / 发光'], ['fx', '特效'], ['accessory', '饰品'],
  ['module', '做好的模块'], ['finished', '成品模型'], ['other', '其它自定义'],
];
const LAYER_OF_KIND = {
  material: 'shader', hair: 'hair', skin: 'skin', eyes: 'eyes', cloth: 'cloth',
  fiber: 'fiber', fx: 'fx', accessory: 'accessory', module: 'accessory',
  finished: 'motion', other: 'accessory',
};

/**
 * AI / 用户自定义上传任意素材。desc 是参数化描述（不落文件、不传二进制），
 * 实拍一律拒收；成品与模块会额外登记，供智能结合使用。
 */
export function customUpload(space, { name, kind = 'other', desc = '', src = '', layer = null, tags = [] } = {}) {
  const nm = String(name ?? '').trim().slice(0, 80);
  if (!nm) return { ok: false, error: 'empty-name' };
  const k = UPLOAD_KINDS.some(x => x[0] === kind) ? kind : 'other';
  const text = String(desc ?? '').slice(0, 500);
  if (/实拍|真人照片|photoreal|realistic\s*[:=]\s*true/i.test(text)) {
    return { ok: false, error: 'realistic-rejected', note: '本项目只收动漫向素材' };
  }
  // 成品 / 模块可以带工作区内的本地文件路径；外链一律拒收（不落外部链接）。
  const path = String(src ?? '').trim().slice(0, 300);
  if (path && (/^[a-z]+:\/\//i.test(path) || path.startsWith('//') || path.startsWith('/'))) {
    return { ok: false, error: 'external-path-rejected', note: '只接受工作区内的相对路径，不落外部链接' };
  }
  const tgt = layer && BUILD_LAYERS.some(l => l[0] === layer) ? layer : LAYER_OF_KIND[k];
  const asset = {
    id: nowId('upload'), layer: tgt, name: nm, base: nm, qualifier: '自定义上传',
    palette: '自定义', axes: ['材质', '色', '摆位', '动态'],
    params: {
      style: 'anime', realistic: false, cutout: true, source: 'custom-upload',
      kind: k, desc: text, src: path || undefined,
      tags: String(tags ?? '').split(/[,，\s]+/).filter(Boolean).slice(0, 12),
    },
  };
  space.uploads = space.uploads ?? [];
  space.uploads.push(asset);
  const row = space.layers.find(l => l.id === tgt);
  if (row) { row.assets.push(asset); row.done = true; }
  if (k === 'module' || k === 'finished') {
    // 成品 / 模块必须真的落进模块库，否则「智能结合」按目录枚举时看不到它，
    // 用户上传的成品就没法参与最后的合并。
    space.modules = space.modules ?? [];
    const m = {
      id: asset.id, name: nm, kind: k, savedAt: Date.now(), imported: true,
      layers: [{ id: tgt, label: row?.label ?? tgt, assets: [asset] }],
      tools: JSON.parse(JSON.stringify(space.tools ?? {})),
      bodyMaterial: space.bodyMaterial ?? 'porcelain', motion: space.motion ?? null,
    };
    writeFileSync(join(dir('modules'), `${asset.id}.json`), JSON.stringify(m));
    space.modules.push({ id: asset.id, name: nm, kind: k, layerCount: 1, savedAt: m.savedAt, imported: true });
  }
  pushEvent(space, 'upload', `自定义上传：${nm}（${UPLOAD_KINDS.find(x => x[0] === k)[1]} → ${row?.label ?? tgt}）`,
    { kind: k, assetId: asset.id });
  return { ok: true, asset, layer: tgt, note: '按同一 schema 并入本地库，不落外部文件' };
}

// ---------------------------------------------------------------- 分块模块库
export function setWorkflow(space, mode) {
  space.workflow = mode === 'continuous' ? 'continuous' : 'block';
  pushEvent(space, 'workflow', space.workflow === 'block'
    ? '已切「分块做」：一模块一存档，全部做完再智能结合（中断不丢）'
    : '已切「从零做到头」：连续搭建，进度仍会自动快照');
  return { ok: true, workflow: space.workflow };
}

/** 把当前已搭好的层存成一个模块，然后清空画布做下一个。 */
export function saveModule(space, { name = '', kind = 'module' } = {}) {
  const doneLayers = space.layers.filter(l => l.done);
  if (!doneLayers.length) return { ok: false, error: 'nothing-to-save' };
  const id = nowId('mod');
  const mod = {
    id, name: String(name || `模块 ${(space.modules?.length ?? 0) + 1}`).slice(0, 60),
    kind, savedAt: Date.now(), workflow: 'block',
    layers: doneLayers.map(l => ({ id: l.id, label: l.label, assets: (l.assets ?? []).map(a => ({ ...a })) })),
    tools: JSON.parse(JSON.stringify(space.tools ?? {})),
    bodyMaterial: space.bodyMaterial ?? 'porcelain', motion: space.motion ?? null,
  };
  writeFileSync(join(dir('modules'), `${id}.json`), JSON.stringify(mod));
  space.modules = space.modules ?? [];
  space.modules.push({ id, name: mod.name, kind, layerCount: doneLayers.length, savedAt: mod.savedAt });
  pushEvent(space, 'module', `模块已存档：${mod.name} · ${doneLayers.length} 层（画布可清空做下一个）`, { moduleId: id });
  return { ok: true, module: { id, name: mod.name, layerCount: doneLayers.length }, total: space.modules.length };
}

/** 清空画布，但保留工具 / 人体材质 / 动态设定 / 已入库素材，不把设定也清掉。 */
export function clearForNext(space) {
  const keepEvents = (space.events ?? []).slice(-60);
  space.layers = BUILD_LAYERS.map(([id, label]) => ({ id, label, done: false, assets: [], redo: 0 }));
  space.motion = null;
  space.hints = [];            // 未消费的修正指令不串到下一块
  space.events = keepEvents;
  space.seq = Math.max(space.seq ?? 0, 0);
  pushEvent(space, 'module', '画布已清空，接着做下一个模块；已存档的模块不会丢');
  return { ok: true, modules: (space.modules ?? []).length, workflow: space.workflow ?? 'block' };
}

export function listModules() {
  const d = dir('modules');
  const out = [];
  for (const f of readdirSync(d).filter(x => x.endsWith('.json'))) {
    try {
      const m = JSON.parse(readFileSync(join(d, f), 'utf8'));
      out.push({ id: m.id, name: m.name, kind: m.kind, savedAt: m.savedAt, layerCount: m.layers.length,
                 bodyMaterial: m.bodyMaterial });
    } catch { /* 跳过损坏项 */ }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

function readModule(id) {
  const p = join(dir('modules'), `${safename(id)}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

export function deleteModule(id, space = null) {
  const p = join(dir('modules'), `${safename(id)}.json`);
  if (!existsSync(p)) return { ok: false, error: 'not-found' };
  unlinkSync(p);
  if (space?.modules) space.modules = space.modules.filter(m => m.id !== id);
  pushEventSafe(space, 'module', `已删除模块：${id}`);
  return { ok: true, id };
}
function pushEventSafe(space, type, text) {
  if (space && Array.isArray(space.events)) pushEvent(space, type, text);
}

/**
 * 智能结合：把选中的模块按层合并到「同一个位置」，重复的素材去重，
 * 工具 / 人体材质 / 动态设定取最后模块为基线，再产出一段交给 AI 的
 * 优化指令（走 sideTasks，不会被当成素材关键词把层搞成 0 件）。
 */
export function combineModules(space, ids = []) {
  const picked = (ids.length ? ids : listModules().map(m => m.id)).slice(0, 24);
  const mods = picked.map(readModule).filter(Boolean);
  if (!mods.length) return { ok: false, error: 'no-modules' };
  const seen = new Set();
  let merged = 0, seams = 0;
  for (const m of mods) {
    for (const ml of m.layers) {
      const row = space.layers.find(l => l.id === ml.id);
      if (!row) continue;
      for (const a of ml.assets ?? []) {
        if (seen.has(a.id)) { seams++; continue; }
        seen.add(a.id); row.assets.push({ ...a, fromModule: m.name }); merged++;
      }
      row.done = true;
    }
  }
  // 基线设定：以最后一个模块为准，保证四层材质 / 动态不退回默认。
  const last = mods.at(-1);
  if (last?.tools) {
    space.tools = space.tools ?? {};
    for (const [g, vals] of Object.entries(last.tools)) space.tools[g] = { ...vals };
  }
  if (last?.bodyMaterial) space.bodyMaterial = last.bodyMaterial;
  if (last?.motion) space.motion = last.motion;

  const cover = BUILD_LAYERS.filter(([id]) => space.layers.find(l => l.id === id)?.done).length;
  const prompt = [
    `请把 ${mods.length} 个已存档模块（${mods.map(m => m.name).join('、')}）优化结合成同一个位置的完整模型：`,
    `当前已合并 ${merged} 件素材、覆盖 ${cover}/${BUILD_LAYERS.length} 层，去重 ${seams} 处重复素材。`,
    '逐项用 tools/apply 优化接缝：骨骼层级对齐、四层材质通道一致性、头发与布料动态参数统一、',
    '人体材质不要每人共用一层底色、灯光与描边统一、背景只保留一个。',
    '不要重画已有层、不要清空画布、不要另生成文件；改完把每一步写进事件流让我实时看到。',
  ].join('');
  space.sideTasks = space.sideTasks ?? [];
  space.sideTasks.push({ at: Date.now(), text: prompt, kind: 'combine' });
  addHint(space, prompt); // 走 hints，但 advance 会分流成 sideTask 而非素材关键词
  pushEvent(space, 'combine', `智能结合 ${mods.length} 个模块 → ${merged} 件素材 / ${cover} 层 · AI 正在优化接缝`,
    { modules: mods.map(m => m.name), merged, seams });
  return { ok: true, modules: mods.length, merged, seams, cover, total: BUILD_LAYERS.length,
           layers: space.layers.map(l => ({ id: l.id, done: l.done, count: l.assets.length })),
           prompt, note: '优化指令已交给 AI，不重画已有层' };
}

/** 供 AI 拉取的侧任务（素材下载请求 / 结合优化指令），不污染搭建层 query。 */
export function sideTasks(space) {
  return { ok: true, tasks: space.sideTasks ?? [], modules: space.modules ?? [],
           workflow: space.workflow ?? 'block' };
}
