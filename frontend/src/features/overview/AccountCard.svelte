<script lang="ts">
  import QuotaBar, { type Segment } from '../../components/QuotaBar.svelte'
  import UsageChart from './UsageChart.svelte'
  import type { ActiveUser, BucketOverview } from '../../lib/api'
  import { bucketName, bucketTab, dateTime, modelName, pace, percent, providerName, resetsIn, span, tokens } from '../../lib/format'
  import { t } from '../../lib/i18n.svelte'
  import { sortModels } from '../../lib/sort'

  let { id = '', provider, label, planType, buckets, usage, activeUsers, now, local = false, fineChart = false, modelSort = '', onMember, onCapacity, onGrip, pinned = false, onPin, onClose }: {
    id?: string
    provider: string
    label: string
    planType: string
    buckets: BucketOverview[]
    // An account with no quota reading shows its last 5 hours instead.
    usage?: BucketOverview | null
    activeUsers: ActiveUser[]
    now: Date
    local?: boolean
    fineChart?: boolean
    // settings.Settings.ModelSort: how the window's models are ordered.
    modelSort?: string
    // Opens a member's usage; without it, names are plain text.
    onMember?: (personId: string, name: string) => void
    // Opens an account's capacity analysis.
    onCapacity?: (accountId: string, accountLabel: string) => void
    // Starts dragging the card to reorder the list; without it the card
    // has no grip.
    onGrip?: (e: PointerEvent) => void
    // The popup's card pins its account to the screen, showing whether it
    // is; the widget's card closes the widget instead, and its header moves
    // the window.
    pinned?: boolean
    onPin?: () => void
    onClose?: () => void
  } = $props()

  // The viewer's own computer is signed into this account.
  const current = $derived(activeUsers.some((u) => u.is_you))
  const widget = $derived(!!onClose)

  // Every window shows its pace; an open card adds the chart and lists of the
  // selected one. A widget is its card, so it is always open.
  let open = $state(true)
  const showDetails = $derived(open || widget)
  let selected = $state(0)
  const noQuota = $derived(buckets.length === 0)
  const bucket = $derived(noQuota ? usage : buckets[Math.min(selected, buckets.length - 1)])
  const expired = $derived(bucket?.reset || (bucket?.resets_at && new Date(bucket.resets_at) <= now))

  const isExpired = (b: BucketOverview) => !!(b.reset || (b.resets_at && new Date(b.resets_at) <= now))
  const paceOf = (b: BucketOverview) => (isExpired(b) ? null : pace(b.used_percent, b.resets_at, b.window_minutes, now))

  function tone(used: number): 'accent' | 'warn' | 'danger' {
    return used >= 90 ? 'danger' : used >= 70 ? 'warn' : 'accent'
  }

  // A model is keyed with the gateway it came through, so a model reached
  // from another client (gpt-6-sol from Claude Code through OpenCodex) is
  // kept apart from the same model used directly.
  const modelKey = (model: string, gateway = '') => `${gateway}:${model}`

  // Colors follow the model's rank in this window; past the fourth, models
  // share the "other" color so hues are never generated.
  const modelSlots = 4
  const sortedModels = $derived(sortModels(bucket?.models ?? [], modelSort))
  const modelColor = $derived.by(() => {
    const colors = new Map<string, string>()
    sortedModels.forEach((m, i) =>
      colors.set(modelKey(m.model, m.gateway), i < modelSlots ? `var(--model-${i + 1})` : 'var(--model-other)'),
    )
    return colors
  })

  // Third-party models take the same hues in their own order; dashed marks
  // keep them apart from the quota's models.
  const thirdPartyKey = modelKey
  const thirdPartyColor = $derived.by(() => {
    const colors = new Map<string, string>()
    ;(bucket?.third_party_models ?? []).forEach((m, i) =>
      colors.set(thirdPartyKey(m.model, m.gateway), i < modelSlots ? `var(--model-${i + 1})` : 'var(--model-other)'),
    )
    return colors
  })

  // Third-party bars use the Models bars' scale, the quota share the
  // window's own models used per token, so a few million tokens read as
  // small beside a billion. Without official usage there is no scale to
  // borrow, and a bar is its share of the third-party tokens instead.
  // Without a quota, bars are each model's share of the window's tokens.
  function tokenShare(tokensUsed: number): number {
    const all = [...(bucket?.models ?? []), ...(bucket?.third_party_models ?? [])].reduce((sum, m) => sum + m.tokens, 0)
    return all ? (tokensUsed / all) * 100 : 0
  }

  function thirdPartyBar(tokensUsed: number): number {
    if (noQuota) return tokenShare(tokensUsed)
    const models = bucket?.models ?? []
    const officialTokens = models.reduce((sum, m) => sum + m.tokens, 0)
    const officialPercent = models.reduce((sum, m) => sum + m.used_percent, 0)
    if (officialTokens > 0 && officialPercent > 0) return (tokensUsed / officialTokens) * officialPercent
    const thirdPartyTokens = (bucket?.third_party_models ?? []).reduce((sum, m) => sum + m.tokens, 0)
    return thirdPartyTokens ? (tokensUsed / thirdPartyTokens) * 100 : 0
  }

  function segmentsFor(models: { model: string; gateway?: string; used_percent: number }[] | null | undefined): Segment[] {
    return (models ?? []).map((m) => ({
      value: m.used_percent,
      color: modelColor.get(modelKey(m.model, m.gateway)) ?? 'var(--model-other)',
      label: `${m.model} ${percent(m.used_percent)}`,
    }))
  }
