// Ported from internal/quota/capacity_test.go.
import { describe, expect, it } from 'vitest'
import type { PlanInterval } from '../src/account'
import {
  calibrate,
  EXCLUDED_LOW_COST,
  EXCLUDED_NO_SAMPLE,
  EXCLUDED_PLAN_CHANGED,
  EXCLUDED_UNKNOWN_PLAN,
  fit,
  FIT_BORDERLINE,
  FIT_OVER,
  FIT_SAFE,
  FIVE_HOUR_SPAN,
  fiveHourRate,
  fiveHourWindows,
  knownPlans,
  mergeReplays,
  emptyReplay,
  MIN_SAMPLE_COST,
  normalizePlan,
  planMultiple,
  blockedPercent,
  replaySessions,
  replaySessionsSeries,
  replayWeekly,
  replayWeeklySeries,
  rolling,
  SERIES_MAX_POINTS,
  thinSeries,
  weeklyRate,
  weeklyWindows,
  WEEKLY_SPAN,
  worstWeekly,
  type Calibration,
  type Demand,
  type Reading,
  type SeriesPoint,
  type Window,
} from '../src/quota/capacity'

const minute = 60_000
const hour = 60 * minute
const t0 = Date.UTC(2026, 8, 30)
const hours = (h: number) => t0 + h * hour
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9
const reading = (r: Partial<Reading> & Pick<Reading, 'observedAt' | 'resetsAt' | 'usedPercent'>): Reading => ({ snapshotPlan: '', ...r })

// planFrom is a plan lookup that gives plan from the time from on and the
// reading's own plan before it.
const planFrom = (from: number, plan: string) => (t: number, snapshot: string) => (t >= from ? plan : normalizePlan(snapshot))

describe('rolling', () => {
  it('measures usage and its peak', () => {
    const window = 5 * hour
    // Active at t0 until t0+3h; at t0+1h until t0+6h; at t0+4h until t0+9h.
    const r = rolling(
      [
        { at: t0 - 2 * hour, weight: 10 },
        { at: t0 + hour, weight: 20 },
        { at: t0 + 4 * hour, weight: 15 },
      ],
      t0,
      t0 + 10 * hour,
      window,
    )
    expect(r.peak).toBe(35)
    expect(r.peakAt).toBe(t0 + 4 * hour)
    expect(r.spans).toHaveLength(6)
    expect(r.spans[0].start).toBe(t0)
    expect(r.spans[5].end).toBe(t0 + 10 * hour)
  })

  it('is one zero span without events and none without a span', () => {
    const now = Date.now()
    const r = rolling([], now, now + hour, 5 * hour)
    expect(r.peak).toBe(0)
    expect(r.spans).toHaveLength(1)
    expect(rolling([], now, now, 5 * hour).spans).toHaveLength(0)
  })
})

describe('plans', () => {
  it('know their published multiples', () => {
    for (const [plan, want] of Object.entries({ pro: 1, 'Max 5x': 5, ' max  20x ': 20 })) expect(planMultiple(plan), plan).toBe(want)
    expect(planMultiple('team')).toBeUndefined()
    expect(knownPlans()).toEqual(['pro', 'max 5x', 'max 20x'])
  })
})

