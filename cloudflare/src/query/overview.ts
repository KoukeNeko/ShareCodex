// The read model the desktop popup and the console show, ported from the Go
// server's internal/server/query/overview.go. Times are Unix milliseconds.
import { apportion, cost, speedCost } from '../attribution'
import { iso } from '../core'
import {
  BUCKET_FIVE_HOUR,
  BUCKET_WEEKLY,
  FIVE_HOUR_MINUTES,
  fiveHourModelBucket,
  hasReset,
  inFamily,
  latest,
  modelFamily,
  window,
  type Observed,
  type Snapshot,
} from '../quota/quota'
import * as st from '../storage/reads'
import type * as api from '../syncapi'

const minute = 60_000

// snapshotLookback covers the longest window (weekly) plus slack, so the
// latest value of every bucket is found.
const snapshotLookback = 8 * 24 * 60 * minute

// ACTIVE_WINDOW is how recent a device's last observation must be for its
// account to count as in use. Devices report every 5 minutes, so this
// tolerates two missed reports.
export const ACTIVE_WINDOW = 15 * minute

export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

// overview returns every account with its quota windows and, per window,
// each member's allotment and estimated usage, plus the viewer's own usage
// since today (the start of the viewer's day) and over 30 days. Members see
// every account except those they have left. The admin console views as
// no one ("").
export async function overview(db: D1Database, viewer: string, now: number, today: number): Promise<api.Overview> {
  const accounts = await st.accounts(db)
  const activeUsers = groupActiveUsers(await st.activeDevices(db, now - ACTIVE_WINDOW), viewer)
  const out: api.Overview = { generated_at: iso(now), accounts: [] }
  for (const a of accounts) {
    // A reading dated after now is a device's mistake, so it never stands
    // as the current one.
    const snaps = await st.historicalSnapshots(db, a.id, now - snapshotLookback, now)
    const members = await st.members(db, a.id)

    // A member who left an account, or whom an admin set to weight 0, no
    // longer sees it.
    if (members.some((m) => m.person_id === viewer && m.share_weight === 0)) continue

    const ao: api.AccountOverview = {
      id: a.id,
      provider: a.provider,
      label: a.label,
      plan_type: a.plan_type,
      buckets: [],
      active_users: activeUsers.get(a.id) ?? [],
    }
    for (const b of sortedBuckets(latest(snaps))) {
      const [start, end] = window(b, now)
      let rows = await st.usage(db, a.id, start, end)
      // A limit on one model family (Claude's weekly Fable limit) is used
      // only by that family's requests.
      const family = modelFamily(b.key)
      if (family !== '') rows = rows.filter((r) => inFamily(r.model, family))
      const bo = bucketOverview(b, now, members, rows, viewer)
      const tl = await timeline(db, a.id, b, snaps, now)
      if (family === '') {
        bo.third_party_models = await thirdPartyModels(db, a.id, tl ? Date.parse(tl.start) : start, tl ? now : end)
      }
      bo.timeline = tl
      ao.buckets.push(bo)
    }
    if (ao.buckets.length === 0) ao.usage = await recentUsage(db, a.id, members, viewer, now)
    out.accounts.push(ao)
  }
  if (viewer !== '') {
    out.you = {
      today: usageTotals(await st.personUsage(db, viewer, today)),
      last_30_days: usageTotals(await st.personUsage(db, viewer, now - 30 * 24 * 60 * minute)),
    }
    const left = await st.leftAccounts(db, viewer)
    if (left.length > 0) out.left_accounts = left.map((a) => ({ id: a.id, provider: a.provider, label: a.label }))
  }

  // The accounts the viewer is signed into come first; sort is stable.
  out.accounts.sort((x, y) => Number(usedByViewer(y)) - Number(usedByViewer(x)))
  return out
}

export function emptyTotals(): api.UsageTotals {
  return { input: 0, cached_input: 0, cache_write: 0, output: 0, requests: 0, cost_usd: 0 }
}

