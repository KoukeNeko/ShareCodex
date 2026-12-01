// Seeds capacity history straight into D1, as the Go capacity tests seed it
// through the store's Ingest: an account each syncing member joins, their
// requests, quota readings and logged limits, and plan intervals.
import { env } from 'cloudflare:workers'
import { cost } from '../src/attribution'
import { newID } from '../src/core'
import { pair, type Client } from './helpers'

export const demandModel = 'claude-opus-5-5'
const hour = 3600_000

// unit is the cost of a million output tokens of demandModel.
const unit = cost(demandModel, { input: 0, cached_input: 0, cache_write: 0, output: 1_000_000 })

export async function addAccount(provider = 'anthropic', refHash = 'acct'): Promise<string> {
  const id = newID()
  await env.DB.prepare(`INSERT INTO accounts (id, provider, ref_hash, hint, label, plan_type, created_at) VALUES (?1, ?2, ?3, '', '', '', ?4)`)
    .bind(id, provider, refHash, Date.now())
    .run()
  return id
}

export async function join(accountID: string, c: Client): Promise<void> {
  await env.DB.prepare(`INSERT INTO memberships (account_id, person_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING`)
    .bind(accountID, c.personID, Date.now())
    .run()
}

export interface Request {
  key: string
  at: number
  model?: string
  output?: number
  input?: number
  usd?: number
  thirdParty?: boolean
}

// addRequests records requests of c; usd sets a demandModel request's
// output to cost that much, as the Go tests do.
export async function addRequests(accountID: string, c: Client, reqs: Request[]): Promise<void> {
  await join(accountID, c)
  await env.DB.batch(
    reqs.map((r) =>
      env.DB.prepare(
        `INSERT INTO usage_events (dedupe_key, account_id, person_id, device_id, product, originator, session_id, model, occurred_at,
           input, cached_input, cache_write, output, reasoning_output, received_at, third_party)
         VALUES (?1, ?2, ?3, ?4, 'claude-code', '', '', ?5, ?6, ?7, 0, 0, ?8, 0, ?9, ?10)`,
      ).bind(
        r.key,
        accountID,
        c.personID,
        c.deviceID,
        r.model ?? demandModel,
        r.at,
        r.input ?? 0,
        r.usd !== undefined ? Math.trunc((r.usd / unit) * 1_000_000) : (r.output ?? 0),
        Date.now(),
        r.thirdParty ? 1 : 0,
      ),
    ),
  )
}

export interface Snapshot {
  at: number
  source: string
  plan?: string
  key: string
  used: number
  resets: number
  minutes: number
}

