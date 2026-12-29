// Reads Antigravity quota from dsh-agy-link's persisted account pool.
//
// dsh-agy-link caches every account's quota snapshot in
// <pool dir>/pool.json (default ~/.dsh/agy-accounts, DSH_STATE_DIR/agy-accounts
// when that variable is set). Reading that file keeps this plugin independent of
// DSH's HTTP auth fences, which changed in 0.3 (connection.authenticatedUrl was
// removed). A quota refresh still goes through agy-link's web route when the
// host exposes an authenticated entry URL; otherwise the action re-reads the
// file and lets agy-link's own hourly poller do the network work.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import https from 'node:https'

const POOL_FILE = 'pool.json'
const POOL_FALLBACK = 'pool.json.last-good'
const REFRESH_PATH = '/plugins/agy-link/pool/refresh-quota'
const READ_TIMEOUT_MS = 8000
const REFRESH_TIMEOUT_MS = 55 * 1000

function dshHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

function poolDir() {
  const state = process.env.DSH_STATE_DIR
  return state !== undefined && state !== ''
    ? join(state, 'agy-accounts')
    : join(dshHome(), 'agy-accounts')
}

function fraction(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null
}

function isoString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const FAMILY_ORDER = ['google', 'argon', 'anthropic', 'openai']

function pickQuotaEntry(account) {
  const quotas = account?.quotas !== null && typeof account?.quotas === 'object' ? account.quotas : {}
  for (const family of FAMILY_ORDER) {
    if (quotas[family] !== null && typeof quotas[family] === 'object') {
      return { family, quota: quotas[family] }
    }
  }
  return { family: null, quota: null }
}

function normalizeFamilies(quotas) {
  if (quotas === null || typeof quotas !== 'object') return []
  const keys = [
    ...FAMILY_ORDER.filter((key) => Object.hasOwn(quotas, key)),
    ...Object.keys(quotas).filter((key) => !FAMILY_ORDER.includes(key)),
  ]
  const families = []
  for (const family of keys) {
    const quota = quotas[family]
    if (quota === null || typeof quota !== 'object') continue
    const fiveLeft = fraction(quota.remainingFraction)
    const weekLeft = fraction(quota.weeklyFraction)
    if (fiveLeft === null && weekLeft === null) continue
    families.push({
      family,
      fiveLeft,
      weekLeft,
      fiveReset: isoString(quota.resetTime),
      weekReset: isoString(quota.weeklyResetTime),
      updatedAt: finiteNumber(quota.updatedAt),
    })
  }
  return families
}

/** Normalize one persisted pool document into the shape the strip/panel use. */
export function normalizePool(pool) {
  if (pool === null || typeof pool !== 'object' || Array.isArray(pool)) {
    throw new Error('agy-link 的号池文件格式不对')
  }
  const rawAccounts = Array.isArray(pool.accounts) ? pool.accounts : []
  const accounts = rawAccounts
    .filter((account) => account !== null && typeof account === 'object' && account.enabled !== false)
    .map((account) => {
      const { family: primaryFamily, quota } = pickQuotaEntry(account)
      return {
        id: typeof account.id === 'string' ? account.id : String(account.id ?? ''),
        alias: typeof account.alias === 'string' && account.alias.trim() !== ''
          ? account.alias
          : (typeof account.email === 'string' && account.email.trim() !== '' ? account.email : String(account.id ?? '')),
        plan: typeof account.planTier === 'string' ? account.planTier : 'unknown',
        primaryFamily,
        families: normalizeFamilies(account.quotas),
        credits: finiteNumber(account.aiCredits ?? account.credits),
        fiveLeft: fraction(quota?.remainingFraction),
        weekLeft: fraction(quota?.weeklyFraction),
        fiveReset: isoString(quota?.resetTime),
        weekReset: isoString(quota?.weeklyResetTime),
        quotaAt: finiteNumber(quota?.updatedAt),
      }
    })

  const activeIds = (pool.activeAccountIds ?? {}) || {}
  const activeId = activeIds.google ?? activeIds.argon ?? pool.lastActiveAccountId ?? pool.primaryAccountId ?? accounts[0]?.id ?? null
  const active = accounts.find((account) => account.id === activeId) ?? accounts[0] ?? null
  const updatedAt = accounts.reduce((latest, account) => (account.quotaAt !== null && (latest === null || account.quotaAt > latest) ? account.quotaAt : latest), null)

  return {
    source: 'pool.json',
    accounts,
    active,
    activeId,
    updatedAt,
    fetchedAt: Date.now(),
  }
}

function stateFile() {
  return join(dshHome(), 'agy-usage', 'last.json')
}

