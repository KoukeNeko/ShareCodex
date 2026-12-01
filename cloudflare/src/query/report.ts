// One member's usage report for the popup's usage view, ported from the Go
// server's internal/server/query/report.go. Times are Unix milliseconds.
import { SPEED_FAST, speedCostParts, total, type Parts } from '../attribution'
import { iso } from '../core'
import * as st from '../storage/reads'
import type * as api from '../syncapi'
import { cmp, emptyTotals, modelKey } from './overview'
import { addTotals, tokens, type Period } from './usage'

const hour = 3600_000
const day = 24 * hour

// REPORT_PERIODS are the spans the popup's usage view offers.
export const REPORT_PERIODS: Period[] = [
  { id: '24h', hours: 24, days: 0 },
  { id: '7d', hours: 0, days: 7 },
  { id: '30d', hours: 0, days: 30 },
  { id: '90d', hours: 0, days: 90 },
]

// reportPeriodByID is the report period named id, 7 days when id names none.
export function reportPeriodByID(id: string): Period {
  return REPORT_PERIODS.find((p) => p.id === id) ?? REPORT_PERIODS[1]
}

// isTimeZone reports whether zone names an IANA time zone. Go's
// LoadLocation takes no UTC offsets, which Intl does.
export function isTimeZone(zone: string): boolean {
  if (!/^[A-Za-z]/.test(zone)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch (err) {
    if (err instanceof RangeError) return false
    throw err
  }
}

// Offset is a zone's UTC offset at an instant, in milliseconds.
type Offset = (t: number) => number

export function zoneOffset(zone: string): Offset {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  })
  return (t) => {
    const p: Record<string, number> = {}
    for (const part of f.formatToParts(t)) p[part.type] = Number(part.value)
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000
  }
}

// goDate is the instant of a wall-clock time (given as if it were UTC) the
// way Go's time.Date resolves it: a time skipped or repeated by a
// transition takes the offset in effect at the wall time read as UTC,
// corrected once.
function goDate(wall: number, off: Offset): number {
  return wall - off(wall - off(wall))
}

// pgDate is the instant of a wall-clock time (given as if it were UTC) the
// way Postgres's timestamp AT TIME ZONE resolves it: a time repeated by a
// fall-back takes the later instant, one skipped by a spring-forward the
// offset from before it.
function pgDate(wall: number, off: Offset): number {
  const before = off(wall - day)
  const after = off(wall + day)
  return wall - (off(wall - after) === after ? after : before)
}

// truncate cuts an instant's wall-clock time in the zone to its hour or
// day, returning the wall time as if it were UTC.
function truncate(t: number, unit: number, off: Offset): number {
  const wall = t + off(t)
  return wall - (((wall % unit) + unit) % unit)
}

// reportStart is where a report over period ending at now starts, with the
// length of its bins: the last 24 whole hours for a day, else the last
// whole days, today included.
function reportStart(period: Period, now: number, off: Offset): [start: number, bin: number] {
  if (period.days === 0) return [goDate(truncate(now, hour, off), off) - (period.hours - 1) * hour, hour]
  return [goDate(truncate(now, day, off) - (period.days - 1) * day, off), day]
}

