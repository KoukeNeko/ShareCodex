// The Cloudflare Worker serving ShareCodex: the sync API used by the
// desktop app, the web admin console under /admin and the dashboard an
// admin can publish. It answers the same routes as the Go server.
import { deviceByToken, errorResponse, internalError, type Ctx, type Device, type Env, type Handler } from './core'
import * as pairing from './api/pairing'
import * as syncing from './api/syncing'
import * as members from './api/members'
import * as reports from './api/reports'
import * as capacity from './api/capacity'
import * as admin from './admin/admin'

interface Route {
  method: string
  pattern: URLPattern
  authed: boolean
  handler: Handler
}

const api = '/internal/api/v1'
const routes: Route[] = [
  ['GET', '/healthz', false, async () => new Response(null, { status: 204 })],
  ['GET', '/join/:code', false, pairing.join],
  ['POST', `${api}/pair`, false, pairing.pair],
  ['POST', `${api}/sync`, true, syncing.sync],
  ['GET', `${api}/overview`, true, reports.overview],
  ['POST', `${api}/invite`, true, members.invite],
  ['POST', `${api}/accounts/:id/leave`, true, members.leaveAccount],
  ['POST', `${api}/accounts/:id/join`, true, members.joinAccount],
  ['GET', `${api}/accounts/:id/capacity`, true, capacity.accountCapacity],
  ['GET', `${api}/people/:id/usage`, true, reports.memberUsage],
  ['GET', `${api}/people/:id/report`, true, reports.usageReport],
  ['GET', `${api}/people`, true, members.members],
  ['POST', `${api}/devices/:id/revoke`, true, members.revokeDevice],
  ['POST', `${api}/people/:id/admin`, true, members.transferAdmin],
  ['GET', `${api}/invites/`, true, members.invites],
  ['DELETE', `${api}/invites/:id`, true, members.deleteInvite],
].map(([method, pathname, authed, handler]) => ({
  method: method as string,
  pattern: new URLPattern({ pathname: pathname as string }),
  authed: authed as boolean,
  handler: handler as Handler,
}))

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    try {
      for (const r of routes) {
        const m = r.pattern.exec(url)
        if (!m) continue
        if (req.method !== r.method && !(r.method === 'GET' && req.method === 'HEAD')) continue
        const ctx: Ctx = { req, env, url, params: m.pathname.groups as Record<string, string>, device: undefined as unknown as Device }
        if (r.authed) {
          const token = req.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1]
          if (!token) return errorResponse(401, 'missing device token')
          const device = await deviceByToken(env.DB, token)
          if (!device) return errorResponse(401, 'device token is invalid or revoked')
          ctx.device = device
        }
        return await r.handler(ctx)
      }
      const page = await admin.handle(req, env, url)
      if (page) return page
      return new Response('404 page not found\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    } catch (err) {
      return internalError(`${req.method} ${url.pathname}`, err)
    }
  },
} satisfies ExportedHandler<Env>
