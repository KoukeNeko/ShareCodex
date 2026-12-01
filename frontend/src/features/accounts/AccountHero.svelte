<script lang="ts">
  import Logo from '../../components/Logo.svelte'
  import QuotaBar, { type Segment } from '../../components/QuotaBar.svelte'
  import type { AccountOverview } from '../../lib/api'
  import { bucketName, clock, pace, percent, providerName } from '../../lib/format'
  import { t, tSplit } from '../../lib/i18n.svelte'
  import { expired, mainBucket, modelColors, modelKey, remaining, verdict, weeklyBucket } from '../../lib/quota'
  import { sortModels } from '../../lib/sort'

  // One account on the home tab: what is left of its main window, how the
  // models used it, and whether it lasts to the reset. onGrip, when given,
  // adds a handle to drag it into another order. A widget shows the same
  // with a larger figure and a close button.
  let { account, now, modelSort = '', onOpen, onGrip, onClose }: {
    account: AccountOverview
    now: Date
    modelSort?: string
    onOpen?: () => void
    onGrip?: (e: PointerEvent) => void
    onClose?: () => void
  } = $props()

  const widget = $derived(!!onClose)
  const main = $derived(mainBucket(account))
  const left = $derived(remaining(main, now))
  const v = $derived(verdict(main, now, true))
  // A card has room for one line, so it says how long until it runs out;
  // it says nothing when the window lasts, which its plain figure shows.
  const brief = $derived(widget ? null : verdict(main, now, false))
  const week = $derived(weeklyBucket(account))
  const weekLeft = $derived(week && week !== main ? remaining(week, now) : null)
  const elapsed = $derived(main && left !== null ? pace(main.used_percent, main.resets_at, main.window_minutes, now)?.elapsed ?? null : null)

  const segments = $derived.by((): Segment[] | null => {
    if (!main) return null
    const models = sortModels(main.models ?? [], modelSort)
    if (models.length === 0) return null
    const colors = modelColors(models)
    const shown: Segment[] = models.map((m) => ({
      value: m.used_percent,
      color: colors.get(modelKey(m.model, m.gateway)) ?? 'var(--model-other)',
      label: `${m.model} ${percent(m.used_percent)}`,
    }))
    const rest = main.used_percent - shown.reduce((sum, s) => sum + s.value, 0)
    if (rest >= 0.5) shown.push({ value: rest, color: 'var(--model-other)', label: `${t('unattributed')} ${percent(rest)}` })
    return shown
  })

  function key(e: KeyboardEvent) {
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      onOpen?.()
    }
  }
</script>