describe('five-hour windows', () => {
  // Readings of one window report reset times that differ by seconds; they
  // are one window, and the window's usage sample is its last reading below
  // 100%.
  it('merge jitter and sample the last reading below full', () => {
    const resets = t0 + 5 * hour
    const demand = [
      { at: t0 + hour, weight: 40 },
      { at: t0 + 2 * hour, weight: 60 },
      { at: t0 + 4 * hour, weight: 500 },
    ]
    const ws = fiveHourWindows(
      [
        reading({ observedAt: t0 + 30 * minute, resetsAt: resets + 20_000, usedPercent: 2 }),
        reading({ observedAt: t0 + 2 * hour + minute, resetsAt: resets, usedPercent: 25 }),
        reading({ observedAt: t0 + 3 * hour, resetsAt: resets - 30_000, usedPercent: 30 }),
        reading({ observedAt: t0 + 4 * hour + minute, resetsAt: resets, usedPercent: 100 }),
        reading({ observedAt: t0 + 4 * hour + 6 * minute, resetsAt: resets, usedPercent: 100 }),
      ],
      planFrom(t0, 'max 5x'),
      demand,
    )
    expect(ws).toHaveLength(1)
    const w = ws[0]
    expect(w).toMatchObject({ start: t0, resetsAt: resets, plan: 'max 5x', excluded: '' })
    // Sample: 30% at 03:00 over the $100 recorded by then.
    expect(near(w.ratio, 0.3)).toBe(true)
    expect(w).toMatchObject({ saturated: true, firstFull: t0 + 4 * hour + minute, maxUsed: 100, maxAt: t0 + 4 * hour + minute })
    // Counted once however many readings sat at 100%, and the demand through
    // the first of them.
    expect(near(w.costAtMax, 600)).toBe(true)
  })

  it('are separated by reset', () => {
    const r = (observed: number, reset: number, used: number) => reading({ observedAt: t0 + observed, resetsAt: t0 + reset, usedPercent: used })
    const ws = fiveHourWindows([r(hour, 5 * hour, 10), r(6 * hour, 10 * hour, 10), r(2 * hour, 5 * hour, 20)], planFrom(t0, 'pro'), [
      { at: t0 + minute, weight: 100 },
      { at: t0 + 6 * hour, weight: 100 },
    ])
    expect(ws.map((w) => w.resetsAt)).toEqual([t0 + 5 * hour, t0 + 10 * hour])
    expect(near(ws[0].ratio, 0.2)).toBe(true)
    expect(near(ws[1].ratio, 0.1)).toBe(true)
  })

  it('are excluded for a reason', () => {
    const resets = t0 + 5 * hour
    const rd = (at: number, used: number, plan: string) => reading({ observedAt: t0 + at, resetsAt: resets, usedPercent: used, snapshotPlan: plan })
    const demand = [{ at: t0 + minute, weight: MIN_SAMPLE_COST }]
    const known = (_t: number, snapshot: string) => normalizePlan(snapshot)
    const tests: [string, Reading[], Demand[], string][] = [
      ['unknown plan', [rd(hour, 50, '')], demand, EXCLUDED_UNKNOWN_PLAN],
      ['plan changed inside', [rd(hour, 50, 'pro'), rd(2 * hour, 60, 'max 5x')], demand, EXCLUDED_PLAN_CHANGED],
      ['plan known only for part', [rd(hour, 50, ''), rd(2 * hour, 60, 'pro')], demand, EXCLUDED_PLAN_CHANGED],
      ['nothing between 5 and 100', [rd(hour, 4.9, 'pro'), rd(2 * hour, 100, 'pro')], demand, EXCLUDED_NO_SAMPLE],
      ['too little demand', [rd(hour, 50, 'pro')], [{ at: t0 + minute, weight: MIN_SAMPLE_COST - 0.01 }], EXCLUDED_LOW_COST],
      ['exactly the least demand', [rd(hour, 50, 'pro')], demand, ''],
      ['exactly 5 percent', [rd(hour, 5, 'pro')], demand, ''],
    ]
    for (const [name, readings, d, want] of tests) {
      const ws = fiveHourWindows(readings, known, d)
      expect(ws, name).toHaveLength(1)
      expect(ws[0].excluded, name).toBe(want)
      if (want !== '') expect(ws[0].ratio, name).toBe(0)
      if (want === EXCLUDED_PLAN_CHANGED) expect(ws[0].plan, name).toBe('')
    }
  })

  // Demand at the window's start and at the sampling reading's instant both
  // count.
  it('count cost with inclusive bounds', () => {
    const demand = [
      { at: t0 - 1000, weight: 1000 },
      { at: t0, weight: 4 },
      { at: t0 + hour, weight: 6 },
      { at: t0 + hour + 1000, weight: 1000 },
    ]
    const ws = fiveHourWindows([reading({ observedAt: t0 + hour, resetsAt: t0 + 5 * hour, usedPercent: 20 })], planFrom(t0, 'pro'), demand)
    expect(ws).toHaveLength(1)
    expect(near(ws[0].ratio, 2)).toBe(true)
  })
})

