<script lang="ts">
  import Logo from '../../components/Logo.svelte'
  import { Desktop, errorMessage, type State } from '../../lib/api'
  import { providerName } from '../../lib/format'
  import { locales, t } from '../../lib/i18n.svelte'

  let { app, onPeople, onInvites, onUpdate }: {
    app: State
    onPeople: () => void
    onInvites: () => void
    onUpdate: () => void
  } = $props()

  let busy = $state(false)
  let error = $state('')
  let confirmingLeave = $state(false)
  // A sign-in waits on the browser, so it does not hold up the other controls.
  let signingIn = $state(false)
  let resyncing = $state(false)
  // The account whose leaving is being confirmed.
  let leavingAccount = $state('')

  // The remaining share that notifies a window is low; 0 is off.
  const lowThresholds = [0, 10, 15, 20, 25, 30]

  function resync() {
    resyncing = true
    run(() => Desktop.Resync()).finally(() => (resyncing = false))
  }

  async function signIn() {
    signingIn = true
    error = ''
    try {
      await Desktop.SignInClaude()
    } catch (err) {
      error = errorMessage(err)
    } finally {
      signingIn = false
    }
  }

  async function run(action: () => Promise<void>) {
    busy = true
    error = ''
    try {
      await action()
    } catch (err) {
      error = errorMessage(err)
    } finally {
      busy = false
    }
  }

  const notify = (low: number, reset: boolean, syncing: boolean) => run(() => Desktop.SetNotifications(low, reset, syncing))
</script>

