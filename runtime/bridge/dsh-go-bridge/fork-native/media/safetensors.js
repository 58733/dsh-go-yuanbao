// 纯 Node 读取 LoRA 权重头部：不依赖 PyTorch / safetensors 包 / Python。
// safetensors = 8 字节小端头长度 + UTF-8 JSON 头 + 裸张量缓冲；
// GGUF adapter = 'GGUF' magic + 版本 + 张量 / KV 数量。
// 只用来「真正识别」：格式、张量名、rank、alpha、目标模块、基座线索、触发词。
// 识别不出就明确返回 ok:false + reason，绝不静默当成可用。
import { openSync, readSync, closeSync, statSync } from 'node:fs';

const MAX_HEADER = 16 * 1024 * 1024;

function readAt(fd, offset, length) {
  const b = Buffer.alloc(length);
  readSync(fd, b, 0, length, offset);
  return b;
}

function u32le(b, o = 0) { return b.readUInt32LE(o); }
function u64le(b, o = 0) { return Number(b.readBigUInt64LE(o)); }

/** 从张量键名推断低秩分解的两半、rank 与 alpha。 */
function inferFromKeys(header, buf, headerEnd) {
  const names = Object.keys(header).filter(k => k !== '__metadata__');
  const downs = names.filter(n => /(lora_down|lora_A|lora\.down|\.A\.weight)/i.test(n));
  const ups = names.filter(n => /(lora_up|lora_B|lora\.up|\.B\.weight)/i.test(n));
  const alphas = names.filter(n => /\.alpha$/i.test(n));
  const targets = new Set();
  for (const n of names) {
    const m = n.match(/(lora_unet_|lora_te_|transformer\.|text_encoder|unet|down_blocks|up_blocks|mid_block|attn|mlp|proj)/i);
    if (m) targets.add(m[1].toLowerCase().replace(/_$/, ''));
  }
  let rank = null;
  for (const n of downs) {
    const shape = header[n]?.shape;
    if (Array.isArray(shape) && shape.length >= 2) {
      const r = Math.min(...shape.filter(v => Number.isFinite(v) && v > 0));
      if (r && (!rank || r < rank)) rank = r;
    }
  }
  let alpha = null;
  for (const n of alphas) {
    const e = header[n];
    if (!e?.data_offsets) continue;
    // 标量 alpha 读不到就标未知，不猜、不写死默认值。
    alpha = alpha ?? readAlphaScalar(buf, headerEnd, e);
  }
  return {
    tensorCount: names.length,
    downCount: downs.length,
    upCount: ups.length,
    rank,
    alpha,
    targets: [...targets].slice(0, 24),
    modules: [...new Set(names.map(n => n.split('.')[0]).filter(Boolean))].slice(0, 24),
    keySamples: names.slice(0, 12),
  };
}

function readAlphaScalar(source, headerEnd, entry) {
  // source 可能是文件路径（Buffer 由调用方读入）或已打开的 fd 包装。
  try {
    const fd = typeof source === 'number' ? source : openSync(source, 'r');
    const b = readAt(fd, headerEnd + (entry.data_offsets?.[0] ?? 0), 4);
    if (typeof source !== 'number') closeSync(fd);
    const dtype = String(entry.dtype || '');
    if (dtype === 'F32') return Math.round(b.readFloatLE(0) * 100) / 100;
    if (dtype === 'F16') return Math.round(b.readUInt16LE(0) * 100) / 100;
    return b.readUInt32LE(0);
  } catch { return null; }
}

function metaOf(header) {
  const m = header.__metadata__ && typeof header.__metadata__ === 'object' ? header.__metadata__ : {};
  const pick = (...ks) => {
    for (const k of ks) if (m[k] != null && String(m[k]).trim()) return String(m[k]);
    return null;
  };
  return {
    baseHint: pick('ss_base_model_version', 'modelspec.architecture', 'base_model', 'baseModel', 'sd_version'),
    trigger: pick('trigger_word', 'ss_trigger_word', 'trigger', 'activation_text'),
    license: pick('license', 'modelspec.license', 'ss_license'),
    formatHint: pick('format', 'modelspec.implementation'),
    rawKeys: Object.keys(m).slice(0, 20),
  };
}

