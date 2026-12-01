// templates/login.html
import type { Dict } from '../i18n'
import { html, type Safe } from './html'

export function login(t: Dict): Safe {
  return html`
<form class="card" method="post" action="/admin/login" style="max-width:380px;width:100%;justify-self:center;margin-top:64px;border:1px solid var(--line)">
  <h1>${t.loginTitle}</h1>
  <input type="password" name="password" placeholder="${t.password}" autocomplete="current-password" required autofocus>
  <button class="primary" type="submit">${t.login}</button>
</form>
`
}