{#if error}<p class="error">{error}</p>{/if}

<div class="sec"><span>{t('general')}</span></div>
<section class="panel rows">
  <label class="r">
    <span class="k">{t('language')}</span>
    <select value={app.language || 'en'} disabled={busy} onchange={(e) => run(() => Desktop.SetLanguage(e.currentTarget.value))}>
      {#each locales as l (l.id)}<option value={l.id}>{l.label}</option>{/each}
    </select>
  </label>
  <label class="r">
    <span class="k">{t('launchAtLogin')}</span>
    <input type="checkbox" checked={app.launch_at_login} disabled={busy} onchange={(e) => run(() => Desktop.SetLaunchAtLogin(e.currentTarget.checked))} />
  </label>
  <label class="r">
    <span class="k">{t('accountOrder')}</span>
    <select value={app.account_sort ?? ''} disabled={busy} onchange={(e) => run(() => Desktop.SetAccountSort(e.currentTarget.value))}>
      <option value="">{t('sortDefault')}</option>
      <option value="five_hour">{t('sortFiveHour')}</option>
      <option value="weekly">{t('sortWeekly')}</option>
      <option value="custom">{t('sortCustom')}</option>
    </select>
  </label>
  <label class="r">
    <span class="k">{t('modelOrder')}</span>
    <select value={app.model_sort ?? ''} disabled={busy} onchange={(e) => run(() => Desktop.SetModelSort(e.currentTarget.value))}>
      <option value="">{t('sortDefault')}</option>
      <option value="tokens">{t('sortTokens')}</option>
    </select>
  </label>
  <label class="r">
    <span class="k">{t('fineChart')}</span>
    <input type="checkbox" checked={app.fine_chart} disabled={busy} onchange={(e) => run(() => Desktop.SetFineChart(e.currentTarget.checked))} />
  </label>
</section>

<div class="sec"><span>{t('notifications')}</span></div>
<section class="panel rows">
  <label class="r">
    <span class="k">{t('notifyLow')}</span>
    <select value={app.notify_low} disabled={busy} onchange={(e) => notify(Number(e.currentTarget.value), app.notify_reset, app.notify_sync)}>
      {#each lowThresholds as n (n)}<option value={n}>{n === 0 ? t('off') : t('percentLeft', { percent: n })}</option>{/each}
    </select>
  </label>
  <label class="r">
    <span class="k">{t('notifyReset')}</span>
    <input type="checkbox" checked={app.notify_reset} disabled={busy} onchange={(e) => notify(app.notify_low, e.currentTarget.checked, app.notify_sync)} />
  </label>
  <label class="r">
    <span class="k">{t('notifySync')}</span>
    <input type="checkbox" checked={app.notify_sync} disabled={busy} onchange={(e) => notify(app.notify_low, app.notify_reset, e.currentTarget.checked)} />
  </label>
</section>

<div class="sec"><span>{t('claudeQuota')}</span></div>
<section class="panel rows">
  {#each app.claude_logins ?? [] as login (login.hint)}
    <div class="r">
      <Logo kind="anthropic" size={22} />
      <span class="k">{login.hint}<small>{login.plan_type}</small></span>
      <button class="link danger" onclick={() => run(() => Desktop.SignOutClaude(login.hint))} disabled={busy}>{t('signOut')}</button>
    </div>
  {/each}
  <button class="r add" onclick={signIn} disabled={signingIn}>{signingIn ? t('signingIn') : t('addClaudeAccount')}</button>
  <div class="r">
    <span class="k">{t('statusLineCapture')}<small>{t('statusLineSource')}</small></span>
    {#if app.status_line_installed}
      <button onclick={() => run(() => Desktop.RestoreStatusLine())} disabled={busy}>{t('turnOff')}</button>
    {:else}
      <button class="primary" onclick={() => run(() => Desktop.InstallStatusLine())} disabled={busy}>{t('turnOn')}</button>
    {/if}
  </div>
</section>

<div class="sec"><span>{t('server')}</span>{#if app.paired}<span class="url">{app.server_url.replace(/^https?:\/\//, '')}</span>{/if}</div>
<section class="panel rows">
  {#if app.paired}
    <div class="r"><span class="k">{app.person_name}<small>{app.device_name}</small></span></div>
    <button class="r" onclick={onPeople}><span class="k">{t('membersAndDevices')}</span><span class="chev">›</span></button>
    <button class="r" onclick={onInvites}><span class="k">{t('addDevice')}</span><span class="chev">›</span></button>
  {:else}
    <div class="r"><span class="k muted">{t('notJoined')}</span></div>
  {/if}
</section>

{#if app.paired && ((app.overview?.accounts ?? []).length > 0 || (app.overview?.left_accounts ?? []).length > 0)}
  <div class="sec"><span>{t('accounts')}</span></div>
  <section class="panel rows">
    {#each app.overview?.accounts ?? [] as a (a.id)}
      {#if leavingAccount === a.id}
        <div class="r confirm">
          <span class="k"><b>{t('leaveAccountConfirm')}</b><small>{t('leaveAccountBody')}</small></span>
          <span class="actions">
            <button onclick={() => (leavingAccount = '')} disabled={busy}>{t('cancel')}</button>
            <button class="danger" onclick={() => run(async () => { await Desktop.LeaveAccount(a.id); leavingAccount = '' })} disabled={busy}>{t('leave')}</button>
          </span>
        </div>
      {:else}
        <div class="r">
          <Logo kind={a.provider} size={22} />
          <span class="k">{providerName(a.provider)} <span class="muted">{a.label}</span></span>
          <button class="link danger" onclick={() => (leavingAccount = a.id)} disabled={busy}>{t('leave')}</button>
        </div>
      {/if}
    {/each}
    {#each app.overview?.left_accounts ?? [] as a (a.id)}
      <div class="r">
        <Logo kind={a.provider} size={22} />
        <span class="k muted">{providerName(a.provider)} {a.label}</span>
        <button class="link" onclick={() => run(() => Desktop.JoinAccount(a.id))} disabled={busy}>{t('join')}</button>
      </div>
    {/each}
  </section>
{/if}

<div class="sec"><span>{t('data')}</span></div>
<section class="panel rows">
  {#if app.paired}
    <div class="r">
      <span class="k">{t('resync')}<small>{t('resyncBody')}</small></span>
      <button onclick={resync} disabled={busy}>{resyncing ? t('resyncing') : t('resync')}</button>
    </div>
  {/if}
  <div class="r">
    <span class="k">{t('versionLabel')}</span>
    <span class="v num">{app.version}</span>
    {#if app.update}<button class="primary" onclick={onUpdate}>{t('updateTo', { version: app.update.version })}</button>{/if}
  </div>
</section>

<section class="panel rows">
  {#if app.paired}
    {#if confirmingLeave}
      <div class="r confirm">
        <span class="k"><b>{t('leaveConfirm')}</b><small>{t('leaveBody')}</small></span>
        <span class="actions">
          <button onclick={() => (confirmingLeave = false)} disabled={busy}>{t('cancel')}</button>
          <button class="danger" onclick={() => run(async () => { await Desktop.Leave(); confirmingLeave = false })} disabled={busy}>{t('leave')}</button>
        </span>
      </div>
    {:else}
      <button class="r danger-text" onclick={() => (confirmingLeave = true)}>{t('leaveServer')}</button>
    {/if}
  {/if}
  <button class="r" onclick={() => Desktop.Quit()}>{t('quit')}</button>
</section>

<style>
  p { margin: 0; }
  .r select { max-width: 150px; }
  .r.add { color: var(--accent); }
  .r.danger-text { color: var(--danger); }
  .url { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .confirm { flex-wrap: wrap; }
  .actions { display: flex; gap: 6px; margin-left: auto; }
</style>
