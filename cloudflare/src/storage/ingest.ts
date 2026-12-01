// Ingest stores one sync batch, the D1 port of the Go server's Store.Ingest.
import { newID, type Device } from '../core'
import type { Bucket, SyncResponse } from '../syncapi'

// The records of a sync request as the server stores them: times are Unix
// milliseconds and absent fields are their zero values.
export interface ObservationRecord {
  provider: string
  source: string
  account_ref_hash: string
  hint: string
  plan_type: string
  observed_at: number
}

export interface EventRecord {
  dedupe_key: string
  account_ref_hash: string
  previous_account_ref_hash: string
  provider: string
  product: string
  originator: string
  session_id: string
  model: string
  occurred_at: number
  third_party: boolean
  gateway: string
  request_id: string
  parent_request_id: string
  effort: string
  speed: string
  status: string
  aggregated: boolean
  input: number
  cached_input: number
  cache_write: number
  output: number
  reasoning_output: number
}

export interface SnapshotRecord {
  account_ref_hash: string
  previous_account_ref_hash: string
  account_hint: string
  plan_type: string
  provider: string
  source: string
  observed_at: number
  buckets: Bucket[]
}

export interface LimitEventRecord {
  dedupe_key: string
  account_ref_hash: string
  provider: string
  occurred_at: number
  observed_at: number
  session_id: string
  request_id: string
  kind: string
  source: string
  evidence: string
  http_status: number
}

export interface IngestRequest {
  observations: ObservationRecord[]
  events: EventRecord[]
  snapshots: SnapshotRecord[]
  limit_events: LimitEventRecord[]
}

// runSize bounds the records one statement reads from its JSON parameter,
// keeping each parameter far below D1's 2 MB value limit.
const runSize = 100

