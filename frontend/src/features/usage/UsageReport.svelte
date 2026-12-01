<script lang="ts">
  import AreaChart from './AreaChart.svelte'
  import Logo from '../../components/Logo.svelte'
  import { Desktop, errorMessage, type UsageReport, type UsageTotals } from '../../lib/api'
  import { modelName, percent, tokens, totalTokens, usd } from '../../lib/format'
  import { locale, t, type MessageKey } from '../../lib/i18n.svelte'

  // A member's usage over a period, by cost or by tokens: the trend per
  // product, each product's share, what the tokens or the cost went to, and
  // the models or days behind it.
  let { personId }: { personId: string } = $props()

  const periods: { id: string; label: MessageKey }[] = [
    { id: '24h', label: 'period24h' },
    { id: '7d', label: 'period7d' },
    { id: '30d', label: 'period30d' },
    { id: '90d', label: 'period90d' },
  ]
  const products = ['claude-code', 'codex', 'antigravity']
  const productNames: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
  const productColors: Record<string, string> = { 'claude-code': '#d97745', codex: 'var(--muted)', antigravity: '#7c6cf0' }
  const productName = (p: string) => productNames[p] ?? p

  let period = $state('7d')
  let metric = $state<'cost' | 'tokens'>('cost')
  let device = $state('')
  let product = $state('')
  let breakdown = $state<'models' | 'days'>('models')
  let report = $state<UsageReport | null>(null)
  let error = $state('')

  // Fetches again when a filter changes; the last answer stays up meanwhile,
  // and an answer to earlier filters is dropped.
  $effect(() => {
    const args = [personId, period, Intl.DateTimeFormat().resolvedOptions().timeZone, device, product] as const
    let stale = false
    Desktop.UsageReport(...args)
      .then((r) => {
        if (stale) return
        report = r
        error = ''
      })
      .catch((err) => {
        if (!stale) error = errorMessage(err)
      })
    return () => (stale = true)
  })

  const value = (u: { cost_usd: number } & Partial<UsageTotals>, tokenCount: number) => (metric === 'cost' ? u.cost_usd : tokenCount)
  const show = (v: number) => (metric === 'cost' ? usd(v) : tokens(v))
  const other = (u: UsageTotals) => (metric === 'cost' ? `${tokens(totalTokens(u))} tokens` : usd(u.cost_usd))

  const total = $derived(report ? value(report.total, totalTokens(report.total)) : 0)
  const binMs = $derived((report?.bin_minutes ?? 60) * 60_000)
  const bins = $derived(report ? Math.max(1, Math.ceil((new Date(report.end).getTime() - new Date(report.start).getTime()) / binMs)) : 0)
  const binOf = (iso: string) => Math.round((new Date(iso).getTime() - new Date(report!.start).getTime()) / binMs)

  const series = $derived.by(() => {
    if (!report) return []
    const byProduct = new Map<string, number[]>()
    for (const p of report.series ?? []) {
      let values = byProduct.get(p.product)
      if (!values) byProduct.set(p.product, (values = new Array(bins).fill(0)))
      const i = binOf(p.start)
      if (i >= 0 && i < bins) values[i] += metric === 'cost' ? p.cost_usd : p.tokens
    }
    return [...byProduct].map(([key, values]) => ({ key, name: productName(key), color: productColors[key] ?? 'var(--model-other)', values }))
  })

  function labelOf(bin: number): string {
    const at = new Date(new Date(report!.start).getTime() + bin * binMs)
    return report!.bin_minutes < 1440
      ? at.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false })
      : at.toLocaleDateString(locale(), { month: 'numeric', day: 'numeric' })
  }

  // The tokens a request used, or what they cost, split by kind.
  const kinds = $derived.by(() => {
    if (!report) return []
    const u = report.total
    const c = report.cost
    const rows = [
      { key: 'input', label: t('input'), tokens: u.input, cost: c.input, color: '#c7c7cc' },
      { key: 'cached', label: t('cacheRead'), tokens: u.cached_input, cost: c.cached_input, color: '#8e8e93' },
      { key: 'write', label: t('cacheWrite'), tokens: u.cache_write, cost: c.cache_write, color: '#48484a' },
      { key: 'output', label: t('output'), tokens: u.output, cost: c.output, color: 'var(--accent)' },
    ]
    const sum = rows.reduce((s, r) => s + (metric === 'cost' ? r.cost : r.tokens), 0)
    return rows.map((r) => ({ ...r, value: metric === 'cost' ? r.cost : r.tokens, share: sum ? ((metric === 'cost' ? r.cost : r.tokens) / sum) * 100 : 0 }))
  })
  const cacheHit = $derived.by(() => {
    if (!report) return 0
    const input = report.total.input + report.total.cached_input + report.total.cache_write
    return input ? (report.total.cached_input / input) * 100 : 0
  })

  type Row = { key: string; name: string; title: string; product: string; thirdParty: boolean; tokens: number; cost: number }
  const rows = $derived.by((): Row[] => {
    if (!report) return []
    if (breakdown === 'models') {
      return (report.models ?? []).map((m) => {
        const shown = modelName(m.model, m.gateway)
        return { key: `${m.product}:${m.gateway}:${m.model}:${m.third_party}`, name: shown.name, title: shown.title, product: m.product, thirdParty: !!m.third_party, tokens: totalTokens(m.totals), cost: m.totals.cost_usd }
      })
    }
    const bins = new Map<number, Row>()
    for (const p of report.series ?? []) {
      const i = binOf(p.start)
      const row = bins.get(i) ?? { key: String(i), name: labelOf(i), title: '', product: '', thirdParty: false, tokens: 0, cost: 0 }
      row.tokens += p.tokens
      row.cost += p.cost_usd
      bins.set(i, row)
    }
    return [...bins].sort((a, b) => b[0] - a[0]).map(([, row]) => row)
  })
  // Third-party models never count against a quota, so they carry no price.
  const rowValue = (r: Row) => (metric === 'cost' ? (r.thirdParty ? 0 : r.cost) : r.tokens)
  const rowOther = (r: Row) => (metric === 'cost' ? tokens(r.tokens) : r.thirdParty ? '—' : usd(r.cost))
  const rowsTotal = $derived(rows.reduce((s, r) => s + rowValue(r), 0))

  const empty = $derived(!!report && report.total.requests === 0 && (report.models ?? []).length === 0)
