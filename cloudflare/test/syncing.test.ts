import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { iso } from '../src/core'
import type { Event, Snapshot, SyncRequest, SyncResponse } from '../src/syncapi'
import { addPerson, api, pair, pairDevice, request, type Client } from './helpers'

const hour = 3600_000

function nowSec(): number {
  return Math.floor(Date.now() / 1000) * 1000
}

async function sync(c: Client, req: Partial<SyncRequest>): Promise<{ status: number; body: SyncResponse }> {
  return c.do<SyncResponse>('POST', `${api}/sync`, { version: 2, observations: [], events: [], snapshots: [], ...req })
}

async function account(ref: string) {
  return env.DB.prepare(`SELECT id, hint, label, plan_type FROM accounts WHERE ref_hash = ?1`)
    .bind(ref)
    .first<{ id: string; hint: string; label: string; plan_type: string }>()
}

async function usageRows(ref: string) {
  const { results } = await env.DB.prepare(
    `SELECT e.* FROM usage_events e JOIN accounts a ON a.id = e.account_id WHERE a.ref_hash = ?1 ORDER BY e.dedupe_key`,
  )
    .bind(ref)
    .all<{ dedupe_key: string; person_id: string; model: string; input: number; output: number; third_party: number; gateway: string; occurred_at: number }>()
  return results
}

