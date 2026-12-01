// An account's plan limits measured against its recorded demand, and that
// demand replayed under other plans. Mirrors internal/server/query/capacity.go.
import { PROVIDER_ANTHROPIC, resolvePlanAt } from '../account'
import { cost } from '../attribution'
import { iso, parseRFC3339 } from '../core'
import { BUCKET_FIVE_HOUR, BUCKET_WEEKLY, SOURCE_CLAUDE_STATUS_LINE } from '../quota/quota'
import * as quota from '../quota/capacity'
import { resetStarted } from './overview'
import { periodByID, span } from './usage'
import * as store from '../storage/capacity-reads'
import { members as accountMembers } from '../storage/reads'
import {
  CapacityReasonUnsupportedProvider,
  QueryFrom,
  QueryPeriod,
  QueryTo,
  type CalibrationRow,
  type CapacityMultiple,
  type CapacityReport,
  type FiveHourResult,
  type ObservedWindow,
  type SaturationRow,
  type ScenarioMember,
  type WeeklyResult,
} from '../syncapi'

const hour = 3600_000
const day = 24 * hour

// capacityLookback is how far back readings and demand calibrate a plan's
// limits. A week more of demand covers the window a reading from its start
// began in.
const capacityLookback = 90 * day

// The limit kinds Claude Code logs that a plan's limits count.
export const LIMIT_FIVE_HOUR = '5h'
export const LIMIT_WEEKLY = 'weekly'


// PERIOD_CUSTOM is the period a report names when it covers a range the
// caller chose and not one of the presets.
export const PERIOD_CUSTOM = 'custom'

// Range is the span [start, end) a capacity report covers, named by period.
export interface Range {
  period: string
  start: number
  end: number
}

// presetRange is the span of the period named id, ending now.
export function presetRange(id: string, now: number): Range {
  const p = periodByID(id)
  return { period: p.id, start: now - span(p), end: now }
}

// rangeFromQuery is the range a request asks for: from and to, RFC 3339
// instants, when it gives them, else the preset its period names. A custom
// range is clamped to the calibration window, which ends now. null is a
// custom range that is unreadable, empty or ends before the window begins.
export function rangeFromQuery(q: URLSearchParams, now: number): Range | null {
  const rawFrom = q.get(QueryFrom) ?? ''
  const rawTo = q.get(QueryTo) ?? ''
  if (rawFrom === '' && rawTo === '') return presetRange(q.get(QueryPeriod) ?? '', now)
  let from = parseRFC3339(rawFrom)
  let to = parseRFC3339(rawTo)
  if (Number.isNaN(from) || Number.isNaN(to) || !(from < to)) return null
  to = Math.min(to, now)
  from = Math.max(from, now - capacityLookback)
  if (!(from < to)) return null
  return { period: PERIOD_CUSTOM, start: from, end: to }
}

// capacityScenarios are the plans the recorded demand is replayed under: one
// plan for everyone, one for each member, and a larger one for everyone.
const capacityScenarios = [
  { id: 'shared_max5', plan: 'max 5x', shared: true },
  { id: 'separate_max5', plan: 'max 5x', shared: false },
  { id: 'shared_max20', plan: 'max 20x', shared: true },
]

// hit is a logged limit as the report lists it, at in Unix milliseconds.
interface Hit {
  at: number
  kind: string
  evidence: string
  plan: string
  member: string
}

