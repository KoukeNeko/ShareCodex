// templates/account.html: the account card the console's overview and the
// public dashboard share, and their sort switch. The views mirror view.go's,
// and ../view.ts builds them from an overview. Times are Unix milliseconds;
// x positions are percentages of the chart's width.
import type { ActiveUser, MemberShare, ModelUsage } from '../../syncapi'
import type { Dict } from '../i18n'
import { compactTokens, formatFixed, html, percent, providerName, rfc3339, timeAs, timeText, tfh, when, width, type Safe } from './html'

export interface AccountView {
  provider: string
  label: string
  plan_type: string
  // five_hour and weekly are the windows' use for sorting by them; -1 when
  // unknown.
  five_hour: number
  weekly: number
  // hint is the masked email, shown only in the console.
  hint: string
  active_users: ActiveUser[]
  buckets: BucketView[]
}

export interface BucketView {
  name: string
  // no_quota is an account's last 5 hours shown for want of a quota
  // reading: models and chart, without shares of a quota.
  no_quota: boolean
  // expired is a window whose last reading has reset: its use is unknown.
  expired: boolean
  used_percent: number
  tone: string
  resets_at?: number
  observed_at: number
  members: MemberView[]
  unattributed: number
  models: ModelView[]
  third_party: ModelView[]
  chart?: ChartView
}

export interface MemberView extends MemberShare {
  over: boolean
  segments: { width: number; slot: string }[]
}

export interface ModelView extends ModelUsage {
  name: string
  via: string
  title: string
  slot: string
  // bar is the bar's length in percent.
  bar: number
}

export interface ChartView {
  amount: ChartMode
  cumulative: ChartMode
  resets: { x: number; at: number }[]
  ticks: number[]
  // tick_format and time_format are timeAs formats.
  tick_format: string
  time_format: string
  // bars is the JSON the page's script turns into the bars under the chart.
  bars: string
}

export interface ChartMode {
  lines: { path: string; slot: string; dashed: boolean }[]
  // top is the axis's top value; 0 when nothing was used.
  top: number
  points: ChartPoint[]
}

export interface ChartPoint {
  x: number
  w: number
  mid: number
  at: number
  until?: number
  rows: { tokens: string; name: string; via: string; slot: string; dashed: boolean }[]
}

// The SVG's view box is 1000 wide.
const svgX = (pct: number) => formatFixed((pct * 1000) / 100, 1)

export function accountCard(a: AccountView, t: Dict, admin: boolean): Safe {
  return html`
<section class="card" data-five-hour="${a.five_hour}" data-weekly="${a.weekly}">
  <div class="row">
    <h2>${providerName(a.provider)}</h2><span class="muted">${a.label}</span>
    ${a.plan_type && html`<span class="tag">${a.plan_type}</span>`}
    ${admin && a.hint && html`<span class="muted small">${a.hint}</span>`}
  </div>
  ${
    a.active_users.length > 0 &&
    html`
  <div class="row small" style="gap:6px">
    <span class="muted">${t.inUse}</span>
    ${a.active_users.map((u) => html`<span class="chip"${admin && html` title="${u.devices.join(', ')}"`}>${u.name}</span>`)}
  </div>
  `
  }
  ${!a.buckets.length && html`<p class="muted" style="margin:0">${t.noQuota}</p>`}
  ${a.buckets.map((b) => bucket(b, t, admin))}
</section>
`
}

function bucket(b: BucketView, t: Dict, admin: boolean): Safe {
  return html`
  <div class="bucket stack">
    <div class="row spread">
      <strong>${b.name}</strong>
      ${
        !b.no_quota &&
        html`<span class="num"><strong>${b.expired ? '—' : percent(b.used_percent)}</strong>
        <span class="muted small">${b.expired ? t.reset : b.resets_at != null && tfh(t.resetsAt, when(b.resets_at))}</span></span>`
      }
    </div>
    ${
      !b.no_quota &&
      html`
    ${!b.expired && html`<div class="meter"><i class="${b.tone}" style="width:${width(b.used_percent)}"></i></div>`}
    ${admin && html`<p class="muted small" style="margin:0">${tfh(t.updatedAt, when(b.observed_at))}</p>`}
    `
    }

    <div class="bucket-body${!b.expired && ' split'}">
    ${b.chart && chart(b.chart, t)}

    ${!b.expired && lists(b, t, admin)}
    </div>
  </div>
  `
}

