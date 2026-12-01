import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { iso } from '../src/core'
import type { InviteInfo, InviteResponse, Member, PairResponse } from '../src/syncapi'
import { addPerson, api, pair, pairDevice, request, type Client } from './helpers'

async function syncAccount(c: Client, ref: string) {
  const now = Math.floor(Date.now() / 1000) * 1000
  const res = await c.do('POST', `${api}/sync`, {
    version: 2,
    observations: [{ provider: 'anthropic', account_ref_hash: ref, hint: 'ma***', plan_type: '', observed_at: iso(now) }],
    events: [],
    snapshots: [{
      provider: 'anthropic', account_ref_hash: ref, source: 'claude-statusline', observed_at: iso(now),
      buckets: [{ key: 'five_hour', used_percent: 10, resets_at: iso(now + 3600_000), window_minutes: 300 }],
    }],
  })
  expect(res.status).toBe(200)
}

async function accountID(ref: string): Promise<string> {
  return (await env.DB.prepare(`SELECT id FROM accounts WHERE ref_hash = ?1`).bind(ref).first<{ id: string }>())!.id
}

async function weights(id: string): Promise<Record<string, number>> {
  const { results } = await env.DB.prepare(
    `SELECT p.display_name, m.share_weight FROM memberships m JOIN persons p ON p.id = m.person_id WHERE m.account_id = ?1`,
  )
    .bind(id)
    .all<{ display_name: string; share_weight: number }>()
  return Object.fromEntries(results.map((r) => [r.display_name, r.share_weight]))
}