async function snapshotCount(ref: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT count(*) AS n FROM quota_snapshots s JOIN accounts a ON a.id = s.account_id WHERE a.ref_hash = ?1`,
  )
    .bind(ref)
    .first<{ n: number }>()
  return row!.n
}

function fiveHour(ref: string, used: number, resets: number, at: number, extra: Partial<Snapshot> = {}): Snapshot {
  return {
    provider: 'anthropic',
    account_ref_hash: ref,
    source: 'claude-statusline',
    observed_at: iso(at),
    buckets: [{ key: 'five_hour', used_percent: used, resets_at: iso(resets), window_minutes: 300 }],
    ...extra,
  }
}

describe('sync', () => {
  it('stores a batch once and replaces a request only with its owner’s larger output', async () => {
    const alice = await pair('pso-alice')
    const bob = await pair('pso-bob')
    const now = nowSec()
    const obs = { provider: 'openai', account_ref_hash: 'pso-acct', hint: 'so***@example.com', plan_type: 'plus', observed_at: iso(now - hour) }
    const snap: Snapshot = {
      provider: 'openai',
      account_ref_hash: 'pso-acct',
      source: 'codex-rollout',
      observed_at: iso(now),
      buckets: [{ key: 'five_hour', used_percent: 40, resets_at: iso(now + 2 * hour), window_minutes: 300 }],
    }
    const event = (key: string, output: number): Event => ({
      dedupe_key: key, account_ref_hash: 'pso-acct', provider: 'openai', product: 'codex', originator: '', session_id: '',
      model: 'gpt-5.5', occurred_at: iso(now - hour / 2), input: 1_000_000, cached_input: 0, cache_write: 0, output, reasoning_output: 0,
    })
    const batch = { observations: [obs], events: [event('pso:a1', 0), event('pso:a2', 0), event('pso:a3', 0)], snapshots: [snap] }
    expect(await sync(alice, batch)).toEqual({ status: 200, body: { accepted: 5 } })
    expect(await sync(alice, batch)).toEqual({ status: 200, body: { accepted: 0 } })
    expect((await sync(bob, { observations: [obs], events: [event('pso:b1', 0)] })).body.accepted).toBe(2)

    const acct = await account('pso-acct')
    expect(acct).toMatchObject({ label: 'so***@example.com', plan_type: 'plus' })
    const members = await env.DB.prepare(`SELECT count(*) AS n FROM memberships WHERE account_id = ?1 AND share_weight = 1`)
      .bind(acct!.id)
      .first<{ n: number }>()
    expect(members!.n).toBe(2)

    expect((await sync(bob, { events: [event('pso:a1', 10)] })).body.accepted).toBe(0)
    expect((await sync(alice, { events: [event('pso:a1', 10)] })).body.accepted).toBe(1)
    expect((await usageRows('pso-acct')).find((e) => e.dedupe_key === 'pso:a1')!.output).toBe(10)
  })

  it('drops records a real client cannot produce without failing the batch', async () => {
    const alice = await pair('drop-alice')
    const now = nowSec()
    const event = (key: string, edit: Partial<Event> = {}): Event => ({
      dedupe_key: key, account_ref_hash: 'drop-acct', provider: 'anthropic', product: 'claude-code', originator: '', session_id: '',
      model: 'claude-opus-5-5', occurred_at: iso(now), input: 100, cached_input: 0, cache_write: 0, output: 0, reasoning_output: 0, ...edit,
    })
    const res = await sync(alice, {
      observations: [{ provider: 'anthropic', account_ref_hash: 'drop-acct', hint: 'h'.repeat(600), plan_type: '', observed_at: iso(now) }],
      events: [
        event('drop:ok'),
        event('drop:negative', { input: -1_000_000 }),
        event('drop:huge', { output: 9223372036854775807 }),
        event('drop:long', { model: 'm'.repeat(600) }),
      ],
    })
    expect(res).toEqual({ status: 200, body: { accepted: 1 } })
    expect((await account('drop-acct'))!.hint).toBe('')
    expect((await usageRows('drop-acct')).map((e) => e.dedupe_key)).toEqual(['drop:ok'])
  })

  it('refuses a malformed body and an unknown protocol', async () => {
    const alice = await pair('bad-alice')
    expect((await sync(alice, { version: 99 })).status).toBe(426)
    expect((await sync(alice, { version: 1 })).status).toBe(200)
    expect((await alice.do('POST', `${api}/sync`, { version: 2, events: [{ input: 'many' }] })).status).toBe(400)
    expect((await alice.do('POST', `${api}/sync`, { version: 2, events: [{ occurred_at: 'yesterday' }] })).status).toBe(400)
    expect((await request('POST', `${api}/sync`, { version: 2 })).status).toBe(401)
  })

  it('dates records no later than they arrive', async () => {
    const alice = await pair('skew-alice')
    const bob = await pair('skew-bob')
    const now = nowSec()
    const tomorrow = now + 15 * hour
    const before = Date.now()
    await sync(bob, {
      observations: [{ provider: 'anthropic', account_ref_hash: 'skew-acct', hint: '', plan_type: '', observed_at: iso(tomorrow) }],
      events: [{
        dedupe_key: 'skew:e', account_ref_hash: 'skew-acct', provider: 'anthropic', product: 'claude-code', originator: '', session_id: '',
        model: 'claude-opus-5-5', occurred_at: iso(tomorrow), input: 100, cached_input: 0, cache_write: 0, output: 0, reasoning_output: 0,
      }],
      snapshots: [fiveHour('skew-acct', 30, now - hour, tomorrow, { source: 'claude-oauth-usage' })],
      limit_events: [{ dedupe_key: 'skew:l', account_ref_hash: 'skew-acct', provider: 'anthropic', kind: '5h', occurred_at: iso(tomorrow), observed_at: iso(tomorrow) }],
    })
    expect((await sync(alice, { snapshots: [fiveHour('skew-acct', 10, now + 2 * hour, Date.now(), { source: 'claude-oauth-usage' })] })).status).toBe(200)
    const after = Date.now()

    const times = await env.DB.batch<{ t: number }>(
      [
        `SELECT observed_at AS t FROM observations o JOIN accounts a ON a.id = o.account_id WHERE a.ref_hash = 'skew-acct'`,
        `SELECT occurred_at AS t FROM usage_events WHERE dedupe_key = 'skew:e'`,
        `SELECT max(observed_at) AS t FROM quota_snapshots s JOIN accounts a ON a.id = s.account_id WHERE a.ref_hash = 'skew-acct'`,
        `SELECT occurred_at AS t FROM limit_events WHERE dedupe_key = 'skew:l'`,
        `SELECT observed_at AS t FROM limit_events WHERE dedupe_key = 'skew:l'`,
      ].map((q) => env.DB.prepare(q)),
    )
    for (const r of times) {
      expect(r.results[0].t).toBeGreaterThanOrEqual(before)
      expect(r.results[0].t).toBeLessThanOrEqual(after)
    }
  })

  it('names an account known only from a sign-in by its snapshot', async () => {
    const alice = await pair('signin-alice')
    const now = nowSec()
    const snap: Snapshot = {
      provider: 'anthropic', account_ref_hash: 'signin-acct', account_hint: 'de***@example.com', plan_type: 'max',
      source: 'claude-oauth-usage', observed_at: iso(now), buckets: [{ key: 'weekly', used_percent: 31, window_minutes: 10080 }],
    }
    expect(await sync(alice, { snapshots: [snap] })).toEqual({ status: 200, body: { accepted: 1 } })
    const acct = await account('signin-acct')
    expect(acct).toMatchObject({ label: 'de***@example.com', plan_type: 'max' })
    const obs = await env.DB.prepare(`SELECT count(*) AS n FROM observations WHERE account_id = ?1`).bind(acct!.id).first<{ n: number }>()
    expect(obs!.n).toBe(0)
  })

  it('corrects an account attribution without changing its owner', async () => {
    const alicePerson = await addPerson('fix-alice')
    const alice = await pairDevice(alicePerson, 'fix-alice-laptop')
    const desktop = await pairDevice(alicePerson, 'fix-alice-desktop')
    const bob = await pair('fix-bob')
    const carol = await pair('fix-carol')
    const now = nowSec()
    const event: Event = {
      dedupe_key: 'fix:m1:r1', account_ref_hash: 'fix-wrong', provider: 'anthropic', product: 'claude-code', originator: 'claude-desktop',
      session_id: 'desk', model: 'claude-opus-5-5', occurred_at: iso(now), input: 100, cached_input: 0, cache_write: 0, output: 0, reasoning_output: 0,
    }
    const snap = fiveHour('fix-wrong', 30, now + hour, now)
    expect((await sync(alice, { events: [event], snapshots: [snap] })).status).toBe(200)
    const corrected = { ...event, account_ref_hash: 'fix-correct', previous_account_ref_hash: 'fix-wrong' }
    const snapCorrected = { ...snap, account_ref_hash: 'fix-correct', previous_account_ref_hash: 'fix-wrong' }

    // Bob is another person: the record is not his to correct.
    expect(await sync(bob, { events: [corrected] })).toEqual({ status: 200, body: { accepted: 0, diverged: 1 } })
    // Alice's desktop never stored the request, but names the account the
    // server holds, so the correction applies.
    expect(await sync(desktop, { events: [corrected] })).toEqual({ status: 200, body: { accepted: 1 } })
    expect(await sync(desktop, { events: [corrected] })).toEqual({ status: 200, body: { accepted: 0 } })
    // Carol sends no previous ref, so nothing ties her view to the stored row.
    const third = { ...corrected, account_ref_hash: 'fix-third', previous_account_ref_hash: '' }
    expect(await sync(carol, { events: [third] })).toEqual({ status: 200, body: { accepted: 0, diverged: 1 } })

    // Snapshot correction stays with the device that took the reading.
    expect(await sync(alice, { snapshots: [snapCorrected] })).toEqual({ status: 200, body: { accepted: 2 } })
    expect(await sync(alice, { snapshots: [snapCorrected] })).toEqual({ status: 200, body: { accepted: 0 } })

    expect(await usageRows('fix-wrong')).toHaveLength(0)
    expect(await usageRows('fix-third')).toHaveLength(0)
    const rows = await usageRows('fix-correct')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ input: 100, person_id: alicePerson.id })
    expect(await snapshotCount('fix-wrong')).toBe(0)
    expect(await snapshotCount('fix-correct')).toBe(1)
  })

  it('applies a correction sent in the same batch as the reading it corrects', async () => {
    const alice = await pair('same-alice')
    const now = nowSec()
    const snap = fiveHour('same-wrong', 30, now + hour, now)
    const corrected = { ...snap, account_ref_hash: 'same-correct', previous_account_ref_hash: 'same-wrong' }
    expect(await sync(alice, { snapshots: [snap, corrected] })).toEqual({ status: 200, body: { accepted: 3 } })
    expect(await snapshotCount('same-wrong')).toBe(0)
    expect(await snapshotCount('same-correct')).toBe(1)
  })

  it('ignores a correction from protocol version 1', async () => {
    const alice = await pair('v1-alice')
    const event: Event = {
      dedupe_key: 'v1:legacy', account_ref_hash: 'v1-wrong', provider: 'anthropic', product: '', originator: 'cli', session_id: 'desk',
      model: '', occurred_at: iso(nowSec()), input: 0, cached_input: 0, cache_write: 0, output: 0, reasoning_output: 0,
    }
    expect(await sync(alice, { version: 1, events: [event] })).toEqual({ status: 200, body: { accepted: 1 } })
    const forged = { ...event, account_ref_hash: 'v1-correct', previous_account_ref_hash: 'v1-wrong' }
    expect((await sync(alice, { version: 1, events: [forged] })).body.accepted).toBe(0)
  })

  it('takes Claude’s plan from the newest usage reading only', async () => {
    const alice = await pair('plan-alice')
    const now = nowSec()
    const observe = (plan: string, at: number) => ({ provider: 'anthropic', account_ref_hash: 'plan-acct', hint: 'ma***', plan_type: plan, observed_at: iso(at) })
    const reading = (plan: string, at: number): Snapshot => ({
      provider: 'anthropic', account_ref_hash: 'plan-acct', plan_type: plan, source: 'claude-oauth-usage', observed_at: iso(at),
      buckets: [{ key: 'weekly', used_percent: 5, window_minutes: 10080 }],
    })
    const plan = async (req: Partial<SyncRequest>) => {
      expect((await sync(alice, req)).status).toBe(200)
      return (await account('plan-acct'))!.plan_type
    }
    expect(await plan({ observations: [observe('pro', now)] })).toBe('')
    expect(await plan({ snapshots: [reading('max 20x', now)] })).toBe('max 20x')
    expect(await plan({ observations: [observe('pro', now + 60_000)] })).toBe('max 20x')
    expect(await plan({ snapshots: [reading('max', now + 60_000)] })).toBe('max 20x')
    expect(await plan({ snapshots: [reading('pro', now - 2 * hour)] })).toBe('max 20x')
    expect(await plan({ snapshots: [reading('pro', now + 2 * 60_000)] })).toBe('pro')
  })

  it('reclassifies third-party requests and moves them only from their own device', async () => {
    const alice = await pair('tp-alice')
    const bob = await pair('tp-bob')
    const now = nowSec()
    const event = (key: string, model: string, third: boolean, edit: Partial<Event> = {}): Event => ({
      dedupe_key: key, account_ref_hash: 'tp-max', provider: 'anthropic', product: 'claude-code', originator: 'cli', session_id: '',
      model, third_party: third, occurred_at: iso(now - hour / 2), input: 1000, cached_input: 0, cache_write: 0, output: 100, reasoning_output: 0, ...edit,
    })
    await sync(alice, { events: [event('tp:a1', 'claude-opus-5-5', false), event('tp:a2', 'gpt-6-sol', true)] })
    await sync(bob, { events: [event('tp:b1', 'deepseek-v4-pro', true)] })

    // A resync names the gateway of a request uploaded before clients could
    // tell, and a named gateway stays.
    for (const gateway of ['ollama', 'opencodex']) await sync(bob, { events: [event('tp:b1', 'deepseek-v4-pro', true, { gateway })] })
    const byKey = async (ref: string) => Object.fromEntries((await usageRows(ref)).map((e) => [e.dedupe_key, e]))
    let rows = await byKey('tp-max')
    expect(rows['tp:b1'].gateway).toBe('ollama')
    expect(rows['tp:a2'].gateway).toBe('')

    // A request first uploaded as counting against the quota is marked
    // third-party by a later resync.
    await sync(alice, { events: [event('tp:a1', 'claude-opus-5-5', true, { gateway: 'opencodex' })] })
    expect((await byKey('tp-max'))['tp:a1'].third_party).toBe(1)

    // Bob's request turns out to have drawn on a ChatGPT account through
    // OpenCodex: his own resync moves it there, and Alice cannot move it.
    const moved = event('tp:b1', 'gpt-6-sol', false, { account_ref_hash: 'tp-plus', provider: 'openai', originator: 'claude-desktop', gateway: 'opencodex' })
    await sync(alice, { events: [moved] })
    expect(Object.keys(await byKey('tp-max'))).toContain('tp:b1')
    await sync(bob, { events: [moved] })
    expect(Object.keys(await byKey('tp-max'))).not.toContain('tp:b1')
    rows = await byKey('tp-plus')
    expect(rows['tp:b1']).toMatchObject({ third_party: 0, gateway: 'opencodex', model: 'gpt-6-sol' })
  })

  it('keeps a member who left an account out when they sync it again', async () => {
    const bob = await pair('left-bob')
    const now = nowSec()
    const req = {
      observations: [{ provider: 'anthropic', account_ref_hash: 'left-acct', hint: 'ma***', plan_type: '', observed_at: iso(now) }],
      snapshots: [fiveHour('left-acct', 10, now + hour, now)],
    }
    await sync(bob, req)
    const id = (await account('left-acct'))!.id
    expect((await bob.do('POST', `${api}/accounts/${id}/leave`)).status).toBe(200)
    await sync(bob, req)
    const m = await env.DB.prepare(`SELECT share_weight FROM memberships WHERE account_id = ?1`).bind(id).first<{ share_weight: number }>()
    expect(m!.share_weight).toBe(0)
  })

  it('stores a batch larger than one run of records', async () => {
    const alice = await pair('big-alice')
    const now = nowSec()
    const events: Event[] = Array.from({ length: 250 }, (_, i) => ({
      dedupe_key: `big:${i}`, account_ref_hash: 'big-acct', provider: 'openai', product: 'codex', originator: '', session_id: '',
      model: 'gpt-5.5', occurred_at: iso(now), input: i, cached_input: 0, cache_write: 0, output: 0, reasoning_output: 0,
    }))
    // The same request twice: the larger output replaces the first.
    events.push({ ...events[0], output: 5 })
    expect(await sync(alice, { events })).toEqual({ status: 200, body: { accepted: 251 } })
    const rows = await usageRows('big-acct')
    expect(rows).toHaveLength(250)
    expect(rows.find((e) => e.dedupe_key === 'big:0')!.output).toBe(5)
  })
})
