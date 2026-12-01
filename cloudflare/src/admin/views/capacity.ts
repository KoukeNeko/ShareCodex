// templates/capacity.html and capacityreport.html: an account's capacity
// report, which the console and the public dashboard share.
import { BASIS_DERIVED, BASIS_INSUFFICIENT, FIT_BORDERLINE, FIT_OVER } from '../../quota/capacity'
import type * as api from '../../syncapi'
import { capacityCharts, type CapacityBucket, type CapacityChart } from '../capacitychart'
import type { Dict } from '../i18n'
import { bucketName } from '../view'
import { codeText, compactTokens, formatFixed, formatG, html, percent, rfc3339, tf, timeAs, timeText, urlPath, usd, when, width, type Safe } from './html'

const time = (t: string | undefined) => (t != null ? Date.parse(t) : undefined)
const svgX = (pct: number) => formatFixed((pct * 1000) / 100, 1)

export function capacity(t: Dict, r: api.CapacityReport): Safe {
  const id = urlPath(r.account_id)
  const preset = (period: string, label: string) =>
    html`<a href="/admin/accounts/${id}/capacity?period=${period}" class="${r.period === period && 'active'}">${label}</a>`
  return html`
<div class="row spread">
  <div>
    <a class="back" href="/admin/accounts">← ${t.navAccounts}</a>
    <h1>${r.account_label} · ${t.capacity}</h1>
  </div>
  <div class="row">
    <a class="button secondary small" href="/admin/accounts/${id}/plans">${t.planHistory}</a>
    <nav class="periods" aria-label="${t.capacity}">
      ${preset('24h', tf(t.hours, 24))}
      ${preset('7d', tf(t.days, 7))}
      ${preset('30d', tf(t.days, 30))}
    </nav>
    <form class="range${r.period === 'custom' && ' active'}" method="get" action="/admin/accounts/${id}/capacity" data-local-times>
      ${rangeInputs(t, r)}
      <button class="small" type="submit">${t.apply}</button>
    </form>
  </div>
</div>

${capacityReport(t, r)}
`
}

// rangeInputs are a custom range form's fields, which the page's script
// fills in the viewer's zone from the report's span.
export function rangeInputs(t: Dict, r: api.CapacityReport): Safe {
  return html`<input type="datetime-local" aria-label="${t.start}" data-instant="from" data-utc="${rfc3339(Date.parse(r.start))}" required>
      <input type="hidden" name="from">
      <input type="datetime-local" aria-label="${t.end}" data-instant="to" data-utc="${rfc3339(Date.parse(r.end))}" required>
      <input type="hidden" name="to">`
}

// basisTag and fitTag mark where a capacity came from and how a replay's
// peak reads.
function basisTag(t: Dict, basis: string): Safe {
  const tone = { [BASIS_DERIVED]: ' warn', [BASIS_INSUFFICIENT]: ' off' }[basis] ?? ''
  return html`<span class="tag${tone}">${codeText(t, 'basis', basis)}</span>`
}

function fitTag(t: Dict, fit: string | undefined): Safe {
  const tone = { [FIT_BORDERLINE]: ' warn', [FIT_OVER]: ' danger' }[fit ?? ''] ?? ''
  return html`<span class="tag${tone}">${codeText(t, 'fit', fit ?? '')}</span>`
}

const planCell = (t: Dict, plan: string) => (plan ? html`<strong>${plan}</strong>` : html`<span class="muted">${t.unknownPlan}</span>`)

const empty = (colspan: number, text = '—') => html`
      <tr><td colspan="${colspan}" class="muted">${text}</td></tr>
    `

// rows lists rows, or a dash in a row of its own when there are none.
function rows<T>(items: T[] | null, colspan: number, row: (item: T) => Safe): Safe {
  return items?.length ? html`${items.map(row)}` : empty(colspan)
}

function nameCell(name: string, member: boolean): Safe {
  return html`<td>${member && '↳ '}${member ? name : html`<strong>${name}</strong>`}</td>`
}