</script>

<div class="controls">
  <div class="seg sm">
    {#each periods as p (p.id)}<button aria-pressed={period === p.id} onclick={() => (period = p.id)}>{t(p.label)}</button>{/each}
  </div>
  <div class="seg sm">
    <button aria-pressed={metric === 'cost'} onclick={() => (metric = 'cost')}>{t('cost')}</button>
    <button aria-pressed={metric === 'tokens'} onclick={() => (metric = 'tokens')}>Tokens</button>
  </div>
</div>

{#if error}
  <p class="error">{error}</p>
{:else if !report}
  <section class="panel skel" aria-busy="true"></section>
{:else}
  <section class="panel top">
    <div class="head">
      <span class="total">
        <span class="figure num">{show(total)}</span>
        <span class="muted small num">{t('sessions', { count: report.sessions.toLocaleString(locale()) })}{#if metric === 'cost'}{' · '}{t('apiPrices')}{/if}</span>
      </span>
      <span class="filters">
        <select bind:value={device} aria-label={t('devices')}>
          <option value="">{t('allDevices')}</option>
          {#each report.devices ?? [] as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
        </select>
        <select bind:value={product} aria-label={t('products')}>
          <option value="">{t('allProducts')}</option>
          {#each products as p (p)}<option value={p}>{productName(p)}</option>{/each}
        </select>
      </span>
    </div>
    {#if empty}
      <p class="muted">{t('noUsage')}</p>
    {:else}
      <AreaChart {bins} {series} format={show} {labelOf} />
    {/if}
  </section>

  {#if !empty}
    {#if (report.products ?? []).length > 0}
      <section class="panel products num">
        {#each report.products as p (p.product)}
          {@const v = value(p.totals, totalTokens(p.totals))}
          <div class="prow">
            <Logo kind={p.product} size={22} />
            <span class="nm">
              <b>{productName(p.product)} <span class="muted">{t('sessions', { count: p.sessions.toLocaleString(locale()) })}</span></b>
              <span>{total ? percent((v / total) * 100) : '—'} · {other(p.totals)}</span>
            </span>
            <span class="pv">{show(v)}</span>
          </div>
        {/each}
      </section>
    {/if}

    <div class="sec">
      <span>{metric === 'cost' ? t('costByKind') : t('tokensByKind')}</span>
      <span class="num">{metric === 'cost' ? t('cacheSaved', { amount: usd(report.cost.cache_savings) }) : `${t('cacheHit')} ${percent(cacheHit)}`}</span>
    </div>
    <section class="panel pad kinds num">
      <div class="stack">{#each kinds as k (k.key)}<i style:width="{k.share}%" style:background={k.color}></i>{/each}</div>
      <div class="legend">{#each kinds as k (k.key)}<span style:--c={k.color}>{k.label} {show(k.value)}</span>{/each}</div>
      {#if metric === 'cost' && (report.speeds ?? []).length > 0}
        <div class="speed">
          <span class="muted">{t('speed')}</span>
          <span>{#each report.speeds as s, i (s.speed)}{#if i > 0}{' · '}{/if}<span class:muted={s.speed !== 'standard'}>{s.speed === 'fast' ? t('speedFast') : t('speedStandard')} {usd(s.cost_usd)}</span>{/each}</span>
        </div>
      {/if}
    </section>

    <div class="sec"><span>{t('totals')}</span></div>
    <section class="panel stat num">
      <div><span>{t('processed')}</span><b>{tokens(totalTokens(report.total))}</b></div>
      <div><span>{t('cachedInput')}</span><b>{tokens(report.total.cached_input)}</b></div>
      <div><span>{t('uncachedInput')}</span><b>{tokens(report.total.input)}</b></div>
      <div><span>{t('cacheWrite')}</span><b>{tokens(report.total.cache_write)}</b></div>
      <div><span>{t('output')}</span><b>{tokens(report.total.output)}</b></div>
      <div><span>{t('cacheSavings')}</span><b>{usd(report.cost.cache_savings)}</b></div>
    </section>

    <div class="sec mid">
      <span>{t('breakdown')}</span>
      <span class="seg sm">
        <button aria-pressed={breakdown === 'models'} onclick={() => (breakdown = 'models')}>{t('models')}</button>
        <button aria-pressed={breakdown === 'days'} onclick={() => (breakdown = 'days')}>{report.bin_minutes < 1440 ? t('hoursColumn') : t('daysColumn')}</button>
      </span>
    </div>
    <section class="panel table num">
      <div class="mrow hd"><span>#</span><span>{breakdown === 'models' ? t('models') : t('dateColumn')}</span><span>{metric === 'cost' ? t('cost') : 'Tokens'}</span><span>{t('shareColumn')}</span><span>{metric === 'cost' ? 'Tokens' : t('cost')}</span></div>
      {#each rows as r, i (r.key)}
        {@const v = rowValue(r)}
        <div class="mrow" title={r.title || null}>
          <span class="i">{i + 1}</span>
          <span class="mn">
            {#if r.product}<Logo kind={r.product} size={16} />{/if}
            <span class="t">{r.name}</span>
            <span class="u" style:width="{rowsTotal ? (v / rowsTotal) * 100 : 0}%" style:background={productColors[r.product] ?? 'var(--accent)'}></span>
          </span>
          <span>{r.thirdParty && metric === 'cost' ? '—' : show(v)}</span>
          <span class="muted">{rowsTotal ? percent((v / rowsTotal) * 100) : '—'}</span>
          <span class="muted">{rowOther(r)}</span>
        </div>
      {/each}
    </section>
  {/if}
{/if}

<style>
  p { margin: 0; }
  .small { font-size: 11px; }
  .controls { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .skel { height: 150px; background: var(--track); }
  .top { padding: 12px 14px 10px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 6px 8px; }
  .total { display: grid; min-width: 0; white-space: nowrap; }
  .figure { font: 600 28px/1 ui-rounded, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: -.02em; }
  .filters { display: flex; gap: 6px; margin-left: auto; }
  .filters select { font-size: 11.5px; padding: 2px 4px; max-width: 96px; }
  .products { display: grid; grid-template-columns: minmax(0, 1fr); }
  .prow { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 7px 14px; }
  .prow + .prow { border-top: 1px solid var(--line); }
  .nm { display: grid; line-height: 1.3; min-width: 0; }
  .nm b { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nm b .muted { font-weight: 400; font-size: 11px; }
  .nm > span { font-size: 11.5px; color: var(--muted); }
  .pv { font-weight: 600; font-size: 13px; }
  .kinds { display: grid; gap: 8px; }
  .stack { display: flex; gap: 2px; height: 7px; }
  .stack i { height: 100%; border-radius: 2px; }
  .legend { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 11px; color: var(--muted); }
  .legend span::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 2px; margin-right: 4px; background: var(--c); }
  .speed { display: flex; justify-content: space-between; gap: 8px; font-size: 11.5px; padding-top: 7px; border-top: 1px solid var(--line); }
  .stat { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .stat div { padding: 10px 12px; display: grid; gap: 1px; min-width: 0; }
  .stat div:not(:nth-child(3n + 1)) { border-left: 1px solid var(--line); }
  .stat div:nth-child(n + 4) { border-top: 1px solid var(--line); }
  .stat span { font-size: 10.5px; color: var(--muted); }
  .stat b { font-size: 15px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sec.mid { align-items: center; }
  .table { padding: 2px 12px 4px; display: grid; grid-template-columns: minmax(0, 1fr); }
  .mrow { display: grid; grid-template-columns: 16px minmax(0, 1fr) 66px 42px 48px; gap: 6px; align-items: center; font-size: 11.5px; padding: 6px 0; text-align: right; }
  .mrow + .mrow { border-top: 1px solid var(--line); }
  .mrow.hd { font-size: 10.5px; color: var(--muted); }
  .mrow.hd span:nth-child(2) { text-align: left; }
  .mrow .i { color: var(--faint); text-align: left; }
  .mn { position: relative; display: flex; align-items: center; gap: 6px; min-width: 0; text-align: left; padding-bottom: 4px; }
  .mn .t { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mn .u { position: absolute; left: 0; bottom: 0; height: 2px; border-radius: 1px; }
</style>
