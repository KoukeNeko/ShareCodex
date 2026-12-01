// Ports of the Go server's overview, member usage and usage report tests
// (internal/server/httpapi/httpapi_test.go, query/overview_clock_test.go),
// seeded with direct SQL instead of the sync route.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { iso, newID } from '../src/core'
import { overview } from '../src/query/overview'
import { report, reportPeriodByID } from '../src/query/report'
import type * as api from '../src/syncapi'
import { addPerson, api as base, pair, pairDevice, request, type Client } from './helpers'
import { seedSync, type SeedEvent } from './seed'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const nowSec = () => Math.floor(Date.now() / 1000) * 1000

// Tests share one database, so each names its people and accounts apart
// and looks only at its own accounts.
let tag = ''
beforeEach(() => {
  tag = newID().slice(0, 8)
})
const uniq = (name: string) => `${name}-${tag}`
async function mine(accounts: api.AccountOverview[]): Promise<api.AccountOverview[]> {
  const rows = await env.DB.prepare(`SELECT id FROM accounts WHERE ref_hash LIKE ?1`).bind(`%-${tag}`).all<{ id: string }>()
  const ids = new Set(rows.results.map((r) => r.id))
  return accounts.filter((a) => ids.has(a.id))
}

function bucket(used: number, resets: number, window = 300): api.Bucket {
  return { key: 'five_hour', used_percent: used, resets_at: iso(resets), window_minutes: window }
}

async function getOverview(c: Client, today?: number): Promise<api.Overview> {
  const q = today === undefined ? '' : '?today=' + encodeURIComponent(iso(today))
  const res = await c.do<api.Overview>('GET', `${base}/overview${q}`)
  expect(res.status).toBe(200)
  return res.body
}