function fiveHourRow(t: Dict, name: string, member: boolean, five: api.FiveHourResult): Safe {
  return html`
<tr${member && html` class="muted"`}>
  ${nameCell(name, member)}
  <td>${basisTag(t, five.basis)}</td>
  ${
    five.basis === BASIS_INSUFFICIENT
      ? html`<td class="muted" colspan="9">—</td>`
      : html`
  <td class="num">${usd(five.capacity_usd)}</td>
  <td class="num">${five.windows}</td>
  <td class="num">${five.hit_windows}</td>
  <td>${when(time(five.first_hit))}</td>
  <td class="num">${percent(five.peak_percent)}</td>
  <td class="num">${percent(five.blocked_percent)}</td>
  <td class="num">${percent(five.rolling_peak_percent)}</td>
  <td class="num">${percent(five.rolling_p50_percent)} / ${percent(five.rolling_p95_percent)}</td>
  <td>${fitTag(t, five.fit)}</td>
  `
  }
</tr>
`
}

function weeklyRow(t: Dict, name: string, member: boolean, week: api.WeeklyResult): Safe {
  return html`
<tr${member && html` class="muted"`}>
  ${nameCell(name, member)}
  <td>${basisTag(t, week.basis)}</td>
  ${
    week.basis === BASIS_INSUFFICIENT
      ? html`<td class="muted" colspan="4">—</td>`
      : html`
  <td class="num">${usd(week.capacity_usd)}</td>
  <td class="num">${week.hit_windows}</td>
  <td class="num">${percent(week.peak_percent)}</td>
  <td>${fitTag(t, week.fit)}</td>
  `
  }
</tr>
`
}

export function capacityReport(t: Dict, r: api.CapacityReport): Safe {
  const d = r.demand
  return html`
<div class="cells tiles">
  <div class="tile"><span class="label">${t.totalTokens}</span><strong class="num">${compactTokens(d.tokens)}</strong></div>
  <div class="tile"><span class="label">${t.estCost}</span><strong class="num">${usd(d.cost_usd)}</strong></div>
  <div class="tile"><span class="label">${t.requests}</span><strong class="num">${d.requests}</strong></div>
  <div class="tile"><span class="label">${t.rollingPeak}</span><strong class="num">${usd(d.rolling_peak_usd)}</strong>${d.rolling_peak_usd !== 0 && html`<span class="muted small">${when(Date.parse(d.rolling_peak_at))}</span>`}</div>
</div>

<section class="card">
  <h2>${t.navPeople}</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.member}</th><th class="num">${t.tokens}</th><th class="num">${t.requests}</th><th class="num">${t.estCost}</th><th class="num">${t.rollingPeak}</th></tr></thead>
    <tbody>
    ${
      r.members.length
        ? r.members.map(
            (m) => html`
      <tr><td>${m.name}</td><td class="num">${compactTokens(m.tokens)}</td><td class="num">${m.requests}</td><td class="num">${usd(m.cost_usd)}</td><td class="num">${usd(m.rolling_peak_usd)}</td></tr>
    `,
          )
        : empty(5, t.noPeople)
    }
    </tbody>
  </table></div>
</section>

${r.reason ? html`<section class="card"><p class="muted" style="margin:0">${codeText(t, 'reason', r.reason)}</p></section>` : analysis(t, r)}
`
}