// accountCapacity measures an account's plan limits against its recorded
// demand and replays that demand under other plans, over a range. Demand is
// each official request's API-equivalent cost, a weight and not a bill.
export async function accountCapacity(db: D1Database, accountID: string, span: Range, now: number): Promise<CapacityReport> {
  const acc = await store.account(db, accountID)
  if (!acc) throw new Error(`account ${JSON.stringify(accountID)}: not found`)
  const members = await accountMembers(db, accountID)
  const persons = await store.persons(db)
  const plans = await store.planHistory(db, accountID)
  const history = now - capacityLookback
  const events = await store.accountDemandEvents(db, accountID, history - quota.WEEKLY_SPAN, now)

  const { start, end } = span
  const report: CapacityReport = {
    account_id: acc.id,
    account_label: acc.label,
    provider: acc.provider,
    current_plan: acc.plan_type,
    period: span.period,
    start: iso(start),
    end: iso(end),
    reason: undefined,
    demand: { tokens: 0, requests: 0, cost_usd: 0, rolling_peak_usd: 0, rolling_peak_at: '' },
    members: [],
    plans: plans.map((p) => ({
      id: p.id,
      plan_type: p.plan_type,
      effective_at: iso(p.effective_at),
      ended_at: iso(p.ended_at),
      reason: p.reason,
      source: p.source,
      precision: p.precision,
    })),
    calibration: [],
    multiples: [],
    windows: [],
    saturation: [],
    scenarios: [],
    readings: [],
    borderline_percent: quota.BORDERLINE_PERCENT,
    limit_hits: [],
  }

  const d = newDemand(events, start, end)
  const rolling = quota.rolling(d.all, start, end, quota.FIVE_HOUR_SPAN)
  report.demand = { tokens: d.tokens, requests: d.requests, cost_usd: d.cost, rolling_peak_usd: rolling.peak, rolling_peak_at: iso(rolling.peakAt) }
  const names = new Map(persons.map((p) => [p.id, p.display_name]))
  const nameOf = (id: string) => names.get(id) ?? ''
  // Members are listed even without demand; so is anyone who used the
  // account in the period and has since left it.
  const personIDs = members.map((m) => m.person_id)
  for (const id of d.personRequests.keys()) if (!personIDs.includes(id)) personIDs.push(id)
  personIDs.sort((a, b) => (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0))
  const memberRolling = new Map<string, quota.RollingUsage>()
  for (const id of personIDs) {
    const r = quota.rolling(d.byPerson.get(id) ?? [], start, end, quota.FIVE_HOUR_SPAN)
    memberRolling.set(id, r)
    report.members.push({
      person_id: id,
      name: nameOf(id),
      tokens: d.personTokens.get(id) ?? 0,
      requests: d.personRequests.get(id) ?? 0,
      cost_usd: d.personCost.get(id) ?? 0,
      rolling_peak_usd: r.peak,
    })
  }
  report.members.sort((a, b) => b.cost_usd - a.cost_usd)

  if (acc.provider !== PROVIDER_ANTHROPIC) {
    report.reason = CapacityReasonUnsupportedProvider
    return report
  }

  const snaps = await store.historicalSnapshots(db, accountID, history, now)
  const planAt = (t: number, snapshotPlan: string): string => {
    const p = resolvePlanAt(plans, t)
    return quota.normalizePlan(p !== '' ? p : snapshotPlan)
  }
  // A window that began before the period can hold a hit of its own start.
  const limitEvents = await store.historicalLimitEvents(db, accountID, start - quota.FIVE_HOUR_SPAN, end)
  const hits: Hit[] = limitEvents.map((l) => ({
    at: l.occurred_at,
    kind: l.kind,
    evidence: l.evidence,
    plan: planAt(l.occurred_at, ''),
    member: l.person_name,
  }))
  for (const h of [...hits].reverse()) {
    if (h.at >= start) report.limit_hits.push({ at: iso(h.at), kind: h.kind, evidence: h.evidence || undefined, plan: h.plan, member: h.member })
  }
  const fiveHourReadings = readings(snaps, BUCKET_FIVE_HOUR, quota.FIVE_HOUR_SPAN)
  const weeklyReadings = readings(snaps, BUCKET_WEEKLY, quota.WEEKLY_SPAN)
  report.readings = readingSeries(fiveHourReadings, start, end)
  const fiveHour = quota.fiveHourWindows(fiveHourReadings, planAt, d.all)
  const weekly = quota.weeklyWindows(weeklyReadings, plans, d.all)
  const fiveHourCal = quota.calibrate(fiveHour)
  const weeklyCal = quota.calibrate(weekly)

  // Go appends two possibly empty lists, which leaves null when both are.
  report.calibration = orNull([...calibrationRows(BUCKET_FIVE_HOUR, fiveHourCal), ...calibrationRows(BUCKET_WEEKLY, weeklyCal)])
  report.multiples = multiples(fiveHourCal, weeklyCal)
  report.windows = observedWindows(fiveHour, fiveHourCal, hits, start, end)
  report.saturation = orNull([
    ...saturationRows(BUCKET_FIVE_HOUR, fiveHour, hits, LIMIT_FIVE_HOUR, start, end),
    ...saturationRows(BUCKET_WEEKLY, weekly, hits, LIMIT_WEEKLY, start, end),
  ])

  let anchor = 0
  if (weeklyReadings.length > 0) {
    anchor = weeklyReadings.reduce((latest, r) => (r.observedAt > latest.observedAt ? r : latest)).resetsAt
  }
  for (const sc of capacityScenarios) {
    const [fiveRate, fiveBasis] = quota.fiveHourRate(sc.plan, fiveHourCal)
    const [weekRate, weekBasis] = quota.weeklyRate(sc.plan, weeklyCal)
    const replay = (demand: quota.Demand[], rolling: quota.RollingUsage): [FiveHourPart, WeeklyPart] => {
      let part = emptyFiveHourPart()
      const weeks: WeeklyPart = { series: [] }
      if (fiveBasis !== quota.BASIS_INSUFFICIENT) {
        // A rate is percent per USD, so it also turns the rolling demand
        // into percent of the limit.
        const [sessions, series] = quota.replaySessionsSeries(demand, 100 / fiveRate, quota.FIVE_HOUR_SPAN, start, end)
        part = { replay: sessions, series, rollingPeak: rolling.peak * fiveRate, rollingP50: rolling.p50 * fiveRate, rollingP95: rolling.p95 * fiveRate }
      }
      if (weekBasis !== quota.BASIS_INSUFFICIENT) {
        ;[weeks.replays, weeks.series] = quota.replayWeeklySeries(demand, 100 / weekRate, anchor, start, end)
      }
      return [part, weeks]
    }
    if (sc.shared) {
      const [part, weeks] = replay(d.all, rolling)
      report.scenarios.push({
        id: sc.id,
        plan: sc.plan,
        shared: sc.shared,
        five_hour: fiveHourResult(part, fiveBasis, fiveRate),
        weekly: weeklyResult(weekBasis, weekRate, weeks.replays, weeks.series),
      })
      continue
    }
    let total = emptyFiveHourPart()
    const allWeeks: (quota.WeeklyReplay[] | undefined)[] = []
    const scenarioMembers: ScenarioMember[] = []
    for (const id of personIDs) {
      const [part, weeks] = replay(d.byPerson.get(id) ?? [], memberRolling.get(id)!)
      total = mergeParts(total, part)
      allWeeks.push(weeks.replays)
      scenarioMembers.push({
        person_id: id,
        name: nameOf(id),
        five_hour: fiveHourResult(part, fiveBasis, fiveRate),
        weekly: weeklyResult(weekBasis, weekRate, weeks.replays, weeks.series),
      })
    }
    report.scenarios.push({
      id: sc.id,
      plan: sc.plan,
      shared: sc.shared,
      five_hour: fiveHourResult(total, fiveBasis, fiveRate),
      weekly: weeklyResult(weekBasis, weekRate, quota.worstWeekly(...allWeeks), []),
      members: scenarioMembers.length > 0 ? scenarioMembers : undefined,
    })
  }
  return report
}

