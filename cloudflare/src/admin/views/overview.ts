// templates/overview.html
import type { UsageTotals } from '../../syncapi'
import type { Dict } from '../i18n'
import { accountCard, sortNav, type AccountView } from './account'
import { compactTokens, html, percent, tf, usd, type Safe } from './html'
import { cachedOf, inputOf, tokensOf } from './usage'

export interface OverviewData {
  day: UsageTotals
  month: UsageTotals
  accounts: AccountView[]
}

export function overview(t: Dict, d: OverviewData): Safe {
  return html`
<div class="row spread">
  <h1>${t.navOverview}</h1>
  ${d.accounts.length > 0 && sortNav(t)}
</div>
<section class="card">
  <div class="table-wrap"><table class="stats">
    <thead><tr><th></th><th class="num">${tf(t.hours, 24)}</th><th class="num">${t.last30Days}</th></tr></thead>
    <tbody>
      <tr class="total"><th>${t.totalTokens}</th><td class="num">${tokensOf(d.day)}</td><td class="num">${tokensOf(d.month)}</td></tr>
      <tr><th>${t.input}</th>
        <td class="num">${inputOf(d.day)}<span class="cached muted">${tf(t.cachedShare, percent(cachedOf(d.day)))}</span></td>
        <td class="num">${inputOf(d.month)}<span class="cached muted">${tf(t.cachedShare, percent(cachedOf(d.month)))}</span></td></tr>
      <tr><th>${t.output}</th><td class="num">${compactTokens(d.day.output)}</td><td class="num">${compactTokens(d.month.output)}</td></tr>
      <tr><th>${t.estCost}</th><td class="num">${usd(d.day.cost_usd)}</td><td class="num">${usd(d.month.cost_usd)}</td></tr>
      <tr><th>${t.requests}</th><td class="num">${d.day.requests}</td><td class="num">${d.month.requests}</td></tr>
    </tbody>
  </table></div>
</section>
${
  d.accounts.length > 0
    ? html`
<div class="cells" data-sort-list>
${d.accounts.map((a) => accountCard(a, t, true))}
</div>
`
    : html`
<div class="card"><p class="muted" style="margin:0">${t.noAccounts}</p></div>
`
}
`
}
