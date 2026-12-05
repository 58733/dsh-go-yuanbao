export function words(locale) {
  const zh = !String(locale || '').toLowerCase().startsWith('en')
  return zh ? {
    envOk: '存储由环境绑定提供（BUCKET / DL / QUOTA），App 内无需填写',
    appOwned: '云端状态由 App 原生页管理；这里只读汇总，不新增配置入口',
    title: '云端',
    hint: '分享链接、会话备份、创意工坊都是 DSH Go 官方已有功能。这里只把它们收在一页，不造第二套存储。',
    btnLinks: '分享链接', btnBackup: '会话备份', btnWorkshop: '创意工坊',
    btnExplain: '说明给 AI', refresh: '刷新',
    explain: '请说明这台主机当前的云端能力：端到端加密分享链接、会话备份、创意工坊分别在哪里、存什么、凭据由谁提供。不要让我填 endpoint、bucket 或 S3 密钥；如果某项没配置就如实说没配置。',
    rows: [
      { title: '分享链接', subtitle: '端到端加密 · share_hosted/*', icon: 'link', trailing: '官方' },
      { title: '会话备份', subtitle: 'session_backup_state', icon: 'archive', trailing: '官方' },
      { title: '创意工坊', subtitle: 'services/share-worker', icon: 'cloud', trailing: '官方' },
      { title: '模型渠道密钥', subtitle: 'secure storage · 只写不回显', icon: 'settings', trailing: '官方' },
    ],
    note: '官方记忆是手机本地 SQLite，设计稿明确「没有云端记忆服务、向量库」。若你要的是云端长期记忆，需要单独确认，这里不擅自造。',
  } : {
    envOk: 'Storage comes from Worker env bindings (BUCKET / DL / QUOTA); nothing is typed in the App',
    appOwned: 'Cloud state is owned by the App\'s own pages; this panel is read-only and adds no config entry',
    title: 'Cloud',
    hint: 'Hosted links, session backup and workshop already exist in DSH Go. This page only groups them; it creates no second store.',
    btnLinks: 'Share links', btnBackup: 'Session backup', btnWorkshop: 'Workshop',
    btnExplain: 'Explain to AI', refresh: 'Refresh',
    explain: 'Explain this host\'s cloud capabilities: E2E encrypted share links, session backup and workshop — where each lives, what it stores, who supplies credentials. Do not ask me for an endpoint, bucket or S3 key; say honestly if something is not configured.',
    rows: [
      { title: 'Share links', subtitle: 'E2E encrypted · share_hosted/*', icon: 'link', trailing: 'built-in' },
      { title: 'Session backup', subtitle: 'session_backup_state', icon: 'archive', trailing: 'built-in' },
      { title: 'Workshop', subtitle: 'services/share-worker', icon: 'cloud', trailing: 'built-in' },
      { title: 'Provider keys', subtitle: 'secure storage · write-only', icon: 'settings', trailing: 'built-in' },
    ],
    note: 'Official memory is a local SQLite on the phone; the design doc states there is no cloud memory service or vector store. A cloud long-term memory would need separate confirmation.',
  }
}

export function cloudView(p, caps) {
  const w = words(caps?.locale)
  return {
    type: 'stack', v: 1, title: w.title,
    children: [
      { type: 'text', text: w.hint, tone: 'muted' },
      { type: 'callout', text: { $: 'data.summary' }, tone: p?.envProvided ? 'good' : 'info' },
      {
        type: 'actions',
        items: [
          { label: w.btnLinks, icon: 'link', style: 'primary', action: 'openLinks' },
          { label: w.btnBackup, icon: 'archive', action: 'openBackup' },
          { label: w.btnWorkshop, icon: 'cloud', action: 'openWorkshop' },
          { label: w.btnExplain, icon: 'info', action: 'explain' },
        ],
      },
      { type: 'list', items: w.rows },
      {
        type: 'keyValue',
        items: [
          { label: 'local snapshots', value: { $: 'data.files' } },
          { label: 'probed', value: { $: 'data.probed' } },
        ],
      },
      { type: 'callout', text: w.note, tone: 'warn' },
    ],
  }
}
