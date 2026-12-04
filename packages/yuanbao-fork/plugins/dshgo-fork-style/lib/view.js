export const PRESETS = [
  { label: '水墨极简', value: '水墨极简' },
  { label: '赛博霓虹', value: '赛博霓虹' },
  { label: '暖奶油',   value: '暖奶油' },
  { label: '海屿松石', value: '海屿松石' },
  { label: '黛青默认', value: '黛青默认' },
  { label: '樱花',     value: '樱花' },
]

export function words(locale) {
  const zh = !String(locale || '').toLowerCase().startsWith('en')
  return zh ? {
    idle: '还没生成过风格。选一个预设，或直接把风格描述发给 AI。',
    done: (m, seed) => `已生成主题（${m}，主色 ${seed}），待导入`,
    instruction: '请按官方主题包格式准备并交付这份 theme.json，我要从「外观 → 主题包」导入。',
    generated: '主题已生成，指令已放进输入框',
    needText: '先选一个预设，或在输入框写一句风格描述',
    title: '风格指令',
    hint: 'AI 会按你的描述生成官方 theme.json 主题包；界面由 App 自己的主题加载器渲染，不会重绘任何控件。',
    pick: '选一个风格',
    free: '自己描述',
    freeText: '把整体界面换成：（在这里写你的风格描述，例如「暗色 + 低饱和墨绿 + 圆角更大」）。用 dshgo-fork-style 生成官方 theme.json 主题包并交给我导入。',
    refresh: '刷新',
    note: '注意：ui.json 的 theme.accent / density / drawer 目前只校验、尚未接线；整体配色走主题包才真正生效。',
  } : {
    idle: 'No style generated yet. Pick a preset, or just describe the style to the agent.',
    done: (m, seed) => `Theme generated (${m}, seed ${seed}), awaiting import`,
    instruction: 'Prepare and deliver this theme.json as an official theme pack; I will import it from Appearance.',
    generated: 'Theme generated, instruction placed in the composer',
    needText: 'Pick a preset first, or write a style description',
    title: 'Style prompt',
    hint: 'The agent writes an official theme.json; the App renders it with its own theme loader. No widget is redrawn.',
    pick: 'Pick a style',
    free: 'Describe it',
    freeText: 'Change the whole UI to: (write your description here). Use dshgo-fork-style to produce an official theme.json and hand it to me.',
    refresh: 'Refresh',
    note: 'Note: ui.json theme.accent / density / drawer are validated but not wired in this App version. Real palette changes go through a theme pack.',
  }
}

export function styleView(last, caps) {
  const w = words(caps?.locale)
  return {
    type: 'stack', v: 1, title: w.title,
    children: [
      { type: 'text', text: w.hint, tone: 'muted' },
      { type: 'callout', text: { $: 'data.summary' }, tone: 'info' },
      {
        type: 'options',
        id: 'preset',
        options: PRESETS,
        // Tapping an option fires invoke; the plugin turns it into one merged
        // instruction. The App draws the chips itself.
      },
      {
        type: 'actions',
        items: [
          { label: w.free, icon: 'edit', style: 'primary', action: 'freeform' },
          { label: w.refresh, icon: 'refresh', action: 'refresh' },
        ],
      },
      { type: 'callout', text: w.note, tone: 'warn' },
      {
        type: 'keyValue',
        items: [
          { label: 'last', value: { $: 'data.last' } },
          { label: 'mode', value: { $: 'data.modeHint' } },
        ],
      },
    ],
  }
}
