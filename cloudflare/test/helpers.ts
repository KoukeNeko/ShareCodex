// Test helpers: seed members and pair devices through the real API, as the
// Go server's httpapi tests do.
import { env, exports } from 'cloudflare:workers'
import { hashSecret, newID, newSecret } from '../src/core'

export const api = '/internal/api/v1'

export async function addPerson(name: string): Promise<{ id: string; display_name: string }> {
  const id = newID()
  await env.DB.prepare(
    `INSERT INTO persons (id, display_name, created_at, admin) VALUES (?1, ?2, ?3, NOT EXISTS (SELECT 1 FROM persons WHERE admin))`,
  )
    .bind(id, name, Date.now())
    .run()
  return { id, display_name: name }
}

export async function createInvite(personID: string, ttlMs = 3600_000): Promise<string> {
  const code = newSecret()
  await env.DB.prepare(`INSERT INTO invites (code_hash, person_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)`)
    .bind(await hashSecret(code), personID, Date.now() + ttlMs, Date.now())
    .run()
  return code
}

export interface Client {
  token: string
  deviceID: string
  personID: string
  do<T = unknown>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }>
}

export async function request<T = unknown>(method: string, path: string, body?: unknown, token = ''): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const resp = await (exports as unknown as { default: Fetcher }).default.fetch(new Request('https://scx.example' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }))
  const text = await resp.text()
  let parsed: unknown = text
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    // Not JSON: an HTML page or plain text.
  }
  return { status: resp.status, body: parsed as T }
}

export async function pairDevice(person: { id: string }, name: string, platform = 'darwin'): Promise<Client> {
  const code = await createInvite(person.id)
  const res = await request<{ device_id: string; person_id: string; token: string }>('POST', `${api}/pair`, {
    version: 2,
    code,
    device_name: name,
    platform,
  })
  if (res.status !== 200) throw new Error(`pair status ${res.status}: ${JSON.stringify(res.body)}`)
  const token = res.body.token
  return {
    token,
    deviceID: res.body.device_id,
    personID: res.body.person_id,
    do: (method, path, body) => request(method, path, body, token),
  }
}

export async function pair(name: string): Promise<Client> {
  return pairDevice(await addPerson(name), name + '-laptop')
}
