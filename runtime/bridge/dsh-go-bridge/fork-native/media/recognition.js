import { deflateSync } from 'node:zlib';

// 「识别率」不是 UI 上编一个好看的百分比，而是真数出来的字段覆盖率。
// 分两部分，绝不混在一起充数：
//   weight  = 从 .safetensors / GGUF 头里真正读出来的字段（离线、可复算）
//   meta    = 目录 / 平台标注的字段（基座、触发词、许可）——不算「识别」
// 识别不出就 ok:false + 逐项 unknown，调用方必须可见降级，不许静默当可用。

/** 权重头里能真读的字段。每项都给「读到了什么」，不写死默认值。 */
export function weightFields(info) {
  const f = [
    { key: 'format',     label: '文件格式',   value: info?.format,                    ok: !!info?.format && info.format !== 'unknown' },
    { key: 'bytes',      label: '文件体量',   value: info?.bytes,                     ok: Number.isFinite(info?.bytes) && info.bytes > 4096 },
    { key: 'loraAB',     label: '低秩 A/B 张量', value: info?.downCount != null ? `${info.downCount} 组 A / ${info.upCount} 组 B` : null,
      ok: (info?.downCount ?? 0) > 0 && (info?.upCount ?? 0) > 0 },
    { key: 'rank',       label: 'rank',      value: info?.rank,                      ok: Number.isFinite(info?.rank) && info.rank >= 1 && info.rank <= 256 },
    { key: 'alpha',      label: 'alpha',     value: info?.alpha,                     ok: info?.alpha != null },
    { key: 'tensorCount',label: '张量总数',   value: info?.tensorCount,               ok: Number.isFinite(info?.tensorCount) && info.tensorCount > 0 },
    { key: 'targets',    label: '作用模块',   value: info?.targets?.slice?.(0, 6)?.join(' / ') || null,
      ok: (info?.targets?.length ?? 0) > 0 },
    { key: 'baseHint',   label: '基座线索',   value: info?.baseHint,                  ok: !!info?.baseHint },
    { key: 'trigger',    label: '权重内触发词', value: info?.trigger,                  ok: !!info?.trigger },
  ];
  return f;
}

/** 外部标注字段：列出来只是让用户知道「这项不是从权重读出来的」。 */
export function metaFields(row = {}) {
  return [
    { key: 'catalogBase', label: '目录登记基座', value: row.base ?? null,        ok: !!row.base && row.base !== 'unknown' },
    { key: 'catalogTrigger', label: '目录/平台触发词', value: row.trigger ?? null, ok: !!row.trigger },
    { key: 'license',     label: '许可依据',     value: row.license ?? null,      ok: !!row.license },
    { key: 'licenseSource', label: '许可来源',   value: row.licenseSource ?? null, ok: !!row.licenseSource },
    { key: 'sha256',      label: '文件 SHA256',  value: row.sha256 ? row.sha256.slice(0, 16) + '…' : null, ok: !!row.sha256 },
  ];
}

/** 真识别率：返回 0–1 的覆盖率、逐字段明细、明确哪些是未知。 */
export function recognitionOf(info, row = {}) {
  if (!info?.ok) {
    return {
      ok: false, confidence: 0, grade: 'failed',
      reason: info?.reason ?? '识别器未返回结果',
      weight: { known: 0, total: weightFields({}).length, fields: weightFields(info) },
      meta: { known: 0, total: metaFields({}).length, fields: metaFields(row) },
      unknown: weightFields(info).filter(f => !f.ok).map(f => f.label),
      method: 'safetensors-header / gguf-magic · 纯 Node 离线读取',
      note: '识别失败一律可见降级，不静默当可用、不编造百分比',
    };
  }
  const w = weightFields(info), m = metaFields(row);
  const wk = w.filter(f => f.ok).length, mk = m.filter(f => f.ok).length;
  // 权重识别占 80%，外部标注占 20%；外部标注再全也不能把识别率抬成满分。
  const confidence = +(0.8 * wk / w.length + 0.2 * mk / m.length).toFixed(3);
  const grade = confidence >= 0.9 ? 'excellent' : confidence >= 0.75 ? 'good'
    : confidence >= 0.55 ? 'partial' : 'low';
  return {
    ok: true, confidence, grade,
    wLabel: `${wk}/${w.length} 项权重字段`, mLabel: `${mk}/${m.length} 项标注字段`,
    weight: { known: wk, total: w.length, fields: w },
    meta: { known: mk, total: m.length, fields: m },
    unknown: w.filter(f => !f.ok).map(f => f.label),
    method: 'safetensors-header / gguf-magic · 纯 Node 离线读取',
    note: '触发词与精确基座版本无法从权重可靠反推，只作外部标注；未读到的字段明确列在 unknown',
  };
}

// ---------------- 风格视图图片的真识别 ----------------
// AI 备注 / 上传的图必须真是图片：magic bytes + 尺寸解析。
// 错误页、HTML、空文件、伪装后缀一律拒绝，绝不往卡片上挂一张坏图。
function pngSize(b) {
  if (b.length < 24 || b.toString('ascii', 1, 4) !== 'PNG') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
function gifSize(b) {
  if (b.length < 10 || b.toString('ascii', 0, 3) !== 'GIF') return null;
  return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
}
function webpSize(b) {
  if (b.length < 30 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = b.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (chunk === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') {
    const v = b.readUInt32LE(21);
    return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 };
  }
  return { w: null, h: null };
}
function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) { o++; continue; }
    const marker = b[o + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
    const len = b.readUInt16BE(o + 2);
    if (len < 2) break;
    if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
      return { h: b.readUInt16BE(o + 5), w: b.readUInt16BE(o + 7) };
    }
    o += 2 + len;
  }
  return { w: null, h: null };
}
/** 返回 {ok, mime, w, h, bytes}；不 ok 时给明原因。 */
export function identifyImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    return { ok: false, reason: '不是图片：文件为空或过小' };
  }
  const head = buf.subarray(0, 12).toString('utf8');
  if (/^\s*(<!doctype|<html|<error|\{)/i.test(head)) {
    return { ok: false, reason: '不是图片：看起来是 HTML / JSON 错误页' };
  }
  let r = null, mime = null;
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') { r = pngSize(buf); mime = 'image/png'; }
  else if (buf[0] === 0xff && buf[1] === 0xd8) { r = jpegSize(buf); mime = 'image/jpeg'; }
  else if (buf.toString('ascii', 0, 3) === 'GIF') { r = gifSize(buf); mime = 'image/gif'; }
  else if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') { r = webpSize(buf); mime = 'image/webp'; }
  if (!r) return { ok: false, reason: '不是受支持的图片（只认 PNG / JPEG / WebP / GIF 真实字节）' };
  if (!Number.isFinite(r.w) || !Number.isFinite(r.h) || r.w < 1 || r.h < 1 || r.w > 8192 || r.h > 8192) {
    return { ok: false, reason: '图片尺寸解析异常，拒绝挂载坏图' };
  }
  if (buf.length > 8 * 1024 * 1024) return { ok: false, reason: '风格视图超过 8 MiB，拒绝拖慢页面' };
  return { ok: true, mime, w: r.w, h: r.h, bytes: buf.length,
    note: 'magic bytes + 尺寸解析通过；这是真识别，不是按后缀名放行' };
}

/** 造一张最小合法 PNG，供冒烟测试与「AI 先生成示例图」的本地兜底。 */
export function makeSamplePng(w = 8, h = 8) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0; // filter none
  const chunk = (type, data) => {
    const b = Buffer.alloc(8 + data.length + 4);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'ascii');
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}