</script>

<section class="card" class:current class:widget>
  <header>
    {#if onGrip}
      <button class="grip" title={t('reorder')} aria-label={t('reorder')} onpointerdown={onGrip}>
        <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><circle cx="3" cy="3" r="1.2" /><circle cx="7" cy="3" r="1.2" /><circle cx="3" cy="7" r="1.2" /><circle cx="7" cy="7" r="1.2" /><circle cx="3" cy="11" r="1.2" /><circle cx="7" cy="11" r="1.2" /></svg>
      </button>
    {/if}
    <span class="provider">{providerName(provider)}</span>
    <span class="label">{label}</span>
    {#if planType}
      {#if onCapacity && id}
        <button class="plan" title={t('capacity')} onclick={() => onCapacity(id, label)}>{planType}</button>
      {:else}
        <span class="plan">{planType}</span>
      {/if}
    {/if}
    {#if !widget}
      <button class="corner" title={showDetails ? t('collapse') : t('expand')} aria-label={showDetails ? t('collapse') : t('expand')} aria-expanded={showDetails} onclick={() => (open = !open)}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style:transform={showDetails ? 'rotate(180deg)' : null}><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
      </button>
    {/if}
    {#if onClose}
      <button class="corner" title={t('close')} aria-label={t('close')} onclick={onClose}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg>
      </button>
    {:else if onPin}
      <button class="corner" class:on={pinned} aria-pressed={pinned} title={pinned ? t('unpin') : t('pin')} aria-label={t('pin')} onclick={onPin}>
        <svg width="13" height="13" viewBox="0 0 16 16" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M10.2 1.8l4 4-2.1 1.1-2.6 2.6.4 3.3-1.3 1.3-2.8-2.8L2.3 14.8l-1.1-1.1 3.5-3.5-2.8-2.8 1.3-1.3 3.3.4 2.6-2.6z" /></svg>
      </button>
    {/if}
  </header>

  {#if activeUsers.length > 0}
    <div class="active">
      <span class="muted">{t('inUse')}</span>
      {#each activeUsers as u (u.person_id)}
        {#if u.is_you}
          <span class="you" title={(u.devices ?? []).join(', ')}>{t('you')}</span>
        {:else}
          <span class="user" title={(u.devices ?? []).join(', ')}>{u.name}</span>
        {/if}
      {/each}
    </div>
  {/if}

  {#if noQuota}<p class="muted empty">{t('noQuota')}</p>{/if}

  {#if buckets.length > 0}
    <div class="windows">
      {#each buckets as b, i (b.key)}
        {@const expiredB = isExpired(b)}
        {@const p = paceOf(b)}
        <button class="window" class:selected={showDetails && buckets.length > 1 && i === selected} disabled={!showDetails || buckets.length < 2} onclick={() => (selected = i)}>
          <span class="w1">
            <span>{bucketName(b.key, b.window_minutes)}</span>
            <span class="num remain">{expiredB ? '—' : percent(100 - b.used_percent)}{#if !expiredB}<small class="muted">{t('remaining')}</small>{/if}</span>
          </span>
          {#if !expiredB}
            <QuotaBar value={b.used_percent} marker={showDetails ? p?.elapsed : null} tone={tone(b.used_percent)} thin={!showDetails} />
          {/if}
          {#if showDetails}
            {#if p}
              <span class="pace" class:out={p.ahead && p.runsOutIn !== null}>
                {#if !p.ahead}{t('paceBehind', { percent: percent(p.gap) })}
                {:else if p.runsOutIn !== null}{t('paceAheadOut', { percent: percent(p.gap), time: span(p.runsOutIn) })}
                {:else}{t('paceAheadLasts', { percent: percent(p.gap) })}{/if}
              </span>
            {/if}
            <span class="w2 muted num">
              <span>{expiredB ? t('reset') : t('used', { percent: percent(b.used_percent) })}</span>
              {#if !expiredB}<span>{resetsIn(b.resets_at, now)}{#if b.resets_at}{' · '}{dateTime(b.resets_at)}{/if}</span>{/if}
            </span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}

  {#if bucket && showDetails}
    {#if !local && bucket.timeline}
      <UsageChart
        timeline={bucket.timeline}
        models={sortedModels.map((m) => ({ model: m.model, gateway: m.gateway ?? '' }))}
        thirdPartyModels={(bucket.third_party_models ?? []).map((m) => ({ model: m.model, gateway: m.gateway ?? '' }))}
        color={(model, thirdParty, gateway) =>
          (thirdParty ? thirdPartyColor : modelColor).get(modelKey(model, gateway)) ?? 'var(--model-other)'}
        members={bucket.members ?? []}
        {now}
        fine={fineChart}
      />
    {/if}

    {#if !local && !expired}
      {#if !noQuota && ((bucket.members ?? []).length > 0 || bucket.unattributed_percent > 0)}
        <table class="list">
          <thead><tr><th>{t('member')}</th><th>{t('estimatedColumn')}</th><th>{t('allottedColumn')}</th><th>{t('requests')}</th></tr></thead>
          <tbody>
            {#each bucket.members ?? [] as m (m.person_id)}
              {@const over = m.used_percent > m.allotted_percent + 0.5}
              <tr>
                <td>
                  <span class="name">
                    {#if onMember}<button class="member" onclick={() => onMember(m.person_id, m.name)}>{m.name}</button>{:else}{m.name}{/if}
                    {#if m.is_you}<span class="you">{t('you')}</span>{/if}
                  </span>
                </td>
                <td class="num" class:warn={over} title={over ? t('overAllotment') : null}>{percent(m.used_percent)}</td>
                <td class="num muted">{percent(m.allotted_percent)}</td>
                <td class="num muted">{tokens(m.requests)}</td>
              </tr>
              {#each m.devices ?? [] as d (d.name)}
                <tr class="sub"><td class="device-name muted">└ {d.name}</td><td class="num muted">{percent(d.used_percent)}</td><td></td><td></td></tr>
              {/each}
            {/each}
            {#if bucket.unattributed_percent > 0}
              <tr><td class="muted">{t('unattributed')}</td><td class="num muted">{percent(bucket.unattributed_percent)}</td><td></td><td></td></tr>
            {/if}
          </tbody>
        </table>
      {/if}

      {#if sortedModels.length > 0 || (bucket.third_party_models ?? []).length > 0}
        <table class="list">
          <thead><tr><th>{t('models')}</th><th>{t('tokensColumn')}</th>{#if !noQuota}<th>{t('estimatedColumn')}</th>{/if}</tr></thead>
          <tbody>
            {#each sortedModels as model (modelKey(model.model, model.gateway))}
              {@const shown = modelName(model.model, model.gateway)}
              <tr>
                <td class="model" title={shown.title}><i class="swatch" style:background={modelColor.get(modelKey(model.model, model.gateway))}></i><span class="model-name">{shown.name}</span>{#if shown.via}<span class="via">{shown.via}</span>{/if}</td>
                <td class="num muted">{tokens(model.tokens)}</td>
                {#if !noQuota}<td class="num">{percent(model.used_percent)}</td>{/if}
              </tr>
            {/each}
            {#each bucket.third_party_models ?? [] as model (thirdPartyKey(model.model, model.gateway))}
              {@const shown = modelName(model.model, model.gateway)}
              <tr>
                <td class="model" title={shown.title}><i class="swatch third" style:color={thirdPartyColor.get(thirdPartyKey(model.model, model.gateway)) ?? 'var(--model-other)'}></i><span class="model-name">{shown.name}</span>{#if shown.via}<span class="via">{shown.via}</span>{/if}</td>
                <td class="num muted">{tokens(model.tokens)}</td>
                {#if !noQuota}<td class="num muted">—</td>{/if}
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    {/if}
  {/if}
</section>
<style>
  .card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 14px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .card.current { border-color: var(--accent); }
  header { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .provider { font-weight: 600; }
  .label { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .plan {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: .04em;
    color: var(--accent);
    background: var(--accent-soft);
    border-radius: 4px;
    padding: 1px 6px;
  }
  .grip { flex: none; align-self: center; border: none; background: none; padding: 0 2px; margin-left: -4px; color: var(--muted); cursor: grab; touch-action: none; display: flex; }
  .grip:hover { color: var(--text); }
  .corner { flex: none; align-self: center; display: flex; padding: 3px; border: none; background: none; color: var(--muted); }
  .corner:hover:not(:disabled) { color: var(--text); }
  .corner.on { color: var(--accent); }
  /* A widget is its window: no frame of its own, and its header moves it. */
  .card.widget { border: none; border-radius: 0; background: none; }
  .widget header { --wails-draggable: drag; cursor: default; }
  .widget header button { --wails-draggable: no-drag; }
  .active { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 11.5px; }
  .active .muted { margin-right: 2px; }
  .user { background: var(--track); border-radius: 4px; padding: 0 5px; }
  .empty { margin: 0; }
  .name { display: flex; align-items: center; gap: 6px; }
  .member { border: none; background: none; padding: 0; color: inherit; }
  .member:hover:not(:disabled) { text-decoration: underline; }
  .you {
    font-size: 10.5px;
    color: var(--accent);
    border: 1px solid var(--accent);
    border-radius: 4px;
    padding: 0 4px;
  }
  .swatch { width: 8px; height: 8px; border-radius: 2px; flex: none; }
  .swatch.third { border-radius: 0; height: 2px; background: repeating-linear-gradient(90deg, currentColor 0 3px, transparent 3px 5px); }
  .model-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .via { flex: none; font-size: 10px; letter-spacing: .04em; color: var(--muted); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
  .device-name { overflow: hidden; text-overflow: ellipsis; }
  .windows { display: grid; gap: 0; }
  .window { display: grid; gap: 4px; text-align: left; border: none; border-radius: 0; background: none; padding: 9px 0; border-top: 1px solid var(--line); font: inherit; color: inherit; cursor: default; }
  .window:first-child { border-top: none; padding-top: 0; }
  .window:not(:disabled) { cursor: pointer; }
  .window.selected .w1 > span:first-child { color: var(--accent); }
  .w1 { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .remain { font-size: 20px; font-weight: 600; }
  .remain small { font-size: 11px; font-weight: normal; margin-left: 4px; }
  .pace { font-size: 11.5px; color: var(--muted); }
  .pace.out { color: var(--warn); }
  .w2 { display: flex; justify-content: space-between; gap: 8px; font-size: 11.5px; }
  table.list { width: 100%; border-collapse: collapse; table-layout: auto; font-size: 12px; }
  table.list th { font-weight: normal; font-size: 11px; color: var(--muted); text-align: right; padding: 3px 0 4px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  table.list td { padding: 4px 0 4px 8px; text-align: right; white-space: nowrap; border-bottom: 1px solid var(--line); }
  table.list th:first-child, table.list td:first-child { text-align: left; padding-left: 0; }
  table.list tr.sub td { border-bottom: none; padding-top: 0; font-size: 11.5px; }
  table.list td.model { display: flex; align-items: center; gap: 6px; max-width: 190px; }
  table.list td.device-name { max-width: 160px; }
  td.warn { color: var(--warn); }
</style>