// ingest stores one sync batch atomically and reports what the ledger holds
// afterwards. Accounts and memberships are created on first sight, so a
// member joins an account simply by using it.
//
// Re-sent events are ignored unless they carry a larger output count or an
// account correction. Any device of the person the record belongs to may
// correct, as long as it names the account the record was previously
// attributed to: one request can appear in more than one of a person's
// devices' logs (Claude Desktop mirrors a session it drives on another
// host), and the device that uploaded it first may be the one that knows it
// least. Another person's device never changes a record, since the dedupe
// key is global and a record is only ever that person's own usage.
//
// The Go server runs a transaction with a few statements per record. D1 has
// no interactive transactions and counts every statement against a
// request's query limit, so the batch is one D1 batch (one transaction) of
// statements that each read a run of records from a JSON parameter. Records
// in a run touch distinct rows, so applying each step to the whole run gives
// what record-by-record order gives; a record that touches the same row as
// an earlier one starts a new run.
export async function ingest(db: D1Database, d: Device, req: IngestRequest): Promise<SyncResponse> {
  const now = Date.now()
  const stmts: D1PreparedStatement[] = []
  // counted are the statements whose changed rows the response reports as
  // accepted; diverged those that count divergent events.
  const counted = new Set<D1PreparedStatement>()
  const diverged = new Set<D1PreparedStatement>()
  const add = (s: D1PreparedStatement, set?: Set<D1PreparedStatement>) => {
    stmts.push(s)
    set?.add(s)
  }

  const observations = req.observations.filter((o) => o.account_ref_hash !== '')
  for (const run of runs(observations)) {
    ensureAccounts(
      db,
      d,
      now,
      run.map((o) => ({
        provider: o.provider,
        ref: o.account_ref_hash,
        hint: o.hint,
        // claude auth status reports the plan stored with Claude Code's
        // sign-in, which an upgrade does not change; Claude's plan comes
        // from usage readings instead, which ask Anthropic.
        plan: o.provider === 'anthropic' ? '' : o.plan_type,
        at: o.observed_at,
      })),
    ).forEach((s) => add(s))
    add(
      db
        .prepare(
          `WITH sent AS (SELECT value ->> 'provider' AS provider, value ->> 'account_ref_hash' AS ref,
             value ->> 'source' AS source, value ->> 'observed_at' AS observed_at FROM json_each(?1))
           INSERT INTO observations (device_id, account_id, source, observed_at)
           SELECT ?2, a.id, sent.source, sent.observed_at FROM sent JOIN accounts a ON a.provider = sent.provider AND a.ref_hash = sent.ref
           WHERE true
           ON CONFLICT DO NOTHING`,
        )
        .bind(JSON.stringify(run), d.id),
      counted,
    )
  }

  const events = req.events.filter((e) => e.account_ref_hash !== '' && e.dedupe_key !== '')
  for (const run of runs(events, (e) => e.dedupe_key)) {
    ensureAccounts(db, d, now, run.map((e) => ({ provider: e.provider, ref: e.account_ref_hash, hint: '', plan: '', at: null }))).forEach((s) => add(s))
    const sent = JSON.stringify(run)
    const cte = `WITH sent AS (SELECT value ->> 'dedupe_key' AS dedupe_key, value ->> 'provider' AS provider,
        value ->> 'account_ref_hash' AS ref, value ->> 'previous_account_ref_hash' AS previous,
        value ->> 'product' AS product, value ->> 'originator' AS originator, value ->> 'session_id' AS session_id,
        value ->> 'model' AS model, value ->> 'occurred_at' AS occurred_at, value ->> 'input' AS input,
        value ->> 'cached_input' AS cached_input, value ->> 'cache_write' AS cache_write, value ->> 'output' AS output,
        value ->> 'reasoning_output' AS reasoning_output, value ->> 'third_party' AS third_party,
        value ->> 'gateway' AS gateway, value ->> 'request_id' AS request_id,
        value ->> 'parent_request_id' AS parent_request_id, value ->> 'effort' AS effort,
        value ->> 'status' AS status, value ->> 'aggregated' AS aggregated, value ->> 'speed' AS speed
      FROM json_each(?1))`
    // The Go server's upsert, split so its condition can read the account a
    // correction names: first a re-sent event updates its row, then a new
    // one is inserted. The unary + on person_id keeps SQLite from walking
    // all of a member's events and scanning the batch for each; it looks
    // each sent dedupe_key up instead.
    add(
      db
        .prepare(
          `${cte}
           UPDATE usage_events SET
             account_id = a.id,
             output = max(usage_events.output, sent.output),
             reasoning_output = max(usage_events.reasoning_output, sent.reasoning_output),
             request_id = CASE WHEN usage_events.request_id = '' THEN sent.request_id ELSE usage_events.request_id END,
             parent_request_id = CASE WHEN usage_events.parent_request_id = '' THEN sent.parent_request_id ELSE usage_events.parent_request_id END,
             effort = CASE WHEN usage_events.effort = '' THEN sent.effort ELSE usage_events.effort END,
             speed = CASE WHEN usage_events.speed = '' THEN sent.speed ELSE usage_events.speed END,
             status = CASE WHEN usage_events.status = '' THEN sent.status ELSE usage_events.status END,
             aggregated = usage_events.aggregated OR sent.aggregated
           FROM sent JOIN accounts a ON a.provider = sent.provider AND a.ref_hash = sent.ref
           WHERE usage_events.dedupe_key = sent.dedupe_key AND +usage_events.person_id = ?2 AND
             ((usage_events.account_id = a.id AND (sent.output > usage_events.output OR
                 (usage_events.request_id = '' AND sent.request_id != '') OR
                 (usage_events.effort = '' AND sent.effort != '') OR (usage_events.speed = '' AND sent.speed != ''))) OR
              (usage_events.session_id = sent.session_id AND usage_events.originator = sent.originator AND
               usage_events.account_id != a.id AND sent.previous != '' AND
               usage_events.account_id = (SELECT id FROM accounts WHERE provider = sent.provider AND ref_hash = sent.previous)))`,
        )
        .bind(sent, d.person_id),
      counted,
    )
    add(
      db
        .prepare(
          `${cte}
           INSERT INTO usage_events (dedupe_key, account_id, person_id, device_id, product, originator, session_id,
             model, occurred_at, input, cached_input, cache_write, output, reasoning_output, received_at, third_party,
             gateway, request_id, parent_request_id, effort, status, aggregated, speed)
           SELECT sent.dedupe_key, a.id, ?2, ?3, sent.product, sent.originator, sent.session_id, sent.model,
             sent.occurred_at, sent.input, sent.cached_input, sent.cache_write, sent.output, sent.reasoning_output, ?4,
             sent.third_party, sent.gateway, sent.request_id, sent.parent_request_id, sent.effort, sent.status,
             sent.aggregated, sent.speed
           FROM sent JOIN accounts a ON a.provider = sent.provider AND a.ref_hash = sent.ref
           WHERE true
           ON CONFLICT (dedupe_key) DO NOTHING`,
        )
        .bind(sent, d.person_id, d.id, now),
      counted,
    )
    // A request uploaded as third-party can turn out to belong with another
    // provider's account, such as Claude Code using ChatGPT through
    // OpenCodex: counted there when it drew on that subscription,
    // third-party there when OpenCodex sent it to an account outside the
    // pool. Its own device's resync moves it.
    add(
      db
        .prepare(
          `${cte}
           UPDATE usage_events SET account_id = a.id, model = sent.model, gateway = sent.gateway, third_party = sent.third_party
           FROM sent JOIN accounts a ON a.provider = sent.provider AND a.ref_hash = sent.ref
           WHERE sent.gateway != '' AND usage_events.dedupe_key = sent.dedupe_key AND usage_events.device_id = ?2
             AND usage_events.third_party AND usage_events.account_id != a.id`,
        )
        .bind(sent, d.id),
    )
    // A resync marks requests uploaded before clients could tell they were
    // third-party, and names their gateway; a request never goes back to
    // counting against the quota, and a named gateway stays.
    add(
      db
        .prepare(
          `${cte}
           UPDATE usage_events SET third_party = usage_events.third_party OR sent.third_party,
             gateway = CASE WHEN usage_events.gateway = '' THEN sent.gateway ELSE usage_events.gateway END
           FROM sent
           WHERE (sent.third_party OR sent.gateway != '') AND usage_events.dedupe_key = sent.dedupe_key
             AND +usage_events.person_id = ?2
             AND (usage_events.third_party != (usage_events.third_party OR sent.third_party) OR
               (usage_events.gateway = '' AND sent.gateway != ''))`,
        )
        .bind(sent, d.person_id),
    )
  }
  // Counted once every event is stored, as a later run can move an earlier
  // run's record.
  for (const run of runs(events)) {
    add(
      db
        .prepare(
          `SELECT count(*) AS n FROM json_each(?1) sent
           JOIN usage_events e ON e.dedupe_key = sent.value ->> 'dedupe_key'
           JOIN accounts a ON a.id = e.account_id
           WHERE a.provider <> sent.value ->> 'provider' OR a.ref_hash <> sent.value ->> 'account_ref_hash'`,
        )
        .bind(JSON.stringify(run.map((e) => ({ dedupe_key: e.dedupe_key, provider: e.provider, account_ref_hash: e.account_ref_hash })))),
      diverged,
    )
  }

  const snapshots = req.snapshots.filter((s) => s.account_ref_hash !== '' && s.buckets.length > 0)
  for (const run of runs(snapshots, (s) => JSON.stringify([s.source, s.observed_at]))) {
    ensureAccounts(
      db,
      d,
      now,
      run.map((s) => ({ provider: s.provider, ref: s.account_ref_hash, hint: s.account_hint, plan: s.plan_type, at: s.observed_at })),
    ).forEach((s) => add(s))
    const sent = JSON.stringify(run.map((s) => ({ ...s, buckets: bucketsJSON(s.buckets) })))
    const cte = `WITH sent AS (SELECT value ->> 'provider' AS provider, value ->> 'account_ref_hash' AS ref,
        value ->> 'previous_account_ref_hash' AS previous, value ->> 'source' AS source,
        value ->> 'observed_at' AS observed_at, value ->> 'buckets' AS buckets, value ->> 'plan_type' AS plan_type
      FROM json_each(?1))`
    add(
      db
        .prepare(
          `${cte}
           DELETE FROM quota_snapshots WHERE rowid IN (
             SELECT q.rowid FROM sent JOIN accounts a ON a.provider = sent.provider AND a.ref_hash = sent.previous
             JOIN quota_snapshots q ON q.account_id = a.id AND q.device_id = ?2 AND q.source = sent.source
               AND q.observed_at = sent.observed_at AND q.buckets = sent.buckets
             WHERE sent.previous != '' AND sent.previous != sent.ref)`,
        )
        .bind(sent, d.id),
      counted,
    )
    add(
      db
        .prepare(
          `${cte}
           INSERT INTO quota_snapshots (account_id, device_id, source, observed_at, buckets, plan_type)
           SELECT a.id, ?2, sent.source, sent.observed_at, sent.buckets, sent.plan_type
           FROM sent JOIN accounts a ON a.provider = sent.provider AND a.ref_hash = sent.ref
           WHERE true
           ON CONFLICT (account_id, device_id, source, observed_at) DO UPDATE SET plan_type = excluded.plan_type
           WHERE quota_snapshots.plan_type = '' AND excluded.plan_type != ''`,
        )
        .bind(sent, d.id),
      counted,
    )
  }

  const limitEvents = req.limit_events.filter((l) => l.account_ref_hash !== '' && l.dedupe_key !== '')
  for (const run of runs(limitEvents)) {
    ensureAccounts(db, d, now, run.map((l) => ({ provider: l.provider, ref: l.account_ref_hash, hint: '', plan: '', at: null }))).forEach((s) => add(s))
    add(
      db
        .prepare(
          `WITH sent AS (SELECT value ->> 'dedupe_key' AS dedupe_key, value ->> 'provider' AS provider,
             value ->> 'account_ref_hash' AS ref, value ->> 'occurred_at' AS occurred_at, value ->> 'observed_at' AS observed_at,
             value ->> 'session_id' AS session_id, value ->> 'request_id' AS request_id, value ->> 'kind' AS kind,
             value ->> 'source' AS source, value ->> 'evidence' AS evidence, value ->> 'http_status' AS http_status
             FROM json_each(?1))
           INSERT INTO limit_events (dedupe_key, account_id, person_id, device_id, provider, occurred_at, observed_at,
             session_id, request_id, kind, source, evidence, http_status, received_at)
           SELECT sent.dedupe_key, a.id, ?2, ?3, sent.provider, sent.occurred_at, sent.observed_at, sent.session_id,
             sent.request_id, sent.kind, sent.source, sent.evidence, sent.http_status, ?4
           FROM sent JOIN accounts a ON a.provider = sent.provider AND a.ref_hash = sent.ref
           WHERE true
           ON CONFLICT (dedupe_key) DO NOTHING`,
        )
        .bind(JSON.stringify(run), d.person_id, d.id, now),
      counted,
    )
  }

  if (stmts.length === 0) return { accepted: 0 }
  const results = await db.batch<{ n: number }>(stmts)
  let accepted = 0
  let divergedCount = 0
  stmts.forEach((s, i) => {
    if (counted.has(s)) accepted += results[i].meta.changes
    if (diverged.has(s)) divergedCount += results[i].results[0].n
  })
  return { accepted, diverged: divergedCount || undefined }
}

