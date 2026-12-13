// Desktop / web half: one ambient row above the composer showing the active
// Antigravity account's remaining quota, expandable into the details panel.
//
// It renders inside the host conversation UI, so it must keep the host's theme
// (--dsw-alias-* tokens) and never draw outside its own slot.
//
// Data comes from dsh-agy-link's own authenticated route, fetched same-origin
// with the page's session cookie: `GET /plugins/agy-link/status` returns
// `pool`, the same document agy-link persists as pool.json, so this half and
// the dsh-go half read one source. No new host route, no token handling here.
//
// `__test__` exports the pure view-model helpers so node --test can check them
// without a browser or React.
window.__ModuleLoader__.load({
  id: 'dsh-agy-usage',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const STATUS_PATH = '/plugins/agy-link/status'
    const REFRESH_PATH = '/plugins/agy-link/pool/refresh-quota'
    const POLL_MS = 60 * 1000
    const TICK_MS = 30 * 1000
    const TIMEOUT_MS = 8 * 1000
    // agy-link polls the quota backend once an hour by default
    // (quotaPollIntervalMs), so a snapshot an hour old is normal, not stale.
    const STALE_MS = 2 * 60 * 60 * 1000
    // DS Bot renders its own composer and never mounts conversation.composer.dock
    // (DSH's own usage row is missing there too), so the row lives in the
    // full-width zone above the composer instead.
    const CHIP_WARN = 0.2
    const CHIP_LOW = 0.1

    // ---------------------------------------------------------------- helpers

    function fraction(value) {
      return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null
    }

    function isoString(value) {
      return typeof value === 'string' && value.trim() !== '' ? value : null
    }

    function finiteNumber(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    }

    function pickQuota(account) {
      const quotas = account && typeof account === 'object' && account.quotas && typeof account.quotas === 'object'
        ? account.quotas
        : null
      if (!quotas) return null
      return quotas.google ?? quotas.argon ?? quotas.anthropic ?? quotas.openai ?? null
    }

    /**
     * Normalize the pool document from agy-link's status route (or pool.json).
     * Tolerates the shapes agy-link has shipped: quotas per family, and a single
     * flat quota object.
     */
    function normalizeStatus(payload, now = Date.now()) {
      const pool = payload && typeof payload === 'object' && payload.pool && typeof payload.pool === 'object'
        ? payload.pool
        : payload
      if (!pool || typeof pool !== 'object' || Array.isArray(pool)) return null
      const raw = Array.isArray(pool.accounts) ? pool.accounts : []
      const accounts = raw
        .filter((account) => account !== null && typeof account === 'object' && account.enabled !== false)
        .map((account) => {
          const quota = pickQuota(account) ?? (typeof account.remainingFraction === 'number' ? account : null)
          return {
            id: typeof account.id === 'string' ? account.id : String(account.id ?? ''),
            alias: typeof account.alias === 'string' && account.alias.trim() !== ''
              ? account.alias
              : (typeof account.email === 'string' && account.email.trim() !== '' ? account.email : String(account.id ?? '')),
            plan: typeof account.planTier === 'string' ? account.planTier : 'unknown',
            fiveLeft: fraction(quota?.remainingFraction),
            weekLeft: fraction(quota?.weeklyFraction),
            fiveReset: isoString(quota?.resetTime),
            weekReset: isoString(quota?.weeklyResetTime),
            quotaAt: finiteNumber(quota?.updatedAt),
          }
        })
      if (accounts.length === 0) return null
      const activeIds = (pool.activeAccountIds && typeof pool.activeAccountIds === 'object') ? pool.activeAccountIds : {}
      const activeId = activeIds.google ?? activeIds.argon ?? pool.lastActiveAccountId ?? pool.primaryAccountId ?? accounts[0].id
      const active = accounts.find((account) => account.id === activeId) ?? accounts[0]
      const updatedAt = accounts.reduce(
        (latest, account) => (account.quotaAt !== null && (latest === null || account.quotaAt > latest) ? account.quotaAt : latest),
        null,
      )
      return { accounts, active, activeId: active.id, updatedAt, at: now }
    }

    function percent(value) {
      return value === null ? null : Math.round(value * 100)
    }

    function tone(value) {
      if (value === null) return 'idle'
      if (value <= CHIP_LOW) return 'error'
      if (value <= CHIP_WARN) return 'warn'
      return 'ok'
    }

    function pad2(value) {
      return value < 10 ? `0${value}` : String(value)
    }

    /** Short human countdown such as `2h 13m` / `13m` / `已到期`. */
    function countdown(iso, now = Date.now()) {
      if (typeof iso !== 'string' || iso === '') return null
      const at = Date.parse(iso)
      if (!Number.isFinite(at)) return null
      const ms = at - now
      if (ms <= 0) return '已到期'
      const minutes = Math.floor(ms / 60000)
      const hours = Math.floor(minutes / 60)
      const days = Math.floor(hours / 24)
      if (days > 0) return `${days}天${hours % 24}小时`
      if (hours > 0) return `${hours}小时${pad2(minutes % 60)}分`
      return `${Math.max(1, minutes)}分`
    }

    /** `HH:MM` in the reader's own timezone for a reset timestamp. */
    function clock(iso) {
      if (typeof iso !== 'string' || iso === '') return null
      const at = Date.parse(iso)
      if (!Number.isFinite(at)) return null
      const date = new Date(at)
      return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    }

    /**
     * Turn a snapshot into what the strip and the panel draw. Returning null
     * means "draw nothing": a failed read never shows a fake number.
     */
    function viewModel(snapshot, now = Date.now()) {
      if (!snapshot || !snapshot.active) return null
      const active = snapshot.active
      const chips = []
      const five = percent(active.fiveLeft)
      const week = percent(active.weekLeft)
      if (five !== null) chips.push({ key: 'five', label: '5h', percent: five, tone: tone(active.fiveLeft) })
      if (week !== null) chips.push({ key: 'week', label: '7d', percent: week, tone: tone(active.weekLeft) })
      if (chips.length === 0) return null
      const rows = []
      if (five !== null) {
        rows.push({ key: 'five', label: '5 小时', percent: five, frac: active.fiveLeft, reset: active.fiveReset, left: countdown(active.fiveReset, now) })
      }
      if (week !== null) {
        rows.push({ key: 'week', label: '周额度', percent: week, frac: active.weekLeft, reset: active.weekReset, left: countdown(active.weekReset, now) })
      }
      return {
        chips,
        rows,
        title: `AGY ${chips.map((chip) => `${chip.label}剩余 ${chip.percent}%`).join(' · ')}`,
        account: active.alias,
        plan: active.plan && active.plan !== 'unknown' ? active.plan : null,
        others: snapshot.accounts.length > 1 ? snapshot.accounts.length : null,
        updatedAt: snapshot.updatedAt === null ? null : snapshot.updatedAt,
        stale: snapshot.updatedAt !== null && now - snapshot.updatedAt > STALE_MS,
        clockOf: (iso) => clock(iso),
      }
    }

    // ------------------------------------------------------------------ store

    function createStore(fetchJson, postRefresh) {
      const state = {
        snapshot: null,
        error: null,
        failure: null,
        refreshing: false,
        listeners: new Set(),
        timer: null,
        ticker: null,
        inFlight: null,
        subscribers: 0,
      }

      function emit() {
        for (const listener of [...state.listeners]) listener()
      }

      function schedule() {
        if (state.subscribers === 0 || typeof setInterval !== 'function') return
        if (state.timer === null) {
          state.timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden === true) return
            void load(false)
          }, POLL_MS)
          if (state.timer && typeof state.timer.unref === 'function') state.timer.unref()
        }
        if (state.ticker === null) {
          state.ticker = setInterval(emit, TICK_MS)
          if (state.ticker && typeof state.ticker.unref === 'function') state.ticker.unref()
        }
      }

      function unschedule() {
        if (state.timer !== null) {
          clearInterval(state.timer)
          state.timer = null
        }
        if (state.ticker !== null) {
          clearInterval(state.ticker)
          state.ticker = null
        }
      }

      async function load(force) {
        if (state.inFlight !== null) return state.inFlight
        state.inFlight = (async () => {
          try {
            const payload = await fetchJson(STATUS_PATH)
            const snapshot = normalizeStatus(payload, Date.now())
            if (snapshot === null) {
              state.snapshot = null
              state.failure = payload === null ? 'agy-link 没有返回号池' : 'agy-link 号池里还没有可用账号'
            } else {
              state.snapshot = snapshot
              state.failure = null
            }
            state.error = null
          } catch (error) {
            state.error = error !== null && typeof error === 'object' && typeof error.message === 'string'
              ? error.message
              : String(error)
            // Keep the last good numbers: a failed poll means the numbers are
            // old, not that they were wrong.
          } finally {
            state.inFlight = null
            emit()
          }
          return state.snapshot
        })()
        return state.inFlight
      }

      async function refresh() {
        if (state.refreshing) return
        state.refreshing = true
        emit()
        try {
          await postRefresh(REFRESH_PATH)
          // agy-link writes the pool as its own poller finishes.
          await new Promise((resolve) => setTimeout(resolve, 1500))
          await load(true)
        } catch {
          await load(true)
        } finally {
          state.refreshing = false
          emit()
        }
      }

      function subscribe(listener) {
        state.listeners.add(listener)
        state.subscribers += 1
        schedule()
        if (state.snapshot === null && state.inFlight === null) void load(false)
        return () => {
          state.listeners.delete(listener)
          state.subscribers = Math.max(0, state.subscribers - 1)
          if (state.subscribers === 0) unschedule()
        }
      }

      return {
        subscribe,
        refresh,
        reload: () => load(true),
        get: () => ({
          snapshot: state.snapshot,
          error: state.error,
          failure: state.failure,
          refreshing: state.refreshing,
          now: Date.now(),
        }),
      }
    }

    function browserFetch(path) {
      const base = (typeof window !== 'undefined' && window.location && window.location.origin) || ''
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const timer = controller === null ? null : setTimeout(() => controller.abort(), TIMEOUT_MS)
      const init = { credentials: 'same-origin', headers: { accept: 'application/json' }, cache: 'no-store' }
      if (controller !== null) init.signal = controller.signal
      return window.fetch(base + path, init)
        .then((response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          return response.json()
        })
        .finally(() => {
          if (timer !== null) clearTimeout(timer)
        })
    }

    function browserPostRefresh(path) {
      const base = (typeof window !== 'undefined' && window.location && window.location.origin) || ''
      return window.fetch(base + path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        cache: 'no-store',
      }).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response
      })
    }

    const store = createStore(browserFetch, browserPostRefresh)

    // ------------------------------------------------------------------ styles

    const TONES = {
      ok: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      idle: 'var(--dsw-alias-state-idle-primary)',
    }

    // This zone spans the whole conversation column, but the composer card is
    // centred and capped. Mirror the card's own geometry with the variables its
    // stylesheet uses (DS Bot's composer reads the same ones), so the row lines
    // up with the input instead of stretching to the column edges.
    const wrapperStyle = {
      boxSizing: 'border-box',
      width: '100%',
      display: 'flex',
      justifyContent: 'center',
      padding: '0 var(--dsh-composer-side-clearance, 16px) 2px',
    }

    const columnStyle = {
      boxSizing: 'border-box',
      width: '100%',
      minWidth: 0,
      maxWidth: 'var(--dsh-composer-card-max-width, min(calc(100% - 16px), 912px))',
    }

    const stripStyle = {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      width: '100%',
      boxSizing: 'border-box',
      padding: '0 2px 6px',
      background: 'transparent',
      border: 'none',
      font: 'inherit',
      color: 'var(--dsw-alias-label-secondary)',
      cursor: 'pointer',
      textAlign: 'left',
    }

    const badgeStyle = {
      fontSize: 10,
      fontWeight: 600,
      letterSpacing: '0.04em',
      padding: '1px 5px',
      borderRadius: 4,
      color: 'var(--dsw-alias-label-secondary)',
      border: '1px solid var(--dsw-alias-border-l1)',
      flex: '0 0 auto',
    }

    const chipStyle = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      fontSize: 12,
      lineHeight: '16px',
      padding: '1px 7px',
      borderRadius: 999,
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-secondary)',
      whiteSpace: 'nowrap',
    }

    const numberStyle = {
      fontSize: 12,
      fontWeight: 600,
      fontVariantNumeric: 'tabular-nums',
    }

    const muteStyle = {
      fontSize: 11,
      color: 'var(--dsw-alias-label-secondary)',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    }

    const panelStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '10px 12px 12px',
      marginBottom: 6,
      borderRadius: 10,
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
      fontSize: 12,
    }

    const barTrackStyle = {
      position: 'relative',
      height: 6,
      borderRadius: 999,
      background: 'var(--dsw-alias-bg-layer-2)',
      overflow: 'hidden',
      marginTop: 4,
    }

    function barFillStyle(frac, toneKey) {
      return {
        position: 'absolute',
        inset: 0,
        width: `${Math.round(Math.min(1, Math.max(0, frac)) * 100)}%`,
        borderRadius: 999,
        background: TONES[toneKey] ?? TONES.ok,
      }
    }

    const buttonStyle = {
      font: 'inherit',
      fontSize: 12,
      padding: '3px 10px',
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
      cursor: 'pointer',
    }

    // -------------------------------------------------------------- components

    function useStore() {
      const [value, setValue] = React.useState(store.get)
      React.useEffect(() => {
        const unsubscribe = store.subscribe(() => setValue(store.get()))
        return unsubscribe
      }, [])
      return value
    }

    function QuotaRow(row) {
      return h('div', { style: { marginTop: row.first ? 0 : 10 } }, [
        h('div', {
          key: 'head',
          style: { display: 'flex', alignItems: 'baseline', gap: 8, justifyContent: 'space-between' },
        }, [
          h('span', { key: 'label', style: { color: 'var(--dsw-alias-label-secondary)' } }, row.label),
          h('span', { key: 'pct', style: { ...numberStyle, color: TONES[row.toneKey] ?? TONES.ok } }, `${row.percent}%`),
        ]),
        h('div', { key: 'track', style: barTrackStyle }, h('div', { style: barFillStyle(row.frac, row.toneKey) })),
        row.left === null ? null : h('div', {
          key: 'reset',
          style: { ...muteStyle, marginTop: 4 },
        }, `${row.left}后重置${row.clock === null ? '' : `（${row.clock}）`}`),
      ])
    }

    function AgyQuotaPanel(props) {
      const model = props.model
      const state = props.state
      const onRefresh = props.onRefresh
      const parts = [
        h('div', { key: 'title', style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } }, [
          h('span', { key: 't', style: { fontWeight: 600 } }, 'Antigravity 用量'),
          model.plan === null ? null : h('span', {
            key: 'plan',
            style: { ...muteStyle, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 999, padding: '0 6px' },
          }, model.plan),
        ]),
        h('div', { key: 'acct', style: { ...muteStyle, marginBottom: 6 } }, [
          model.account,
          model.others === null ? '' : `（共 ${model.others} 个账号）`,
        ].join('')),
      ]
      for (let index = 0; index < model.rows.length; index += 1) {
        const row = model.rows[index]
        parts.push(h(QuotaRow, {
          key: row.key,
          first: index === 0,
          label: row.label,
          percent: row.percent,
          frac: row.frac,
          toneKey: row.percent <= 10 ? 'error' : (row.percent <= 20 ? 'warn' : 'ok'),
          left: row.left,
          clock: model.clockOf(row.reset),
        }))
      }
      parts.push(h('div', {
        key: 'foot',
        style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, justifyContent: 'space-between' },
      }, [
        h('span', {
          key: 'updated',
          style: { ...muteStyle, flex: '1 1 auto', minWidth: 0 },
        }, state.failure !== null
          ? state.failure
          : `${model.updatedAt === null ? '还没读到额度时间' : `更新于 ${new Date(model.updatedAt).toLocaleTimeString()}`}${model.stale ? '（超过 2 小时未刷新）' : ''}`),
        h('button', {
          key: 'refresh',
          type: 'button',
          style: { ...buttonStyle, opacity: state.refreshing ? 0.6 : 1 },
          disabled: state.refreshing,
          onClick: (event) => {
            event.stopPropagation()
            onRefresh()
          },
        }, state.refreshing ? '刷新中…' : '刷新额度'),
      ]))
      if (state.error !== null) {
        parts.push(h('div', {
          key: 'error',
          style: { ...muteStyle, marginTop: 6, color: 'var(--dsw-alias-state-error-primary)' },
        }, state.error))
      }
      return h('div', { style: panelStyle }, parts)
    }

    function AgyQuotaStrip() {
      const state = useStore()
      const [open, setOpen] = React.useState(false)
      const model = viewModel(state.snapshot, state.now)
      if (model === null) {
        // Nothing to read yet, and a reason exists: say so quietly instead of
        // leaving the user staring at a hole that never opens.
        const reason = state.error ?? state.failure
        if (reason === null) return null
        return h('div', { 'data-dsh-agy-usage': 'strip', style: wrapperStyle },
          h('div', { style: columnStyle },
            h('div', { style: { ...stripStyle, cursor: 'default' }, title: reason }, [
              h('span', { key: 'badge', style: badgeStyle }, 'AGY'),
              h('span', { key: 'text', style: muteStyle }, state.failure ?? '额度读取失败'),
            ])))
      }
      const onRefresh = () => {
        void store.refresh()
      }
      const chips = model.chips.map((chip) => h('span', { key: chip.key, style: chipStyle }, [
        h('span', { key: 'l', style: { color: 'var(--dsw-alias-label-secondary)' } }, `${chip.label}余`),
        h('span', { key: 'v', style: { ...numberStyle, color: TONES[chip.tone] } }, `${chip.percent}%`),
      ]))
      const strip = h('button', {
        type: 'button',
        style: stripStyle,
        title: model.title,
        'aria-expanded': open,
        'aria-label': model.title,
        onClick: () => setOpen(!open),
      }, [
        h('span', { key: 'badge', style: badgeStyle }, 'AGY'),
        ...chips,
        h('span', { key: 'spacer', style: { flex: '1 1 auto' } }),
        h('span', { key: 'chevron', style: muteStyle }, open ? '收起' : '详情'),
      ])
      return h('div', { 'data-dsh-agy-usage': 'strip', style: wrapperStyle },
        h('div', { style: columnStyle }, [
          open ? h(AgyQuotaPanel, { key: 'panel', model, state, onRefresh }) : null,
          strip,
        ]))
    }

    // ------------------------------------------------------------------- apply

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'agy-quota',
          order: 16,
        }, AgyQuotaStrip))
      },
      __test__: {
        normalizeStatus,
        viewModel,
        countdown,
        clock,
        percent,
        tone,
        createStore,
        STATUS_PATH,
        REFRESH_PATH,
      },
    }
  },
})
