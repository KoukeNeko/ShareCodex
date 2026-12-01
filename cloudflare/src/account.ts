// The shared subscription accounts in the pool and the plans they ran
// under. Mirrors internal/account/account.go; times are Unix milliseconds.

export const PROVIDER_ANTHROPIC = 'anthropic'

// PlanInterval records when an account was subscribed to a particular plan.
export interface PlanInterval {
  id: string
  account_id: string
  plan_type: string
  effective_at: number
  ended_at?: number
  reason: string
  source: string
  precision: string
  created_at: number
}

// intervalAt returns the interval of a set of non-overlapping intervals that
// covers t.
export function intervalAt(intervals: PlanInterval[], t: number): PlanInterval | undefined {
  return intervals.find((i) => t >= i.effective_at && (i.ended_at == null || t < i.ended_at))
}

// resolvePlanAt returns the plan active at t from a set of non-overlapping
// intervals, or "" when none covers t.
export function resolvePlanAt(intervals: PlanInterval[], t: number): string {
  return intervalAt(intervals, t)?.plan_type ?? ''
}

// isMasked reports whether s has the form the client's MaskRef gives an
// identifier, such as "so***@example.com".
export function isMasked(s: string): boolean {
  const local = s.split('@', 1)[0]
  return new TextEncoder().encode(local).length <= 5 && local.endsWith('***')
}
