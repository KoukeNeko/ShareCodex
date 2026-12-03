import type { AccountOverview, BucketOverview } from './api'
import { clock, pace, percent, span } from './format'
import { t } from './i18n.svelte'

/** A window whose reading reset, or whose reset time has passed. */
export function expired(b: BucketOverview, now: Date): boolean {
  return !!(b.reset || (b.resets_at && new Date(b.resets_at) <= now))
}

/** The window an account is judged by: its 5-hour window, else its first. */
export function mainBucket(a: AccountOverview): BucketOverview | undefined {
  const buckets = a.buckets ?? []
  return buckets.find((b) => b.key === 'five_hour') ?? buckets[0]
}

/** The weekly window beside the main one: Antigravity's pools each have their own. */
export function weeklyBucket(a: AccountOverview): BucketOverview | undefined {
  const buckets = a.buckets ?? []
  const family = mainBucket(a)?.key.match(/^five_hour_(.+)$/)?.[1]
  return buckets.find((b) => b.key === 'weekly') ?? (family ? buckets.find((b) => b.key === `weekly_${family}`) : undefined)
}

/** What is left of a window, or null when it has no current reading. */
export function remaining(b: BucketOverview | undefined, now: Date): number | null {
  return b && !expired(b, now) ? Math.max(0, 100 - b.used_percent) : null
}

export type Verdict = { tone: 'ok' | 'warn' | 'danger'; text: string; runsOutAt: Date | null }

/**
 * Whether a window lasts to its reset at its pace so far. long words it
 * as the account's headline, otherwise as a row's short status.
 */
export function verdict(b: BucketOverview | undefined, now: Date, long: boolean): Verdict | null {
  if (!b || expired(b, now)) return null
  const p = pace(b.used_percent, b.resets_at, b.window_minutes, now)
  if (!p) return null
  if (p.runsOutIn === null) return { tone: 'ok', text: t('lastsToReset'), runsOutAt: null }
  const at = new Date(now.getTime() + p.runsOutIn)
  const early = new Date(b.resets_at!).getTime() - at.getTime()
  const tone = p.runsOutIn < 30 * 60_000 ? 'danger' : 'warn'
  const text = long
    ? t('runsOutAt', { time: clock(at.toISOString()), early: span(early) })
    : t('runsOutIn', { time: span(p.runsOutIn), wait: span(early) })
  return { tone, text, runsOutAt: at }
}

/** A row's status: its verdict, with the weekly window's remainder after it. */
export function rowStatus(a: AccountOverview, now: Date): { tone: Verdict['tone'] | ''; text: string } {
  const main = mainBucket(a)
  const v = verdict(main, now, false)
  const week = weeklyBucket(a)
  const weekLeft = week && week !== main ? remaining(week, now) : null
  const parts = [v?.text, weekLeft === null ? '' : t('weeklyLeft', { percent: percent(weekLeft) })].filter(Boolean)
  if (main && expired(main, now)) parts.unshift(t('reset'))
  return { tone: v && v.tone !== 'ok' ? v.tone : '', text: parts.join(' · ') }
}

/** The model colors of a window, by model and gateway, in rank order. */
export function modelColors(models: { model: string; gateway?: string }[]): Map<string, string> {
  const colors = new Map<string, string>()
  models.forEach((m, i) => colors.set(modelKey(m.model, m.gateway), i < 4 ? `var(--model-${i + 1})` : 'var(--model-other)'))
  return colors
}

// A model is keyed with the gateway it came through, so a model reached from
// another client stays apart from the same model used directly.
export const modelKey = (model: string, gateway = '') => `${gateway}:${model}`
