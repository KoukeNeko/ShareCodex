<script lang="ts">
  // A line per series over equal bins, each filled down to the axis. Hovering
  // shows a bin's values.
  let { bins, series, format, labelOf }: {
    bins: number
    series: { key: string; name: string; color: string; values: number[] }[]
    format: (v: number) => string
    labelOf: (bin: number) => string
  } = $props()

  let width = $state(0)
  let hover = $state<number | null>(null)
  const height = 74
  const axisWidth = 34
  const plot = $derived(Math.max(0, width - axisWidth))
  const max = $derived(Math.max(...series.flatMap((s) => s.values), 0))
  const x = (i: number) => (bins > 1 ? (i / (bins - 1)) * plot : plot / 2)
  const y = (v: number) => height - 2 - (max ? (v / max) * (height - 6) : 0)

  function path(values: number[]): string {
    let d = `M${x(0)},${y(values[0] ?? 0)}`
    for (let i = 0; i < bins - 1; i++) {
      const mx = (x(i) + x(i + 1)) / 2
      d += ` C${mx},${y(values[i] ?? 0)} ${mx},${y(values[i + 1] ?? 0)} ${x(i + 1)},${y(values[i + 1] ?? 0)}`
    }
    return d
  }

  function move(e: PointerEvent) {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect()
    hover = bins > 1 ? Math.round(((e.clientX - box.left) / box.width) * (bins - 1)) : 0
  }

  const labels = $derived(bins > 2 ? [0, Math.floor((bins - 1) / 2), bins - 1] : [0, bins - 1])
</script>

<div class="chart" bind:clientWidth={width}>
  <div class="plot">
    <span class="yaxis num"><span>{format(max)}</span><span>{format(max / 2)}</span><span>0</span></span>
    {#if plot > 0}
      <svg width={plot} {height} viewBox="0 0 {plot} {height}" role="img" onpointermove={move} onpointerleave={() => (hover = null)}>
        <line x1="0" x2={plot} y1="4" y2="4" class="grid" />
        <line x1="0" x2={plot} y1={4 + (height - 6) / 2} y2={4 + (height - 6) / 2} class="grid" />
        {#each series as s, i (s.key)}
          <path d="{path(s.values)} L{x(bins - 1)},{height} L{x(0)},{height}Z" fill={s.color} fill-opacity={i === 0 ? 0.14 : 0.12} />
          <path d={path(s.values)} fill="none" stroke={s.color} stroke-width="1.6" />
        {/each}
        {#if hover !== null}<line x1={x(hover)} x2={x(hover)} y1="0" y2={height} class="cursor" />{/if}
      </svg>
    {/if}
  </div>
  <div class="xaxis num">
    {#each labels as i (i)}<span>{labelOf(i)}</span>{/each}
  </div>
  {#if hover !== null}
    <div class="tip num" style:left="{Math.min(Math.max(axisWidth + x(hover), 70), width - 70)}px">
      <b>{labelOf(hover)}</b>
      {#each series as s (s.key)}<span><i style:background={s.color}></i>{s.name} {format(s.values[hover] ?? 0)}</span>{/each}
    </div>
  {/if}
</div>

<style>
  .chart { position: relative; display: grid; gap: 2px; }
  .plot { display: grid; grid-template-columns: 30px 1fr; gap: 4px; }
  svg { display: block; overflow: visible; }
  .yaxis { display: flex; flex-direction: column; justify-content: space-between; font-size: 9.5px; color: var(--faint); text-align: right; height: 74px; }
  .grid { stroke: var(--line); }
  .cursor { stroke: var(--muted); stroke-width: 1; }
  .xaxis { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--faint); margin-left: 34px; }
  .tip { position: absolute; top: -6px; transform: translate(-50%, -100%); display: grid; gap: 1px; padding: 5px 8px; border-radius: 7px; background: var(--text); color: var(--share-bg); font-size: 11px; white-space: nowrap; pointer-events: none; z-index: 2; }
  .tip i { display: inline-block; width: 7px; height: 7px; border-radius: 2px; margin-right: 4px; }
</style>
