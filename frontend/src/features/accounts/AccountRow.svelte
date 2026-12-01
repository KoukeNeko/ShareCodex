<script lang="ts">
  import Logo from '../../components/Logo.svelte'
  import type { AccountOverview } from '../../lib/api'
  import { percent, providerName } from '../../lib/format'
  import { mainBucket, remaining, rowStatus } from '../../lib/quota'
  import { t } from '../../lib/i18n.svelte'

  // One account in a list: what is left of its main window and whether it
  // lasts. onGrip, when given, adds a handle to drag it into another order.
  let { account, now, onOpen, onGrip }: {
    account: Pick<AccountOverview, 'provider' | 'label' | 'buckets'>
    now: Date
    onOpen?: () => void
    onGrip?: (e: PointerEvent) => void
  } = $props()

  const left = $derived(remaining(mainBucket(account as AccountOverview), now))
  const status = $derived(rowStatus(account as AccountOverview, now))
</script>

{#snippet body()}
  <Logo kind={account.provider} />
  <span class="nm">
    <b>{providerName(account.provider)}{account.label ? ` · ${account.label}` : ''}</b>
    <span class={status.tone}>{(account.buckets ?? []).length === 0 ? t('noQuota') : status.text}</span>
  </span>
  <span class="pct num {status.tone}">{left === null ? '—' : percent(left)}</span>
{/snippet}

<div class="row">
  {#if onGrip}
    <button class="grip" title={t('reorder')} aria-label={t('reorder')} onpointerdown={onGrip}>
      <svg width="8" height="14" viewBox="0 0 10 14" fill="currentColor"><circle cx="3" cy="3" r="1.2" /><circle cx="7" cy="3" r="1.2" /><circle cx="3" cy="7" r="1.2" /><circle cx="7" cy="7" r="1.2" /><circle cx="3" cy="11" r="1.2" /><circle cx="7" cy="11" r="1.2" /></svg>
    </button>
  {/if}
  {#if onOpen}
    <button class="main" onclick={onOpen}>{@render body()}</button>
  {:else}
    <div class="main">{@render body()}</div>
  {/if}
</div>

<style>
  .row { display: flex; align-items: center; }
  .row + :global(.row) { border-top: 1px solid var(--line); }
  .grip { flex: none; border: none; background: none; padding: 0 0 0 8px; margin-right: -6px; color: var(--faint); cursor: grab; touch-action: none; display: flex; }
  .grip:hover { color: var(--text); }
  .main { flex: 1; min-width: 0; display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 9px 14px; border: none; border-radius: 0; background: none; text-align: left; font: inherit; color: inherit; }
  button.main:hover:not(:disabled) { background: var(--track); }
  .nm { display: grid; line-height: 1.3; min-width: 0; }
  .nm b { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nm span { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pct { font-weight: 600; font-size: 14px; }
  .warn { color: var(--warn) !important; }
  .danger { color: var(--danger) !important; }
</style>