export function usageTotals(rows: st.PersonUsage[]): api.UsageTotals {
  const u = emptyTotals()
  for (const r of rows) {
    u.input += r.input
    u.cached_input += r.cached_input
    u.cache_write += r.cache_write
    u.output += r.output
    u.requests += r.requests
    u.cost_usd += speedCost(r.model, r.speed, r)
  }
  return u
}

// timelineBinMinutes keeps a chart near 300 points: a minute for a 5-hour
// window, half an hour for a week.
function timelineBinMinutes(windowMinutes: number): number {
  if (windowMinutes <= 6 * 60) return 1
  if (windowMinutes <= 24 * 60) return 5
  return 30
}

// resetStarted is how far into a window a reading must be for its reset to
// count: a reading of a window that has not started reports its reset a
// full window away.
export const resetStarted = 2 * minute

// roundMinute rounds to the nearest minute, halves up, as Go's Round does.
function roundMinute(t: number): number {
  return Math.floor((t + minute / 2) / minute) * minute
}

// pastResets lists the reset times readings of one bucket reported within
// (start, end], each to the nearest minute.
//
// A reading of a window that has not started (Codex reports one a full
// window after every idle reading) is no reset, so a reading counts only
// once it shows its window running. A reading can also be wrong, such as a
// statusLine reading from a session on another account, so a reset time
// counts only if no more readings, taken before it, describe a window still
// running past it than report it. Times closer than merge are one reset,
// whichever the most readings report: readings of one window differ
// slightly in their reset times, and a window starts about when the last one
// reset.
export function pastResets(snaps: Snapshot[], key: string, start: number, end: number, merge: number): number[] {
  const readings: { observed: number; resets: number; window: number }[] = []
  const support = new Map<number, number>()
  for (const s of snaps) {
    for (const b of s.buckets) {
      if (b.key !== key || b.resets_at == null || b.window_minutes == null) continue
      const length = b.window_minutes * minute
      if (b.resets_at - s.observed_at > length - resetStarted) continue
      const at = roundMinute(b.resets_at)
      readings.push({ observed: s.observed_at, resets: at, window: length })
      if (at > start && at <= end) support.set(at, (support.get(at) ?? 0) + 1)
    }
  }

  const kept: { at: number; support: number }[] = []
  for (const [at, n] of support) {
    const against = readings.filter((r) => r.observed < at && r.resets - at > merge && r.resets - r.window < at).length
    if (n >= against) kept.push({ at, support: n })
  }
  kept.sort((a, b) => a.at - b.at)

  const out: number[] = []
  let best = 0
  for (const c of kept) {
    if (out.length > 0 && c.at - out[out.length - 1] < merge) {
      if (c.support >= best) {
        out[out.length - 1] = c.at
        best = c.support
      }
      continue
    }
    out.push(c.at)
    best = c.support
  }
  return out
}

// timeline covers the last window length before now rather than the
// current window, so the previous window's usage stays in view after a
// reset.
async function timeline(db: D1Database, accountID: string, b: Observed, snaps: Snapshot[], now: number): Promise<api.Timeline | undefined> {
  if (b.window_minutes == null || b.window_minutes <= 0) return undefined
  const length = b.window_minutes * minute
  const bin = timelineBinMinutes(b.window_minutes)
  const bins = Math.ceil(b.window_minutes / bin)
  // Bins start on round times (whole minutes, :00 and :30), the last one
  // holding now, so the chart's times read as clock times.
  const binMs = bin * minute
  const start = Math.floor(now / binMs) * binMs - (bins - 1) * binMs
  const rows = await st.usageTimeline(db, accountID, start, now, bin)
  // Windows cannot overlap, so resets closer than half a window are one
  // reset whose reported time moved.
  const merge = length / 2
  const resets = pastResets(snaps, b.key, start, now, merge)
  // The current window's start is a reset too, though only its end is ever
  // reported; like an earlier one, it counts once a reading shows the
  // window running.
  if (b.resets_at != null && b.resets_at - b.observed_at <= length - resetStarted) {
    const at = roundMinute(b.resets_at - length)
    if (at > start && !resets.some((r) => Math.abs(r - at) < merge)) {
      resets.push(at)
      resets.sort((x, y) => x - y)
    }
  }
  const family = modelFamily(b.key)
  const points: api.TimelinePoint[] = []
  for (const r of rows) {
    if (family !== '' && (r.third_party || !inFamily(r.model, family))) continue
    points.push({
      bin: r.bin,
      person_id: r.person_id,
      model: r.model,
      third_party: r.third_party || undefined,
      gateway: r.gateway || undefined,
      tokens: r.tokens,
    })
  }
  return { start: iso(start), bin_minutes: bin, bins, points, resets: resets.map((r) => iso(r)) }
}

