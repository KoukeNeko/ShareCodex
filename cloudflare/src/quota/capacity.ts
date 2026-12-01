// Claude's plan limits measured against recorded demand, and that demand
// replayed under other plans. Mirrors internal/quota/capacity.go; times and
// durations are Unix milliseconds, and an unset time is undefined.
import { intervalAt, type PlanInterval } from '../account'
import { FIVE_HOUR_MINUTES, WEEKLY_MINUTES } from './quota'

// Demand is recorded workload, not a provider's subscription accounting.
export interface Demand {
  at: number
  weight: number
}

// DemandSpan is a continuous interval where rolling demand was constant.
export interface DemandSpan {
  start: number
  end: number
  weight: number
}

// RollingUsage summarizes the sliding-window workload across [start, end].
export interface RollingUsage {
  peak: number
  peakAt: number
  p50: number
  p90: number
  p95: number
  p99: number
  spans: DemandSpan[]
}

// seconds is a duration in seconds the way Go's Duration.Seconds computes
// it, so percentile thresholds compare alike on both servers.
function seconds(ms: number): number {
  return Math.trunc(ms / 1000) + ((ms % 1000) * 1e6) / 1e9
}

// rolling measures (t-window, t] and weights percentiles by elapsed time,
// including zero-demand spans. Events before start supply the lookback.
export function rolling(events: Demand[], start: number, end: number, window: number): RollingUsage {
  const result: RollingUsage = { peak: 0, peakAt: 0, p50: 0, p90: 0, p95: 0, p99: 0, spans: [] }
  if (!(end > start) || window <= 0) return result

  const changes: { at: number; weight: number }[] = []
  for (const e of events) {
    if (e.weight <= 0 || !Number.isFinite(e.weight)) continue
    if (e.at < end && e.at + window > start) changes.push({ at: e.at, weight: e.weight }, { at: e.at + window, weight: -e.weight })
  }
  changes.sort((a, b) => a.at - b.at)

  let current = 0
  let i = 0
  for (; i < changes.length && changes[i].at <= start; i++) current += changes[i].weight
  current = Math.max(0, current)
  result.peak = current
  result.peakAt = start
  let last = start

  while (i < changes.length && changes[i].at < end) {
    const at = changes[i].at
    if (at > last) result.spans.push({ start: last, end: at, weight: current })
    for (; i < changes.length && changes[i].at === at; i++) current += changes[i].weight
    current = Math.max(0, current)
    if (current > result.peak) {
      result.peak = current
      result.peakAt = at
    }
    last = at
  }
  result.spans.push({ start: last, end, weight: current })

  const ranked = [...result.spans].sort((a, b) => a.weight - b.weight)
  const totalSeconds = seconds(end - start)
  const percentile = (p: number): number => {
    if (totalSeconds <= 0) return 0
    const threshold = totalSeconds * p
    let elapsed = 0
    for (const s of ranked) {
      elapsed += seconds(s.end - s.start)
      if (elapsed >= threshold) return s.weight
    }
    return ranked.length > 0 ? ranked[ranked.length - 1].weight : 0
  }
  result.p50 = percentile(0.5)
  result.p90 = percentile(0.9)
  result.p95 = percentile(0.95)
  result.p99 = percentile(0.99)
  return result
}

// The limit windows Claude reports, as durations.
export const FIVE_HOUR_SPAN = FIVE_HOUR_MINUTES * 60_000
export const WEEKLY_SPAN = WEEKLY_MINUTES * 60_000

// planMultiples is each Claude plan's 5-hour allowance relative to Pro, as
// Anthropic publishes it. Anthropic publishes no weekly multiple.
const planMultiples = new Map([
  ['pro', 1],
  ['max 5x', 5],
  ['max 20x', 20],
])

// knownPlans lists the plans planMultiple knows, smallest first.
export function knownPlans(): string[] {
  return [...planMultiples.keys()].sort((a, b) => planMultiples.get(a)! - planMultiples.get(b)!)
}

