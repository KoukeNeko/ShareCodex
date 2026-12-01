import { errorResponse, json, type Ctx } from '../core'
import { accountCapacity as buildCapacity, rangeFromQuery } from '../query/capacity'
import { account } from '../storage/capacity-reads'
import { members } from '../storage/reads'

// accountCapacity is an account's capacity report over the range the query
// asks for. A member who left the account no longer sees it.
export async function accountCapacity(ctx: Ctx): Promise<Response> {
  const now = Date.now()
  const span = rangeFromQuery(ctx.url.searchParams, now)
  if (!span) return errorResponse(400, 'invalid range')
  const accountID = ctx.params.id
  if (!(await account(ctx.env.DB, accountID))) return errorResponse(404, 'account not found')
  const viewer = ctx.device.person_id
  if ((await members(ctx.env.DB, accountID)).some((m) => m.person_id === viewer && m.share_weight === 0)) {
    return errorResponse(404, 'account not found')
  }
  return json(200, await buildCapacity(ctx.env.DB, accountID, span, now))
}
