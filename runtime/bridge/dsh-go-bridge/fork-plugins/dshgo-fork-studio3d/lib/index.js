import { studioView, words } from './view.js'
import { materialize, presentInstruction, workspaceRoot } from './workspace.js'

export const name = 'dshgo-fork-studio3d'
let last = null

export function apply(ctx) {
  ctx.inject(['dshGo'], (host) => {
    host.dshGo.panel('studio', {
      view: (_scope, caps) => studioView(last, caps),
      data: (_scope, emit, caps) => {
        const w = words(caps?.locale)
        const push = () => emit({ summary: last ? w.done(last.file) : w.idle, file: last?.file || '' })
        push(); const t = setInterval(push, 4000)
        return () => clearInterval(t)
      },
      actions: {
        openStudio: (_scope, event) => {
          try {
            last = materialize({ backdrop: '' })
            return [
              { type: 'insert', text: presentInstruction(last, event?.locale) },
              { type: 'toast', text: words(event?.locale).opened },
              { type: 'refresh' },
            ]
          } catch (e) {
            return [{ type: 'toast', text: String(e.message) }]
          }
        },
        useBackdrop: (_scope, event) => {
          const w = words(event?.locale)
          const v = event?.value
          const raw = typeof v === 'string' ? v : String(v?.text ?? v?.value ?? v?.label ?? '')
          if (raw === 'custom') {
            // There is no text-input component in the official view format, so
            // we hand the agent one instruction instead of inventing a path.
            return [{ type: 'insert', text: w.customText }]
          }
          const backdrop = raw && raw !== 'none' ? raw.trim() : ''
          try {
            last = materialize({ backdrop })
            return [
              { type: 'insert', text: presentInstruction(last, event?.locale) },
              { type: 'toast', text: w[backdrop ? 'backdrop' : 'cleared'] },
              { type: 'refresh' },
            ]
          } catch (e) { return [{ type: 'toast', text: String(e.message) }] }
        },
        generate3d: (_scope, event) => [
          { type: 'insert', text: words(event?.locale).generate3d },
        ],
        refresh: () => [{ type: 'refresh' }],
      },
    })
  })
}

export { workspaceRoot }