// A plan change restarts a week's use with the reset time unchanged, so the
// week splits at the interval, and a week without an interval is unknown.
describe('weekly windows', () => {
  it('start at the plan interval', () => {
    const resets = t0 + 7 * 24 * hour
    const upgrade = t0 + 3 * 24 * hour
    const interval = (id: string, plan: string, effectiveAt: number, endedAt?: number): PlanInterval => ({
      id,
      account_id: 'acct',
      plan_type: plan,
      effective_at: effectiveAt,
      ended_at: endedAt,
      reason: '',
      source: '',
      precision: '',
      created_at: 0,
    })
    const intervals = [interval('a', 'pro', t0 - 30 * 24 * hour, upgrade), interval('b', 'Max 5x', upgrade)]
    const demand = [
      { at: t0 + 24 * hour, weight: 100 },
      { at: upgrade + hour, weight: 50 },
      { at: upgrade + 2 * hour, weight: 50 },
    ]
    const rd = (at: number, used: number) => reading({ observedAt: at, resetsAt: resets, usedPercent: used })
    let ws = weeklyWindows([rd(t0 + 48 * hour, 82), rd(upgrade + 3 * hour, 20), rd(upgrade + 4 * hour, 25)], intervals, demand)
    expect(ws).toHaveLength(2)
    expect(ws[0]).toMatchObject({ plan: 'pro', start: resets - WEEKLY_SPAN })
    expect(near(ws[0].ratio, 0.82)).toBe(true)
    // The after window starts at the interval, not a week before the reset,
    // so the earlier demand does not count against it.
    expect(ws[1]).toMatchObject({ plan: 'max 5x', start: upgrade })
    expect(near(ws[1].ratio, 0.25)).toBe(true)

    // An interval that began before the week does not move its start.
    ws = weeklyWindows([rd(t0 + 48 * hour, 10)], [interval('a', 'pro', t0 - 100 * 24 * hour)], demand)
    expect(ws.map((w) => w.start)).toEqual([resets - WEEKLY_SPAN])

    // Without an interval a week's plan is not known, whatever readings say.
    ws = weeklyWindows([reading({ observedAt: t0 + 48 * hour, resetsAt: resets, usedPercent: 10, snapshotPlan: 'pro' })], [], demand)
    expect(ws.map((w) => w.excluded)).toEqual([EXCLUDED_UNKNOWN_PLAN])
  })
})

describe('calibration', () => {
  it('takes the median by plan', () => {
    const w = (plan: string, ratio: number, excluded = ''): Window => ({
      start: 0,
      resetsAt: 0,
      plan,
      maxUsed: 0,
      saturated: false,
      costAtMax: 0,
      ratio,
      excluded,
    })
    const cal = calibrate([
      w('max 5x', 0.4),
      w('max 5x', 0.2),
      w('max 5x', 0.3),
      w('max 5x', 9, EXCLUDED_LOW_COST),
      w('max 20x', 0.1),
      w('max 20x', 0.3),
      w('pro', 0),
    ])
    // An odd count's middle.
    const m5 = cal.get('max 5x')!
    expect(m5).toMatchObject({ samples: 3, min: 0.2, max: 0.4 })
    expect(near(m5.median, 0.3)).toBe(true)
    // An even count's mean of the middle two.
    expect(cal.get('max 20x')!.samples).toBe(2)
    expect(near(cal.get('max 20x')!.median, 0.2)).toBe(true)
    expect(cal.has('pro')).toBe(false)
  })

  it('measures or derives a five-hour rate', () => {
    const c = (samples: number, median: number): Calibration => ({ samples, median, min: 0, max: 0 })
    const cal = new Map([
      ['max 5x', c(3, 0.25)],
      ['max 20x', c(1, 0.1)],
    ])
    expect(fiveHourRate('Max 5x', cal)).toEqual([0.25, 'measured'])
    // One sample is not a measurement: the plan with the most samples, scaled
    // by the published multiple, stands in.
    let [k, b] = fiveHourRate('max 20x', cal)
    expect(near(k, (0.25 * 5) / 20)).toBe(true)
    expect(b).toBe('derived')
    ;[k, b] = fiveHourRate('pro', cal)
    expect(near(k, 1.25)).toBe(true)
    expect(b).toBe('derived')
    expect(fiveHourRate('max 5x', new Map())[1]).toBe('insufficient')
    expect(fiveHourRate('team', cal)[1]).toBe('insufficient')
    // A plan's single sample can stand for itself, but only as derived.
    expect(fiveHourRate('max 20x', new Map([['max 20x', c(1, 0.1)]]))).toEqual([0.1, 'derived'])
    // Samples decide among sources; a tie goes to the smaller name.
    const tie = new Map([
      ['pro', c(1, 1.5)],
      ['max 5x', c(1, 0.3)],
    ])
    expect(near(fiveHourRate('max 20x', tie)[0], (0.3 * 5) / 20)).toBe(true)
  })

  // No weekly multiple is published, so a weekly rate is never derived.
  it('never derives a weekly rate', () => {
    const cal = new Map([['max 5x', { samples: 1, median: 0.042, min: 0, max: 0 }]])
    expect(weeklyRate('max 5x', cal)).toEqual([0.042, 'measured'])
    expect(weeklyRate('max 20x', cal)[1]).toBe('insufficient')
  })

  it('reads the fit of a peak', () => {
    for (const [peak, want] of [
      [0, FIT_SAFE],
      [79.99, FIT_SAFE],
      [80, FIT_BORDERLINE],
      [100, FIT_BORDERLINE],
      [100.01, FIT_OVER],
    ] as const) {
      expect(fit(peak), String(peak)).toBe(want)
    }
  })
})