function orNull<T>(rows: T[]): T[] | null {
  return rows.length > 0 ? rows : null
}

// Demand is an account's recorded official requests. all and byPerson are
// the weights over the whole lookback, oldest first; the totals count only
// the period.
interface Demand {
  all: quota.Demand[]
  byPerson: Map<string, quota.Demand[]>
  tokens: number
  cost: number
  requests: number
  personTokens: Map<string, number>
  personCost: Map<string, number>
  personRequests: Map<string, number>
}

function newDemand(events: store.DemandEvent[], start: number, end: number): Demand {
  const d: Demand = {
    all: [],
    byPerson: new Map(),
    tokens: 0,
    cost: 0,
    requests: 0,
    personTokens: new Map(),
    personCost: new Map(),
    personRequests: new Map(),
  }
  for (const e of events) {
    // A third-party model never counts against the quota.
    if (e.third_party) continue
    const c = cost(e.model, e.tokens)
    if (e.occurred_at >= start && e.occurred_at < end) {
      const tokens = e.tokens.input + e.tokens.cached_input + e.tokens.cache_write + e.tokens.output
      d.tokens += tokens
      d.cost += c
      d.requests++
      d.personTokens.set(e.person_id, (d.personTokens.get(e.person_id) ?? 0) + tokens)
      d.personCost.set(e.person_id, (d.personCost.get(e.person_id) ?? 0) + c)
      d.personRequests.set(e.person_id, (d.personRequests.get(e.person_id) ?? 0) + 1)
    }
    // A request of a model without a price carries no weight.
    if (c > 0) {
      const w = { at: e.occurred_at, weight: c }
      d.all.push(w)
      const own = d.byPerson.get(e.person_id)
      if (own) own.push(w)
      else d.byPerson.set(e.person_id, [w])
    }
  }
  return d
}

