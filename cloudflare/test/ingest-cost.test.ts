import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import type { Device } from '../src/core'
import { ingest, type EventRecord, type SnapshotRecord } from '../src/storage/ingest'
import { addPerson, pairDevice } from './helpers'

// A batch must cost reads in proportion to itself, not to what the member
// already stored: D1 refuses a database that reads too much in a short
// window, which stalled a new member's first upload of their history.
it('reads in proportion to the batch, not to the stored rows', async () => {
  const person = await addPerson('cost')
  const client = await pairDevice(person, 'cost-laptop')
  const device: Device = { id: client.deviceID, person_id: person.id, name: 'cost-laptop', platform: 'darwin', person: { ...person, admin: false } as Device['person'] }
  const now = Date.now()
  const event = (key: string, gateway = ''): EventRecord => ({
    dedupe_key: key, account_ref_hash: 'cost-ref', previous_account_ref_hash: '', provider: 'anthropic', product: 'claude-code',
    originator: '', session_id: 's', model: 'claude-opus-5-5', occurred_at: now - 60_000, third_party: gateway !== '', gateway,
    request_id: '', parent_request_id: '', effort: '', speed: '', status: '', aggregated: false,
    input: 1, cached_input: 1, cache_write: 0, output: 1, reasoning_output: 0,
  })
  const snapshot = (at: number, previous = ''): SnapshotRecord => ({
    account_ref_hash: 'cost-ref', previous_account_ref_hash: previous, account_hint: '', plan_type: '', provider: 'anthropic',
    source: 'claude-oauth-usage', observed_at: at, buckets: [{ key: 'five_hour', used_percent: 10, resets_at: new Date(now).toISOString(), window_minutes: 300 }],
  })
  const empty = { observations: [], events: [], snapshots: [], limit_events: [] }
  const stored = 3000
  for (let i = 0; i < stored; i += 500) {
    const n = Math.min(500, stored - i)
    await ingest(env.DB, device, { ...empty, events: Array.from({ length: n }, (_, k) => event(`old-${i + k}`)), snapshots: Array.from({ length: n }, (_, k) => snapshot(now - (i + k + 1) * 1000)) })
  }

  let rowsRead = 0
  const counting = new Proxy(env.DB, {
    get(db, prop) {
      if (prop !== 'batch') return Reflect.get(db, prop).bind(db)
      return async (stmts: D1PreparedStatement[]) => {
        const results = await db.batch(stmts)
        for (const r of results) rowsRead += r.meta.rows_read ?? 0
        return results
      }
    },
  })
  const batch = 200
  await ingest(counting, device, {
    ...empty,
    events: Array.from({ length: batch }, (_, k) => event(`new-${k}`, 'opencodex')),
    snapshots: Array.from({ length: batch }, (_, k) => snapshot(now + k * 1000, 'old-ref')),
  })
  // A few lookups per record sent; scanning the stored rows for each record
  // read over a million here.
  expect(rowsRead).toBeGreaterThan(0)
  expect(rowsRead).toBeLessThan(20 * 2 * batch)
})
