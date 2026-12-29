// DSH slash command (`/quota`, `/quota fresh`, `/quota help`) for viewing and
// refreshing Antigravity quota without creating a model turn.
//
// Output is plain text (no Markdown): DSH renders the whole text truncated to
// one line when collapsed and inside `<pre>` when expanded, so line 1 carries
// the key percentages immediately and subsequent lines list the full breakdown.
import { clockText, percentLeft, planLabel, resetCountdown } from './format.js'

export const COMMAND_NAME = 'quota'

const STALE_MS = 2 * 60 * 60 * 1000
const FAMILY_LABELS = {
  google: 'Gemini / Google',
  argon: 'Argon',
  anthropic: 'Claude / Anthropic',
  openai: 'OpenAI',
}

const SHOW_ALIASES = new Set(['status', 'show', 'view'])
const REFRESH_ALIASES = new Set(['fresh', 'refresh', 'reload', 'update'])
const HELP_ALIASES = new Set(['help', '-h', '--help', '?'])

function familyLabel(family) {
  return FAMILY_LABELS[family] ?? family
}

function formatResetSuffix(iso, locale, now) {
  const countdown = resetCountdown(iso, locale, now)
  const parsed = typeof iso === 'string' ? Date.parse(iso) : Number.NaN
  const clock = Number.isFinite(parsed) ? clockText(parsed, locale) : null
  if (countdown !== null && clock !== null) return `（${countdown}，${clock}）`
  if (countdown !== null) return `（${countdown}）`
  if (clock !== null) return `（${clock}）`
  return ''
}

function formatAccountSummary(account) {
  const parts = []
  const five = percentLeft(account.fiveLeft)
  const week = percentLeft(account.weekLeft)
  if (five !== null) parts.push(`5h 余 ${five}%`)
  if (week !== null) parts.push(`周额度余 ${week}%`)
  return parts.length > 0 ? parts.join(' · ') : '暂无额度'
}

/** Parse raw input following `/quota` into a normalized action. */
export function parseQuotaArgs(rawInput) {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : ''
  const tokens = trimmed === '' ? [] : trimmed.split(/\s+/)
  if (tokens.length === 0) return { action: 'show', raw: trimmed }
  if (tokens.length === 1) {
    const token = tokens[0].toLowerCase()
    if (SHOW_ALIASES.has(token)) return { action: 'show', raw: trimmed }
    if (REFRESH_ALIASES.has(token)) return { action: 'refresh', raw: trimmed }
    if (HELP_ALIASES.has(token)) return { action: 'help', raw: trimmed }
  }
  return { action: 'invalid', raw: trimmed }
}

/** Plain-text usage help for `/quota help`. */
export function helpText() {
  return [
    '/quota 用法：查看或刷新 Antigravity (AGY) 额度',
    '',
    '/quota        查看当前 Antigravity 账号与剩余额度',
    '/quota fresh  主动向 dsh-agy-link 触发额度刷新并展示最新结果（别名：/quota refresh）',
    '/quota help   显示本帮助',
  ].join('\n')
}

