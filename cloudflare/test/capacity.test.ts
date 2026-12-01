// Ported from internal/server/query/capacity_test.go, plus the route's
// checks from internal/server/httpapi.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { accountCapacity, presetRange, PERIOD_CUSTOM, rangeFromQuery, type Range } from '../src/query/capacity'
import * as quota from '../src/quota/capacity'
import type { CapacityReport, CapacityScenario, SaturationRow } from '../src/syncapi'
import { api, pair } from './helpers'
import { addAccount, addLimits, addPlanInterval, addRequests, addSnapshots, seedCapacity } from './seed-capacity'

const hour = 3600_000
const day = 24 * hour
// capacityBase is the start of the seeded account's history.
const capacityBase = Date.UTC(2026, 9, 1)
const at = (hours: number) => capacityBase + hours * hour

function near(got: number, want: number, tolerance: number): boolean {
  return Math.abs(got - want) <= tolerance
}

const peakOf = (series: [number, number][] = []) => Math.max(0, ...series.map((p) => p[1]))

function scenarios(rep: CapacityReport): Record<string, CapacityScenario> {
  return Object.fromEntries(rep.scenarios.map((s) => [s.id, s]))
}

function saturation(rep: CapacityReport): Record<string, SaturationRow> {
  return Object.fromEntries((rep.saturation ?? []).map((s) => [`${s.bucket}/${s.plan}`, s]))
}

// Each test starts from an empty store, as each Go test opens its own.
beforeEach(async () => {
  const tables = ['limit_events', 'usage_events', 'quota_snapshots', 'plan_intervals', 'observations', 'memberships', 'invites', 'devices', 'accounts', 'persons']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`DELETE FROM ${t}`)))
})

