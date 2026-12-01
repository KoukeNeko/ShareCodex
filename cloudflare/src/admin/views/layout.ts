// The page every console and dashboard page is laid out in, ported from
// internal/server/admin/templates/layout.html. Its styles and scripts are
// copied as they are.
import { LANGUAGES, type Dict } from '../i18n'
import { html, Safe, urlPath, urlQuery } from './html'

export interface LayoutPage {
  lang: string
  t: Dict
  // title and error are already translated.
  title: string
  error: string
  nav: string
  authed: boolean
  // public is a dashboard page, which anyone may see once published.
  public: boolean
  // here is the GET path of the current page, for the language switch.
  here: string
  version: string
}

export function layout(p: LayoutPage, content: Safe): string {
  const t = p.t
  const navLink = (href: string, nav: string, label: string) => html`<a href="${urlPath(href)}" class="${p.nav === nav ? 'active' : ''}">${label}</a>`
  return html`<!DOCTYPE html>
<html lang="${p.lang === 'zh-TW' ? 'zh-Hant-TW' : 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${p.title} · ${p.public ? 'ShareCodex' : t.appTitle}</title>
<link rel="icon" href="/icons/icon-192.png" type="image/png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
${p.public ? publicHead : ''}
${styles}
${headScript}
</head>
<body>
<div class="page">
<div class="frame${p.public ? ' wide' : ''}">
<header>
  <div class="bar">
    <span class="brand">ShareCodex</span>
    ${
      p.authed
        ? html`
    <nav>
      ${navLink('/admin/', 'overview', t.navOverview)}
      ${navLink('/admin/usage', 'usage', t.navUsage)}
      ${navLink('/admin/people', 'people', t.navPeople)}
      ${navLink('/admin/accounts', 'accounts', t.navAccounts)}
      ${navLink('/admin/devices', 'devices', t.navDevices)}
      ${navLink('/admin/settings', 'settings', t.navSettings)}
    </nav>
    `
        : p.public
          ? html`
    <nav>
      ${navLink('/dashboard', 'dashboard', t.navOverview)}
      ${navLink('/dashboard/usage', 'dashboardUsage', t.navUsage)}
      ${navLink('/dashboard/capacity', 'dashboardCapacity', t.capacity)}
    </nav>
    `
          : html`<span class="spacer"></span>`
    }
    <nav class="langs" aria-label="${t.language}">
      ${LANGUAGES.map((l) => html`<a href="/lang/${urlPath(l.id)}?next=${urlQuery(p.here)}" class="${l.id === p.lang ? 'active' : ''}" lang="${l.id}">${l.label}</a>`)}
    </nav>
    ${
      p.authed
        ? html`
    <form class="inline" method="post" action="/admin/logout"><button class="link">${t.logout}</button></form>
    `
        : ''
    }
  </div>
</header>
<main>
  ${p.error ? html`<p class="error" role="alert">${p.error}</p>` : ''}
  ${content}
</main>
<footer class="bar">
  <span class="num">ShareCodex ${p.version === 'dev' ? 'dev' : 'v' + p.version}</span>
  <span class="spacer"></span>
  <a href="https://github.com/KoukeNeko/ShareCodex">GitHub</a>
</footer>
</div>
</div>
${scripts}
${p.public ? publicScript : ''}
</script>
</body>
</html>
`.html
}

const publicHead = new Safe(`<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#fafaf9" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0c0c0d" media="(prefers-color-scheme: dark)">`)

