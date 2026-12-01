// API-equivalent cost of tokens, from the Go server's pricing table so both
// servers weigh models alike. It sets relative weights between models; it
// is not a bill.
import prices from '../../internal/attribution/pricing.json'

export interface Tokens {
  input: number
  cached_input: number
  cache_write: number
  output: number
  reasoning_output?: number
}

export interface Parts {
  input: number
  cached_input: number
  cache_write: number
  output: number
  // cache_savings is what the cached input would have cost as plain input.
  cache_savings: number
}

// FAST_MULTIPLIER is how many times the standard price Anthropic charges
// for a request served in fast mode.
export const FAST_MULTIPLIER = 6

// SPEED_FAST is how Claude Code logs a request served in fast mode.
export const SPEED_FAST = 'fast'

export function costParts(model: string, t: Tokens): Parts {
  const p = prices.find((p) => model.includes(p.match))
  if (!p) return { input: 0, cached_input: 0, cache_write: 0, output: 0, cache_savings: 0 }
  return {
    input: (t.input * p.input) / 1e6,
    cached_input: (t.cached_input * p.cached_input) / 1e6,
    cache_write: (t.cache_write * p.cache_write) / 1e6,
    output: (t.output * p.output) / 1e6,
    cache_savings: (t.cached_input * (p.input - p.cached_input)) / 1e6,
  }
}

export function total(p: Parts): number {
  return p.input + p.cached_input + p.cache_write + p.output
}

export function cost(model: string, t: Tokens): number {
  return total(costParts(model, t))
}

export function speedCostParts(model: string, speed: string, t: Tokens): Parts {
  const p = costParts(model, t)
  if (speed !== SPEED_FAST) return p
  return {
    input: p.input * FAST_MULTIPLIER,
    cached_input: p.cached_input * FAST_MULTIPLIER,
    cache_write: p.cache_write * FAST_MULTIPLIER,
    output: p.output * FAST_MULTIPLIER,
    cache_savings: p.cache_savings * FAST_MULTIPLIER,
  }
}

export function speedCost(model: string, speed: string, t: Tokens): number {
  return total(speedCostParts(model, speed, t))
}

export interface Share {
  // allotted_percent is the person's portion of the whole window, from
  // their share weight.
  allotted_percent: number
  // used_percent is the estimated portion of the window they consumed.
  used_percent: number
}

// apportion splits usedPercent of one quota window among people by their
// cost in it. When quota was consumed but no one has any cost, it is
// reported as unattributed rather than assigned to anyone.
export function apportion(
  usedPercent: number,
  costs: Map<string, number>,
  weights: Map<string, number>,
): { shares: Map<string, Share>; unattributed: number } {
  const shares = new Map<string, Share>()
  const share = (p: string) => shares.get(p) ?? shares.set(p, { allotted_percent: 0, used_percent: 0 }).get(p)!
  const totalWeight = [...weights.values()].reduce((a, b) => a + b, 0)
  for (const [person, w] of weights) {
    const s = share(person)
    if (totalWeight > 0) s.allotted_percent = (w / totalWeight) * 100
  }
  const totalCost = [...costs.values()].reduce((a, b) => a + b, 0)
  if (totalCost === 0) return { shares, unattributed: usedPercent }
  for (const [person, c] of costs) share(person).used_percent = (usedPercent * c) / totalCost
  return { shares, unattributed: 0 }
}
