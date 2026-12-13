import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { createAgyUsage, normalizePool } from '../lib/agy-usage.js'
import { percentLeft, resetCountdown, stripText } from '../lib/format.js'
import { panelView } from '../lib/view.js'

const now = Date.UTC(2026, 11, 13, 6, 0, 0)
const iso = (ms) => new Date(ms).toISOString()

function samplePool() {
  return {
    version: 1,
    mode: 'sequential',
    primaryAccountId: 'acc-1',
    activeAccountIds: { google: 'acc-1' },
    lastActiveAccountId: 'acc-1',
    accounts: [
      {
        id: 'acc-1',
        alias: '主账号',
        planTier: 'pro',
        enabled: true,
        quotas: {
          google: {
            remainingFraction: 0.62,
            resetTime: iso(now + 3 * 3600_000 + 10 * 60_000),
            weeklyFraction: 0.18,
            weeklyResetTime: iso(now + 4 * 86400_000),
            updatedAt: now,
          },
          anthropic: { remainingFraction: 1, weeklyFraction: 1, updatedAt: now },
        },
      },
      {
        id: 'acc-2',
        alias: '备用',
        planTier: 'ultra',
        enabled: true,
        quotas: { google: { remainingFraction: 0.9 } },
      },
      { id: 'acc-3', alias: '停用', enabled: false, quotas: { google: { remainingFraction: 0.1 } } },
    ],
  }
}

let home
let poolFile

function writePool(value) {
  mkdirSync(join(home, 'agy-accounts'), { recursive: true })
  writeFileSync(poolFile, JSON.stringify(value))
}

before(() => {
  home = mkdtempSync(join(tmpdir(), 'agy-usage-test-'))
  process.env.DSH_HOME = home
  delete process.env.DSH_STATE_DIR
  poolFile = join(home, 'agy-accounts', 'pool.json')
  writePool(samplePool())
})

after(() => {
  rmSync(home, { recursive: true, force: true })
})

test('normalizePool picks the active account and filters disabled ones', () => {
  const snapshot = normalizePool(samplePool())
  assert.equal(snapshot.active.alias, '主账号')
  assert.equal(snapshot.activeId, 'acc-1')
  assert.equal(snapshot.accounts.length, 2)
  assert.equal(snapshot.active.fiveLeft, 0.62)
  assert.equal(snapshot.active.weekLeft, 0.18)
  assert.equal(snapshot.active.plan, 'pro')
  assert.equal(snapshot.source, 'pool.json')
  assert.equal(snapshot.updatedAt, now)
})

test('read parses the persisted pool and writes the diagnostic cache', async () => {
  writePool(samplePool())
  const usage = createAgyUsage(undefined)
  const snapshot = await usage.read()
  assert.equal(snapshot.active.alias, '主账号')
  const saved = JSON.parse(readFileSync(join(home, 'agy-usage', 'last.json'), 'utf8'))
  assert.equal(saved.ok, true)
  assert.equal(saved.snapshot.active.alias, '主账号')
})

test('read reuses a snapshot inside the age window', async () => {
  const usage = createAgyUsage(undefined)
  const first = await usage.read()
  writePool({ ...samplePool(), accounts: [] })
  const second = await usage.read({ maxAgeMs: 55_000 })
  assert.equal(second.fetchedAt, first.fetchedAt)
})

test('a missing pool file falls back to pool.json.last-good', async () => {
  const usage = createAgyUsage(undefined)
  writeFileSync(join(home, 'agy-accounts', 'pool.json.last-good'), JSON.stringify(samplePool()))
  rmSync(poolFile, { force: true })
  const snapshot = await usage.read({ force: true })
  assert.equal(snapshot.active.alias, '主账号')
})

test('a missing pool with no fallback surfaces a readable error', async () => {
  rmSync(poolFile, { force: true })
  rmSync(join(home, 'agy-accounts', 'pool.json.last-good'), { force: true })
  const usage = createAgyUsage(undefined)
  await assert.rejects(() => usage.read({ force: true }), /读不到 agy-link 的额度缓存/)
  assert.match(usage.error, /读不到 agy-link 的额度缓存/)
  const saved = JSON.parse(readFileSync(join(home, 'agy-usage', 'last.json'), 'utf8'))
  assert.equal(saved.ok, false)
})

