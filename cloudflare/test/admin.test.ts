// The web admin console, ported from internal/server/admin's admin_test.go
// and admin_internal_test.go. Pages are driven like a browser: a cookie jar
// keeps the session and the language, and forms post same-origin.
import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { deviceByToken } from '../src/core'
import { dashboardCache, handle, publicCapacity } from '../src/admin/admin'
import { dictionaries, DEFAULT_LANG } from '../src/admin/i18n'
import { accountViews, bucketName, modelName, newChart } from '../src/admin/view'
import { accountCard } from '../src/admin/views/account'
import { compactTokens, formatFixed, formatG, usd } from '../src/admin/views/html'
import { modelKey } from '../src/query/overview'
import * as store from '../src/storage/admin'
import type * as api from '../src/syncapi'
import { addPerson, pairDevice, request, type Client } from './helpers'
import { addLimits, addPlanInterval, addRequests, addSnapshots } from './seed-capacity'

const password = 'test-admin-password'
const base = 'https://scx.example'

class Browser {
  private jar = new Map<string, { path: string; value: string }>()

  async send(method: string, path: string, init: { form?: Record<string, string | string[]>; headers?: Record<string, string> } = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    const cookies = [...this.jar.entries()].filter(([, c]) => path.startsWith(c.path)).map(([k, c]) => `${k.split('\0')[0]}=${c.value}`)
    if (cookies.length) headers.set('Cookie', cookies.join('; '))
    let body: string | undefined
    if (init.form) {
      const form = new URLSearchParams()
      for (const [k, v] of Object.entries(init.form)) for (const one of [v].flat()) form.append(k, one)
      body = form.toString()
      headers.set('Content-Type', 'application/x-www-form-urlencoded')
    }
    const resp = await (exports as unknown as { default: Fetcher }).default.fetch(new Request(base + path, { method, headers, body, redirect: 'manual' }))
    for (const c of resp.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split('; ')
      const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]
      const cookiePath = attrs.find((a) => a.startsWith('Path='))?.slice(5) ?? '/'
      const key = `${name}\0${cookiePath}`
      if (attrs.includes('Max-Age=0')) this.jar.delete(key)
      else this.jar.set(key, { path: cookiePath, value })
    }
    return resp
  }

  async get(path: string): Promise<{ status: number; body: string; location: string }> {
    const resp = await this.send('GET', path)
    return { status: resp.status, body: await resp.text(), location: resp.headers.get('Location') ?? '' }
  }

  // post submits a form the way a same-origin browser page does.
  async post(path: string, form: Record<string, string | string[]> = {}): Promise<{ status: number; body: string; location: string }> {
    const resp = await this.send('POST', path, { form, headers: { Origin: base, 'Sec-Fetch-Site': 'same-origin' } })
    return { status: resp.status, body: await resp.text(), location: resp.headers.get('Location') ?? '' }
  }

  async login(): Promise<this> {
    const res = await this.post('/admin/login', { password })
    expect(res.status).toBe(303)
    return this
  }
}

async function rows<T>(sql: string, ...params: unknown[]): Promise<T[]> {
  return (await env.DB.prepare(sql).bind(...params).all<T>()).results
}