function chart(c: ChartView, t: Dict): Safe {
  const modes: [string, ChartMode][] = [
    ['amount', c.amount],
    ['cumulative', c.cumulative],
  ]
  const tip = c.time_format
  return html`
    <div class="chart">
      <div class="row spread chart-head">
        <span class="muted small num"><span class="mode-amount">${c.amount.top ? compactTokens(c.amount.top) : '0'}</span><span class="mode-cumulative">${c.cumulative.top ? compactTokens(c.cumulative.top) : '0'}</span></span>
        <button type="button" class="toggle" data-cumulative aria-pressed="false">${t.cumulative}</button>
      </div>
      <div class="plot">
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label="${t.usageOverTime}">
          <line class="grid" x1="0" x2="1000" y1="3" y2="3"></line>
          <line class="grid" x1="0" x2="1000" y1="99" y2="99"></line>
          ${c.resets.map((r) => html`<line class="reset" x1="${svgX(r.x)}" x2="${svgX(r.x)}" y1="0" y2="100"></line>`)}
          ${modes.map(
            ([name, m]) => html`<g class="mode-${name}">
            ${m.points.map((p, i) => html`<rect class="hit" data-i="${i}" x="${svgX(p.x)}" y="0" width="${svgX(p.w)}" height="100"></rect>`)}
            ${m.lines.map((l) => html`<path class="line c${l.slot}${l.dashed && ' dashed'}" d="${l.path}"></path>`)}
          </g>`,
          )}
        </svg>
        ${modes.map(
          ([name, m]) => html`<div class="tips mode-${name}">${m.points.map(
            (p) => html`
          <div class="tip${p.mid > 50 && ' flip'}" style="left:${width(p.mid)}" hidden>
            <span class="muted" data-dt="${rfc3339(p.at)}"${p.until != null && html` data-dt-until="${rfc3339(p.until)}"`} data-f="${tip}">${timeText(tip, p.at)}${p.until != null && '–' + timeText(tip, p.until)}</span>
            ${p.rows.map((r) => html`<span class="tip-row"><i class="c${r.slot}${r.dashed && ' dashed'}"></i><strong>${r.tokens}</strong><span class="muted">${r.name}</span>${r.via && html`<span class="via">${r.via}</span>`}</span>`)}
          </div>`,
          )}
        </div>`,
        )}
        ${c.resets.map((r) => html`<span class="reset-label num${r.x < 8 && ' right'}" style="left:${width(r.x)}">${timeAs(tip, r.at)}</span>`)}
      </div>
      <div class="ticks muted small num">${c.ticks.map((at) => html`<span>${timeAs(c.tick_format, at)}</span>`)}</div>
      <div class="bars" data-bars="${c.bars}"></div>
    </div>
    `
}

function lists(b: BucketView, t: Dict, admin: boolean): Safe {
  const modelRow = (m: ModelView, third: boolean) => html`
        <tr>
          <td title="${m.title}"><i class="swatch${third && ' dashed'} c${m.slot}"></i>${m.name}${m.via && html` <span class="via">${m.via}</span>`}</td>
          <td class="num">${m.requests}</td><td class="num">${compactTokens(m.tokens)}</td>${
            third ? html`<td></td>` : html`<td class="num">${!b.no_quota && percent(m.used_percent)}</td>`
          }
          <td class="barcol"><div class="meter thin"><i class="seg c${m.slot}" style="width:${width(m.bar)}"></i></div></td>
        </tr>
      `
  return html`
    <div class="bucket-lists stack">
    ${
      !b.no_quota &&
      html`
    <div class="table-wrap"><table class="small">
      <thead><tr><th>${t.member}</th><th class="num">${t.estimatedUsage}</th><th class="num">${t.allotted}</th><th class="barcol"></th></tr></thead>
      <tbody>
      ${b.members.map(
        (m) => html`
        <tr>
          <td>${m.name}${m.over && html` <span class="tag warn">${t.overAllotment}</span>`}</td>
          <td class="num">${percent(m.used_percent)}</td>
          <td class="num muted">${percent(m.allotted_percent)}</td>
          <td class="barcol"><div class="meter thin">${m.segments.map((s) => html`<i class="seg c${s.slot}" style="width:${width(s.width)}"></i>`)}<b style="left:${width(m.allotted_percent)}"></b></div></td>
        </tr>
        ${admin && memberDevices(m)}
      `,
      )}
      ${
        b.unattributed > 0 &&
        html`
        <tr class="muted"><td>${t.unattributed}</td><td class="num">${percent(b.unattributed)}</td><td></td>
          <td class="barcol"><div class="meter thin"><i class="muted-bar" style="width:${width(b.unattributed)}"></i></div></td></tr>
      `
      }
      </tbody>
    </table></div>
    `
    }

    ${
      b.models.length > 0 &&
      html`
    <div class="table-wrap"><table class="small">
      <thead><tr><th>${t.model}</th><th class="num">${t.requests}</th><th class="num">${t.tokens}</th><th class="num">${!b.no_quota && t.estimatedUsage}</th><th class="barcol"></th></tr></thead>
      <tbody>
      ${b.models.map((m) => modelRow(m, false))}
      </tbody>
    </table></div>
    `
    }

    ${
      b.third_party.length > 0 &&
      html`
    <div class="table-wrap"><table class="small">
      <thead><tr><th>${t.thirdPartyModels}</th><th class="num">${t.requests}</th><th class="num">${t.tokens}</th><th class="num"></th><th class="barcol"></th></tr></thead>
      <tbody>
      ${b.third_party.map((m) => modelRow(m, true))}
      </tbody>
    </table></div>
    `
    }
    </div>
    `
}

// memberDevices lists a member's devices under them: with their shares when
// there are several, by name alone when there is one.
function memberDevices(m: MemberView): Safe {
  if (m.devices.length > 1) {
    return html`${m.devices.map(
      (d) => html`
        <tr class="sub muted"><td>${d.name}</td><td class="num">${percent(d.used_percent)}</td><td></td>
          <td class="barcol"><div class="meter thin"><i class="muted-bar" style="width:${width(d.used_percent)}"></i></div></td></tr>
        `,
    )}`
  }
  return html`${m.devices.map(
    (d) => html`
        <tr class="sub muted"><td colspan="4">${d.name}</td></tr>
        `,
  )}`
}

export function sortNav(t: Dict): Safe {
  return html`
<nav class="periods" aria-label="${t.sortBy}">
  <button type="button" data-sort="custom" aria-pressed="true">${t.sortCustom}</button>
  <button type="button" data-sort="fiveHour" aria-pressed="false">${t.fiveHour}</button>
  <button type="button" data-sort="weekly" aria-pressed="false">${t.weekly}</button>
</nav>
`
}
