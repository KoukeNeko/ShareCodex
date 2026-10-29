<script lang="ts">
  import { Desktop, errorMessage, type Invite, type State } from '../../lib/api'
  import { dateTime, providerName } from '../../lib/format'
  import { locales, t } from '../../lib/i18n.svelte'

  let { app }: { app: State } = $props()

  let busy = $state(false)
  let error = $state('')
  let confirmingLeave = $state(false)
  let invite = $state<Invite | null>(null)
  // A sign-in waits on the browser, so it does not hold up the other controls.
  let signingIn = $state(false)

  let resyncing = $state(false)
  // The account whose leaving is being confirmed.
  let leavingAccount = $state('')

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
</script>

<div class="settings">
  {#if error}<p class="error">{error}</p>{/if}

  <section>
    <h2>{t('server')}</h2>
    {#if app.paired}
      <dl>
        <dt>{t('member')}</dt><dd>{app.person_name}</dd>
        <dt>{t('device')}</dt><dd>{app.device_name}</dd>
        <dt>{t('address')}</dt><dd class="url">{app.server_url}</dd>
      </dl>
      {#if invite}
        <div class="invite">
          <input type="text" readonly value={invite.link} onfocus={(e) => e.currentTarget.select()} />
          <p class="muted">{t('inviteNote', { time: dateTime(invite.expires_at) })}</p>
        </div>
      {/if}
      {#if confirmingLeave}
        <div class="confirm">
          <p><strong>{t('leaveConfirm')}</strong><br /><span class="muted">{t('leaveBody')}</span></p>
          <div class="actions">
            <button onclick={() => (confirmingLeave = false)} disabled={busy}>{t('cancel')}</button>
            <button class="danger" onclick={() => run(async () => { await Desktop.Leave(); confirmingLeave = false })} disabled={busy}>{t('leave')}</button>
          </div>
        </div>
      {:else}
        <div class="buttons">
          <button onclick={() => run(async () => { invite = await Desktop.CreateInvite() })} disabled={busy}>{t('addDevice')}</button>
          <button onclick={resync} disabled={busy}>{resyncing ? t('resyncing') : t('resync')}</button>
          <button class="danger" onclick={() => (confirmingLeave = true)}>{t('leaveServer')}</button>
        </div>
      {/if}
    {:else}
      <p class="muted">{t('notJoined')}</p>
    {/if}
  </section>

  {#if app.paired && ((app.overview?.accounts ?? []).length > 0 || (app.overview?.left_accounts ?? []).length > 0)}
    <section>
      <h2>{t('accounts')}</h2>
      {#each app.overview?.accounts ?? [] as a (a.id)}
        {#if leavingAccount === a.id}
          <div class="confirm">
            <p><strong>{t('leaveAccountConfirm')}</strong><br /><span class="muted">{t('leaveAccountBody')}</span></p>
            <div class="actions">
              <button onclick={() => (leavingAccount = '')} disabled={busy}>{t('cancel')}</button>
              <button class="danger" onclick={() => run(async () => { await Desktop.LeaveAccount(a.id); leavingAccount = '' })} disabled={busy}>{t('leave')}</button>
            </div>
          </div>
        {:else}
          <div class="row">
            <span class="account-name">{providerName(a.provider)} <span class="muted">{a.label}</span></span>
            <button onclick={() => (leavingAccount = a.id)} disabled={busy}>{t('leave')}</button>
          </div>
        {/if}
      {/each}
      {#each app.overview?.left_accounts ?? [] as a (a.id)}
        <div class="row">
          <span class="account-name muted">{providerName(a.provider)} {a.label}</span>
          <button onclick={() => run(() => Desktop.JoinAccount(a.id))} disabled={busy}>{t('join')}</button>
        </div>
      {/each}
    </section>
  {/if}

  <section>
    <h2>{t('claudeQuota')}</h2>
    <p class="muted">{t('claudeQuotaBody')}</p>
    {#each app.claude_logins ?? [] as login (login.hint)}
      <div class="row">
        <span>{login.hint} <span class="muted">{login.plan_type}</span></span>
        <button onclick={() => run(() => Desktop.SignOutClaude(login.hint))} disabled={busy}>{t('signOut')}</button>
      </div>
    {/each}
    <button onclick={signIn} disabled={signingIn}>{signingIn ? t('signingIn') : t('addClaudeAccount')}</button>
    <div class="row">
      <span>{t('statusLineCapture')}</span>
      {#if app.status_line_installed}
        <button onclick={() => run(() => Desktop.RestoreStatusLine())} disabled={busy}>{t('turnOff')}</button>
      {:else}
        <button class="primary" onclick={() => run(() => Desktop.InstallStatusLine())} disabled={busy}>{t('turnOn')}</button>
      {/if}
    </div>
  </section>

  <section>
    <h2>{t('general')}</h2>
    <label class="row">
      <span>{t('language')}</span>
      <select value={app.language || 'en'} disabled={busy}
        onchange={(e) => run(() => Desktop.SetLanguage(e.currentTarget.value))}>
        {#each locales as l (l.id)}<option value={l.id}>{l.label}</option>{/each}
      </select>
    </label>
    <label class="row">
      <span>{t('launchAtLogin')}</span>
      <input type="checkbox" checked={app.launch_at_login} disabled={busy}
        onchange={(e) => run(() => Desktop.SetLaunchAtLogin(e.currentTarget.checked))} />
    </label>
    <label class="row">
      <span>{t('accountOrder')}</span>
      <select value={app.account_sort ?? ''} disabled={busy}
        onchange={(e) => run(() => Desktop.SetAccountSort(e.currentTarget.value))}>
        <option value="">{t('sortDefault')}</option>
        <option value="five_hour">{t('sortFiveHour')}</option>
        <option value="weekly">{t('sortWeekly')}</option>
        <option value="custom">{t('sortCustom')}</option>
      </select>
    </label>
    <label class="row">
      <span>{t('modelOrder')}</span>
      <select value={app.model_sort ?? ''} disabled={busy}
        onchange={(e) => run(() => Desktop.SetModelSort(e.currentTarget.value))}>
        <option value="">{t('sortDefault')}</option>
        <option value="tokens">{t('sortTokens')}</option>
      </select>
    </label>
    <label class="row">
      <span>{t('fineChart')}</span>
      <input type="checkbox" checked={app.fine_chart} disabled={busy}
        onchange={(e) => run(() => Desktop.SetFineChart(e.currentTarget.checked))} />
    </label>
    <div class="row">
      <span class="muted">{t('version', { version: app.version })}</span>
      <button onclick={() => Desktop.Quit()}>{t('quit')}</button>
    </div>
  </section>
</div>

<style>
  .settings { display: grid; gap: 10px; }
  section {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 14px;
    display: grid;
    gap: 8px;
    justify-items: start;
  }
  h2 { margin: 0; font-size: 13px; font-weight: 600; }
  p { margin: 0; }
  dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; width: 100%; }
  dt { color: var(--muted); }
  dd { margin: 0; min-width: 0; }
  .url { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row { display: flex; justify-content: space-between; align-items: center; width: 100%; }
  .confirm { display: grid; gap: 8px; width: 100%; }
  .actions { display: flex; gap: 6px; justify-content: flex-end; }
  .buttons { display: flex; gap: 6px; }
  .invite { display: grid; gap: 4px; width: 100%; }
  .account-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
</style>
