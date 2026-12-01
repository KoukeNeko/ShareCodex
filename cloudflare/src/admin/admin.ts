// The web admin console and the dashboard an admin can publish, ported from
// the Go server's internal/server/admin: members and join links, accounts and
// quota shares, plan history, devices and settings.
import { isMasked, PROVIDER_ANTHROPIC } from '../account'
import { newID, parseRFC3339, type Env, type Person } from '../core'
import { accountCapacity as buildCapacity, PERIOD_CUSTOM, presetRange, rangeFromQuery, type Range } from '../query/capacity'
import { ACTIVE_WINDOW, overview as buildOverview } from '../query/overview'
import { periodByID, PERIODS, span, usage, usageBy, type Period, type UsageReport } from '../query/usage'
import { knownPlans } from '../quota/capacity'
import { account, planHistory } from '../storage/capacity-reads'
import * as store from '../storage/admin'
import * as reads from '../storage/reads'
import { PathJoin, QueryPeriod, type CapacityReport, type Overview } from '../syncapi'
import { dictionaries, cookieValues, LANG_COOKIE, requestLang, type Dict } from './i18n'
import { providerName, tf, type Safe } from './views/html'
import { layout } from './views/layout'
import { accountViews } from './view'
import { accounts as accountsView, type AccountRow } from './views/accounts'
import { capacity as capacityView } from './views/capacity'
import { dashboard as dashboardView, dashboardCapacity as dashboardCapacityView, dashboardUsage as dashboardUsageView, type DashboardCapacityData, type PublicData } from './views/dashboard'
import { overview as overviewView } from './views/overview'
import { usage as usageView, type UsageData } from './views/usage'
import { devices as devicesView, type DeviceView } from './views/devices'
import { login as loginView } from './views/login'
import { people as peopleView, type InviteView, type PersonRow } from './views/people'
import { plans as plansView, type PlanForm } from './views/plans'
import { settings as settingsView } from './views/settings'
import icon192 from '../../../internal/server/admin/static/icon-192.png'
import icon512 from '../../../internal/server/admin/static/icon-512.png'
import iconMaskable512 from '../../../internal/server/admin/static/icon-maskable-512.png'
import appleTouchIcon from '../../../internal/server/admin/static/apple-touch-icon.png'

// MIN_PASSWORD_LENGTH guards the console, which is reachable wherever the
// sync API is.
const MIN_PASSWORD_LENGTH = 12

const SESSION_COOKIE = 'sharecodex_admin'
const SESSION_TTL = 12 * 3600_000
const MAX_FORM_BYTES = 64 << 10
const MONTH = 30 * 24 * 3600_000

const DASHBOARD_PATH = '/dashboard'
const DASHBOARD_USAGE_PATH = '/dashboard/usage'
const DASHBOARD_CAPACITY_PATH = '/dashboard/capacity'

interface Req {
  req: Request
  env: Env
  url: URL
  params: Record<string, string>
}

type Handler = (r: Req) => Promise<Response>

interface Route {
  method: string
  pattern: URLPattern
  authed: boolean
  handler: Handler
}

const routes: Route[] = (
  [
    ['GET', '/lang/:lang', false, setLang],
    ['GET', '/admin/login', false, loginPage],
    ['POST', '/admin/login', false, login],
    ['POST', '/admin/logout', false, logout],
    ['GET', '/admin/', true, overview],
    ['GET', '/admin/people', true, people],
    ['POST', '/admin/people', true, addPerson],
    ['POST', '/admin/people/:id/invite', true, invite],
    ['POST', '/admin/people/:id/delete', true, deletePerson],
    ['GET', '/admin/accounts', true, accounts],
    ['POST', '/admin/accounts/:id/label', true, setLabel],
    ['POST', '/admin/accounts/:id/shares', true, setShares],
    ['GET', '/admin/accounts/:id/plans', true, accountPlans],
    ['POST', '/admin/accounts/:id/plans', true, saveAccountPlan],
    ['POST', '/admin/accounts/:id/plans/:pid/delete', true, deleteAccountPlan],
    ['GET', '/admin/accounts/:id/capacity', true, accountCapacity],
    ['POST', '/admin/accounts/:id/delete', true, deleteAccount],
    ['POST', '/admin/accounts/order', true, setAccountOrder],
    ['GET', '/admin/devices', true, devices],
    ['POST', '/admin/devices/:id/revoke', true, revoke],
    ['GET', '/admin/usage', true, usagePage],
    ['GET', '/admin/settings', true, settings],
    ['POST', '/admin/settings', true, saveSettings],
    ['GET', '/', false, root],
    ['GET', DASHBOARD_PATH, false, dashboard],
    ['GET', DASHBOARD_USAGE_PATH, false, dashboardUsage],
    ['GET', DASHBOARD_CAPACITY_PATH, false, dashboardCapacity],
    ['GET', '/manifest.webmanifest', false, manifest],
    ['GET', '/icons/:name', false, icon],
  ] as const
).map(([method, pathname, authed, handler]) => ({ method, pattern: new URLPattern({ pathname }), authed, handler }))

