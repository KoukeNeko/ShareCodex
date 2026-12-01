// The account cards the overview and the public dashboard share, built from
// an overview as view.go builds them. Views carry everything a template
// needs, so the templates only lay it out.
import { modelKey } from '../query/overview'
import { BUCKET_FIVE_HOUR, BUCKET_WEEKLY, modelFamily } from '../quota/quota'
import type * as api from '../syncapi'
import type { Dict } from './i18n'
import type { AccountView, BucketView, ChartMode, ChartPoint, ChartView, MemberView, ModelView } from './views/account'
import { compactTokens, formatFixed, js, tf } from './views/html'

// modelSlots is how many models get their own color; the rest share one, as
// in the desktop popup.
const modelSlots = 4

export function slotFor(rank: number): string {
  return rank < modelSlots ? String(rank + 1) : 'o'
}

const time = (t: string) => Date.parse(t)

export function accountViews(o: api.Overview, hints: Map<string, string>, now: number, t: Dict): AccountView[] {
  return o.accounts.map((a) => {
    const av: AccountView = {
      provider: a.provider,
      label: a.label,
      plan_type: a.plan_type,
      hint: hints.get(a.id) ?? '',
      active_users: a.active_users,
      five_hour: -1,
      weekly: -1,
      buckets: [],
    }
    for (const b of a.buckets) {
      const bv = newBucketView(b, now, t)
      if (!bv.expired) {
        if (b.key === BUCKET_FIVE_HOUR) av.five_hour = b.used_percent
        else if (b.key === BUCKET_WEEKLY) av.weekly = b.used_percent
      }
      av.buckets.push(bv)
    }
    if (a.buckets.length === 0 && a.usage) av.buckets.push(recentView(a.usage, now, t))
    return av
  })
}

function newBucketView(b: api.BucketOverview, now: number, t: Dict): BucketView {
  const resetsAt = b.resets_at != null ? time(b.resets_at) : undefined
  const bv: BucketView = {
    name: bucketName(b.key, b.window_minutes, t),
    no_quota: false,
    expired: b.reset || (resetsAt != null && resetsAt <= now),
    used_percent: b.used_percent,
    tone: b.used_percent >= 90 ? 'danger' : b.used_percent >= 70 ? 'warn' : '',
    resets_at: resetsAt,
    observed_at: time(b.observed_at),
    unattributed: b.unattributed_percent,
    members: [],
    models: [],
    third_party: [],
  }

  const slots = new Map<string, string>()
  const quotaKeys: string[] = []
  const thirdKeys: string[] = []
  let quotaTokens = 0
  let quotaPercent = 0
  b.models.forEach((m, i) => {
    slots.set(modelKey(m.model, m.gateway ?? ''), slotFor(i))
    quotaKeys.push(modelKey(m.model, m.gateway ?? ''))
    quotaTokens += m.tokens
    quotaPercent += m.used_percent
    bv.models.push(newModelView(m, slotFor(i), m.used_percent))
  })
  const thirdTokens = b.third_party_models.reduce((sum, m) => sum + m.tokens, 0)
  b.third_party_models.forEach((m, i) => {
    thirdKeys.push(modelKey(m.model, m.gateway ?? ''))
    // Third-party bars use the quota's models' scale, the share a token of
    // theirs used, so a few million tokens read as small beside a billion;
    // without that scale, their share of the third-party tokens.
    let bar = 0
    if (quotaTokens > 0 && quotaPercent > 0) bar = (m.tokens / quotaTokens) * quotaPercent
    else if (thirdTokens > 0) bar = (m.tokens / thirdTokens) * 100
    bv.third_party.push(newModelView(m, slotFor(i), bar))
  })

  for (const m of b.members) {
    const mv: MemberView = {
      ...m,
      over: m.used_percent > m.allotted_percent + 0.5,
      segments: m.models.map((mm) => ({ width: mm.used_percent, slot: slots.get(modelKey(mm.model, mm.gateway ?? '')) ?? 'o' })),
    }
    bv.members.push(mv)
  }
  // Drawn even without usage, so a quiet window still shows its time axis.
  if (b.timeline) bv.chart = newChart(b.timeline, quotaKeys, thirdKeys, now)
  return bv
}