describe('overview', () => {
  it('splits a window among members by cost', async () => {
    const alice = await pair(uniq('alice'))
    const bob = await pair(uniq('bob'))
    const now = nowSec()
    const obs: api.Observation = {
      provider: 'openai',
      account_ref_hash: uniq('acct-hash'),
      hint: uniq('so***@example.com'),
      plan_type: 'plus',
      observed_at: iso(now - hour),
    }
    const event = (key: string): SeedEvent => ({
      dedupe_key: key,
      account_ref_hash: uniq('acct-hash'),
      provider: 'openai',
      product: 'codex',
      model: 'gpt-5.5',
      occurred_at: iso(now - 30 * minute),
      input: 1_000_000,
    })
    await seedSync(alice, {
      observations: [obs],
      events: [event('codex:a1'), event('codex:a2'), event('codex:a3')],
      snapshots: [
        { provider: 'openai', account_ref_hash: uniq('acct-hash'), source: 'codex-rollout', observed_at: iso(now), buckets: [bucket(40, now + 2 * hour)] },
      ],
    })
    await seedSync(bob, { observations: [obs], events: [event('codex:b1')] })

    const ov = await getOverview(bob)
    const accounts = await mine(ov.accounts)
    expect(accounts).toHaveLength(1)
    const a = accounts[0]
    expect([a.label, a.plan_type]).toEqual([uniq('so***@example.com'), 'plus'])
    expect(a.buckets).toHaveLength(1)
    const b = a.buckets[0]
    expect([b.used_percent, b.unattributed_percent, b.members.length]).toEqual([40, 0, 2])
    const got = Object.fromEntries(b.members.map((m) => [m.name.replace(`-${tag}`, ''), m]))
    // Equal weights split the allotment evenly; usage splits 3:1 by cost.
    expect(got.alice.used_percent).toBeCloseTo(30, 9)
    expect(got.bob.used_percent).toBeCloseTo(10, 9)
    expect([got.alice.allotted_percent, got.bob.is_you, got.alice.is_you]).toEqual([50, true, false])
    expect(b.models).toHaveLength(1)
    expect([b.models[0].model, b.models[0].requests, b.models[0].tokens]).toEqual(['gpt-5.5', 4, 4_000_000])
    expect(b.models[0].used_percent).toBeCloseTo(40, 9)
    // Go omits empty optional fields rather than sending null or zero.
    expect('gateway' in b.models[0]).toBe(false)
    expect('dashboard_published' in ov || 'left_accounts' in ov).toBe(false)
  })

  // A reading stored with a date after the server's clock, as the server
  // once let a device with a fast clock do, must not stand over a real one.
  it('ignores readings dated after now', async () => {
    const person = await addPerson(uniq('owner'))
    const pc = await pairDevice(person, 'pc')
    const mac = await pairDevice(person, 'mac')
    const now = nowSec()
    const reading = (used: number, resets: number, at: number): api.Snapshot => ({
      provider: 'anthropic',
      account_ref_hash: uniq('acct'),
      source: 'claude-oauth-usage',
      observed_at: iso(at),
      buckets: [bucket(used, resets)],
    })
    await seedSync(pc, { snapshots: [reading(30, now - hour, now + 15 * hour)] })
    await seedSync(mac, { snapshots: [reading(10, now + 2 * hour, now - minute)] })

    const ov = await overview(env.DB, '', now, now)
    const accounts = await mine(ov.accounts)
    expect(accounts).toHaveLength(1)
    expect(accounts[0].buckets).toHaveLength(1)
    const five = accounts[0].buckets[0]
    expect([five.reset, five.used_percent]).toEqual([false, 10])
    expect(ov.you).toBeUndefined()
  })

  it('lists third-party models over the span the chart covers', async () => {
    const alice = await pair(uniq('alice'))
    const now = nowSec()
    await seedSync(alice, {
      observations: [{ provider: 'openai', account_ref_hash: uniq('plus'), hint: uniq('plus'), plan_type: '', observed_at: iso(now - day) }],
      events: [
        {
          dedupe_key: 'codex:tp',
          account_ref_hash: uniq('plus'),
          provider: 'openai',
          product: 'codex',
          model: 'ollama-cloud/deepseek-v4.1-flash',
          third_party: true,
          gateway: 'opencodex',
          occurred_at: iso(now - 2 * hour),
          input: 1000,
          output: 100,
        },
      ],
      // An idle window: the reading shows 0% and a reset a full window away,
      // so the window starts now.
      snapshots: [{ provider: 'openai', account_ref_hash: uniq('plus'), source: 'codex-rollout', observed_at: iso(now), buckets: [bucket(0, now + 5 * hour)] }],
    })

    const accounts = await mine((await getOverview(alice)).accounts)
    expect(accounts).toHaveLength(1)
    const b = accounts[0].buckets[0]
    expect(b.models).toEqual([])
    expect(b.third_party_models.map((m) => [m.model, m.gateway, m.tokens])).toEqual([['ollama-cloud/deepseek-v4.1-flash', 'opencodex', 1100]])
    expect(b.timeline?.points.some((p) => p.third_party)).toBe(true)
  })

  it('names who is signed into each account', async () => {
    const alice = await addPerson(uniq('alice'))
    const mac = await pairDevice(alice, 'mac', 'darwin')
    const box = await pairDevice(alice, 'build-box', 'linux')
    const bob = await pair(uniq('bob'))
    const carol = await pair(uniq('carol'))
    const dave = await pair(uniq('dave'))
    const now = nowSec()
    const obs = (ref: string, age: number): api.Observation => ({
      provider: 'anthropic',
      account_ref_hash: ref,
      hint: ref,
      plan_type: '',
      observed_at: iso(now - age),
    })
    const codex: api.Observation = { provider: 'openai', account_ref_hash: uniq('plus'), hint: uniq('plus'), plan_type: '', observed_at: iso(now) }
    const desktop = (ref: string): api.Observation => ({ ...obs(ref, 3 * minute), source: 'claude-desktop', hint: '' })
    // Alice's Mac runs the CLI on max-a and Claude Desktop on max-b.
    await seedSync(mac, { observations: [obs(uniq('max-a'), minute), codex, desktop(uniq('max-b'))] })
    // Her build box runs both on max-a; it is listed once.
    await seedSync(box, { observations: [obs(uniq('max-a'), 2 * minute), desktop(uniq('max-a'))] })
    // Bob switched from max-a to max-b.
    await seedSync(bob, { observations: [obs(uniq('max-a'), 10 * minute), obs(uniq('max-b'), minute)] })
    // Carol's last report is too old to count as signed in now.
    await seedSync(carol, { observations: [obs(uniq('max-a'), hour)] })
    await seedSync(dave, { observations: [obs(uniq('max-b'), minute)] })
    await env.DB.prepare(`UPDATE devices SET revoked_at = ?1 WHERE id = ?2`).bind(now, dave.deviceID).run()

    const accounts = await mine((await getOverview(bob)).accounts)
    // Bob's own account comes first, then the rest in their usual order.
    expect(accounts.map((a) => a.label)).toEqual([uniq('max-b'), uniq('max-a'), uniq('plus')])
    const got = Object.fromEntries(accounts.map((a) => [a.label, a.active_users.map((u) => [u.name, u.is_you, u.devices])]))
    expect(got).toEqual({
      [uniq('max-a')]: [[uniq('alice'), false, ['build-box', 'mac']]],
      [uniq('max-b')]: [
        [uniq('bob'), true, [`${uniq('bob')}-laptop`]],
        [uniq('alice'), false, ['mac']],
      ],
      [uniq('plus')]: [[uniq('alice'), false, ['mac']]],
    })
    expect(accounts[1].active_users[0].person_id).toBe(alice.id)
  })

  it('totals personal usage and charts the window', async () => {
    const alice = await pair(uniq('alice'))
    const bob = await pair(uniq('bob'))
    const now = nowSec()
    const resets = now + hour
    const start = resets - 5 * hour
    const obs = (ref: string): api.Observation => ({ provider: 'openai', account_ref_hash: ref, hint: ref, plan_type: '', observed_at: iso(now - 40 * day) })
    const event = (key: string, ref: string, at: number): SeedEvent => ({
      dedupe_key: key,
      account_ref_hash: ref,
      provider: 'openai',
      product: 'codex',
      model: 'gpt-5.5',
      occurred_at: iso(at),
      input: 100,
      cached_input: 300,
      output: 10,
    })
    // An idle window: its reset is a full window from the reading, so it
    // has not started and its start is no reset.
    const idleAt = now - 30 * minute
    await seedSync(alice, {
      observations: [obs(uniq('plus')), obs(uniq('team'))],
      events: [
        event('codex:1', uniq('plus'), start + 5 * minute), // bin 0
        event('codex:2', uniq('plus'), start + 40 * minute), // bin 2
        event('codex:3', uniq('team'), now - 2 * hour), // another account, today
        event('codex:4', uniq('plus'), now - 10 * day), // within 30 days only
        event('codex:5', uniq('plus'), now - 35 * day), // older than 30 days
      ],
      snapshots: [
        { provider: 'openai', account_ref_hash: uniq('plus'), source: 'codex-rollout', observed_at: iso(now), buckets: [bucket(10, resets)] },
        { provider: 'openai', account_ref_hash: uniq('team'), source: 'codex-rollout', observed_at: iso(idleAt), buckets: [bucket(0, idleAt + 5 * hour)] },
      ],
    })
    await seedSync(bob, { observations: [obs(uniq('plus'))], events: [event('codex:b1', uniq('plus'), start + 40 * minute)] })

    const ov = await getOverview(alice, now - 3 * hour)
    // The window started 4 hours ago, so only codex:3 falls after today.
    expect(ov.you?.today.requests).toBe(1)
    const last30 = ov.you!.last_30_days
    expect([last30.requests, last30.input, last30.cached_input, last30.output]).toEqual([4, 400, 1200, 40])
    expect(last30.cost_usd).toBeGreaterThan(0)

    const team = ov.accounts.find((a) => a.label === uniq('team'))!
    expect(team.buckets).toHaveLength(1)
    expect(team.buckets[0].timeline?.resets).toEqual([])
    const plus = ov.accounts.find((a) => a.label === uniq('plus'))!
    const tl = plus.buckets[0].timeline!
    // The timeline is about the last 5 hours up to now, in whole-minute
    // bins, so it reaches back past the window's start, which it marks as a
    // reset.
    const tlStart = Date.parse(tl.start)
    expect(tlStart % minute).toBe(0)
    expect(tlStart - (now - 5 * hour)).toBeGreaterThanOrEqual(0)
    expect(tlStart - (now - 5 * hour)).toBeLessThanOrEqual(minute)
    expect([tl.bin_minutes, tl.bins]).toEqual([1, 300])
    expect(tl.resets).toEqual([iso(Math.floor((start + minute / 2) / minute) * minute)])

    const names = Object.fromEntries(plus.buckets[0].members.map((m) => [m.person_id, m.name.replace(`-${tag}`, '')]))
    const got: Record<string, number> = {}
    for (const p of tl.points) got[`${names[p.person_id]} ${p.bin}`] = (got[`${names[p.person_id]} ${p.bin}`] ?? 0) + p.tokens
    const bin = (at: number) => Math.floor((at - tlStart) / minute)
    expect(got).toEqual({
      [`alice ${bin(start + 5 * minute)}`]: 410,
      [`alice ${bin(start + 40 * minute)}`]: 410,
      [`bob ${bin(start + 40 * minute)}`]: 410,
    })
  })

  // Third-party requests are recorded against the account the client used
  // and shown on its chart and in their own list, but never count against
  // the quota: not in the models, the members' estimates or personal totals.
  it('keeps third-party usage out of the quota', async () => {
    const alice = await pair(uniq('alice'))
    const bob = await pair(uniq('bob'))
    const now = nowSec()
    const obs: api.Observation = { provider: 'anthropic', account_ref_hash: uniq('max'), hint: uniq('max'), plan_type: '', observed_at: iso(now - day) }
    const event = (key: string, model: string, third: boolean): SeedEvent => ({
      dedupe_key: key,
      account_ref_hash: uniq('max'),
      provider: 'anthropic',
      product: 'claude-code',
      originator: 'cli',
      model,
      third_party: third,
      occurred_at: iso(now - 30 * minute),
      input: 1000,
      output: 100,
    })
    await seedSync(alice, {
      observations: [obs],
      events: [event('claude:a1', 'claude-opus-5-5', false), event('claude:a2', 'gpt-6-sol', true)],
      snapshots: [{ provider: 'anthropic', account_ref_hash: uniq('max'), source: 'claude-oauth-usage', observed_at: iso(now), buckets: [bucket(20, now + hour)] }],
    })
    // Bob only used a third-party model on the account.
    await seedSync(bob, { observations: [obs], events: [event('claude:b1', 'deepseek-v4-pro', true)] })

    const ov = await getOverview(alice, now - hour)
    const accounts = await mine(ov.accounts)
    expect(accounts).toHaveLength(1)
    const b = accounts[0].buckets[0]
    expect(b.models.map((m) => m.model)).toEqual(['claude-opus-5-5'])
    expect(b.third_party_models.map((m) => [m.model, m.used_percent, m.tokens, m.requests])).toEqual([
      ['deepseek-v4-pro', 0, 1100, 1],
      ['gpt-6-sol', 0, 1100, 1],
    ])
    for (const m of b.members) expect(m.used_percent).toBeCloseTo({ [uniq('alice')]: 20, [uniq('bob')]: 0 }[m.name], 9)
    for (const p of b.timeline!.points) expect(p.third_party ?? false).toBe(p.model !== 'claude-opus-5-5')
    expect(b.timeline!.points.filter((p) => p.third_party)).toHaveLength(2)
    expect(ov.you?.today.requests).toBe(1)
  })

  // Members learn from the overview whether the admin published the
  // dashboard, so the app can offer it.
  it('tells whether the dashboard is published', async () => {
    const alice = await pair(uniq('alice'))
    for (const published of [false, true]) {
      await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('public_dashboard', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
        .bind(String(published))
        .run()
      expect((await getOverview(alice)).dashboard_published ?? false).toBe(published)
    }
  })

  // A member who left an account no longer sees it, and finds it among the
  // accounts they left.
  it('hides an account its viewer left', async () => {
    const alice = await pair(uniq('alice'))
    const now = nowSec()
    await seedSync(alice, { observations: [{ provider: 'openai', account_ref_hash: uniq('plus'), hint: uniq('plus'), plan_type: '', observed_at: iso(now) }] })
    await env.DB.prepare(`UPDATE memberships SET share_weight = 0, left_at = ?1 WHERE person_id = ?2`).bind(now, alice.personID).run()
    const ov = await getOverview(alice)
    expect(await mine(ov.accounts)).toEqual([])
    expect(ov.left_accounts?.map((a) => [a.provider, a.label])).toEqual([['openai', uniq('plus')]])
  })
})

// Any member can read another member's usage over a period; it holds only
// that member's requests, and the quota's own models are totalled apart from
// third-party ones.
it('serves a member usage', async () => {
  const alice = await addPerson(uniq('alice'))
  const laptop = await pairDevice(alice, 'alice-laptop')
  const desktop = await pairDevice(alice, 'alice-desktop')
  const bob = await pair(uniq('bob'))
  const now = nowSec()
  const obs: api.Observation[] = [
    { provider: 'openai', account_ref_hash: uniq('plus'), hint: uniq('plus'), plan_type: '', observed_at: iso(now - 40 * day) },
    { provider: 'anthropic', account_ref_hash: uniq('max'), hint: uniq('max'), plan_type: '', observed_at: iso(now - 40 * day) },
  ]
  const event = (key: string, provider: string, ref: string, model: string, at: number, input: number, output: number): SeedEvent => ({
    dedupe_key: key,
    account_ref_hash: ref,
    provider,
    product: 'codex',
    model,
    occurred_at: iso(at),
    input,
    cached_input: 3 * input,
    output,
  })
  await seedSync(laptop, {
    observations: obs,
    events: [
      event('codex:1', 'openai', uniq('plus'), 'gpt-5.5', now - hour, 100, 10),
      { ...event('claude:tp', 'anthropic', uniq('max'), 'deepseek-v4.1-flash', now - 30 * minute, 50, 5), third_party: true, gateway: 'opencodex' },
      event('codex:old', 'openai', uniq('plus'), 'gpt-5.5', now - 10 * day, 1000, 100), // within 30 days only
    ],
  })
  await seedSync(desktop, { observations: obs, events: [event('claude:1', 'anthropic', uniq('max'), 'claude-opus-5-5', now - 2 * hour, 1000, 500)] })
  await seedSync(bob, { observations: obs, events: [event('codex:b1', 'openai', uniq('plus'), 'gpt-5.5', now - hour, 7, 1)] })

  const usage = (c: Client | null, personID: string, period: string) =>
    request<api.MemberUsage>('GET', `${base}/people/${personID}/usage?period=${period}`, undefined, c?.token ?? '')

  const { status, body: u } = await usage(bob, alice.id, '7d')
  expect([status, u.name, u.is_you, u.period]).toEqual([200, uniq('alice'), false, '7d'])
  // Two quota requests, without bob's, the third-party one or the old one:
  // 100 + 1,000 input, 3 x that cached, 10 + 500 output.
  expect([u.total.input, u.total.cached_input, u.total.output, u.total.requests]).toEqual([1100, 3300, 510, 2])
  expect([u.accounts.length, u.models.length]).toEqual([2, 2])
  expect(u.third_party_models.map((m) => [m.model, m.gateway, m.totals.input])).toEqual([['deepseek-v4.1-flash', 'opencodex', 50]])
  expect(Object.fromEntries(u.devices.map((d) => [d.name, d.totals.requests]))).toEqual({ 'alice-laptop': 1, 'alice-desktop': 1 })

  // An unknown period is 30 days, which reaches the older request.
  const all = await usage(laptop, alice.id, 'nope')
  expect([all.status, all.body.is_you, all.body.period, all.body.total.requests]).toEqual([200, true, '30d', 3])
  expect((await usage(bob, 'no-such-person', '7d')).status).toBe(404)
  expect((await usage(null, alice.id, '7d')).status).toBe(401)
})

describe('usage report', () => {
  it('prices, groups and bins a member usage', async () => {
    const alice = await addPerson(uniq('alice'))
    const laptop = await pairDevice(alice, 'alice-laptop')
    const desktop = await pairDevice(alice, 'alice-desktop')
    const bob = await pair(uniq('bob'))
    const now = nowSec()
    const obs: api.Observation[] = [{ provider: 'anthropic', account_ref_hash: uniq('max'), hint: uniq('max'), plan_type: '', observed_at: iso(now - 40 * day) }]
    const event = (key: string, session: string, model: string, at: number, input: number, cached: number, output: number): SeedEvent => ({
      dedupe_key: key,
      account_ref_hash: uniq('max'),
      provider: 'anthropic',
      product: 'claude-code',
      session_id: session,
      model,
      occurred_at: iso(at),
      input,
      cached_input: cached,
      output,
    })
    await seedSync(laptop, {
      observations: obs,
      events: [
        event('c:1', 's1', 'claude-opus-5-5', now - hour, 1_000_000, 2_000_000, 0),
        { ...event('c:fast', 's2', 'claude-opus-5-5', now - 2 * hour, 1_000_000, 0, 0), speed: 'fast' },
        { ...event('c:tp', 's1', 'deepseek-v4', now - hour, 500, 0, 5), third_party: true, gateway: 'opencodex' },
        event('c:old', 's0', 'claude-opus-5-5', now - 20 * day, 1_000_000, 0, 0), // outside 7 days
      ],
    })
    await seedSync(desktop, { observations: obs, events: [event('c:d', 's3', 'claude-sonnet-5', now - 3 * hour, 1_000_000, 0, 0)] })

    const get = (c: Client, q: string) => c.do<api.UsageReport>('GET', `${base}/people/${alice.id}/report?${q}`)
    const { status, body: r } = await get(laptop, 'period=7d&tz=Asia/Taipei')
    expect([status, r.is_you, r.period, r.bin_minutes]).toEqual([200, true, '7d', 24 * 60])
    // Opus at $5/M input, $0.5/M cached; the fast request at six times;
    // Sonnet at $3/M. The third-party request has no cost.
    expect(r.total.cost_usd).toBeCloseTo(5 + 1 + 6 * 5 + 3, 9)
    expect(r.total.requests).toBe(3)
    expect(r.cost.cache_savings).toBeCloseTo(2 * 4.5, 9)
    expect(r.cost.cached_input).toBeCloseTo(1, 9)
    expect([r.sessions, r.products.length, r.products[0].sessions]).toEqual([3, 1, 3])
    const speeds = Object.fromEntries(r.speeds.map((s) => [s.speed, s.cost_usd]))
    expect(speeds.fast).toBeCloseTo(30, 9)
    expect(speeds.standard).toBeCloseTo(9, 9)
    expect(r.models.some((m) => m.third_party && m.totals.cost_usd === 0 && m.totals.input === 500)).toBe(true)
    expect(r.series.reduce((s, p) => s + p.tokens, 0)).toBe(5_000_000)
    // Taipei is UTC+8 all year, so its midnights are 16:00 UTC.
    for (const p of r.series) expect(new Date(p.start).getUTCHours()).toBe(16)
    expect(r.devices).toHaveLength(2)

    const desktopID = r.devices.find((d) => d.name === 'alice-desktop')!.id
    const one = (await get(bob, `period=24h&device=${desktopID}`)).body
    expect([one.total.requests, one.bin_minutes, one.is_you]).toEqual([1, 60, false])
    expect((await get(laptop, 'tz=Mars/Olympus')).status).toBe(400)
    expect((await get(laptop, 'tz=%2B05:30')).status).toBe(400)
    expect((await get(laptop, `product=${'x'.repeat(513)}`)).status).toBe(400)
    expect((await get(laptop, '')).body.period).toBe('7d')
  })

  // The report bins as the Go server's Postgres query does: by the zone's
  // wall-clock hour or day, a repeated hour into its later instant.
  describe('binning in a zone', () => {
    async function seedAt(times: number[]): Promise<string> {
      const c = await pair(uniq('alice'))
      await seedSync(c, {
        events: times.map((t, i) => ({
          dedupe_key: `e${i}`,
          account_ref_hash: uniq('max'),
          provider: 'anthropic',
          product: 'claude-code',
          model: 'claude-opus-5-5',
          occurred_at: iso(t),
          input: 1,
        })),
      })
      return c.personID
    }
    const series = (r: api.UsageReport | null) => r!.series.map((p) => [p.start, p.tokens])
    const all = { device_id: '', product: '' }

    it('starts hours on a quarter past in Kathmandu', async () => {
      // Nepal is UTC+5:45, so its hours start at :15 UTC.
      const now = Date.UTC(2026, 5, 10, 12, 0)
      const id = await seedAt([Date.UTC(2026, 5, 10, 11, 20), Date.UTC(2026, 5, 10, 11, 10)])
      const r = await report(env.DB, '', id, reportPeriodByID('24h'), all, 'Asia/Kathmandu', now)
      expect(r!.start).toBe(iso(Date.UTC(2026, 5, 9, 12, 15)))
      expect(series(r)).toEqual([
        [iso(Date.UTC(2026, 5, 10, 10, 15)), 1],
        [iso(Date.UTC(2026, 5, 10, 11, 15)), 1],
      ])
    })

    it('puts both runs of a repeated hour in its later one', async () => {
      // New York falls back at 06:00 UTC on 1 November 2026: 01:00-02:00
      // local runs twice, first in EDT (05:00Z) then in EST (06:00Z).
      const now = Date.UTC(2026, 10, 1, 12)
      const id = await seedAt([Date.UTC(2026, 10, 1, 4, 30), Date.UTC(2026, 10, 1, 5, 30), Date.UTC(2026, 10, 1, 6, 30)])
      const r = await report(env.DB, '', id, reportPeriodByID('24h'), all, 'America/New_York', now)
      expect(series(r)).toEqual([
        [iso(Date.UTC(2026, 10, 1, 4)), 1],
        [iso(Date.UTC(2026, 10, 1, 6)), 2],
      ])
      const days = await report(env.DB, '', id, reportPeriodByID('7d'), all, 'America/New_York', now)
      expect(days!.start).toBe(iso(Date.UTC(2026, 9, 26, 4)))
      expect(series(days)).toEqual([[iso(Date.UTC(2026, 10, 1, 4)), 3]])
    })

    it('starts a 24-hour report from the first run of a repeated hour', async () => {
      // During the second 01:xx in New York, Go's time.Date resolves the
      // hour's start to its first run (05:00Z), 23 hours before which the
      // report starts.
      const id = await seedAt([])
      const r = await report(env.DB, '', id, reportPeriodByID('24h'), all, 'America/New_York', Date.UTC(2026, 10, 1, 6, 30))
      expect(r!.start).toBe(iso(Date.UTC(2026, 9, 31, 6)))
    })
  })
})