const styles = new Safe(`<style>
/* Straight lines: square corners, hairline rules between sections instead
   of floating cards, and monospace labels. */
:root {
  --bg: #fafaf9; --surface: #fafaf9; --text: #141414; --muted: #6d6d6a; --line: #dcdcd7; --grid: rgb(0 0 0 / .035);
  --track: #ebebe6; --accent: #2f5bd3; --accent-soft: #e2e8f8; --warn: #a86200; --warn-soft: #f8ead3; --danger: #c4312b;
  /* Model colors in the desktop popup's slot order. */
  --model-1: #2a78d6; --model-2: #eb6834; --model-3: #1baf7a; --model-4: #eda100; --model-other: #9aa1ad;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0c0c0d; --surface: #0c0c0d; --text: #ececee; --muted: #8b8c93; --line: #27282c; --grid: rgb(255 255 255 / .03);
    --track: #1d1e22; --accent: #7b93ff; --accent-soft: #1c2340; --warn: #f0a640; --warn-soft: #33270f; --danger: #f06a63;
    --model-1: #3987e5; --model-2: #d95926; --model-3: #199e70; --model-4: #c98500; --model-other: #6b7280;
    color-scheme: dark;
  }
}
* { box-sizing: border-box; border-radius: 0; }
html, body { min-height: 100%; }
/* The header's corner marks stand 4px outside the frame. Where the frame
   meets the window's edge, the page clips them itself: clipping on the root
   still counts them in the page's width on phones, which then open zoomed
   in and scroll sideways. */
.page { overflow-x: clip; }
body { margin: 0; color: var(--text); background-color: var(--bg);
  background-image: linear-gradient(var(--grid) 1px, transparent 1px), linear-gradient(90deg, var(--grid) 1px, transparent 1px);
  background-size: 48px 48px;
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", sans-serif; }
.frame { max-width: 1120px; min-height: 100vh; margin: 0 auto; background: var(--bg);
  border-left: 1px solid var(--line); border-right: 1px solid var(--line); display: flex; flex-direction: column; }
.frame.wide { max-width: 1760px; }
header { position: relative; border-bottom: 1px solid var(--line); }
/* Marks where the header's rule meets the frame's sides. */
header::before, header::after { content: ""; position: absolute; bottom: -4px; width: 7px; height: 7px;
  background: var(--bg); border: 1px solid var(--muted); z-index: 1; }
header::before { left: -4px; }
header::after { right: -4px; }
.bar { padding: 0 24px; display: flex; align-items: stretch; gap: 16px; height: 52px; }
.brand { font: 600 13px var(--mono); letter-spacing: .08em; text-transform: uppercase; display: flex; align-items: center; }
nav { display: flex; gap: 0; flex: 1; min-width: 0; }
/* The page links scroll sideways when they run out of room, without a
   scrollbar: Windows draws one even for a pixel of overflow. */
.bar > nav:not(.langs) { overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
nav a { color: var(--muted); text-decoration: none; padding: 0 12px; white-space: nowrap; display: flex; align-items: center;
  font: 12.5px var(--mono); letter-spacing: .04em; }
nav a:hover { color: var(--text); }
/* Drawn inside the link, so nothing overflows the header. */
nav a.active { color: var(--text); box-shadow: inset 0 -1px 0 var(--text); }
nav.langs { flex: none; }
/* Too narrow for one row: the page links take a row of their own. */
@media (max-width: 860px) {
  .bar { flex-wrap: wrap; height: auto; row-gap: 0; }
  .bar > .brand, .bar > nav.langs, .bar > form.inline { height: 48px; }
  .bar > .brand { flex: 1; }
  .bar > nav:not(.langs) { order: 1; flex-basis: calc(100% + 48px); margin: 0 -24px; padding: 0 12px; height: 40px; border-top: 1px solid var(--line); }
}
.spacer { flex: 1; }
/* Its rule overlaps the last band's when the page fills the frame, and has
   the header's marks at the frame's sides. */
footer { position: relative; margin-top: -1px; border-top: 1px solid var(--line); }
footer::before, footer::after { content: ""; position: absolute; top: -4px; width: 7px; height: 7px;
  background: var(--bg); border: 1px solid var(--muted); }
footer::before { left: -4px; }
footer::after { right: -4px; }
footer.bar { align-items: center; height: 48px; font: 12px var(--mono); letter-spacing: .04em; color: var(--muted); }
footer a { color: inherit; text-decoration: none; }
footer a:hover { color: var(--text); }
.bar > form.inline { display: flex; align-items: center; }
main { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; }
/* Each block of a page is a band between rules. */
main > * { padding: 20px 24px; border-bottom: 1px solid var(--line); margin: 0; min-width: 0; }
h1 { font-size: 22px; font-weight: 600; letter-spacing: -.01em; margin: 0; }
h2 { font-size: 15px; font-weight: 600; margin: 0; }
.card { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 14px; min-width: 0; }
.stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.spread { justify-content: space-between; }
.muted { color: var(--muted); }
.small { font-size: 12.5px; }
.num { font-family: var(--mono); font-variant-numeric: tabular-nums; }
.error { color: var(--danger); }
.tag { font: 10.5px/1.6 var(--mono); letter-spacing: .06em; text-transform: uppercase; padding: 0 6px;
  border: 1px solid currentColor; color: var(--accent); white-space: nowrap; }
.tag.warn { color: var(--warn); }
.tag.danger { color: var(--danger); }
.tag.off { color: var(--muted); }
table { width: 100%; border-collapse: collapse; }
.table-wrap { overflow-x: auto; }
th, td { text-align: left; padding: 8px 8px; border-bottom: 1px solid var(--line); vertical-align: middle; }
th:first-child, td:first-child { padding-left: 0; }
th:last-child, td:last-child { padding-right: 0; }
th { font: 500 11px var(--mono); letter-spacing: .06em; text-transform: uppercase; color: var(--muted); white-space: nowrap; }
tr:last-child td, tr:last-child th { border-bottom: none; }
th.num, td.num { text-align: right; }
td.actions { text-align: right; white-space: nowrap; }
input[type=text], input[type=password], input[type=number], input[type=datetime-local], select {
  font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line); padding: 6px 9px; }
input[type=number] { width: 84px; font-family: var(--mono); }
input:focus, select:focus { outline: 1px solid var(--accent); outline-offset: -1px; border-color: var(--accent); }
input.grow { flex: 1; min-width: 0; }
button { font: 12.5px var(--mono); letter-spacing: .02em; color: inherit; background: var(--bg); border: 1px solid var(--line);
  padding: 6px 12px; cursor: pointer; white-space: nowrap; }
button:hover { border-color: var(--text); }
button.primary { background: var(--text); border-color: var(--text); color: var(--bg); }
button.danger { color: var(--danger); }
button.danger:hover { border-color: var(--danger); }
button.link { border: none; background: none; color: var(--muted); padding: 0 0 0 8px; }
button.link:hover { color: var(--text); }
form.inline { display: inline; margin: 0; }
.meter { position: relative; display: flex; height: 6px; background: var(--track); }
.meter.thin { height: 4px; }
.meter > i { display: block; flex: none; height: 100%; background: var(--accent); }
.meter > i.warn { background: var(--warn); }
.meter > i.danger { background: var(--danger); }
.meter > i.seg { background: currentColor; }
.meter > i.muted-bar { background: var(--muted); opacity: .6; }
.meter > b { position: absolute; top: -3px; bottom: -3px; width: 1px; background: var(--text); }
.invite { box-shadow: inset 2px 0 0 var(--accent); }
.invite input { width: 100%; font-family: var(--mono); }
.c1 { color: var(--model-1); } .c2 { color: var(--model-2); } .c3 { color: var(--model-3); } .c4 { color: var(--model-4); } .co { color: var(--model-other); }
.chip { border: 1px solid var(--line); padding: 0 6px; }
.via { font: 10px var(--mono); letter-spacing: .04em; color: var(--muted); border: 1px solid var(--line); padding: 0 4px; }
td:has(> .swatch) { white-space: nowrap; }
.swatch { display: inline-block; width: 8px; height: 8px; margin-right: 8px; background: currentColor; }
.swatch.dashed { height: 2px; vertical-align: middle; background: repeating-linear-gradient(90deg, currentColor 0 3px, transparent 3px 5px); }
.bucket { padding-top: 14px; border-top: 1px solid var(--line); }
td.barcol, th.barcol { width: 30%; min-width: 90px; }
/* On a phone the numbers keep the width; the bars repeat them. */
@media (max-width: 600px) {
  td.barcol, th.barcol { display: none; }
  /* Headings such as ESTIMATED USAGE take two lines rather than pushing
     the table wider than the screen. */
  th { white-space: normal; }
  th, td { padding-left: 6px; padding-right: 6px; }
  /* Total tokens stays; its input and output split waits for a wider screen. */
  th.detail, td.detail { display: none; }
  /* Long model names break at their hyphens, beside their swatch. */
  td:has(> .swatch) { white-space: normal; overflow-wrap: anywhere; }
}
tr.sub td:first-child { padding-left: 20px; }
tr.sub td { border-bottom: none; padding-top: 2px; padding-bottom: 2px; font-size: 12px; }
.chart { display: grid; gap: 4px; }
.chart-head { min-height: 26px; }
.plot { position: relative; height: 140px; border-left: 1px solid var(--line); border-right: 1px solid var(--line); }
.plot svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.plot line.grid { stroke: var(--line); vector-effect: non-scaling-stroke; }
.plot line.reset { stroke: var(--muted); stroke-dasharray: 3 3; vector-effect: non-scaling-stroke; }
.plot path.line { fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.plot path.dashed { stroke-dasharray: 4 3; }
.plot rect.hit { fill: transparent; }
.plot rect.hit.on { fill: var(--track); }
.tip { position: absolute; top: 0; z-index: 1; transform: translateX(8px); display: grid; gap: 2px; padding: 6px 8px;
  background: var(--bg); border: 1px solid var(--line); font: 11px var(--mono); white-space: nowrap; pointer-events: none; }
.tip[hidden] { display: none; }
.tip.flip { transform: translateX(calc(-100% - 8px)); }
.tip-row { display: flex; align-items: center; gap: 6px; }
.tip-row i { flex: none; width: 10px; height: 2px; background: currentColor; }
.tip-row i.dashed { background: repeating-linear-gradient(90deg, currentColor 0 3px, transparent 3px 5px); }
.bars { display: grid; gap: 4px; }
.chart .bars .plot { height: 40px; }
.bars svg rect.seg { fill: currentColor; pointer-events: none; }
.bars svg rect.third { opacity: .5; }
.bars svg rect.bhit { fill: transparent; }
.bars svg rect.bhit.on { fill: var(--track); }
.tip.under { top: calc(100% + 4px); left: 0; right: 0; transform: none; }
.tip-head { display: flex; justify-content: space-between; gap: 12px; }
.reset-label { position: absolute; top: 0; transform: translateX(calc(-100% - 4px)); font: 10.5px var(--mono); color: var(--muted); pointer-events: none; white-space: nowrap; }
.reset-label.right { transform: translateX(4px); }
/* The capacity charts: the use a replay predicts against the limit. */
.ca { color: var(--accent); } .cx { color: var(--text); }
.plot rect.band { fill: var(--track); }
.plot line.cap { stroke: var(--danger); opacity: .5; vector-effect: non-scaling-stroke; }
.plot line.border { stroke: var(--warn); opacity: .6; stroke-dasharray: 2 4; vector-effect: non-scaling-stroke; }
.plot line.limit { stroke: var(--danger); stroke-width: 2; vector-effect: non-scaling-stroke; }
.plot path.dots { fill: none; stroke: var(--text); stroke-width: 4; stroke-linecap: round; opacity: .7; vector-effect: non-scaling-stroke; }
.legend { display: flex; flex-wrap: wrap; gap: 2px 14px; }
.swatch.dot { border-radius: 50%; }
.swatch.limit { width: 2px; height: 10px; background: var(--danger); }
.swatch.cap { height: 2px; vertical-align: middle; background: var(--danger); opacity: .5; }
.swatch.border { height: 2px; vertical-align: middle; background: repeating-linear-gradient(90deg, var(--warn) 0 2px, transparent 2px 4px); }
.ticks { display: flex; justify-content: space-between; }
/* The chart draws one mode at a time; the toggle switches every chart. */
.mode-cumulative { display: none; }
.cumulative .mode-cumulative { display: revert; }
.cumulative .mode-amount { display: none; }
button.toggle { padding: 2px 10px; font-size: 11.5px; color: var(--muted); }
button.toggle[aria-pressed=true] { color: var(--bg); background: var(--text); border-color: var(--text); }
table.stats tr.total td { font-size: 18px; font-weight: 600; }
.cached { display: block; font-size: 11.5px; }
/* Cells that share their rules: each draws its right and bottom one, and
   the rules at the outer edges are clipped, so an empty spot in the last
   row stays blank. */
.cells { display: grid; gap: 0; padding: 0; overflow: clip; }
.cells > * { padding: 20px 24px; box-shadow: 1px 0 0 var(--line), 0 1px 0 var(--line); }
.tiles { grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
.tile { display: grid; gap: 4px; align-content: start; }
.tile .label { font: 11px var(--mono); letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.tile strong { font: 600 22px var(--mono); }
/* A window's chart and its lists side by side once the card is wide
   enough for both, as on the dashboard; stacked otherwise. */
.card { container-type: inline-size; }
.bucket-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
@container (min-width: 1200px) {
  .bucket-body.split { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 40px; align-items: start; }
  .bucket-body.split .plot { height: 200px; }
}
nav.periods { flex: none; display: flex; border: 1px solid var(--line); }
nav.periods a { padding: 4px 12px; font-size: 12px; border: none; margin: 0; }
nav.periods a + a { border-left: 1px solid var(--line); }
nav.periods a.active, nav.periods button[aria-pressed=true] { background: var(--text); color: var(--bg); }
nav.periods button { border: none; background: none; color: var(--muted); padding: 4px 12px; font-size: 12px; }
nav.periods button + button { border-left: 1px solid var(--line); }
form.range { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
form.range input[type=datetime-local] { font-size: 12px; padding: 3px 6px; }
form.range.active input[type=datetime-local] { border-color: var(--text); }
button.grip { border: none; background: none; padding: 0 4px; color: var(--muted); cursor: grab; touch-action: none; font-size: 15px; line-height: 1; }
button.grip:hover { color: var(--text); }
.dragging { outline: 1px solid var(--accent); outline-offset: -1px; position: relative; z-index: 1; }
.notice { background: var(--warn-soft); }
a { color: var(--accent); }
/* A member's name in a table reads as text and underlines on hover; the way
   back to everyone's usage sits quiet like the navigation. */
a.member-link { color: inherit; text-decoration: none; }
a.member-link:hover { text-decoration: underline; text-underline-offset: 3px; }
a.back { color: var(--muted); text-decoration: none; font-size: 12px; }
a.back:hover { color: var(--text); }
</style>`)

