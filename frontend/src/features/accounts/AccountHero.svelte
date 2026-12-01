<script lang="ts">
  import Logo from '../../components/Logo.svelte'
  import QuotaBar, { type Segment } from '../../components/QuotaBar.svelte'
  import type { AccountOverview } from '../../lib/api'
  import { bucketName, clock, pace, percent, providerName } from '../../lib/format'
  import { t, tSplit } from '../../lib/i18n.svelte'
  import { expired, mainBucket, modelColors, modelKey, remaining, verdict, weeklyBucket } from '../../lib/quota'
  import { sortModels } from '../../lib/sort'

  // The account that leads the list: what is left of its main window, how
  // the models used it, and whether it lasts to the reset. When it does
  // not, another account of the same provider with more left is suggested.
  // A widget shows the same, smaller, with a close button in place of the
  // suggestion.
  let { account, now, others = [], modelSort = '', onOpen, onOpenAccount, onClose }: {
    account: AccountOverview
    now: Date
    others?: AccountOverview[]
    modelSort?: string
    onOpen?: () => void
    onOpenAccount?: (id: string) => void
    onClose?: () => void
  } = $props()

  const widget = $derived(!!onClose)
  const main = $derived(mainBucket(account))
  const left = $derived(remaining(main, now))
  const v = $derived(verdict(main, now, true))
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

  // The same provider's account with the most left, if it has more.
  const alternative = $derived.by(() => {
    if (!v || v.tone === 'ok' || left === null) return null
    let best: { a: AccountOverview; left: number } | null = null
    for (const a of others) {
      if (a.id === account.id || a.provider !== account.provider) continue
      const l = remaining(mainBucket(a), now)
      if (l !== null && l > left && (!best || l > best.left)) best = { a, left: l }
    }
    return best
  })

  function key(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen?.()
    }
  }
</script>

{#snippet body()}
  <div class="who">
    <b>{providerName(account.provider)}</b><span class="l">{account.label}</span>
    {#if account.plan_type}<span class="plan">{account.plan_type}</span>{/if}
    {#if onClose}
      <button class="icon close" title={t('close')} aria-label={t('close')} onclick={onClose}>
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg>
      </button>
    {/if}
  </div>
  {#if main}
    <div class="fig num">
      <span class="big">{left === null ? '—' : Math.round(left)}{#if left !== null}<small>%</small>{/if}</span>
      <span class="side">
        <span>{bucketName(main.key, main.window_minutes)} {left === null ? t('reset') : t('remaining')}</span>
        {#if left !== null && main.resets_at}{@const [a, b] = tSplit('resetsAtClock', 'time')}<span>{a}<b>{clock(main.resets_at)}</b>{b}</span>{/if}
      </span>
    </div>
    {#if left !== null}
      <QuotaBar value={main.used_percent} marker={elapsed} {segments} thin={widget} />
    {/if}
    {#if v && !(widget && v.tone === 'ok')}
      <div class="verdict num {v.tone}">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8" cy="8" r="6.3" /><path d="M8 4.6v3.8l2.3 1.4" /></svg>
        {v.text}
      </div>
    {/if}
    {#if alternative && !widget}
      {@const [a, b] = tSplit('alternativeLeft', 'account', { percent: percent(alternative.left) })}
      <div class="hint num">
        <Logo kind={alternative.a.provider} size={18} />
        <span>{a}<b>{providerName(alternative.a.provider)} · {alternative.a.label}</b>{b}</span>
        <button class="link" onclick={(e) => { e.stopPropagation(); onOpenAccount?.(alternative!.a.id) }}>{t('view')}</button>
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
  .hero { padding: 14px 16px 12px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 11px; text-align: left; }
  div.hero { cursor: pointer; }
  .who { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .who b { font-size: 13px; font-weight: 600; }
  .l { color: var(--muted); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .plan { font-size: 10px; font-weight: 600; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); border: 1px solid var(--line); border-radius: 5px; padding: 1px 6px; white-space: nowrap; }
  .close { padding: 2px; --wails-draggable: no-drag; }
  .fig { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }
  .big { font: 600 52px/.85 ui-rounded, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: -.03em; }
  .big small { font-size: 22px; font-weight: 500; color: var(--muted); margin-left: 2px; letter-spacing: 0; }
  .side { text-align: right; display: grid; gap: 1px; font-size: 11.5px; color: var(--muted); }
  .side :global(b) { color: var(--text); font-weight: 500; }
  .hint { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--muted); margin-top: -4px; }
  .hint > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hint :global(b) { color: var(--text); font-weight: 500; }
  .hint .link { font-size: 11.5px; font-weight: 500; }
  .wk { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: center; padding-top: 10px; border-top: 1px solid var(--line); font-size: 12px; }
  .track { height: 5px; border-radius: 3px; background: var(--track); position: relative; overflow: hidden; }
  .track i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--model-3); }
  p { margin: 0; }
  /* A widget is its window: no panel of its own, and its header moves it. */
  .hero.widget { background: none; box-shadow: none; border-radius: 0; gap: 8px; padding: 12px 14px; }
  .widget .who { --wails-draggable: drag; }
  .widget .big { font-size: 30px; }
  .widget .big small { font-size: 15px; }
  .widget .wk { padding-top: 6px; font-size: 11.5px; }
</style>
