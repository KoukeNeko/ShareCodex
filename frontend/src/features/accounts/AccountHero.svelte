<script lang="ts">
  import Logo from '../../components/Logo.svelte'
  import QuotaBar, { type Segment } from '../../components/QuotaBar.svelte'
  import type { AccountOverview } from '../../lib/api'
  import { bucketName, clock, pace, percent, providerName } from '../../lib/format'
  import { t, tSplit } from '../../lib/i18n.svelte'
  import { expired, mainBucket, modelColors, modelKey, remaining, verdict, weeklyBucket } from '../../lib/quota'
  import { sortModels } from '../../lib/sort'

  // One account on the home tab: what is left of its main window, how the
  // models used it, and whether it lasts to the reset. When it does not,
  // another account of the same provider with more left is suggested.
  // onGrip, when given, adds a handle to drag it into another order. A
  // widget shows the same with a larger figure and a close button, and no
  // suggestion.
  let { account, now, others = [], modelSort = '', onOpen, onOpenAccount, onGrip, onClose }: {
    account: AccountOverview
    now: Date
    others?: AccountOverview[]
    modelSort?: string
    onOpen?: () => void
    onOpenAccount?: (id: string) => void
    onGrip?: (e: PointerEvent) => void
    onClose?: () => void
  } = $props()

  const widget = $derived(!!onClose)
  const main = $derived(mainBucket(account))
  const left = $derived(remaining(main, now))
  const v = $derived(verdict(main, now, true))
  // A card has room for one line: whether the window lasts to its reset.
  const brief = $derived(widget ? null : verdict(main, now, false))
  // The same provider's account with the most left, if it has more.
  const alternative = $derived.by(() => {
    if (widget || !brief || brief.tone === 'ok' || left === null) return null
    let best: { a: AccountOverview; left: number } | null = null
    for (const a of others) {
      if (a.id === account.id || a.provider !== account.provider) continue
      const l = remaining(mainBucket(a), now)
      if (l !== null && l > left && (!best || l > best.left)) best = { a, left: l }
    }
    return best
  })
  // Who used the main window, each against their allotted share; the people
  // signed in now are marked. Without a current reading it falls back to
  // listing the people signed in.
  const members = $derived(main && left !== null ? main.members ?? [] : [])
  const active = $derived(new Set((account.active_users ?? []).map((u) => u.person_id)))
  const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '?'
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
    {#if members.length === 0 && (account.active_users ?? []).length > 0}
      <div class="users">
        <span class="muted">{t('inUse')}</span>
        {#each account.active_users ?? [] as u (u.person_id)}
          <span class={u.is_you ? 'you' : 'user'} title={(u.devices ?? []).join(', ')}>{u.is_you ? t('you') : u.name}</span>
        {/each}
      </div>
    {/if}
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
    {:else if brief && !widget}
      <div class="line num {brief.tone}">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
          {#if brief.tone === 'ok'}<path d="M3.2 8.4l3 3 6.6-6.8" />{:else}<circle cx="8" cy="8" r="6.3" /><path d="M8 4.6v3.8l2.3 1.4" />{/if}
        </svg>
        <span>{brief.text}</span>
      </div>
      {#if alternative}
        {@const [a, b] = tSplit('alternativeLeft', 'account', { percent: percent(alternative.left) })}
        <div class="hint num">
          <Logo kind={alternative.a.provider} size={16} />
          <span>{a}<b>{providerName(alternative.a.provider)} · {alternative.a.label}</b>{b}</span>
          <button class="link" onclick={(e) => { e.stopPropagation(); onOpenAccount?.(alternative.a.id) }}>{t('view')}</button>
        </div>
      {/if}
    {/if}
    {#if members.length > 0}
      <div class="members num">
        {#each members as m (m.person_id)}
          {@const over = m.used_percent > m.allotted_percent + 0.5}
          <div class="mem" title={(m.devices ?? []).map((d) => `${d.name} ${percent(d.used_percent)}`).join('\n')}>
            <span class="av" class:you={m.is_you}>{initial(m.name)}{#if active.has(m.person_id)}<i class="on" title={t('inUse')}></i>{/if}</span>
            <span class="who2"><b>{m.name}</b>{#if m.is_you}<span class="you">{t('you')}</span>{/if}</span>
            <span class="bar"><i class:over style:width="{Math.min(100, m.used_percent)}%"></i><span class="tick" style:left="{Math.min(100, m.allotted_percent)}%"></span></span>
            <span class="share" class:over>{percent(m.used_percent)}<span class="muted">{' / '}{Math.round(m.allotted_percent)}</span></span>
          </div>
        {/each}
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
  .users { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 11.5px; }
  .user { background: var(--track); border-radius: 4px; padding: 0 5px; }
  .you { color: var(--accent); border: 1px solid var(--accent); border-radius: 4px; padding: 0 4px; font-size: 10.5px; }
  .members { display: grid; gap: 5px; font-size: 12px; }
  .mem { display: grid; grid-template-columns: 20px minmax(0, 8em) minmax(0, 1fr) auto; gap: 8px; align-items: center; }
  .who2 { display: flex; align-items: center; gap: 5px; min-width: 0; }
  .mem b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .av { position: relative; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 9.5px; font-weight: 600; color: #fff; background: var(--model-2); }
  .av.you { background: var(--accent); }
  .av .on { position: absolute; right: -1px; bottom: -1px; width: 7px; height: 7px; border-radius: 50%; background: var(--ok); border: 1.5px solid var(--surface); }
  .bar { position: relative; height: 5px; border-radius: 3px; background: var(--track); }
  .bar i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--model-1); }
  .bar i.over { background: var(--warn); }
  .tick { position: absolute; top: -2px; bottom: -2px; width: 1.5px; margin-left: -.75px; background: var(--text); opacity: .5; }
  .share { text-align: right; min-width: 3.6em; }
  .share.over { color: var(--warn); }
  .hint { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--muted); margin-top: -3px; }
  .hint > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hint :global(b) { color: var(--text); font-weight: 500; }
  .hint .link { font-size: 11.5px; font-weight: 500; }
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
