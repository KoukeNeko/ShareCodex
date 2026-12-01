// Ports of internal/server/query/overview_test.go.
import { describe, expect, it } from 'vitest'
import { cost, FAST_MULTIPLIER, SPEED_FAST } from '../src/attribution'
import { bucketOverview, groupActiveUsers, pastResets, sortedBuckets, usageTotals } from '../src/query/overview'
import { BUCKET_FIVE_HOUR, BUCKET_WEEKLY, fiveHourModelBucket, type Observed, type Snapshot } from '../src/quota/quota'
import type { Member, UsageRow } from '../src/storage/reads'

const minute = 60_000
const hour = 60 * minute
const tokens = (t: Partial<UsageRow>) => ({ input: 0, cached_input: 0, cache_write: 0, output: 0, reasoning_output: 0, ...t })
const row = (r: Partial<UsageRow> & Pick<UsageRow, 'person_id' | 'model' | 'requests'>): UsageRow => ({
  device_name: '',
  gateway: '',
  ...tokens(r),
  ...r,
})
const members: Member[] = [
  { person_id: 'a', name: 'alice', share_weight: 1 },
  { person_id: 'b', name: 'bob', share_weight: 1 },
]

describe('bucketOverview', () => {
  const now = Date.UTC(2026, 8, 24, 12)
  const bucket = (used: number, resets: number): Observed => ({
    key: BUCKET_FIVE_HOUR,
    used_percent: used,
    resets_at: resets,
    window_minutes: 300,
    observed_at: 0,
  })

  it('breaks down models', () => {
    const opus = { input: 1000, cached_input: 500, output: 200 }
    const sonnet = { input: 3000, output: 100 }
    const bo = bucketOverview(
      bucket(60, now + 2 * hour),
      now,
      members,
      [
        row({ person_id: 'a', model: 'claude-opus-5-5', ...opus, requests: 2 }),
        row({ person_id: 'b', model: 'claude-opus-5-5', ...opus, requests: 1 }),
        row({ person_id: 'b', model: 'claude-sonnet-5', ...sonnet, requests: 4 }),
      ],
      'a',
    )
    expect(bo.models).toHaveLength(2)
    const opusCost = 2 * cost('claude-opus-5-5', tokens(opus))
    const sonnetCost = cost('claude-sonnet-5', tokens(sonnet))
    const top = bo.models[0]
    expect([top.model, top.requests, top.tokens]).toEqual(['claude-opus-5-5', 3, 2 * 1700])
    expect(top.used_percent).toBeCloseTo((60 * opusCost) / (opusCost + sonnetCost), 9)
    expect(bo.models.reduce((s, m) => s + m.used_percent, 0)).toBeCloseTo(60, 9)
    for (const m of bo.members) {
      expect(m.models.reduce((s, mm) => s + mm.used_percent, 0)).toBeCloseTo(m.used_percent, 9)
    }
    const alice = bo.members.find((m) => m.name === 'alice')!
    expect(alice.models.map((m) => m.model)).toEqual(['claude-opus-5-5'])
    const bob = bo.members.find((m) => m.name === 'bob')!
    expect(bob.models.map((m) => m.model)).toEqual(['claude-opus-5-5', 'claude-sonnet-5'])
  })

  // One person's usage splits by device, most used first, and adds up to
  // their share.
  it('splits members by device', () => {
    const tok = { input: 1000, output: 100 }
    const bo = bucketOverview(
      bucket(40, now + 2 * hour),
      now,
      members,
      [
        row({ person_id: 'a', device_name: 'mac', model: 'claude-opus-5-5', ...tok, requests: 1 }),
        row({ person_id: 'a', device_name: 'linux', model: 'claude-opus-5-5', ...tok, requests: 1 }),
        row({ person_id: 'a', device_name: 'linux', model: 'claude-opus-5-5', ...tok, requests: 1 }),
        row({ person_id: 'b', device_name: 'pc', model: 'claude-opus-5-5', ...tok, requests: 1 }),
      ],
      'a',
    )
    const alice = bo.members.find((m) => m.name === 'alice')!
    expect(alice.devices.map((d) => d.name)).toEqual(['linux', 'mac'])
    expect(alice.devices[0].used_percent).toBeCloseTo(20, 9)
    expect(alice.devices[1].used_percent).toBeCloseTo(10, 9)
    expect(alice.devices[0].used_percent + alice.devices[1].used_percent).toBeCloseTo(alice.used_percent, 9)
  })

  it('has no models after a reset', () => {
    const bo = bucketOverview(bucket(60, now - minute), now, [], [row({ person_id: 'a', model: 'claude-opus-5-5', input: 10, requests: 1 })], 'a')
    expect(bo.reset).toBe(true)
    expect(bo.used_percent).toBe(0)
    expect(bo.models).toEqual([])
    expect(bo.unattributed_percent).toBe(0)
    for (const m of bo.members) expect([m.used_percent, m.requests]).toEqual([0, 0])
  })
})