describe('account capacity', () => {
  it('calibrates plans from their own windows', async () => {
    const { id, now } = await seedCapacity(capacityBase)
    const rep = await accountCapacity(env.DB, id, presetRange('7d', now), now)
    expect(rep.reason).toBeUndefined()
    expect(rep.provider).toBe('anthropic')

    const rows = Object.fromEntries((rep.calibration ?? []).map((r) => [`${r.bucket}/${r.plan}`, r]))
    // Each plan's median over its own windows: the unknown-plan window, the
    // one spanning the change, the statusLine figure and the window that had
    // not started give none.
    for (const [key, want] of Object.entries({ 'five_hour/pro': [2, 0.52], 'five_hour/max 5x': [2, 0.255], 'five_hour/max 20x': [3, 0.11] })) {
      const got = rows[key]
      expect(got?.samples, key).toBe(want[0])
      expect(near(got.rate, want[1], 0.002), `${key} rate ${got.rate}`).toBe(true)
      expect(near(got.capacity_usd, 100 / got.rate, 1e-9)).toBe(true)
    }
    expect(rows['five_hour/']).toBeUndefined()
    expect(rep.calibration).toHaveLength(3 + 3)
    // A week starts no earlier than its plan interval: Max 5x used 40% of its
    // week over the $750 recorded from hour 24, not over the week's $900; a
    // reading with no interval gives no week at all.
    for (const [key, want] of Object.entries({ 'weekly/pro': 0.2, 'weekly/max 5x': 40 / 750, 'weekly/max 20x': 40 / 600 })) {
      expect(rows[key]?.samples, key).toBe(1)
      expect(near(rows[key].rate, want, 0.0005), `${key} rate ${rows[key].rate}`).toBe(true)
    }

    const fiveHour = rep.multiples.find((m) => m.bucket === 'five_hour')
    expect(fiveHour?.official).toBe(4)
    expect(near(fiveHour!.observed, 0.255 / 0.11, 0.02)).toBe(true)

    const windows = Object.fromEntries(rep.windows.map((w) => [Date.parse(w.start), w]))
    // The not-started reading makes none.
    expect(rep.windows).toHaveLength(9)
    expect(windows[at(-6)]).toMatchObject({ excluded: quota.EXCLUDED_UNKNOWN_PLAN, plan: '' })
    expect(windows[at(45)]).toMatchObject({ excluded: quota.EXCLUDED_PLAN_CHANGED, plan: '' })
    const w = windows[at(33)]
    expect(w.saturated).toBe(true)
    expect(Date.parse(w.first_full!)).toBe(at(37))
    expect(w.plan).toBe('max 5x')
    expect(w.excluded).toBeUndefined()
    // 50% against about 51% predicted.
    expect(near(windows[at(26)].predicted_percent!, 51, 0.5)).toBe(true)
    expect(near(windows[at(26)].max_percent, 50, 1e-9)).toBe(true)
    // A window planned by its own readings.
    expect(windows[at(80)]).toMatchObject({ plan: 'max 20x' })
    expect(windows[at(80)].excluded).toBeUndefined()

    // Windows, not readings: three readings at 100% are one window.
    const sat = saturation(rep)
    expect(sat['five_hour/max 5x']).toMatchObject({ windows: 2, saturated: 1 })
    expect(sat['five_hour/'].windows).toBe(2)
  })

  it('replays shared and separate plans', async () => {
    const { id, now } = await seedCapacity(capacityBase)
    const rep = await accountCapacity(env.DB, id, presetRange('7d', now), now)
    expect(rep.scenarios).toHaveLength(3)
    const by = scenarios(rep)

    // Max 5x: $392 a session. Bob alone passes it at hour 36.5, and alice and
    // bob together at hour 76; separately only bob does.
    const shared = by['shared_max5']
    const separate = by['separate_max5']
    expect(shared.five_hour.basis).toBe('measured')
    expect(near(shared.five_hour.capacity_usd, 100 / 0.255, 1)).toBe(true)
    expect(shared.five_hour.hit_windows).toBe(2)
    expect(Date.parse(shared.five_hour.first_hit!)).toBe(at(36.5))
    expect(shared.five_hour.fit).toBe(quota.FIT_OVER)
    expect(separate.five_hour.hit_windows).toBe(1)
    expect(separate.members).toHaveLength(2)
    for (const m of separate.members!) expect(m.five_hour.hit_windows, m.name).toBe(m.name === 'bob' ? 1 : 0)
    expect(separate.shared).toBe(false)
    expect(shared.shared).toBe(true)

    // Max 20x is $909 a session: nothing passes it, and its weekly limit is
    // measured from one sample.
    const max20 = by['shared_max20']
    expect(max20.five_hour.hit_windows).toBe(0)
    expect(max20.five_hour.fit).toBe(quota.FIT_SAFE)
    expect(max20.weekly.basis).toBe('measured')
    expect(max20.weekly.windows).toHaveLength(2)
    // $1,500 and the week of $2,100 over it.
    expect(near(max20.weekly.capacity_usd, 600 / 0.4, 1)).toBe(true)
    expect(max20.weekly.hit_windows).toBe(1)
    // Demand outside the quota's own models is no demand: bob's third-party request.
    expect(near(rep.demand.cost_usd, 2200, 5)).toBe(true)

    // Each replayed limit carries its use over time: one line shared, one for
    // each member separately, and none for the sum of separate limits.
    expect(shared.five_hour.series?.length).toBeGreaterThan(0)
    expect(near(peakOf(shared.five_hour.series), shared.five_hour.peak_percent, 0.1)).toBe(true)
    expect(separate.five_hour.series).toBeUndefined()
    expect(separate.weekly.series).toBeUndefined()
    for (const m of separate.members!) {
      expect(m.five_hour.series?.length).toBeGreaterThan(0)
      expect(near(peakOf(m.five_hour.series), m.five_hour.peak_percent, 0.1)).toBe(true)
    }
    expect(max20.weekly.series?.length).toBeGreaterThan(0)
    expect(near(peakOf(max20.weekly.series), max20.weekly.peak_percent, 0.1)).toBe(true)
    expect(rep.readings.length).toBeGreaterThan(0)
    for (const [t] of rep.readings) {
      expect(t * 1000).toBeGreaterThanOrEqual(Date.parse(rep.start))
      expect(t * 1000).toBeLessThan(Date.parse(rep.end))
    }

    // Both members, most demand first.
    expect(rep.members).toHaveLength(2)
    expect(rep.members[0].cost_usd).toBeGreaterThanOrEqual(rep.members[1].cost_usd)
  })

  // Without samples a plan's rate is derived from another's by the published
  // multiple for 5 hours, and a week is never derived.
  it('derives only the five-hour limit', async () => {
    const alice = await pair('alice')
    const id = await addAccount()
    const now = at(100)
    await addRequests(id, alice, [{ key: 'e', at: now - 3 * hour, usd: 100 }])
    await addSnapshots(id, alice, [
      { at: now - 2 * hour, source: 'claude-oauth-usage', plan: 'pro', key: 'five_hour', used: 40, resets: now - hour, minutes: 300 },
    ])
    const by = scenarios(await accountCapacity(env.DB, id, presetRange('24h', now), now))
    // One Pro sample of 0.4 %/USD: a Max 5x window holds five times the work.
    const five = by['shared_max5'].five_hour
    expect(five.basis).toBe('derived')
    expect(near(five.capacity_usd, 100 / (0.4 / 5), 1)).toBe(true)
    const week = by['shared_max5'].weekly
    expect(week.basis).toBe('insufficient')
    expect(week.capacity_usd).toBe(0)
    expect(week.windows).toHaveLength(0)
  })

  it('of another provider has no scenarios', async () => {
    const alice = await pair('alice')
    const id = await addAccount('openai', 'codex')
    await addRequests(id, alice, [{ key: 'e', at: at(1), model: 'gpt-6-sol', input: 1000, output: 100 }])
    const rep = await accountCapacity(env.DB, id, presetRange('30d', at(2)), at(2))
    expect(rep.reason).toBe('unsupported_provider')
    expect(rep.scenarios).toHaveLength(0)
    expect(rep.calibration).toHaveLength(0)
    expect(rep.demand.requests).toBe(1)
    expect(rep.members.map((m) => m.name)).toEqual(['alice'])
  })

  it('lists logged limits and counts confirmed ones', async () => {
    const { id, now } = await seedCapacity(capacityBase)
    const carol = await pair('carol')
    await addLimits(id, carol, [
      { key: 'a', at: at(37), kind: '5h', evidence: 'five_hour' },
      { key: 'b', at: at(40), kind: 'provider429', evidence: 'gateway' },
      { key: 'c', at: at(60), kind: 'weekly', evidence: 'seven_day' },
    ])
    const rep = await accountCapacity(env.DB, id, presetRange('7d', now), now)

    // Newest first.
    expect(rep.limit_hits.map((h) => [h.kind, h.evidence, h.plan, h.member])).toEqual([
      ['weekly', 'seven_day', 'max 20x', 'carol'],
      ['provider429', 'gateway', 'max 5x', 'carol'],
      ['5h', 'five_hour', 'max 5x', 'carol'],
    ])
    // The gateway throttle is listed but is no plan limit.
    const sat = saturation(rep)
    expect(sat['five_hour/max 5x'].hits).toBe(1)
    expect(sat['weekly/max 20x'].hits).toBe(1)
    expect(sat['five_hour/max 20x'].hits).toBe(0)
    // Only the window holding the 5-hour limit is marked.
    expect(rep.windows.filter((w) => w.limit_hit).map((w) => Date.parse(w.start))).toEqual([at(33)])
    const raw = JSON.stringify(rep.limit_hits)
    expect(raw).not.toContain('secret')
    expect(raw).not.toContain('laptop')
  })

  it('reports its custom range', async () => {
    const { id, now } = await seedCapacity(capacityBase)
    const span: Range = { period: PERIOD_CUSTOM, start: now - 48 * hour, end: now - 24 * hour }
    const rep = await accountCapacity(env.DB, id, span, now)
    expect(rep.period).toBe(PERIOD_CUSTOM)
    expect(Date.parse(rep.start)).toBe(span.start)
    expect(Date.parse(rep.end)).toBe(span.end)
  })
})