// report is one member's usage over a period for the popup's usage view,
// binned by hour over a day and by day otherwise in zone. viewerID is the
// person asking. It is null when the member does not exist.
export async function report(
  db: D1Database,
  viewerID: string,
  personID: string,
  period: Period,
  f: st.ReportFilter,
  zone: string,
  now: number,
): Promise<api.UsageReport | null> {
  const p = await st.person(db, personID)
  if (!p) return null
  const off = zoneOffset(zone)
  const [start, bin] = reportStart(period, now, off)
  const rows = binRows(await st.personReportSlots(db, personID, start, now, f), bin, off)
  const sessions = await st.personSessions(db, personID, start, now, f)
  const devices = await st.personDevices(db, personID)

  const out: api.UsageReport = {
    person_id: p.id,
    name: p.display_name,
    is_you: p.id === viewerID,
    period: period.id,
    start: iso(start),
    end: iso(now),
    bin_minutes: bin / 60_000,
    total: emptyTotals(),
    sessions: 0,
    cost: { input: 0, cached_input: 0, cache_write: 0, output: 0, cache_savings: 0 },
    speeds: [],
    products: [],
    models: [],
    series: [],
    devices: [],
  }
  const speeds = new Map<string, api.SpeedUsage>()
  const products = new Map<string, api.ProductUsage>()
  const models = new Map<string, api.ReportModel>()
  const points = new Map<string, api.UsagePoint & { at: number }>()
  for (const r of rows) {
    const n = r.input + r.cached_input + r.cache_write + r.output
    const key = r.product + '\x00' + modelKey(r.model, r.gateway) + '\x00' + (r.third_party ? '1' : '0')
    let m = models.get(key)
    if (!m) {
      m = { model: r.model, gateway: r.gateway || undefined, product: r.product, third_party: r.third_party || undefined, totals: emptyTotals() }
      models.set(key, m)
    }
    if (r.third_party) {
      // Like memberUsage: shown by its tokens, outside the totals.
      addTotals(m.totals, r, 0)
      continue
    }
    const c = speedCostParts(r.model, r.speed, r)
    addParts(out.cost, c)
    const usd = total(c)
    addTotals(out.total, r, usd)
    addTotals(m.totals, r, usd)

    const pu = products.get(r.product) ?? products.set(r.product, { product: r.product, sessions: 0, totals: emptyTotals() }).get(r.product)!
    addTotals(pu.totals, r, usd)

    const speed = r.speed === SPEED_FAST ? SPEED_FAST : 'standard'
    const su = speeds.get(speed) ?? speeds.set(speed, { speed, tokens: 0, cost_usd: 0 }).get(speed)!
    su.tokens += n
    su.cost_usd += usd

    const pk = r.bin + '\x00' + r.product
    const pt = points.get(pk) ?? points.set(pk, { start: iso(r.bin), product: r.product, tokens: 0, cost_usd: 0, at: r.bin }).get(pk)!
    pt.tokens += n
    pt.cost_usd += usd
  }

  for (const [product, n] of sessions) {
    out.sessions += n
    const pu = products.get(product)
    if (pu) pu.sessions = n
  }
  for (const s of ['standard', SPEED_FAST]) {
    const su = speeds.get(s)
    if (su) out.speeds.push(su)
  }
  out.products = [...products.values()].sort((a, b) => tokens(b.totals) - tokens(a.totals) || cmp(a.product, b.product))
  out.models = [...models.values()].sort(
    (a, b) => tokens(b.totals) - tokens(a.totals) || cmp(a.model, b.model) || cmp(a.gateway ?? '', b.gateway ?? ''),
  )
  out.series = [...points.values()]
    .sort((a, b) => a.at - b.at || cmp(a.product, b.product))
    .map(({ at: _, ...pt }) => pt)
  out.devices = devices.map((d) => ({ id: d.id, name: d.name }))
  return out
}

function addParts(into: api.CostParts, p: Parts): void {
  into.input += p.input
  into.cached_input += p.cached_input
  into.cache_write += p.cache_write
  into.output += p.output
  into.cache_savings += p.cache_savings
}

type ReportRow = Omit<st.ReportSlotRow, 'slot'> & { bin: number }

// binRows sums slots into the zone's hours or days, each starting where
// Postgres's date_trunc(unit, occurred_at AT TIME ZONE zone) AT TIME ZONE
// zone puts it, as the Go server bins them.
//
// shortcut: assumes the zone's offsets and transitions fall on a quarter
// hour, true of every zone since 1979; group by minute if one ever does not.
function binRows(slots: st.ReportSlotRow[], unit: number, off: Offset): ReportRow[] {
  const bins = new Map<number, number>()
  const out = new Map<string, ReportRow>()
  for (const { slot, ...s } of slots) {
    let b = bins.get(slot)
    if (b === undefined) {
      b = pgDate(truncate(slot, unit, off), off)
      bins.set(slot, b)
    }
    const key = [b, s.product, s.model, s.gateway, s.speed, s.third_party].join('\x00')
    const r = out.get(key)
    if (!r) {
      out.set(key, { ...s, bin: b })
      continue
    }
    r.input += s.input
    r.cached_input += s.cached_input
    r.cache_write += s.cache_write
    r.output += s.output
    r.reasoning_output = (r.reasoning_output ?? 0) + (s.reasoning_output ?? 0)
    r.requests += s.requests
  }
  return [...out.values()]
}