it('groups active users', () => {
  const d = (account_id: string, person_id: string, person_name: string, device_name: string) => ({
    account_id,
    device_id: '',
    person_id,
    person_name,
    device_name,
  })
  const got = groupActiveUsers(
    [
      d('max', 'c', 'carol', 'pc'),
      d('max', 'b', 'bob', 'laptop'),
      d('max', 'a', 'alice', 'mac'),
      d('max', 'b', 'bob', 'desktop'),
      // bob's desktop is on max in both the CLI and Claude Desktop.
      d('max', 'b', 'bob', 'desktop'),
      d('plus', 'a', 'alice', 'mac'),
    ],
    'b',
  )
  const max = got.get('max')!
  expect(max.map((u) => [u.name, u.is_you])).toEqual([
    ['bob', true],
    ['alice', false],
    ['carol', false],
  ])
  expect(max[0].devices).toEqual(['desktop', 'laptop'])
  expect(got.get('plus')!.map((u) => [u.name, u.is_you])).toEqual([['alice', false]])
})

describe('pastResets', () => {
  // The timeline marks where earlier windows reset. A reading of a window
  // that has not started yet reports a reset a full window away, which moves
  // with every idle reading; those are not resets.
  it('marks earlier windows inside the timeline', () => {
    const now = Date.UTC(2026, 8, 30, 8, 25)
    const at = (h: number, m: number, ms = 0) => Date.UTC(2026, 8, 30, h, m, 0, ms)
    const snap = (observed: number, resets: number | undefined, key: string): Snapshot => ({
      device_id: '',
      source: '',
      observed_at: observed,
      buckets: [{ key, resets_at: resets, window_minutes: 300 }],
    })
    const snaps = [
      snap(at(8, 1), at(8, 20, 647), BUCKET_FIVE_HOUR),
      snap(at(8, 16), at(8, 20, 142), BUCKET_FIVE_HOUR), // the same window, read again
      snap(at(8, 21), undefined, BUCKET_FIVE_HOUR), // after the reset, before a new window
      snap(at(1, 20), at(3, 20), BUCKET_FIVE_HOUR), // before the timeline starts
      snap(at(8, 0), at(9, 0), BUCKET_WEEKLY), // another bucket
      // Idle readings: each reports a window that would start then.
      snap(at(0, 43), at(5, 43), BUCKET_FIVE_HOUR),
      snap(at(0, 46), at(5, 46), BUCKET_FIVE_HOUR),
    ]
    expect(pastResets(snaps, BUCKET_FIVE_HOUR, now - 5 * hour, now, 15 * minute)).toEqual([at(8, 20)])
  })

  // A few wrong readings, such as statusLine readings from a session on
  // another account, must not pass for a reset when many more readings show
  // one window running through it, and must not hide the real reset either.
  it('ignores outvoted readings', () => {
    const week = 10080
    const at = (day: number, h: number) => Date.UTC(2026, 8, day, h)
    const snap = (observed: number, resets: number): Snapshot => ({
      device_id: '',
      source: '',
      observed_at: observed,
      buckets: [{ key: BUCKET_WEEKLY, resets_at: resets, window_minutes: week }],
    })
    const snaps: Snapshot[] = []
    for (let h = 0; h < 20; h++) snaps.push(snap(at(25, 17) + h * hour, at(27, 9))) // the real window
    for (let m = 0; m < 3; m++) snaps.push(snap(at(26, 19) + m * minute, at(30, 11))) // stray readings
    for (let h = 0; h < 60; h++) snaps.push(snap(at(27, 17) + h * hour, Date.UTC(2026, 9, 4, 9))) // the next window
    const now = at(30, 12)
    expect(pastResets(snaps, BUCKET_WEEKLY, now - 7 * 24 * hour, now, (week * minute) / 2)).toEqual([at(27, 9)])
  })
})

it('sorts Gemini before Claude', () => {
  const latest = new Map<string, Observed>()
  for (const k of [fiveHourModelBucket('claude'), fiveHourModelBucket('gemini')]) latest.set(k, { key: k, observed_at: 0 })
  expect(sortedBuckets(latest).map((b) => b.key)).toEqual(['five_hour_gemini', 'five_hour_claude'])
})

// Today's cost in the popup's footer must price fast mode like the usage
// report does, or the two disagree on the same requests.
it('prices fast mode in usage totals', () => {
  const t = { ...tokens({ input: 1000, output: 1000 }), requests: 0 }
  const standard = usageTotals([{ model: 'claude-opus-5-5', speed: 'standard', ...t }])
  const fast = usageTotals([{ model: 'claude-opus-5-5', speed: SPEED_FAST, ...t }])
  expect(standard.cost_usd).toBeGreaterThan(0)
  expect(fast.cost_usd).toBeCloseTo(standard.cost_usd * FAST_MULTIPLIER, 9)
})
