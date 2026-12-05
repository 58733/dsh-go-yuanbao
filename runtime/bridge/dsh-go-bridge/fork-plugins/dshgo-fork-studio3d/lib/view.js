export function words(locale) {
  const zh = !String(locale || '').toLowerCase().startsWith('en')
  return zh ? {
    idle: '工作台还没生成。点「打开工作台」即可。',
    done: (f) => `已生成：${f}`,
    opened: '工作台已放进工作区，指令已放进输入框',
    backdrop: '背景图已带上，指令已放进输入框',
    cleared: '已切回纯色背景',
    title: '3D 工作台',
    hint: '点生成图片 → 打开这个面板 → 打开工作台。官方没有图片深链，所以是两步，不假装一点图片就直达。',
    btnOpen: '打开工作台',
    btnGen: '让 AI 造 3D',
    refresh: '刷新',
    pick: '背景来源',
    none: '纯色背景',
    custom: '用刚生成的图片（把路径填进指令）',
    customText: '把 3D 工作台的背景换成刚生成的那张图片，并把工作台交付给我：请读取图片路径，用 dshgo-fork-studio3d 重新生成 dshgo-studio3d/index.html 后 present 给我。',
    generate3d: '请按我的描述在工作区生成 3D 内容：优先用 three.js 程序化几何写出可旋转的模型；若需要人形网格，就调用可用的 3D 生成服务把 .glb 写进 dshgo-studio3d/ 并告诉我。生成完用 present 交付，我会在 360° 预览里转着看。不要谎称生成了影视级人形。',
    limits: '工作台是工作区网页，走 App 已有的预览 WebView（真画面，不是截图）。原生面板里没有 WebGL / 拖拽组件，这部分只能在网页里做；首屏不会多出任何控件。',
    twoStep: '换背景、拖人物、360° 旋转都在工作台网页里；光影融合不做承诺。',
  } : {
    idle: 'Studio not generated yet. Tap Open studio.',
    done: (f) => `Generated: ${f}`,
    opened: 'Studio written to workspace, instruction placed in the composer',
    backdrop: 'Backdrop attached, instruction placed in the composer',
    cleared: 'Switched to a plain backdrop',
    title: '3D studio',
    hint: 'Generated picture -> this panel -> Open studio. The App has no image deep link, so it is two steps; we do not pretend one.',
    btnOpen: 'Open studio',
    btnGen: 'Ask AI for a 3D model',
    refresh: 'Refresh',
    pick: 'Backdrop source',
    none: 'Plain colour',
    custom: 'Use the picture just generated',
    customText: 'Swap the 3D studio backdrop to the picture just generated and deliver the page: read its path, regenerate dshgo-studio3d/index.html with dshgo-fork-studio3d, then present it.',
    generate3d: 'Generate 3D content in the workspace from my description: prefer three.js procedural geometry that can be orbited; if a humanoid mesh is needed, use an available 3D service to write a .glb into dshgo-studio3d/ and tell me. Then present it so I can orbit 360 degrees. Do not claim a film-grade humanoid if you did not produce one.',
    limits: 'The studio is a workspace page shown in the App\'s existing preview WebView (a real moving page, not a screenshot). Native panels have no WebGL or drag component; the home screen gains no widget.',
    twoStep: 'Backdrop swap, figure dragging and 360 degree orbit all happen inside the page. Light/shadow relighting is not promised.',
  }
}

export function studioView(last, caps) {
  const w = words(caps?.locale)
  return {
    type: 'stack', v: 1, title: w.title,
    children: [
      { type: 'text', text: w.hint, tone: 'muted' },
      { type: 'callout', text: { $: 'data.summary' }, tone: 'info' },
      {
        type: 'actions',
        items: [
          { label: w.btnOpen, icon: 'generate-image', style: 'primary', action: 'openStudio' },
          { label: w.btnGen, icon: 'robot', action: 'generate3d' },
          { label: w.refresh, icon: 'refresh', action: 'refresh' },
        ],
      },
      { type: 'options', id: 'useBackdrop', options: [
        { label: w.none, value: 'none' },
        { label: w.custom, value: 'custom' },
      ] },
      { type: 'callout', text: w.twoStep, tone: 'info' },
      { type: 'callout', text: w.limits, tone: 'warn' },
      { type: 'keyValue', items: [{ label: 'page', value: { $: 'data.file' } }] },
    ],
  }
}
