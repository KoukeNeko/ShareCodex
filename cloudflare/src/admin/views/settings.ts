// templates/settings.html
import type { Dict } from '../i18n'
import { html, type Safe } from './html'

export interface SettingsData {
  public_dashboard: boolean
  dashboard_url: string
}

export function settings(t: Dict, data: SettingsData): Safe {
  const on = data.public_dashboard
  return html`
<h1>${t.navSettings}</h1>
<form class="card" method="post" action="/admin/settings">
  <div class="row spread">
    <h2>${t.publicDashboard}</h2>
    ${on ? html`<span class="tag">${t.published}</span>` : html`<span class="tag off">${t.notPublished}</span>`}
  </div>
  <p class="muted" style="margin:0">${t.publicNote}</p>
  <label class="row"><input type="checkbox" name="public_dashboard"${on && html` checked`}> ${t.publish}</label>
  <div class="row spread">
    <span class="row">${on && html`<a href="/dashboard">${data.dashboard_url}</a>`}<a href="/dashboard">${t.preview}</a></span>
    <button class="primary" type="submit">${t.save}</button>
  </div>
</form>
`
}
