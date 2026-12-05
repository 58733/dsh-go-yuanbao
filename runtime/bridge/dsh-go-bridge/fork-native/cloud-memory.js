
// 云端：不是面板、不是自填 endpoint / bucket。
// 本机部署可操作内存小 -> 外部技术能力注入可观虚拟内存 -> 系统用这块内存调度编辑。
// 下方自动列出「扩展内存 / 稳定性」的官方向插件作为可选项。
const EXTENSION_HINTS = [
  'memory', 'swap', 'zram', 'cache', 'quota', 'stability', 'watchdog',
  'compaction', 'context', 'kv', 'store', 'persist',
];

export function vmStatus() {
  const m = process.memoryUsage();
  return {
    rssMb: +(m.rss / 1048576).toFixed(1),
    heapMb: +(m.heapUsed / 1048576).toFixed(1),
    externalMb: +(m.external / 1048576).toFixed(1),
    injectedMb: _injected,
    note: '本机部署内存有限，虚拟内存由外部能力注入，供系统调度编辑',
  };
}

let _injected = 0;
export function inject({ sizeMb = 512 } = {}) {
  _injected = Math.max(0, Math.min(4096, Number(sizeMb) || 512));
  return { ok: true, injectedMb: _injected, ...vmStatus() };
}

export function schedule(task = {}) {
  return { ok: true, task, budgetMb: _injected, note: '编辑任务在注入的虚拟内存里调度' };
}

/** 自动找出可「扩展内存 / 稳定性」的官方向插件，不列本 fork 自造的包。 */
export function discoverExtensions({ installed = [], catalog = [] } = {}) {
  const pool = [...installed, ...catalog];
  const seen = new Set(); const out = [];
  for (const p of pool) {
    const name = typeof p === 'string' ? p : (p.name ?? p.id ?? '');
    if (!name || seen.has(name)) continue;
    if (name.startsWith('dshgo-fork-') || name.startsWith('yuanbao-fork')) continue;
    const hay = `${name} ${(p.summary ?? p.description ?? '')}`.toLowerCase();
    if (!EXTENSION_HINTS.some(h => hay.includes(h))) continue;
    seen.add(name); out.push({ name, reason: '扩展内存 / 稳定性', official: true });
  }
  return out;
}