export async function addSnapshots(accountID: string, c: Client, snaps: Snapshot[]): Promise<void> {
  await join(accountID, c)
  await env.DB.batch(
    snaps.map((s) =>
      env.DB.prepare(
        `INSERT INTO quota_snapshots (account_id, device_id, source, observed_at, buckets, plan_type) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      ).bind(
        accountID,
        c.deviceID,
        s.source,
        s.at,
        JSON.stringify([{ key: s.key, used_percent: s.used, resets_at: new Date(s.resets).toISOString(), window_minutes: s.minutes }]),
        s.plan ?? '',
      ),
    ),
  )
}

export interface Limit {
  key: string
  at: number
  kind: string
  evidence: string
}

export async function addLimits(accountID: string, c: Client, limits: Limit[]): Promise<void> {
  await join(accountID, c)
  await env.DB.batch(
    limits.map((l) =>
      env.DB.prepare(
        `INSERT INTO limit_events (dedupe_key, account_id, person_id, device_id, provider, occurred_at, observed_at,
           session_id, request_id, kind, source, evidence, received_at)
         VALUES (?1, ?2, ?3, ?4, 'anthropic', ?5, ?5, 'secret-session', 'secret-request', ?6, 'claude-transcript', ?7, ?8)`,
      ).bind(l.key, accountID, c.personID, c.deviceID, l.at, l.kind, l.evidence, Date.now()),
    ),
  )
}

export async function addPlanInterval(accountID: string, plan: string, effectiveAt: number, endedAt?: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO plan_intervals (id, account_id, plan_type, effective_at, ended_at, source, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 'admin', ?6)`,
  )
    .bind(newID(), accountID, plan.trim(), effectiveAt, endedAt ?? null, Date.now())
    .run()
}

interface UsedReading {
  at: number
  resets?: number
  used: number
  plan?: string
  source?: string
  weekly?: boolean
}

// seedCapacity records the history the capacity tests read, hours from base:
//
//	hours   -6..  unknown plan: no interval, readings carry no plan
//	0..24         pro interval            5h samples 0.50, 0.54
//	24..48        max 5x interval         5h samples 0.25, 0.26; one window at 100% in three readings
//	48..72        max 20x interval        5h samples 0.11, 0.10; the window across hour 48 spans the change
//	after 72      no interval; readings carry "Max 20x"   5h sample 0.11, no weekly sample
//
// Every request costs the amount noted; alice and bob never overlap except
// in the hour-75 session. now is hour 90.
export async function seedCapacity(base: number) {
  const at = (hours: number) => base + hours * hour
  const alice = await pair('alice')
  const bob = await pair('bob')
  const id = await addAccount()

  const event = (key: string, hours: number, usd: number): Request => ({ key, at: at(hours), usd })
  await addRequests(id, alice, [
    event('a0', -5, 100), event('a1', 2, 100), event('a2', 9, 50), event('a3', 27, 200), event('a4', 46, 50),
    event('a5', 56, 300), event('a6', 75, 250), event('a7', 81, 100),
  ])
  await addRequests(id, bob, [
    event('b0', 34, 100), event('b1', 36.5, 400), event('b2', 66, 300), event('b3', 76, 250),
    // A request to a third-party model carries no demand.
    { key: 'tp', at: at(34), model: 'ocx-claude-native--gpt-6-sol', output: 5_000_000, thirdParty: true },
  ])

  const readings: UsedReading[] = [
    // Unknown plan.
    { at: -3, resets: -1, used: 40 },
    // Pro.
    { at: 3, resets: 6, used: 50 }, { at: 11, resets: 13, used: 27 },
    // Max 5x.
    { at: 29, resets: 31, used: 50 }, { at: 36, resets: 38, used: 26 },
    { at: 37, resets: 38, used: 100 }, { at: 37.05, resets: 38, used: 100 }, { at: 37.1, resets: 38, used: 100 },
    // Across the change to Max 20x.
    { at: 47, resets: 50, used: 30 }, { at: 49, resets: 50, used: 10 },
    // Max 20x: a statusLine figure of the window is ignored, and so is a
    // reading of a window that has not started.
    { at: 54, resets: 59, used: 0 },
    { at: 58, resets: 60, used: 33 }, { at: 58.5, resets: 60, used: 99, source: 'claude-statusline' },
    { at: 68, resets: 70, used: 30 },
    // No interval: the reading's own plan, in the provider's case.
    { at: 83, resets: 85, used: 11, plan: 'Max 20x' },
    // Weeks, at instants of their own.
    { at: 20, used: 30, weekly: true }, { at: 47.2, used: 40, weekly: true },
    { at: 60, used: 20, weekly: true }, { at: 71, used: 40, weekly: true }, { at: 83.2, used: 50, weekly: true, plan: 'Max 20x' },
  ]
  await addSnapshots(
    id,
    alice,
    readings.map((r) => ({
      at: at(r.at),
      source: r.source ?? 'claude-oauth-usage',
      plan: r.plan,
      key: r.weekly ? 'weekly' : 'five_hour',
      used: r.used,
      resets: r.weekly ? at(168) : at(r.resets!),
      minutes: r.weekly ? 10080 : 300,
    })),
  )

  await addPlanInterval(id, 'pro', at(0), at(24))
  await addPlanInterval(id, 'max 5x', at(24), at(48))
  await addPlanInterval(id, 'Max 20x', at(48), at(72))
  return { id, alice, bob, at, now: at(90) }
}
