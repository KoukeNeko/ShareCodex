// Seeds what a sync stores with direct SQL, so the report tests do not
// depend on the sync route. It keeps only what Ingest does to new records:
// an account per provider and ref hash (labelled by its first hint), the
// device's person made a member of it, and the records themselves.
import { env } from 'cloudflare:workers'
import { newID } from '../src/core'
import type * as api from '../src/syncapi'
import type { Client } from './helpers'

export type SeedEvent = Pick<api.Event, 'dedupe_key' | 'account_ref_hash' | 'provider' | 'model' | 'occurred_at'> & Partial<api.Event>

export interface SeedBatch {
  observations?: api.Observation[]
  events?: SeedEvent[]
  snapshots?: api.Snapshot[]
}

export async function seedSync(c: Client, batch: SeedBatch): Promise<void> {
  const db = env.DB
  const ensure = async (provider: string, ref: string, hint = '', plan = ''): Promise<string> => {
    const row = await db
      .prepare(
        `INSERT INTO accounts (id, provider, ref_hash, hint, label, plan_type, created_at) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6)
         ON CONFLICT (provider, ref_hash) DO UPDATE SET
           hint = coalesce(nullif(excluded.hint, ''), accounts.hint),
           label = CASE WHEN accounts.label = '' THEN excluded.label ELSE accounts.label END,
           plan_type = CASE WHEN excluded.plan_type = '' THEN accounts.plan_type ELSE excluded.plan_type END
         RETURNING id`,
      )
      .bind(newID(), provider, ref, hint, plan, Date.now())
      .first<{ id: string }>()
    await db
      .prepare(`INSERT INTO memberships (account_id, person_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING`)
      .bind(row!.id, c.personID, Date.now())
      .run()
    return row!.id
  }
  for (const o of batch.observations ?? []) {
    const id = await ensure(o.provider, o.account_ref_hash, o.hint, o.provider === 'anthropic' ? '' : o.plan_type)
    await db
      .prepare(`INSERT OR IGNORE INTO observations (device_id, account_id, source, observed_at) VALUES (?1, ?2, ?3, ?4)`)
      .bind(c.deviceID, id, o.source ?? '', Date.parse(o.observed_at))
      .run()
  }
  for (const e of batch.events ?? []) {
    const id = await ensure(e.provider, e.account_ref_hash)
    await db
      .prepare(
        `INSERT INTO usage_events (dedupe_key, account_id, person_id, device_id, product, originator, session_id, model, occurred_at,
           input, cached_input, cache_write, output, reasoning_output, received_at, third_party, gateway, speed)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`,
      )
      .bind(
        // Tests share one database; the device keeps their keys apart.
        `${c.deviceID}:${e.dedupe_key}`,
        id,
        c.personID,
        c.deviceID,
        e.product ?? '',
        e.originator ?? '',
        e.session_id ?? '',
        e.model,
        Date.parse(e.occurred_at),
        e.input ?? 0,
        e.cached_input ?? 0,
        e.cache_write ?? 0,
        e.output ?? 0,
        e.reasoning_output ?? 0,
        Date.now(),
        e.third_party ? 1 : 0,
        e.gateway ?? '',
        e.speed ?? '',
      )
      .run()
  }
  for (const s of batch.snapshots ?? []) {
    const id = await ensure(s.provider, s.account_ref_hash, s.account_hint ?? '', s.plan_type ?? '')
    await db
      .prepare(`INSERT INTO quota_snapshots (account_id, device_id, source, observed_at, buckets, plan_type) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
      .bind(id, c.deviceID, s.source, Date.parse(s.observed_at), JSON.stringify(s.buckets), s.plan_type ?? '')
      .run()
  }
}
