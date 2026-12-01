// templates/people.html
import { tokens } from '../../query/usage'
import type { UsageTotals } from '../../syncapi'
import type { Dict } from '../i18n'
import { compactTokens, html, js, tf, tfh, urlPath, urlQuery, usd, when, type Safe } from './html'

export interface PersonRow {
  id: string
  display_name: string
  active_devices: number
  last_seen_at: number | null
  // month is their usage over the last 30 days.
  month: UsageTotals
}

// InviteView is a join link, shown once on the page that created it.
export interface InviteView {
  person: string
  link: string
  expires: number
}

export interface PeopleData {
  people: PersonRow[]
  invite?: InviteView
}

export function people(t: Dict, data: PeopleData): Safe {
  const invite = data.invite
  return html`
<h1>${t.navPeople}</h1>
${
  invite &&
  html`
<section class="card invite">
  <h2>${tf(t.inviteTitle, invite.person)}</h2>
  <input type="text" readonly value="${invite.link}" onfocus="this.select()">
  <p class="muted small" style="margin:0">${tfh(t.inviteNote, when(invite.expires))}</p>
</section>
`
}
<section class="card">
  <form class="row" method="post" action="/admin/people">
    <input class="grow" type="text" name="name" placeholder="${t.name}" maxlength="50" required>
    <button class="primary" type="submit">${t.addPerson}</button>
  </form>
  <div class="table-wrap"><table>
    <thead><tr><th>${t.name}</th><th class="num">${t.devices}</th><th class="num">${t.lastSeen}</th><th class="num">${t.totalTokens} · ${t.last30Days}</th><th class="num">${t.estCost}</th><th></th></tr></thead>
    <tbody>
    ${
      data.people.length
        ? data.people.map(
            (p) => html`
      <tr>
        <td><a class="member-link" href="/admin/usage?member=${urlQuery(p.id)}">${p.display_name}</a></td>
        <td class="num">${p.active_devices}</td>
        <td class="num muted">${when(p.last_seen_at)}</td>
        <td class="num">${compactTokens(tokens(p.month))}</td>
        <td class="num">${usd(p.month.cost_usd)}</td>
        <td class="actions">
          <form class="inline" method="post" action="/admin/people/${urlPath(p.id)}/invite"><button type="submit">${t.createInvite}</button></form>
          <form class="inline" method="post" action="/admin/people/${urlPath(p.id)}/delete" onsubmit="return confirm(${js(t.deletePersonConfirm)})"><button class="danger" type="submit">${t.delete}</button></form>
        </td>
      </tr>
    `,
          )
        : html`
      <tr><td colspan="6" class="muted">${t.noPeople}</td></tr>
    `
    }
    </tbody>
  </table></div>
</section>
`
}