// readings are the provider's own reports of a limit window's use. A
// statusLine figure can be older than the moment it was observed, so it
// would blur where a window's use stood. A reading of a window that has not
// started reports its reset a full window away, so it describes no use.
function readings(snaps: store.HistoricalSnapshot[], key: string, span: number): quota.Reading[] {
  const out: quota.Reading[] = []
  for (const s of snaps) {
    if (s.source === SOURCE_CLAUDE_STATUS_LINE) continue
    for (const b of s.buckets) {
      if (b.key !== key || b.used_percent == null || b.resets_at == null || b.window_minutes == null) continue
      if (b.resets_at - s.observed_at > span - resetStarted) continue
      out.push({ observedAt: s.observed_at, resetsAt: b.resets_at, usedPercent: b.used_percent, snapshotPlan: s.plan_type })
    }
  }
  return out
}

// readingSeries is the provider's 5-hour readings within the period, as the
// series of what the limit's use actually was.
function readingSeries(readings: quota.Reading[], start: number, end: number): [number, number][] {
  const points = readings
    .filter((r) => r.observedAt >= start && r.observedAt < end)
    .map((r) => ({ at: r.observedAt, percent: r.usedPercent }))
    .sort((a, b) => a.at - b.at)
  return seriesDTO(quota.thinSeries(points))
}

function byPlan(a: { plan: string }, b: { plan: string }): number {
  return a.plan < b.plan ? -1 : a.plan > b.plan ? 1 : 0
}

function calibrationRows(key: string, cal: Map<string, quota.Calibration>): CalibrationRow[] {
  const rows: CalibrationRow[] = []
  for (const [plan, c] of cal) {
    rows.push({ bucket: key, plan, samples: c.samples, rate: c.median, rate_min: c.min, rate_max: c.max, capacity_usd: 100 / c.median })
  }
  return rows.sort(byPlan)
}

// multiples is how much more of a limit Max 20x measured than Max 5x, where
// both are measured.
function multiples(fiveHour: Map<string, quota.Calibration>, weekly: Map<string, quota.Calibration>): CapacityMultiple[] {
  const out: CapacityMultiple[] = []
  const [k5, b5] = quota.fiveHourRate('max 5x', fiveHour)
  const [k20, b20] = quota.fiveHourRate('max 20x', fiveHour)
  if (b5 === quota.BASIS_MEASURED && b20 === quota.BASIS_MEASURED) {
    const official = quota.planMultiple('max 20x')! / quota.planMultiple('max 5x')!
    out.push({ bucket: BUCKET_FIVE_HOUR, observed: k5 / k20, official })
  }
  const [w5, wb5] = quota.weeklyRate('max 5x', weekly)
  const [w20, wb20] = quota.weeklyRate('max 20x', weekly)
  if (wb5 === quota.BASIS_MEASURED && wb20 === quota.BASIS_MEASURED) {
    out.push({ bucket: BUCKET_WEEKLY, observed: w5 / w20, official: 0 })
  }
  return out
}

// inPeriod is whether a window overlaps the period.
function inPeriod(w: quota.Window, start: number, end: number): boolean {
  return w.resetsAt > start && w.start < end
}

// observedWindows lists the period's 5-hour windows, newest first, each with
// what its plan's measured rate predicts for the demand recorded in it, and
// whether a 5-hour limit was logged inside it.
function observedWindows(windows: quota.Window[], cal: Map<string, quota.Calibration>, hits: Hit[], start: number, end: number): ObservedWindow[] {
  const out: ObservedWindow[] = []
  for (const w of windows) {
    if (!inPeriod(w, start, end)) continue
    let predicted: number | undefined
    if (w.plan !== '') {
      const [rate, basis] = quota.fiveHourRate(w.plan, cal)
      if (basis === quota.BASIS_MEASURED) predicted = w.costAtMax * rate
    }
    const limitHit = hits.some((h) => h.kind === LIMIT_FIVE_HOUR && h.at >= w.start && h.at < w.resetsAt)
    out.push({
      start: iso(w.start),
      resets_at: iso(w.resetsAt),
      plan: w.plan,
      max_percent: w.maxUsed,
      saturated: w.saturated,
      first_full: iso(w.firstFull),
      cost_usd: w.costAtMax,
      predicted_percent: predicted,
      excluded: w.excluded || undefined,
      limit_hit: limitHit || undefined,
    })
  }
  return out.reverse()
}

