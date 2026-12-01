// The reads behind the overview and the usage reports, ported from the Go
// server's internal/server/storage. Times are Unix milliseconds.
import type { Person } from '../core'
import type { Tokens } from '../attribution'
import { fromWire, type Snapshot } from '../quota/quota'
import type { Bucket } from '../syncapi'

async function all<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...params).all<T>()).results
}

// The token sums every usage read selects, named as attribution's Tokens.
const tokenSums = `sum(input) AS input, sum(cached_input) AS cached_input, sum(cache_write) AS cache_write,
  sum(output) AS output, sum(reasoning_output) AS reasoning_output, count(*) AS requests`

export interface TokenTotals extends Tokens {
  requests: number
}

export interface Account {
  id: string
  provider: string
  label: string
  plan_type: string
}

export function accounts(db: D1Database): Promise<Account[]> {
  return all(db, `SELECT id, provider, label, plan_type FROM accounts ORDER BY position NULLS LAST, provider, label`)
}

// leftAccounts lists the accounts a member left, in the order accounts are
// listed.
export function leftAccounts(db: D1Database, personID: string): Promise<Account[]> {
  return all(
    db,
    `SELECT a.id, a.provider, a.label, a.plan_type FROM memberships m JOIN accounts a ON a.id = m.account_id
     WHERE m.person_id = ?1 AND m.left_at IS NOT NULL
     ORDER BY a.position NULLS LAST, a.provider, a.label`,
    personID,
  )
}

export interface Member {
  person_id: string
  name: string
  share_weight: number
}

// members lists every membership of an account, including those of members
// who left it (at weight 0).
export function members(db: D1Database, accountID: string): Promise<Member[]> {
  return all(
    db,
    `SELECT p.id AS person_id, p.display_name AS name, m.share_weight FROM memberships m JOIN persons p ON p.id = m.person_id
     WHERE m.account_id = ?1 ORDER BY p.display_name`,
    accountID,
  )
}

export interface ActiveDevice {
  account_id: string
  device_id: string
  person_id: string
  person_name: string
  device_name: string
}

// activeDevices returns, for each device that is not revoked, the account of
// its latest observation per provider and app (the CLI or Claude Desktop),
// if that observation is at or after since. A CLI that signs out stops
// sending observations, and Claude Desktop's are dated by its last activity,
// so either drops out once its last observation is older than since.
export function activeDevices(db: D1Database, since: number): Promise<ActiveDevice[]> {
  return all(
    db,
    `SELECT account_id, device_id, person_id, person_name, device_name FROM (
       SELECT o.account_id, o.device_id, d.person_id, p.display_name AS person_name, d.name AS device_name,
         row_number() OVER (PARTITION BY o.device_id, a.provider, o.source ORDER BY o.observed_at DESC) AS n
       FROM observations o
       JOIN devices d ON d.id = o.device_id
       JOIN persons p ON p.id = d.person_id
       JOIN accounts a ON a.id = o.account_id
       WHERE d.revoked_at IS NULL AND o.observed_at >= ?1
     ) WHERE n = 1`,
    since,
  )
}

// UsageRow is one person's token totals on one model from one device. The
// gateway keeps a model reached through a gateway, such as ChatGPT from
// Claude Code through OpenCodex, apart from the same model used directly.
export interface UsageRow extends TokenTotals {
  person_id: string
  device_name: string
  model: string
  gateway: string
}

// usage sums an account's quota requests in [from, to].
export function usage(db: D1Database, accountID: string, from: number, to: number): Promise<UsageRow[]> {
  return all(
    db,
    `SELECT e.person_id, d.name AS device_name, e.model, e.gateway, ${tokenSums}
     FROM usage_events e JOIN devices d ON d.id = e.device_id
     WHERE e.account_id = ?1 AND e.occurred_at >= ?2 AND e.occurred_at <= ?3 AND NOT e.third_party
     GROUP BY e.person_id, d.name, e.model, e.gateway`,
    accountID,
    from,
    to,
  )
}

// TimelineRow is one person's tokens on one model within one bin.
export interface TimelineRow {
  bin: number
  person_id: string
  model: string
  third_party: boolean
  gateway: string
  tokens: number
}

