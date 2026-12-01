// The admin console's reads and writes, ported from the Go server's
// internal/server/storage. Times are Unix milliseconds.
import { hashSecret, newID, newSecret, type Person } from '../core'
import type { PlanInterval } from '../account'
import { SETTING_PUBLIC_DASHBOARD } from './reads'

// INVITE_TTL is how long a join link stays valid.
export const INVITE_TTL = 24 * 3600_000

// persons lists every member, earliest first; rowid breaks ties between
// members added in the same millisecond.
export async function persons(db: D1Database): Promise<Person[]> {
  const { results } = await db.prepare(`SELECT id, display_name FROM persons ORDER BY created_at, rowid`).all<Person>()
  return results
}

// addPerson adds a member, the admin when they are the first one; null when
// the name is taken.
export async function addPerson(db: D1Database, name: string): Promise<Person | null> {
  const p = { id: newID(), display_name: name }
  const res = await db
    .prepare(
      `INSERT INTO persons (id, display_name, created_at, admin) VALUES (?1, ?2, ?3, NOT EXISTS (SELECT 1 FROM persons WHERE admin))
       ON CONFLICT (display_name) DO NOTHING`,
    )
    .bind(p.id, p.display_name, Date.now())
    .run()
  return res.meta.changes === 0 ? null : p
}

// deletePerson removes a member with their devices, join links and
// memberships, and everything their devices uploaded: usage, limit hits,
// quota readings and sign-ins. Deleting the admin passes the role to the
// earliest member left.
export async function deletePerson(db: D1Database, id: string): Promise<void> {
  const devices = `SELECT id FROM devices WHERE person_id = ?1`
  const stmts = [
    `DELETE FROM usage_events WHERE person_id = ?1 OR device_id IN (${devices})`,
    // Go's DeletePerson predates limit_events, whose rows would otherwise
    // keep the person and devices from being deleted.
    `DELETE FROM limit_events WHERE person_id = ?1 OR device_id IN (${devices})`,
    `DELETE FROM quota_snapshots WHERE device_id IN (${devices})`,
    `DELETE FROM observations WHERE device_id IN (${devices})`,
    `DELETE FROM invites WHERE person_id = ?1 OR device_id IN (${devices})`,
    `DELETE FROM memberships WHERE person_id = ?1`,
    `DELETE FROM devices WHERE person_id = ?1`,
    `DELETE FROM persons WHERE id = ?1`,
  ].map((sql) => db.prepare(sql).bind(id))
  stmts.push(
    db.prepare(
      `UPDATE persons SET admin = 1
       WHERE id = (SELECT id FROM persons ORDER BY created_at, rowid LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM persons WHERE admin)`,
    ),
  )
  await db.batch(stmts)
}

// createInvite returns a one-time join code and when it expires; only its
// hash is stored.
export async function createInvite(db: D1Database, personID: string, ttl: number): Promise<{ code: string; expires: number }> {
  const code = newSecret()
  const now = Date.now()
  const expires = now + ttl
  await db
    .prepare(`INSERT INTO invites (code_hash, person_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)`)
    .bind(await hashSecret(code), personID, expires, now)
    .run()
  return { code, expires }
}

export async function revokeDevice(db: D1Database, id: string): Promise<void> {
  await db.prepare(`UPDATE devices SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL`).bind(id, Date.now()).run()
}

export interface Account {
  id: string
  provider: string
  hint: string
  label: string
  plan_type: string
}

// accounts lists every account in the arranged order, with the masked email
// it was first seen with.
export async function accounts(db: D1Database): Promise<Account[]> {
  const { results } = await db
    .prepare(`SELECT id, provider, hint, label, plan_type FROM accounts ORDER BY position NULLS LAST, provider, label`)
    .all<Account>()
  return results
}

// setAccountOrder arranges accounts in the order of ids; accounts not listed
// keep no position and follow them.
export async function setAccountOrder(db: D1Database, ids: string[]): Promise<void> {
  await db.batch([
    db.prepare(`UPDATE accounts SET position = NULL`),
    ...ids.map((id, i) => db.prepare(`UPDATE accounts SET position = ?2 WHERE id = ?1`).bind(id, i)),
  ])
}

