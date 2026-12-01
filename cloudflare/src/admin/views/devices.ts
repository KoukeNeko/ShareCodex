// templates/devices.html
import { tokens } from '../../query/usage'
import type { DeviceRow } from '../../storage/reads'
import type { UsageTotals } from '../../syncapi'
import type { Dict } from '../i18n'
import { compactTokens, html, js, urlPath, when, type Safe } from './html'

export interface DeviceView extends DeviceRow {
  online: boolean
  // signed_in names the accounts the device is signed in to now.
  signed_in: string[]
  month: UsageTotals
}

export function devices(t: Dict, rows: DeviceView[]): Safe {
  return html`
<h1>${t.navDevices}</h1>
<section class="card">
  <div class="table-wrap"><table>
    <thead><tr><th>${t.member}</th><th>${t.device}</th><th>${t.platform}</th><th>${t.signedInTo}</th><th class="num">${t.totalTokens} · ${t.last30Days}</th><th class="num">${t.lastSeen}</th><th></th></tr></thead>
    <tbody>
    ${
      rows.length
        ? rows.map(
            (d) => html`
      <tr>
        <td>${d.person_name}</td>
        <td>${d.name}${d.online && html` <span class="tag">${t.online}</span>`}</td>
        <td class="muted">${d.platform}</td>
        <td class="small">${d.signed_in.length ? d.signed_in.map((a, i) => html`${i > 0 && html`<br>`}${a}`) : html`<span class="muted">—</span>`}</td>
        <td class="num">${compactTokens(tokens(d.month))}</td>
        <td class="num muted">${when(d.last_seen_at)}</td>
        <td style="text-align:right">
          ${
            d.revoked_at != null
              ? html`<span class="tag off">${t.revoked}</span>`
              : html`
          <form class="inline" method="post" action="/admin/devices/${urlPath(d.id)}/revoke" onsubmit="return confirm(${js(t.revokeConfirm)})">
            <button class="danger" type="submit">${t.revoke}</button>
          </form>`
          }
        </td>
      </tr>
    `,
          )
        : html`
      <tr><td colspan="7" class="muted">${t.noDevices}</td></tr>
    `
    }
    </tbody>
  </table></div>
</section>
`
}
