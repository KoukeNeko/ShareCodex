// The sync route: a device uploads what it observed since its last sync.
import { errorResponse, iso, json, ms, parseRFC3339, readJSON, type Ctx } from '../core'
import {
  ingest,
  type EventRecord,
  type IngestRequest,
  type LimitEventRecord,
  type ObservationRecord,
  type SnapshotRecord,
} from '../storage/ingest'
import { Version, type Bucket } from '../syncapi'

const maxSyncBody = 32 << 20

// maxFieldLen bounds every text field of a synced record; real values are
// identifiers, hashes and masked emails.
const maxFieldLen = 512
// maxEventTokens bounds each token count of one request, far past any
// context window, so the sums of counts the server reads cannot overflow.
const maxEventTokens = 2 ** 31
// maxClockSkew is how far ahead of the server's clock a device may date a
// record; a record dated further ahead is dated with its arrival instead.
const maxClockSkew = 5 * 60_000

export async function sync({ req, env, device: d }: Ctx): Promise<Response> {
  const body = await readJSON<unknown>(req, maxSyncBody)
  if (body instanceof Response) return body
  let version: number
  let batch: IngestRequest
  try {
    ;({ version, batch } = decodeSync(body))
  } catch (err) {
    if (err instanceof DecodeError) return errorResponse(400, 'invalid JSON body: ' + err.message)
    throw err
  }
  if (version !== 1 && version !== Version) {
    return errorResponse(426, 'client protocol version is not supported; update ShareCodex')
  }
  if (version === 1) {
    for (const e of batch.events) e.previous_account_ref_hash = ''
    for (const s of batch.snapshots) s.previous_account_ref_hash = ''
  }
  const dropped = dropInvalid(batch)
  if (dropped > 0) console.warn('dropped out-of-range sync records', d.person.display_name, d.name, dropped)
  const ahead = clampFuture(batch, Date.now())
  if (ahead > 0) {
    console.warn('device clock is ahead; dated its records with their arrival', d.person.display_name, d.name, `${Math.round(ahead / 1000)}s`)
  }
  return json(200, await ingest(env.DB, d, batch))
}

// dropInvalid removes the records a real client cannot produce, with a
// negative or absurd token count or an overlong text field, and returns how
// many it removed. Rejecting the batch instead would leave one bad record
// blocking everything the device has queued behind it.
function dropInvalid(req: IngestRequest): number {
  const before = req.observations.length + req.events.length + req.snapshots.length + req.limit_events.length
  req.observations = req.observations.filter((o) => !tooLong(o.provider, o.source, o.account_ref_hash, o.hint, o.plan_type))
  req.events = req.events.filter(
    (e) =>
      [e.input, e.cached_input, e.cache_write, e.output, e.reasoning_output].every((n) => n >= 0 && n <= maxEventTokens) &&
      !tooLong(e.dedupe_key, e.account_ref_hash, e.previous_account_ref_hash, e.provider, e.product, e.originator,
        e.session_id, e.model, e.gateway, e.request_id, e.parent_request_id, e.effort, e.status),
  )
  req.snapshots = req.snapshots.filter(
    (s) => !tooLong(s.account_ref_hash, s.previous_account_ref_hash, s.account_hint, s.plan_type, s.provider, s.source),
  )
  req.limit_events = req.limit_events.filter(
    (l) => !tooLong(l.dedupe_key, l.account_ref_hash, l.provider, l.session_id, l.request_id, l.kind, l.source, l.evidence),
  )
  return before - req.observations.length - req.events.length - req.snapshots.length - req.limit_events.length
}

// clampFuture dates with now every record dated further ahead of it than
// maxClockSkew, and returns how far ahead the furthest was. A device whose
// clock runs ahead dates what it sends in the future, where its newest
// reading outranks every real one until the time catches up. The records
// are still right as of their arrival, so they are kept rather than dropped.
function clampFuture(req: IngestRequest, now: number): number {
  let ahead = 0
  const clamp = (t: number): number => {
    if (t - now <= maxClockSkew) return t
    ahead = Math.max(ahead, t - now)
    return now
  }
  for (const o of req.observations) o.observed_at = clamp(o.observed_at)
  for (const e of req.events) e.occurred_at = clamp(e.occurred_at)
  for (const s of req.snapshots) s.observed_at = clamp(s.observed_at)
  for (const l of req.limit_events) {
    l.occurred_at = clamp(l.occurred_at)
    l.observed_at = clamp(l.observed_at)
  }
  return ahead
}

const utf8 = new TextEncoder()

function tooLong(...fields: string[]): boolean {
  return fields.some((f) => utf8.encode(f).length > maxFieldLen)
}

