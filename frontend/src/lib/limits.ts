import type { MessageKey } from './i18n.svelte'

// The kinds of limit a CapacityReport's LimitHit carries, and their text.
export const limitKindText: Record<string, MessageKey> = {
  '5h': 'limitKind5h',
  weekly: 'limitKindWeekly',
  'model-specific': 'limitKindModelSpecific',
  overload: 'limitKindOverload',
  provider429: 'limitKindProvider429',
  auth: 'limitKindAuth',
  unknown: 'limitKindUnknown',
}

/** The kinds that are the plan's own limits, not refusals for other reasons. */
export const quotaLimitKinds = ['5h', 'weekly', 'model-specific']