// handle serves the admin console and the dashboard, or returns null for a
// path that is neither.
export async function handle(req: Request, env: Env, url: URL): Promise<Response | null> {
  // The Go server mounts the console at /admin/, which redirects /admin.
  if (url.pathname === '/admin') return new Response(null, { status: 301, headers: { Location: '/admin/' } })
  const inConsole = url.pathname.startsWith('/admin/')
  let route: Route | undefined
  let params: Record<string, string> = {}
  const allowed: string[] = []
  for (const r of routes) {
    const m = r.pattern.exec(url)
    if (!m) continue
    allowed.push(r.method)
    if (req.method === r.method || (r.method === 'GET' && req.method === 'HEAD')) {
      route = r
      params = m.pathname.groups as Record<string, string>
      break
    }
  }
  if (!route && !inConsole) return null

  // The Go server refuses to start without these.
  const misconfigured = configError(env)
  if (misconfigured) {
    console.error(misconfigured)
    return text(500, misconfigured)
  }
  // Forms post with the session cookie; cross-site requests are refused, as
  // Go's http.CrossOriginProtection refuses them.
  const crossOrigin = inConsole ? crossOriginError(req, url) : null
  if (crossOrigin) return text(403, crossOrigin)
  if (!route) {
    if (!allowed.length) return notFound()
    const allow = [...new Set(allowed.flatMap((m) => (m === 'GET' ? ['GET', 'HEAD'] : [m])))].sort().join(', ')
    return new Response('Method Not Allowed\n', { status: 405, headers: { Allow: allow, ...textHeaders } })
  }
  if (route.authed && !(await signedIn(req, env))) return redirect('/admin/login')
  try {
    return await route.handler({ req, env, url, params })
  } catch (err) {
    return fail(`${req.method} ${url.pathname}`, err)
  }
}

function configError(env: Env): string | null {
  if (new TextEncoder().encode(env.ADMIN_PASSWORD ?? '').length < MIN_PASSWORD_LENGTH) {
    return `ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`
  }
  if (!env.PUBLIC_URL) return 'PUBLIC_URL is not set; join links need the address members reach the server at'
  return null
}

function crossOriginError(req: Request, url: URL): string | null {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return null
  const site = req.headers.get('Sec-Fetch-Site') ?? ''
  if (site === 'same-origin' || site === 'none') return null
  if (site !== '') return 'cross-origin request detected from Sec-Fetch-Site header'
  const origin = req.headers.get('Origin') ?? ''
  // Neither header: the request is same-origin or not from a browser.
  if (origin === '' || originHost(origin) === url.host) return null
  return 'cross-origin request detected, and/or browser is out of date: Sec-Fetch-Site is missing, and Origin does not match Host'
}

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host
  } catch {
    // Not a URL, such as "null": it matches no host.
    return null
  }
}

function publicURL(env: Env): string {
  return env.PUBLIC_URL.replace(/\/+$/, '')
}

// Responses

const textHeaders = { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }

function text(status: number, msg: string): Response {
  return new Response(msg + '\n', { status, headers: textHeaders })
}

export function notFound(): Response {
  return text(404, '404 page not found')
}

export function fail(action: string, err: unknown): Response {
  console.error(action, err)
  return text(500, 'Internal server error')
}

export function redirect(location: string, status = 303, headers?: Headers): Response {
  const h = headers ?? new Headers()
  h.set('Location', location)
  return new Response(null, { status, headers: h })
}

// Page is what every page is rendered with. title and error are dictionary
// keys; render translates them.
export interface Page {
  title: string
  nav?: string
  error?: string
  authed?: boolean
  // public is a dashboard page, which anyone may see once published.
  public?: boolean
}

const navPaths: Record<string, string> = {
  overview: '/admin/',
  usage: '/admin/usage',
  people: '/admin/people',
  accounts: '/admin/accounts',
  devices: '/admin/devices',
  settings: '/admin/settings',
  dashboard: DASHBOARD_PATH,
  dashboardUsage: DASHBOARD_USAGE_PATH,
  dashboardCapacity: DASHBOARD_CAPACITY_PATH,
}

