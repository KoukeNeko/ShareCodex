// HTML output for the console's pages, escaped the way Go's html/template
// escapes the templates in internal/server/admin/templates: every value
// interpolated with html`…` is escaped for text or a quoted attribute, and
// the helpers below cover the URL and JavaScript contexts html/template
// handles on its own. Times are Unix milliseconds.

// Safe is markup that is already escaped.
export class Safe {
  constructor(readonly html: string) {}
  toString(): string {
    return this.html
  }
}

export type Value = Safe | string | number | boolean | null | undefined | Value[]

// html builds markup from a template, escaping each value unless it is Safe;
// arrays are joined and null, undefined and false render nothing.
export function html(strings: TemplateStringsArray, ...values: Value[]): Safe {
  let out = strings[0]
  values.forEach((v, i) => {
    out += piece(v) + strings[i + 1]
  })
  return new Safe(out)
}

function piece(v: Value): string {
  if (v instanceof Safe) return v.html
  if (Array.isArray(v)) return v.map(piece).join('')
  if (v == null || v === false) return ''
  return esc(String(v))
}

const entities: Record<string, string> = {
  '\0': '\uFFFD',
  '"': '&#34;',
  '&': '&amp;',
  "'": '&#39;',
  '+': '&#43;',
  '<': '&lt;',
  '>': '&gt;',
}

// esc escapes text or a quoted attribute value as html/template does.
export function esc(s: string): string {
  return s.replace(/[\0"&'+<>]/g, (c) => entities[c])
}

// urlPath escapes a value inside a URL attribute's path, and urlQuery one in
// its query, as html/template does (lower-case hex included). The html tag
// then escapes the result for the attribute.
export function urlPath(s: string): string {
  return percentEncode(s, "!#$&*+,/:;=?@[]-._~")
}

export function urlQuery(s: string): string {
  return percentEncode(s, '-._~')
}

function percentEncode(s: string, keep: string): string {
  let out = ''
  for (const b of new TextEncoder().encode(s)) {
    const c = String.fromCharCode(b)
    out += /[A-Za-z0-9]/.test(c) || keep.includes(c) ? c : '%' + b.toString(16).padStart(2, '0')
  }
  return out
}

// js is a value as Go's json.Marshal writes it, which is also how
// html/template writes a string as a JavaScript literal, such as confirm(…)
// in an event handler attribute.
export function js(s: unknown): string {
  return JSON.stringify(s).replace(/[<>&\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

// tf fills a translated printf format's %s and %d.
export function tf(format: string, ...args: (string | number)[]): string {
  let i = 0
  return format.replace(/%[sd%]/g, (m) => (m === '%%' ? '%' : String(args[i++])))
}

// tfh fills a translated format with arguments that may be markup, such as a
// time.
export function tfh(format: string, ...args: (Safe | string | number)[]): Safe {
  let i = 0
  return new Safe(esc(format).replace(/%[sd%]/g, (m) => (m === '%%' ? '%' : piece(args[i++]))))
}

// formatFixed is strconv.FormatFloat(v, 'f', digits, 64): toFixed, except
// that an exact tie rounds to even, as Go does, and not away from zero.
export function formatFixed(v: number, digits: number): string {
  const exact = v.toFixed(100)
  const point = exact.indexOf('.')
  if (point < 0 || !/^50*$/.test(exact.slice(point + 1 + digits))) return v.toFixed(digits)
  const truncated = exact.slice(0, digits ? point + 1 + digits : point)
  return Number(truncated.at(-1)) % 2 === 0 ? truncated : v.toFixed(digits)
}

// formatG formats v as Go's %.<precision>g does: the shorter of fixed and
// exponent notation, without trailing zeros.
export function formatG(v: number, precision: number): string {
  if (v === 0) return '0'
  const [mantissa, e] = v.toExponential(precision - 1).split('e')
  const exp = Number(e)
  const trim = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s)
  if (exp < -4 || exp >= precision) return `${trim(mantissa)}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`
  return trim(formatFixed(v, precision - 1 - exp))
}

// percent rounds a share to a whole percent, showing a small non-zero one as
// <1%.
export function percent(v: number): string {
  if (v > 0 && v < 1) return '<1%'
  return Math.trunc(Math.sign(v) * Math.round(Math.abs(v))) + '%'
}

// weight is a share weight as the form shows it.
export function weight(v: number): string {
  return String(v)
}

// compactTokens renders a token count as 950, 12.3K, 4.5M.
export function compactTokens(n: number): string {
  if (n >= 1e9) return formatFixed(n / 1e9, 1) + 'B'
  if (n >= 1e6) return formatFixed(n / 1e6, 1) + 'M'
  if (n >= 1e3) return formatFixed(n / 1e3, 1) + 'K'
  return String(n)
}

// usd is an estimated price in US dollars; cents only below $100.
export function usd(v: number): string {
  const [whole, frac] = formatFixed(v, v < 100 ? 2 : 0).split('.')
  return 'US$' + whole.replace(/\B(?=(\d{3})+$)/g, ',') + (frac ? '.' + frac : '')
}

// width is a bar length for a style attribute, kept within 0 to 100%.
export function width(v: number): string {
  return formatFixed(Math.max(0, Math.min(100, v)), 2) + '%'
}

export function providerName(p: string): string {
  return { anthropic: 'Claude', openai: 'Codex', google: 'Antigravity' }[p] ?? p
}

// codeText translates a code a report carries, such as "unknown_plan" under
// "excluded", from the dictionary key "excludedUnknownPlan"; an unknown code
// shows as it is.
export function codeText(t: Record<string, string>, prefix: string, code: string): string {
  const key = prefix + code.split(/[_-]/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join('')
  return t[key] ?? code
}

// rfc3339 is an instant as Go's time.RFC3339 writes it in UTC, to the second.
export function rfc3339(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

const pad = (n: number) => String(n).padStart(2, '0')

// timeFormats match the page script's, which shows each time again in the
// viewer's zone; the Worker's own zone is UTC.
const timeFormats: Record<string, (d: Date) => string> = {
  datetime: (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
  clock: (d) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
  day: (d) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`,
  dayclock: (d) => `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
}

export function timeText(format: string, ms: number): string {
  return timeFormats[format](new Date(ms))
}

// timeAs is a time the page's script shows in the viewer's zone; a missing
// one is a dash.
export function timeAs(format: string, ms: number | null | undefined): Safe {
  if (ms == null) return new Safe('—')
  const at = rfc3339(ms)
  return html`<time datetime="${at}" data-dt="${at}" data-f="${format}">${timeText(format, ms)}</time>`
}

export function when(ms: number | null | undefined): Safe {
  return timeAs('datetime', ms)
}
