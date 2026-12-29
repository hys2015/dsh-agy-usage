// Host half: exposes `/quota` slash commands and feeds the DSH Go strip/panel
// from dsh-agy-link's persisted pool. No mandatory DSH service dependency: the
// quota cache is a file under the DSH home, and `commands` / `dshGo` are
// injected optionally so this works on 0.2.x, 0.3.x and inside dsh-go alike.
import { createAgyUsage } from './agy-usage.js'
import { createQuotaCommand, triggerAgyLinkRefresh } from './command.js'
import { panelView, PANEL_ID, STRIP_ID } from './view.js'
import { stripText } from './format.js'

export const name = 'dsh-agy-usage'
export const inject = []

const POLL_MS = 60_000
const MAX_AGE_MS = 55_000

export function apply(ctx) {
  const usage = createAgyUsage(ctx)
  let notifyPanel = null
  let commandsRef = null

  // One eager read per activation: warms the panel and leaves a diagnostic
  // snapshot in $DSH_HOME/agy-usage/last.json even where dsh-go is absent.
  // A failed first attempt (agy-link still booting) backs off and retries once
  // data exists, then stops.
  ctx.effect(() => {
    let timer = null
    let delay = 0
    const attempt = () => {
      timer = setTimeout(() => {
        usage.read({ force: true }).catch(() => {
          delay = Math.min(60_000, Math.max(2_000, delay * 2))
          attempt()
        })
      }, delay)
      if (typeof timer.unref === 'function') timer.unref()
    }
    attempt()
    return () => {
      if (timer !== null) clearTimeout(timer)
    }
  }, 'dsh-agy-usage: initial read')

  ctx.inject(['dshGo'], (go) => {
    const dshGo = go.dshGo
    if (!dshGo || typeof dshGo.panel !== 'function') return

    let panelSeenAt = 0

    const refreshPanel = () => {
      if (typeof dshGo.refresh !== 'function') return
      if (Date.now() - panelSeenAt > 5 * 60_000) return
      try {
        dshGo.refresh(PANEL_ID)
      } catch {
        // Older bridges: the next explicit open refetches anyway.
      }
    }

    go.effect(() => {
      notifyPanel = refreshPanel
      return () => {
        if (notifyPanel === refreshPanel) notifyPanel = null
      }
    }, 'dsh-agy-usage: panel notifier')

    go.effect(() => {
      const timer = setInterval(() => {
        void usage.read({ maxAgeMs: MAX_AGE_MS }).then(refreshPanel).catch(() => {})
      }, POLL_MS)
      return () => clearInterval(timer)
    }, 'dsh-agy-usage: panel poll')

    if (typeof dshGo.strip === 'function') {
      dshGo.strip(STRIP_ID, (scope, emit, caps) => {
        let stopped = false
        const write = async () => {
          try {
            const snapshot = await usage.read({ maxAgeMs: MAX_AGE_MS })
            if (!stopped) emit({ text: stripText(snapshot, caps?.locale) })
          } catch {
            // Collapse the strip rather than show a number we do not have.
            if (!stopped) emit({ text: '' })
          }
        }
        void write()
        const timer = setInterval(() => {
          void write()
        }, POLL_MS)
        return () => {
          stopped = true
          clearInterval(timer)
        }
      })
    }

    dshGo.panel(PANEL_ID, {
      view: (scope, caps) => {
        panelSeenAt = Date.now()
        return panelView(usage.snapshot, caps, usage.error)
      },
      actions: {
        refresh: () => ({
          pending: { label: '刷新额度', timeoutMs: 60_000 },
          result: async () => {
            let active = false
            try {
              ;({ active } = await usage.refreshQuota({
                triggerRefresh: () => triggerAgyLinkRefresh(commandsRef, {
                  agent: undefined,
                  rawInput: ' refresh-quota',
                  attachments: [],
                  signal: AbortSignal.timeout(45_000),
                }),
              }))
            } catch {
              return { toast: '读取额度失败，稍后再试' }
            }
            if (typeof dshGo.refresh === 'function') {
              try {
                dshGo.refresh(PANEL_ID)
              } catch {
                // The App will refetch on its own next open.
              }
            }
            return { toast: active ? '额度已刷新' : '已读取最新缓存' }
          },
        }),
      },
    })
  })

  ctx.inject(['commands'], (scoped) => {
    const commands = scoped?.commands
    if (!commands || typeof commands.register !== 'function') return
    scoped.effect(() => {
      const active = new Set()
      commandsRef = commands
      const base = createQuotaCommand({
        usage,
        commands,
        onSnapshot: () => {
          notifyPanel?.()
        },
      })
      const handler = (invocation) => {
        const operation = Promise.resolve(base.handler(invocation))
        active.add(operation)
        const retire = () => { active.delete(operation) }
        void operation.then(retire, retire)
        return operation
      }
      const dispose = commands.register({ ...base, handler })
      return async () => {
        if (commandsRef === commands) commandsRef = null
        try {
          if (typeof dispose === 'function') dispose()
        } catch {
          // Already unregistered.
        }
        await Promise.allSettled(active)
      }
    }, 'dsh-agy-usage: /quota command')
  })
}
