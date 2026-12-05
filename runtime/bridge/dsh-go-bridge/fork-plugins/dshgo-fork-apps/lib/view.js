// Only the 16 official dsh_ui components are used. The App draws every pixel
// with its own renderer; nothing here is a widget.

export const PACKAGES = [
  { name: 'dshgo-fork-apps',       zh: '一键装好 / 一键运行' },
  { name: 'dshgo-fork-style',      zh: 'AI 指令动态换整体风格' },
  { name: 'dshgo-fork-studio3d',   zh: '3D 工作台：拖人物、换背景、360° 预览' },
  { name: 'dshgo-fork-cloud',      zh: '云端面板（只读，凭据由环境提供）' },
  { name: '@ccch1mneyyy/dsh-media', zh: '生图生视频（官方市场已有）' },
]

export function words(locale) {
  const zh = !String(locale || '').toLowerCase().startsWith('en')
  return zh ? {
    intro: '请一次性完成下面这批插件的安装、启用与自检，不要逐条问我、不要让我手动一个一个发：',
    steps: '要求：',
    step1: '用当前主机已有的 plugin_manager / 插件市场通道按顺序安装；已装的跳过，不要重复装。',
    step2: '逐个启用，并在 cordis.patch.yml 里保留各自的 insert 行（已追加则不要重复追加）。',
    step3: '装完跑一次自检：清单 ≤16KiB、视图 ≤32KiB、面板能从「全部功能」打开；如实报告每一项。',
    step4: '把结果写进下面的状态文件（只写这一个文件），面板会自动刷新显示。',
    report: '回报格式（严格 JSON，UTF-8）：',
    rules: '若某项装不上，写明真实原因并继续下一项，不要跳过不报、也不要谎报成功。',
    idle: '尚未安装：点一下「一键装好」，把合并指令交给 AI',
    installed: (n) => `已回报 ${n} 项状态`,
    toast: '已把合并指令放进输入框，发送即可',
    title: '一键装好',
    hint: '装完直接把运行指令交给 AI，不用逐个找、逐个发。',
    btnInstall: '一键装好',
    btnRefresh: '刷新状态',
    btnStyle: '换个风格',
    stateDone: '已装好', stateFailed: '装不上', stateTodo: '待安装',
    cloudNote: '云端存储由 Worker 环境绑定（BUCKET / DL / QUOTA）提供，App 里不需要填 endpoint、bucket 或密钥。',
  } : {
    intro: 'Install, enable and self-check this whole set in one go. Do not ask me one by one:',
    steps: 'Requirements:',
    step1: 'Use the host\'s existing plugin_manager / market channel, in order; skip what is already installed.',
    step2: 'Enable each and keep its insert line in cordis.patch.yml (do not append twice).',
    step3: 'Self-check: manifest <=16KiB, view <=32KiB, panel reachable from All features. Report each honestly.',
    step4: 'Write the result to the status file below (that one file only); the panel refreshes itself.',
    report: 'Report format (strict JSON, UTF-8):',
    rules: 'If one fails, state the real reason and continue. Never skip silently, never claim false success.',
    idle: 'Not installed yet: tap One-tap setup to hand the merged instruction to the agent',
    installed: (n) => `${n} items reported`,
    toast: 'Merged instruction placed in the composer — just send it',
    title: 'One-tap setup',
    hint: 'After install the same tap hands the agent the run instruction. No hunting, no one-by-one sends.',
    btnInstall: 'One-tap setup',
    btnRefresh: 'Refresh',
    btnStyle: 'Change style',
    stateDone: 'installed', stateFailed: 'failed', stateTodo: 'todo',
    cloudNote: 'Storage comes from Worker env bindings (BUCKET / DL / QUOTA). No endpoint, bucket or key is typed in the App.',
  }
}

const stateLabel = (s, w) => s === 'done' ? w.stateDone : s === 'failed' ? w.stateFailed : w.stateTodo
const toneOf = (s) => s === 'done' ? 'good' : s === 'failed' ? 'bad' : 'muted'

export function appsView(status, caps) {
  const w = words(caps?.locale)
  const rows = PACKAGES.map((p) => {
    const found = status?.items?.find((x) => x.name === p.name)
    const s = found?.state || 'todo'
    return {
      title: p.zh,
      subtitle: p.name,
      trailing: stateLabel(s, w),
      tone: toneOf(s),
      icon: s === 'done' ? 'check' : s === 'failed' ? 'warning' : 'download',
    }
  })
  return {
    type: 'stack',
    v: 1,
    title: w.title,
    children: [
      { type: 'text', text: w.hint, tone: 'muted' },
      {
        type: 'actions',
        items: [
          { label: w.btnInstall, icon: 'download', style: 'primary', action: 'installAll' },
          { label: w.btnRefresh, icon: 'refresh', action: 'refresh' },
          { label: w.btnStyle, icon: 'palette', action: 'openStyle' },
        ],
      },
      { type: 'callout', text: { $: 'data.summary' }, tone: 'info' },
      { type: 'list', items: rows },
      { type: 'callout', text: w.cloudNote, tone: 'info' },
      {
        type: 'keyValue',
        items: [
          { label: 'protocol', value: String(caps?.protocol ?? 1) },
          { label: 'app', value: String(caps?.app ?? '—') },
          { label: 'locale', value: String(caps?.locale ?? '—') },
        ],
      },
    ],
  }
}