// usageTimeline sums an account's tokens per bin of binMinutes from start,
// for events before end.
export async function usageTimeline(db: D1Database, accountID: string, start: number, end: number, binMinutes: number): Promise<TimelineRow[]> {
  // D1 binds numbers as REAL; the cast floors, as occurred_at >= start.
  const rows = await all<Omit<TimelineRow, 'third_party'> & { third_party: number }>(
    db,
    `SELECT CAST((occurred_at - ?2) / (?4 * 60000) AS INTEGER) AS bin, person_id, model, third_party, gateway,
       sum(input + cached_input + cache_write + output) AS tokens
     FROM usage_events WHERE account_id = ?1 AND occurred_at >= ?2 AND occurred_at < ?3
     GROUP BY bin, person_id, model, third_party, gateway`,
    accountID,
    start,
    end,
    binMinutes,
  )
  return rows.map((r) => ({ ...r, third_party: r.third_party !== 0 }))
}

// ThirdPartyRow is the tokens of one third-party model through one gateway.
export interface ThirdPartyRow extends TokenTotals {
  model: string
  gateway: string
}

// thirdPartyUsage sums an account's third-party requests per model and
// gateway within [from, to]; they are shown apart from the quota.
export function thirdPartyUsage(db: D1Database, accountID: string, from: number, to: number): Promise<ThirdPartyRow[]> {
  return all(
    db,
    `SELECT model, gateway, ${tokenSums}
     FROM usage_events WHERE account_id = ?1 AND occurred_at >= ?2 AND occurred_at <= ?3 AND third_party
     GROUP BY model, gateway`,
    accountID,
    from,
    to,
  )
}

// PersonUsage is one person's token totals on one model at one speed,
// across accounts.
export interface PersonUsage extends TokenTotals {
  model: string
  speed: string
}

export function personUsage(db: D1Database, personID: string, since: number): Promise<PersonUsage[]> {
  return all(
    db,
    `SELECT model, speed, ${tokenSums}
     FROM usage_events WHERE person_id = ?1 AND occurred_at >= ?2 AND NOT third_party
     GROUP BY model, speed`,
    personID,
    since,
  )
}

// SummaryRow is the totals of one person's requests from one device to one
// model at one speed on one account.
export interface SummaryRow extends TokenTotals {
  person_id: string
  person_name: string
  device_id: string
  account_id: string
  model: string
  gateway: string
  speed: string
  third_party: boolean
}

// usageSummary sums every request since a time, for the usage reports. A
// person ID limits it to that member's requests.
export async function usageSummary(db: D1Database, since: number, personID: string): Promise<SummaryRow[]> {
  const rows = await all<Omit<SummaryRow, 'third_party'> & { third_party: number }>(
    db,
    `SELECT e.person_id, p.display_name AS person_name, e.device_id, e.account_id, e.model, e.gateway, e.speed, e.third_party, ${tokenSums}
     FROM usage_events e JOIN persons p ON p.id = e.person_id
     WHERE e.occurred_at >= ?1 AND (?2 = '' OR e.person_id = ?2)
     GROUP BY e.person_id, p.display_name, e.device_id, e.account_id, e.model, e.gateway, e.speed, e.third_party`,
    since,
    personID,
  )
  return rows.map((r) => ({ ...r, third_party: r.third_party !== 0 }))
}

// historicalSnapshots returns an account's quota snapshots in [start, end),
// chronological.
export async function historicalSnapshots(db: D1Database, accountID: string, start: number, end: number): Promise<Snapshot[]> {
  const rows = await all<{ device_id: string; source: string; observed_at: number; buckets: string }>(
    db,
    `SELECT device_id, source, observed_at, buckets FROM quota_snapshots
     WHERE account_id = ?1 AND observed_at >= ?2 AND observed_at < ?3
     ORDER BY observed_at ASC`,
    accountID,
    start,
    end,
  )
  return rows.map((r) => {
    let buckets: Bucket[]
    try {
      buckets = JSON.parse(r.buckets)
    } catch (err) {
      throw new Error(`decode stored buckets: ${(err as Error).message}`)
    }
    return { device_id: r.device_id, source: r.source, observed_at: r.observed_at, buckets: buckets.map(fromWire) }
  })
}