describe('range from query', () => {
  const now = Date.UTC(2026, 9, 4, 12)
  const iso = (t: number) => new Date(t).toISOString().replace('.000Z', 'Z')
  const tests: { name: string; q: Record<string, string>; want?: Range }[] = [
    { name: 'preset', q: { period: '24h' }, want: { period: '24h', start: now - day, end: now } },
    { name: 'unknown period is the last preset', q: { period: 'nope' }, want: { period: '30d', start: now - 30 * day, end: now } },
    {
      name: 'custom wins over the period',
      q: { period: '24h', from: iso(now - 3 * day), to: iso(now - day) },
      want: { period: 'custom', start: now - 3 * day, end: now - day },
    },
    {
      name: 'offset instants are kept as instants',
      q: { from: '2026-10-01T08:00:00+08:00', to: '2026-10-02T00:00:00Z' },
      want: { period: 'custom', start: Date.UTC(2026, 9, 1), end: Date.UTC(2026, 9, 2) },
    },
    { name: 'end after now is now', q: { from: iso(now - day), to: iso(now + day) }, want: { period: 'custom', start: now - day, end: now } },
    {
      name: "start before the window is the window's",
      q: { from: iso(now - 200 * day), to: iso(now - day) },
      want: { period: 'custom', start: now - 90 * day, end: now - day },
    },
    { name: 'longest range', q: { from: iso(now - 90 * day), to: iso(now) }, want: { period: 'custom', start: now - 90 * day, end: now } },
    { name: 'empty', q: { from: iso(now), to: iso(now) } },
    { name: 'reversed', q: { from: iso(now), to: iso(now - day) } },
    { name: 'only from', q: { from: iso(now - day) } },
    { name: 'only to', q: { to: iso(now) } },
    { name: 'unparsable', q: { from: 'yesterday', to: iso(now) } },
    { name: 'a date without a time', q: { from: '2026-10-01', to: iso(now) } },
    { name: 'entirely in the future', q: { from: iso(now + day), to: iso(now + 2 * day) } },
    { name: 'entirely before the window', q: { from: iso(now - 300 * day), to: iso(now - 200 * day) } },
  ]
  for (const tt of tests) {
    it(tt.name, () => {
      expect(rangeFromQuery(new URLSearchParams(tt.q), now)).toEqual(tt.want ?? null)
    })
  }
})

