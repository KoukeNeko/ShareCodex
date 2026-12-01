// Join links and pairing: a device trades a one-time code for its token.
import { errorResponse, hashSecret, json, newID, newSecret, readJSON, type Ctx } from '../core'
import { Version, type PairRequest, type PairResponse } from '../syncapi'

const maxPairBody = 64 << 10

// join answers a join link opened in a browser; pairing happens in the app.
export async function join(): Promise<Response> {
  return new Response(
    '請在 ShareCodex app 貼上這個加入連結，或在 Linux 執行 sharecodex join。\n' +
      'Paste this join link into the ShareCodex app, or run sharecodex join on Linux.\n',
    { headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
  )
}

export async function pair({ req, env }: Ctx): Promise<Response> {
  const body = await readJSON<PairRequest>(req, maxPairBody)
  if (body instanceof Response) return body
  if (body.version !== 1 && body.version !== Version) {
    return errorResponse(426, 'client protocol version is not supported; update ShareCodex')
  }
  const name = (body.device_name ?? '').trim()
  const code = (body.code ?? '').trim()
  if (!code || !name || new TextEncoder().encode(name).length > 100) {
    return errorResponse(400, 'code and device_name are required')
  }
  const now = Date.now()
  const codeHash = await hashSecret(code)
  const token = newSecret()
  const deviceID = newID()
  // One batch is one transaction: the device exists only if the invite was
  // still open, and the invite closes with it.
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO devices (id, person_id, name, platform, token_hash, created_at)
       SELECT ?1, person_id, ?2, ?3, ?4, ?5 FROM invites WHERE code_hash = ?6 AND used_at IS NULL AND expires_at > ?5`,
    ).bind(deviceID, name, body.platform ?? '', await hashSecret(token), now, codeHash),
    env.DB.prepare(
      `UPDATE invites SET used_at = ?1, device_id = ?2 WHERE code_hash = ?3 AND EXISTS (SELECT 1 FROM devices WHERE id = ?2)`,
    ).bind(now, deviceID, codeHash),
  ])
  if (inserted.meta.changes !== 1) return errorResponse(403, 'invite is invalid, expired or already used')
  const person = (await env.DB.prepare(
    `SELECT p.id, p.display_name FROM devices d JOIN persons p ON p.id = d.person_id WHERE d.id = ?1`,
  )
    .bind(deviceID)
    .first<{ id: string; display_name: string }>())!
  console.log('device paired', person.display_name, name)
  const resp: PairResponse = { device_id: deviceID, person_id: person.id, person_name: person.display_name, token }
  return json(200, resp)
}