/** 识别 safetensors。传入文件路径，只读头部，不把整包读进内存。 */
export function identifyFile(path) {
  let fd = -1;
  try {
    const size = statSync(path).size;
    if (size < 16) return { ok: false, format: 'unknown', reason: '文件过小，不是权重文件' };
    fd = openSync(path, 'r');
    const magic = readAt(fd, 0, 4).toString('ascii');
    if (magic === 'GGUF') return identifyGguf(fd, size);
    const n = u64le(readAt(fd, 0, 8));
    if (!Number.isFinite(n) || n < 2 || n > MAX_HEADER) {
      return { ok: false, format: 'unknown', reason: '不是 safetensors：头长度异常（可能是 HTML 错误页或加密文件）' };
    }
    const raw = readAt(fd, 8, n).toString('utf8');
    let header;
    try { header = JSON.parse(raw); }
    catch { return { ok: false, format: 'unknown', reason: 'safetensors 头不是合法 JSON' }; }
    if (typeof header !== 'object' || !header) return { ok: false, format: 'unknown', reason: '头为空' };
    const headerEnd = 8 + n;
    // 把 fd 与 headerEnd 一起传下去，用于读 alpha 标量。
    const inferred = inferFromKeys(header, fd, headerEnd);
    const meta = metaOf(header);
    const looksLora = inferred.downCount > 0 && inferred.upCount > 0;
    if (!looksLora && !/lora|adapter/i.test(meta.formatHint || '')) {
      return {
        ok: false, format: 'safetensors', reason: '是权重文件，但没有低秩 A/B 张量，不是 LoRA 适配器',
        tensorCount: inferred.tensorCount, keySamples: inferred.keySamples, meta,
      };
    }
    return {
      ok: true, format: 'safetensors', bytes: size, headerEnd,
      ...inferred, ...meta,
      summary: `rank ${inferred.rank ?? '未知'} · alpha ${inferred.alpha ?? '未知'} · ${inferred.tensorCount} 张量 · ${meta.baseHint ?? '基座待校验'}`,
      note: '触发词与精确基座版本无法从权重可靠反推；标 unknown 时由目录/sidecar 提供，识别失败一律可见降级',
    };
  } catch (e) {
    return { ok: false, format: 'unknown', reason: '读取失败：' + String(e?.message ?? e) };
  } finally {
    if (fd >= 0) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

/** GGUF adapter 的轻量识别：magic / 版本 / general.type / adapter.type。 */
function identifyGguf(fd, size) {
  try {
    const head = readAt(fd, 0, Math.min(24, size));
    const ver = u32le(head, 4);
    const tensorCount = Number(head.readBigUInt64LE(8));
    const kvCount = Number(head.readBigUInt64LE(16));
    // KV 里找字符串键太重：这里只读结构，具体类型由库侧 sidecar 负责。
    return {
      ok: false, format: 'gguf', reason: 'GGUF 已识别，但 adapter/lora 类型需读 KV 元数据；本机按「待校验」处理，不静默当可用',
      ggufVersion: ver, tensorCount, kvCount, bytes: size,
      summary: `GGUF v${ver} · ${tensorCount} 张量 · ${kvCount} KV`,
    };
  } catch (e) {
    return { ok: false, format: 'gguf', reason: 'GGUF 头读取失败：' + String(e?.message ?? e) };
  }
}

/** 给冒烟测试用的最小合法 safetensors 构造器（不写盘时也能验识别逻辑）。 */
export function makeSampleHeader(rank = 8) {
  return {
    __metadata__: { format: 'pt', license: 'cc-by-4.0', trigger_word: 'ink wash' },
    'lora_unet_down_blocks_0.lora_down.weight': { dtype: 'F16', shape: [rank, 320], data_offsets: [0, rank * 320 * 2] },
    'lora_unet_down_blocks_0.lora_up.weight': { dtype: 'F16', shape: [320, rank], data_offsets: [rank * 320 * 2, rank * 320 * 4] },
    'lora_unet_down_blocks_0.alpha': { dtype: 'F32', shape: [], data_offsets: [rank * 320 * 4, rank * 320 * 4 + 4] },
  };
}
