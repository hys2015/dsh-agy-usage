import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { createAgyUsage, normalizePool } from '../lib/agy-usage.js'
import {
  COMMAND_NAME,
  createQuotaCommand,
  formatQuotaReport,
  parseQuotaArgs,
} from '../lib/command.js'
import { apply } from '../lib/index.js'

const now = Date.UTC(2026, 11, 29, 8, 0, 0)
const iso = (ms) => new Date(ms).toISOString()

function samplePool(overrides = {}) {
  return {
    version: 1,
    mode: 'sequential',
    primaryAccountId: 'acc-1',
    activeAccountIds: { google: 'acc-1' },
    lastActiveAccountId: 'acc-1',
    accounts: [
      {
        id: 'acc-1',
        alias: 'Primary account',
        planTier: 'pro',
        enabled: true,
        quotas: {
          google: {
            remainingFraction: 0.9667,
            resetTime: iso(now + 2 * 3600_000 + 10 * 60_000),
            weeklyFraction: 0.9917,
            weeklyResetTime: iso(now + 5 * 86400_000),
            updatedAt: now - 10 * 60_000,
          },
          anthropic: {
            remainingFraction: 0.85,
            resetTime: iso(now + 3 * 3600_000),
            weeklyFraction: 1,
            updatedAt: now - 10 * 60_000,
          },
        },
      },
      {
        id: 'acc-2',
        alias: 'Backup',
        planTier: 'ultra',
        enabled: true,
        quotas: {
          google: {
            remainingFraction: 0.5,
            weeklyFraction: 0.72,
            updatedAt: now - 10 * 60_000,
          },
        },
      },
    ],
    ...overrides,
  }
}

let home
let poolFile

function writePool(value) {
  mkdirSync(join(home, 'agy-accounts'), { recursive: true })
  writeFileSync(poolFile, JSON.stringify(value))
}

function makeFakeContext(commandsService) {
  const effects = []
  const disposers = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      effects.push(dispose)
      return dispose
    },
    on() {
      return () => {}
    },
    get() {
      return undefined
    },
    inject(deps, callback) {
      if (deps.includes('commands') && commandsService) {
        callback({
          commands: commandsService,
          effect(fn) {
            const dispose = fn()
            disposers.push(dispose)
            return dispose
          },
        })
      }
    },
  }
  return {
    ctx,
    async disposeAll() {
      for (const d of [...disposers, ...effects].reverse()) {
        if (typeof d === 'function') await d()
      }
    },
  }
}

before(() => {
  home = mkdtempSync(join(tmpdir(), 'agy-usage-cmd-test-'))
  process.env.DSH_HOME = home
  delete process.env.DSH_STATE_DIR
  poolFile = join(home, 'agy-accounts', 'pool.json')
  writePool(samplePool())
})

after(() => {
  rmSync(home, { recursive: true, force: true })
})

test('parseQuotaArgs recognizes show, refresh, help and rejects unknown inputs', () => {
  assert.deepEqual(parseQuotaArgs(''), { action: 'show', raw: '' })
  assert.deepEqual(parseQuotaArgs('   '), { action: 'show', raw: '' })
  assert.deepEqual(parseQuotaArgs('status'), { action: 'show', raw: 'status' })
  assert.deepEqual(parseQuotaArgs('SHOW'), { action: 'show', raw: 'SHOW' })
  assert.deepEqual(parseQuotaArgs('view'), { action: 'show', raw: 'view' })

  assert.deepEqual(parseQuotaArgs('fresh'), { action: 'refresh', raw: 'fresh' })
  assert.deepEqual(parseQuotaArgs('  FRESH  '), { action: 'refresh', raw: 'FRESH' })
  assert.deepEqual(parseQuotaArgs('refresh'), { action: 'refresh', raw: 'refresh' })
  assert.deepEqual(parseQuotaArgs('reload'), { action: 'refresh', raw: 'reload' })
  assert.deepEqual(parseQuotaArgs('update'), { action: 'refresh', raw: 'update' })

  assert.deepEqual(parseQuotaArgs('help'), { action: 'help', raw: 'help' })
  assert.deepEqual(parseQuotaArgs('-h'), { action: 'help', raw: '-h' })
  assert.deepEqual(parseQuotaArgs('--help'), { action: 'help', raw: '--help' })
  assert.deepEqual(parseQuotaArgs('?'), { action: 'help', raw: '?' })

  assert.deepEqual(parseQuotaArgs('foo'), { action: 'invalid', raw: 'foo' })
  assert.deepEqual(parseQuotaArgs('fresh extra'), { action: 'invalid', raw: 'fresh extra' })
})