// recentView shows an account's recent usage in place of its windows; its
// bars are each model's share of the tokens.
function recentView(b: api.BucketOverview, now: number, t: Dict): BucketView {
  const bv = newBucketView(b, now, t)
  bv.name = t.noQuota
  bv.no_quota = true
  const all = [...bv.models, ...bv.third_party].reduce((sum, m) => sum + m.tokens, 0)
  if (all > 0) for (const m of [...bv.models, ...bv.third_party]) m.bar = (m.tokens / all) * 100
  return bv
}

function newModelView(m: api.ModelUsage, slot: string, bar: number): ModelView {
  const [name, via, title] = modelName(m.model, m.gateway ?? '')
  return { ...m, name, via, title, slot, bar }
}

const GATEWAY_OPENCODEX = 'opencodex'

const gatewayTags: Record<string, { tag: string; name: string }> = {
  [GATEWAY_OPENCODEX]: { tag: 'OCX', name: 'OpenCodex' },
  ollama: { tag: 'Ollama', name: 'Ollama' },
}

// OpenCodex names the models it routes to Claude clients
// ocx-claude-<service>--<model> (older builds claude-ocx-…), and lists them
// in Codex as <service>/<model>.
const openCodexClaudeModel = /^(?:ocx-claude|claude-ocx)-(.+?)--(.+)$/s
const openCodexCodexModel = /^([^/]+)\/(.+)$/s

// modelName makes a model ID readable and tags the gateway it went through,
// as the desktop popup does; the full ID stays in the title.
export function modelName(id: string, gateway: string): [name: string, via: string, title: string] {
  let m = openCodexClaudeModel.exec(id)
  if (!m && gateway === GATEWAY_OPENCODEX) m = openCodexCodexModel.exec(id)
  if (m) gateway = GATEWAY_OPENCODEX
  const g = gatewayTags[gateway]
  if (!g) return [id, '', id]
  if (!m) return [id, g.tag, `${g.name} · ${id}`]
  return [m[2], g.tag, `${g.name} · ${m[1]} · ${id}`]
}

export function bucketName(key: string, windowMinutes: number, t: Dict): string {
  if (key === BUCKET_FIVE_HOUR) return t.fiveHour
  if (key === BUCKET_WEEKLY) return t.weekly
  // A limit on one model family, such as weekly_fable or five_hour_gemini.
  const family = modelFamily(key)
  if (family !== '') {
    const window = key.startsWith(BUCKET_FIVE_HOUR) ? t.fiveHour : t.weekly
    return `${window} · ${family[0].toUpperCase()}${family.slice(1)}`
  }
  if (windowMinutes % 1440 === 0 && windowMinutes > 0) return tf(t.days, windowMinutes / 1440)
  if (windowMinutes % 60 === 0 && windowMinutes > 0) return tf(t.hours, windowMinutes / 60)
  return tf(t.minutes, windowMinutes)
}

const chartHeight = 100
const chartPoints = 60

// goTime is a time as Go's encoding/json writes it: RFC 3339 with the
// fraction's trailing zeros dropped.
function goTime(ms: number): string {
  return new Date(ms).toISOString().replace(/\.?0+Z$/, 'Z')
}

