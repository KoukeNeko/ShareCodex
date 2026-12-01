// The overview and the usage reports, as the Go server's httpapi serves
// them.
import { errorResponse, json, parseRFC3339, type Ctx } from '../core'
import { overview as buildOverview } from '../query/overview'
import { isTimeZone, report, reportPeriodByID } from '../query/report'
import { memberUsage as buildMemberUsage, periodByID } from '../query/usage'
import { publicDashboard } from '../storage/reads'
import { QueryDevice, QueryPeriod, QueryProduct, QueryToday, QueryZone } from '../syncapi'

// maxFieldLen is the Go server's limit on a client's string, in bytes.
const maxFieldLen = 512

export async function overview(ctx: Ctx): Promise<Response> {
  const now = Date.now()
  const today = startOfDay(ctx.url.searchParams.get(QueryToday) ?? '', now)
  const o = await buildOverview(ctx.env.DB, ctx.device.person_id, now, today)
  o.dashboard_published = (await publicDashboard(ctx.env.DB)) || undefined
  return json(200, o)
}

// startOfDay reads the client's start of day, falling back to UTC midnight
// when it is missing or is not within the last day.
function startOfDay(raw: string, now: number): number {
  const t = parseRFC3339(raw)
  if (t <= now && now - t <= 24 * 3600_000) return t
  return now - (now % (24 * 3600_000))
}

// memberUsage serves any member's usage to any member, as the overview
// already shows each member's share of an account.
export async function memberUsage(ctx: Ctx): Promise<Response> {
  const period = periodByID(ctx.url.searchParams.get(QueryPeriod) ?? '')
  const u = await buildMemberUsage(ctx.env.DB, ctx.device.person_id, ctx.params.id, period, Date.now())
  if (!u) return errorResponse(404, 'member not found')
  return json(200, u)
}

// usageReport serves any member's usage report to any member, like
// memberUsage.
export async function usageReport(ctx: Ctx): Promise<Response> {
  const q = ctx.url.searchParams
  const zone = q.get(QueryZone) || 'UTC'
  if (!isTimeZone(zone)) return errorResponse(400, 'unknown time zone')
  const f = { device_id: q.get(QueryDevice) ?? '', product: q.get(QueryProduct) ?? '' }
  const encoder = new TextEncoder()
  if (encoder.encode(f.device_id).length > maxFieldLen || encoder.encode(f.product).length > maxFieldLen) {
    return errorResponse(400, 'invalid filter')
  }
  const period = reportPeriodByID(q.get(QueryPeriod) ?? '')
  const rep = await report(ctx.env.DB, ctx.device.person_id, ctx.params.id, period, f, zone, Date.now())
  if (!rep) return errorResponse(404, 'member not found')
  return json(200, rep)
}