test('formatQuotaReport produces plain text with line-1 summary, families, stale flag and multi-account list', () => {
  const snapshot = normalizePool(samplePool())
  const text = formatQuotaReport(snapshot, { refreshed: false, now })
  assert.ok(!text.includes('**'), 'must not emit markdown bold')
  assert.ok(!text.includes('`'), 'must not emit markdown backticks')

  const lines = text.split('\n')
  assert.equal(lines[0], 'AGY（Pro）5h 余 97%（2 小时 10 分后重置） · 周额度余 99%')
  assert.match(text, /账号：Primary account（Pro）/)
  assert.match(text, /5 小时额度：剩余 97%/)
  assert.match(text, /周额度：剩余 99%/)
  assert.match(text, /Claude \/ Anthropic：5h 剩余 85%（3 小时 0 分后重置） · 周额度剩余 100%/)
  assert.match(text, /更新于：\d\d:\d\d/)
  assert.doesNotMatch(text, /超过 2 小时未刷新/)
  assert.match(text, /账号列表（共 2 个）：/)
  assert.match(text, /- Primary account \[当前\]（Pro）：5h 余 97% · 周额度余 99%/)
  assert.match(text, /- Backup（Ultra）：5h 余 50% · 周额度余 72%/)
  assert.match(text, /提示：发送 \/quota fresh 可主动刷新额度/)

  const stalePool = samplePool()
  stalePool.accounts[0].quotas.google.updatedAt = now - 3 * 3600_000
  stalePool.accounts[0].quotas.anthropic.updatedAt = now - 3 * 3600_000
  stalePool.accounts[1].quotas.google.updatedAt = now - 3 * 3600_000
  const staleText = formatQuotaReport(normalizePool(stalePool), { refreshed: true, active: true, now })
  assert.ok(staleText.startsWith('已刷新 · AGY（Pro）'))
  assert.match(staleText, /超过 2 小时未刷新/)
  assert.doesNotMatch(staleText, /提示：发送 \/quota fresh/)

  const fallbackText = formatQuotaReport(snapshot, { refreshed: true, active: false, now })
  assert.ok(fallbackText.startsWith('已读取最新缓存 · AGY（Pro）'))
  assert.match(fallbackText, /未能触发在线刷新，已重新读取 dsh-agy-link 本地缓存/)
})

test('formatQuotaReport handles missing weekly window and accounts without quota data', () => {
  const noWeek = normalizePool({
    accounts: [{
      id: 'a1',
      alias: 'Free',
      planTier: 'free',
      enabled: true,
      quotas: { google: { remainingFraction: 0.4 } },
    }],
  })
  const noWeekText = formatQuotaReport(noWeek, { now })
  assert.equal(noWeekText.split('\n')[0], 'AGY（免费）5h 余 40%')
  assert.doesNotMatch(noWeekText, /周额度/)

  const emptyQuota = normalizePool({
    accounts: [{
      id: 'a2',
      alias: 'New',
      planTier: 'unknown',
      enabled: true,
      quotas: {},
    }],
  })
  const emptyText = formatQuotaReport(emptyQuota, { now })
  assert.equal(emptyText.split('\n')[0], 'AGY 暂无额度数据')
  assert.match(emptyText, /尚无配额快照/)
})

test('apply registers /quota with metadata and unregisters cleanly on dispose', async () => {
  let registered = null
  let disposed = false
  const commands = {
    register(def) {
      registered = def
      return () => {
        disposed = true
      }
    },
    find() {
      return undefined
    },
  }
  const { ctx, disposeAll } = makeFakeContext(commands)
  apply(ctx)
  assert.ok(registered !== null)
  assert.equal(registered.name, COMMAND_NAME)
  assert.equal(registered.name, 'quota')
  assert.ok(typeof registered.description === 'string' && registered.description.trim().length > 0)
  assert.ok(typeof registered.input?.hint === 'string' && registered.input.hint.trim().length > 0)
  assert.equal(typeof registered.handler, 'function')

  await disposeAll()
  assert.equal(disposed, true)
})

test('apply works cleanly when commands service is absent (DSH 0.2.x compatibility)', async () => {
  const { ctx, disposeAll } = makeFakeContext(undefined)
  assert.doesNotThrow(() => apply(ctx))
  await disposeAll()
})