// recentUsage is the last 5 hours of an account no quota reading is known
// for: its models, members and chart as a window would show them, without
// any share of a quota. It is undefined when the account was not used.
async function recentUsage(db: D1Database, accountID: string, members: st.Member[], viewer: string, now: number): Promise<api.BucketOverview | undefined> {
  const b: Observed = { key: '', window_minutes: FIVE_HOUR_MINUTES, observed_at: now }
  const [start, end] = window(b, now)
  const bo = bucketOverview(b, now, members, await st.usage(db, accountID, start, end), viewer)
  bo.third_party_models = await thirdPartyModels(db, accountID, start, end)
  if (bo.models.length === 0 && bo.third_party_models.length === 0) return undefined
  bo.timeline = await timeline(db, accountID, b, [], now)
  return bo
}

// thirdPartyModels lists the third-party models used within a span, most
// tokens first. They never count against a quota, so a window's start or
// reset does not cut them off; the overview gives the span its chart covers.
async function thirdPartyModels(db: D1Database, accountID: string, from: number, to: number): Promise<api.ModelUsage[]> {
  const out = (await st.thirdPartyUsage(db, accountID, from, to)).map(
    (r): api.ModelUsage => ({
      model: r.model,
      gateway: r.gateway || undefined,
      requests: r.requests,
      tokens: r.input + r.cached_input + r.cache_write + r.output,
      used_percent: 0,
    }),
  )
  return out.sort((a, b) => b.tokens - a.tokens || cmp(a.model, b.model) || cmp(a.gateway ?? '', b.gateway ?? ''))
}

function usedByViewer(a: api.AccountOverview): boolean {
  return a.active_users.some((u) => u.is_you)
}

// modelKey tells a model reached through a gateway apart from the same model
// used directly.
export function modelKey(model: string, gateway: string): string {
  return gateway + '\x00' + model
}