interface Sighting {
  provider: string
  ref: string
  hint: string
  // plan is the plan seen at at; at is null when plan is empty.
  plan: string
  at: number | null
}

// ensureAccounts creates the accounts sighted, in order, and the person's
// memberships of them.
function ensureAccounts(db: D1Database, d: Device, now: number, sightings: Sighting[]): D1PreparedStatement[] {
  const sent = JSON.stringify(sightings.map((s) => ({ ...s, id: newID(), at: s.plan === '' ? null : s.at })))
  return [
    db
      .prepare(
        `INSERT INTO accounts (id, provider, ref_hash, hint, label, plan_type, plan_observed_at, created_at)
         SELECT value ->> 'id', value ->> 'provider', value ->> 'ref', value ->> 'hint', value ->> 'hint',
           value ->> 'plan', value ->> 'at', ?2
         FROM json_each(?1) WHERE true ORDER BY key
         ON CONFLICT (provider, ref_hash) DO UPDATE SET
           hint = coalesce(nullif(excluded.hint, ''), accounts.hint),
           label = CASE WHEN accounts.label = '' THEN excluded.label ELSE accounts.label END,
           -- A resync replays old sign-ins, so only a newer reading changes
           -- the plan. claude auth status reports "max" without the tier a
           -- usage reading carries ("max 20x"); the plain plan never
           -- replaces it.
           plan_type = CASE
             WHEN excluded.plan_type = '' OR excluded.plan_observed_at < accounts.plan_observed_at OR
               substr(accounts.plan_type, 1, length(excluded.plan_type) + 1) = excluded.plan_type || ' ' THEN accounts.plan_type
             ELSE excluded.plan_type END,
           plan_observed_at = coalesce(max(accounts.plan_observed_at, excluded.plan_observed_at), accounts.plan_observed_at, excluded.plan_observed_at)`,
      )
      .bind(sent, now),
    db
      .prepare(
        `INSERT INTO memberships (account_id, person_id, created_at)
         SELECT a.id, ?2, ?3 FROM json_each(?1) sent
         JOIN accounts a ON a.provider = sent.value ->> 'provider' AND a.ref_hash = sent.value ->> 'ref'
         WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(sent, d.person_id, now),
  ]
}

// runs splits records into consecutive runs of at most runSize in which no
// two records share a key.
function runs<T>(records: T[], key?: (r: T) => string): T[][] {
  const out: T[][] = []
  let run: T[] = []
  let keys = new Set<string>()
  for (const r of records) {
    const k = key?.(r)
    if (run.length === runSize || (k !== undefined && keys.has(k))) {
      out.push(run)
      run = []
      keys = new Set()
    }
    run.push(r)
    if (k !== undefined) keys.add(k)
  }
  if (run.length > 0) out.push(run)
  return out
}

// bucketsJSON is the one spelling of a snapshot's buckets, so a correction
// finds the reading it replaces by comparing text, as Postgres compares
// jsonb.
function bucketsJSON(buckets: Bucket[]): string {
  return JSON.stringify(
    buckets.map((b) => ({ key: b.key, used_percent: b.used_percent, resets_at: b.resets_at, window_minutes: b.window_minutes })),
  )
}