export async function setAccountLabel(db: D1Database, id: string, label: string): Promise<void> {
  await db.prepare(`UPDATE accounts SET label = ?2 WHERE id = ?1`).bind(id, label).run()
}

// setShareWeights saves members' weights on an account, adding a member who
// has none and putting back one who left it.
export async function setShareWeights(db: D1Database, accountID: string, weights: [personID: string, weight: number][]): Promise<void> {
  const now = Date.now()
  await db.batch(
    weights.map(([personID, weight]) =>
      db
        .prepare(
          `INSERT INTO memberships (account_id, person_id, share_weight, created_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (account_id, person_id) DO UPDATE SET share_weight = excluded.share_weight, left_at = NULL`,
        )
        .bind(accountID, personID, weight, now),
    ),
  )
}

// deleteAccount removes an account with everything recorded on it: its
// usage, quota readings, sign-ins and memberships; its limit hits and plan
// intervals go with it by cascade. A device still signed in to it creates it
// again on its next sync.
export async function deleteAccount(db: D1Database, id: string): Promise<void> {
  await db.batch(
    ['usage_events', 'quota_snapshots', 'observations', 'memberships', 'accounts'].map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE ${table === 'accounts' ? 'id' : 'account_id'} = ?1`).bind(id),
    ),
  )
}

// savePlanInterval inserts a plan interval, or updates the one interval.id names,
// unless it is invalid or overlaps another of the account's intervals.
export async function savePlanInterval(
  db: D1Database,
  interval: Omit<PlanInterval, 'created_at'>,
): Promise<'saved' | 'invalid' | 'overlap' | 'not found'> {
  const plan = interval.plan_type.trim()
  if (interval.account_id === '' || plan === '') return 'invalid'
  if (interval.ended_at != null && !(interval.ended_at > interval.effective_at)) return 'invalid'
  const precision = interval.precision || 'confirmed'

  // D1 has no row locks: two admins saving overlapping intervals at the same
  // moment could both pass this check.
  const { results: others } = await db
    .prepare(`SELECT effective_at, ended_at FROM plan_intervals WHERE account_id = ?1 AND (?2 = '' OR id != ?2)`)
    .bind(interval.account_id, interval.id)
    .all<{ effective_at: number; ended_at: number | null }>()
  const overlaps = others.some(
    (o) => (o.ended_at == null || interval.effective_at < o.ended_at) && (interval.ended_at == null || o.effective_at < interval.ended_at),
  )
  if (overlaps) return 'overlap'

  const ended = interval.ended_at ?? null
  if (interval.id === '') {
    await db
      .prepare(
        `INSERT INTO plan_intervals (id, account_id, plan_type, effective_at, ended_at, reason, source, precision, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
      .bind(newID(), interval.account_id, plan, interval.effective_at, ended, interval.reason, interval.source, precision, Date.now())
      .run()
    return 'saved'
  }
  const res = await db
    .prepare(
      `UPDATE plan_intervals SET plan_type = ?2, effective_at = ?3, ended_at = ?4, reason = ?5, source = ?6, precision = ?7
       WHERE id = ?1 AND account_id = ?8`,
    )
    .bind(interval.id, plan, interval.effective_at, ended, interval.reason, interval.source, precision, interval.account_id)
    .run()
  return res.meta.changes === 0 ? 'not found' : 'saved'
}

// deletePlanInterval reports whether the account had the interval.
export async function deletePlanInterval(db: D1Database, accountID: string, intervalID: string): Promise<boolean> {
  const res = await db.prepare(`DELETE FROM plan_intervals WHERE id = ?1 AND account_id = ?2`).bind(intervalID, accountID).run()
  return res.meta.changes > 0
}

export async function setPublicDashboard(db: D1Database, on: boolean): Promise<void> {
  await db
    .prepare(`INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
    .bind(SETTING_PUBLIC_DASHBOARD, String(on))
    .run()
}