// decodeSync reads a sync request the way Go's JSON decoder fills
// syncapi.SyncRequest: a missing or null field is its zero value and a
// value of the wrong type fails the request with a DecodeError.
function decodeSync(body: unknown): { version: number; batch: IngestRequest } {
  const r = object(body, 'SyncRequest')
  return {
    version: int(r.version, 'version'),
    batch: {
      observations: list(r.observations, 'observations').map((v): ObservationRecord => {
        const o = object(v, 'observations')
        return {
          provider: str(o.provider, 'provider'),
          source: str(o.source, 'source'),
          account_ref_hash: str(o.account_ref_hash, 'account_ref_hash'),
          hint: str(o.hint, 'hint'),
          plan_type: str(o.plan_type, 'plan_type'),
          observed_at: time(o.observed_at, 'observed_at'),
        }
      }),
      events: list(r.events, 'events').map((v): EventRecord => {
        const e = object(v, 'events')
        return {
          dedupe_key: str(e.dedupe_key, 'dedupe_key'),
          account_ref_hash: str(e.account_ref_hash, 'account_ref_hash'),
          previous_account_ref_hash: str(e.previous_account_ref_hash, 'previous_account_ref_hash'),
          provider: str(e.provider, 'provider'),
          product: str(e.product, 'product'),
          originator: str(e.originator, 'originator'),
          session_id: str(e.session_id, 'session_id'),
          model: str(e.model, 'model'),
          occurred_at: time(e.occurred_at, 'occurred_at'),
          third_party: bool(e.third_party, 'third_party'),
          gateway: str(e.gateway, 'gateway'),
          request_id: str(e.request_id, 'request_id'),
          parent_request_id: str(e.parent_request_id, 'parent_request_id'),
          effort: str(e.effort, 'effort'),
          speed: str(e.speed, 'speed'),
          status: str(e.status, 'status'),
          aggregated: bool(e.aggregated, 'aggregated'),
          input: int(e.input, 'input'),
          cached_input: int(e.cached_input, 'cached_input'),
          cache_write: int(e.cache_write, 'cache_write'),
          output: int(e.output, 'output'),
          reasoning_output: int(e.reasoning_output, 'reasoning_output'),
        }
      }),
      snapshots: list(r.snapshots, 'snapshots').map((v): SnapshotRecord => {
        const s = object(v, 'snapshots')
        return {
          account_ref_hash: str(s.account_ref_hash, 'account_ref_hash'),
          previous_account_ref_hash: str(s.previous_account_ref_hash, 'previous_account_ref_hash'),
          account_hint: str(s.account_hint, 'account_hint'),
          plan_type: str(s.plan_type, 'plan_type'),
          provider: str(s.provider, 'provider'),
          source: str(s.source, 'source'),
          observed_at: time(s.observed_at, 'observed_at'),
          buckets: list(s.buckets, 'buckets').map((v): Bucket => {
            const b = object(v, 'buckets')
            return {
              key: str(b.key, 'key'),
              used_percent: b.used_percent == null ? undefined : num(b.used_percent, 'used_percent'),
              resets_at: b.resets_at == null ? undefined : iso(time(b.resets_at, 'resets_at')),
              window_minutes: b.window_minutes == null ? undefined : int(b.window_minutes, 'window_minutes'),
            }
          }),
        }
      }),
      limit_events: list(r.limit_events, 'limit_events').map((v): LimitEventRecord => {
        const l = object(v, 'limit_events')
        return {
          dedupe_key: str(l.dedupe_key, 'dedupe_key'),
          account_ref_hash: str(l.account_ref_hash, 'account_ref_hash'),
          provider: str(l.provider, 'provider'),
          occurred_at: time(l.occurred_at, 'occurred_at'),
          observed_at: time(l.observed_at, 'observed_at'),
          session_id: str(l.session_id, 'session_id'),
          request_id: str(l.request_id, 'request_id'),
          kind: str(l.kind, 'kind'),
          source: str(l.source, 'source'),
          evidence: str(l.evidence, 'evidence'),
          http_status: int(l.http_status, 'http_status'),
        }
      }),
    },
  }
}

class DecodeError extends Error {}

function wrongType(v: unknown, field: string, want: string): DecodeError {
  return new DecodeError(`json: cannot unmarshal ${Array.isArray(v) ? 'array' : typeof v} into Go struct field ${field} of type ${want}`)
}

function object(v: unknown, field: string): Record<string, unknown> {
  if (v == null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw wrongType(v, field, 'object')
  return v as Record<string, unknown>
}

function list(v: unknown, field: string): unknown[] {
  if (v == null) return []
  if (!Array.isArray(v)) throw wrongType(v, field, 'array')
  return v
}

function str(v: unknown, field: string): string {
  if (v == null) return ''
  if (typeof v !== 'string') throw wrongType(v, field, 'string')
  return v
}

function bool(v: unknown, field: string): boolean {
  if (v == null) return false
  if (typeof v !== 'boolean') throw wrongType(v, field, 'bool')
  return v
}

function num(v: unknown, field: string): number {
  if (typeof v !== 'number') throw wrongType(v, field, 'float64')
  return v
}

function int(v: unknown, field: string): number {
  if (v == null) return 0
  if (typeof v !== 'number' || !Number.isInteger(v) || Math.abs(v) > 2 ** 63) throw wrongType(v, field, 'int64')
  return v
}

// goZeroTime is Go's zero time.Time, what a missing or null time decodes to.
const goZeroTime = ms('0001-01-01T00:00:00Z')

function time(v: unknown, field: string): number {
  if (v == null) return goZeroTime
  if (typeof v !== 'string') throw wrongType(v, field, 'time.Time')
  const t = parseRFC3339(v)
  if (Number.isNaN(t)) throw new DecodeError(`parsing time ${JSON.stringify(v)} as RFC 3339`)
  return t
}