// addAccount signs a member's device in to an account, as a sync's
// observation would: the account with the member on it, and the sign-in.
async function addAccount(deviceID: string, personID: string, provider: string, hint: string): Promise<string> {
  const id = crypto.randomUUID()
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO accounts (id, provider, ref_hash, hint, label, plan_type, created_at) VALUES (?1, ?2, ?1, ?3, ?3, '', ?4)`).bind(id, provider, hint, now),
    env.DB.prepare(`INSERT INTO memberships (account_id, person_id, created_at) VALUES (?1, ?2, ?3)`).bind(id, personID, now),
    env.DB.prepare(`INSERT INTO observations (device_id, account_id, observed_at, source) VALUES (?1, ?2, ?3, '')`).bind(deviceID, id, now - 60_000),
  ])
  return id
}

// seedUsage pairs alice's laptop, signs it in to a Claude account and
// records two requests on it: one to the quota's own model and one to a
// third-party model through OpenCodex, each 1,000 input, 3,000 cached and
// 500 output tokens, and a 5-hour reading of 40%.
async function seedUsage() {
  const alice = await addPerson('alice')
  const device = await pairDevice(alice, 'alice-laptop')
  const now = Date.now()
  await env.DB.prepare(`UPDATE devices SET last_seen_at = ?1 WHERE id = ?2`).bind(now, device.deviceID).run()
  const accountID = await addAccount(device.deviceID, alice.id, 'anthropic', 'al***@example.com')
  const event = (key: string, model: string, gateway: string, thirdParty: boolean) =>
    env.DB.prepare(
      `INSERT INTO usage_events (dedupe_key, account_id, person_id, device_id, product, originator, session_id, model, occurred_at,
         input, cached_input, cache_write, output, reasoning_output, received_at, third_party, gateway)
       VALUES (?1, ?2, ?3, ?4, 'claude-code', '', 's', ?5, ?6, 1000, 3000, 0, 500, 0, ?6, ?7, ?8)`,
    ).bind(key, accountID, alice.id, device.deviceID, model, now - 600_000, thirdParty ? 1 : 0, gateway)
  await env.DB.batch([event('e1', 'claude-opus-5-5', '', false), event('e2', 'ocx-claude-native--gpt-6-sol', 'opencodex', true)])
  await addSnapshots(accountID, device, [{ at: now - 60_000, source: 'claude-oauth-usage', key: 'five_hour', used: 40, resets: now + 2 * 3600_000, minutes: 300 }])
  return { alice, device, accountID }
}

// seedMeasuredCapacity gives the seeded account a plan, two 5-hour windows
// with a reading each, and a weekly reading: enough to measure max 5x and
// derive the rest.
async function seedMeasuredCapacity(device: Client, accountID: string) {
  const now = Date.now()
  const hour = 3600_000
  await addPlanInterval(accountID, 'max 5x', now - 20 * 24 * hour)
  for (const i of [0, 1]) {
    const start = now - (6 * i + 8) * hour
    await addRequests(accountID, device, [{ key: `w${i}`, at: start + hour / 2, output: 2_000_000 }])
    await addSnapshots(accountID, device, [{ at: start + 2 * hour, source: 'claude-oauth-usage', key: 'five_hour', used: 20, resets: start + 5 * hour, minutes: 300 }])
  }
  await addSnapshots(accountID, device, [{ at: now - hour, source: 'claude-oauth-usage', key: 'weekly', used: 30, resets: now + 4 * 24 * hour, minutes: 10080 }])
}

// publish signs an admin in and publishes the dashboard, and returns a
// visitor's browser.
async function publish(admin: Browser): Promise<Browser> {
  await admin.login()
  await admin.post('/admin/settings', { public_dashboard: 'on' })
  return new Browser()
}

// expectAll expects page to hold each of want and none of unwanted.
function expectAll(name: string, page: string, want: string[], unwanted: string[] = []) {
  for (const w of want) expect([name, w, page.includes(w)]).toEqual([name, w, true])
  for (const u of unwanted) expect([name, u, page.includes(u)]).toEqual([name, u, false])
}

beforeEach(async () => {
  const tables = ['usage_events', 'limit_events', 'quota_snapshots', 'observations', 'plan_intervals', 'memberships', 'invites', 'devices', 'accounts', 'persons', 'settings']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`DELETE FROM ${t}`)))
  for (const c of Object.values(dashboardCache)) c.clear()
})

describe('console', () => {
  it('requires login', async () => {
    const b = new Browser()
    expect((await b.get('/admin/people')).status).toBe(303)
    const wrong = await b.post('/admin/login', { password: 'wrong password!' })
    expect(wrong.status).toBe(401)
    expect(wrong.body).toContain('Wrong password')
    const ok = await b.post('/admin/login', { password })
    expect([ok.status, ok.location]).toEqual([303, '/admin/'])
    expect((await b.get('/admin/people')).status).toBe(200)

    await b.post('/admin/logout')
    const after = await b.get('/admin/people')
    expect([after.status, after.location]).toEqual([303, '/admin/login'])
  })

  it('refuses a session cookie it did not sign or that has expired', async () => {
    const send = (cookie: string) =>
      (exports as unknown as { default: Fetcher }).default.fetch(new Request(base + '/admin/people', { headers: { Cookie: `sharecodex_admin=${cookie}` }, redirect: 'manual' }))
    const signed = async (expires: number) => {
      const payload = `${expires}.nonce`
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
      const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)))
      return `${payload}.${[...mac].map((x) => x.toString(16).padStart(2, '0')).join('')}`
    }
    expect((await send(await signed(Date.now() + 3600_000))).status).toBe(200)
    expect((await send(await signed(Date.now() - 1000))).status).toBe(303)
    expect((await send(`${Date.now() + 3600_000}.nonce.${'0'.repeat(64)}`)).status).toBe(303)
  })

  it('rejects cross-site forms', async () => {
    const b = await new Browser().login()
    const crossSite = await b.send('POST', '/admin/people', { form: { name: 'evil' }, headers: { 'Sec-Fetch-Site': 'cross-site' } })
    expect(crossSite.status).toBe(403)
    const otherOrigin = await b.send('POST', '/admin/people', { form: { name: 'evil' }, headers: { Origin: 'https://evil.example' } })
    expect(otherOrigin.status).toBe(403)
    expect(await rows('SELECT id FROM persons')).toHaveLength(0)
  })

  it('manages people, join links, shares and devices', async () => {
    const b = await new Browser().login()
    expect((await b.post('/admin/people', { name: 'alice' })).status).toBe(303)
    const dup = await b.post('/admin/people', { name: 'alice' })
    expect(dup.status).toBe(422)
    expect(dup.body).toContain('A member with this name already exists')
    const [alice] = await rows<{ id: string; admin: number }>(`SELECT id, admin FROM persons`)
    expect(alice.admin).toBe(1)

    const inv = await b.post(`/admin/people/${alice.id}/invite`)
    const link = inv.body.match(/value="(https:\/\/scx\.example\/join\/[a-z0-9]+)"/)
    expect(inv.status).toBe(200)
    expect(link).not.toBeNull()
    const paired = await request<{ device_id: string; token: string }>('POST', '/internal/api/v1/pair', {
      version: 2,
      code: link![1].split('/join/')[1],
      device_name: 'alice-laptop',
      platform: 'darwin',
    })
    expect(paired.status).toBe(200)

    const acct = await addAccount(paired.body.device_id, alice.id, 'openai', 'al***@example.com')
    await b.post('/admin/people', { name: 'bob' })
    const [bob] = await rows<{ id: string }>(`SELECT id FROM persons WHERE display_name = 'bob'`)

    expect((await b.post(`/admin/accounts/${acct}/label`, { label: 'Plus A' })).status).toBe(303)
    expect((await b.post(`/admin/accounts/${acct}/shares`, { [`weight.${alice.id}`]: '3', add_person: bob.id, add_weight: '1' })).status).toBe(303)
    expect((await b.post(`/admin/accounts/${acct}/shares`, { [`weight.${alice.id}`]: '-1' })).status).toBe(422)
    const weights = await rows<{ display_name: string; share_weight: number }>(
      `SELECT p.display_name, m.share_weight FROM memberships m JOIN persons p ON p.id = m.person_id ORDER BY p.display_name`,
    )
    expect(weights).toEqual([
      { display_name: 'alice', share_weight: 3 },
      { display_name: 'bob', share_weight: 1 },
    ])
    const page = (await b.get('/admin/accounts')).body
    expect(page).toContain('Plus A')
    expect(page).toContain('75%')

    expect((await b.post(`/admin/devices/${paired.body.device_id}/revoke`)).status).toBe(303)
    expect(await deviceByToken(env.DB, paired.body.token)).toBeNull()
    expect((await b.get('/admin/devices')).body).toContain('Revoked')
  })

  it('escapes what members and admins typed', async () => {
    const b = await new Browser().login()
    await b.post('/admin/people', { name: `<script>alert("x")</script>` })
    const page = (await b.get('/admin/people')).body
    expect(page).not.toContain('<script>alert')
    expect(page).toContain('&lt;script&gt;alert(&#34;x&#34;)&lt;/script&gt;')
    // A confirm() message is a JavaScript string inside the attribute.
    expect(page).toContain('onsubmit="return confirm(&#34;Delete this member? Their devices can no longer sync, and the usage they uploaded is deleted.&#34;)"')
  })

  it('refuses to serve with a short admin password or without a public URL', async () => {
    const url = new URL(base + '/admin/login')
    const short = await handle(new Request(url), { ...env, ADMIN_PASSWORD: 'short' }, url)
    expect(short?.status).toBe(500)
    expect(await short?.text()).toContain('ADMIN_PASSWORD must be at least 12 characters')
    const noURL = await handle(new Request(url), { ...env, PUBLIC_URL: '' }, url)
    expect(noURL?.status).toBe(500)
    // Paths the console does not serve are left to the Worker's 404.
    const other = new URL(base + '/nope')
    expect(await handle(new Request(other), env, other)).toBeNull()
  })

  it('switches language', async () => {
    const b = await new Browser().login()
    const en = (await b.get('/admin/people')).body
    expect(en).toContain('Add member')
    expect(en).toContain('lang="en"')

    const sw = await b.get('/lang/zh-TW?next=/admin/people')
    expect([sw.status, sw.location]).toEqual([303, '/admin/people'])
    const zh = (await b.get('/admin/people')).body
    expect(zh).toContain('新增成員')
    expect(zh).toContain('lang="zh-Hant-TW"')
    const invalid = await b.post('/admin/people', { name: '' })
    expect(invalid.status).toBe(422)
    expect(invalid.body).toContain('請輸入名稱')

    for (const next of ['https://evil.example/', '//evil.example/admin/', '/elsewhere']) {
      expect((await b.get('/lang/en?next=' + encodeURIComponent(next))).location).toBe('/admin/')
    }
    expect((await b.get('/lang/fr')).status).toBe(404)
  })

  it('shows devices online and members’ 30-day tokens', async () => {
    await seedUsage()
    const b = await new Browser().login()
    const devices = (await b.get('/admin/devices')).body
    expect(devices).toContain('Online')
    expect(devices).toContain('Claude · al***@example.com')
    // The third-party request is not in the totals.
    expect((await b.get('/admin/people')).body).toContain('4.5K')
  })

  it('deletes an account with its records, keeping its members', async () => {
    const { accountID } = await seedUsage()
    const b = await new Browser().login()
    await b.post(`/admin/accounts/${accountID}/plans`, { plan_type: 'pro', effective_at: '2026-09-01T00:00:00Z' })
    expect((await b.post(`/admin/accounts/${accountID}/delete`)).status).toBe(303)
    expect(await rows('SELECT id FROM accounts')).toHaveLength(0)
    expect(await rows('SELECT dedupe_key FROM usage_events')).toHaveLength(0)
    expect(await rows('SELECT id FROM plan_intervals')).toHaveLength(0)
    expect(await rows('SELECT id FROM persons')).toHaveLength(1)
  })

  it('deletes a member with their devices and usage, passing on the admin role', async () => {
    const { alice } = await seedUsage()
    await env.DB.prepare(
      `INSERT INTO limit_events (dedupe_key, account_id, person_id, device_id, provider, occurred_at, observed_at, kind, received_at)
       SELECT 'hit', account_id, person_id, device_id, 'anthropic', 1, 1, '5h', 1 FROM usage_events LIMIT 1`,
    ).run()
    const bob = await addPerson('bob')
    const carol = await addPerson('carol')
    const b = await new Browser().login()

    expect((await b.post(`/admin/people/${alice.id}/delete`)).status).toBe(303)
    expect((await rows<{ id: string }>('SELECT id FROM persons')).map((p) => p.id).sort()).toEqual([bob.id, carol.id].sort())
    expect(await rows('SELECT id FROM devices')).toHaveLength(0)
    expect(await rows('SELECT dedupe_key FROM usage_events')).toHaveLength(0)
    expect(await rows<{ id: string }>('SELECT id FROM persons WHERE admin')).toEqual([{ id: bob.id }])
    expect((await b.post(`/admin/people/${alice.id}/delete`)).status).toBe(303)
  })

  it('saves the order accounts were arranged in', async () => {
    const { alice, device, accountID: claude } = await seedUsage()
    const codex = await addAccount(device.deviceID, alice.id, 'openai', 'co***@example.com')
    const b = await new Browser().login()
    expect((await b.post('/admin/accounts/order', { id: [codex, 'gone', claude, codex] })).status).toBe(303)
    expect(await rows('SELECT id, position FROM accounts ORDER BY position')).toEqual([
      { id: codex, position: 0 },
      { id: claude, position: 1 },
    ])
    const page = (await b.get('/admin/accounts')).body
    expect(page.indexOf('co***@example.com')).toBeLessThan(page.indexOf('al***@example.com'))
  })

  it('serves the dashboard manifest and its icons', async () => {
    const b = new Browser()
    const resp = await b.send('GET', '/manifest.webmanifest')
    expect(resp.headers.get('Content-Type')).toBe('application/manifest+json')
    const m = await resp.json<{ name: string; start_url: string; display: string; icons: { src: string; sizes: string }[] }>()
    expect([m.name, m.start_url, m.display]).toEqual(['ShareCodex', '/dashboard', 'standalone'])
    for (const icon of m.icons) {
      const r = await b.send('GET', icon.src)
      expect([icon.src, r.status, r.headers.get('Content-Type')]).toEqual([icon.src, 200, 'image/png'])
      expect(new Uint8Array(await r.arrayBuffer()).slice(1, 4)).toEqual(new TextEncoder().encode('PNG'))
    }
    expect(new Set(m.icons.map((i) => i.sizes))).toEqual(new Set(['192x192', '512x512']))
    expect((await b.get('/icons/../admin.go')).status).not.toBe(200)
    expect((await b.get('/icons/admin.go')).status).toBe(404)
  })

  it('publishes the dashboard from settings', async () => {
    const b = new Browser()
    expect((await b.get('/')).location).toBe('/admin/')
    await b.login()
    expect((await b.post('/admin/settings', { public_dashboard: 'on' })).status).toBe(303)
    const page = (await b.get('/admin/settings')).body
    expect(page).toContain('https://scx.example/dashboard')
    expect(page).toContain('Published')
    expect((await new Browser().get('/')).location).toBe('/dashboard')
    await b.post('/admin/settings', {})
    expect((await new Browser().get('/')).location).toBe('/admin/')
  })

  it('answers unknown paths and methods', async () => {
    const b = await new Browser().login()
    expect((await new Browser().get('/admin/usage')).status).toBe(303)
    expect((await b.get('/admin/people/x/invite')).status).toBe(405)
    expect((await b.get('/admin/nope')).status).toBe(404)
  })
})

describe('plan history', () => {
  // The form's times name instants with an offset, the browser's own; the
  // server's zone has no say in them.
  it('honours the submitted offset', async () => {
    const { accountID } = await seedUsage()
    const b = await new Browser().login()
    const saved = await b.post(`/admin/accounts/${accountID}/plans`, {
      plan_type: 'max 5x',
      precision: 'confirmed',
      effective_at: '2026-09-30T01:10:00+08:00',
      ended_at: '2026-09-30T23:29:00+08:00',
    })
    expect([saved.status, saved.location]).toEqual([303, `/admin/accounts/${accountID}/plans`])
    expect(await rows('SELECT effective_at, ended_at, source FROM plan_intervals')).toEqual([
      { effective_at: Date.UTC(2026, 8, 29, 17, 10), ended_at: Date.UTC(2026, 8, 30, 15, 29), source: 'admin' },
    ])
    const page = (await b.get(`/admin/accounts/${accountID}/plans`)).body
    expect(page).toContain('<select name="plan_type"')
    expect(page).toContain('data-instant="effective_at"')
  })

  // A form that cannot be saved comes back with why, not a silent redirect.
  it('shows why a form was refused', async () => {
    const { accountID } = await seedUsage()
    const b = await new Browser().login()
    const path = `/admin/accounts/${accountID}/plans`
    const save = (form: Record<string, string>) => b.post(path, { ...form, precision: 'confirmed' })
    expect((await save({ plan_type: 'pro', effective_at: '2026-09-01T00:00:00Z', ended_at: '2026-10-01T00:00:00Z' })).status).toBe(303)
    const tests: [string, Record<string, string>, string][] = [
      ['overlap', { plan_type: 'max 5x', effective_at: '2026-09-15T00:00:00Z' }, 'This interval overlaps an existing one'],
      ['no offset', { plan_type: 'max 5x', effective_at: '2026-10-02T01:10' }, 'Enter a valid time'],
      ['no time', { plan_type: 'max 5x' }, 'Enter a valid time'],
      ['bad end', { plan_type: 'max 5x', effective_at: '2026-10-02T00:00:00Z', ended_at: 'later' }, 'Enter a valid time'],
      ['end before start', { plan_type: 'max 5x', effective_at: '2026-10-02T00:00:00Z', ended_at: '2026-10-01T00:00:00Z' }, 'The end must be after the start'],
      ['no plan', { plan_type: ' ', effective_at: '2026-10-02T00:00:00Z' }, 'Enter a plan'],
    ]
    for (const [name, form, want] of tests) {
      const res = await save({ ...form, reason: 'kept ' + name })
      expect([name, res.status, res.body.includes(want), res.body.includes('kept ' + name)]).toEqual([name, 422, true, true])
    }
    expect(await rows('SELECT id FROM plan_intervals')).toHaveLength(1)
    expect((await b.post('/admin/accounts/nope/plans', { plan_type: 'pro', effective_at: '2026-10-02T00:00:00Z' })).status).toBe(404)
    expect((await b.get('/admin/accounts/nope/plans')).status).toBe(404)
  })

  it('lists the reason and translates the precision, and deletes an interval', async () => {
    const { accountID } = await seedUsage()
    const b = await new Browser().login()
    await b.post(`/admin/accounts/${accountID}/plans`, {
      plan_type: 'max 5x',
      precision: 'inferred',
      effective_at: '2026-09-01T00:00:00Z',
      reason: 'billing-dispute-7731',
    })
    expect((await b.get(`/admin/accounts/${accountID}/plans`)).body).toContain('billing-dispute-7731')
    await b.get('/lang/zh-TW?next=/admin/')
    expect((await b.get(`/admin/accounts/${accountID}/plans`)).body).toContain('推定')

    const [interval] = await rows<{ id: string }>('SELECT id FROM plan_intervals')
    expect((await b.post(`/admin/accounts/${accountID}/plans/${interval.id}/delete`)).status).toBe(303)
    expect(await rows('SELECT id FROM plan_intervals')).toHaveLength(0)
  })
})

describe('view helpers', () => {
  it('formats tokens and prices as the Go console does', () => {
    expect([950, 12_345, 4_500_000, 2_100_000_000].map(compactTokens)).toEqual(['950', '12.3K', '4.5M', '2.1B'])
    // An exact tie rounds to even, as strconv does.
    expect([formatFixed(12.25, 1), formatFixed(0.15, 1), formatFixed(1.125, 2), formatFixed(2.5, 0), formatFixed(99.995, 2)]).toEqual([
      '12.2',
      '0.1',
      '1.12',
      '2',
      '100.00',
    ])
    expect([usd(1.5), usd(1234567.8)]).toEqual(['US$1.50', 'US$1,234,568'])
  })

  it('lays out an account card', () => {
    const at = Date.UTC(2026, 9, 1, 12, 0)
    const mode = { lines: [{ path: 'M0,99L1000,3', slot: '1', dashed: false }], top: 4500, points: [{ x: 0, w: 100, mid: 60, at, rows: [{ tokens: '4.5K', name: 'claude-opus-5-5', via: '', slot: '1', dashed: false }] }] }
    const share = { person_id: 'p', name: '<b>alice</b>', is_you: false, share_weight: 1, allotted_percent: 100, used_percent: 40, requests: 1, models: [] }
    const card = accountCard(
      {
        provider: 'anthropic', label: 'Team', plan_type: 'max 5x', five_hour: 40, weekly: -1, hint: 'al***@example.com',
        active_users: [{ person_id: 'p', name: 'alice', is_you: false, devices: ['alice-laptop', 'alice-pc'] }],
        buckets: [{
          name: '5 hours', no_quota: false, expired: false, used_percent: 40, tone: '', resets_at: at, observed_at: at,
          members: [{ ...share, over: false, segments: [{ width: 40, slot: '1' }], devices: [{ name: 'alice-laptop', used_percent: 30 }, { name: 'alice-pc', used_percent: 10 }] }],
          unattributed: 0,
          models: [{ model: 'claude-opus-5-5', requests: 1, tokens: 4500, used_percent: 40, name: 'claude-opus-5-5', via: '', title: 'claude-opus-5-5', slot: '1', bar: 100 }],
          third_party: [{ model: 'gpt-6-sol', requests: 1, tokens: 4500, used_percent: 0, name: 'gpt-6-sol', via: 'OCX', title: 'gpt-6-sol', slot: '1', bar: 100 }],
          chart: { amount: mode, cumulative: mode, resets: [{ x: 5, at }], ticks: [at], tick_format: 'clock', time_format: 'clock', bars: '{"bins":60}' },
        }],
      },
      dictionaries.en,
      true,
    ).html
    for (const want of ['data-five-hour="40" data-weekly="-1"', 'title="alice-laptop, alice-pc"', '&lt;b&gt;alice&lt;/b&gt;', 'Third-party models', '<span class="via">OCX</span>',
      'class="tip flip" style="left:60.00%"', 'x1="50.0"', 'class="reset-label num right"', 'data-bars="{&#34;bins&#34;:60}"', '<time datetime="2026-10-01T12:00:00Z"']) {
      expect([want, card.includes(want)]).toEqual([want, true])
    }
  })

  it('has the same keys in every language', () => {
    const en = dictionaries[DEFAULT_LANG]
    for (const [lang, dict] of Object.entries(dictionaries)) {
      for (const key of Object.keys(en)) expect([lang, key, !!dict[key]]).toEqual([lang, key, true])
      for (const key of Object.keys(dict)) expect([lang, key, key in en]).toEqual([lang, key, true])
    }
  })
})

describe('overview and usage', () => {
  it('shows usage details in the console', async () => {
    await seedUsage()
    const b = await new Browser().login()
    expectAll('overview', (await b.get('/admin/')).body, ['al***@example.com', 'In use', 'alice-laptop', 'Third-party models', '<svg', '4.5K', '40%'])
    // One quota request: 1,000 input and 3,000 cached tokens, 500 output;
    // the third-party request is listed apart and not in the totals.
    expectAll('usage', (await b.get('/admin/usage?period=24h')).body, ['alice', 'Claude', '4.0K', '75%', '500', 'gpt-6-sol', 'OCX'])
  })

  it('hides an expired window’s estimates', async () => {
    const alice = await addPerson('alice')
    const device = await pairDevice(alice, 'alice-laptop')
    const accountID = await addAccount(device.deviceID, alice.id, 'anthropic', 'al***@example.com')
    const resets = Date.now() - 60_000
    await addSnapshots(accountID, device, [{ at: resets - 3600_000, source: 'claude-statusline', key: 'five_hour', used: 80, resets, minutes: 300 }])
    const b = await new Browser().login()
    const page = await b.get('/admin/')
    expect(page.status).toBe(200)
    expectAll('overview', page.body, ['—'], ['80%', 'class="meter"', 'Estimated usage'])
  })

  // A member's usage page holds that member's requests alone, with their
  // devices named in the console and left out of the public dashboard.
  it('shows a member’s usage', async () => {
    const { alice, accountID } = await seedUsage()
    const bob = await pairDevice(await addPerson('bob'), 'bob-phone')
    await addRequests(accountID, bob, [{ key: 'b1', at: Date.now() - 600_000, model: 'claude-sonnet-5-5', input: 2000, output: 100 }])
    const member = '&member=' + alice.id
    // The pages link with the ampersand escaped.
    const linked = '&amp;member=' + alice.id

    const admin = await new Browser().login()
    expect((await admin.get('/admin/people')).body).toContain('/admin/usage?member=' + alice.id)
    expectAll('everyone', (await admin.get('/admin/usage?period=24h')).body, ['period=24h' + linked, 'claude-sonnet-5-5'])
    const page = await admin.get('/admin/usage?period=24h' + member)
    expect(page.status).toBe(200)
    expectAll('alice', page.body, ['alice', 'All members', 'alice-laptop', 'gpt-6-sol', 'OCX', '4.0K', 'period=7d' + linked], ['bob', 'bob-phone', 'claude-sonnet-5-5'])
    expect((await admin.get('/admin/usage?member=no-such-member')).status).toBe(404)

    const visitor = new Browser()
    expect((await visitor.get('/dashboard/usage?member=' + alice.id)).status).toBe(404)
    await admin.post('/admin/settings', { public_dashboard: 'on' })
    const pub = await visitor.get('/dashboard/usage?period=24h' + member)
    expect(pub.status).toBe(200)
    expectAll('public alice', pub.body, ['alice', 'All members', 'Account 1', 'gpt-6-sol', '4.0K'], ['al***@example.com', 'alice-laptop', 'bob', 'claude-sonnet-5-5'])
    expect((await visitor.get('/dashboard/usage?member=no-such-member')).status).toBe(404)
  })
})

describe('public dashboard', () => {
  it('is published from settings and hides what only the console shows', async () => {
    await seedUsage()
    const admin = new Browser()
    const visitor = new Browser()
    expect((await visitor.get('/dashboard')).status).toBe(404)

    await admin.login()
    const preview = await admin.get('/dashboard')
    expect([preview.status, preview.body.includes('Preview')]).toEqual([200, true])
    await admin.post('/admin/settings', { public_dashboard: 'on' })

    const page = await visitor.get('/dashboard')
    expect(page.status).toBe(200)
    expectAll('dashboard', page.body, ['alice', 'Account 1', '40%', 'claude-opus-5-5', 'gpt-6-sol', 'OCX', '<svg', 'href="/dashboard/usage"', 'rel="manifest" href="/manifest.webmanifest"'], [
      'al***@example.com',
      'alice-laptop',
      'Sign out',
    ])
    // The usage report covers the period asked for, without email addresses,
    // and nothing on it leads into /admin.
    const usage = await visitor.get('/dashboard/usage?period=24h')
    expect(usage.status).toBe(200)
    expectAll('usage', usage.body, ['4.5K', 'Account 1'], ['al***@example.com', 'href="/admin'])

    await admin.post('/admin/settings', {})
    for (const path of ['/dashboard', '/dashboard/usage']) expect([path, (await visitor.get(path)).status]).toEqual([path, 404])
  })

  // A later reading can report the account under another masked identifier
  // than the one its label was first taken from; the label is still the
  // masked email.
  it('hides a masked label after the hint changes', async () => {
    const { accountID } = await seedUsage()
    await env.DB.prepare(`UPDATE accounts SET hint = 'or***' WHERE id = ?1`).bind(accountID).run()
    const visitor = await publish(new Browser())
    for (const path of ['/dashboard', '/dashboard/usage']) {
      const page = await visitor.get(path)
      expect([path, page.status]).toEqual([path, 200])
      expectAll(path, page.body, ['Account 1'], ['al***@example.com'])
    }
  })
})

describe('capacity', () => {
  it('is translated, and is a 404 for an unknown account', async () => {
    const { accountID } = await seedUsage()
    const b = await new Browser().login()
    const page = await b.get(`/admin/accounts/${accountID}/capacity?period=7d`)
    expect(page.status).toBe(200)
    expectAll('en', page.body, ['Calibration', 'Shared Max 5x', 'Insufficient data', 'Recorded demand stops where'])
    await b.get('/lang/zh-TW?next=/admin/')
    expectAll('zh-TW', (await b.get(`/admin/accounts/${accountID}/capacity`)).body, ['校準', '共用 Max 5x', '資料不足'])
    expect((await b.get('/admin/accounts/nope/capacity')).status).toBe(404)
  })

  // The page lays out every figure of a report that has samples, replays
  // and a week.
  it('shows measured plans', async () => {
    const { device, accountID } = await seedUsage()
    await seedMeasuredCapacity(device, accountID)
    const b = await new Browser().login()
    const page = await b.get(`/admin/accounts/${accountID}/capacity?period=24h`)
    expect(page.status).toBe(200)
    expectAll('capacity', page.body, ['Measured', 'Derived', 'Reached 100%', 'Recorded demand stops where', 'Peak'])
    expect(page.body.trim().endsWith('</html>')).toBe(true)
  })

  // Each scenario's prediction is drawn for 5 hours and for a week, on the
  // console and the dashboard alike: a line for the shared limit, one for
  // each member of the separate ones, the readings as dots and the logged
  // limits as marks, without the sessions or requests behind them.
  it('draws the predicted use', async () => {
    const { device, accountID } = await seedUsage()
    await seedMeasuredCapacity(device, accountID)
    await addLimits(accountID, device, [{ key: 'hit', at: Date.now() - 9 * 3600_000, kind: '5h', evidence: 'five_hour' }])
    const admin = new Browser()
    const visitor = await publish(admin)
    const count = (page: string, s: string) => page.split(s).length - 1
    for (const [name, b, path] of [
      ['console', admin, `/admin/accounts/${accountID}/capacity?period=24h`],
      ['dashboard', visitor, '/dashboard/capacity?period=24h'],
    ] as const) {
      const page = await b.get(path)
      expect([name, page.status]).toEqual([name, 200])
      // Three scenarios, the separate one with alice alone, give a line each
      // for 5 hours; a week is measured for max 5x only, never derived.
      expect([name, count(page.body, '<path class="line '), count(page.body, '<path class="dots"'), count(page.body, '<line class="limit"')]).toEqual([name, 5, 3, 3])
      expectAll(name, page.body, ['class="tips series"', 'class="hit"'], ['secret-session', 'secret-request'])
    }
  })

  // Logged limits are listed for members and the public, by code, without
  // the session or request they came from.
  it('lists logged limits', async () => {
    const { device, accountID } = await seedUsage()
    const now = Date.now()
    await addLimits(accountID, device, [
      { key: 'a', at: now - 3600_000, kind: '5h', evidence: 'five_hour' },
      { key: 'b', at: now - 2 * 3600_000, kind: 'provider429', evidence: 'gateway' },
    ])
    const admin = new Browser()
    const visitor = await publish(admin)
    for (const [name, b, path] of [
      ['console', admin, `/admin/accounts/${accountID}/capacity?period=24h`],
      ['dashboard', visitor, '/dashboard/capacity?period=24h'],
    ] as const) {
      const page = await b.get(path)
      expect([name, page.status]).toEqual([name, 200])
      expectAll(name, page.body, ['Logged limits', '5-hour limit', 'Gateway throttle'], ['secret-session', 'secret-request'])
    }
    await visitor.get('/lang/zh-TW?next=/dashboard')
    expectAll('zh-TW', (await visitor.get('/dashboard/capacity?period=24h')).body, ['已記錄上限', '5 小時上限', '閘道節流'])
  })

  // A custom range replaces the period on the console and on the dashboard;
  // the account links keep it, and a range that cannot be read falls back
  // to the period with the reason.
  it('honours a custom range', async () => {
    const { accountID } = await seedUsage()
    const admin = new Browser()
    const visitor = await publish(admin)
    const now = Date.now() - (Date.now() % 1000)
    const rfc = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')
    const [from, to] = [rfc(now - 72 * 3600_000), rfc(now - 48 * 3600_000)]
    const range = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`

    const page = (await admin.get(`/admin/accounts/${accountID}/capacity?period=24h&${range}`)).body
    expectAll('console', page, ['class="range active"', `data-utc="${from}"`], ['class="active">24 hours'])
    const pub = (await visitor.get('/dashboard/capacity?' + range)).body
    // The dashboard builds a custom range to the minute.
    const minute = (s: string) => s.slice(0, 17).replaceAll(':', '%3a') + '00Z'
    expectAll('dashboard', pub, ['class="range active"', `account=${accountID}&amp;from=${minute(from)}&amp;to=${minute(to)}`])

    for (const [b, path] of [
      [admin, `/admin/accounts/${accountID}/capacity`],
      [visitor, '/dashboard/capacity'],
    ] as const) {
      const res = await b.get(`${path}?period=24h&from=yesterday&to=${encodeURIComponent(to)}`)
      expect([path, res.status]).toEqual([path, 200])
      expectAll(path, res.body, ['Enter a valid range'], ['class="range active"'])
    }
  })

  it('is published with the dashboard', async () => {
    const { accountID } = await seedUsage()
    const admin = new Browser()
    const visitor = new Browser()
    expect((await visitor.get('/dashboard/capacity')).status).toBe(404)
    await admin.login()
    const preview = await admin.get('/dashboard/capacity')
    expect([preview.status, preview.body.includes('Preview')]).toEqual([200, true])
    await admin.post('/admin/settings', { public_dashboard: 'on' })

    const page = await visitor.get('/dashboard/capacity?period=24h')
    expect(page.status).toBe(200)
    expectAll(
      'capacity',
      page.body,
      ['href="/dashboard/capacity" class="active"', 'Account 1', `account=${accountID}&amp;period=30d"`, `account=${accountID}&amp;period=24h" class="active"`],
      ['href="/admin'],
    )
    expect((await visitor.get('/dashboard')).body).toContain('href="/dashboard/capacity"')
    expect((await visitor.get('/dashboard/capacity?account=nope')).status).toBe(404)
    await admin.post('/admin/settings', {})
    expect((await visitor.get('/dashboard/capacity')).status).toBe(404)
  })

  // Without an account the page opens on the first Claude account of the
  // public order; a period switch keeps the account.
  it('opens on the first Claude account', async () => {
    const { alice, accountID: claude } = await seedUsage()
    const pc = await pairDevice(alice, 'alice-pc', 'windows')
    const codex = await addAccount(pc.deviceID, alice.id, 'openai', 'co***@example.com')
    await store.setAccountOrder(env.DB, [codex, claude])
    const visitor = await publish(new Browser())

    expect((await visitor.get('/dashboard/capacity')).body).toMatch(new RegExp(`account=${claude}&amp;period=\\w+" class="active">Account 2<`))
    const page = (await visitor.get(`/dashboard/capacity?account=${codex}&period=30d`)).body
    expectAll('codex', page, ['Only Claude plans are modelled', `account=${codex}&amp;period=30d" class="active"`, `account=${codex}&amp;period=7d"`, `account=${claude}&amp;period=30d"`])
  })

  // The dashboard names the account as the overview does and leaves out the
  // reason an admin gave a plan; the console keeps both.
  it('hides on the dashboard what only the console shows', async () => {
    const { accountID } = await seedUsage()
    const saved = await store.savePlanInterval(env.DB, {
      id: '', account_id: accountID, plan_type: 'max 5x', precision: 'inferred', effective_at: Date.now() - 48 * 3600_000,
      reason: 'billing-dispute-7731', source: 'admin',
    })
    expect(saved).toBe('saved')
    const admin = new Browser()
    const visitor = await publish(admin)
    // The second request is served from the cache.
    for (const i of [1, 2]) {
      const page = await visitor.get(`/dashboard/capacity?account=${accountID}`)
      expect([i, page.status]).toEqual([i, 200])
      expectAll(`request ${i}`, page.body, ['max 5x', 'Inferred'], ['billing-dispute-7731', 'al***@example.com', 'alice-laptop'])
    }
    expectAll('console', (await admin.get(`/admin/accounts/${accountID}/capacity`)).body, ['al***@example.com', 'Inferred'])
  })

  // Anyone can vary a custom range without end, so only the presets are
  // cached.
  it('caches only the presets on the dashboard', async () => {
    const { accountID } = await seedUsage()
    const visitor = await publish(new Browser())
    expect((await visitor.get(`/dashboard/capacity?account=${accountID}&period=7d`)).status).toBe(200)
    expect(dashboardCache.capacity.size).toBe(1)
    const now = Date.now()
    for (const i of [0, 1, 2]) {
      const from = new Date(now - (48 + i) * 3600_000).toISOString()
      const to = new Date(now - 24 * 3600_000).toISOString()
      expect((await visitor.get(`/dashboard/capacity?account=${accountID}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).status).toBe(200)
    }
    expect(dashboardCache.capacity.size).toBe(1)
  })

  // The report is shared through the cache, so redacting it must leave the
  // cached copy as it was.
  it('redacts a copy of the cached report', () => {
    const cached = { account_label: 'al***@example.com', plans: [{ plan_type: 'max 5x', reason: 'private', source: 'admin' }] } as unknown as api.CapacityReport
    const got = publicCapacity(cached, 'Account 1')
    expect([got.account_label, got.plans[0].reason, got.plans[0].source]).toEqual(['Account 1', '', ''])
    expect([cached.account_label, cached.plans[0].reason, cached.plans[0].source]).toEqual(['al***@example.com', 'private', 'admin'])
  })
})

describe('account views', () => {
  it('names models and buckets', () => {
    const tests: [string, string, string, string][] = [
      ['claude-opus-5-5', '', 'claude-opus-5-5', ''],
      ['ocx-claude-native--gpt-6-sol', '', 'gpt-6-sol', 'OCX'],
      ['native/gpt-6-luna', 'opencodex', 'gpt-6-luna', 'OCX'],
      ['qwen4', 'ollama', 'qwen4', 'Ollama'],
      ['native/gpt-6-luna', '', 'native/gpt-6-luna', ''],
    ]
    for (const [id, gateway, name, via] of tests) expect([id, ...modelName(id, gateway).slice(0, 2)]).toEqual([id, name, via])
    const en = dictionaries[DEFAULT_LANG]
    expect([bucketName('weekly_fable', 10080, en), bucketName('five_hour_gemini', 300, en), bucketName('other', 120, en)]).toEqual([
      'Weekly · Fable',
      '5 hours · Gemini',
      '2 hours',
    ])
    expect([0.000123456, 1.5, 1234, 0.25, 99.96].map((v) => formatG(v, 3))).toEqual(['0.000123', '1.5', '1.23e+03', '0.25', '100'])
  })

  // The chart stops at now and draws the quota's models before third-party
  // ones in their legends' order. Amounts are each span's tokens; running
  // totals start again at a reset.
  it('draws a chart in two modes', () => {
    const start = Date.UTC(2026, 9, 1, 7, 0)
    const minute = 60_000
    const point = (bin: number, model: string, tokens: number, third = false): api.TimelinePoint => ({
      bin, person_id: 'p', model, tokens, ...(third && { third_party: true, gateway: 'opencodex' }),
    })
    const tl: api.Timeline = {
      start: new Date(start).toISOString(), bin_minutes: 1, bins: 300, resets: [new Date(start + 100 * minute).toISOString()],
      points: [
        point(10, 'ocx-claude-native--gpt-6-sol', 7, true), point(10, 'sonnet', 50), point(20, 'opus', 100), point(21, 'opus', 20),
        point(150, 'opus', 30), point(290, 'opus', 999), // after now
      ],
    }
    const c = newChart(tl, [modelKey('opus', ''), modelKey('sonnet', '')], [modelKey('ocx-claude-native--gpt-6-sol', 'opencodex')], start + 200 * minute)!
    for (const m of [c.amount, c.cumulative]) {
      // 300 one-minute bins in points of 5; the last holds now.
      expect(m.points).toHaveLength(41)
      expect(m.lines.map((l) => [l.slot, l.dashed])).toEqual([['1', false], ['2', false], ['1', true]])
    }
    // Opus used 120 in the span from 07:20, and 30 more after the reset,
    // where its running total started again.
    expect([c.amount.top, c.cumulative.top]).toEqual([200, 200])
    const p4 = c.amount.points[4]
    expect([p4.rows[0], p4.at, p4.until != null]).toEqual([{ tokens: '120', name: 'opus', via: '', slot: '1', dashed: false }, start + 20 * minute, true])
    expect(c.amount.points[40].rows).toEqual([])
    expect(c.cumulative.points[40].rows.map((r) => [r.tokens, r.name])).toEqual([['30', 'opus']])
    expect(c.cumulative.points[3].rows[1]).toEqual({ tokens: '7', name: 'gpt-6-sol', via: 'OCX', slot: '1', dashed: true })
    // The bars' data holds every model's tokens per bin up to now, for the
    // browser to group by its own hours.
    const bars = JSON.parse(c.bars)
    expect([bars.start, bars.bins, bars.last, bars.bin_ms, bars.days, bars.series.length]).toEqual(['2026-10-01T07:00:00Z', 300, 200, 60_000, false, 3])
    expect([bars.series[0].name, bars.series[0].per_bin[20], bars.series[0].per_bin.length, bars.series[2].dashed]).toEqual(['opus', 100, 201, true])
    expect(c.resets).toHaveLength(1)
    expect(c.resets[0].x).toBeCloseTo(33.33, 1)
  })

  // A window nobody used still gets its chart: the time axis, no lines and
  // no scale.
  it('draws a chart without usage', () => {
    const start = Date.UTC(2026, 9, 1, 7, 0)
    const c = newChart({ start: new Date(start).toISOString(), bin_minutes: 1, bins: 300, points: [], resets: [] }, [], [], start + 3600_000)!
    expect([c.amount.top, c.cumulative.top, c.amount.lines.length, c.ticks.length]).toEqual([0, 0, 0, 3])
    expect(JSON.parse(c.bars).series).toBeNull()
  })

  it('shows an account without a quota by its recent usage', () => {
    const now = Date.UTC(2026, 9, 1, 12, 0)
    const usage = {
      key: 'five_hour', used_percent: 0, window_minutes: 300, observed_at: new Date(0).toISOString(), reset: false, unattributed_percent: 0, members: [], third_party_models: [],
      models: [{ model: 'gemini-3-pro', requests: 2, tokens: 300, used_percent: 0 }, { model: 'gemini-3-flash', requests: 1, tokens: 100, used_percent: 0 }],
    }
    const o: api.Overview = { generated_at: new Date(now).toISOString(), accounts: [{ id: 'a', provider: 'google', label: '', plan_type: '', buckets: [], active_users: [], usage }] }
    const en = dictionaries[DEFAULT_LANG]
    const [view] = accountViews(o, new Map(), now, en)
    expect(view.buckets).toHaveLength(1)
    const b = view.buckets[0]
    expect([b.no_quota, b.name, b.models[0].bar, b.models[1].bar]).toEqual([true, en.noQuota, 75, 25])
  })
})
