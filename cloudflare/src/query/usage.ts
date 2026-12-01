// Usage totals by member, account, model and device, ported from the Go
// server's internal/server/query/usage.go. Times are Unix milliseconds.
import { speedCost } from '../attribution'
import * as st from '../storage/reads'
import type * as api from '../syncapi'
import { cmp, emptyTotals, modelKey } from './overview'

// Period is a span a usage report covers.
export interface Period {
  id: string
  hours: number
  days: number
}

export function span(p: Period): number {
  return (p.hours + p.days * 24) * 3600_000
}

// PERIODS are the spans a usage report offers.
export const PERIODS: Period[] = [
  { id: '24h', hours: 24, days: 0 },
  { id: '7d', hours: 0, days: 7 },
  { id: '30d', hours: 0, days: 30 },
]

// periodByID is the period named id, 30 days when id names none.
export function periodByID(id: string): Period {
  return PERIODS.find((p) => p.id === id) ?? PERIODS[PERIODS.length - 1]
}

// UsageLine is the totals of one member, account or device, most costly
// first. provider is set for an account.
export interface UsageLine {
  id: string
  name: string
  provider: string
  totals: api.UsageTotals
}

export interface ModelLine {
  model: string
  gateway: string
  totals: api.UsageTotals
}

// UsageReport is usage since a time. Totals, members, accounts and devices
// count only the quota's own models; third-party models, which never count
// against a quota, are listed apart.
export interface UsageReport {
  total: api.UsageTotals
  members: UsageLine[]
  accounts: UsageLine[]
  models: ModelLine[]
  third_party: ModelLine[]
  // devices holds each device's totals by device ID.
  devices: Map<string, api.UsageTotals>
  // device_lines are the devices that sent requests, most costly first,
  // with their names; usageBy sets them for a member's report only.
  device_lines: UsageLine[]
}

// usage is everyone's usage since a time.
export function usage(db: D1Database, since: number): Promise<UsageReport> {
  return usageSince(db, since, '')
}

// usageBy is one member's usage since a time, with their devices named.
export async function usageBy(db: D1Database, since: number, personID: string): Promise<UsageReport> {
  const r = await usageSince(db, since, personID)
  const lines = new Map<string, UsageLine>()
  for (const d of await st.devices(db)) {
    const t = r.devices.get(d.id)
    if (t) lines.set(d.id, { id: d.id, name: d.name, provider: '', totals: t })
  }
  r.device_lines = sortedLines(lines)
  return r
}

// memberUsage is one member's usage over a period as the client API serves
// it; viewerID is the person asking. It is null when the member does not
// exist.
export async function memberUsage(db: D1Database, viewerID: string, personID: string, period: Period, now: number): Promise<api.MemberUsage | null> {
  const p = await st.person(db, personID)
  if (!p) return null
  const r = await usageBy(db, now - span(period), personID)
  const modelTotals = (m: ModelLine): api.ModelTotals => ({ model: m.model, gateway: m.gateway || undefined, totals: m.totals })
  return {
    person_id: p.id,
    name: p.display_name,
    is_you: p.id === viewerID,
    period: period.id,
    total: r.total,
    accounts: r.accounts.map((a) => ({ id: a.id, provider: a.provider, label: a.name, totals: a.totals })),
    models: r.models.map(modelTotals),
    third_party_models: r.third_party.map(modelTotals),
    devices: r.device_lines.map((d) => ({ name: d.name, totals: d.totals })),
  }
}

async function usageSince(db: D1Database, since: number, personID: string): Promise<UsageReport> {
  const rows = await st.usageSummary(db, since, personID)
  const accounts = await st.accounts(db)

  const r: UsageReport = { total: emptyTotals(), members: [], accounts: [], models: [], third_party: [], devices: new Map(), device_lines: [] }
  const members = new Map<string, UsageLine>()
  const byAccount = new Map<string, UsageLine>()
  const models = new Map<string, ModelLine>()
  const thirdParty = new Map<string, ModelLine>()
  const named = (m: Map<string, UsageLine>, id: string, name: string) =>
    m.get(id) ?? m.set(id, { id, name, provider: '', totals: emptyTotals() }).get(id)!
  const line = (m: Map<string, ModelLine>, row: st.SummaryRow) => {
    const key = modelKey(row.model, row.gateway)
    return m.get(key) ?? m.set(key, { model: row.model, gateway: row.gateway, totals: emptyTotals() }).get(key)!
  }
  for (const row of rows) {
    if (row.third_party) {
      // The price table weighs the quota's own models; another vendor's
      // model is shown by its tokens alone.
      addTotals(line(thirdParty, row).totals, row, 0)
      continue
    }
    const c = speedCost(row.model, row.speed, row)
    addTotals(r.total, row, c)
    addTotals(named(members, row.person_id, row.person_name).totals, row, c)
    addTotals(named(byAccount, row.account_id, '').totals, row, c)
    addTotals(line(models, row).totals, row, c)
    const d = r.devices.get(row.device_id) ?? r.devices.set(row.device_id, emptyTotals()).get(row.device_id)!
    addTotals(d, row, c)
  }
  for (const a of accounts) {
    const l = byAccount.get(a.id)
    if (l) {
      l.name = a.label
      l.provider = a.provider
    }
  }
  r.members = sortedLines(members)
  r.accounts = sortedLines(byAccount)
  r.models = sortedModels(models)
  r.third_party = sortedModels(thirdParty)
  return r
}

export function addTotals(u: api.UsageTotals, row: st.TokenTotals, cost: number): void {
  u.input += row.input
  u.cached_input += row.cached_input
  u.cache_write += row.cache_write
  u.output += row.output
  u.requests += row.requests
  u.cost_usd += cost
}

// tokens counts every token a request used, as the overview's models do.
export function tokens(u: api.UsageTotals): number {
  return u.input + u.cached_input + u.cache_write + u.output
}

function sortedLines(m: Map<string, UsageLine>): UsageLine[] {
  return [...m.values()].sort((a, b) => b.totals.cost_usd - a.totals.cost_usd || cmp(a.name, b.name))
}

function sortedModels(m: Map<string, ModelLine>): ModelLine[] {
  return [...m.values()].sort((a, b) => tokens(b.totals) - tokens(a.totals) || cmp(a.model, b.model) || cmp(a.gateway, b.gateway))
}
