// Exercises the desktop/web client half without a browser: the file is a
// ModuleLoader registration, so the test evaluates it against a stub loader and
// drives the exported pure helpers plus the store.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** Evaluate client.js against a stub ModuleLoader and return its module object. */
function loadClient() {
  let loaded = null
  const context = {
    window: { __ModuleLoader__: { load: (definition) => { loaded = definition } } },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Promise,
    AbortController,
  }
  vm.runInNewContext(source, context, { filename: 'client.js' })
  assert.ok(loaded !== null, 'client.js must register itself with the ModuleLoader')
  const react = {
    createElement: () => null,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
  }
  const module = loaded.factory((name) => {
    if (name === 'react') return react
    throw new Error(`unexpected module: ${name}`)
  })
  return { loaded, module, context }
}

/** The real shape of dsh-agy-link's /plugins/agy-link/status response. */
function statusPayload(overrides = {}) {
  return {
    pool: {
      accounts: [
        {
          id: 'acc_primary',
          alias: 'Primary account (system sign-in)',
          planTier: 'pro',
          enabled: true,
          quotas: {
            google: {
              remainingFraction: 0.9994997978210449,
              weeklyFraction: 0.2440325766801834,
              resetTime: '2026-12-13T11:10:27Z',
              weeklyResetTime: '2026-12-13T13:09:39Z',
              updatedAt: 1797143417678,
            },
          },
        },
        {
          id: 'acc_second',
          alias: 'work@example.com',
          planTier: 'free',
          enabled: false,
          quotas: { google: { remainingFraction: 0.5 } },
        },
      ],
      activeAccountIds: { google: 'acc_primary' },
      ...overrides,
    },
  }
}

test('the client registers itself under the package name', () => {
  const { loaded } = loadClient()
  assert.equal(loaded.id, 'dsh-agy-usage')
  assert.equal(typeof loaded.factory, 'function')
})

test('apply injects the composer\'s own dock slot with a stable id', () => {
  const { module } = loadClient()
  assert.deepEqual([...module.inject], ['slots'])
  const injected = []
  const registered = []
  const ctx = {
    slots: {
      inject(key, callback) {
        injected.push(key)
        return callback()
      },
      register(options, component) {
        registered.push({ options, component })
        return () => {}
      },
    },
  }
  module.apply(ctx)
  assert.deepEqual(injected, ['conversation.composer.dock'])
  assert.equal(registered.length, 1)
  assert.equal(registered[0].options.name, 'conversation.composer.dock')
  assert.equal(registered[0].options.id, 'agy-quota')
  assert.equal(registered[0].options.order, 5)
  assert.equal(typeof registered[0].component, 'function')
})

test('normalizeStatus reads the live status payload and picks the active account', () => {
  const { module } = loadClient()
  const snapshot = module.__test__.normalizeStatus(statusPayload(), 1000)
  assert.ok(snapshot !== null)
  assert.equal(snapshot.accounts.length, 1, 'disabled accounts are filtered out')
  assert.equal(snapshot.activeId, 'acc_primary')
  assert.equal(snapshot.active.alias, 'Primary account (system sign-in)')
  assert.equal(snapshot.active.plan, 'pro')
  assert.equal(snapshot.active.fiveLeft, 0.9994997978210449)
  assert.equal(snapshot.active.weekLeft, 0.2440325766801834)
  assert.equal(snapshot.active.fiveReset, '2026-12-13T11:10:27Z')
  assert.equal(snapshot.active.weekReset, '2026-12-13T13:09:39Z')
  assert.equal(snapshot.updatedAt, 1797143417678)
})

test('normalizeStatus also accepts a bare pool document (pool.json itself)', () => {
  const { module } = loadClient()
  const snapshot = module.__test__.normalizeStatus(statusPayload().pool, 1000)
  assert.ok(snapshot !== null)
  assert.equal(snapshot.activeId, 'acc_primary')
})

test('normalizeStatus refuses empty, disabled-only and malformed pools', () => {
  const { module } = loadClient()
  const { normalizeStatus } = module.__test__
  assert.equal(normalizeStatus(null), null)
  assert.equal(normalizeStatus({}), null)
  assert.equal(normalizeStatus({ pool: { accounts: [] } }), null)
  assert.equal(normalizeStatus({ pool: { accounts: [{ id: 'a', enabled: false }] } }), null)
  assert.equal(normalizeStatus('nope'), null)
})

test('viewModel builds the strip chips and the panel rows', () => {
  const { module } = loadClient()
  const { normalizeStatus, viewModel } = module.__test__
  const snapshot = normalizeStatus(statusPayload(), 1000)
  const model = viewModel(snapshot, 1000)
  assert.deepEqual([...model.chips.map((chip) => [chip.label, chip.percent])], [['5h', 100], ['7d', 24]])
  assert.deepEqual([...model.chips.map((chip) => chip.tone)], ['ok', 'ok'])
  assert.deepEqual([...model.rows.map((row) => row.label)], ['5 小时', '周额度'])
  assert.equal(model.title, 'AGY 5h剩余 100% · 7d剩余 24%')
  assert.equal(model.plan, 'pro')
})

