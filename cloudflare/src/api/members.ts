// Members, their devices and join links, and a member's own accounts.
import { errorResponse, hashSecret, iso, json, newSecret, type Ctx } from '../core'
import type { DeviceInfo, InviteInfo, InviteResponse, Member } from '../syncapi'

// inviteTTL is how long a join link stays valid.
const inviteTTL = 24 * 3600_000

// invite lets a joined device add another device for the same person, so
// members need not ask an admin for every machine they use.
export async function invite({ env, device: d }: Ctx): Promise<Response> {
  const code = newSecret()
  const now = Date.now()
  const expires = now + inviteTTL
  await env.DB.prepare(`INSERT INTO invites (code_hash, person_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)`)
    .bind(await hashSecret(code), d.person_id, expires, now)
    .run()
  console.log('device created invite', d.person.display_name, d.name)
  const resp: InviteResponse = { code, expires_at: iso(expires) }
  return json(200, resp)
}

// leaveAccount takes the member out of an account's allotment and off their
// overview. The membership stays at weight 0, so signing in to the account
// again does not add them back; joinAccount does, or an admin can restore
// the weight.
export async function leaveAccount({ env, params, device: d }: Ctx): Promise<Response> {
  const id = params.id
  if (!(await env.DB.prepare(`SELECT 1 FROM accounts WHERE id = ?1`).bind(id).first())) {
    return errorResponse(404, `account ${JSON.stringify(id)}: not found`)
  }
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO memberships (account_id, person_id, share_weight, created_at, left_at) VALUES (?1, ?2, 0, ?3, ?3)
     ON CONFLICT (account_id, person_id) DO UPDATE SET share_weight = 0, left_at = excluded.left_at`,
  )
    .bind(id, d.person_id, now)
    .run()
  console.log('member left account', d.person.display_name, id)
  return json(200, {})
}

// joinAccount puts the member back on an account they left, with the
// default weight. An account an admin removed them from (weight 0 without
// leaving) stays closed to them.
export async function joinAccount({ env, params, device: d }: Ctx): Promise<Response> {
  const res = await env.DB.prepare(
    `UPDATE memberships SET share_weight = 1, left_at = NULL
     WHERE account_id = ?1 AND person_id = ?2 AND left_at IS NOT NULL`,
  )
    .bind(params.id, d.person_id)
    .run()
  if (res.meta.changes === 0) return errorResponse(404, 'account not left by this member')
  console.log('member joined account again', d.person.display_name, params.id)
  return json(200, {})
}

// members lists everyone on the server with their devices that can still
// sync, which the overview already names to every member.
export async function members({ env, device: d }: Ctx): Promise<Response> {
  // rowid breaks ties between rows created in the same millisecond, in the
  // order they were added.
  const [persons, devices] = await env.DB.batch([
    env.DB.prepare(`SELECT id, display_name, admin FROM persons ORDER BY created_at, rowid`),
    env.DB.prepare(
      `SELECT id, person_id, name, platform, last_seen_at FROM devices WHERE revoked_at IS NULL ORDER BY created_at, rowid`,
    ),
  ])
  const byPerson = new Map<string, DeviceInfo[]>()
  for (const dv of devices.results as { id: string; person_id: string; name: string; platform: string; last_seen_at: number | null }[]) {
    const list = byPerson.get(dv.person_id) ?? []
    list.push({ id: dv.id, name: dv.name, platform: dv.platform, last_seen_at: iso(dv.last_seen_at), current: dv.id === d.id || undefined })
    byPerson.set(dv.person_id, list)
  }
  const out = (persons.results as { id: string; display_name: string; admin: number }[]).map(
    (p): Member => ({
      id: p.id,
      name: p.display_name,
      is_you: p.id === d.person_id,
      admin: p.admin === 1 || undefined,
      devices: byPerson.get(p.id) ?? [],
    }),
  )
  // The viewer first, then everyone else in the order they were added.
  out.sort((a, b) => Number(b.is_you) - Number(a.is_you))
  return json(200, out)
}

// revokeDevice lets a member revoke one of their own other devices, such as
// a lost laptop, and the admin any member's. The device asking leaves the
// server instead.
export async function revokeDevice({ env, params, device: d }: Ctx): Promise<Response> {
  const id = params.id
  if (id === d.id) return errorResponse(400, 'a device cannot revoke itself; leave the server instead')
  // The admin may revoke anyone's device, everyone else only their own.
  const res = await env.DB.prepare(
    `UPDATE devices SET revoked_at = ?1
     WHERE id = ?2 AND revoked_at IS NULL
       AND (person_id = ?3 OR EXISTS (SELECT 1 FROM persons WHERE id = ?3 AND admin = 1))`,
  )
    .bind(Date.now(), id, d.person_id)
    .run()
  if (res.meta.changes === 0) return errorResponse(404, 'device not found')
  console.log('member revoked device', d.person.display_name, id)
  return json(200, {})
}

// transferAdmin lets the admin hand the role to another member.
export async function transferAdmin({ env, params, device: d }: Ctx): Promise<Response> {
  const to = params.id
  // One batch is one transaction. The role moves only if the asker holds it
  // and the member exists; it is cleared first, as at most one member may
  // hold it.
  const [cleared] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE persons SET admin = 0 WHERE id = ?1 AND admin = 1 AND EXISTS (SELECT 1 FROM persons WHERE id = ?2)`,
    ).bind(d.person_id, to),
    env.DB.prepare(`UPDATE persons SET admin = 1 WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM persons WHERE admin = 1)`).bind(to),
  ])
  if (cleared.meta.changes === 0) {
    const admin = await env.DB.prepare(`SELECT 1 FROM persons WHERE id = ?1 AND admin = 1`).bind(d.person_id).first()
    if (!admin) return errorResponse(403, 'only the admin can do this')
    return errorResponse(404, 'member not found')
  }
  console.log('admin role transferred', d.person_id, to)
  return json(200, {})
}

// invites are the member's join links from the last week, newest first.
export async function invites({ env, device: d }: Ctx): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT i.code_hash, i.created_at, i.expires_at, i.used_at, coalesce(dv.name, '') AS device_name
     FROM invites i LEFT JOIN devices dv ON dv.id = i.device_id
     WHERE i.person_id = ?1 AND i.expires_at > ?2
     ORDER BY i.expires_at DESC`,
  )
    .bind(d.person_id, Date.now() - 7 * 24 * 3600_000)
    .all<{ code_hash: string; created_at: number | null; expires_at: number; used_at: number | null; device_name: string }>()
  const out = results.map(
    (i): InviteInfo => ({
      id: i.code_hash,
      created_at: iso(i.created_at),
      expires_at: iso(i.expires_at),
      used_at: iso(i.used_at),
      device_name: i.device_name || undefined,
    }),
  )
  return json(200, out)
}

// deleteInvite withdraws one of the member's unused join links.
export async function deleteInvite({ env, params, device: d }: Ctx): Promise<Response> {
  const res = await env.DB.prepare(`DELETE FROM invites WHERE code_hash = ?1 AND person_id = ?2 AND used_at IS NULL`)
    .bind(params.id, d.person_id)
    .run()
  if (res.meta.changes === 0) return errorResponse(404, 'invite not found')
  return json(200, {})
}
