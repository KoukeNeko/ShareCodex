// Shared plumbing for every route: the Worker's bindings, JSON responses,
// device authentication and the secrets that back join links and tokens.

export interface Env {
  DB: D1Database
  // ADMIN_PASSWORD guards the web admin console (at least 12 characters).
  ADMIN_PASSWORD: string
  // PUBLIC_URL is the base URL members reach the server at.
  PUBLIC_URL: string
}

export interface Person {
  id: string
  display_name: string
}

// Device is an authenticated device together with its owner.
export interface Device {
  id: string
  person_id: string
  name: string
  platform: string
  person: Person
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

export function errorResponse(status: number, msg: string): Response {
  return json(status, { error: msg })
}

export function internalError(action: string, err: unknown): Response {
  console.error(action, err)
  return errorResponse(500, 'internal error')
}

// readJSON parses a request body of at most limit bytes, or returns the 400
// response to send instead.
export async function readJSON<T>(req: Request, limit: number): Promise<T | Response> {
  const body = await req.arrayBuffer()
  if (body.byteLength > limit) return errorResponse(400, 'invalid JSON body: http: request body too large')
  try {
    return JSON.parse(new TextDecoder().decode(body)) as T
  } catch (err) {
    return errorResponse(400, 'invalid JSON body: ' + (err as Error).message)
  }
}

export function newID(): string {
  return hex(crypto.getRandomValues(new Uint8Array(12)))
}

// newSecret is a 160-bit random value, lower-case base32 so it survives
// being pasted from chat apps and URLs.
export function newSecret(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  let bits = 0
  let value = 0
  let out = ''
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return out
}

export async function hashSecret(s: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))))
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// deviceByToken finds the device a bearer token belongs to and marks it
// seen; a revoked or unknown token is null.
export async function deviceByToken(db: D1Database, token: string): Promise<Device | null> {
  const row = await db
    .prepare(
      `UPDATE devices SET last_seen_at = ?1
       WHERE token_hash = ?2 AND revoked_at IS NULL
       RETURNING id, person_id, name, platform`,
    )
    .bind(Date.now(), await hashSecret(token))
    .first<{ id: string; person_id: string; name: string; platform: string }>()
  if (!row) return null
  const person = await db.prepare(`SELECT id, display_name FROM persons WHERE id = ?1`).bind(row.person_id).first<Person>()
  if (!person) return null
  return { ...row, person }
}

// iso renders Unix milliseconds the way the Go server renders a time.
export function iso(ms: number): string
export function iso(ms: number | null | undefined): string | undefined
export function iso(ms: number | null | undefined): string | undefined {
  return ms == null ? undefined : new Date(ms).toISOString()
}

// ms parses an RFC 3339 time from a client into Unix milliseconds.
export function ms(t: string): number {
  return Date.parse(t)
}

const rfc3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d+))?(?:Z|([+-])(\d{2}):(\d{2}))$/

// parseRFC3339 parses what Go's time.Parse(time.RFC3339, …) accepts into
// Unix milliseconds, NaN otherwise; Date.parse is laxer, accepting
// lower-case separators and rolling Feb 30 over into March.
export function parseRFC3339(raw: string): number {
  const m = rfc3339.exec(raw)
  if (!m) return NaN
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number)
  const t = new Date(0)
  t.setUTCFullYear(year, month, 0)
  if (month < 1 || month > 12 || day < 1 || day > t.getUTCDate() || hour > 23 || minute > 59 || second > 59) return NaN
  const offsetHours = Number(m[9] ?? 0)
  if (offsetHours > 24) return NaN
  t.setUTCFullYear(year, month - 1, day)
  t.setUTCHours(hour, minute, second, Number((m[7] ?? '').padEnd(3, '0').slice(0, 3)))
  const offset = (m[8] === '-' ? -1 : 1) * (offsetHours * 60 + Number(m[10] ?? 0))
  return t.getTime() - offset * 60_000
}

// Ctx is one request as a route handler sees it. device is set on routes
// that require a device token.
export interface Ctx {
  req: Request
  env: Env
  url: URL
  params: Record<string, string>
  device: Device
}

export type Handler = (ctx: Ctx) => Promise<Response>
