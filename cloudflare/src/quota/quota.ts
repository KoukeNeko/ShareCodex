// How much of an account's subscription allowance remains, as providers
// report it. Mirrors internal/quota/quota.go; times are Unix milliseconds.

export const BUCKET_FIVE_HOUR = 'five_hour'
export const BUCKET_WEEKLY = 'weekly'

// weeklyModelPrefix and fiveHourModelPrefix start the key of a limit on one
// model family, such as Claude's "weekly_fable" beside the all-models
// "weekly", or Antigravity's 5-hour "five_hour_gemini".
const weeklyModelPrefix = 'weekly_'
const fiveHourModelPrefix = 'five_hour_'

export function weeklyModelBucket(family: string): string {
  return weeklyModelPrefix + family.toLowerCase()
}

export function fiveHourModelBucket(family: string): string {
  return fiveHourModelPrefix + family.toLowerCase()
}

// sharedFamilies lists the models outside a family's own name that draw on
// its limit: Antigravity serves GPT-OSS from its Claude pool.
const sharedFamilies: Record<string, string[]> = { claude: ['gpt-oss-'] }

// inFamily reports whether a model draws on a model family's limit.
export function inFamily(model: string, family: string): boolean {
  if (model.startsWith(`claude-${family}-`) || model.startsWith(`${family}-`)) return true
  return (sharedFamilies[family] ?? []).some((prefix) => model.startsWith(prefix))
}

// modelFamily is the model family a bucket limits, such as "fable", or ""
// for a limit on all models.
export function modelFamily(key: string): string {
  if (key.startsWith(weeklyModelPrefix)) return key.slice(weeklyModelPrefix.length)
  if (key.startsWith(fiveHourModelPrefix)) return key.slice(fiveHourModelPrefix.length)
  return ''
}

export const SOURCE_CLAUDE_STATUS_LINE = 'claude-statusline'

// Window lengths of the rate limits Claude reports.
export const FIVE_HOUR_MINUTES = 300
export const WEEKLY_MINUTES = 10080

export interface Bucket {
  key: string
  used_percent?: number
  resets_at?: number
  window_minutes?: number
}

export interface Snapshot {
  device_id: string
  source: string
  observed_at: number
  buckets: Bucket[]
}

// Observed is a bucket together with when it was reported.
export interface Observed extends Bucket {
  observed_at: number
}

// latest merges snapshots reported by any device for one account into each
// bucket's current value. The newest reading wins, except that a
// statusLine reading, which can be long out of date, only replaces the
// current value when it is newer and reports more usage of the same window
// or a later window.
export function latest(snapshots: Snapshot[]): Map<string, Observed> {
  const out = new Map<string, Observed>()
  const stale: Observed[] = []
  for (const s of snapshots) {
    for (const b of s.buckets) {
      const o: Observed = { ...b, observed_at: s.observed_at }
      if (s.source === SOURCE_CLAUDE_STATUS_LINE) {
        stale.push(o)
        continue
      }
      const cur = out.get(b.key)
      if (!cur || o.observed_at > cur.observed_at) out.set(b.key, o)
    }
  }
  stale.sort((a, b) => a.observed_at - b.observed_at)
  for (const o of stale) {
    const cur = out.get(o.key)
    if (!cur || statusLineReplaces(o, cur)) out.set(o.key, o)
  }
  return out
}

// sameWindowSlack absorbs the jitter in a window's reported reset time.
const sameWindowSlack = 60_000

function statusLineReplaces(next: Observed, cur: Observed): boolean {
  if (!(next.observed_at > cur.observed_at)) return false
  if (next.resets_at == null || cur.resets_at == null || next.used_percent == null || cur.used_percent == null) return true
  const d = next.resets_at - cur.resets_at
  if (d > sameWindowSlack) return true // a later window
  if (d < -sameWindowSlack) return false // an earlier window
  return next.used_percent > cur.used_percent
}

// hasReset reports whether the window closed after the observation, in which
// case the reported percentage no longer applies.
export function hasReset(o: Bucket, now: number): boolean {
  return o.resets_at != null && now >= o.resets_at
}

// window returns the span the bucket covers: the window_minutes before
// resets_at, ending no later than now. Without a reset time it is the
// window_minutes before now.
export function window(o: Bucket, now: number): [start: number, end: number] {
  const length = (o.window_minutes ?? 0) * 60_000
  if (o.resets_at != null) return [o.resets_at - length, Math.min(o.resets_at, now)]
  return [now - length, now]
}

// fromWire reads a bucket as the sync API and the quota_snapshots table
// carry it, with an RFC 3339 reset time.
export function fromWire(b: { key: string; used_percent?: number; resets_at?: string; window_minutes?: number }): Bucket {
  return { key: b.key, used_percent: b.used_percent, resets_at: b.resets_at ? Date.parse(b.resets_at) : undefined, window_minutes: b.window_minutes }
}
