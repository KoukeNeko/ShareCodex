// templates/plans.html
import type { PlanInterval } from '../../account'
import type { Dict } from '../i18n'
import { codeText, html, js, urlPath, when, type Safe } from './html'

// PlanForm is the form as last submitted, so a refused one stays filled in.
export interface PlanForm {
  plan: string
  precision: string
  reason: string
  // effective_local and ended_local are the browser's own date and time
  // fields, in its time zone.
  effective_local: string
  ended_local: string
}

export interface PlansData {
  account: { id: string; label: string }
  plans: PlanInterval[]
  // choices are the plans to pick from; empty for a provider whose plans are
  // not known, which type one in.
  choices: string[]
  form: PlanForm
}

export function plans(t: Dict, data: PlansData): Safe {
  const id = urlPath(data.account.id)
  const form = data.form
  const selected = (on: boolean) => on && html` selected`
  return html`
<div class="row spread" style="align-items: baseline; margin-bottom: 1rem;">
  <div>
    <p class="muted small" style="margin: 0;"><a class="back" href="/admin/accounts">← ${t.navAccounts}</a></p>
    <h1 style="margin: 4px 0 0 0;">${data.account.label} · ${t.planHistory}</h1>
  </div>
  <a class="button" href="/admin/accounts/${id}/capacity">${t.capacity}</a>
</div>

<section class="card" style="margin-bottom: 1.5rem;">
  <div class="table-wrap"><table>
    <thead><tr><th>${t.plan}</th><th>${t.effectiveAt}</th><th>${t.endedAt}</th><th>${t.reason}</th><th>${t.precision}</th><th></th></tr></thead>
    <tbody>
    ${
      data.plans.length
        ? data.plans.map(
            (p) => html`
      <tr>
        <td><strong>${p.plan_type}</strong></td>
        <td>${when(p.effective_at)}</td>
        <td>${p.ended_at != null ? when(p.ended_at) : html`<span class="tag">${t.inUse}</span>`}</td>
        <td class="muted">${p.reason || '—'}</td>
        <td><span class="tag">${codeText(t, 'precision', p.precision)}</span></td>
        <td style="text-align:right">
          <form class="inline" method="post" action="/admin/accounts/${id}/plans/${urlPath(p.id)}/delete" onsubmit="return confirm(${js(t.deletePlanConfirm)})">
            <button class="danger" type="submit">${t.delete}</button>
          </form>
        </td>
      </tr>
    `,
          )
        : html`
      <tr><td colspan="6" class="muted">—</td></tr>
    `
    }
    </tbody>
  </table></div>
</section>

<section class="card">
  <h2>${t.addPlanInterval}</h2>
  <form class="stack" method="post" action="/admin/accounts/${id}/plans" data-local-times>
    <div class="row" style="flex-wrap: wrap; gap: 12px;">
      <div style="flex: 1; min-width: 140px;">
        <label class="muted small" style="display: block; margin-bottom: 4px;">${t.plan}</label>
        ${
          data.choices.length
            ? html`
        <select name="plan_type" required style="width: 100%;">
          ${data.choices.map((c) => html`<option value="${c}"${selected(c === form.plan)}>${c}</option>`)}
        </select>
        `
            : html`
        <input type="text" name="plan_type" value="${form.plan}" required style="width: 100%;">
        `
        }
      </div>
      <div style="flex: 1; min-width: 180px;">
        <label class="muted small" style="display: block; margin-bottom: 4px;">${t.effectiveAt}</label>
        <input type="datetime-local" name="effective_local" value="${form.effective_local}" data-instant="effective_at" required style="width: 100%;">
        <input type="hidden" name="effective_at">
      </div>
      <div style="flex: 1; min-width: 180px;">
        <label class="muted small" style="display: block; margin-bottom: 4px;">${t.endedAt}</label>
        <input type="datetime-local" name="ended_local" value="${form.ended_local}" data-instant="ended_at" style="width: 100%;">
        <input type="hidden" name="ended_at">
      </div>
      <div style="flex: 1; min-width: 140px;">
        <label class="muted small" style="display: block; margin-bottom: 4px;">${t.precision}</label>
        <select name="precision" style="width: 100%;">
          <option value="confirmed"${selected(form.precision === 'confirmed')}>${codeText(t, 'precision', 'confirmed')}</option>
          <option value="inferred"${selected(form.precision === 'inferred')}>${codeText(t, 'precision', 'inferred')}</option>
        </select>
      </div>
      <div style="flex: 2; min-width: 200px;">
        <label class="muted small" style="display: block; margin-bottom: 4px;">${t.reason}</label>
        <input type="text" name="reason" value="${form.reason}" style="width: 100%;">
      </div>
    </div>
    <div class="row" style="justify-content: flex-end; margin-top: 8px;">
      <button class="primary" type="submit">${t.savePlan}</button>
    </div>
  </form>
</section>
`
}
