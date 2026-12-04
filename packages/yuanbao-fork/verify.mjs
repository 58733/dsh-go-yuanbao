// node packages/yuanbao-fork/verify.mjs
// Checks the fork against the OFFICIAL dshGo v1 contract. No network, no build.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const FORK = path.join(ROOT, 'packages', 'yuanbao-fork')
let fails = 0
const ok = (m) => console.log('  ok  ' + m)
const bad = (m) => { console.log('  FAIL ' + m); fails++ }
const check = (c, m) => c ? ok(m) : bad(m)

// Official icon names (docs/plugins/slots.md, 162 entries). Only names used by
// the fork are listed here; every one of them must be in the upstream table.
const ICONS = new Set(`bolt star sparkle heart flag bookmark pin bell clock alarm calendar todo note document folder search code terminal globe chart lightbulb book puzzle robot chat mail translate image camera mic link summary wrench bug travel school home play refresh archive team wallet palette coin money speaker read copy quote share edit write save paste add remove delete clear fork regenerate reply select-text qr download downloads external info warning check done success error question pending running tip list table panel sidebar menu more expand collapse file folder-open workspace storage pdf zip slides article text diff gallery audio music video video-file play-video pause stop replay generate-image generate-video diagram plugin bot agent skill model tool workflow goal plan job automation command trajectory web web-search browser history time today timezone schedule repeat reminder user account group chats mention invite announcement reaction poll notification send community forum feedback wechat qq telegram discord phone computer cloud server power restart retry theme color text-size pet featured badge favorite settings`.split(/\s+/))
const COMPONENTS = new Set('stack row text metric chart compare steps callout options confirm list keyValue progress table actions image'.split(' '))
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/
const PLACEMENTS = new Set(['session.tab', 'features', 'chat.panel', 'plugin'])

const plugins = fs.readdirSync(path.join(FORK, 'plugins')).filter((d) => fs.existsSync(path.join(FORK, 'plugins', d, 'package.json')))
console.log(`Yuanbao fork verify — ${plugins.length} plugins, root=${ROOT}\n`)

function scanView(node, where, seen) {
  if (Array.isArray(node)) { node.forEach((n, i) => scanView(n, `${where}[${i}]`, seen)); return }
  if (!node || typeof node !== 'object') return
  if (typeof node.type === 'string') {
    check(COMPONENTS.has(node.type), `${where}: component '${node.type}' is official`)
    seen.add(node.type)
  }
  for (const [k, v] of Object.entries(node)) if (k !== 'type') scanView(v, `${where}.${k}`, seen)
}

for (const dir of plugins) {
  console.log(`— ${dir}`)
  const base = path.join(FORK, 'plugins', dir)
  const pkg = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8'))
  const manifest = pkg.dshGo
  check(manifest?.v === 1, 'dshGo.v === 1')
  const size = Buffer.byteLength(JSON.stringify(manifest))
  check(size <= 16 * 1024, `dshGo <= 16 KiB (${size} B)`)
  const ids = new Set()
  const contrib = manifest?.contributes || {}
  for (const [surface, items] of Object.entries(contrib)) {
    check(Array.isArray(items), `contributes.${surface} is an array`)
    for (const it of items) {
      check(ID_RE.test(it.id || ''), `id '${it.id}' matches ^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$`)
      check(!ids.has(it.id), `id '${it.id}' unique inside the plugin`)
      ids.add(it.id)
      if (it.icon) check(ICONS.has(it.icon), `icon '${it.icon}' is an official name`)
      if (surface === 'panels') {
        check((it.placement || ['session.tab']).every((p) => PLACEMENTS.has(p)), `placement of '${it.id}' is official`)
        const t = typeof it.title === 'string' ? it.title : (it.title?.zh || it.title?.en || '')
        check([...t].length <= 16, `panel title '${t}' <= 16 chars`)
      }
    }
  }
  check((contrib.panels || []).length <= 4, 'panels <= 4 per plugin')
  check(!contrib['composer.strip'], 'no composer.strip (zero first-screen pixels)')
  check(!contrib['composer.actions'], 'no composer.actions (quoted capsule row untouched)')
  check(fs.existsSync(path.join(base, 'cordis.patch.yml')), 'cordis.patch.yml present')
  check(fs.existsSync(path.join(base, 'lib', 'index.js')), 'lib/index.js present')

  // Real module load + real view render, so a broken export cannot pass.
  try {
    const mod = await import(pathToFileURL(path.join(base, 'lib', 'index.js')).href)
    check(typeof mod.apply === 'function', 'exports apply(ctx)')
    check(mod.name === dir, `name === '${dir}'`)
    for (const f of fs.readdirSync(path.join(base, 'lib')).filter((f) => f.endsWith('.js'))) {
      await import(pathToFileURL(path.join(base, 'lib', f)).href)
    }
    const views = fs.readdirSync(path.join(base, 'lib')).filter((f) => f === 'view.js')
    for (const f of views) {
      const v = await import(pathToFileURL(path.join(base, 'lib', f)).href)
      const caps = { protocol: 1, app: '1.6.1', locale: 'zh-CN', surfaces: [], components: [] }
      const fn = v.appsView || v.styleView || v.studioView || v.cloudView
      if (fn) {
        const tree = fn(null, caps)
        const bytes = Buffer.byteLength(JSON.stringify(tree))
        check(bytes <= 32 * 1024, `view <= 32 KiB (${bytes} B)`)
        const seen = new Set(); scanView(tree, 'view', seen)
        check(seen.size > 0, `view uses ${seen.size} official component kinds`)
      }
    }
  } catch (e) { bad('module load: ' + e.message) }
}

// Brand assets (B). Every PNG must have its SVG master and a dark twin.
console.log('\n— brand assets')
const bdir = path.join(ROOT, 'app', 'assets', 'brand', 'providers')
const svgs = fs.readdirSync(bdir).filter((f) => f.endsWith('.svg'))
check(svgs.length >= 40, `${svgs.length} provider marks present`)
const missing = svgs.filter((s) => !fs.existsSync(path.join(bdir, s.replace('.svg', '.png'))) || !fs.existsSync(path.join(bdir, s.replace('.svg', '_dark.png'))))
check(missing.length === 0, 'every SVG has light + dark PNG' + (missing.length ? ` (missing ${missing.slice(0,3).join(', ')})` : ''))

// Assembly / market / docs
console.log('\n— assembly')
for (const f of ['cordis.insert.yml', 'ui.seats.example.json', 'README.md']) {
  check(fs.existsSync(path.join(FORK, 'assembly', f)), `assembly/${f}`)
}
const markets = fs.readdirSync(path.join(FORK, 'assembly', 'market')).filter((f) => f.endsWith('.json'))
check(markets.length === plugins.length, 'one market entry per plugin')
for (const f of markets) JSON.parse(fs.readFileSync(path.join(FORK, 'assembly', 'market', f), 'utf8'))
check(true, 'market JSON parses')
const seats = JSON.parse(fs.readFileSync(path.join(FORK, 'assembly', 'ui.seats.example.json'), 'utf8'))
check(Object.keys(seats).every((k) => ['version', 'plugins'].includes(k)), 'ui.seats example has no illegal top-level key')

// The three whitelisted upstream edits are checked by the shell wrapper, not
// here (git on this sparse checkout is slow); see 00_保全与差异审计.md.
console.log(`\n${fails === 0 ? 'ALL GREEN' : fails + ' FAILURE(S)'}`)
process.exit(fails ? 1 : 0)
