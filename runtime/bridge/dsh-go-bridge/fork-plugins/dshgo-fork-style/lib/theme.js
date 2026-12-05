// Natural-language style -> an OFFICIAL theme.json (schema 1).
// The App's own theme_pack.dart / theme_library.dart does all rendering. We
// never draw a widget, never touch app/lib/themes/**, never edit ui.json's
// un-wired accent keys.

export const BUILTIN_THEMES = ['mist', 'daiqing', 'dusk', 'turquoise', 'amber', 'graphite']

// Words -> a seed colour + a base built-in theme to extend. Extending a
// built-in is the official, fully wired path; accent keys in ui.json are only
// validated (not applied) in this App version, so we deliberately avoid them.
const PRESETS = [
  { id: 'ink',       words: ['水墨', '墨', '国风', '极简', '黑白', 'ink', 'minimal', 'mono'],     seed: '#2F3640', extend: 'graphite' },
  { id: 'cyber',     words: ['赛博', '霓虹', '科幻', '紫蓝', 'cyber', 'neon', 'sci-fi'],          seed: '#7A5CFF', extend: 'dusk' },
  { id: 'warm',      words: ['暖', '奶油', '橘子', '秋', 'warm', 'cream', 'amber', 'autumn'],    seed: '#D98436', extend: 'amber' },
  { id: 'ocean',     words: ['海', '青', '松石', '清爽', 'ocean', 'teal', 'turquoise'],          seed: '#2F8F8A', extend: 'turquoise' },
  { id: 'daiqing',   words: ['黛青', '蓝', '默认', 'blue', 'default', 'daiqing'],                seed: '#4B67B4', extend: 'daiqing' },
  { id: 'sakura',    words: ['樱', '粉', '少女', 'sakura', 'pink', 'rose'],                     seed: '#D9759B', extend: 'mist' },
  { id: 'forest',    words: ['森', '绿', '自然', 'forest', 'green', 'nature'],                  seed: '#3F7A55', extend: 'turquoise' },
]

const LIGHT_WORDS = ['浅色', '亮', '白天', 'light', 'bright', 'day']
const DARK_WORDS = ['深色', '暗', '夜间', 'dark', 'night', 'black']

export function slugOf(text, fallback = 'yuanbao-style') {
  const s = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return (s || fallback).slice(0, 40).replace(/-$/, '')
}

/** Returns a strict, official schema-1 theme.json object. */
export function describeToTheme(text, opts = {}) {
  const raw = String(text || '')
  const low = raw.toLowerCase()
  const hit = PRESETS.find((p) => p.words.some((w) => low.includes(w.toLowerCase())))
  const dark = DARK_WORDS.some((w) => low.includes(w)) ? true
    : LIGHT_WORDS.some((w) => low.includes(w)) ? false : null
  const hex = raw.match(/#([0-9a-f]{6})\b/i)
  const seed = hex ? `#${hex[1]}` : (hit?.seed || '#4B67B4')
  const theme = {
    schema: 1,
    id: slugOf(raw || hit?.id),
    name: raw.trim().slice(0, 120) || 'Yuanbao style',
    title: { zh: raw.trim().slice(0, 120) || '自定义风格', en: 'Custom style' },
    description: 'Generated from a natural-language style request by dshgo-fork-style.',
    tags: ['yuanbao', 'generated'],
    author: 'Yuanbao fork',
    license: 'MIT',
    source: 'https://github.com/ccch1mneyyy/dsh-Go',
    extends: hit?.extend || 'daiqing',
    palette: { seed },
  }
  // theme.json has no mode key; light/dark is the App's own setting. We hand
  // the preference to the agent as a separate instruction, not a fake field.
  if (dark !== null) theme.modeHint = dark ? 'dark' : 'light'
  return { theme, matched: hit?.id || 'default', seed, modeHint: dark === null ? null : (dark ? 'dark' : 'light'), extraKeys: opts.keepModeHint ? ['modeHint'] : [] }
}

/** Strip anything the official validator would reject, keeping only schema-1 keys. */
export function toStrictTheme(result) {
  const { theme } = result
  const out = {
    schema: 1,
    id: theme.id,
    name: theme.name,
    title: theme.title,
    description: theme.description,
    tags: theme.tags,
    author: theme.author,
    license: theme.license,
    source: theme.source,
    extends: theme.extends,
    palette: { seed: theme.palette.seed },
  }
  return out
}

export function validateTheme(t) {
  const errs = []
  if (t.schema !== 1) errs.push('schema must be 1')
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(t.id || '')) errs.push('bad id')
  if (!t.name || String(t.name).length > 120) errs.push('bad name')
  if (!/^#[0-9A-Fa-f]{6}$/.test(t.palette?.seed || '')) errs.push('bad palette.seed')
  if (!BUILTIN_THEMES.includes(t.extends)) errs.push('unknown extends')
  return errs
}