const headScript = new Safe(`<script>
// Apply the remembered chart mode before the page draws.
try { if (localStorage.getItem('sharecodex.cumulative') === '1') document.documentElement.classList.add('cumulative') } catch (e) { /* storage blocked: the default mode */ }
</script>`)

// The closing </script> is the layout's: the public page's refresh script
// joins the same element.
const scripts = new Safe(`<script>
// Show times in the viewer's time zone; the server wrote them in its own.
(function () {
  var pad = function (n) { return (n < 10 ? '0' : '') + n }
  var clock = function (d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()) }
  var day = function (d) { return (d.getMonth() + 1) + '/' + d.getDate() }
  var formats = {
    datetime: function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + clock(d) },
    clock: clock,
    day: day,
    dayclock: function (d) { return day(d) + ' ' + clock(d) },
  }
  var localize = function (root) {
    root.querySelectorAll('[data-dt]').forEach(function (el) {
      var format = formats[el.getAttribute('data-f')]
      var d = new Date(el.getAttribute('data-dt'))
      if (!format || isNaN(d)) return
      var until = el.getAttribute('data-dt-until')
      el.textContent = format(d) + (until ? '–' + format(new Date(until)) : '')
    })
  }
  localize(document)
  document.addEventListener('sharecodex:refresh', function () { localize(document.querySelector('main')) })
})();

// The date and time fields are in this browser's time zone, which the
// server cannot know; a form submits the instant they name, and a field the
// server gave an instant shows it in this zone.
(function () {
  var pad = function (n) { return (n < 10 ? '0' : '') + n }
  document.querySelectorAll('input[data-utc]').forEach(function (local) {
    var at = new Date(local.getAttribute('data-utc'))
    if (isNaN(at)) return
    local.value = at.getFullYear() + '-' + pad(at.getMonth() + 1) + '-' + pad(at.getDate()) + 'T' + pad(at.getHours()) + ':' + pad(at.getMinutes())
  })
  document.querySelectorAll('form[data-local-times]').forEach(function (form) {
    form.addEventListener('submit', function () {
      form.querySelectorAll('input[data-instant]').forEach(function (local) {
        var at = new Date(local.value)
        form.elements[local.getAttribute('data-instant')].value = local.value && !isNaN(at) ? at.toISOString() : ''
      })
    })
  })
})();

// A chart's tip for the point under the pointer; a tap shows it on a phone,
// and a tap elsewhere hides it.
(function () {
  var shown = null
  var hide = function () {
    if (!shown) return
    shown.tip.hidden = true
    shown.hit.classList.remove('on')
    shown = null
  }
  var show = function (hit) {
    var tips = hit.closest('.plot').querySelector('.tips.' + hit.parentNode.getAttribute('class'))
    var tip = tips && tips.children[+hit.getAttribute('data-i')]
    if (!tip || (shown && shown.tip === tip)) return
    hide()
    tip.hidden = false
    // Kept inside the chart where the screen is too narrow for it.
    tip.style.marginLeft = ''
    var plot = tip.parentNode.parentNode.getBoundingClientRect(), box = tip.getBoundingClientRect()
    var shift = Math.max(plot.left - box.left, Math.min(0, plot.right - box.right))
    if (shift) tip.style.marginLeft = shift + 'px'
    hit.classList.add('on')
    shown = { tip: tip, hit: hit }
  }
  var track = function (e) {
    var hit = e.target.closest && e.target.closest('rect.hit')
    if (hit) show(hit)
    else if (e.type === 'pointerdown' || e.pointerType === 'mouse') hide()
  }
  document.addEventListener('pointermove', track)
  document.addEventListener('pointerdown', track)
  document.addEventListener('sharecodex:refresh', hide)
})();

// Bars under a chart: each model's tokens in every hour, or every day on a
// chart of days, of this browser's time zone, on the chart's time axis.
(function () {
  var NS = 'http://www.w3.org/2000/svg', H = 40, W = 1000
  var pad = function (n) { return (n < 10 ? '0' : '') + n }
  var clock = function (d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()) }
  var tokens = function (n) {
    if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B'
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
    return String(n)
  }
  // A clean top for the axis: 1, 2 or 5 times a power of ten.
  var cleanTop = function (peak) {
    if (peak <= 0) return 1
    var step = Math.pow(10, Math.floor(Math.log10(peak)))
    return [1, 2, 5, 10].map(function (k) { return k * step }).filter(function (v) { return v >= peak })[0]
  }
  var svg = function (name, attrs, parent) {
    var e = document.createElementNS(NS, name)
    for (var k in attrs) e.setAttribute(k, attrs[k])
    parent.appendChild(e)
    return e
  }
  var html = function (name, cls, parent, text) {
    var e = document.createElement(name)
    e.className = cls
    if (text !== undefined) e.textContent = text
    parent.appendChild(e)
    return e
  }
  var build = function (box) {
    var d
    try { d = JSON.parse(box.getAttribute('data-bars')) } catch (e) { return }
    if (!d || box.firstChild) return
    var start = new Date(d.start).getTime(), bars = []
    for (var bin = 0; bin <= d.last; bin++) {
      var at = new Date(start + bin * d.bin_ms)
      if (d.days) at.setHours(0, 0, 0, 0)
      else at.setMinutes(0, 0, 0)
      var bar = bars[bars.length - 1]
      if (!bar || bar.at !== at.getTime()) bars.push(bar = { at: at.getTime(), from: bin, to: bin, values: d.series.map(function () { return 0 }), total: 0 })
      bar.to = bin
      d.series.forEach(function (s, i) { bar.values[i] += s.per_bin[bin]; bar.total += s.per_bin[bin] })
    }
    var peak = Math.max.apply(null, [0].concat(bars.map(function (b) { return b.total }))), top = cleanTop(peak)
    var x = function (bin) { return bin / d.bins * W }
    var y = function (v) { return H - v / top * (H - 4) - 1 }
    html('span', 'muted small num', box, peak > 0 ? tokens(top) : '0')
    var plot = html('div', 'plot', box)
    var chart = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', role: 'img' }, plot)
    var hits = bars.map(function (b) { return svg('rect', { class: 'bhit', x: x(b.from), y: 0, width: x(b.to + 1) - x(b.from), height: H }, chart) })
    svg('line', { class: 'grid', x1: 0, x2: W, y1: y(top), y2: y(top) }, chart)
    svg('line', { class: 'grid', x1: 0, x2: W, y1: y(0), y2: y(0) }, chart)
    bars.forEach(function (b) {
      var below = 0
      d.series.forEach(function (s, i) {
        if (!(b.values[i] > 0)) return
        svg('rect', { class: 'seg c' + s.slot + (s.dashed ? ' third' : ''), x: x(b.from) + 2, y: y(below + b.values[i]), width: Math.max(1, x(b.to + 1) - x(b.from) - 4), height: y(below) - y(below + b.values[i]) }, chart)
        below += b.values[i]
      })
    })
    var tip = html('div', 'tip under', plot)
    tip.hidden = true
    var select = function (clientX) {
      var r = chart.getBoundingClientRect(), bin = (clientX - r.left) / r.width * d.bins
      var i = bars.findIndex(function (b) { return bin < b.to + 1 })
      if (i < 0) i = bars.length - 1
      var b = bars[i]
      hits.forEach(function (h, j) { h.classList.toggle('on', j === i) })
      var span = d.days ? (new Date(b.at).getMonth() + 1) + '/' + new Date(b.at).getDate() :
        clock(new Date(start + b.from * d.bin_ms)) + '–' + clock(new Date(Math.min(start + (b.to + 1) * d.bin_ms, Date.now())))
      tip.textContent = ''
      var head = html('div', 'tip-head', tip)
      html('span', 'muted', head, span)
      html('strong', 'num', head, tokens(b.total))
      d.series.forEach(function (s, j) {
        if (!(b.values[j] > 0)) return
        var row = html('div', 'tip-row', tip)
        html('i', 'c' + s.slot + (s.dashed ? ' dashed' : ''), row)
        html('strong', 'num', row, tokens(b.values[j]))
        html('span', 'muted', row, s.name)
        if (s.via) html('span', 'via', row, s.via)
      })
      tip.hidden = false
    }
    var hide = function () {
      tip.hidden = true
      hits.forEach(function (h) { h.classList.remove('on') })
    }
    plot.addEventListener('pointermove', function (e) { select(e.clientX) })
    plot.addEventListener('pointerdown', function (e) { select(e.clientX) })
    plot.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') hide() })
    // A refresh replaces the chart, so its listener retires with it.
    var outside = function (e) {
      if (!plot.isConnected) document.removeEventListener('pointerdown', outside)
      else if (!plot.contains(e.target)) hide()
    }
    document.addEventListener('pointerdown', outside)
  }
  var buildAll = function (root) { root.querySelectorAll('[data-bars]').forEach(build) }
  buildAll(document)
  document.addEventListener('sharecodex:refresh', function () { buildAll(document) })
})();

// One chart mode for every chart, remembered in this browser when it can be.
(function () {
  var root = document.documentElement
  var show = function () {
    var on = root.classList.contains('cumulative')
    document.querySelectorAll('[data-cumulative]').forEach(function (b) { b.setAttribute('aria-pressed', on) })
  }
  show()
  document.addEventListener('sharecodex:refresh', show)
  document.addEventListener('click', function (e) {
    if (!e.target.closest('[data-cumulative]')) return
    var on = root.classList.toggle('cumulative')
    show()
    try { localStorage.setItem('sharecodex.cumulative', on ? '1' : '0') } catch (err) { /* not remembered; the page still switches */ }
  })
})();

// Account cards in the arranged order, or the most used window first.
(function () {
  var modes = ['custom', 'fiveHour', 'weekly']
  // Remembers the server's order, which the arranged order is.
  var mark = function () {
    document.querySelectorAll('[data-sort-list]').forEach(function (list) {
      Array.prototype.forEach.call(list.children, function (el, i) { el.dataset.pos = i })
    })
  }
  var apply = function (mode) {
    document.querySelectorAll('[data-sort-list]').forEach(function (list) {
      var items = Array.prototype.slice.call(list.children)
      items.sort(function (a, b) {
        var d = mode === 'custom' ? 0 : parseFloat(b.dataset[mode]) - parseFloat(a.dataset[mode])
        return d || a.dataset.pos - b.dataset.pos
      })
      items.forEach(function (el) { list.appendChild(el) })
    })
    document.querySelectorAll('[data-sort]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.sort === mode) })
  }
  // Each page keeps its own choice: the console's overview and the public
  // dashboard are sorted for different readers.
  var key = 'sharecodex.accountSort:' + location.pathname
  var mode = 'custom'
  try { mode = localStorage.getItem(key) || mode } catch (e) { /* storage blocked: the arranged order */ }
  if (modes.indexOf(mode) < 0) mode = 'custom'
  mark()
  apply(mode)
  document.addEventListener('sharecodex:refresh', function () {
    mark()
    apply(mode)
  })
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-sort]')
    if (!b) return
    mode = b.dataset.sort
    apply(mode)
    try { localStorage.setItem(key, b.dataset.sort) } catch (err) { /* not remembered; the page still sorts */ }
  })
})();

// Dragging a card by its grip arranges the list, then saves the order.
(function () {
  document.querySelectorAll('[data-reorder]').forEach(function (list) {
    var form = document.getElementById(list.dataset.reorder)
    var order = function () { return Array.prototype.map.call(list.children, function (el) { return el.dataset.id }) }
    list.addEventListener('pointerdown', function (e) {
      var grip = e.target.closest('[data-grip]')
      if (!grip) return
      e.preventDefault()
      var item = grip.closest('[data-id]')
      var before = order().join()
      item.classList.add('dragging')
      var move = function (ev) {
        var next = Array.prototype.find.call(list.children, function (el) {
          if (el === item) return false
          var r = el.getBoundingClientRect()
          return ev.clientY < r.top + r.height / 2
        })
        list.insertBefore(item, next || null)
      }
      var up = function () {
        document.removeEventListener('pointermove', move)
        document.removeEventListener('pointerup', up)
        document.removeEventListener('pointercancel', up)
        item.classList.remove('dragging')
        if (order().join() === before) return
        form.replaceChildren()
        order().forEach(function (id) {
          var input = document.createElement('input')
          input.type = 'hidden'
          input.name = 'id'
          input.value = id
          form.appendChild(input)
        })
        form.submit()
      }
      // On the document, not the grip: moving the card in the list
      // releases any pointer capture the grip held.
      document.addEventListener('pointermove', move)
      document.addEventListener('pointerup', up)
      document.addEventListener('pointercancel', up)
    })
  })
})();`)

const publicScript = new Safe(`// New figures every minute without reloading: only the page's content is
// replaced, so the scroll position and the viewer's choices stay. A hidden
// page waits until it is seen again.
(function () {
  var every = 60000
  var last = Date.now()
  var refresh = function () {
    last = Date.now()
    fetch(location.href, { cache: 'no-store' }).then(function (res) {
      // Unpublished, or signed out: let the browser go where the server says.
      if (!res.ok || res.redirected) {
        location.reload()
        return
      }
      return res.text().then(function (html) {
        var next = new DOMParser().parseFromString(html, 'text/html').querySelector('main')
        var old = document.querySelector('main')
        if (!next || !old) return
        old.replaceWith(next)
        document.dispatchEvent(new CustomEvent('sharecodex:refresh'))
      })
    }).catch(function (err) {
      // Offline for now: the figures stay as they were until the next try.
      console.warn('ShareCodex: refresh failed', err)
    })
  }
  setInterval(function () {
    if (document.visibilityState === 'visible' && Date.now() - last >= every) refresh()
  }, 5000)
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && Date.now() - last >= every) refresh()
  })
})();`)
