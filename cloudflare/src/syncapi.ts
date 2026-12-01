// Wire types of the sync API, mirroring internal/syncapi/syncapi.go.

export const PathPair = "/internal/api/v1/pair"
export const PathSync = "/internal/api/v1/sync"
export const PathOverview = "/internal/api/v1/overview"
export const PathInvite = "/internal/api/v1/invite"
export const PathAccounts = "/internal/api/v1/accounts/"
export const PathJoin = "/join/"
export const PathPeople = "/internal/api/v1/people/"
export const PathMembers = "/internal/api/v1/people"
export const PathDevices = "/internal/api/v1/devices/"
export const PathInvites = "/internal/api/v1/invites/"
export const QueryToday = "today"
export const QueryPeriod = "period"
export const QueryFrom = "from"
export const QueryTo = "to"
export const QueryDevice = "device"
export const QueryProduct = "product"
export const QueryZone = "tz"
export const Version = 2
export const CapacityReasonUnsupportedProvider = "unsupported_provider"

export interface Event {
  dedupe_key: string
  account_ref_hash: string
  previous_account_ref_hash?: string
  provider: string
  product: string
  originator: string
  session_id: string
  model: string
  occurred_at: string
  third_party?: boolean
  gateway?: string
  request_id?: string
  parent_request_id?: string
  effort?: string
  speed?: string
  status?: string
  aggregated?: boolean
  input: number
  cached_input: number
  cache_write: number
  output: number
  reasoning_output: number
}

export interface Bucket {
  key: string
  used_percent?: number
  resets_at?: string
  window_minutes?: number
}

export interface Snapshot {
  account_ref_hash: string
  previous_account_ref_hash?: string
  account_hint?: string
  plan_type?: string
  provider: string
  source: string
  observed_at: string
  buckets: Bucket[]
}

export interface Observation {
  provider: string
  source?: string
  account_ref_hash: string
  hint: string
  plan_type: string
  observed_at: string
}

export interface LimitEvent {
  dedupe_key: string
  account_ref_hash: string
  provider: string
  occurred_at: string
  observed_at: string
  session_id?: string
  request_id?: string
  kind: string
  source?: string
  evidence?: string
  http_status?: number
}

export interface SyncRequest {
  version: number
  observations: Observation[]
  events: Event[]
  snapshots: Snapshot[]
  limit_events?: LimitEvent[]
}

export interface SyncResponse {
  accepted: number
  diverged?: number
}

export interface PairRequest {
  version: number
  code: string
  device_name: string
  platform: string
}

export interface PairResponse {
  device_id: string
  person_id: string
  person_name: string
  token: string
}

export interface InviteResponse {
  code: string
  expires_at: string
}

export interface Error {
  error: string
}

export interface Overview {
  generated_at: string
  accounts: AccountOverview[]
  you?: PersonalUsage
  dashboard_published?: boolean
  left_accounts?: LeftAccount[]
}

export interface LeftAccount {
  id: string
  provider: string
  label: string
}

export interface PersonalUsage {
  today: UsageTotals
  last_30_days: UsageTotals
}

export interface UsageTotals {
  input: number
  cached_input: number
  cache_write: number
  output: number
  requests: number
  cost_usd: number
}

export interface MemberUsage {
  person_id: string
  name: string
  is_you: boolean
  period: string
  total: UsageTotals
  accounts: AccountUsage[]
  models: ModelTotals[]
  third_party_models: ModelTotals[]
  devices: DeviceUsage[]
}

export interface AccountUsage {
  id: string
  provider: string
  label: string
  totals: UsageTotals
}

export interface ModelTotals {
  model: string
  gateway?: string
  totals: UsageTotals
}

export interface DeviceUsage {
  name: string
  totals: UsageTotals
}

export interface AccountOverview {
  id: string
  provider: string
  label: string
  plan_type: string
  buckets: BucketOverview[]
  active_users: ActiveUser[]
  usage?: BucketOverview
}

export interface ActiveUser {
  person_id: string
  name: string
  is_you: boolean
  devices: string[]
}

export interface BucketOverview {
  key: string
  used_percent: number
  resets_at?: string
  window_minutes: number
  observed_at: string
  reset: boolean
  unattributed_percent: number
  members: MemberShare[]
  models: ModelUsage[]
  third_party_models: ModelUsage[]
  timeline?: Timeline
}

export interface Timeline {
  start: string
  bin_minutes: number
  bins: number
  points: TimelinePoint[]
  resets: string[]
}

export interface TimelinePoint {
  bin: number
  person_id: string
  model: string
  third_party?: boolean
  gateway?: string
  tokens: number
}