// person is null when no member has the ID.
export function person(db: D1Database, id: string): Promise<Person | null> {
  return db.prepare(`SELECT id, display_name FROM persons WHERE id = ?1`).bind(id).first<Person>()
}

export interface DeviceRow {
  id: string
  person_id: string
  person_name: string
  name: string
  platform: string
  last_seen_at: number | null
  revoked_at: number | null
}

const deviceColumns = `d.id, d.person_id, p.display_name AS person_name, d.name, d.platform, d.last_seen_at, d.revoked_at`

// devices lists every device, revoked ones included.
export function devices(db: D1Database): Promise<DeviceRow[]> {
  return all(db, `SELECT ${deviceColumns} FROM devices d JOIN persons p ON p.id = d.person_id ORDER BY p.display_name, d.created_at`)
}

// personDevices are a person's devices that can still sync, oldest first.
export function personDevices(db: D1Database, personID: string): Promise<DeviceRow[]> {
  return all(
    db,
    `SELECT ${deviceColumns} FROM devices d JOIN persons p ON p.id = d.person_id
     WHERE d.revoked_at IS NULL AND (?1 = '' OR d.person_id = ?1)
     ORDER BY d.created_at`,
    personID,
  )
}

// ReportFilter narrows a usage report to one device or product; empty
// fields match everything.
export interface ReportFilter {
  device_id: string
  product: string
}

// REPORT_SLOT_MS is the span personReportSlots groups requests by. Every
// zone's hours and days start on a quarter hour of UTC.
export const REPORT_SLOT_MS = 15 * 60_000

// ReportSlotRow is the totals of one person's requests to one model at one
// speed within one REPORT_SLOT_MS slot starting at slot.
export interface ReportSlotRow extends TokenTotals {
  slot: number
  product: string
  model: string
  gateway: string
  speed: string
  third_party: boolean
}

// personReportSlots sums a person's requests in [from, to) per UTC slot; the
// report bins the slots into its zone's hours or days, which SQLite cannot.
export async function personReportSlots(db: D1Database, personID: string, from: number, to: number, f: ReportFilter): Promise<ReportSlotRow[]> {
  const rows = await all<Omit<ReportSlotRow, 'third_party'> & { third_party: number }>(
    db,
    `SELECT occurred_at / ${REPORT_SLOT_MS} * ${REPORT_SLOT_MS} AS slot, product, model, gateway, speed, third_party, ${tokenSums}
     FROM usage_events
     WHERE person_id = ?1 AND occurred_at >= ?2 AND occurred_at < ?3 AND (?4 = '' OR device_id = ?4) AND (?5 = '' OR product = ?5)
     GROUP BY 1, 2, 3, 4, 5, 6`,
    personID,
    from,
    to,
    f.device_id,
    f.product,
  )
  return rows.map((r) => ({ ...r, third_party: r.third_party !== 0 }))
}

// personSessions counts a person's sessions in [from, to) by product,
// leaving out third-party requests as the report's totals do.
export async function personSessions(db: D1Database, personID: string, from: number, to: number, f: ReportFilter): Promise<Map<string, number>> {
  const rows = await all<{ product: string; n: number }>(
    db,
    `SELECT product, count(DISTINCT session_id) AS n FROM usage_events
     WHERE person_id = ?1 AND occurred_at >= ?2 AND occurred_at < ?3 AND session_id != '' AND NOT third_party
       AND (?4 = '' OR device_id = ?4) AND (?5 = '' OR product = ?5)
     GROUP BY product`,
    personID,
    from,
    to,
    f.device_id,
    f.product,
  )
  return new Map(rows.map((r) => [r.product, r.n]))
}

// SETTING_PUBLIC_DASHBOARD is the settings key that publishes the dashboard.
export const SETTING_PUBLIC_DASHBOARD = 'public_dashboard'

// publicDashboard reports whether the dashboard is published without
// sign-in. It is off until an admin turns it on.
export async function publicDashboard(db: D1Database): Promise<boolean> {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = ?1`).bind(SETTING_PUBLIC_DASHBOARD).first<{ value: string }>()
  return row?.value === 'true'
}