function analysis(t: Dict, r: api.CapacityReport): Safe {
  return html`
<section class="card">
  <h2>${t.planHistory}</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.plan}</th><th>${t.effectiveAt}</th><th>${t.endedAt}</th><th>${t.precision}</th></tr></thead>
    <tbody>
    ${rows(
      r.plans,
      4,
      (p) => html`
      <tr><td><strong>${p.plan_type}</strong></td><td>${when(Date.parse(p.effective_at))}</td><td>${p.ended_at != null ? when(Date.parse(p.ended_at)) : html`<span class="tag">${t.inUse}</span>`}</td><td><span class="tag">${codeText(t, 'precision', p.precision)}</span></td></tr>
    `,
    )}
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>${t.calibration}</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.limit}</th><th>${t.plan}</th><th class="num">${t.samples}</th><th class="num">${t.rate}</th><th class="num">${t.range}</th><th class="num">${t.capacityColumn}</th></tr></thead>
    <tbody>
    ${rows(
      r.calibration,
      6,
      (c) => html`
      <tr>
        <td>${bucketName(c.bucket, 0, t)}</td>
        <td><strong>${c.plan}</strong></td>
        <td class="num">${c.samples}</td>
        <td class="num">${formatG(c.rate, 3)}</td>
        <td class="num">${formatG(c.rate_min, 3)}–${formatG(c.rate_max, 3)}</td>
        <td class="num">${usd(c.capacity_usd)}</td>
      </tr>
    `,
    )}
    </tbody>
  </table></div>
  ${r.multiples.map(
    (m) => html`
  <p class="muted small" style="margin:0">${bucketName(m.bucket, 0, t)} · Max 20x / Max 5x · ${t.observedMultiple} <span class="num">${formatFixed(m.observed, 2)}</span>${m.official !== 0 && html` · ${t.officialMultiple} <span class="num">${formatFixed(m.official, 0)}</span>`}</p>
  `,
  )}
</section>

<section class="card">
  <h2>${t.observedWindows}</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.start}</th><th>${t.plan}</th><th class="num">${t.actual}</th><th class="num">${t.predicted}</th><th class="num">${t.estCost}</th><th>${t.atLimit}</th><th></th></tr></thead>
    <tbody>
    ${rows(
      r.windows,
      7,
      (w) => html`
      <tr>
        <td>${when(Date.parse(w.start))}</td>
        <td>${planCell(t, w.plan)}</td>
        <td class="num">${percent(w.max_percent)}</td>
        <td class="num">${w.predicted_percent != null ? percent(w.predicted_percent) : '—'}</td>
        <td class="num">${usd(w.cost_usd)}</td>
        <td>${w.saturated ? when(time(w.first_full)) : '—'}</td>
        <td>${w.limit_hit && html`<span class="tag danger">${t.limitLogged}</span> `}${w.excluded && html`<span class="tag off">${codeText(t, 'excluded', w.excluded)}</span>`}</td>
      </tr>
    `,
    )}
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>${t.saturation}</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.limit}</th><th>${t.plan}</th><th class="num">${t.windows}</th><th class="num">${t.atLimit}</th><th class="num">${t.loggedLimits}</th></tr></thead>
    <tbody>
    ${rows(
      r.saturation,
      5,
      (s) => html`
      <tr>
        <td>${bucketName(s.bucket, 0, t)}</td>
        <td>${planCell(t, s.plan)}</td>
        <td class="num">${s.windows}</td>
        <td class="num">${s.saturated}</td>
        <td class="num">${s.hits}</td>
      </tr>
    `,
    )}
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>${t.loggedLimits}</h2>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.loggedAt}</th><th>${t.limit}</th><th></th><th>${t.plan}</th><th>${t.member}</th></tr></thead>
    <tbody>
    ${rows(
      r.limit_hits,
      5,
      (h) => html`
      <tr>
        <td>${when(Date.parse(h.at))}</td>
        <td><span class="tag${h.kind === 'provider429' && ' off'}">${codeText(t, 'limitKind', h.kind)}</span></td>
        <td class="muted">${codeText(t, 'limitEvidence', h.evidence ?? '')}</td>
        <td>${planCell(t, h.plan)}</td>
        <td>${h.member}</td>
      </tr>
    `,
    )}
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>${t.scenarios} · ${t.fiveHour}</h2>
  <div class="stack">${capacityCharts(r, t, 'fiveHour').map((c) => capacityChart(t, c))}</div>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.scenario}</th><th></th><th class="num">${t.capacityColumn}</th><th class="num">${t.windows}</th><th class="num">${t.limitHits}</th><th>${t.firstHit}</th><th class="num">${t.peak}</th><th class="num">${t.blocked}</th><th class="num">${t.rollingPeak}</th><th class="num">P50 / P95</th><th></th></tr></thead>
    <tbody>
    ${r.scenarios.map(
      (sc) => html`
      ${fiveHourRow(t, codeText(t, 'scenario', sc.id), false, sc.five_hour)}
      ${sc.members?.map((m) => fiveHourRow(t, m.name, true, m.five_hour))}
    `,
    )}
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>${t.scenarios} · ${t.weekly}</h2>
  <div class="stack">${capacityCharts(r, t, 'weekly').map((c) => capacityChart(t, c))}</div>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.scenario}</th><th></th><th class="num">${t.capacityColumn}</th><th class="num">${t.limitHits}</th><th class="num">${t.peak}</th><th></th></tr></thead>
    <tbody>
    ${r.scenarios.map(
      (sc) => html`
      ${weeklyRow(t, codeText(t, 'scenario', sc.id), false, sc.weekly)}
      ${sc.members?.map((m) => weeklyRow(t, m.name, true, m.weekly))}
    `,
    )}
    </tbody>
  </table></div>
  ${r.scenarios.map(
    (sc) =>
      sc.weekly.windows.length > 0 &&
      html`
  <details class="small muted">
    <summary>${codeText(t, 'scenario', sc.id)} · ${t.formula}</summary>
    <p>${t.formulaCapacity}</p>
    <div class="table-wrap"><table>
      <thead><tr><th>${t.start}</th><th class="num">${t.peak}</th><th>${t.atLimit}</th></tr></thead>
      <tbody>
      ${sc.weekly.windows.map((w) => html`<tr><td>${when(Date.parse(w.start))}</td><td class="num">${percent(w.peak_percent)}</td><td>${when(time(w.hit_at))}</td></tr>`)}
      </tbody>
    </table></div>
  </details>
  `,
  )}
  <p class="muted small" style="margin:0">${t.replayNote}</p>
</section>
`
}

