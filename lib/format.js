// Pure formatting helpers shared by the strip and the panel view.
// No I/O, so every branch is unit-testable.

const PLAN_LABELS = {
  ultra: { zh: 'Ultra', en: 'Ultra' },
  pro: { zh: 'Pro', en: 'Pro' },
  'pro-trial': { zh: 'Pro 试用', en: 'Pro trial' },
  plus: { zh: 'Plus', en: 'Plus' },
  free: { zh: '免费', en: 'Free' },
  enterprise: { zh: '企业', en: 'Enterprise' },
  unknown: { zh: '未知', en: 'Unknown' },
}

export function localeOf(caps) {
  return caps?.locale === 'en' ? 'en' : 'zh'
}

export function planLabel(plan, locale) {
  const entry = PLAN_LABELS[plan] ?? PLAN_LABELS.unknown
  return entry[locale] ?? entry.zh
}

/** Remaining fraction (0..1) to a whole percent, or null when unknown. */
export function percentLeft(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return null
  return Math.round(Math.min(1, Math.max(0, fraction)) * 100)
}

/** Countdown from an ISO timestamp, e.g. "3 小时 12 分后重置" / "resets in 3h 12m". */
export function resetCountdown(iso, locale = 'zh', now = Date.now()) {
  if (typeof iso !== 'string' || iso.trim() === '') return null
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return null
  const ms = at - now
  if (ms <= 0) return locale === 'en' ? 'resetting now' : '即将重置'
  const minutes = Math.floor(ms / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (locale === 'en') {
    if (days > 0) return `resets in ${days}d ${hours}h`
    if (hours > 0) return `resets in ${hours}h ${mins}m`
    return `resets in ${mins}m`
  }
  if (days > 0) return `${days} 天 ${hours} 小时后重置`
  if (hours > 0) return `${hours} 小时 ${mins} 分后重置`
  return `${mins} 分后重置`
}

/** The always-on strip text (dsh-go caps it at 24 characters). */
export function stripText(snapshot, locale = 'zh') {
  const active = snapshot?.active
  if (!active) return ''
  const parts = []
  const five = percentLeft(active.fiveLeft)
  const week = percentLeft(active.weekLeft)
  if (five !== null) parts.push(locale === 'en' ? `5h ${five}%` : `5h余${five}%`)
  if (week !== null) parts.push(locale === 'en' ? `7d ${week}%` : `7d余${week}%`)
  if (parts.length === 0) return ''
  const text = `AGY ${parts.join(' ')}`
  return text.length > 24 ? text.slice(0, 24) : text
}

/** "14:32" in local time. */
export function clockText(timestamp, locale = 'zh') {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null
  const date = new Date(timestamp)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return locale === 'en' ? `${hours}:${minutes}` : `${hours}:${minutes}`
}

export function toneFor(percent) {
  if (percent === null) return 'muted'
  if (percent <= 10) return 'bad'
  if (percent <= 30) return 'warn'
  return 'good'
}