// normalizePlan puts a provider's plan string in the form plans are compared
// in: lower case, single spaces.
export function normalizePlan(plan: string): string {
  return plan.toLowerCase().split(/\s+/).filter(Boolean).join(' ')
}

// planMultiple is a plan's 5-hour allowance relative to Pro; undefined for a
// plan Anthropic names no multiple for.
export function planMultiple(plan: string): number | undefined {
  return planMultiples.get(normalizePlan(plan))
}

// Reading is one provider report of a limit window's use. The windows built
// from readings never mix sources whose figures can be stale.
export interface Reading {
  observedAt: number
  resetsAt: number
  // usedPercent is the share of the window's allowance used, 0 to 100.
  usedPercent: number
  // snapshotPlan is the plan the reading itself was recorded with, if any.
  snapshotPlan: string
}

// Why a window gives no calibration sample.
export const EXCLUDED_UNKNOWN_PLAN = 'unknown_plan'
export const EXCLUDED_PLAN_CHANGED = 'plan_changed'
export const EXCLUDED_NO_SAMPLE = 'no_sample'
export const EXCLUDED_LOW_COST = 'low_cost'

// minSampleUsed keeps near-empty readings, whose rounding dominates the
// ratio, out of calibration.
const minSampleUsed = 5
// MIN_SAMPLE_COST is the least demand, in USD, a window must have recorded
// to calibrate: with less, unrecorded use outweighs it.
export const MIN_SAMPLE_COST = 5

// Window is one limit window as readings observed it.
export interface Window {
  start: number
  resetsAt: number
  // plan is the one plan the whole window ran under; "" when it is unknown
  // or changed.
  plan: string
  maxUsed: number
  // maxAt is when the highest use was first read.
  maxAt?: number
  // saturated is whether any reading reached 100%, firstFull the first.
  saturated: boolean
  firstFull?: number
  // costAtMax is the demand recorded from start to maxAt, in USD.
  costAtMax: number
  // ratio is the window's measured percent per USD; zero when excluded
  // says why the window gives no sample.
  ratio: number
  excluded: string
}

function newWindow(start: number, resetsAt: number): Window {
  return { start, resetsAt, plan: '', maxUsed: 0, saturated: false, costAtMax: 0, ratio: 0, excluded: '' }
}

// resetSlack merges the reset times that readings of one window report: they
// differ by seconds, sometimes a minute.
const resetSlack = 2 * 60_000

function roundedReset(r: Reading): number {
  return Math.round(r.resetsAt / 60_000) * 60_000
}

// groupByReset splits readings into the windows they describe, each group
// oldest reading first.
function groupByReset(readings: Reading[]): Reading[][] {
  const sorted = [...readings].sort((a, b) => roundedReset(a) - roundedReset(b))
  const groups: Reading[][] = []
  for (const r of sorted) {
    const prev = groups[groups.length - 1]
    if (prev && roundedReset(r) - roundedReset(prev[prev.length - 1]) <= resetSlack) prev.push(r)
    else groups.push([r])
  }
  for (const g of groups) g.sort((a, b) => a.observedAt - b.observedAt)
  return groups
}

// resetOf is the reset time a group of readings, oldest first, settles on:
// the newest reading's.
function resetOf(group: Reading[]): number {
  return roundedReset(group[group.length - 1])
}