// render lays out a page's content in the request's language.
export function render(req: Request, status: number, page: Page, content: (t: Dict) => Safe): Response {
  const lang = requestLang(req)
  const t = dictionaries[lang]
  const body = layout(
    {
      lang,
      t,
      title: t[page.title] ?? '',
      error: page.error ? (t[page.error] ?? '') : '',
      nav: page.nav ?? '',
      authed: page.authed ?? false,
      public: page.public ?? false,
      here: navPaths[page.nav ?? ''] ?? '/admin/login',
      // The Worker carries no release number.
      version: 'dev',
    },
    content(t),
  )
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
    },
  })
}

// readForm parses a posted form; null when the body is too large.
async function readForm(req: Request): Promise<URLSearchParams | null> {
  const body = await req.arrayBuffer()
  if (body.byteLength > MAX_FORM_BYTES) return null
  const type = (req.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  return new URLSearchParams(type === 'application/x-www-form-urlencoded' ? new TextDecoder().decode(body) : '')
}

// Sessions
//
// The Go server keeps sessions in memory. A Worker has no memory that
// outlives a request, so a session is a cookie signed with ADMIN_PASSWORD
// that carries its own expiry: changing the password signs everyone out,
// and signing out clears the browser's cookie but cannot revoke a copy of it.

// setCookie writes a cookie as Go's http.SetCookie does; a negative maxAge
// deletes it.
function setCookie(
  headers: Headers,
  name: string,
  value: string,
  opts: { path: string; maxAge: number; httpOnly?: boolean; secure?: boolean; sameSite?: string },
): void {
  let c = `${name}=${value}; Path=${opts.path}; Max-Age=${Math.max(0, opts.maxAge)}`
  if (opts.httpOnly) c += '; HttpOnly'
  if (opts.secure) c += '; Secure'
  if (opts.sameSite) c += `; SameSite=${opts.sameSite}`
  headers.append('Set-Cookie', c)
}

function clearCookie(headers: Headers, name: string, path: string): void {
  setCookie(headers, name, '', { path, maxAge: -1 })
}

function sessionKey(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(env.ADMIN_PASSWORD), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function newSession(env: Env): Promise<string> {
  const payload = `${Date.now() + SESSION_TTL}.${newID()}`
  const mac = await crypto.subtle.sign('HMAC', await sessionKey(env), new TextEncoder().encode(payload))
  return `${payload}.${hex(mac)}`
}

async function validSession(env: Env, value: string): Promise<boolean> {
  const parts = value.split('.')
  if (parts.length !== 3 || !/^[0-9a-f]{64}$/.test(parts[2])) return false
  if (!(Date.now() <= Number(parts[0]))) return false
  const mac = Uint8Array.from(parts[2].match(/../g)!, (h) => parseInt(h, 16))
  return crypto.subtle.verify('HMAC', await sessionKey(env), mac, new TextEncoder().encode(`${parts[0]}.${parts[1]}`))
}

// signedIn looks at every session cookie sent: one an earlier version kept
// under /admin can come along with the current one.
export async function signedIn(req: Request, env: Env): Promise<boolean> {
  for (const v of cookieValues(req, SESSION_COOKIE)) {
    if (await validSession(env, v)) return true
  }
  return false
}

async function passwordMatches(env: Env, given: string): Promise<boolean> {
  const digest = (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return crypto.subtle.timingSafeEqual(await digest(given), await digest(env.ADMIN_PASSWORD))
}

const secure = (env: Env) => publicURL(env).startsWith('https://')

async function loginPage({ req }: Req): Promise<Response> {
  return render(req, 200, { title: 'login' }, loginView)
}

async function login({ req, env }: Req): Promise<Response> {
  const form = (await readForm(req)) ?? new URLSearchParams()
  if (!(await passwordMatches(env, form.get('password') ?? ''))) {
    // Slows guessing; unlike Go's, the delay is per request, as isolates
    // share no lock.
    await new Promise((resolve) => setTimeout(resolve, 1000))
    console.warn('admin login failed', req.headers.get('CF-Connecting-IP') ?? '')
    return render(req, 401, { title: 'login', error: 'wrongPassword' }, loginView)
  }
  const headers = new Headers()
  // Site-wide, so an admin can preview the dashboard before publishing it.
  clearCookie(headers, SESSION_COOKIE, '/admin')
  setCookie(headers, SESSION_COOKIE, await newSession(env), { path: '/', maxAge: SESSION_TTL / 1000, httpOnly: true, secure: secure(env), sameSite: 'Strict' })
  return redirect('/admin/', 303, headers)
}

async function logout(): Promise<Response> {
  const headers = new Headers()
  clearCookie(headers, SESSION_COOKIE, '/admin')
  clearCookie(headers, SESSION_COOKIE, '/')
  return redirect('/admin/login', 303, headers)
}

// setLang stores the chosen language and returns to the page the switch was
// on. Only console paths and the dashboard pages are accepted as the
// destination.
async function setLang({ env, url, params }: Req): Promise<Response> {
  const lang = params.lang
  if (!Object.hasOwn(dictionaries, lang)) return notFound()
  const headers = new Headers()
  // The dashboard is outside /admin, so the choice is kept site-wide; the
  // cookie earlier versions kept under /admin would otherwise shadow it.
  clearCookie(headers, LANG_COOKIE, '/admin')
  setCookie(headers, LANG_COOKIE, lang, { path: '/', maxAge: 365 * 24 * 3600, httpOnly: true, secure: secure(env), sameSite: 'Lax' })
  let next = url.searchParams.get('next') ?? ''
  if (next !== DASHBOARD_PATH && next !== DASHBOARD_USAGE_PATH && (!next.startsWith('/admin/') || next.startsWith('//') || next.includes('\\'))) {
    next = '/admin/'
  }
  return redirect(next, 303, headers)
}

// root sends visitors to the dashboard when it is published, else to the
// console.
async function root({ env }: Req): Promise<Response> {
  return redirect((await reads.publicDashboard(env.DB)) ? DASHBOARD_PATH : '/admin/')
}

// Members

async function peopleData(env: Env, invite?: InviteView): Promise<{ people: PersonRow[]; invite?: InviteView }> {
  const [persons, devices, report] = await Promise.all([store.persons(env.DB), reads.devices(env.DB), usage(env.DB, Date.now() - MONTH)])
  const active = new Map<string, number>()
  const lastSeen = new Map<string, number>()
  for (const d of devices) {
    if (d.revoked_at == null) active.set(d.person_id, (active.get(d.person_id) ?? 0) + 1)
    if (d.last_seen_at != null && d.last_seen_at > (lastSeen.get(d.person_id) ?? -Infinity)) lastSeen.set(d.person_id, d.last_seen_at)
  }
  const month = new Map(report.members.map((m) => [m.id, m.totals]))
  return {
    people: persons.map((p) => ({
      ...p,
      active_devices: active.get(p.id) ?? 0,
      last_seen_at: lastSeen.get(p.id) ?? null,
      month: month.get(p.id) ?? { input: 0, cached_input: 0, cache_write: 0, output: 0, requests: 0, cost_usd: 0 },
    })),
    invite,
  }
}

async function people({ req, env }: Req): Promise<Response> {
  const data = await peopleData(env)
  return render(req, 200, { title: 'navPeople', nav: 'people', authed: true }, (t) => peopleView(t, data))
}

async function addPerson({ req, env }: Req): Promise<Response> {
  const form = (await readForm(req)) ?? new URLSearchParams()
  const name = (form.get('name') ?? '').trim()
  let formErr = ''
  if (name === '') formErr = 'nameRequired'
  else if ([...name].length > 50) formErr = 'nameTooLong'
  else if (!(await store.addPerson(env.DB, name))) formErr = 'nameTaken'
  if (formErr) {
    const data = await peopleData(env)
    return render(req, 422, { title: 'navPeople', nav: 'people', authed: true, error: formErr }, (t) => peopleView(t, data))
  }
  return redirect('/admin/people')
}

// invite shows the join link on the response itself: only its hash is
// stored, so it cannot be displayed again later.
async function invite({ req, env, params }: Req): Promise<Response> {
  const p = await reads.person(env.DB, params.id)
  if (!p) return notFound()
  const { code, expires } = await store.createInvite(env.DB, p.id, store.INVITE_TTL)
  const data = await peopleData(env, { person: p.display_name, link: publicURL(env) + PathJoin + code, expires })
  return render(req, 200, { title: 'navPeople', nav: 'people', authed: true }, (t) => peopleView(t, data))
}

async function deletePerson({ env, params }: Req): Promise<Response> {
  await store.deletePerson(env.DB, params.id)
  console.log('person deleted', params.id)
  return redirect('/admin/people')
}

// Accounts

async function renderAccounts(req: Request, env: Env, status: number, formErr: string): Promise<Response> {
  const [accounts, persons] = await Promise.all([store.accounts(env.DB), store.persons(env.DB)])
  const rows: AccountRow[] = []
  for (const a of accounts) {
    const members = await reads.members(env.DB, a.id)
    const total = members.reduce((sum, m) => sum + m.share_weight, 0)
    const onAccount = new Set(members.map((m) => m.person_id))
    rows.push({
      ...a,
      members: members.map((m) => ({
        person_id: m.person_id,
        name: m.name,
        weight: m.share_weight,
        allotted_percent: total > 0 ? (m.share_weight / total) * 100 : 0,
      })),
      others: persons.filter((p) => !onAccount.has(p.id)),
    })
  }
  return render(req, status, { title: 'navAccounts', nav: 'accounts', authed: true, error: formErr }, (t) => accountsView(t, rows))
}

async function accounts({ req, env }: Req): Promise<Response> {
  return renderAccounts(req, env, 200, '')
}

async function setLabel({ req, env, params }: Req): Promise<Response> {
  const form = (await readForm(req)) ?? new URLSearchParams()
  const label = (form.get('label') ?? '').trim()
  if (label === '' || [...label].length > 50) return renderAccounts(req, env, 422, 'labelLength')
  if (!(await account(env.DB, params.id))) return notFound()
  await store.setAccountLabel(env.DB, params.id, label)
  return redirect('/admin/accounts')
}

// parseWeight reads a share weight, a number from 0 to 100.
function parseWeight(s: string): number | null {
  const v = s.trim()
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v)) return null
  const n = Number(v)
  return n >= 0 && n <= 100 ? n : null
}

// setShares saves every weight in the form. Fields are named
// "weight.<personID>"; "add_person" with "add_weight" adds a member.
async function setShares({ req, env, params }: Req): Promise<Response> {
  const form = await readForm(req)
  if (!form) return text(400, 'Malformed form')
  if (!(await account(env.DB, params.id))) return notFound()

  const weights = new Map<string, number>()
  for (const key of new Set(form.keys())) {
    if (!key.startsWith('weight.')) continue
    const v = parseWeight(form.get(key)!)
    if (v === null) return renderAccounts(req, env, 422, 'weightRange')
    weights.set(key.slice('weight.'.length), v)
  }
  const add = form.get('add_person') ?? ''
  if (add !== '') {
    const v = parseWeight(form.get('add_weight') ?? '')
    if (v === null) return renderAccounts(req, env, 422, 'weightRange')
    if (!(await reads.person(env.DB, add))) return renderAccounts(req, env, 422, 'personNotFound')
    weights.set(add, v)
  }
  await store.setShareWeights(env.DB, params.id, [...weights].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return redirect('/admin/accounts')
}

// setAccountOrder saves the order accounts were dragged into, listed as
// repeated "id" fields; IDs of accounts that no longer exist are dropped.
async function setAccountOrder({ req, env }: Req): Promise<Response> {
  const form = await readForm(req)
  if (!form) return text(400, 'Malformed form')
  const existing = new Set((await store.accounts(env.DB)).map((a) => a.id))
  const ids = [...new Set(form.getAll('id'))].filter((id) => existing.has(id))
  await store.setAccountOrder(env.DB, ids)
  return redirect('/admin/accounts')
}

async function deleteAccount({ env, params }: Req): Promise<Response> {
  await store.deleteAccount(env.DB, params.id)
  console.log('account deleted', params.id)
  return redirect('/admin/accounts')
}

// Plan history

async function renderPlans(req: Request, env: Env, accountID: string, status: number, formErr: string, form: PlanForm): Promise<Response> {
  const acc = await account(env.DB, accountID)
  if (!acc) return notFound()
  const data = {
    account: acc,
    plans: await planHistory(env.DB, accountID),
    choices: acc.provider === PROVIDER_ANTHROPIC ? knownPlans() : [],
    form,
  }
  return render(req, status, { title: 'planHistory', nav: 'accounts', authed: true, error: formErr }, (t) => plansView(t, data))
}

async function accountPlans({ req, env, params }: Req): Promise<Response> {
  return renderPlans(req, env, params.id, 200, '', { plan: '', precision: 'confirmed', reason: '', effective_local: '', ended_local: '' })
}

// saveAccountPlan saves a plan interval. The form's times are RFC 3339,
// which the page's script writes from the date and time the admin entered in
// the browser's time zone; the server's own zone says nothing about it.
async function saveAccountPlan({ req, env, params }: Req): Promise<Response> {
  const values = await readForm(req)
  if (!values) return text(400, 'Malformed form')
  const accountID = params.id
  if (!(await account(env.DB, accountID))) return notFound()
  const get = (key: string) => values.get(key) ?? ''
  const form: PlanForm = {
    plan: get('plan_type').trim(),
    precision: get('precision').trim() || 'confirmed',
    reason: get('reason').trim(),
    effective_local: get('effective_local'),
    ended_local: get('ended_local'),
  }
  const invalid = (key: string) => renderPlans(req, env, accountID, 422, key, form)

  if (form.plan === '') return invalid('planRequired')
  const effective = parseRFC3339(get('effective_at').trim())
  if (Number.isNaN(effective)) return invalid('planTimeInvalid')
  let ended: number | undefined
  const endRaw = get('ended_at').trim()
  if (endRaw !== '') {
    ended = parseRFC3339(endRaw)
    if (Number.isNaN(ended)) return invalid('planTimeInvalid')
  }

  const saved = await store.savePlanInterval(env.DB, {
    id: get('interval_id').trim(),
    account_id: accountID,
    plan_type: form.plan,
    effective_at: effective,
    ended_at: ended,
    reason: form.reason,
    source: 'admin',
    precision: form.precision,
  })
  if (saved === 'overlap') return invalid('planOverlap')
  if (saved === 'invalid') return invalid('planEndInvalid')
  if (saved === 'not found') return notFound()
  return redirect(`/admin/accounts/${accountID}/plans`)
}

async function deleteAccountPlan({ env, params }: Req): Promise<Response> {
  if (!(await store.deletePlanInterval(env.DB, params.id, params.pid))) {
    console.warn('delete plan interval failed: not found', params.id, params.pid)
  }
  return redirect(`/admin/accounts/${params.id}/plans`)
}

// Devices

async function devices({ req, env }: Req): Promise<Response> {
  const now = Date.now()
  const [list, accounts, active, report] = await Promise.all([
    reads.devices(env.DB),
    store.accounts(env.DB),
    reads.activeDevices(env.DB, now - ACTIVE_WINDOW),
    usage(env.DB, now - MONTH),
  ])
  const names = new Map(accounts.map((a) => [a.id, providerName(a.provider) + ' · ' + a.label]))
  const signedIn = new Map<string, string[]>()
  for (const a of active) signedIn.set(a.device_id, [...(signedIn.get(a.device_id) ?? []), names.get(a.account_id) ?? ''])
  const rows: DeviceView[] = list.map((d) => ({
    ...d,
    online: d.revoked_at == null && d.last_seen_at != null && now - d.last_seen_at <= ACTIVE_WINDOW,
    // A device on one account in both the CLI and Claude Desktop names it
    // once.
    signed_in: [...new Set(signedIn.get(d.id) ?? [])].sort(),
    month: report.devices.get(d.id) ?? { input: 0, cached_input: 0, cache_write: 0, output: 0, requests: 0, cost_usd: 0 },
  }))
  return render(req, 200, { title: 'navDevices', nav: 'devices', authed: true }, (t) => devicesView(t, rows))
}

async function revoke({ env, params }: Req): Promise<Response> {
  await store.revokeDevice(env.DB, params.id)
  return redirect('/admin/devices')
}

// Overview and usage

async function overview({ req, env }: Req): Promise<Response> {
  const now = Date.now()
  const [o, accounts, day, month] = await Promise.all([
    buildOverview(env.DB, '', now, now),
    store.accounts(env.DB),
    usage(env.DB, now - 24 * 3600_000),
    usage(env.DB, now - MONTH),
  ])
  const hints = new Map(accounts.map((a) => [a.id, a.hint]))
  const views = accountViews(o, hints, now, dictionaries[requestLang(req)])
  return render(req, 200, { title: 'navOverview', nav: 'overview', authed: true }, (t) =>
    overviewView(t, { day: day.total, month: month.total, accounts: views }),
  )
}

// periodOf is the period a request asks for, 30 days by default.
function periodOf(url: URL): Period {
  return periodByID(url.searchParams.get(QueryPeriod) ?? '')
}

// requestedMember is the member a usage page asks for with ?member=: null
// when it asks for everyone, a 404 when there is no such member.
async function requestedMember(env: Env, url: URL): Promise<Person | null | Response> {
  const id = url.searchParams.get('member') ?? ''
  if (id === '') return null
  return (await reads.person(env.DB, id)) ?? notFound()
}

// usageReport is the usage report of a member, or of everyone when member is
// null.
function usageReport(env: Env, member: Person | null, since: number): Promise<UsageReport> {
  return member ? usageBy(env.DB, since, member.id) : usage(env.DB, since)
}

async function usagePage({ req, env, url }: Req): Promise<Response> {
  const member = await requestedMember(env, url)
  if (member instanceof Response) return member
  const period = periodOf(url)
  const report = await usageReport(env, member, Date.now() - span(period))
  const data: UsageData = { path: '/admin/usage', period: period.id, periods: PERIODS, report, member, show_devices: true }
  return render(req, 200, { title: 'navUsage', nav: 'usage', authed: true }, (t) => usageView(t, data))
}

// readRange is the range a capacity page asks for; an unreadable one is the
// preset, with the reason.
function readRange(url: URL, now: number): { span: Range; notice?: string } {
  const span = rangeFromQuery(url.searchParams, now)
  return span ? { span } : { span: presetRange(url.searchParams.get(QueryPeriod) ?? '', now), notice: 'rangeInvalid' }
}

async function accountCapacity({ req, env, url, params }: Req): Promise<Response> {
  const now = Date.now()
  const { span, notice } = readRange(url, now)
  if (!(await account(env.DB, params.id))) return notFound()
  const report = await buildCapacity(env.DB, params.id, span, now)
  return render(req, 200, { title: 'capacity', nav: 'accounts', authed: true, error: notice }, (t) => capacityView(t, report))
}

// The public dashboard shows the overview without sign-in once an admin
// publishes it: each account's windows, members' names and estimated usage,
// and models. Email hints and device names stay in the console.

// DASHBOARD_TTL bounds how often anyone opening the dashboard can make the
// Worker rebuild a report.
const DASHBOARD_TTL = 30_000

// TTLCache keeps each value for DASHBOARD_TTL after building it. Each
// isolate keeps its own.
class TTLCache<T> {
  private entries = new Map<string, { at: number; value: T }>()

  async get(key: string, build: () => Promise<T>): Promise<T> {
    const e = this.entries.get(key)
    if (e && Date.now() - e.at < DASHBOARD_TTL) return e.value
    const value = await build()
    this.entries.set(key, { at: Date.now(), value })
    return value
  }

  clear(): void {
    this.entries.clear()
  }

  get size(): number {
    return this.entries.size
  }
}

// dashboardCache holds the overview, a usage report per period and per
// member and period, and a capacity report per account and preset period.
// Cached values are shared between requests, so what a request changes is
// on a copy.
export const dashboardCache = {
  overview: new TTLCache<Overview>(),
  usage: new TTLCache<UsageReport>(),
  capacity: new TTLCache<CapacityReport>(),
}

// publicOverview is the overview without what the dashboard does not
// publish: an account still named by its masked email is left unnamed, to be
// numbered instead, as the desktop app's shared image does. A label that is
// no longer the account's hint, because a later reading reported another
// one, is still a masked email and stays unpublished.
async function publicOverview(env: Env): Promise<Overview> {
  const now = Date.now()
  const [o, accounts] = await Promise.all([buildOverview(env.DB, '', now, now), store.accounts(env.DB)])
  const hints = new Map(accounts.map((a) => [a.id, a.hint]))
  for (const a of o.accounts) {
    if (a.label === (hints.get(a.id) ?? '') || isMasked(a.label)) a.label = ''
  }
  return o
}

interface PublicView {
  overview: Overview
  // names are the names accounts are published under.
  names: Map<string, string>
  data: PublicData
}

// publicView gathers what every dashboard page needs: whether the visitor
// may see it, the cached overview, and the names accounts are published
// under. It is a 404 to a visitor who may not.
async function publicView(req: Request, env: Env): Promise<PublicView | Response> {
  const on = await reads.publicDashboard(env.DB)
  if (!on && !(await signedIn(req, env))) return notFound()
  const o = await dashboardCache.overview.get('', () => publicOverview(env))
  // Accounts still named by their email are numbered, the same on every
  // page.
  const t = dictionaries[requestLang(req)]
  const names = new Map<string, string>()
  let n = 0
  for (const a of o.accounts) names.set(a.id, a.label || tf(t.accountN, ++n))
  return { overview: o, names, data: { generated_at: Date.parse(o.generated_at), preview: !on } }
}

async function dashboard({ req, env }: Req): Promise<Response> {
  const view = await publicView(req, env)
  if (view instanceof Response) return view
  const accounts = accountViews(view.overview, new Map(), Date.now(), dictionaries[requestLang(req)])
  view.overview.accounts.forEach((a, i) => (accounts[i].label = view.names.get(a.id) ?? ''))
  return render(req, 200, { title: 'dashboard', nav: 'dashboard', public: true }, (t) => dashboardView(t, view.data, accounts))
}

async function dashboardUsage({ req, env, url }: Req): Promise<Response> {
  const view = await publicView(req, env)
  if (view instanceof Response) return view
  const member = await requestedMember(env, url)
  if (member instanceof Response) return member
  const period = periodOf(url)
  // A member's report is cached apart from everyone's; the member exists,
  // so the cache holds at most a report per member and period.
  const key = member ? `${period.id}/${member.id}` : period.id
  const cached = await dashboardCache.usage.get(key, () => usageReport(env, member, Date.now() - span(period)))
  const report = { ...cached, accounts: cached.accounts.map((a) => ({ ...a, name: view.names.get(a.id) ?? '' })) }
  const data: UsageData = { path: DASHBOARD_USAGE_PATH, period: period.id, periods: PERIODS, report, member, show_devices: false }
  return render(req, 200, { title: 'navUsage', nav: 'dashboardUsage', public: true }, (t) => dashboardUsageView(t, view.data, data))
}

async function dashboardCapacity({ req, env, url }: Req): Promise<Response> {
  const view = await publicView(req, env)
  if (view instanceof Response) return view
  const now = Date.now()
  const { span, notice } = readRange(url, now)
  const accounts = view.overview.accounts
  const data: DashboardCapacityData = {
    path: DASHBOARD_CAPACITY_PATH,
    period: span.period,
    periods: PERIODS,
    accounts: accounts.map((a) => ({ id: a.id, name: view.names.get(a.id) ?? '' })),
    account_id: '',
  }
  // Anthropic is the one provider with capacity scenarios, so it is the
  // default.
  let accountID = url.searchParams.get('account') ?? ''
  if (accountID === '') accountID = accounts.find((a) => a.provider === PROVIDER_ANTHROPIC)?.id ?? ''
  else if (!accounts.some((a) => a.id === accountID)) return notFound()
  if (accountID !== '') {
    data.account_id = accountID
    // Only the presets are cached, so the cache stays at a report per
    // account and period; a custom range, which anyone can vary without
    // end, is built each time, to the minute.
    let report: CapacityReport
    if (span.period === PERIOD_CUSTOM) {
      span.start -= span.start % 60_000
      span.end -= span.end % 60_000
      report = await buildCapacity(env.DB, accountID, span, now)
    } else {
      report = await dashboardCache.capacity.get(`${accountID}/${span.period}`, () => buildCapacity(env.DB, accountID, span, now))
    }
    data.report = publicCapacity(report, view.names.get(accountID) ?? '')
  }
  return render(req, 200, { title: 'capacity', nav: 'dashboardCapacity', public: true, error: notice }, (t) =>
    dashboardCapacityView(t, view.data, data),
  )
}

// publicCapacity is a capacity report as the dashboard publishes it, on a
// copy of the cached one: the account is named as the dashboard names it,
// and the plan intervals lose the admin's reason and source.
export function publicCapacity(report: CapacityReport, name: string): CapacityReport {
  return { ...report, account_label: name, plans: report.plans.map((p) => ({ ...p, reason: '', source: '' })) }
}

// Settings

async function settings({ req, env }: Req): Promise<Response> {
  const data = { public_dashboard: await reads.publicDashboard(env.DB), dashboard_url: publicURL(env) + DASHBOARD_PATH }
  return render(req, 200, { title: 'navSettings', nav: 'settings', authed: true }, (t) => settingsView(t, data))
}

async function saveSettings({ req, env }: Req): Promise<Response> {
  const form = (await readForm(req)) ?? new URLSearchParams()
  const on = form.get('public_dashboard') === 'on'
  await store.setPublicDashboard(env.DB, on)
  console.log('public dashboard set', on)
  return redirect('/admin/settings')
}

// The dashboard's manifest and icons, so a phone can install it as an app
// of its own.

async function manifest(): Promise<Response> {
  const m = {
    name: 'ShareCodex',
    short_name: 'ShareCodex',
    start_url: DASHBOARD_PATH,
    scope: '/',
    display: 'standalone',
    // The dark theme's background, the one installed apps open on.
    background_color: '#0c0c0d',
    theme_color: '#0c0c0d',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
  return new Response(JSON.stringify(m) + '\n', { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=3600' } })
}

const icons: Record<string, ArrayBuffer> = {
  'icon-192.png': icon192,
  'icon-512.png': icon512,
  'icon-maskable-512.png': iconMaskable512,
  'apple-touch-icon.png': appleTouchIcon,
}

async function icon({ params }: Req): Promise<Response> {
  const png = Object.hasOwn(icons, params.name) ? icons[params.name] : undefined
  if (!png) return notFound()
  return new Response(png, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } })
}