export interface ModelUsage {
  model: string
  gateway?: string
  requests: number
  tokens: number
  used_percent: number
}

export interface MemberShare {
  person_id: string
  name: string
  is_you: boolean
  share_weight: number
  allotted_percent: number
  used_percent: number
  requests: number
  models: MemberModel[]
  devices: MemberDevice[]
}

export interface MemberDevice {
  name: string
  used_percent: number
}

export interface MemberModel {
  model: string
  gateway?: string
  used_percent: number
}

export interface CapacityReport {
  account_id: string
  account_label: string
  provider: string
  current_plan: string
  period: string
  start: string
  end: string
  reason?: string
  demand: CapacityDemand
  members: CapacityMember[]
  plans: PlanIntervalDTO[]
  // Go encodes the empty calibration and saturation of a Claude account
  // as null.
  calibration: CalibrationRow[] | null
  multiples: CapacityMultiple[]
  windows: ObservedWindow[]
  saturation: SaturationRow[] | null
  scenarios: CapacityScenario[]
  readings: [number, number][]
  borderline_percent: number
  limit_hits: LimitHit[]
}

export interface LimitHit {
  at: string
  kind: string
  evidence?: string
  plan: string
  member: string
}

export interface CapacityDemand {
  tokens: number
  requests: number
  cost_usd: number
  rolling_peak_usd: number
  rolling_peak_at: string
}

export interface CapacityMember {
  person_id: string
  name: string
  tokens: number
  requests: number
  cost_usd: number
  rolling_peak_usd: number
}

export interface PlanIntervalDTO {
  id: string
  plan_type: string
  effective_at: string
  ended_at?: string
  reason: string
  source: string
  precision: string
}

export interface CalibrationRow {
  bucket: string
  plan: string
  samples: number
  rate: number
  rate_min: number
  rate_max: number
  capacity_usd: number
}

export interface CapacityMultiple {
  bucket: string
  observed: number
  official: number
}

export interface ObservedWindow {
  start: string
  resets_at: string
  plan: string
  max_percent: number
  saturated: boolean
  first_full?: string
  cost_usd: number
  predicted_percent?: number
  excluded?: string
  limit_hit?: boolean
}

export interface SaturationRow {
  bucket: string
  plan: string
  windows: number
  saturated: number
  hits: number
}

export interface CapacityScenario {
  id: string
  plan: string
  shared: boolean
  five_hour: FiveHourResult
  weekly: WeeklyResult
  members?: ScenarioMember[]
}

export interface ScenarioMember {
  person_id: string
  name: string
  five_hour: FiveHourResult
  weekly: WeeklyResult
}

export interface FiveHourResult {
  basis: string
  capacity_usd: number
  fit?: string
  windows: number
  hit_windows: number
  first_hit?: string
  peak_percent: number
  blocked_percent: number
  rolling_peak_percent: number
  rolling_p50_percent: number
  rolling_p95_percent: number
  series?: [number, number][]
}

export interface WeeklyResult {
  basis: string
  capacity_usd: number
  fit?: string
  peak_percent: number
  hit_windows: number
  windows: WeeklyWindow[]
  series?: [number, number][]
}

export interface WeeklyWindow {
  start: string
  end: string
  peak_percent: number
  hit_at?: string
}

export interface UsageReport {
  person_id: string
  name: string
  is_you: boolean
  period: string
  start: string
  end: string
  bin_minutes: number
  total: UsageTotals
  sessions: number
  cost: CostParts
  speeds: SpeedUsage[]
  products: ProductUsage[]
  models: ReportModel[]
  series: UsagePoint[]
  devices: DeviceOption[]
}

export interface CostParts {
  input: number
  cached_input: number
  cache_write: number
  output: number
  cache_savings: number
}

export interface SpeedUsage {
  speed: string
  tokens: number
  cost_usd: number
}

export interface ProductUsage {
  product: string
  sessions: number
  totals: UsageTotals
}

export interface ReportModel {
  model: string
  gateway?: string
  product: string
  third_party?: boolean
  totals: UsageTotals
}

export interface UsagePoint {
  start: string
  product: string
  tokens: number
  cost_usd: number
}

export interface DeviceOption {
  id: string
  name: string
}

export interface Member {
  id: string
  name: string
  is_you: boolean
  admin?: boolean
  devices: DeviceInfo[]
}

export interface DeviceInfo {
  id: string
  name: string
  platform: string
  last_seen_at?: string
  current?: boolean
}

export interface InviteInfo {
  id: string
  created_at?: string
  expires_at: string
  used_at?: string
  device_name?: string
}

