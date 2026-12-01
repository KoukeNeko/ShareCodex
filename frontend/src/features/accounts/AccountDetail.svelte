<script lang="ts">
  import UsageChart from '../overview/UsageChart.svelte'
  import { Desktop, errorMessage, type AccountOverview, type LimitHit } from '../../lib/api'
  import { bucketName, bucketTab, clock, dateTime, modelName, percent } from '../../lib/format'
  import { t } from '../../lib/i18n.svelte'
  import { quotaLimitKinds } from '../../lib/limits'
  import { expired, modelColors, modelKey, remaining, verdict, weeklyBucket } from '../../lib/quota'
  import { sortModels } from '../../lib/sort'

  // One account: a window's chart and what each member used of their
  // allotment, then the way into its models, limit hits and capacity.
  let { account, now, fineChart = false, modelSort = '', onMember, onRecords, onCapacity }: {
    account: AccountOverview
    now: Date
    fineChart?: boolean
    modelSort?: string
    onMember: (personId: string, name: string) => void
    onRecords: (bucket: number, hits: LimitHit[] | null) => void
    onCapacity: () => void
  } = $props()

  let selected = $state(0)
  const buckets = $derived(account.buckets ?? [])
  const noQuota = $derived(buckets.length === 0)
  const bucket = $derived(noQuota ? account.usage : buckets[Math.min(selected, buckets.length - 1)])
  const left = $derived(noQuota ? null : remaining(bucket ?? undefined, now))
  const v = $derived(noQuota ? null : verdict(bucket ?? undefined, now, false))
  const week = $derived(weeklyBucket(account))
  const weekLeft = $derived(week && week !== bucket ? remaining(week, now) : null)

  const models = $derived(sortModels(bucket?.models ?? [], modelSort))
  const colors = $derived(modelColors(models))
  const thirdPartyColors = $derived(modelColors(bucket?.third_party_models ?? []))

  // This week's limit hits, from the capacity report; null until it loads
  // or where the provider has none.
  let hits = $state<LimitHit[] | null>(null)
  let hitsError = $state('')
  $effect(() => {
    const id = account.id
    let stale = false
    hits = null
    hitsError = ''
    Desktop.AccountCapacity(id, '7d', '', '')
      .then((r) => {
        if (!stale && !r.reason) hits = (r.limit_hits ?? []).filter((h) => quotaLimitKinds.includes(h.kind))
      })
      .catch((err) => {
        if (!stale) hitsError = errorMessage(err)
      })
    return () => (stale = true)
  })

  const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '?'
</script>