// firstAtOrAfter is the index of the first of chronological demand at or
// after t.
function firstAtOrAfter(demand: Demand[], t: number): number {
  let lo = 0
  let hi = demand.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (demand[mid].at < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

// sumBetween adds up the weight of demand, oldest first, from through to
// inclusive.
function sumBetween(demand: Demand[], from: number, to: number): number {
  let sum = 0
  for (let i = firstAtOrAfter(demand, from); i < demand.length && demand[i].at <= to; i++) sum += demand[i].weight
  return sum
}

// measure fills in what a window's readings, oldest first, show of it. A
// window not already excluded gives a sample from its last reading below
// 100%: the figure is exact there, where a saturated one only says "at
// least".
function measure(w: Window, readings: Reading[], demand: Demand[]): Window {
  for (const r of readings) {
    if (w.maxAt === undefined || r.usedPercent > w.maxUsed) {
      w.maxUsed = r.usedPercent
      w.maxAt = r.observedAt
    }
    if (r.usedPercent >= 100) {
      w.saturated = true
      w.firstFull ??= r.observedAt
    }
  }
  w.costAtMax = sumBetween(demand, w.start, w.maxAt!)
  if (w.excluded !== '') return w
  const sample = readings.findLast((r) => r.usedPercent >= minSampleUsed && r.usedPercent < 100)
  if (!sample) {
    w.excluded = EXCLUDED_NO_SAMPLE
    return w
  }
  const cost = sumBetween(demand, w.start, sample.observedAt)
  if (cost < MIN_SAMPLE_COST) {
    w.excluded = EXCLUDED_LOW_COST
    return w
  }
  w.ratio = sample.usedPercent / cost
  return w
}

// fiveHourWindows builds the 5-hour windows readings describe. planAt gives
// the plan at a time, given the plan a reading was recorded with; a window
// counts for a plan only if it ran under that plan from its start to its
// last reading. demand is chronological.
export function fiveHourWindows(readings: Reading[], planAt: (t: number, snapshotPlan: string) => string, demand: Demand[]): Window[] {
  return groupByReset(readings).map((group) => {
    const resetsAt = resetOf(group)
    const w = newWindow(resetsAt - FIVE_HOUR_SPAN, resetsAt)
    let plan = planAt(w.start, group[0].snapshotPlan)
    for (const r of group) {
      if (planAt(r.observedAt, r.snapshotPlan) !== plan) {
        plan = ''
        w.excluded = EXCLUDED_PLAN_CHANGED
        break
      }
    }
    if (w.excluded === '') {
      if (plan === '') w.excluded = EXCLUDED_UNKNOWN_PLAN
      else w.plan = plan
    }
    return measure(w, group, demand)
  })
}

// weeklyWindows builds the weekly windows readings describe. A plan change
// restarts the week's use with the reset time unchanged, so each plan
// interval within a week is a window of its own, starting no earlier than
// the interval. Only an interval, not a reading's own plan, is known to
// mark such a restart. demand is chronological.
export function weeklyWindows(readings: Reading[], intervals: PlanInterval[], demand: Demand[]): Window[] {
  const out: Window[] = []
  for (const group of groupByReset(readings)) {
    // Readings without an interval share the one span of an unknown plan.
    const spans: { interval?: PlanInterval; readings: Reading[] }[] = []
    for (const r of group) {
      const interval = intervalAt(intervals, r.observedAt)
      let span = spans.find((s) => s.interval?.id === interval?.id && (s.interval === undefined) === (interval === undefined))
      if (!span) {
        span = { interval, readings: [] }
        spans.push(span)
      }
      span.readings.push(r)
    }
    const resets = resetOf(group)
    for (const s of spans) {
      const w = newWindow(resets - WEEKLY_SPAN, resets)
      if (s.interval) {
        w.plan = normalizePlan(s.interval.plan_type)
        if (s.interval.effective_at > w.start) w.start = s.interval.effective_at
      } else {
        w.excluded = EXCLUDED_UNKNOWN_PLAN
      }
      out.push(measure(w, s.readings, demand))
    }
  }
  return out
}

// Calibration is the measured percent of a limit used per USD of recorded
// demand, over a plan's samples.
export interface Calibration {
  samples: number
  median: number
  min: number
  max: number
}

// calibrate summarizes the windows that gave a sample, by plan.
export function calibrate(windows: Window[]): Map<string, Calibration> {
  const ratios = new Map<string, number[]>()
  for (const w of windows) {
    if (w.excluded !== '' || !(w.ratio > 0)) continue
    const rs = ratios.get(w.plan)
    if (rs) rs.push(w.ratio)
    else ratios.set(w.plan, [w.ratio])
  }
  const out = new Map<string, Calibration>()
  for (const [plan, rs] of ratios) {
    rs.sort((a, b) => a - b)
    const mid = rs.length >> 1
    const median = rs.length % 2 === 0 ? (rs[mid - 1] + rs[mid]) / 2 : rs[mid]
    out.set(plan, { samples: rs.length, median, min: rs[0], max: rs[rs.length - 1] })
  }
  return out
}

// Basis says how a plan's rate was obtained: its own samples, another
// plan's scaled by Anthropic's published multiple between them, or neither.
export const BASIS_MEASURED = 'measured'
export const BASIS_DERIVED = 'derived'
export const BASIS_INSUFFICIENT = 'insufficient'
export type Basis = typeof BASIS_MEASURED | typeof BASIS_DERIVED | typeof BASIS_INSUFFICIENT

// The samples a plan needs for its own median to count as measured. A week
// gives one sample, so one is all a weekly rate can have.
export const MIN_FIVE_HOUR_SAMPLES = 2
export const MIN_WEEKLY_SAMPLES = 1

// fiveHourRate is the percent of a plan's 5-hour limit used per USD of
// demand. Without enough samples of its own, it is derived from the plan with
// the most samples, through the published multiple between them.
export function fiveHourRate(plan: string, cal: Map<string, Calibration>): [number, Basis] {
  plan = normalizePlan(plan)
  const own = cal.get(plan)
  if (own && own.samples >= MIN_FIVE_HOUR_SAMPLES) return [own.median, BASIS_MEASURED]
  const target = planMultiple(plan)
  if (target === undefined) return [0, BASIS_INSUFFICIENT]
  let best = ''
  for (const [p, c] of cal) {
    if (planMultiple(p) === undefined) continue
    const b = cal.get(best)
    if (!b || c.samples > b.samples || (c.samples === b.samples && p < best)) best = p
  }
  const source = cal.get(best)
  if (!source) return [0, BASIS_INSUFFICIENT]
  return [(source.median * planMultiple(best)!) / target, BASIS_DERIVED]
}

// weeklyRate is the percent of a plan's weekly limit used per USD of demand.
// No weekly multiple between plans is published, so a plan without samples
// has no rate.
export function weeklyRate(plan: string, cal: Map<string, Calibration>): [number, Basis] {
  const c = cal.get(normalizePlan(plan))
  if (c && c.samples >= MIN_WEEKLY_SAMPLES) return [c.median, BASIS_MEASURED]
  return [0, BASIS_INSUFFICIENT]
}

// How a replay's peak use of a limit reads for planning. The thresholds are
// a rule of thumb, not a provider's.
export const FIT_SAFE = 'safe'
export const FIT_BORDERLINE = 'borderline'
export const FIT_OVER = 'over'

// BORDERLINE_PERCENT is the use of a limit from which it reads as borderline.
export const BORDERLINE_PERCENT = 80

// fit classifies the highest use of a limit, in percent.
export function fit(peakPercent: number): string {
  if (peakPercent > 100) return FIT_OVER
  if (peakPercent >= BORDERLINE_PERCENT) return FIT_BORDERLINE
  return FIT_SAFE
}

// SessionReplay is recorded demand replayed against a session limit.
export interface SessionReplay {
  windows: number
  hitWindows: number
  firstHit?: number
  // peakPercent is the most use of a window's allowance, which can pass 100.
  peakPercent: number
  // total is the demand in the replayed windows and blocked the part of it
  // that came after its window's limit was hit, which the provider would
  // have refused.
  total: number
  blocked: number
}

export function emptyReplay(): SessionReplay {
  return { windows: 0, hitWindows: 0, peakPercent: 0, total: 0, blocked: 0 }
}

// blockedPercent is the share of demand that came after a limit hit.
export function blockedPercent(r: SessionReplay): number {
  return r.total <= 0 ? 0 : (r.blocked / r.total) * 100
}

// mergeReplays adds the replays of separate limits, each person's own.
export function mergeReplays(r: SessionReplay, o: SessionReplay): SessionReplay {
  let firstHit = r.firstHit
  if (firstHit === undefined || (o.firstHit !== undefined && o.firstHit < firstHit)) firstHit = o.firstHit
  return {
    windows: r.windows + o.windows,
    hitWindows: r.hitWindows + o.hitWindows,
    firstHit,
    peakPercent: Math.max(r.peakPercent, o.peakPercent),
    total: r.total + o.total,
    blocked: r.blocked + o.blocked,
  }
}

// replaySessions replays demand against a limit of capacity per session. A
// session opens with the first request after the previous one ended, and
// lasts window. Only sessions that open from from, before to, are counted;
// earlier demand only sets where sessions begin. The request that takes a
// session past capacity is the hit; demand after it is blocked. Recorded
// demand stops where the provider really refused work, so a replay can
// understate what was wanted.
export function replaySessions(demand: Demand[], capacity: number, window: number, from: number, to: number): SessionReplay {
  return replaySessionsSeries(demand, capacity, window, from, to)[0]
}

// replaySessionsSeries is replaySessions with the use of the session limit
// over time: each counted session starts at 0 with its first request, rises
// with each request and falls back to 0 where it ends.
export function replaySessionsSeries(
  demand: Demand[],
  capacity: number,
  window: number,
  from: number,
  to: number,
): [SessionReplay, SeriesPoint[]] {
  const r = emptyReplay()
  if (capacity <= 0) return [r, []]
  const series: SeriesPoint[] = []
  const stream = [...demand].sort((a, b) => a.at - b.at)

  let end: number | undefined
  let used = 0
  let counted = false
  let hit = false
  const closeSession = () => {
    if (!counted) return
    r.peakPercent = Math.max(r.peakPercent, (used / capacity) * 100)
    series.push({ at: end!, percent: 0 })
  }
  for (const d of stream) {
    if (d.weight <= 0) continue
    if (end === undefined || d.at >= end) {
      closeSession()
      end = d.at + window
      used = 0
      hit = false
      counted = d.at >= from && d.at < to
      if (counted) r.windows++
    }
    if (!counted) continue
    r.total += d.weight
    if (hit) r.blocked += d.weight
    used += d.weight
    series.push({ at: d.at, percent: (used / capacity) * 100 })
    if (!hit && used > capacity) {
      hit = true
      r.hitWindows++
      r.firstHit ??= d.at
    }
  }
  closeSession()
  return [r, thinSeries(clipSeries(series, from, to))]
}

// WeeklyReplay is recorded demand replayed against one week's limit.
export interface WeeklyReplay {
  start: number
  end: number
  peakPercent: number
  // hitAt is when the week's use first passed 100%; undefined if it did not.
  hitAt?: number
}

// replayWeekly replays demand against a weekly limit of capacity for each
// week, one reset after another from anchor, that overlaps [from, to).
export function replayWeekly(demand: Demand[], capacity: number, anchor: number, from: number, to: number): WeeklyReplay[] | undefined {
  return replayWeeklySeries(demand, capacity, anchor, from, to)[0]
}

// replayWeeklySeries is replayWeekly with each week's running use of the
// limit over time, which falls back to 0 where the week resets. demand is
// chronological.
export function replayWeeklySeries(
  demand: Demand[],
  capacity: number,
  anchor: number,
  from: number,
  to: number,
): [WeeklyReplay[] | undefined, SeriesPoint[]] {
  if (capacity <= 0 || !(to > from)) return [undefined, []]
  const series: SeriesPoint[] = []
  // The first reset after from.
  const steps = Math.floor((from - anchor) / WEEKLY_SPAN)
  const out: WeeklyReplay[] = []
  for (let end = anchor + (steps + 1) * WEEKLY_SPAN; end - WEEKLY_SPAN < to; end += WEEKLY_SPAN) {
    const w: WeeklyReplay = { start: end - WEEKLY_SPAN, end, peakPercent: 0 }
    let used = 0
    series.push({ at: w.start, percent: 0 })
    for (let i = firstAtOrAfter(demand, w.start); i < demand.length && demand[i].at < end; i++) {
      used += demand[i].weight
      series.push({ at: demand[i].at, percent: (used / capacity) * 100 })
      if (w.hitAt === undefined && used > capacity) w.hitAt = demand[i].at
    }
    w.peakPercent = (used / capacity) * 100
    out.push(w)
  }
  return [out, thinSeries(clipSeries(series, from, to))]
}

// worstWeekly combines the replays of separate limits over the same weeks:
// each week's highest use and earliest hit.
export function worstWeekly(...replays: (WeeklyReplay[] | undefined)[]): WeeklyReplay[] | undefined {
  let out: WeeklyReplay[] | undefined
  for (const r of replays) {
    if (!out) {
      out = r?.map((w) => ({ ...w }))
      continue
    }
    for (let i = 0; i < out.length; i++) {
      out[i].peakPercent = Math.max(out[i].peakPercent, r![i].peakPercent)
      const hitAt = r![i].hitAt
      if (out[i].hitAt === undefined || (hitAt !== undefined && hitAt < out[i].hitAt!)) out[i].hitAt = hitAt
    }
  }
  return out
}

// SeriesPoint is the use of a limit, in percent of its allowance, from at
// until the next point.
export interface SeriesPoint {
  at: number
  percent: number
}

// seriesMaxPoints bounds a series, so a month of requests stays small.
export const SERIES_MAX_POINTS = 2000

// thinSeries merges a chronological series down to a point per minute, and to
// at most SERIES_MAX_POINTS. Of the points merged it keeps the highest and the
// last, so a session's peak and its drop back to 0 both survive: a bucket is
// narrower than the sessions and weeks a series resets between.
export function thinSeries(points: SeriesPoint[]): SeriesPoint[] {
  points = thinBy(points, 60_000_000_000n)
  if (points.length > SERIES_MAX_POINTS) {
    // Go divides the span in nanoseconds, which leaves the width a
    // nanosecond over a whole number of microseconds.
    const span = BigInt(points[points.length - 1].at - points[0].at) * 1_000_000n
    points = thinBy(points, span / BigInt(SERIES_MAX_POINTS / 2) + 1n)
  }
  return points
}

// thinBy keeps the highest and the last point of each bucket of width
// nanoseconds.
function thinBy(points: SeriesPoint[], width: bigint): SeriesPoint[] {
  const bucketOf = (p: SeriesPoint) => (BigInt(p.at) * 1_000_000n) / width
  const out: SeriesPoint[] = []
  for (let i = 0; i < points.length; ) {
    const bucket = bucketOf(points[i])
    let peak = i
    let j = i
    for (; j < points.length && bucketOf(points[j]) === bucket; j++) {
      if (points[j].percent > points[peak].percent) peak = j
    }
    if (peak !== j - 1) out.push(points[peak])
    out.push(points[j - 1])
    i = j
  }
  return out
}

// clipSeries cuts a series to [from, to): the use at from stands for what
// came before it, and nothing from to on stays.
function clipSeries(points: SeriesPoint[], from: number, to: number): SeriesPoint[] {
  const out: SeriesPoint[] = []
  let before: SeriesPoint | undefined
  for (const p of points) {
    if (p.at < from) {
      before = p
    } else if (p.at < to) {
      if (before && p.at > from) out.push({ at: from, percent: before.percent })
      before = undefined
      out.push(p)
    }
  }
  if (before) out.push({ at: from, percent: before.percent })
  return out
}
