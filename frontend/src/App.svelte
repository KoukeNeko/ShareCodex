<script lang="ts">
  import { onMount } from 'svelte'
  import { flip } from 'svelte/animate'
  import { Events } from '@wailsio/runtime'
  import AccountDetail from './features/accounts/AccountDetail.svelte'
  import AccountHero from './features/accounts/AccountHero.svelte'
  import AccountRecords from './features/accounts/AccountRecords.svelte'
  import AccountRow from './features/accounts/AccountRow.svelte'
  import CapacityAnalysis from './features/overview/CapacityAnalysis.svelte'
  import Issues from './features/overview/Issues.svelte'
  import JoinForm from './features/overview/JoinForm.svelte'
  import Onboarding from './features/overview/Onboarding.svelte'
  import Invites from './features/settings/Invites.svelte'
  import People from './features/settings/People.svelte'
  import Settings from './features/settings/Settings.svelte'
  import UsageReport from './features/usage/UsageReport.svelte'
  import { Desktop, errorMessage, type LimitHit, type State } from './lib/api'
  import { clock, providerName, tokens, totalTokens, usd } from './lib/format'
  import { renderShareImage } from './lib/share'
  import { sortAccounts } from './lib/sort'
  import { setLocale, t } from './lib/i18n.svelte'

  // The two tabs, and the pages opened over them, last on top.
  type Page =
    | { kind: 'account'; id: string }
    | { kind: 'records'; id: string; bucket: number; hits: LimitHit[] | null }
    | { kind: 'capacity'; id: string }
    | { kind: 'member'; id: string; name: string }
    | { kind: 'settings' }
    | { kind: 'people' }
    | { kind: 'invites' }

  let app = $state<State | null>(null)
  let tab = $state<'accounts' | 'usage'>('accounts')
  let pages = $state<Page[]>([])
  const page = $derived(pages.at(-1))
  let loadError = $state('')
  let now = $state(new Date())
  let main: HTMLElement

  const open = (p: Page) => (pages = [...pages, p])
  const back = () => (pages = pages.slice(0, -1))

  const accounts = $derived(
    sortAccounts(app?.overview?.accounts ?? [], app?.account_sort ?? '', app?.account_order ?? [], now),
  )
  const accountOf = (id: string) => accounts.find((a) => a.id === id)

  function title(p: Page | undefined): string {
    if (!p) return tab === 'usage' ? t('myUsage') : t('accounts')
    switch (p.kind) {
      case 'account':
      case 'capacity': {
        const a = accountOf(p.id)
        const name = a ? [providerName(a.provider), a.label].filter(Boolean).join(' · ') : t('account')
        return p.kind === 'capacity' ? t('capacity') : name
      }
      case 'records': return t('modelsAndLimits')
      case 'member': return p.name
      case 'settings': return t('settings')
      case 'people': return t('membersAndDevices')
      case 'invites': return t('addDevice')
    }
  }
  // The page under the top one names the way back.
  const backLabel = $derived(pages.length > 1 ? title(pages[pages.length - 2]) : title(undefined))

  let sharing = $state(false)
  let shared = $state(false)
  async function share() {
    sharing = true
    try {
      const png = await renderShareImage(main, (n) => t('shareAccount', { n }))
      await Desktop.CopyImage(png)
      shared = true
      setTimeout(() => (shared = false), 1500)
    } catch (err) {
      showToast(t('copyImageFailed', { error: errorMessage(err) }))
    } finally {
      sharing = false
    }
  }

  // A short notice over the bottom of the popup.
  let toast = $state('')
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  function showToast(text: string) {
    toast = text
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => (toast = ''), 2500)
  }

  async function openDashboard() {
    if (!app?.overview?.dashboard_published) {
      showToast(t('dashboardNotPublished'))
      return
    }
    try {
      await Desktop.OpenDashboard()
    } catch (err) {
      showToast(t('openDashboardFailed', { error: errorMessage(err) }))
    }
  }

  // A copy a package manager installed is updated with it; the release page
  // says how.
  let updating = $state(false)
  async function update() {
    updating = true
    try {
      if (await Desktop.CanInstallUpdate()) await Desktop.InstallUpdate()
      else await Desktop.OpenReleasePage()
    } catch (err) {
      showToast(t('updateFailed', { error: errorMessage(err) }))
    } finally {
      updating = false
    }
  }

  let pinError = $state('')
  async function togglePin(id: string) {
    pinError = ''
    try {
      await ((app?.pinned ?? []).includes(id) ? Desktop.UnpinAccount(id) : Desktop.PinAccount(id))
    } catch (err) {
      pinError = errorMessage(err)
    }
  }

  // While a row is dragged, the list follows dragOrder; dropping it saves
  // the order, which also switches the popup to it. The leading account is
  // the first of the order and is not dragged.
  let content: HTMLElement
  let dragging = $state<string | null>(null)
  let dragOrder = $state<string[] | null>(null)
  let orderError = $state('')
  const shown = $derived(
    dragOrder ? dragOrder.map((id) => accountOf(id)!).filter(Boolean) : accounts,
  )
  const hero = $derived(shown[0])
  const rest = $derived(shown.slice(1))

  function startDrag(e: PointerEvent, id: string) {
    e.preventDefault()
    const before = accounts.map((a) => a.id)
    dragOrder = before
    dragging = id
    const move = (ev: PointerEvent) => {
      // Near an edge, the list scrolls so a row can go past the view.
      const box = content.getBoundingClientRect()
      if (ev.clientY < box.top + 24) content.scrollTop -= 8
      else if (ev.clientY > box.bottom - 24) content.scrollTop += 8
      const next = [...content.querySelectorAll<HTMLElement>('[data-account]')].find((el) => {
        if (el.dataset.account === id) return false
        const r = el.getBoundingClientRect()
        return ev.clientY < r.top + r.height / 2
      })
      const order = dragOrder!.filter((x) => x !== id)
      order.splice(next ? order.indexOf(next.dataset.account!) : order.length, 0, id)
      if (order.join() !== dragOrder!.join()) dragOrder = order
    }
    const end = async () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      const order = dragOrder!
      dragging = null
      if (order.join() !== before.join()) {
        orderError = ''
        try {
          await Desktop.SetAccountOrder(order)
          // Shown at once, before the agent's state event arrives.
          if (app) app = { ...app, account_sort: 'custom', account_order: order }
        } catch (err) {
          orderError = errorMessage(err)
        }
      }
      dragOrder = null
    }
    // On the window, not the grip: reordering moves the row's element,
    // which releases any pointer capture the grip held.
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  $effect(() => setLocale(app?.language ?? 'en'))

  onMount(() => {
    Desktop.State()
      .then((s) => (app = s))
      .catch((err) => (loadError = errorMessage(err)))
    const off = Events.On('state', (ev: { data: State }) => (app = ev.data))
    // A notification about an account opens it.
    const offOpen = Events.On('open-account', (ev: { data: string }) => {
      tab = 'accounts'
      pages = [{ kind: 'account', id: ev.data }]
    })
    const timer = setInterval(() => (now = new Date()), 30_000)
    return () => {
      off()
      offOpen()
      clearInterval(timer)
    }
  })

  const icon = {
    globe: 'M1.8 8h12.4M8 1.8c1.7 1.8 2.5 3.9 2.5 6.2s-.8 4.4-2.5 6.2M8 1.8C6.3 3.6 5.5 5.7 5.5 8s.8 4.4 2.5 6.2',
    share: 'M8 10V1.8M5.2 4.4 8 1.6l2.8 2.8M5 7H3.5v7h9V7H11',
    check: 'M3 8.5 6.5 12 13 4.5',
    refresh: 'M12.76 5.75A5.5 5.5 0 1 1 8 3M6.5 1.2 8.3 3 6.5 4.8',
    gear: 'M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  }
</script>

{#snippet svg(d: string, circle = 0)}
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">{#if circle}<circle cx="8" cy="8" r={circle} />{/if}<path {d} /></svg>
{/snippet}

<main bind:this={main}>
  <header>
    {#if page}
      <button class="back" onclick={back}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3 5 8l5 5" /></svg>
        <span>{backLabel}</span>
      </button>
      <h1>{title(page)}</h1>
      <div class="tools end">
        {#if page.kind === 'account' && accountOf(page.id)}
          {@const pinned = (app?.pinned ?? []).includes(page.id)}
          <button class="icon" class:on={pinned} aria-pressed={pinned} title={pinned ? t('unpin') : t('pin')} aria-label={t('pin')} onclick={() => togglePin(page.id)}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M10.2 1.8l4 4-2.1 1.1-2.6 2.6.4 3.3-1.3 1.3-2.8-2.8L2.3 14.8l-1.1-1.1 3.5-3.5-2.8-2.8 1.3-1.3 3.3.4 2.6-2.6z" /></svg>
          </button>
        {/if}
      </div>
    {:else}
      {#if app?.paired}
        <div class="seg">
          <button aria-pressed={tab === 'accounts'} onclick={() => (tab = 'accounts')}>{t('accounts')}</button>
          <button aria-pressed={tab === 'usage'} onclick={() => (tab = 'usage')}>{t('myUsage')}</button>
        </div>
      {:else}
        <span class="brand">ShareCodex</span>
      {/if}
      <div class="tools">
        {#if app?.paired}
          <button class="icon" title={t('openDashboard')} aria-label={t('openDashboard')} onclick={openDashboard}>{@render svg(icon.globe, 6.2)}</button>
          <button class="icon" title={t('copyImage')} aria-label={t('copyImage')} disabled={sharing} onclick={share}>{@render svg(shared ? icon.check : icon.share)}</button>
          <button class="icon" title={t('refresh')} aria-label={t('refresh')} onclick={() => Desktop.Refresh()}>{@render svg(icon.refresh)}</button>
        {/if}
        <button class="icon" title={t('settings')} aria-label={t('settings')} onclick={() => open({ kind: 'settings' })}>{@render svg(icon.gear, 2.2)}</button>
      </div>
    {/if}
  </header>

  <div class="content" bind:this={content}>
    {#if loadError}
      <p class="error">{loadError}</p>
    {:else if !app}
      <section class="panel skel-hero" aria-busy="true">
        <span class="skel" style="width:120px;height:13px"></span>
        <span class="skel" style="width:110px;height:44px;border-radius:10px"></span>
        <span class="skel" style="height:8px"></span>
        <span class="skel" style="height:30px;border-radius:9px"></span>
      </section>
      <section class="panel skel-rows">
        {#each [0, 1] as i (i)}<span class="skel" style="height:28px"></span>{/each}
      </section>
    {:else if page?.kind === 'settings'}
      <Settings {app} onPeople={() => open({ kind: 'people' })} onInvites={() => open({ kind: 'invites' })} onUpdate={update} />
    {:else if page?.kind === 'people'}
      <People {now} />
    {:else if page?.kind === 'invites'}
      <Invites {now} />
    {:else if page?.kind === 'member'}
      <UsageReport personId={page.id} />
    {:else if page?.kind === 'capacity'}
      <CapacityAnalysis accountId={page.id} />
    {:else if page && (page.kind === 'account' || page.kind === 'records')}
      {@const a = accountOf(page.id)}
      {#if !a}
        <p class="muted">{t('accountGone')}</p>
      {:else if page.kind === 'account'}
        {#if pinError}<p class="error">{t('pinFailed', { error: pinError })}</p>{/if}
        <AccountDetail account={a} {now} fineChart={app.fine_chart} modelSort={app.model_sort}
          onMember={(id, name) => open({ kind: 'member', id, name })}
          onRecords={(bucket, hits) => open({ kind: 'records', id: a.id, bucket, hits })}
          onCapacity={() => open({ kind: 'capacity', id: a.id })} />
      {:else}
        <AccountRecords account={a} initial={page.bucket} hits={page.hits} modelSort={app.model_sort} />
      {/if}
    {:else}
      <Issues {app} {updating} onUpdate={update} />
      {#if !app.paired}
        <Onboarding {app} {now} />
      {:else if tab === 'usage'}
        <UsageReport personId={app.person_id} />
      {:else}
        {#if app.revoked}<JoinForm />{/if}
        {#if orderError}<p class="error">{t('saveOrderFailed', { error: orderError })}</p>{/if}
        {#if hero}
          <AccountHero account={hero} {now} others={accounts} modelSort={app.model_sort}
            onOpen={() => open({ kind: 'account', id: hero.id })}
            onOpenAccount={(id) => open({ kind: 'account', id })} />
          {#if rest.length > 0}
            <div class="sec"><span>{t('otherAccounts')}</span><span>{t('fiveHourLeft')}</span></div>
            <section class="panel list">
              {#each rest as a (a.id)}
                <div class="account" class:dragging={dragging === a.id} data-account={a.id} animate:flip={{ duration: 150 }}>
                  <AccountRow account={a} {now} onOpen={() => open({ kind: 'account', id: a.id })}
                    onGrip={rest.length > 1 ? (e) => startDrag(e, a.id) : undefined} />
                </div>
              {/each}
            </section>
          {/if}
        {:else}
          {#if (app.local ?? []).length > 0}
            <section class="panel list">
              {#each app.local ?? [] as a (a.provider + a.hint)}
                <AccountRow account={{ provider: a.provider, label: a.hint, buckets: a.buckets ?? [] }} {now} />
              {/each}
            </section>
          {:else}
            <p class="muted">{t('noQuota')}</p>
          {/if}
        {/if}
      {/if}
    {/if}
  </div>

  {#if toast}<div class="toast" role="status">{toast}</div>{/if}

  {#if app?.paired && !page && tab === 'accounts'}
    <footer class="num">
      <span>
        {#if app.overview?.you}
          {t('today')} <b>{tokens(totalTokens(app.overview.you.today))}</b> tokens · <b>{usd(app.overview.you.today.cost_usd)}</b>
        {/if}
      </span>
      {#if app.sync_error && !app.revoked}
        <span class="error">{app.last_sync_at ? t('lastSync', { time: clock(app.last_sync_at) }) : t('syncFailedTitle')}</span>
      {:else if app.last_sync_at}
        <span>{t('synced', { time: clock(app.last_sync_at) })}</span>
      {:else}
        <span>{t('syncing')}</span>
      {/if}
    </footer>
  {/if}
</main>

<style>
  main { height: 100%; display: flex; flex-direction: column; position: relative; }
  .toast {
    position: absolute;
    left: 50%;
    bottom: 44px;
    transform: translateX(-50%);
    max-width: calc(100% - 28px);
    padding: 7px 12px;
    border-radius: 8px;
    background: var(--text);
    color: var(--share-bg);
    font-size: 12px;
    box-shadow: 0 4px 16px rgb(0 0 0 / .2);
    pointer-events: none;
    z-index: 2;
  }
  header {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 8px;
    /* Fixed so switching pages does not move the content. */
    flex: none;
    height: 46px;
    padding: 0 12px 0 14px;
    --wails-draggable: drag;
  }
  header > .seg, header > .brand { justify-self: start; }
  header > .seg, .tools, .back { --wails-draggable: no-drag; }
  .brand { font-size: 13px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; }
  h1 { margin: 0; font-size: 13px; font-weight: 600; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tools { display: flex; gap: 2px; justify-self: end; grid-column: 3; }
  .tools.end { min-width: 52px; justify-content: flex-end; }
  .tools .icon { width: 26px; height: 26px; padding: 0; border-radius: 6px; }
  .tools .icon.on { color: var(--accent); }
  .back { display: flex; align-items: center; gap: 2px; max-width: 110px; margin-left: -4px; padding: 2px; border: none; background: none; color: var(--accent); font-weight: 500; }
  .back span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .content {
    flex: 1;
    overflow-y: auto;
    padding: 0 12px 12px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    /* Rows keep their content's height when the page outgrows the popup;
       auto rows would squash panels that clip their overflow. */
    grid-auto-rows: max-content;
    align-content: start;
    gap: 10px;
  }
  footer {
    flex: none;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 9px 16px;
    font-size: 11.5px;
    color: var(--muted);
  }
  footer b { color: var(--text); font-weight: 500; }
  footer .error { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  p { margin: 0; }
  .list { overflow: hidden; }
  .account.dragging { opacity: .85; background: var(--surface); box-shadow: 0 4px 16px rgb(0 0 0 / .18); }
  .skel { display: block; background: var(--track); border-radius: 6px; }
  .skel-hero { padding: 14px 16px 12px; display: grid; gap: 11px; }
  .skel-rows { padding: 9px 14px; display: grid; gap: 14px; }
</style>
