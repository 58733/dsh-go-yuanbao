import fs from 'node:fs'
import path from 'node:path'
import { appsView, words, PACKAGES } from './view.js'

export const name = 'dshgo-fork-apps'

// The App owns installation (plugins_state + market + dshfind). We never
// pretend to install anything ourselves; we hand the agent ONE merged
// instruction, exactly as the person asked: no hunting, no one-by-one sends.
const STATUS_FILE = () =>
  path.join(process.env.DSH_HOME || path.join(process.env.HOME || '.', '.dsh'), 'dsh-go', 'fork-apps.status.json')

function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS_FILE(), 'utf8')) } catch { return null }
}

function mergedInstruction(locale) {
  const w = words(locale)
  const list = PACKAGES.map((p, i) => `${i + 1}. \`${p.name}\` — ${p.zh}`).join('\n')
  return [
    w.intro,
    '',
    list,
    '',
    w.steps,
    `1. ${w.step1}`,
    `2. ${w.step2}`,
    `3. ${w.step3}`,
    `4. ${w.step4}`,
    '',
    w.report,
    '`' + STATUS_FILE() + '`',
    '```json',
    '{"revision":1,"items":[{"name":"dshgo-fork-apps","state":"done","note":""}],"checkedAt":"<ISO-8601>"}',
    '```',
    '',
    w.rules,
  ].join('\n')
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (host) => {
    host.dshGo.panel('apps', {
      view: (_scope, caps) => appsView(readStatus(), caps),
      data: (_scope, emit, caps) => {
        const w = words(caps?.locale)
        const push = () => emit({
          revision: 1,
          ready: !!readStatus(),
          summary: readStatus()?.items?.length ? w.installed(readStatus().items.length) : w.idle,
          rows: PACKAGES.map((p) => {
            const found = readStatus()?.items?.find((x) => x.name === p.name)
            return { name: p.name, zh: p.zh, state: found?.state || 'todo', note: found?.note || '' }
          }),
        })
        push()
        // The agent writes the status file; poll politely. The bridge already
        // coalesces to <= 4 Hz, so a slow timer costs nothing.
        const timer = setInterval(push, 3000)
        return () => clearInterval(timer)
      },
      actions: {
        installAll: (_scope, event) => [
          { type: 'insert', text: mergedInstruction(event?.locale) },
          { type: 'toast', text: words(event?.locale).toast },
        ],
        refresh: () => [{ type: 'refresh' }],
        openStyle: () => [{ type: 'insert', text: '用 dshgo-fork-style 把整体界面换成：' }],
      },
    })
  })
}
