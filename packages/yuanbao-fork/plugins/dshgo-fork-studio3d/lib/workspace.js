import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TEMPLATE = path.join(HERE, '..', 'web', 'studio.html')

/** Where a workspace page must live for page_server.dart to serve it. */
export function workspaceRoot() {
  return process.env.DSH_WORKSPACE || process.env.WORKSPACE || process.cwd()
}

export function studioDir(root = workspaceRoot()) {
  return path.join(root, 'dshgo-studio3d')
}

/**
 * Materialise a self-contained WebGL page into the workspace.
 * `page_server.dart` serves it (and every sibling asset) from 127.0.0.1 with a
 * one-time token, so the App's existing WebView shows a REAL, moving page —
 * not a screenshot and not a text status.
 */
export function materialize(opts = {}) {
  const { backdrop, modelUrl, root = workspaceRoot(), title = '3D 工作台' } = opts
  let html = fs.readFileSync(TEMPLATE, 'utf8')
  const conf = {
    backdrop: backdrop || '',
    modelUrl: modelUrl || '',
    title,
    at: new Date().toISOString(),
  }
  html = html.replace('/*__YUANBAO_CONFIG__*/null', JSON.stringify(conf))
  const dir = studioDir(root)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'index.html')
  fs.writeFileSync(file, html, 'utf8')
  // The workspace page can reference the generated picture by relative path;
  // copy it next to index.html so page_server's same-folder rule applies.
  let copied = ''
  if (backdrop && /^[\/.\w\u4e00-\u9fa5\- ]+\.(png|jpe?g|webp|gif)$/i.test(backdrop)) {
    try {
      const abs = path.isAbsolute(backdrop) ? backdrop : path.join(root, backdrop)
      if (fs.existsSync(abs)) {
        const dest = path.join(dir, 'backdrop' + path.extname(abs))
        fs.copyFileSync(abs, dest)
        copied = path.basename(dest)
        html = fs.readFileSync(file, 'utf8').replace('"backdrop":"' + backdrop + '"', '"backdrop":"' + copied + '"')
        fs.writeFileSync(file, html, 'utf8')
      }
    } catch { /* keep the original path; the page will report it honestly */ }
  }
  return { file, dir, copied, conf }
}

/** Instruction handed to the agent: present the page so it opens in a WebView. */
export function presentInstruction(result, locale) {
  const zh = !String(locale || '').toLowerCase().startsWith('en')
  return zh
    ? `请用 present 把工作区网页 \`dshgo-studio3d/index.html\` 交付给我，我要在预览里打开它。${result.conf.backdrop ? `当前背景图：\`${result.conf.backdrop}\`。` : ''}工作台里可以选人物、拖着 3D 模型在画面里移动、随时换背景、按住拖动 360° 旋转。`
    : `Please present the workspace page \`dshgo-studio3d/index.html\` so it opens in the preview WebView. ${result.conf.backdrop ? `Backdrop: \`${result.conf.backdrop}\`. ` : ''}Inside: pick a figure, drag the 3D model across the picture, swap the backdrop, orbit 360 degrees.`
}