export function bucketOverview(b: Observed, now: number, members: st.Member[], rows: st.UsageRow[], viewer: string): api.BucketOverview {
  const bo: api.BucketOverview = {
    key: b.key,
    used_percent: b.used_percent ?? 0,
    resets_at: iso(b.resets_at),
    window_minutes: b.window_minutes ?? 0,
    observed_at: iso(b.observed_at),
    reset: false,
    unattributed_percent: 0,
    members: [],
    models: [],
    third_party_models: [],
  }

  const costs = new Map<string, number>()
  const requests = new Map<string, number>()
  const models = new Map<string, api.ModelUsage>()
  const modelCosts = new Map<string, number>()
  const personModelCosts = new Map<string, Map<string, number>>()
  const personDeviceCosts = new Map<string, Map<string, number>>()
  const add = <K>(m: Map<K, number>, k: K, v: number) => m.set(k, (m.get(k) ?? 0) + v)
  const inner = (m: Map<string, Map<string, number>>, k: string) => m.get(k) ?? m.set(k, new Map()).get(k)!
  let totalCost = 0
  if (hasReset(b, now)) {
    // No new provider reading after reset: the current percentage is unknown.
    bo.reset = true
    bo.used_percent = 0
  } else {
    for (const r of rows) {
      const c = cost(r.model, r)
      add(costs, r.person_id, c)
      add(requests, r.person_id, r.requests)
      totalCost += c

      const key = modelKey(r.model, r.gateway)
      let m = models.get(key)
      if (!m) {
        m = { model: r.model, gateway: r.gateway || undefined, requests: 0, tokens: 0, used_percent: 0 }
        models.set(key, m)
      }
      m.requests += r.requests
      m.tokens += r.input + r.cached_input + r.cache_write + r.output
      add(modelCosts, key, c)
      add(inner(personModelCosts, r.person_id), key, c)
      add(inner(personDeviceCosts, r.person_id), r.device_name, c)
    }
  }
  for (const [key, m] of models) {
    if (totalCost > 0) m.used_percent = (bo.used_percent * modelCosts.get(key)!) / totalCost
    bo.models.push(m)
  }
  bo.models.sort((x, y) => y.used_percent - x.used_percent || cmp(x.model, y.model) || cmp(x.gateway ?? '', y.gateway ?? ''))

  const weights = new Map<string, number>()
  const names = new Map<string, string>()
  for (const m of members) {
    weights.set(m.person_id, m.share_weight)
    names.set(m.person_id, m.name)
  }

  const { shares, unattributed } = apportion(bo.used_percent, costs, weights)
  bo.unattributed_percent = unattributed
  for (const [person, s] of shares) {
    const ms: api.MemberShare = {
      person_id: person,
      name: names.get(person) ?? '',
      is_you: person === viewer,
      share_weight: weights.get(person) ?? 0,
      allotted_percent: s.allotted_percent,
      used_percent: s.used_percent,
      requests: requests.get(person) ?? 0,
      models: [],
      devices: [],
    }
    // Same order as bo.models so the popup can color segments by model.
    for (const m of bo.models) {
      const c = personModelCosts.get(person)?.get(modelKey(m.model, m.gateway ?? '')) ?? 0
      if (c > 0 && totalCost > 0) ms.models.push({ model: m.model, gateway: m.gateway, used_percent: (bo.used_percent * c) / totalCost })
    }
    for (const [name, c] of personDeviceCosts.get(person) ?? []) {
      if (c > 0 && totalCost > 0) ms.devices.push({ name, used_percent: (bo.used_percent * c) / totalCost })
    }
    ms.devices.sort((x, y) => y.used_percent - x.used_percent || cmp(x.name, y.name))
    bo.members.push(ms)
  }
  bo.members.sort((x, y) => y.used_percent - x.used_percent || cmp(x.name, y.name))
  return bo
}

// groupActiveUsers turns active devices into each account's people, one
// entry per person with their device names, the viewer first and then by
// name.
export function groupActiveUsers(devices: st.ActiveDevice[], viewer: string): Map<string, api.ActiveUser[]> {
  const byAccount = new Map<string, api.ActiveUser[]>()
  for (const d of devices) {
    const users = byAccount.get(d.account_id) ?? byAccount.set(d.account_id, []).get(d.account_id)!
    let u = users.find((u) => u.person_id === d.person_id)
    if (!u) {
      u = { person_id: d.person_id, name: d.person_name, is_you: d.person_id === viewer, devices: [] }
      users.push(u)
    }
    u.devices.push(d.device_name)
  }
  for (const users of byAccount.values()) {
    // A device on one account in both the CLI and Claude Desktop is listed
    // once.
    for (const u of users) u.devices = [...new Set(u.devices)].sort(cmp)
    users.sort((x, y) => Number(y.is_you) - Number(x.is_you) || cmp(x.name, y.name))
  }
  return byAccount
}

const bucketOrder = new Map([
  [BUCKET_FIVE_HOUR, 0],
  [BUCKET_WEEKLY, 1],
  [fiveHourModelBucket('gemini'), 2],
  [fiveHourModelBucket('claude'), 3],
])

// sortedBuckets puts the known windows first (5h, then weekly, then
// Antigravity's Gemini and Claude pools), then any others by key.
export function sortedBuckets(latest: Map<string, Observed>): Observed[] {
  return [...latest.values()].sort((x, y) => {
    const ox = bucketOrder.get(x.key)
    const oy = bucketOrder.get(y.key)
    if ((ox === undefined) !== (oy === undefined)) return ox === undefined ? 1 : -1
    return (ox ?? 0) - (oy ?? 0) || cmp(x.key, y.key)
  })
}
