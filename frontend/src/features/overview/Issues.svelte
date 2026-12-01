<script lang="ts">
  import { Desktop, errorMessage, type State } from '../../lib/api'
  import { providerName } from '../../lib/format'
  import { t } from '../../lib/i18n.svelte'

  // What needs attention, each with the action that fixes it.
  let { app, updating, onUpdate }: { app: State; updating: boolean; onUpdate: () => void } = $props()

  let error = $state('')
  let signingIn = $state(false)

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

  type Issue = { key: string; tone: 'danger' | 'warn' | 'accent'; icon: 'cloud' | 'bang' | 'down'; title: string; body: string; action?: { label: string; primary?: boolean; busy?: boolean; run: () => void } }

  const issues = $derived.by((): Issue[] => {
    const out: Issue[] = []
    if (app.revoked) out.push({ key: 'revoked', tone: 'danger', icon: 'bang', title: t('revokedTitle'), body: t('revokedBody') })
    else if (app.paired && app.sync_error) {
      const pending = app.pending_uploads > 0 ? ` · ${t('pending', { count: app.pending_uploads })}` : ''
      out.push({ key: 'sync', tone: 'danger', icon: 'cloud', title: t('syncFailedTitle'), body: app.sync_error + pending, action: { label: t('retry'), run: () => Desktop.Refresh() } })
    } else if (app.paired && app.overview_error) {
      out.push({ key: 'overview', tone: 'warn', icon: 'cloud', title: t('overviewFailedTitle'), body: app.overview_error, action: { label: t('retry'), run: () => Desktop.Refresh() } })
    }
    for (const p of app.providers ?? []) {
      if (p.status === 'not_pooled') {
        out.push({
          key: p.provider, tone: 'warn', icon: 'bang',
          title: t('notPooledTitle', { provider: providerName(p.provider) }), body: t('notPooledBody'),
          action: p.provider === 'anthropic' ? { label: signingIn ? t('signingIn') : t('signIn'), busy: signingIn, run: signIn } : undefined,
        })
      } else if (p.status === 'error') {
        out.push({ key: p.provider, tone: 'warn', icon: 'bang', title: providerName(p.provider), body: p.error ?? t('error') })
      }
    }
    if (app.update) {
      out.push({ key: 'update', tone: 'accent', icon: 'down', title: t('newVersion', { version: app.update.version }), body: '', action: { label: updating ? t('updating') : t('update'), primary: true, busy: updating, run: onUpdate } })
    }
    return out
  })
</script>

{#if issues.length > 0}
  <section class="panel">
    {#each issues as i (i.key)}
      <div class="issue">
        <span class="ii {i.tone}">
          {#if i.icon === 'cloud'}
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M4.5 12.5a3 3 0 0 1-.4-6 4 4 0 0 1 7.7 1A2.5 2.5 0 0 1 11.5 12.5z" /></svg>
          {:else if i.icon === 'down'}
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10" /></svg>
          {:else}
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 3.5v5.5M8 12v.2" /></svg>
          {/if}
        </span>
        <span class="t"><b>{i.title}</b>{#if i.body}<span>{i.body}</span>{/if}</span>
        {#if i.action}
          <button class:primary={i.action.primary} disabled={i.action.busy} onclick={i.action.run}>{i.action.label}</button>
        {/if}
      </div>
    {/each}
    {#if error}<p class="error">{error}</p>{/if}
  </section>
{/if}

<style>
  .issue { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 9px 12px; }
  .issue + .issue { border-top: 1px solid var(--line); }
  .ii { width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; color: #fff; }
  .ii.danger { background: var(--danger); }
  .ii.warn { background: var(--warn); }
  .ii.accent { background: var(--accent); }
  .t { display: grid; line-height: 1.3; min-width: 0; }
  .t b { font-weight: 600; font-size: 12px; }
  .t span { font-size: 11.5px; color: var(--muted); overflow-wrap: anywhere; }
  p { margin: 0; padding: 0 12px 9px; font-size: 11.5px; }
</style>