const bucketLabel = (t: Dict, bucket: CapacityBucket) => (bucket === 'weekly' ? t.weekly : t.fiveHour)

function capacityChart(t: Dict, c: CapacityChart): Safe {
  const tip = c.time_format
  return html`
<div class="chart">
  <div class="row spread chart-head">
    <strong class="small">${c.title}</strong>
    <span class="muted small num">${c.top}%</span>
  </div>
  <div class="plot">
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label="${c.title} · ${bucketLabel(t, c.bucket)}">
      ${c.plans.map((p) => p.shade && html`<rect class="band" x="${svgX(p.x)}" y="0" width="${svgX(p.w)}" height="100"></rect>`)}
      <line class="grid" x1="0" x2="1000" y1="${c.yzero}" y2="${c.yzero}"></line>
      <line class="border" x1="0" x2="1000" y1="${c.y80}" y2="${c.y80}"></line>
      <line class="cap" x1="0" x2="1000" y1="${c.y100}" y2="${c.y100}"></line>
      ${c.limits.map((l) => html`<line class="limit" x1="${svgX(l.x)}" x2="${svgX(l.x)}" y1="0" y2="100"></line>`)}
      <g class="series">
        ${c.points.map((p, i) => html`<rect class="hit" data-i="${i}" x="${svgX(p.x)}" y="0" width="${svgX(p.w)}" height="100"></rect>`)}
        ${c.lines.map((l) => html`<path class="line c${l.slot}" d="${l.path}"></path>`)}
        ${c.actual && html`<path class="dots" d="${c.actual}"></path>`}
      </g>
    </svg>
    <div class="tips series">${c.points.map(
      (p) => html`
      <div class="tip${p.mid > 50 && ' flip'}" style="left:${width(p.mid)}" hidden>
        <span class="muted" data-dt="${rfc3339(p.at)}" data-f="${tip}">${timeText(tip, p.at)}</span>
        ${p.rows.map((r) => html`<span class="tip-row"><i class="c${r.slot}"></i><strong>${r.tokens}</strong><span class="muted">${r.name}</span></span>`)}
      </div>`,
    )}
    </div>
    ${c.plans.map((p) => html`<span class="reset-label right num" style="left:${width(p.x)}">${p.plan}</span>`)}
  </div>
  <div class="ticks muted small num">${c.ticks.map((at) => html`<span>${timeAs(c.tick_format, at)}</span>`)}</div>
  <div class="legend muted small">
    ${c.lines.map((l) => html`<span><i class="swatch c${l.slot}"></i>${l.name}</span>`)}
    ${c.actual && html`<span><i class="swatch dot cx"></i>${t.actual}</span>`}
    ${c.limits.length > 0 && html`<span><i class="swatch limit"></i>${t.limitLogged}</span>`}
    <span><i class="swatch cap"></i>100%</span>
    <span><i class="swatch border"></i>${c.borderline}%</span>
  </div>
</div>
`
}
