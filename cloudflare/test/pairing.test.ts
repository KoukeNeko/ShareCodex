import { describe, expect, it } from 'vitest'
import { addPerson, api, createInvite, pair, request } from './helpers'

describe('pairing', () => {
  it('trades a join code for a device token once', async () => {
    const alice = await addPerson('alice')
    const code = await createInvite(alice.id)
    const req = { version: 2, code, device_name: 'alice-laptop', platform: 'darwin' }
    const first = await request<{ person_id: string; person_name: string; token: string }>('POST', `${api}/pair`, req)
    expect(first.status).toBe(200)
    expect(first.body.person_id).toBe(alice.id)
    expect(first.body.person_name).toBe('alice')
    expect(first.body.token).toMatch(/^[a-z2-7]{32}$/)
    expect((await request('POST', `${api}/pair`, req)).status).toBe(403)
  })

  it('refuses an expired code and an old protocol', async () => {
    const bob = await addPerson('bob')
    const expired = await createInvite(bob.id, -1000)
    expect((await request('POST', `${api}/pair`, { version: 2, code: expired, device_name: 'x', platform: 'linux' })).status).toBe(403)
    expect((await request('POST', `${api}/pair`, { version: 9, code: 'c', device_name: 'x' })).status).toBe(426)
    expect((await request('POST', `${api}/pair`, { version: 2, code: '', device_name: 'x' })).status).toBe(400)
  })

  it('requires a live device token', async () => {
    expect((await request('GET', `${api}/overview`)).status).toBe(401)
    expect((await request('GET', `${api}/overview`, undefined, 'nope')).status).toBe(401)
    const c = await pair('carol')
    expect((await c.do('GET', `${api}/overview`)).status).not.toBe(401)
  })

  it('answers a join link opened in a browser', async () => {
    const res = await request<string>('GET', '/join/abc')
    expect(res.status).toBe(200)
    expect(res.body).toContain('sharecodex join')
  })
})
