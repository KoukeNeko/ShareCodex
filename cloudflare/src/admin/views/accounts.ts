// templates/accounts.html
import type { Person } from '../../core'
import type { Dict } from '../i18n'
import { html, js, percent, providerName, tf, urlPath, weight, type Safe } from './html'

export interface MemberRow {
  person_id: string
  name: string
  weight: number
  allotted_percent: number
}

export interface AccountRow {
  id: string
  provider: string
  label: string
  hint: string
  plan_type: string
  members: MemberRow[]
  // others are the members not on the account, who can be added.
  others: Person[]
}

export function accounts(t: Dict, rows: AccountRow[]): Safe {
  if (!rows.length) {
    return html`
<h1>${t.navAccounts}</h1>
<div class="card"><p class="muted" style="margin:0">${t.noAccounts}</p></div>
`
  }
  return html`
<h1>${t.navAccounts}</h1>
<form id="account-order" method="post" action="/admin/accounts/order" hidden></form>
<div class="cells" data-reorder="account-order">
${rows.map((a) => accountCell(t, a))}
</div>
`
}

function accountCell(t: Dict, a: AccountRow): Safe {
  const id = urlPath(a.id)
  return html`
<section class="card" data-id="${a.id}">
  <div class="row spread">
    <div class="row"><button type="button" class="grip" data-grip aria-label="${t.reorder}" title="${t.reorder}">⠿</button><h2>${providerName(a.provider)}</h2>${a.plan_type && html`<span class="tag">${a.plan_type}</span>`}<span class="muted small">${a.hint}</span></div>
    <div class="row">
      <a class="button secondary small" href="/admin/accounts/${id}/plans">${t.planHistory}</a>
      <a class="button secondary small" href="/admin/accounts/${id}/capacity">${t.capacity}</a>
      <form class="row" method="post" action="/admin/accounts/${id}/label">
        <input class="grow" type="text" name="label" value="${a.label}" maxlength="50" required aria-label="${t.accountName}">
        <button type="submit">${t.rename}</button>
      </form>
      <form class="inline" method="post" action="/admin/accounts/${id}/delete" onsubmit="return confirm(${js(t.deleteAccountConfirm)})">
        <button class="danger" type="submit">${t.delete}</button>
      </form>
    </div>
  </div>
  <form class="stack" method="post" action="/admin/accounts/${id}/shares">
    <div class="table-wrap"><table>
      <thead><tr><th>${t.member}</th><th>${t.weight}</th><th>${t.allotted}</th></tr></thead>
      <tbody>
      ${
        a.members.length
          ? a.members.map(
              (m) => html`
        <tr>
          <td>${m.name}</td>
          <td><input type="number" name="weight.${m.person_id}" value="${weight(m.weight)}" min="0" max="100" step="any" aria-label="${tf(t.weightFor, m.name)}"></td>
          <td class="num">${m.weight === 0 ? html`<span class="tag off">${t.notAllotted}</span>` : percent(m.allotted_percent)}</td>
        </tr>
      `,
            )
          : html`
        <tr><td colspan="3" class="muted">${t.noPeople}</td></tr>
      `
      }
      ${
        a.others.length > 0 &&
        html`
        <tr>
          <td><select name="add_person" aria-label="${t.addMember}"><option value="">${t.addMember}</option>${a.others.map((p) => html`<option value="${p.id}">${p.display_name}</option>`)}</select></td>
          <td><input type="number" name="add_weight" value="1" min="0" max="100" step="any" aria-label="${t.newMemberWeight}"></td>
          <td></td>
        </tr>
      `
      }
      </tbody>
    </table></div>
    <div class="row" style="justify-content:flex-end">
      <button class="primary" type="submit">${t.saveShares}</button>
    </div>
  </form>
</section>
`
}
