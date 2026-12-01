<script lang="ts">
  import type { AccountOverview, LimitHit } from '../../lib/api'
  import { bucketTab, dateTime, modelName, percent, tokens } from '../../lib/format'
  import { t } from '../../lib/i18n.svelte'
  import { limitKindText } from '../../lib/limits'
  import { modelColors, modelKey } from '../../lib/quota'
  import { sortModels } from '../../lib/sort'

  // An account's models in a window, its third-party models, and the
  // limits its members hit this week.
  let { account, initial = 0, hits, modelSort = '' }: {
    account: AccountOverview
    initial?: number
    hits: LimitHit[] | null
    modelSort?: string
  } = $props()

  // The window the account page had selected; the page is opened afresh
  // for another.
  // svelte-ignore state_referenced_locally
  let selected = $state(initial)
  const buckets = $derived(account.buckets ?? [])
  const bucket = $derived(buckets.length === 0 ? account.usage : buckets[Math.min(selected, buckets.length - 1)])
  const models = $derived(sortModels(bucket?.models ?? [], modelSort))
  const colors = $derived(modelColors(models))
  const quota = $derived(buckets.length > 0)
  // Bars are each model's share of the window's largest, by quota where
  // there is one and by tokens otherwise.
  const largest = $derived(Math.max(...models.map((m) => (quota ? m.used_percent : m.tokens)), 0))
  const thirdParty = $derived(bucket?.third_party_models ?? [])
  const thirdPartyColors = $derived(modelColors(thirdParty))
  const largestThirdParty = $derived(Math.max(...thirdParty.map((m) => m.tokens), 0))
</script>

{#if buckets.length > 1}
  <div class="seg sm center">
    {#each buckets as b, i (b.key)}
      <button aria-pressed={i === selected} onclick={() => (selected = i)}>{bucketTab(b.key, b.window_minutes)}</button>
    {/each}
  </div>
{/if}

{#if models.length > 0}
  <section class="panel pad lines num">
    {#each models as m (modelKey(m.model, m.gateway))}
      {@const shown = modelName(m.model, m.gateway)}
      <div class="ln" title={shown.title}>
        <span class="name"><b>{shown.name}</b>{#if shown.via}<span class="via">{shown.via}</span>{/if}</span>
        <span>{#if quota}{percent(m.used_percent)} <span class="muted">· {tokens(m.tokens)}</span>{:else}{tokens(m.tokens)}{/if}</span>
        <span class="bar"><i style:width="{largest ? ((quota ? m.used_percent : m.tokens) / largest) * 100 : 0}%" style:background={colors.get(modelKey(m.model, m.gateway))}></i></span>
      </div>
    {/each}
  </section>
{/if}

{#if thirdParty.length > 0}
  <div class="sec"><span>{t('thirdPartyModels')}</span></div>
  <section class="panel pad lines num">
    {#each thirdParty as m (modelKey(m.model, m.gateway))}
      {@const shown = modelName(m.model, m.gateway)}
      <div class="ln" title={shown.title}>
        <span class="name">{shown.name}{#if shown.via}<span class="via">{shown.via}</span>{/if}</span>
        <span class="muted">{tokens(m.tokens)}</span>
        <span class="bar dashed"><i style:width="{largestThirdParty ? (m.tokens / largestThirdParty) * 100 : 0}%" style:background={thirdPartyColors.get(modelKey(m.model, m.gateway))}></i></span>
      </div>
    {/each}
  </section>
{/if}

{#if hits}
  <div class="sec"><span>{t('limitHitsThisWeek')}</span></div>
  <section class="panel hits num">
    {#each hits as h, i (i)}
      <div class="tl"><span>{dateTime(h.at)}</span><span class="muted">{h.kind in limitKindText ? t(limitKindText[h.kind]) : h.kind}</span><span>{h.member}</span></div>
    {:else}
      <p class="muted">{t('none')}</p>
    {/each}
  </section>
{/if}

<style>
  .center { align-self: center; justify-self: center; }
  .lines { display: grid; grid-template-columns: minmax(0, 1fr); gap: 7px; }
  .ln { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 10px; font-size: 12px; }
  .name { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; white-space: nowrap; }
  .name b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
  .via { flex: none; font-size: 10px; letter-spacing: .04em; color: var(--muted); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
  .bar { grid-column: 1 / 3; position: relative; height: 4px; border-radius: 2px; background: var(--track); overflow: hidden; }
  .bar.dashed { background: repeating-linear-gradient(90deg, var(--track) 0 4px, transparent 4px 6px); }
  .bar i { position: absolute; inset: 0 auto 0 0; border-radius: 2px; }
  .hits { padding: 4px 14px; display: grid; grid-template-columns: minmax(0, 1fr); }
  .tl { display: grid; grid-template-columns: 1fr auto auto; gap: 10px; font-size: 12px; padding: 6px 0; }
  .tl + .tl { border-top: 1px solid var(--line); }
  p { margin: 0; padding: 6px 0; }
</style>
