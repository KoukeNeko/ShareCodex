<script lang="ts">
  import { Desktop, errorMessage, type Member } from '../../lib/api'
  import { ago, dateTime } from '../../lib/format'
  import { t } from '../../lib/i18n.svelte'

  // Everyone on the server with their devices. A member can revoke their
  // own other devices, such as a lost laptop, and the admin anyone's.
  let { now }: { now: Date } = $props()

  let members = $state<Member[] | null>(null)
  let open = $state('')
  let confirming = $state('')
  let busy = $state(false)
  let error = $state('')

  async function load() {
    try {
      const list = (await Desktop.Members()) ?? []
      members = list
      open ||= list.find((m) => m.is_you)?.id ?? ''
    } catch (err) {
      error = errorMessage(err)
    }
  }
  $effect(() => {
    load()
  })

  async function run(action: () => Promise<void>) {
    busy = true
    error = ''
    try {
      await action()
      confirming = ''
      await load()
    } catch (err) {
      error = errorMessage(err)
    } finally {
      busy = false
    }
  }

  const lastSeen = (m: Member) =>
    (m.devices ?? []).map((d) => d.last_seen_at ?? '').sort().at(-1) || null
  const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '?'
  const shown = $derived(members?.find((m) => m.id === open))
  const isAdmin = $derived(!!members?.find((m) => m.is_you)?.admin)
</script>

{#if error}<p class="error">{error}</p>{/if}

{#if !members}
  <section class="panel skel" aria-busy="true"></section>
{:else}
  <section class="panel rows num">
    {#each members as m (m.id)}
      <button class="r" aria-expanded={open === m.id} onclick={() => (open = m.id)}>
        <span class="av" class:you={m.is_you}>{m.is_you ? t('you') : initial(m.name)}</span>
        <span class="k"><span><b>{m.name}</b>{#if m.admin}<span class="role">{t('adminRole')}</span>{/if}</span><small>{(m.devices ?? []).map((d) => d.name).join(' · ')}</small></span>
        <span class="v">{ago(lastSeen(m), now)}</span>
      </button>
    {/each}
  </section>

  {#if shown}
    <div class="sec"><span>{shown.is_you ? t('yourDevices') : t('membersDevices', { name: shown.name })}</span></div>
    <section class="panel rows num">
      {#each shown.devices ?? [] as d (d.id)}
        <div class="r">
          <span class="k">{d.name}<small>{d.current ? t('thisDevice') : d.last_seen_at ? t('lastSync', { time: dateTime(d.last_seen_at) }) : t('neverSynced')}</small></span>
          {#if (shown.is_you || isAdmin) && !d.current}
            {#if confirming === d.id}
              <button class="link" disabled={busy} onclick={() => (confirming = '')}>{t('cancel')}</button>
              <button class="link danger" disabled={busy} onclick={() => run(() => Desktop.RevokeDevice(d.id))}>{t('revoke')}</button>
            {:else}
              <button class="link danger" onclick={() => (confirming = d.id)}>{t('revoke')}</button>
            {/if}
          {/if}
        </div>
      {:else}
        <p class="muted none">{t('none')}</p>
      {/each}
    </section>
    {#if confirming && confirming !== 'admin'}<p class="muted note">{t('revokeBody')}</p>{/if}

    {#if isAdmin && !shown.is_you}
      <section class="panel rows">
        <div class="r">
          <span class="k">{t('transferAdmin')}</span>
          {#if confirming === 'admin'}
            <button class="link" disabled={busy} onclick={() => (confirming = '')}>{t('cancel')}</button>
            <button class="link danger" disabled={busy} onclick={() => run(() => Desktop.TransferAdmin(shown.id))}>{t('transfer')}</button>
          {:else}
            <button class="link" onclick={() => (confirming = 'admin')}>{t('transfer')}</button>
          {/if}
        </div>
      </section>
      {#if confirming === 'admin'}<p class="muted note">{t('transferAdminBody', { name: shown.name })}</p>{/if}
    {/if}
  {/if}
{/if}

<style>
  p { margin: 0; }
  .skel { height: 120px; background: var(--track); }
  .av { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 10.5px; font-weight: 600; color: #fff; background: var(--model-2); flex: none; }
  .av.you { background: var(--accent); }
  .k b { font-weight: 600; }
  .role { margin-left: 6px; font-size: 10px; font-weight: 600; letter-spacing: .04em; color: var(--muted); border: 1px solid var(--line); border-radius: 5px; padding: 0 5px; vertical-align: 1px; }
  .k small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .r[aria-expanded="true"] { background: var(--track); }
  .none { padding: 8px 14px; }
  .note { font-size: 11.5px; padding: 0 4px; }
</style>
