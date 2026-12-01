<script lang="ts">
  import JoinForm from './JoinForm.svelte'
  import AccountRow from '../accounts/AccountRow.svelte'
  import type { ProviderState, State } from '../../lib/api'
  import { providerName } from '../../lib/format'
  import { t } from '../../lib/i18n.svelte'

  // Before joining: which tools this device signs in with, the server to
  // join, and this device's own quota meanwhile.
  let { app, now }: { app: State; now: Date } = $props()

  const found = $derived((app.providers ?? []).filter((p) => p.status !== 'not_installed'))

  function detail(p: ProviderState): string {
    if (p.status === 'ok') return [t('signedIn'), p.plan_type].filter(Boolean).join(' · ')
    if (p.status === 'not_pooled') return t('notPooled')
    return p.error ?? t('error')
  }
</script>

<section class="panel steps">
  {#each found as p (p.provider)}
    <div class="step">
      <span class="sn" class:done={p.status === 'ok'} class:warn={p.status !== 'ok'}>
        {#if p.status === 'ok'}<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 6.5 12 13 4.5" /></svg>{:else}!{/if}
      </span>
      <span class="nm"><b>{providerName(p.provider)}</b><span>{detail(p)}</span></span>
    </div>
  {/each}
  <div class="step">
    <span class="sn cur">{found.length + 1}</span>
    <span class="nm"><b>{t('joinServer')}</b><span>{t('joinServerStep')}</span></span>
  </div>
</section>

<JoinForm />

{#if (app.local ?? []).length > 0}
  <div class="sec"><span>{t('thisDeviceQuota')}</span></div>
  <section class="panel">
    {#each app.local ?? [] as a (a.provider + a.hint)}
      <AccountRow account={{ provider: a.provider, label: a.hint, buckets: a.buckets ?? [] }} {now} />
    {/each}
  </section>
{/if}

<style>
  .steps { display: grid; grid-template-columns: minmax(0, 1fr); }
  .step { display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 10px; align-items: center; padding: 9px 14px; }
  .step + .step { border-top: 1px solid var(--line); }
  .sn { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 600; background: var(--track); color: var(--muted); }
  .sn.done { background: var(--ok); color: #fff; }
  .sn.warn { background: var(--warn); color: #fff; }
  .sn.cur { background: var(--accent); color: #fff; }
  .nm { display: grid; line-height: 1.3; min-width: 0; }
  .nm b { font-weight: 600; }
  .nm span { font-size: 11.5px; color: var(--muted); }
</style>