test('viewModel hides the weekly chip when agy-link reports no weekly window', () => {
  const { module } = loadClient()
  const { normalizeStatus, viewModel } = module.__test__
  const payload = statusPayload()
  delete payload.pool.accounts[0].quotas.google.weeklyFraction
  delete payload.pool.accounts[0].quotas.google.weeklyResetTime
  const model = viewModel(normalizeStatus(payload, 1000), 1000)
  assert.deepEqual([...model.chips.map((chip) => chip.label)], ['5h'])
  assert.deepEqual([...model.rows.map((row) => row.label)], ['5 小时'])
})

test('viewModel draws nothing without a usable snapshot', () => {
  const { module } = loadClient()
  const { viewModel } = module.__test__
  assert.equal(viewModel(null, 1000), null)
  assert.equal(viewModel({ accounts: [], active: null }, 1000), null)
})

test('a snapshot only looks stale after two missed hourly polls', () => {
  const { module } = loadClient()
  const { normalizeStatus, viewModel } = module.__test__
  const now = Date.parse('2026-12-13T18:00:00Z')
  const fresh = statusPayload()
  // agy-link polls hourly, so an hour old is normal.
  fresh.pool.accounts[0].quotas.google.updatedAt = now - 60 * 60 * 1000
  assert.equal(viewModel(normalizeStatus(fresh, now), now).stale, false)
  const old = statusPayload()
  old.pool.accounts[0].quotas.google.updatedAt = now - 3 * 60 * 60 * 1000
  assert.equal(viewModel(normalizeStatus(old, now), now).stale, true)
})

test('tone and percent map fractions onto the strip colors', () => {
  const { module } = loadClient()
  const { tone, percent } = module.__test__
  assert.equal(percent(0.9994997978210449), 100)
  assert.equal(percent(0.2440325766801834), 24)
  assert.equal(percent(null), null)
  assert.equal(tone(0.9), 'ok')
  assert.equal(tone(0.15), 'warn')
  assert.equal(tone(0.05), 'error')
  assert.equal(tone(null), 'idle')
})

test('countdown and clock describe the reset moment', () => {
  const { module } = loadClient()
  const { countdown, clock } = module.__test__
  const now = Date.parse('2026-12-13T09:00:00Z')
  assert.equal(countdown('2026-12-13T11:10:27Z', now), '2小时10分')
  assert.equal(countdown('2026-12-13T09:05:00Z', now), '5分')
  assert.equal(countdown('2026-12-18T13:09:39Z', now), '5天4小时')
  assert.equal(countdown('2026-12-13T08:00:00Z', now), '已到期')
  assert.equal(countdown(null, now), null)
  assert.equal(countdown('not-a-date', now), null)
  assert.match(clock('2026-12-13T11:10:27Z'), /^\d\d:\d\d$/)
  assert.equal(clock(undefined), null)
})

test('the store loads a snapshot, then keeps it when a later poll fails', async () => {
  const { module } = loadClient()
  const { createStore, STATUS_PATH } = module.__test__
  const calls = []
  let fail = false
  const store = createStore(
    async (path) => {
      calls.push(path)
      if (fail) throw new Error('HTTP 401')
      return statusPayload()
    },
    async () => {},
  )
  const unsubscribe = store.subscribe(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(calls, [STATUS_PATH])
  assert.equal(store.get().snapshot.activeId, 'acc_primary')
  assert.equal(store.get().error, null)

  fail = true
  await store.reload()
  assert.equal(store.get().snapshot.activeId, 'acc_primary', 'a failed reload keeps the last good numbers')
  assert.equal(store.get().error, 'HTTP 401')
  unsubscribe()
})

test('the store surfaces a read failure instead of inventing numbers', async () => {
  const { module } = loadClient()
  const { createStore } = module.__test__
  const store = createStore(async () => { throw new Error('HTTP 401') }, async () => {})
  const unsubscribe = store.subscribe(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(store.get().snapshot, null)
  assert.equal(store.get().error, 'HTTP 401')
  unsubscribe()
})

test('refresh posts to agy-link and reloads afterwards', async () => {
  const { module } = loadClient()
  const { createStore, REFRESH_PATH, STATUS_PATH } = module.__test__
  const posts = []
  const gets = []
  const store = createStore(
    async (path) => {
      gets.push(path)
      return statusPayload()
    },
    async (path) => {
      posts.push(path)
    },
  )
  const unsubscribe = store.subscribe(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  await store.refresh()
  assert.deepEqual(posts, [REFRESH_PATH])
  assert.ok(gets.length >= 2, 'refresh re-reads the status route')
  assert.equal(gets[0], STATUS_PATH)
  assert.equal(store.get().refreshing, false)
  unsubscribe()
})
