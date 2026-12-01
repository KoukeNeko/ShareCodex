// The reads an account's capacity report makes, as the Go store makes them
// in internal/server/storage/storage.go. Memberships are read through
// storage/reads.ts.
import type { PlanInterval } from '../account'
import { fromWire, type Bucket } from '../quota/quota'
import type { Tokens } from '../attribution'
import type { Bucket as WireBucket } from '../syncapi'

export interface Account {
  id: string
  provider: string
  ref_hash: string
  hint: string
  label: string
  plan_type: string
}

export async function account(db: D1Database, id: string): Promise<Account | null> {
  return db.prepare(`SELECT id, provider, ref_hash, hint, label, plan_type FROM accounts WHERE id = ?1`).bind(id).first<Account>()
}

export async function persons(db: D1Database): Promise<{ id: string; display_name: string }[]> {
  const { results } = await db.prepare(`SELECT id, display_name FROM persons ORDER BY created_at`).all<{ id: string; display_name: string }>()
  return results
}

// planHistory returns all recorded plan intervals for an account,
// chronological by effective_at.
export async function planHistory(db: D1Database, accountID: string): Promise<PlanInterval[]> {
  const { results } = await db
    .prepare(
      `SELECT id, account_id, plan_type, effective_at, ended_at, reason, source, precision, created_at
       FROM plan_intervals WHERE account_id = ?1 ORDER BY effective_at ASC`,
    )
    .bind(accountID)
    .all<PlanInterval & { ended_at: number | null }>()
  return results.map(({ ended_at, ...rest }) => (ended_at == null ? rest : { ...rest, ended_at }))
}

// HistoricalSnapshot is a stored quota snapshot with the plan it was
// recorded with.
export interface HistoricalSnapshot {
  source: string
  observed_at: number
  buckets: Bucket[]
  plan_type: string
}

// historicalSnapshots returns an account's quota snapshots in [start, end),
// chronological.
export async function historicalSnapshots(db: D1Database, accountID: string, start: number, end: number): Promise<HistoricalSnapshot[]> {
  const { results } = await db
    .prepare(
      `SELECT source, observed_at, buckets, plan_type FROM quota_snapshots
       WHERE account_id = ?1 AND observed_at >= ?2 AND observed_at < ?3
       ORDER BY observed_at ASC`,
    )
    .bind(accountID, start, end)
    .all<{ source: string; observed_at: number; buckets: string; plan_type: string }>()
  return results.map((r) => {
    let buckets: WireBucket[]
    try {
      buckets = JSON.parse(r.buckets)
    } catch (err) {
      throw new Error(`decode stored buckets: ${(err as Error).message}`)
    }
    return { source: r.source, observed_at: r.observed_at, buckets: buckets.map(fromWire), plan_type: r.plan_type }
  })
}

// LimitEvent is a stored limit or refusal with the name of the member who
// hit it.
export interface LimitEvent {
  occurred_at: number
  kind: string
  evidence: string
  person_name: string
}

// historicalLimitEvents returns limit and refusal events for an account in
// [start, end), chronological.
export async function historicalLimitEvents(db: D1Database, accountID: string, start: number, end: number): Promise<LimitEvent[]> {
  const { results } = await db
    .prepare(
      `SELECT l.occurred_at, l.kind, l.evidence, p.display_name AS person_name
       FROM limit_events l
       JOIN persons p ON p.id = l.person_id
       JOIN devices d ON d.id = l.device_id
       WHERE l.account_id = ?1 AND l.occurred_at >= ?2 AND l.occurred_at < ?3
       ORDER BY l.occurred_at ASC`,
    )
    .bind(accountID, start, end)
    .all<LimitEvent>()
  return results
}

// DemandEvent is a recorded request with its time, person, model and tokens.
export interface DemandEvent {
  occurred_at: number
  person_id: string
  device_id: string
  model: string
  gateway: string
  third_party: boolean
  tokens: Tokens
}

// accountDemandEvents returns requests on an account in [start, end),
// chronological.
export async function accountDemandEvents(db: D1Database, accountID: string, start: number, end: number): Promise<DemandEvent[]> {
  const { results } = await db
    .prepare(
      `SELECT occurred_at, person_id, device_id, model, gateway, third_party,
         input, cached_input, cache_write, output, reasoning_output
       FROM usage_events
       WHERE account_id = ?1 AND occurred_at >= ?2 AND occurred_at < ?3
       ORDER BY occurred_at ASC`,
    )
    .bind(accountID, start, end)
    .all<{
      occurred_at: number
      person_id: string
      device_id: string
      model: string
      gateway: string
      third_party: number
      input: number
      cached_input: number
      cache_write: number
      output: number
      reasoning_output: number
    }>()
  return results.map((r) => ({
    occurred_at: r.occurred_at,
    person_id: r.person_id,
    device_id: r.device_id,
    model: r.model,
    gateway: r.gateway,
    third_party: r.third_party !== 0,
    tokens: { input: r.input, cached_input: r.cached_input, cache_write: r.cache_write, output: r.output, reasoning_output: r.reasoning_output },
  }))
}