function saveCache(payload) {
  try {
    const file = stateFile()
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify(payload, null, 2))
  } catch {
    // diagnostic only
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** One HTTP request that tolerates the host's own self-signed TLS and never follows redirects. */
function request(url, { method = 'GET', headers = {}, body, timeoutMs = READ_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let target
    try {
      target = new URL(url)
    } catch {
      reject(new Error(`无效的请求地址：${String(url)}`))
      return
    }
    const lib = target.protocol === 'https:' ? https : http
    const req = lib.request(target, {
      method,
      headers,
      timeout: timeoutMs,
      rejectUnauthorized: false,
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/**
 * Create the quota reader.
 * `ctx` is optional: without it, refresh falls back to re-reading the file.
 */
export function createAgyUsage(ctx) {
  const state = { last: null, error: null, inFlight: null, authUrl: null, cookie: '', cookieAt: 0 }
  const COOKIE_TTL_MS = 45 * 60 * 1000

  // DSH 0.3 removed connection.authenticatedUrl; the authenticated entry URL is
  // published once after startup through this event. Capture it when we see it.
  if (ctx && typeof ctx.on === 'function') {
    try {
      ctx.on('webserver/entry-url', (baseUrl, entries) => {
        if (!Array.isArray(entries)) return
        const entry = entries.find((item) => item && typeof item.url === 'string' && item.url.includes('token='))
        if (entry) state.authUrl = entry.url
      })
    } catch {
      // event name unavailable on older hosts
    }
  }

  function legacyAuthUrl() {
    if (!ctx) return null
    try {
      const connection = ctx.get('connection')
      if (connection && typeof connection.authenticatedUrl === 'function') {
        const webServer = ctx.get('webServer')
        const origin = webServer && typeof webServer.getOrigin === 'function' ? webServer.getOrigin() : null
        if (origin !== null) return connection.authenticatedUrl(origin.endsWith('/') ? origin : `${origin}/`)
      }
    } catch {
      // older/newer host without this helper
    }
    return null
  }

  async function mintCookie() {
    const authUrl = state.authUrl ?? legacyAuthUrl()
    if (authUrl === null) throw new Error('没有可用的登录凭据，无法主动刷新')
    const res = await request(authUrl, { method: 'GET', timeoutMs: READ_TIMEOUT_MS })
    const raw = res.headers['set-cookie']
    const list = Array.isArray(raw) ? raw : (raw === undefined ? [] : [raw])
    const pairs = list.map((item) => String(item).split(';')[0]).filter((pair) => pair !== '')
    if (pairs.length === 0) throw new Error(`登录凭据换取失败（HTTP ${res.status}）`)
    state.cookie = pairs.join('; ')
    state.cookieAt = Date.now()
  }

  async function postRefresh() {
    if (!ctx) throw new Error('没有可用的登录凭据，无法主动刷新')
    if (state.cookie === '' || Date.now() - state.cookieAt > COOKIE_TTL_MS) await mintCookie()
    const webServer = ctx.get('webServer')
    const origin = webServer && typeof webServer.getOrigin === 'function' ? webServer.getOrigin() : null
    if (origin === null) throw new Error('没有可用的 webServer')
    const res = await request(new URL(REFRESH_PATH.replace(/^\//, ''), origin.endsWith('/') ? origin : `${origin}/`).href, {
      method: 'POST',
      timeoutMs: REFRESH_TIMEOUT_MS,
      headers: {
        cookie: state.cookie,
        origin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      body: '{}',
    })
    if (res.status === 404) throw new Error('dsh-agy-link 没有刷新额度接口')
    if (res.status !== 200) throw new Error(`刷新额度失败（HTTP ${res.status}）`)
  }

  /** Read the persisted pool; `force` bypasses the age window, not the file. */
  async function read({ force = false, maxAgeMs = 0 } = {}) {
    if (!force && state.last !== null && Date.now() - state.last.fetchedAt < maxAgeMs) return state.last
    if (state.inFlight !== null) return state.inFlight
    const promise = (async () => {
      try {
        const primary = join(poolDir(), POOL_FILE)
        let pool
        try {
          pool = readJson(primary)
        } catch (error) {
          const fallback = join(poolDir(), POOL_FALLBACK)
          try {
            pool = readJson(fallback)
          } catch {
            throw new Error(`读不到 agy-link 的额度缓存：${primary}（${error instanceof Error ? error.message : String(error)}）`)
          }
        }
        const snapshot = normalizePool(pool)
        if (snapshot.accounts.length === 0) throw new Error('agy-link 号池里还没有账号')
        state.last = snapshot
        state.error = null
        saveCache({ ok: true, at: new Date().toISOString(), source: 'pool.json', snapshot })
        return snapshot
      } catch (error) {
        state.error = error instanceof Error ? error.message : String(error)
        saveCache({ ok: false, at: new Date().toISOString(), error: state.error, last: state.last })
        throw error
      }
    })()
    state.inFlight = promise
    try {
      return await promise
    } finally {
      if (state.inFlight === promise) state.inFlight = null
    }
  }

  /**
   * Ask agy-link to refresh quotas, then read the file again.
   * Returns `{ active }` — whether the network refresh actually ran.
   */
  async function refreshQuota({ triggerRefresh } = {}) {
    let active = false
    if (typeof triggerRefresh === 'function') {
      try {
        active = (await triggerRefresh()) === true
      } catch {
        active = false
      }
    }
    if (!active) {
      try {
        await postRefresh()
        active = true
        // agy-link writes the pool as its poller completes; give it a moment.
        await new Promise((resolve) => setTimeout(resolve, 1500))
      } catch {
        active = false
      }
    }
    const snapshot = await read({ force: true })
    return { snapshot, active }
  }

  return {
    read,
    refreshQuota,
    get snapshot() {
      return state.last
    },
    get error() {
      return state.error
    },
  }
}