describe('capacity route', () => {
  it('answers a member with the report in the Go server form', async () => {
    const base = Math.floor(Date.now() / hour) * hour - 100 * hour
    const { id, alice, at } = await seedCapacity(base)
    const path = `${api}/accounts/${id}/capacity`
    const res = await alice.do<CapacityReport>('GET', `${path}?from=${encodeURIComponent(new Date(at(-10)).toISOString())}&to=${encodeURIComponent(new Date(at(90)).toISOString())}`)
    expect(res.status).toBe(200)
    expect(res.body.period).toBe('custom')
    expect(res.body.calibration).toHaveLength(6)
    // Go leaves out the omitempty fields it has no value for.
    const window = res.body.windows.find((w) => w.plan === 'max 5x' && !w.saturated)!
    expect(window).not.toHaveProperty('excluded')
    expect(window).not.toHaveProperty('first_full')
    expect(window).not.toHaveProperty('limit_hit')
    expect(res.body).not.toHaveProperty('reason')
    const separate = scenarios(res.body)['separate_max5']
    expect(separate.five_hour).not.toHaveProperty('series')
    expect(separate.weekly).not.toHaveProperty('series')

    expect((await alice.do('GET', `${path}?from=yesterday&to=${encodeURIComponent(new Date().toISOString())}`)).status).toBe(400)
    expect((await alice.do('GET', `${api}/accounts/nope/capacity`)).status).toBe(404)
  })

  it('hides the account from a member who left it', async () => {
    const dave = await pair('dave')
    const id = await addAccount()
    await addRequests(id, dave, [{ key: 'd', at: Date.now() - hour, usd: 10 }])
    const path = `${api}/accounts/${id}/capacity`
    expect((await dave.do('GET', path)).status).toBe(200)
    await env.DB.prepare(`UPDATE memberships SET share_weight = 0, left_at = ?1 WHERE account_id = ?2`).bind(Date.now(), id).run()
    expect((await dave.do('GET', path)).status).toBe(404)
  })

  it('reports an account with no history', async () => {
    const erin = await pair('erin')
    const id = await addAccount()
    await addPlanInterval(id, 'pro', Date.now() - day)
    const res = await erin.do<CapacityReport>('GET', `${api}/accounts/${id}/capacity?period=24h`)
    expect(res.status).toBe(200)
    // Go encodes empty appended lists as null.
    expect(res.body.calibration).toBeNull()
    expect(res.body.saturation).toBeNull()
    expect(res.body.plans).toHaveLength(1)
    expect(res.body.plans[0]).not.toHaveProperty('ended_at')
    expect(scenarios(res.body)['shared_max5'].five_hour).toEqual({
      basis: 'insufficient',
      capacity_usd: 0,
      windows: 0,
      hit_windows: 0,
      peak_percent: 0,
      blocked_percent: 0,
      rolling_peak_percent: 0,
      rolling_p50_percent: 0,
      rolling_p95_percent: 0,
    })
    expect(scenarios(res.body)['separate_max5']).not.toHaveProperty('members')
  })
})