describe('members', () => {
  it('lists members and devices, revokes devices and manages join links', async () => {
    const alicePerson = await addPerson('mdi-alice')
    const laptop = await pairDevice(alicePerson, 'mdi-alice-laptop', 'darwin')
    const desktop = await pairDevice(alicePerson, 'mdi-alice-desktop', 'windows')
    const bob = await pair('mdi-bob')

    const all = await bob.do<Member[]>('GET', `${api}/people`)
    expect(all.status).toBe(200)
    expect(all.body[0]).toMatchObject({ name: 'mdi-bob', is_you: true })
    expect(all.body[0].devices[0].current).toBe(true)
    const alice = all.body.find((m) => m.name === 'mdi-alice')!
    expect(alice.is_you).toBe(false)
    expect(alice.devices.map((d) => [d.name, d.platform])).toEqual([
      ['mdi-alice-laptop', 'darwin'],
      ['mdi-alice-desktop', 'windows'],
    ])
    expect(alice.devices[0].current).toBeUndefined()
    const [laptopID, desktopID] = alice.devices.map((d) => d.id)

    expect(await bob.do('POST', `${api}/devices/${desktopID}/revoke`)).toEqual({ status: 404, body: { error: 'device not found' } })
    expect(await laptop.do('POST', `${api}/devices/${laptopID}/revoke`)).toEqual({
      status: 400,
      body: { error: 'a device cannot revoke itself; leave the server instead' },
    })
    expect(await laptop.do('POST', `${api}/devices/${desktopID}/revoke`)).toEqual({ status: 200, body: {} })
    expect((await desktop.do('GET', `${api}/people`)).status).toBe(401)
    expect((await laptop.do('POST', `${api}/devices/${desktopID}/revoke`)).status).toBe(404)
    const after = await laptop.do<Member[]>('GET', `${api}/people`)
    expect(after.body[0].devices.map((d) => d.name)).toEqual(['mdi-alice-laptop'])

    const inv = await laptop.do<InviteResponse>('POST', `${api}/invite`)
    expect(inv.status).toBe(200)
    const invites = await laptop.do<InviteInfo[]>('GET', `${api}/invites/`)
    // The two links the test paired with, used, and the new one.
    const pending = invites.body.filter((i) => !i.used_at)
    expect(invites.body).toHaveLength(3)
    expect(pending).toHaveLength(1)
    expect(pending[0].created_at).toBeDefined()
    expect(invites.body.filter((i) => i.used_at).map((i) => i.device_name).sort()).toEqual(['mdi-alice-desktop', 'mdi-alice-laptop'])
    expect(await bob.do('DELETE', `${api}/invites/${pending[0].id}`)).toEqual({ status: 404, body: { error: 'invite not found' } })
    expect(await laptop.do('DELETE', `${api}/invites/${pending[0].id}`)).toEqual({ status: 200, body: {} })
    const paired = await request('POST', `${api}/pair`, { version: 2, code: inv.body.code, device_name: 'x', platform: 'darwin' })
    expect(paired.status).toBe(403)
  })

  it('lets a device invite another device of the same person', async () => {
    const alice = await addPerson('inv-alice')
    const mac = await pairDevice(alice, 'inv-mac')
    const inv = await mac.do<InviteResponse>('POST', `${api}/invite`)
    expect(inv.status).toBe(200)
    expect(inv.body.code).not.toBe('')
    const ttl = Date.parse(inv.body.expires_at) - Date.now()
    expect(ttl).toBeLessThanOrEqual(24 * 3600_000)
    expect(ttl).toBeGreaterThan(24 * 3600_000 - 60_000)

    const paired = await request<PairResponse>('POST', `${api}/pair`, { version: 2, code: inv.body.code, device_name: 'build-box', platform: 'linux' })
    expect(paired.status).toBe(200)
    expect(paired.body.person_id).toBe(alice.id)
    expect((await request('POST', `${api}/invite`)).status).toBe(401)
  })

  it('has one admin, who may revoke any device and hand the role on', async () => {
    const alice = await pair('adm-alice')
    const bobPerson = await addPerson('adm-bob')
    const bob = await pairDevice(bobPerson, 'adm-bob-laptop')
    const bobDesktop = await pairDevice(bobPerson, 'adm-bob-desktop', 'windows')
    // The file's earlier tests share the database and added the first
    // member, who holds the role; hand it to alice as if she were first.
    await env.DB.batch([
      env.DB.prepare(`UPDATE persons SET admin = 0 WHERE admin = 1`),
      env.DB.prepare(`UPDATE persons SET admin = 1 WHERE id = ?1`).bind(alice.personID),
    ])

    const admin = async (c: Client) => {
      const res = await c.do<Member[]>('GET', `${api}/people`)
      expect(res.status).toBe(200)
      return Object.fromEntries(res.body.map((m) => [m.name, m.admin ?? false]))
    }
    expect(await admin(bob)).toMatchObject({ 'adm-alice': true, 'adm-bob': false })

    expect(await bob.do('POST', `${api}/people/${bobPerson.id}/admin`)).toEqual({ status: 403, body: { error: 'only the admin can do this' } })
    const members = (await alice.do<Member[]>('GET', `${api}/people`)).body
    const desktopID = members.flatMap((m) => m.devices).find((d) => d.name === 'adm-bob-desktop')!.id
    expect((await alice.do('POST', `${api}/devices/${desktopID}/revoke`)).status).toBe(200)
    expect((await bobDesktop.do('GET', `${api}/people`)).status).toBe(401)

    expect(await alice.do('POST', `${api}/people/nobody/admin`)).toEqual({ status: 404, body: { error: 'member not found' } })
    expect(await admin(alice)).toMatchObject({ 'adm-alice': true })
    expect(await alice.do('POST', `${api}/people/${bobPerson.id}/admin`)).toEqual({ status: 200, body: {} })
    expect(await admin(alice)).toMatchObject({ 'adm-alice': false, 'adm-bob': true })
    expect((await alice.do('POST', `${api}/people/${alice.personID}/admin`)).status).toBe(403)
  })

  it('takes a member who leaves an account out of its allotment', async () => {
    const alice = await pair('leave-alice')
    const bob = await pair('leave-bob')
    for (const c of [alice, bob]) await syncAccount(c, 'leave-max')
    const id = await accountID('leave-max')

    expect(await bob.do('POST', `${api}/accounts/missing/leave`)).toEqual({ status: 404, body: { error: 'account "missing": not found' } })
    expect(await bob.do('POST', `${api}/accounts/${id}/leave`)).toEqual({ status: 200, body: {} })
    await syncAccount(bob, 'leave-max')
    expect(await weights(id)).toEqual({ 'leave-alice': 1, 'leave-bob': 0 })
  })

  it('lets a member join an account they left, but not one an admin removed them from', async () => {
    const alice = await pair('rejoin-alice')
    const bob = await pair('rejoin-bob')
    for (const c of [alice, bob]) await syncAccount(c, 'rejoin-max')
    const id = await accountID('rejoin-max')

    const notLeft = { status: 404, body: { error: 'account not left by this member' } }
    expect(await bob.do('POST', `${api}/accounts/${id}/join`)).toEqual(notLeft)
    expect((await bob.do('POST', `${api}/accounts/${id}/leave`)).status).toBe(200)
    expect(await bob.do('POST', `${api}/accounts/${id}/join`)).toEqual({ status: 200, body: {} })
    expect(await weights(id)).toEqual({ 'rejoin-alice': 1, 'rejoin-bob': 1 })

    // An admin's removal is not the member's to undo.
    await env.DB.prepare(`UPDATE memberships SET share_weight = 0, left_at = NULL WHERE account_id = ?1 AND person_id = ?2`)
      .bind(id, bob.personID)
      .run()
    expect(await bob.do('POST', `${api}/accounts/${id}/join`)).toEqual(notLeft)
  })
})
