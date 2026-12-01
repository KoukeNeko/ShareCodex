// templates/dashboard.html, dashboardusage.html and dashboardcapacity.html:
// the public dashboard's pages.
import type { Period } from '../../query/usage'
import type * as api from '../../syncapi'
import type { Dict } from '../i18n'
import { accountCard, sortNav, type AccountView } from './account'
import { capacityReport, rangeInputs } from './capacity'
import { html, rfc3339, tf, tfh, urlQuery, when, type Safe } from './html'
import { usageNav, usageReport, type UsageData } from './usage'

// PublicData is what every dashboard page shows. Admins see the dashboard
// before it is published, with a notice.
export interface PublicData {
  generated_at: number
  preview: boolean
}

function head(t: Dict, title: string, p: PublicData, controls: Safe | false | undefined): Safe {
  return html`
<div class="row spread">
  <h1>${title}</h1>
  <div class="row">
    <span class="muted small">${tfh(t.updatedAt, when(p.generated_at))}</span>
    ${controls}
  </div>
</div>
${p.preview && html`<p class="notice">${t.previewNote}</p>`}
`
}

const noAccounts = (t: Dict) => html`
<div class="card"><p class="muted" style="margin:0">${t.noAccounts}</p></div>
`

export function dashboard(t: Dict, p: PublicData, accounts: AccountView[]): Safe {
  return html`
${head(t, t.dashboard, p, accounts.length > 0 && sortNav(t))}
${
  accounts.length > 0
    ? html`
<div class="cells accounts" data-sort-list>
${accounts.map((a) => accountCard(a, t, false))}
</div>
`
    : noAccounts(t)
}
`
}

export function dashboardUsage(t: Dict, p: PublicData, u: UsageData): Safe {
  return html`
${head(t, t.navUsage, p, usageNav(t, u))}
${usageReport(t, u)}
`
}

export interface DashboardCapacityData {
  path: string
  period: string
  periods: Period[]
  // accounts are the public overview's, under their public names;
  // account_id is the one the report is of, empty when there is none to
  // show.
  accounts: { id: string; name: string }[]
  account_id: string
  report?: api.CapacityReport
}

export function dashboardCapacity(t: Dict, p: PublicData, d: DashboardCapacityData): Safe {
  const r = d.report
  // An account link keeps the range of the report shown.
  const range =
    d.period === 'custom' && r
      ? html`&amp;from=${urlQuery(rfc3339(Date.parse(r.start)))}&amp;to=${urlQuery(rfc3339(Date.parse(r.end)))}`
      : html`&amp;period=${urlQuery(d.period)}`
  const controls =
    r &&
    html`
    <nav class="periods" aria-label="${t.capacity}">
      ${d.periods.map(
        (pd) =>
          html`<a href="${d.path}?account=${urlQuery(d.account_id)}&amp;period=${urlQuery(pd.id)}" class="${pd.id === d.period && 'active'}">${pd.days ? tf(t.days, pd.days) : tf(t.hours, pd.hours)}</a>`,
      )}
    </nav>
    <form class="range${r.period === 'custom' && ' active'}" method="get" action="${d.path}" data-local-times>
      <input type="hidden" name="account" value="${d.account_id}">
      ${rangeInputs(t, r)}
      <button class="small" type="submit">${t.apply}</button>
    </form>
    `
  return html`
${head(t, t.capacity, p, controls)}
${
  d.accounts.length > 0 &&
  html`
<nav class="periods" aria-label="${t.navAccounts}">
  ${d.accounts.map(
    (a) =>
      html`<a href="${d.path}?account=${urlQuery(a.id)}${range}" class="${a.id === d.account_id && 'active'}">${a.name}</a>`,
  )}
</nav>
`
}
${r ? capacityReport(t, r) : noAccounts(t)}
`
}
