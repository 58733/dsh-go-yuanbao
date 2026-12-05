import fs from 'node:fs'
import path from 'node:path'
import { cloudView, words } from './view.js'

export const name = 'dshgo-fork-cloud'
const DSH_HOME = () => process.env.DSH_HOME || path.join(process.env.HOME || '.', '.dsh')

// Read-only. Storage is injected by the Worker env bindings
// (BUCKET / DL / QUOTA in services/share-worker/src/env.ts); the App never
// asks for an endpoint, bucket or key, and neither do we.
function probe() {
  const home = DSH_HOME()
  const candidates = [
    path.join(home, 'dsh-go', 'hosted-links.json'),
    path.join(home, 'dsh-go', 'session-backup.json'),
    path.join(home, 'dsh-go', 'workshop.json'),
  ]
  const found = candidates.filter((p) => { try { return fs.statSync(p).isFile() } catch { return false } })
  const envProvided = !!(process.env.DSH_CLOUD_BUCKET || process.env.CF_R2_BUCKET || process.env.WORKER_BUCKET)
  return { found: found.length, envProvided, probed: candidates.length }
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (host) => {
    host.dshGo.panel('cloud', {
      view: (_scope, caps) => cloudView(probe(), caps),
      data: (_scope, emit, caps) => {
        const w = words(caps?.locale)
        const push = () => {
          const p = probe()
          emit({ summary: p.envProvided ? w.envOk : w.appOwned, files: String(p.found), probed: String(p.probed) })
        }
        push(); const t = setInterval(push, 5000)
        return () => clearInterval(t)
      },
      actions: {
        openLinks: () => [{ type: 'open', page: 'share-profile' }],
        openBackup: () => [{ type: 'open', page: 'remote' }],
        openWorkshop: () => [{ type: 'open', page: 'plugins' }],
        explain: (_scope, event) => [{ type: 'insert', text: words(event?.locale).explain }],
        refresh: () => [{ type: 'refresh' }],
      },
    })
  })
}