describe('session replay', () => {
  it('opens a session at the first request after the last ends', () => {
    const demand = [
      { at: hours(0), weight: 60 },
      { at: hours(4.9), weight: 30 }, // same session: 90 of 100
      { at: hours(5), weight: 60 }, // exactly at the end: a new session
      { at: hours(5), weight: 60 }, // simultaneous: the same session, now 120
      { at: hours(5.5), weight: 10 }, // after the hit: blocked
      { at: hours(20), weight: 100 }, // fills the session exactly: not a hit
    ]
    const r = replaySessions(demand, 100, FIVE_HOUR_SPAN, hours(0), hours(24))
    expect(r.windows).toBe(3)
    expect(r.hitWindows).toBe(1)
    // The request that crosses the line is the hit; only later ones are blocked.
    expect(r.firstHit).toBe(hours(5))
    expect(near(r.blocked, 10)).toBe(true)
    expect(near(r.total, 320)).toBe(true)
    expect(near(r.peakPercent, 130)).toBe(true)
    expect(near(blockedPercent(r), (10 / 320) * 100)).toBe(true)
  })

  it('counts only windows opened in the span', () => {
    const demand = [
      { at: hours(0), weight: 500 },
      { at: hours(6), weight: 10 },
      { at: hours(30), weight: 10 },
    ]
    // The session at hour 0 only places the one at 6; the one at 30 is after the span.
    const r = replaySessions(demand, 100, FIVE_HOUR_SPAN, hours(1), hours(24))
    expect(r).toMatchObject({ windows: 1, hitWindows: 0 })
    expect(near(r.total, 10)).toBe(true)
    expect(near(r.peakPercent, 10)).toBe(true)
    // Zero-weight requests and a missing capacity replay nothing.
    expect(replaySessions([{ at: hours(0), weight: 0 }], 100, FIVE_HOUR_SPAN, hours(0), hours(1)).windows).toBe(0)
    expect(replaySessions(demand, 0, FIVE_HOUR_SPAN, hours(0), hours(24)).windows).toBe(0)
  })

  // Everyone on one limit hits it where two separate limits do not, and the
  // separate replays add up.
  it('adds up separate limits', () => {
    const alice = [{ at: hours(0), weight: 70 }]
    const bob = [{ at: hours(10), weight: 70 }]
    let shared = replaySessions([...alice, ...bob], 100, FIVE_HOUR_SPAN, hours(0), hours(24))
    expect(shared).toMatchObject({ hitWindows: 0, windows: 2 })
    const overlap = [{ at: hours(1), weight: 70 }]
    shared = replaySessions([...alice, ...overlap], 100, FIVE_HOUR_SPAN, hours(0), hours(24))
    expect(shared.hitWindows).toBe(1)
    expect(near(shared.peakPercent, 140)).toBe(true)
    const separate = mergeReplays(
      replaySessions(alice, 100, FIVE_HOUR_SPAN, hours(0), hours(24)),
      replaySessions(overlap, 100, FIVE_HOUR_SPAN, hours(0), hours(24)),
    )
    expect(separate).toMatchObject({ hitWindows: 0, windows: 2 })
    expect(near(separate.peakPercent, 70)).toBe(true)
    expect(near(separate.total, 140)).toBe(true)
    const a = { ...emptyReplay(), hitWindows: 1, firstHit: hours(9) }
    const b = { ...emptyReplay(), hitWindows: 1, firstHit: hours(3) }
    const m = mergeReplays(mergeReplays(emptyReplay(), a), b)
    expect(m.firstHit).toBe(hours(3))
    expect(m.hitWindows).toBe(2)
  })
})

