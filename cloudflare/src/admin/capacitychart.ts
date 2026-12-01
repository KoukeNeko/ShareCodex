// The capacity page's charts, ported from capacitychart.go: a limit's
// predicted use over the report's period on the SVG of the usage charts, a
// step line for each limit replayed, the provider's readings as dots, the
// 100% line, the borderline, and the limits Claude Code logged. X positions
// are percentages of the width; times are Unix milliseconds.
import { LIMIT_FIVE_HOUR, LIMIT_WEEKLY } from '../query/capacity'
import { BASIS_INSUFFICIENT } from '../quota/capacity'
import type * as api from '../syncapi'
import type { Dict } from './i18n'
import { slotFor } from './view'
import type { ChartPoint } from './views/account'
import { codeText, formatFixed, percent } from './views/html'

export type CapacityBucket = 'fiveHour' | 'weekly'

export interface CapacityChart {
  title: string
  bucket: CapacityBucket
  lines: CapacityLine[]
  // actual is the readings, each a dot: a zero-length stroke with round caps
  // stays round under the view box's uneven scaling.
  actual: string
  limits: { x: number; at: number }[]
  // plans are the spans each plan was in effect, drawn where the period saw
  // more than one.
  plans: { x: number; w: number; plan: string; shade: boolean }[]
  // y100 and y80 are where the limit and the borderline fall, yzero the
  // baseline.
  y100: number
  y80: number
  yzero: number
  borderline: number
  // top is the axis's top, in percent: 100, or the highest use past it.
  top: number
  points: ChartPoint[]
  ticks: number[]
  tick_format: string
  time_format: string
}

export interface CapacityLine {
  name: string
  slot: string
  path: string
  // points are [unix seconds, percent].
  points: [number, number][]
}

// hoverSlices is how many spans a chart's tips divide the period into.
const hoverSlices = 60

const chartHeight = 100

// capacityCharts is a chart for each scenario that replayed the bucket.
// Separate limits draw a line for each member, in the colors of the model
// lists; a shared one draws a single line.
export function capacityCharts(r: api.CapacityReport, t: Dict, bucket: CapacityBucket): CapacityChart[] {
  const charts: CapacityChart[] = []
  for (const sc of r.scenarios) {
    const lines: CapacityLine[] = []
    const add = (name: string, slot: string, five: api.FiveHourResult, week: api.WeeklyResult) => {
      const result = bucket === 'weekly' ? week : five
      if (result.basis !== BASIS_INSUFFICIENT) lines.push({ name, slot, path: '', points: result.series ?? [] })
    }
    if (sc.shared) add(t.predicted, 'a', sc.five_hour, sc.weekly)
    sc.members?.forEach((m, i) => add(m.name, slotFor(i), m.five_hour, m.weekly))
    if (lines.length > 0) charts.push(newCapacityChart(r, t, bucket, codeText(t, 'scenario', sc.id), lines))
  }
  return charts
}

function newCapacityChart(r: api.CapacityReport, t: Dict, bucket: CapacityBucket, title: string, lines: CapacityLine[]): CapacityChart {
  const startMs = Date.parse(r.start)
  const endMs = Date.parse(r.end)
  // The replay's series are in Unix seconds.
  const start = Math.floor(startMs / 1000)
  const end = Math.floor(endMs / 1000)
  const days = endMs - startMs > 24 * 3600_000
  const peak = Math.max(0, ...lines.flatMap((l) => l.points.map((p) => p[1])))
  const top = Math.max(100, Math.ceil(peak / 10) * 10)
  const x = (at: number) => Math.min(100, Math.max(0, ((at - start) / (end - start)) * 100))
  const y = (pct: number) => chartHeight - (pct / top) * (chartHeight - 4) - 1
  const svg = (at: number) => formatFixed((x(at) * 1000) / 100, 1)

  // A step line holds each point's use until the next, which is how the
  // replay counts it.
  for (const l of lines) {
    l.path = l.points.map((p, i) => (i === 0 ? `M${svg(p[0])},${formatFixed(y(p[1]), 1)}` : `H${svg(p[0])}V${formatFixed(y(p[1]), 1)}`)).join('')
  }

  const c: CapacityChart = {
    title,
    bucket,
    lines,
    actual: '',
    limits: [],
    plans: [],
    y100: y(100),
    y80: y(r.borderline_percent),
    yzero: y(0),
    borderline: r.borderline_percent,
    top,
    points: [],
    ticks: [startMs, startMs + Math.trunc((endMs - startMs) / 2), endMs],
    tick_format: days ? 'day' : 'clock',
    time_format: days ? 'dayclock' : 'clock',
  }

  let readings: [number, number][] = []
  let kind = LIMIT_WEEKLY
  if (bucket === 'fiveHour') {
    kind = LIMIT_FIVE_HOUR
    readings = r.readings
    c.actual = readings.map((p) => `M${svg(p[0])},${formatFixed(y(p[1]), 1)}h0`).join('')
  }
  for (const h of r.limit_hits) {
    const at = Date.parse(h.at)
    if (h.kind === kind && at >= startMs && at < endMs) c.limits.push({ x: x(Math.floor(at / 1000)), at })
  }

  // Plans are banded only in a period that saw a change of plan.
  for (const p of r.plans) {
    const from = Math.max(Date.parse(p.effective_at), startMs)
    const to = Math.min(p.ended_at != null ? Date.parse(p.ended_at) : endMs, endMs)
    if (to > from) {
      const bx = x(Math.floor(from / 1000))
      c.plans.push({ x: bx, w: x(Math.floor(to / 1000)) - bx, plan: p.plan_type, shade: false })
    }
  }
  if (c.plans.length < 2) c.plans = []
  c.plans.sort((a, b) => a.x - b.x)
  c.plans.forEach((p, i) => (p.shade = i % 2 === 1))

  // Each slice of the period gets a tip with the most use each line and the
  // readings reached in it.
  const width = (end - start) / hoverSlices
  for (let i = 0; i < hoverSlices; i++) {
    const from = start + i * width
    const to = from + width
    const pt: ChartPoint = { x: (i * 100) / hoverSlices, w: 100 / hoverSlices, mid: 0, at: Math.trunc(from) * 1000, rows: [] }
    pt.mid = pt.x + pt.w / 2
    for (const l of c.lines) {
      const v = stepMax(l.points, from, to)
      if (v > 0) pt.rows.push({ tokens: percent(v), name: l.name, via: '', slot: l.slot, dashed: false })
    }
    const reached = readings.filter((p) => p[0] >= from && p[0] < to)
    if (reached.length > 0) pt.rows.push({ tokens: percent(Math.max(0, ...reached.map((p) => p[1]))), name: t.actual, via: '', slot: 'x', dashed: false })
    c.points.push(pt)
  }
  return c
}

// stepMax is the most use a step series held in [from, to).
function stepMax(points: [number, number][], from: number, to: number): number {
  let i = points.findIndex((p) => p[0] > from)
  if (i < 0) i = points.length
  let most = i > 0 ? points[i - 1][1] : 0
  for (; i < points.length && points[i][0] < to; i++) most = Math.max(most, points[i][1])
  return most
}