<section class="panel pad top">
  {#if buckets.length > 1}
    <div class="seg sm">
      {#each buckets as b, i (b.key)}
        <button aria-pressed={i === selected} onclick={() => (selected = i)}>{bucketTab(b.key, b.window_minutes)}</button>
      {/each}
    </div>
  {/if}
  {#if bucket && !noQuota}
    <div class="fig num">
      <span class="mid">{left === null ? '—' : Math.round(left)}{#if left !== null}<small>%</small>{/if}</span>
      <span class="side">
        <span>{bucketName(bucket.key, bucket.window_minutes)} {left === null ? t('reset') : t('remaining')}{#if left !== null && bucket.resets_at}{' · '}<b>{dateTime(bucket.resets_at)}</b>{/if}</span>
        {#if v}<span class={v.tone}>{v.text}</span>{/if}
      </span>
    </div>
  {:else}
    <p class="muted">{t('noQuota')}</p>
  {/if}
  {#if bucket?.timeline}
    <UsageChart
      timeline={bucket.timeline}
      models={models.map((m) => ({ model: m.model, gateway: m.gateway ?? '' }))}
      thirdPartyModels={(bucket.third_party_models ?? []).map((m) => ({ model: m.model, gateway: m.gateway ?? '' }))}
      color={(model, thirdParty, gateway) => (thirdParty ? thirdPartyColors : colors).get(modelKey(model, gateway)) ?? 'var(--model-other)'}
      members={bucket.members ?? []}
      {now}
      fine={fineChart} />
  {/if}
  {#if weekLeft !== null && week}
    <div class="wk num">
      <span class="muted">{t('weekly')}</span>
      <span class="track"><i style:width="{100 - weekLeft}%"></i></span>
      <span>{percent(weekLeft)}{#if week.resets_at}{' · '}{clock(week.resets_at)}{/if}</span>
    </div>
  {/if}
</section>

{#if bucket && !noQuota && !expired(bucket, now) && ((bucket.members ?? []).length > 0 || bucket.unattributed_percent > 0)}
  <div class="sec"><span>{t('members')} · {bucketTab(bucket.key, bucket.window_minutes)}</span><span>{t('estimatedColumn')} / {t('allottedColumn')}</span></div>
  <section class="panel members">
    {#each bucket.members ?? [] as m (m.person_id)}
      {@const over = m.used_percent > m.allotted_percent + 0.5}
      <button class="mem num" onclick={() => onMember(m.person_id, m.name)} title={(m.devices ?? []).map((d) => `${d.name} ${percent(d.used_percent)}`).join('\n')}>
        <span class="av" class:you={m.is_you}>{m.is_you ? t('you') : initial(m.name)}</span>
        <span class="nm">
          <b>{m.name}</b>
          <span class="bar"><i class:over style:width="{Math.min(100, m.used_percent)}%"></i><span class="tick" style:left="{Math.min(100, m.allotted_percent)}%"></span></span>
        </span>
        <span class="share" class:over>{percent(m.used_percent)}<span class="muted">{' / '}{Math.round(m.allotted_percent)}</span></span>
      </button>
    {/each}
    {#if bucket.unattributed_percent > 0}
      <div class="mem num">
        <span class="av other">?</span>
        <span class="nm"><b class="muted">{t('unattributed')}</b><span class="bar"><i style:width="{Math.min(100, bucket.unattributed_percent)}%" class="other"></i></span></span>
        <span class="share muted">{percent(bucket.unattributed_percent)}</span>
      </div>
    {/if}
  </section>
{/if}

<section class="panel rows">
  {#if models.length > 0 || (bucket?.third_party_models ?? []).length > 0}
    <button class="r" onclick={() => onRecords(selected, hits)}>
      <span class="k fixed">{t('models')}</span>
      <span class="legend">
        {#each models.slice(0, 3) as m (modelKey(m.model, m.gateway))}
          <span style:--c={colors.get(modelKey(m.model, m.gateway))}>{modelName(m.model, m.gateway).name}</span>
        {/each}
      </span>
      <span class="chev">›</span>
    </button>
  {/if}
  {#if hits || hitsError}
    <button class="r" onclick={() => onRecords(selected, hits)}>
      <span class="k">{t('limitHitsThisWeek')}</span>
      <span class="v num" class:warn={!!hits?.length} title={hitsError || null}>{hits ? t('times', { count: hits.length }) : '—'}</span>
      <span class="chev">›</span>
    </button>
  {/if}
  <button class="r" onclick={onCapacity}><span class="k">{t('capacity')}</span><span class="chev">›</span></button>
</section>

<style>
  .top { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .top .seg { justify-self: start; }
  p { margin: 0; }
  .fig { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; }
  .mid { font: 600 30px/.9 ui-rounded, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: -.02em; }
  .mid small { font-size: 15px; color: var(--muted); font-weight: 500; }
  .side { text-align: right; display: grid; gap: 1px; font-size: 11.5px; color: var(--muted); min-width: 0; }
  .side b { color: var(--text); font-weight: 500; }
  .warn { color: var(--warn) !important; }
  .danger { color: var(--danger) !important; }
  .wk { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: center; padding-top: 8px; border-top: 1px solid var(--line); font-size: 12px; }
  .track { height: 5px; border-radius: 3px; background: var(--track); position: relative; overflow: hidden; }
  .track i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--model-3); }
  .members { padding: 4px 14px; display: grid; grid-template-columns: minmax(0, 1fr); }
  .mem { display: grid; grid-template-columns: 22px minmax(0, 1fr) 66px; gap: 9px; align-items: center; padding: 6px 0; border: none; border-radius: 0; background: none; text-align: left; font: inherit; color: inherit; }
  .mem + .mem { border-top: 1px solid var(--line); }
  button.mem:hover:not(:disabled) b { text-decoration: underline; }
  .av { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 10.5px; font-weight: 600; color: #fff; background: var(--model-2); }
  .av.you { background: var(--accent); }
  .av.other { background: var(--model-other); }
  .nm { display: grid; gap: 4px; min-width: 0; }
  .nm b { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { position: relative; height: 5px; border-radius: 3px; background: var(--track); }
  .bar i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--model-1); }
  .bar i.over { background: var(--warn); }
  .bar i.other { background: var(--model-other); }
  .tick { position: absolute; top: -2px; bottom: -2px; width: 1.5px; margin-left: -.75px; background: var(--text); opacity: .5; }
  .share { text-align: right; }
  .share.over { color: var(--warn); }
  .fixed { flex: none; }
  .legend { flex: 1; display: flex; justify-content: flex-end; gap: 8px; font-size: 11px; color: var(--muted); min-width: 0; overflow: hidden; }
  .legend span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .legend span::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 2px; margin-right: 4px; background: var(--c); }
</style>