test('/quota reads fresh pool.json from disk and supports help and invalid args', async () => {
  writePool(samplePool())
  const usage = createAgyUsage(undefined)
  let notified = 0
  const cmd = createQuotaCommand({
    usage,
    commands: { find: () => undefined },
    onSnapshot: () => { notified += 1 },
    now: () => now,
  })
  const first = await cmd.handler({ rawInput: '', agent: {}, attachments: [], signal: new AbortController().signal })
  assert.equal(first.kind, 'success')
  assert.match(first.text, /5h 余 97%/)
  assert.equal(notified, 1)

  const updated = samplePool()
  updated.accounts[0].quotas.google.remainingFraction = 0.55
  writePool(updated)
  const second = await cmd.handler({ rawInput: ' status', agent: {}, attachments: [], signal: new AbortController().signal })
  assert.equal(second.kind, 'success')
  assert.match(second.text, /5h 余 55%/, 'force read picks up new file contents immediately')
  assert.equal(notified, 2)

  const help = await cmd.handler({ rawInput: ' help', agent: {}, attachments: [], signal: new AbortController().signal })
  assert.equal(help.kind, 'success')
  assert.match(help.text, /\/quota fresh/)

  const bad = await cmd.handler({ rawInput: ' unknown', agent: {}, attachments: [], signal: new AbortController().signal })
  assert.equal(bad.kind, 'error')
  assert.match(bad.text, /不支持的参数：unknown/)
})

test('/quota fresh triggers /agy refresh-quota handler and reports updated quota', async () => {
  writePool(samplePool())
  const calls = []
  const usage = createAgyUsage(undefined)
  let notified = 0
  const commands = {
    find(agent, name) {
      if (name !== 'agy') return undefined
      return {
        name: 'agy',
        async handler(inv) {
          calls.push({ agent, rawInput: inv.rawInput })
          const refreshed = samplePool()
          refreshed.accounts[0].quotas.google.remainingFraction = 0.88
          refreshed.accounts[0].quotas.google.updatedAt = now
          writePool(refreshed)
          return { kind: 'success', text: 'Refreshed quota statistics' }
        },
      }
    },
  }
  const cmd = createQuotaCommand({
    usage,
    commands,
    onSnapshot: () => { notified += 1 },
    now: () => now,
  })
  const agent = { id: 'session-1' }
  const res = await cmd.handler({ rawInput: ' fresh', agent, attachments: [], signal: new AbortController().signal })
  assert.equal(res.kind, 'success')
  assert.ok(res.text.startsWith('已刷新 · AGY（Pro）5h 余 88%'))
  assert.deepEqual(calls, [{ agent, rawInput: ' refresh-quota' }])
  assert.equal(notified, 1)

  const aliasRes = await cmd.handler({ rawInput: ' refresh', agent, attachments: [], signal: new AbortController().signal })
  assert.equal(aliasRes.kind, 'success')
  assert.ok(aliasRes.text.startsWith('已刷新 · AGY（Pro）5h 余 88%'))
  assert.equal(calls.length, 2)
})

test('/quota fresh falls back to cache when /agy is absent or fails', async () => {
  writePool(samplePool())
  const usage = createAgyUsage(undefined)
  const missingCmd = createQuotaCommand({
    usage,
    commands: { find: () => undefined },
    now: () => now,
  })
  const resMissing = await missingCmd.handler({ rawInput: ' fresh', agent: {}, attachments: [], signal: new AbortController().signal })
  assert.equal(resMissing.kind, 'success')
  assert.ok(resMissing.text.startsWith('已读取最新缓存 · '))

  const failingCmd = createQuotaCommand({
    usage,
    commands: {
      find: () => ({
        name: 'agy',
        handler: async () => ({ kind: 'error', text: 'quota backend down' }),
      }),
    },
    now: () => now,
  })
  const resFail = await failingCmd.handler({ rawInput: ' fresh', agent: {}, attachments: [], signal: new AbortController().signal })
  assert.equal(resFail.kind, 'success')
  assert.ok(resFail.text.startsWith('已读取最新缓存 · '))
  assert.match(resFail.text, /未能触发在线刷新/)
})

test('/quota handles pre-aborted signal and missing/empty pool cleanly', async () => {
  const usage = createAgyUsage(undefined)
  const cmd = createQuotaCommand({ usage, commands: { find: () => undefined }, now: () => now })

  const aborted = new AbortController()
  aborted.abort()
  const abortedRes = await cmd.handler({ rawInput: '', agent: {}, attachments: [], signal: aborted.signal })
  assert.equal(abortedRes.kind, 'error')
  assert.match(abortedRes.text, /已取消/)

  writePool({ version: 1, accounts: [] })
  const emptyRes = await cmd.handler({ rawInput: '', agent: {}, attachments: [], signal: new AbortController().signal })
  assert.equal(emptyRes.kind, 'error')
  assert.match(emptyRes.text, /还没有账号/)

  rmSync(poolFile, { force: true })
  rmSync(join(home, 'agy-accounts', 'pool.json.last-good'), { force: true })
  const missingRes = await cmd.handler({ rawInput: '', agent: {}, attachments: [], signal: new AbortController().signal })
  assert.equal(missingRes.kind, 'error')
  assert.match(missingRes.text, /读不到 agy-link 的额度缓存/)
})