describe('weekly replay', () => {
  it('steps back from the anchor', () => {
    const week = WEEKLY_SPAN
    const anchor = t0 + 2 * week + 36 * hour // the latest reset, in the future
    const demand = [
      { at: anchor - week - 24 * hour, weight: 40 }, // two weeks back
      { at: anchor - 6 * 24 * hour, weight: 70 },
      { at: anchor - 6 * 24 * hour + hour, weight: 40 }, // passes 100
      { at: anchor - hour, weight: 10 },
    ]
    let ws = replayWeekly(demand, 100, anchor, anchor - week - hour, anchor - minute)!
    expect(ws).toHaveLength(2)
    expect(ws[0].end).toBe(anchor - week)
    expect(near(ws[0].peakPercent, 40)).toBe(true)
    expect(ws[0].hitAt).toBeUndefined()
    expect(ws[1].end).toBe(anchor)
    expect(near(ws[1].peakPercent, 120)).toBe(true)
    expect(ws[1].hitAt).toBe(anchor - 6 * 24 * hour + hour)

    // A span inside one week, with the anchor in the past, is that week alone.
    ws = replayWeekly(demand, 100, anchor - 10 * week, anchor - 3 * 24 * hour, anchor)!
    expect(ws.map((w) => w.end)).toEqual([anchor])
    // A reset exactly at the span's start belongs to the week before it.
    ws = replayWeekly(demand, 100, anchor, anchor - week, anchor - week + hour)!
    expect(ws.map((w) => w.start)).toEqual([anchor - week])
    expect(replayWeekly(demand, 0, anchor, anchor - week - hour, anchor - minute)).toBeUndefined()
  })

  it('combines the worst of separate limits', () => {
    const a = [
      { start: 0, end: 0, peakPercent: 50, hitAt: hours(9) },
      { start: 0, end: 0, peakPercent: 120, hitAt: hours(4) },
    ]
    const b = [
      { start: 0, end: 0, peakPercent: 110, hitAt: hours(2) },
      { start: 0, end: 0, peakPercent: 30 },
    ]
    const w = worstWeekly(a, b)!
    expect(w.map((x) => [x.peakPercent, x.hitAt])).toEqual([
      [110, hours(2)],
      [120, hours(4)],
    ])
    expect(a[0].peakPercent).toBe(50)
  })
})

describe('series', () => {
  const seriesOf = (points: SeriesPoint[]) => points.map((p) => [(p.at - t0) / hour, p.percent])

  it('steps up and resets where a session ends', () => {
    const demand = [
      { at: hours(0), weight: 30 },
      { at: hours(1), weight: 30 },
      { at: hours(6), weight: 50 }, // after the first session ended at 5
      { at: hours(-8), weight: 90 }, // a session before the span only places where sessions begin
    ]
    const [r, series] = replaySessionsSeries(demand, 100, FIVE_HOUR_SPAN, hours(0), hours(24))
    expect(seriesOf(series)).toEqual([
      [0, 30],
      [1, 60],
      [5, 0],
      [6, 50],
      [11, 0],
    ])
    expect(r).toEqual(replaySessions(demand, 100, FIVE_HOUR_SPAN, hours(0), hours(24)))
    // Nothing past the span stays.
    const [, clipped] = replaySessionsSeries(demand, 100, FIVE_HOUR_SPAN, hours(0), hours(8))
    expect(seriesOf(clipped).at(-1)).toEqual([6, 50])
  })

  it('runs up and resets at the week', () => {
    const anchor = t0 + WEEKLY_SPAN
    const demand = [
      { at: t0 + 10 * minute, weight: 20 }, // before the span, in its week: still counts
      { at: t0 + hour, weight: 30 },
      { at: anchor + hour, weight: 10 },
    ]
    const [, series] = replayWeeklySeries(demand, 100, anchor, t0 + 30 * minute, anchor + 2 * hour)
    const week = WEEKLY_SPAN / hour
    expect(seriesOf(series)).toEqual([
      [0.5, 20],
      [1, 50],
      [week, 0],
      [week + 1, 10],
    ])
  })

  it("keeps each session's peak when thinned", () => {
    // 40 sessions of 300 requests a minute apart: far over the cap.
    const demand: Demand[] = []
    for (let s = 0; s < 40; s++) for (let i = 0; i < 300; i++) demand.push({ at: t0 + s * 6 * hour + i * minute, weight: 1 })
    const [, series] = replaySessionsSeries(demand, 1000, FIVE_HOUR_SPAN, t0, t0 + 10 * 24 * hour)
    expect(series.length).toBeLessThanOrEqual(SERIES_MAX_POINTS)
    expect(series.filter((p) => near(p.percent, 30))).toHaveLength(40)
    expect(series.filter((p) => p.percent === 0)).toHaveLength(40)
  })

  it('merges a minute to its highest and last', () => {
    const s = (sec: number, percent: number) => ({ at: t0 + sec * 1000, percent })
    expect(thinSeries([s(1, 10), s(10, 40), s(20, 0), s(61, 5), s(70, 7)])).toEqual([s(10, 40), s(20, 0), s(70, 7)])
  })
})