// newChart draws a timeline the way the desktop popup does: a line per
// model, about 60 points across, in two modes the viewer switches between.
// quotaKeys and thirdKeys are the model keys of the card's two model lists,
// its legends, in order; a line takes its model's color and place there.
export function newChart(tl: api.Timeline, quotaKeys: string[], thirdKeys: string[], now: number): ChartView | undefined {
  const binMs = tl.bin_minutes * 60_000
  if (tl.bins <= 0 || binMs <= 0) return undefined
  const start = time(tl.start)
  // Bins after now have not happened yet, so the lines stop at now.
  const lastBin = Math.min(tl.bins - 1, Math.max(0, Math.trunc((now - start) / binMs)))
  const group = Math.max(1, Math.trunc((tl.bins + chartPoints - 1) / chartPoints))
  const lastPoint = Math.trunc(lastBin / group)
  // Each point's bins are [from(p), end(p)).
  const from = (point: number) => point * group
  const end = (point: number) => Math.min((point + 1) * group, lastBin + 1)

  const resetBins = new Set(tl.resets.map((r) => Math.trunc((time(r) - start) / binMs)))

  interface Series {
    model: string
    gateway: string
    third: boolean
    rank: number
    perBin: number[]
  }
  const all: Series[] = []
  const byKey = new Map<string, Series>()
  for (const p of tl.points) {
    if (p.bin < 0 || p.bin > lastBin) continue
    const third = p.third_party ?? false
    const key = `${third}\x00${modelKey(p.model, p.gateway ?? '')}`
    let s = byKey.get(key)
    if (!s) {
      const legend = third ? thirdKeys : quotaKeys
      let rank = legend.indexOf(modelKey(p.model, p.gateway ?? ''))
      if (rank < 0) rank = legend.length
      s = { model: p.model, gateway: p.gateway ?? '', third, rank, perBin: new Array<number>(lastBin + 1).fill(0) }
      byKey.set(key, s)
      all.push(s)
    }
    s.perBin[p.bin] += p.tokens
  }
  // The quota's models first, each list in its own (legend) order.
  all.sort((a, b) => (a.third !== b.third ? (a.third ? 1 : -1) : a.rank - b.rank))

  const amounts: number[][] = []
  const totals: number[][] = []
  for (const s of all) {
    let total = 0
    const running = s.perBin.map((v, bin) => {
      if (resetBins.has(bin)) total = 0
      total += v
      return total
    })
    const amount: number[] = []
    const cumulative: number[] = []
    for (let p = 0; p <= lastPoint; p++) {
      amount.push(s.perBin.slice(from(p), end(p)).reduce((sum, v) => sum + v, 0))
      cumulative.push(running[end(p) - 1])
    }
    amounts.push(amount)
    totals.push(cumulative)
  }

  const x = (bin: number) => (bin / tl.bins) * 100
  const at = (bin: number) => Math.min(start + bin * binMs, now)
  const mode = (values: number[][], cumulative: boolean): ChartMode => {
    const peak = Math.max(0, ...values.flat())
    // An empty chart has no scale to label.
    const m: ChartMode = { lines: [], top: peak > 0 ? niceTop(peak) : 0, points: [] }
    // A running total sits at its span's end; an amount in its middle.
    const px = (p: number) => (cumulative ? x(end(p)) : x((from(p) + end(p)) / 2))
    all.forEach((s, i) => {
      const path = values[i]
        .map((v, p) => {
          const y = chartHeight - (v / Math.max(m.top, 1)) * (chartHeight - 4) - 1
          return `${p === 0 ? 'M' : 'L'}${formatFixed((px(p) * 1000) / 100, 1)},${formatFixed(y, 1)}`
        })
        .join('')
      m.lines.push({ path, slot: slotFor(s.rank), dashed: s.third })
    })
    for (let p = 0; p <= lastPoint; p++) {
      const pt: ChartPoint = { x: x(from(p)), w: x(end(p) - from(p)), mid: px(p), at: at(end(p)), rows: [] }
      // An amount names its span, when it covers more than a bin.
      if (!cumulative) {
        pt.at = at(from(p))
        const until = at(end(p))
        if (until - pt.at > binMs) pt.until = until
      }
      all.forEach((s, i) => {
        const v = values[i][p]
        if (v > 0) {
          const [name, via] = modelName(s.model, s.gateway)
          pt.rows.push({ tokens: compactTokens(v), name, via, slot: slotFor(s.rank), dashed: s.third })
        }
      })
      m.points.push(pt)
    }
    return m
  }

  const days = tl.bins * tl.bin_minutes > 1440
  const span = tl.bins * binMs
  const series = all.map((s) => {
    const [name, via] = modelName(s.model, s.gateway)
    return { slot: slotFor(s.rank), ...(s.third && { dashed: true }), name, ...(via && { via }), per_bin: s.perBin }
  })
  return {
    amount: mode(amounts, false),
    cumulative: mode(totals, true),
    tick_format: days ? 'day' : 'clock',
    time_format: days ? 'dayclock' : 'clock',
    resets: tl.resets.map((r) => ({ x: ((time(r) - start) / span) * 100, at: time(r) })),
    ticks: [start, start + span / 2, start + span],
    // Go encodes a chart without series as null.
    bars: js({ start: goTime(start), bin_ms: binMs, bins: tl.bins, last: lastBin, days, series: series.length ? series : null }),
  }
}

// niceTop is a clean top for the axis: 1, 2 or 5 times a power of ten.
function niceTop(peak: number): number {
  if (peak <= 0) return 1
  const step = Math.trunc(10 ** Math.floor(Math.log10(peak)))
  for (const k of [1, 2, 5, 10]) if (k * step >= peak) return k * step
  return 10 * step
}
