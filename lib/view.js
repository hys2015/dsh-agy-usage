// Native dsh-go views: the usage panel and its small loading/error states.
// v1 components only, so older DSH Go builds can draw every branch.
import { clockText, localeOf, percentLeft, planLabel, resetCountdown, toneFor } from './format.js'

export const PANEL_ID = 'agy-usage'
export const STRIP_ID = 'agy-quota'

function t(locale, zh, en) {
  return locale === 'en' ? en : zh
}

function refreshActions(locale) {
  return {
    type: 'actions',
    items: [
      {
        label: t(locale, '刷新额度', 'Refresh'),
        action: 'refresh',
        icon: 'refresh',
        style: 'primary',
      },
    ],
  }
}

function truncate(text, max = 200) {
  const value = String(text)
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

export function loadingView(capsOrLocale) {
  const locale = typeof capsOrLocale === 'string' ? capsOrLocale : localeOf(capsOrLocale)
  return {
    type: 'stack',
    children: [
      {
        type: 'text',
        text: t(locale, '正在读取 Antigravity 额度…', 'Reading Antigravity quota…'),
        tone: 'muted',
      },
    ],
  }
}

export function errorView(error, capsOrLocale) {
  const locale = typeof capsOrLocale === 'string' ? capsOrLocale : localeOf(capsOrLocale)
  return {
    type: 'stack',
    children: [
      {
        type: 'callout',
        tone: 'warn',
        text: `${t(locale, '读取不到 Antigravity 额度：', 'Cannot read Antigravity quota: ')}${truncate(error, 180)}`,
      },
      refreshActions(locale),
      {
        type: 'text',
        text: t(locale, '确认 dsh-agy-link 已安装并启用。', 'Make sure dsh-agy-link is installed and enabled.'),
        tone: 'muted',
      },
    ],
  }
}

function emptyView(locale) {
  return {
    type: 'stack',
    children: [
      {
        type: 'callout',
        tone: 'info',
        text: t(locale, 'dsh-agy-link 里还没有启用的账号。', 'dsh-agy-link has no enabled account yet.'),
      },
      refreshActions(locale),
    ],
  }
}

function percentText(percent) {
  return percent === null ? '—' : `${percent}%`
}

function accountTrailing(account, locale) {
  const five = percentLeft(account.fiveLeft)
  const week = percentLeft(account.weekLeft)
  const parts = []
  if (five !== null) parts.push(locale === 'en' ? `5h ${five}%` : `5h ${five}%`)
  if (week !== null) parts.push(locale === 'en' ? `7d ${week}%` : `7d ${week}%`)
  return parts.join(' · ')
}

export function panelView(snapshot, capsOrLocale, error) {
  const locale = typeof capsOrLocale === 'string' ? capsOrLocale : localeOf(capsOrLocale)
  if (error && !snapshot) return errorView(error, locale)
  if (!snapshot) return loadingView(locale)
  if (snapshot.accounts.length === 0) return emptyView(locale)

  const active = snapshot.active ?? snapshot.accounts[0]
  const five = percentLeft(active.fiveLeft)
  const week = percentLeft(active.weekLeft)
  const children = []

  if (error) {
    children.push({
      type: 'callout',
      tone: 'warn',
      text: `${t(locale, '上次刷新失败，显示的是缓存：', 'Last refresh failed, showing cached data: ')}${truncate(error, 120)}`,
    })
  }

  if (five !== null || week !== null) {
    const metrics = []
    if (five !== null) {
      const caption = resetCountdown(active.fiveReset, locale)
      metrics.push({
        type: 'metric',
        label: t(locale, '5 小时剩余', '5h left'),
        value: `${five}%`,
        tone: toneFor(five),
        ...(caption === null ? {} : { caption }),
      })
    }
    if (week !== null) {
      const caption = resetCountdown(active.weekReset, locale)
      metrics.push({
        type: 'metric',
        label: t(locale, '周额度剩余', 'Weekly left'),
        value: `${week}%`,
        tone: toneFor(week),
        ...(caption === null ? {} : { caption }),
      })
    }
    children.push({ type: 'row', children: metrics })
  } else {
    children.push({
      type: 'callout',
      tone: 'info',
      text: t(locale, '这个账号还没有配额数据，点下面的刷新额度。', 'This account has no quota snapshot yet. Tap Refresh.'),
    })
  }

  if (five !== null) {
    children.push({
      type: 'progress',
      value: five,
      label: t(locale, '5 小时额度剩余', '5h quota left'),
      ...(active.fiveReset === null ? {} : { caption: resetCountdown(active.fiveReset, locale) ?? undefined }),
    })
  }
  if (week !== null) {
    children.push({
      type: 'progress',
      value: week,
      label: t(locale, '周额度剩余', 'Weekly quota left'),
      ...(active.weekReset === null ? {} : { caption: resetCountdown(active.weekReset, locale) ?? undefined }),
    })
  }

  const rows = [
    [t(locale, '套餐', 'Plan'), planLabel(active.plan, locale)],
    [t(locale, '当前账号', 'Account'), active.alias],
  ]
  if (active.credits !== null) rows.push([t(locale, 'AI Credits', 'AI Credits'), String(active.credits)])
  const updated = clockText(snapshot.updatedAt ?? snapshot.fetchedAt, locale)
  if (updated !== null) rows.push([t(locale, '额度更新于', 'Quota updated'), updated])
  children.push({ type: 'keyValue', items: rows })

  if (snapshot.accounts.length > 1) {
    children.push({
      type: 'list',
      items: snapshot.accounts.map((account) => {
        const current = account.id === snapshot.activeId
        return {
          title: current ? `${account.alias} · ${t(locale, '当前', 'current')}` : account.alias,
          subtitle: planLabel(account.plan, locale),
          trailing: accountTrailing(account, locale),
          icon: current ? 'check' : 'user',
        }
      }),
    })
  }

  children.push(refreshActions(locale))
  children.push({
    type: 'text',
    text: `数据：dsh-agy-link 的号池缓存 · ${t(locale, '每分钟读一次', 'read every minute')}`,
    tone: 'muted',
  })

  return {
    type: 'stack',
    title: t(locale, 'Antigravity 用量', 'Antigravity usage'),
    children,
  }
}