// saturationRows counts the period's windows by plan, how many of them
// reached 100%, and the hits of a limit kind logged under the plan.
function saturationRows(key: string, windows: quota.Window[], hits: Hit[], kind: string, start: number, end: number): SaturationRow[] {
  const counts = new Map<string, SaturationRow>()
  const rowOf = (plan: string): SaturationRow => {
    let row = counts.get(plan)
    if (!row) {
      row = { bucket: key, plan, windows: 0, saturated: 0, hits: 0 }
      counts.set(plan, row)
    }
    return row
  }
  for (const w of windows) {
    if (!inPeriod(w, start, end)) continue
    const row = rowOf(w.plan)
    row.windows++
    if (w.saturated) row.saturated++
  }
  for (const h of hits) {
    if (h.kind === kind && h.at >= start) rowOf(h.plan).hits++
  }
  return [...counts.values()].sort(byPlan)
}

// FiveHourPart is one limit's 5-hour replay, its rolling figures in percent
// of the limit.
interface FiveHourPart {
  replay: quota.SessionReplay
  series: quota.SeriesPoint[]
  rollingPeak: number
  rollingP50: number
  rollingP95: number
}

function emptyFiveHourPart(): FiveHourPart {
  return { replay: quota.emptyReplay(), series: [], rollingPeak: 0, rollingP50: 0, rollingP95: 0 }
}

// mergeParts combines the parts of separate limits; the rolling figures take
// the worst of them, and the sum has no series.
function mergeParts(p: FiveHourPart, o: FiveHourPart): FiveHourPart {
  return {
    replay: quota.mergeReplays(p.replay, o.replay),
    series: [],
    rollingPeak: Math.max(p.rollingPeak, o.rollingPeak),
    rollingP50: Math.max(p.rollingP50, o.rollingP50),
    rollingP95: Math.max(p.rollingP95, o.rollingP95),
  }
}

function fiveHourResult(p: FiveHourPart, basis: quota.Basis, rate: number): FiveHourResult {
  const res: FiveHourResult = {
    basis,
    capacity_usd: 0,
    fit: undefined,
    windows: 0,
    hit_windows: 0,
    first_hit: undefined,
    peak_percent: 0,
    blocked_percent: 0,
    rolling_peak_percent: 0,
    rolling_p50_percent: 0,
    rolling_p95_percent: 0,
    series: undefined,
  }
  if (basis === quota.BASIS_INSUFFICIENT) return res
  res.capacity_usd = 100 / rate
  res.fit = quota.fit(p.replay.peakPercent)
  res.windows = p.replay.windows
  res.hit_windows = p.replay.hitWindows
  res.first_hit = iso(p.replay.firstHit)
  res.peak_percent = p.replay.peakPercent
  res.blocked_percent = quota.blockedPercent(p.replay)
  res.rolling_peak_percent = p.rollingPeak
  res.rolling_p50_percent = p.rollingP50
  res.rolling_p95_percent = p.rollingP95
  res.series = omitEmpty(seriesDTO(p.series))
  return res
}

// WeeklyPart is one limit's weekly replay and its use over time.
interface WeeklyPart {
  replays?: quota.WeeklyReplay[]
  series: quota.SeriesPoint[]
}

// seriesDTO is a series as [unix seconds, percent to a tenth] points, which
// keeps a month of them small.
function seriesDTO(points: quota.SeriesPoint[]): [number, number][] {
  return points.map((p) => [Math.floor(p.at / 1000), Math.round(p.percent * 10) / 10])
}

// omitEmpty leaves out an empty series, as Go's omitempty does.
function omitEmpty(series: [number, number][]): [number, number][] | undefined {
  return series.length > 0 ? series : undefined
}

function weeklyResult(basis: quota.Basis, rate: number, weeks: quota.WeeklyReplay[] | undefined, series: quota.SeriesPoint[]): WeeklyResult {
  const res: WeeklyResult = {
    basis,
    capacity_usd: 0,
    fit: undefined,
    peak_percent: 0,
    hit_windows: 0,
    windows: [],
    series: omitEmpty(seriesDTO(series)),
  }
  if (basis === quota.BASIS_INSUFFICIENT) return res
  res.capacity_usd = 100 / rate
  for (const w of weeks ?? []) {
    if (w.hitAt !== undefined) res.hit_windows++
    res.peak_percent = Math.max(res.peak_percent, w.peakPercent)
    res.windows.push({ start: iso(w.start), end: iso(w.end), peak_percent: w.peakPercent, hit_at: iso(w.hitAt) })
  }
  res.fit = quota.fit(res.peak_percent)
  return res
}