/** Format a normalized pool snapshot as plain text for DSH's command row. */
export function formatQuotaReport(snapshot, options = {}) {
  const refreshed = options.refreshed === true
  const activeRefresh = options.active === true
  const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now()
  const locale = options.locale === 'en' ? 'en' : 'zh'
  const active = snapshot?.active ?? snapshot?.accounts?.[0] ?? null
  if (!active) {
    return 'AGY 暂无可用账号\n\n请确认 dsh-agy-link 已安装并至少启用一个账号。'
  }

  const five = percentLeft(active.fiveLeft)
  const week = percentLeft(active.weekLeft)
  const hasKnownPlan = typeof active.plan === 'string' && active.plan !== '' && active.plan !== 'unknown'
  const plan = planLabel(active.plan, locale)

  const prefix = refreshed ? (activeRefresh ? '已刷新 · ' : '已读取最新缓存 · ') : ''
  const headTag = hasKnownPlan ? `AGY（${plan}）` : 'AGY '
  const headlineParts = []
  if (five !== null) {
    const countdown = resetCountdown(active.fiveReset, locale, now)
    headlineParts.push(`5h 余 ${five}%${countdown !== null ? `（${countdown}）` : ''}`)
  }
  if (week !== null) {
    headlineParts.push(`周额度余 ${week}%`)
  }
  const headline = `${prefix}${headTag}${headlineParts.length > 0 ? headlineParts.join(' · ') : '暂无额度数据'}`

  const lines = [headline, '']
  lines.push(`账号：${active.alias}${hasKnownPlan ? `（${plan}）` : ''}`)

  if (five !== null) {
    lines.push(`5 小时额度：剩余 ${five}%${formatResetSuffix(active.fiveReset, locale, now)}`)
  }
  if (week !== null) {
    lines.push(`周额度：剩余 ${week}%${formatResetSuffix(active.weekReset, locale, now)}`)
  }
  if (five === null && week === null) {
    lines.push('额度状态：当前账号尚无配额快照，可发送 /quota fresh 刷新')
  }

  const extraFamilies = (Array.isArray(active.families) ? active.families : [])
    .filter((entry) => entry && entry.family !== active.primaryFamily)
  for (const entry of extraFamilies) {
    const parts = []
    const entryFive = percentLeft(entry.fiveLeft)
    const entryWeek = percentLeft(entry.weekLeft)
    if (entryFive !== null) {
      const suffix = entry.fiveLeft < 1 ? resetCountdown(entry.fiveReset, locale, now) : null
      parts.push(`5h 剩余 ${entryFive}%${suffix !== null ? `（${suffix}）` : ''}`)
    }
    if (entryWeek !== null) {
      const suffix = entry.weekLeft < 1 ? resetCountdown(entry.weekReset, locale, now) : null
      parts.push(`周额度剩余 ${entryWeek}%${suffix !== null ? `（${suffix}）` : ''}`)
    }
    if (parts.length > 0) {
      lines.push(`${familyLabel(entry.family)}：${parts.join(' · ')}`)
    }
  }

  const updatedSource = snapshot.updatedAt ?? snapshot.fetchedAt
  const updatedClock = clockText(updatedSource, locale)
  if (updatedClock !== null) {
    const stale = typeof snapshot.updatedAt === 'number'
      && Number.isFinite(snapshot.updatedAt)
      && now - snapshot.updatedAt > STALE_MS
    lines.push(`更新于：${updatedClock}${stale ? '（超过 2 小时未刷新）' : ''}`)
  }

  if (Array.isArray(snapshot.accounts) && snapshot.accounts.length > 1) {
    lines.push(`账号列表（共 ${snapshot.accounts.length} 个）：`)
    for (const account of snapshot.accounts) {
      const mark = account.id === snapshot.activeId ? ' [当前]' : ''
      const acctPlan = planLabel(account.plan, locale)
      lines.push(`- ${account.alias}${mark}（${acctPlan}）：${formatAccountSummary(account)}`)
    }
  }

  if (!refreshed) {
    lines.push('提示：发送 /quota fresh 可主动刷新额度')
  } else if (!activeRefresh) {
    lines.push('说明：未能触发在线刷新，已重新读取 dsh-agy-link 本地缓存')
  }

  return lines.join('\n')
}

/**
 * Ask dsh-agy-link's own `/agy` command handler to refresh quotas in-process
 * and wait for completion without logging a duplicate `/agy` command card.
 */
export async function triggerAgyLinkRefresh(commands, invocation) {
  let agy
  try {
    agy = commands?.find?.(invocation?.agent, 'agy')
  } catch {
    return false
  }
  if (!agy || typeof agy.handler !== 'function') return false
  try {
    const result = await agy.handler({
      ...invocation,
      rawInput: ' refresh-quota',
    })
    return result !== null && typeof result === 'object' && result.kind === 'success'
  } catch {
    return false
  }
}

/** Build the `/quota` CommandDefinition registered on `ctx.commands`. */
export function createQuotaCommand({ usage, commands, onSnapshot, now = () => Date.now() }) {
  return {
    name: COMMAND_NAME,
    description: '查看或刷新 Antigravity (AGY) 额度（/quota | /quota fresh）',
    input: { hint: '[fresh | refresh | help]' },
    async handler(invocation) {
      if (invocation?.signal?.aborted) {
        return { kind: 'error', text: '已取消查询 Antigravity 额度' }
      }
      const parsed = parseQuotaArgs(invocation?.rawInput)
      if (parsed.action === 'help') {
        return { kind: 'success', text: helpText() }
      }
      if (parsed.action === 'invalid') {
        return {
          kind: 'error',
          text: `不支持的参数：${parsed.raw}\n用法：/quota（查看额度）或 /quota fresh（刷新额度）`,
        }
      }
      try {
        if (parsed.action === 'refresh') {
          const { snapshot, active } = await usage.refreshQuota({
            triggerRefresh: () => triggerAgyLinkRefresh(commands, invocation),
          })
          if (invocation?.signal?.aborted) {
            return { kind: 'error', text: '已取消查询 Antigravity 额度' }
          }
          try {
            onSnapshot?.()
          } catch {
            // UI refresh notification is best-effort.
          }
          return {
            kind: 'success',
            text: formatQuotaReport(snapshot, { refreshed: true, active, now: now() }),
          }
        }
        const snapshot = await usage.read({ force: true })
        if (invocation?.signal?.aborted) {
          return { kind: 'error', text: '已取消查询 Antigravity 额度' }
        }
        try {
          onSnapshot?.()
        } catch {
          // UI refresh notification is best-effort.
        }
        return {
          kind: 'success',
          text: formatQuotaReport(snapshot, { refreshed: false, now: now() }),
        }
      } catch (error) {
        if (invocation?.signal?.aborted) {
          return { kind: 'error', text: '已取消查询 Antigravity 额度' }
        }
        const message = error instanceof Error ? error.message : String(error)
        return {
          kind: 'error',
          text: `读取 Antigravity 额度失败：${message}\n请确认 dsh-agy-link 已安装并启用。`,
        }
      }
    },
  }
}