test('an empty pool is an error, not a zero-quota account', async () => {
  writePool({ version: 1, accounts: [] })
  const usage = createAgyUsage(undefined)
  await assert.rejects(() => usage.read({ force: true }), /还没有账号/)
})

test('refreshQuota without an authenticated entry re-reads the file', async () => {
  writePool(samplePool())
  const usage = createAgyUsage(undefined)
  const result = await usage.refreshQuota()
  assert.equal(result.active, false)
  assert.equal(result.snapshot.active.alias, '主账号')
})

test('stripText stays inside the 24 character strip budget', () => {
  const snapshot = normalizePool(samplePool())
  const zh = stripText(snapshot, 'zh')
  const en = stripText(snapshot, 'en')
  assert.equal(zh, 'AGY 5h余62% 7d余18%')
  assert.equal(en, 'AGY 5h 62% 7d 18%')
  assert.ok(zh.length <= 24 && en.length <= 24)
  assert.equal(stripText(null, 'zh'), '')
})

test('percent and countdown helpers behave at the edges', () => {
  assert.equal(percentLeft(0.615), 62)
  assert.equal(percentLeft(0.001), 0)
  assert.equal(percentLeft(1), 100)
  assert.equal(percentLeft(null), null)
  const later = now + 3 * 3600_000 + 10 * 60_000
  assert.equal(resetCountdown(iso(later), 'zh', now), '3 小时 10 分后重置')
  assert.equal(resetCountdown(iso(later), 'en', now), 'resets in 3h 10m')
  assert.equal(resetCountdown(iso(now - 1), 'zh', now), '即将重置')
  assert.equal(resetCountdown(null, 'zh', now), null)
})

test('panel views render loading, error, empty and normal states', () => {
  assert.equal(panelView(null, 'zh').children[0].type, 'text')
  assert.equal(panelView(normalizePool(samplePool()), 'zh', 'boom').children[0].tone, 'warn')
  assert.equal(panelView({ accounts: [], active: null }, 'zh').children[0].type, 'callout')
  const view = panelView(normalizePool(samplePool()), 'zh')
  const json = JSON.stringify(view)
  assert.ok(Buffer.byteLength(json, 'utf8') < 32 * 1024)
  const nodes = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.type === 'string') nodes.push(node)
    for (const child of node.children ?? []) walk(child)
    for (const item of node.items ?? []) if (item && typeof item === 'object') walk(item)
  }
  walk(view)
  assert.ok(nodes.length > 0 && nodes.length <= 120)
  assert.ok(nodes.every((node) => [
    'stack', 'row', 'text', 'callout', 'steps', 'compare', 'metric', 'chart', 'progress',
    'list', 'keyValue', 'table', 'actions', 'image', 'options', 'confirm',
  ].includes(node.type)))
})

test('the dshGo manifest stays inside the protocol limits', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const dshGo = manifest.dshGo
  assert.equal(dshGo.v, 1)
  assert.ok(Buffer.byteLength(JSON.stringify(dshGo), 'utf8') <= 16 * 1024)
  const contributes = dshGo.contributes ?? {}
  const counts = { 'composer.strip': 1, panels: 4, 'composer.actions': 2, 'message.actions': 2 }
  const allIds = []
  for (const [surface, limit] of Object.entries(counts)) {
    const items = contributes[surface] ?? []
    assert.ok(items.length <= limit, `${surface} over the ${limit} item limit`)
    for (const item of items) {
      allIds.push(item.id)
      const text = item.title ?? item.label
      if (typeof text === 'string') {
        const max = surface === 'panels' ? 16 : surface === 'composer.strip' ? 24 : 12
        assert.ok(text.length <= max, `${surface} ${item.id} label too long`)
      }
    }
  }
  assert.equal(new Set(allIds).size, allIds.length, 'ids must be unique across surfaces')
  assert.ok(Array.isArray(contributes.panels) && contributes.panels.length === 1)
  const panel = contributes.panels[0]
  assert.equal(panel.id, 'agy-usage')
  assert.ok(panel.placement.includes('session.tab'))
  assert.ok(contributes['composer.strip'][0].panel === panel.id)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
})