{#snippet body()}
  {#if widget}
    <div class="who">
      <b>{providerName(account.provider)}</b><span class="l">{account.label}</span>
      {#if account.plan_type}<span class="plan">{account.plan_type}</span>{/if}
      <button class="icon close" title={t('close')} aria-label={t('close')} onclick={onClose}>
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg>
      </button>
    </div>
    {#if main}
      <div class="fig num">
        <span class="big">{left === null ? '—' : Math.round(left)}{#if left !== null}<small>%</small>{/if}</span>
        <span class="side">
          <span>{bucketName(main.key, main.window_minutes)} {left === null ? t('reset') : t('remaining')}</span>
          {#if left !== null && main.resets_at}{@const [a, b] = tSplit('resetsAtClock', 'time')}<span>{a}<b>{clock(main.resets_at)}</b>{b}</span>{/if}
        </span>
      </div>
    {/if}
  {:else}
    <div class="head">
      {#if onGrip}
        <button class="grip" title={t('reorder')} aria-label={t('reorder')} onpointerdown={onGrip} onclick={(e) => e.stopPropagation()}>
          <svg width="8" height="14" viewBox="0 0 10 14" fill="currentColor"><circle cx="3" cy="3" r="1.2" /><circle cx="7" cy="3" r="1.2" /><circle cx="3" cy="7" r="1.2" /><circle cx="7" cy="7" r="1.2" /><circle cx="3" cy="11" r="1.2" /><circle cx="7" cy="11" r="1.2" /></svg>
        </button>
      {/if}
      <Logo kind={account.provider} size={26} />
      <span class="nm">
        <span class="who"><b>{providerName(account.provider)}</b><span class="l">{account.label}</span>
          {#if account.plan_type}<span class="plan">{account.plan_type}</span>{/if}</span>
        {#if main}
          <span class="sub num">{bucketName(main.key, main.window_minutes)} {left === null ? t('reset') : t('remaining')}{#if left !== null && main.resets_at}{@const [a, b] = tSplit('resetsAtClock', 'time')}{' · '}{a}<b>{clock(main.resets_at)}</b>{b}{/if}</span>
        {/if}
      </span>
      {#if main}<span class="pct num {v?.tone === 'ok' ? '' : v?.tone ?? ''}">{left === null ? '—' : percent(left)}</span>{/if}
    </div>
  {/if}
  {#if main}
    {#if left !== null}
      <QuotaBar value={main.used_percent} marker={elapsed} {segments} thin={widget} />
    {/if}
    {#if v && widget && v.tone !== 'ok'}
      <div class="verdict num {v.tone}">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8" cy="8" r="6.3" /><path d="M8 4.6v3.8l2.3 1.4" /></svg>
        {v.text}
      </div>
    {:else if brief && brief.tone !== 'ok' && !widget}
      <div class="line num {brief.tone}">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8" cy="8" r="6.3" /><path d="M8 4.6v3.8l2.3 1.4" /></svg>
        <span>{brief.text}</span>
      </div>
    {/if}
    {#if weekLeft !== null}
      <div class="wk num">
        <span class="muted">{t('weekly')}</span>
        <span class="track"><i style:width="{100 - weekLeft}%"></i></span>
        <span>{percent(weekLeft)} <span class="muted">{t('remaining')}</span></span>
      </div>
    {/if}
  {:else}
    <p class="muted">{t('noQuota')}</p>
  {/if}
{/snippet}

{#if onOpen}
  <div class="panel hero" class:widget role="button" tabindex="0" onclick={onOpen} onkeydown={key}>{@render body()}</div>
{:else}
  <section class="panel hero" class:widget>{@render body()}</section>
{/if}

<style>
  .hero { padding: 11px 14px 11px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 9px; text-align: left; }
  div.hero { cursor: pointer; }
  div.hero:hover { background: color-mix(in srgb, var(--surface) 92%, var(--text)); }
  .head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: center; }
  .head:has(.grip) { grid-template-columns: auto auto minmax(0, 1fr) auto; margin-left: -8px; }
  .grip { border: none; background: none; padding: 4px 0 4px 2px; margin-right: -4px; color: var(--faint); cursor: grab; touch-action: none; display: flex; }
  .grip:hover { color: var(--text); }
  .nm { display: grid; gap: 1px; min-width: 0; line-height: 1.3; }
  .who { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .who b { font-size: 13px; font-weight: 600; white-space: nowrap; }
  .l { color: var(--muted); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .head .l { flex: 0 1 auto; }
  .plan { font-size: 10px; font-weight: 600; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); border: 1px solid var(--line); border-radius: 5px; padding: 1px 6px; white-space: nowrap; }
  .sub { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub :global(b) { color: var(--text); font-weight: 500; }
  .pct { font: 600 24px/1 ui-rounded, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: -.02em; }
  .line { display: flex; gap: 6px; align-items: flex-start; font-size: 12px; color: var(--muted); }
  .line svg { flex: none; margin-top: 2px; }
  .line.warn, .pct.warn { color: var(--warn); }
  .line.danger, .pct.danger { color: var(--danger); }
  .line.warn, .line.danger { font-weight: 500; }
  .close { padding: 2px; --wails-draggable: no-drag; }
  .fig { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }
  .big { font: 600 52px/.85 ui-rounded, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: -.03em; }
  .big small { font-size: 22px; font-weight: 500; color: var(--muted); margin-left: 2px; letter-spacing: 0; }
  .side { text-align: right; display: grid; gap: 1px; font-size: 11.5px; color: var(--muted); }
  .side :global(b) { color: var(--text); font-weight: 500; }
  .wk { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: center; font-size: 12px; }
  .track { height: 5px; border-radius: 3px; background: var(--track); position: relative; overflow: hidden; }
  .track i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--model-3); }
  p { margin: 0; }
  /* A widget is its window: no panel of its own, and its header moves it. */
  .hero.widget { background: none; box-shadow: none; border-radius: 0; gap: 8px; padding: 12px 14px; }
  .widget .who { --wails-draggable: drag; }
  .widget .big { font-size: 30px; }
  .widget .big small { font-size: 15px; }
  .widget .wk { padding-top: 6px; border-top: 1px solid var(--line); font-size: 11.5px; }
</style>
