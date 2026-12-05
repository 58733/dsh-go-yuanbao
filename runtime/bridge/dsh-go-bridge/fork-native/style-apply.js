
// 风格统一：AI 生成完方案后，这里负责「整体套用」。
// 不是生成指示词，也不改任何官方 UI 文件；走官方 theme.json 加载器。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const DIR = () => join(process.env.DSH_HOME || '/root/.dsh', 'dsh-go');
const THEME = () => join(DIR(), 'theme.json');
/** AI 在对话里生成好的风格方案；由 systemPrompt 约定写到这个路径。 */
const PACK = () => join(DIR(), 'theme-pack.json');

export function current() {
  const p = THEME();
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : { source: 'official-default' };
}

/** 把 AI 已产出的风格方案一次性套到 palette / surfaces / typography / shapes / components。 */
export function apply(pack = {}) {
  // 不是「生成指示词」：AI 已经把方案写进 theme-pack.json，这里只负责统一套用。
  let source = 'official-default';
  if (Object.keys(pack).length === 0 && existsSync(PACK())) {
    try { pack = JSON.parse(readFileSync(PACK(), 'utf8')); source = 'ai-pack'; } catch { source = 'ai-pack-invalid'; }
  } else if (Object.keys(pack).length > 0) source = 'explicit';
  const p = THEME(); mkdirSync(dirname(p), { recursive: true });
  const theme = {
    version: 1, extends: pack.extends ?? 'default',
    palette: pack.palette ?? {}, surfaces: pack.surfaces ?? {},
    typography: pack.typography ?? {}, shapes: pack.shapes ?? {},
    components: pack.components ?? {},
    appliedAt: Date.now(), by: 'style-apply',
  };
  writeFileSync(p, JSON.stringify(theme, null, 2));
  return { ok: true, source, theme, note: '界面由 App 自己的主题加载器渲染' };
}

export function reset() {
  const p = THEME();
  if (existsSync(p)) writeFileSync(p, JSON.stringify({ source: 'official-default' }, null, 2));
  return { ok: true, note: '恢复官方默认，不动官方主题文件' };
}
