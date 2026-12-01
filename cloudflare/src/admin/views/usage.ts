// templates/usage.html and report.html: a usage report and its period
// switch, which the console and the public dashboard share.
import type { Person } from '../../core'
import { tokens, type ModelLine, type Period, type UsageLine, type UsageReport } from '../../query/usage'
import type { UsageTotals } from '../../syncapi'
import type { Dict } from '../i18n'
import { modelName } from '../view'
import { compactTokens, html, percent, providerName, tf, urlQuery, usd, type Safe } from './html'

// UsageData is a usage report and its period switch, which links to path.
export interface UsageData {
  path: string
  period: string
  periods: Period[]
  report: UsageReport
  // member is set when the report is one member's.
  member: Person | null
  // show_devices lists a member's devices by name, which only the console
  // may.
  show_devices: boolean
}

export const tokensOf = (u: UsageTotals) => compactTokens(tokens(u))
export const inputOf = (u: UsageTotals) => compactTokens(u.input + u.cached_input + u.cache_write)

export function cachedOf(u: UsageTotals): number {
  const input = u.input + u.cached_input + u.cache_write
  return input > 0 ? (u.cached_input / input) * 100 : 0
}

export function usage(t: Dict, u: UsageData): Safe {
  return html`
<div class="row spread">
  <h1>${t.navUsage}</h1>
  ${usageNav(t, u)}
</div>
${usageReport(t, u)}
`
}

export function usageNav(t: Dict, u: UsageData): Safe {
  return html`
<nav class="periods" aria-label="${t.navUsage}">
    ${u.periods.map(
      (p) =>
        html`<a href="${u.path}?period=${urlQuery(p.id)}${u.member && html`&amp;member=${urlQuery(u.member.id)}`}" class="${p.id === u.period && 'active'}">${p.days ? tf(t.days, p.days) : tf(t.hours, p.hours)}</a>`,
    )}
  </nav>
`
}

const totalsCells = (u: UsageTotals) =>
  html`<td class="num">${tokensOf(u)}</td><td class="num detail">${inputOf(u)}</td><td class="num detail">${compactTokens(u.output)}</td><td class="num">${u.requests}</td>`

function modelCell(m: ModelLine): Safe {
  const [name, via, title] = modelName(m.model, m.gateway)
  return html`<td title="${title}">${name}${via && html` <span class="via">${via}</span>`}</td>`
}

function lines<T>(rows: T[], row: (r: T) => Safe, t: Dict): Safe {
  return rows.length
    ? html`${rows.map(row)}`
    : html`
      <tr><td colspan="6" class="muted">${t.noUsage}</td></tr>
    `
}

const head = (t: Dict, first: string, cost = true) =>
  html`<thead><tr><th>${first}</th><th class="num">${t.totalTokens}</th><th class="num detail">${t.input}</th><th class="num detail">${t.output}</th><th class="num">${t.requests}</th>${cost && html`<th class="num">${t.estCost}</th>`}</tr></thead>`

export function usageReport(t: Dict, u: UsageData): Safe {
  const r = u.report
  return html`
${
  u.member &&
  html`
<div class="row spread">
  <h2 style="margin:0">${u.member.display_name}</h2>
  <a class="back" href="${u.path}?period=${urlQuery(u.period)}">${t.allMembers}</a>
</div>
`
}
<div class="cells tiles">
  <div class="tile"><span class="label">${t.totalTokens}</span><strong class="num">${tokensOf(r.total)}</strong></div>
  <div class="tile"><span class="label">${t.input}</span><strong class="num">${inputOf(r.total)}</strong><span class="muted small">${tf(t.cachedShare, percent(cachedOf(r.total)))}</span></div>
  <div class="tile"><span class="label">${t.output}</span><strong class="num">${compactTokens(r.total.output)}</strong></div>
  <div class="tile"><span class="label">${t.estCost}</span><strong class="num">${usd(r.total.cost_usd)}</strong></div>
  <div class="tile"><span class="label">${t.requests}</span><strong class="num">${r.total.requests}</strong></div>
</div>

${
  !u.member &&
  html`
<section class="card">
  <h2>${t.navPeople}</h2>
  <div class="table-wrap"><table>
    ${head(t, t.member)}
    <tbody>
    ${lines(
      r.members,
      (m: UsageLine) => html`
      <tr><td><a class="member-link" href="${u.path}?period=${urlQuery(u.period)}&amp;member=${urlQuery(m.id)}">${m.name}</a></td>${totalsCells(m.totals)}<td class="num">${usd(m.totals.cost_usd)}</td></tr>
    `,
      t,
    )}
    </tbody>
  </table></div>
</section>
`
}

<section class="card">
  <h2>${t.navAccounts}</h2>
  <div class="table-wrap"><table>
    ${head(t, t.account)}
    <tbody>
    ${lines(
      r.accounts,
      (a: UsageLine) => html`
      <tr><td>${providerName(a.provider)} <span class="muted">${a.name}</span></td>${totalsCells(a.totals)}<td class="num">${usd(a.totals.cost_usd)}</td></tr>
    `,
      t,
    )}
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>${t.models}</h2>
  <div class="table-wrap"><table>
    ${head(t, t.model)}
    <tbody>
    ${lines(
      r.models,
      (m: ModelLine) => html`
      <tr>${modelCell(m)}${totalsCells(m.totals)}<td class="num">${usd(m.totals.cost_usd)}</td></tr>
    `,
      t,
    )}
    </tbody>
  </table></div>
</section>

${
  u.show_devices &&
  u.member &&
  html`
<section class="card">
  <h2>${t.devices}</h2>
  <div class="table-wrap"><table>
    ${head(t, t.device)}
    <tbody>
    ${lines(
      r.device_lines,
      (d: UsageLine) => html`
      <tr><td>${d.name}</td>${totalsCells(d.totals)}<td class="num">${usd(d.totals.cost_usd)}</td></tr>
    `,
      t,
    )}
    </tbody>
  </table></div>
</section>
`
}

${
  r.third_party.length > 0 &&
  html`
<section class="card">
  <h2>${t.thirdPartyModels}</h2>
  <div class="table-wrap"><table>
    ${head(t, t.model, false)}
    <tbody>
    ${r.third_party.map((m) => html`
      <tr>${modelCell(m)}${totalsCells(m.totals)}</tr>
    `)}
    </tbody>
  </table></div>
</section>
`
}
`
}
