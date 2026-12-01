// Package syncapi is the wire contract between the desktop client and the
// server. It uses its own DTOs so that changing a domain type never changes
// the network protocol by accident.
package syncapi

import (
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/account"
	"github.com/KoukeNeko/ShareCodex/internal/quota"
	"github.com/KoukeNeko/ShareCodex/internal/usage"
)

// Version identifies the wire contract. The server also accepts version 1
// clients so existing devices can continue syncing during an upgrade.
const Version = 2

const (
	PathPair     = "/internal/api/v1/pair"
	PathSync     = "/internal/api/v1/sync"
	PathOverview = "/internal/api/v1/overview"
	PathInvite   = "/internal/api/v1/invite"
	// PathAccounts prefixes per-account actions: <id>/leave, <id>/join.
	PathAccounts = "/internal/api/v1/accounts/"
	PathJoin     = "/join/"
	// PathPeople prefixes per-member reads, <id>/usage and <id>/report, and
	// <id>/admin, which hands the admin role to that member.
	PathPeople = "/internal/api/v1/people/"
	// PathMembers lists the server's members with their devices.
	PathMembers = "/internal/api/v1/people"
	// PathDevices prefixes per-device actions: <id>/revoke.
	PathDevices = "/internal/api/v1/devices/"
	// PathInvites lists this person's join links; PathInvites<id> deletes
	// one that was not used.
	PathInvites = "/internal/api/v1/invites/"

	// QueryToday is the overview's optional start of the viewer's day, in
	// RFC 3339, so "today" follows the client's time zone.
	QueryToday = "today"
	// QueryPeriod names the span of a member's usage: 24h, 7d or 30d, the
	// last by default.
	QueryPeriod = "period"
	// QueryFrom and QueryTo bound a capacity report to the range [from, to),
	// RFC 3339 instants; together they replace QueryPeriod.
	QueryFrom = "from"
	QueryTo   = "to"
	// QueryDevice and QueryProduct narrow a usage report to one device ID
	// or one product; QueryZone is the viewer's IANA time zone, which the
	// report's hours and days follow.
	QueryDevice  = "device"
	QueryProduct = "product"
	QueryZone    = "tz"
)

type Event struct {
	DedupeKey              string    `json:"dedupe_key"`
	AccountRefHash         string    `json:"account_ref_hash"`
	PreviousAccountRefHash string    `json:"previous_account_ref_hash,omitempty"`
	Provider               string    `json:"provider"`
	Product                string    `json:"product"`
	Originator             string    `json:"originator"`
	SessionID              string    `json:"session_id"`
	Model                  string    `json:"model"`
	OccurredAt             time.Time `json:"occurred_at"`
	// ThirdParty events are shown but never count against an account's
	// quota; see usage.Event.
	ThirdParty bool `json:"third_party,omitempty"`
	// Gateway is the service a third-party request went through, when known.
	Gateway         string `json:"gateway,omitempty"`
	RequestID       string `json:"request_id,omitempty"`
	ParentRequestID string `json:"parent_request_id,omitempty"`
	Effort          string `json:"effort,omitempty"`
	Speed           string `json:"speed,omitempty"`
	Status          string `json:"status,omitempty"`
	Aggregated      bool   `json:"aggregated,omitempty"`
	Input           int64  `json:"input"`
	CachedInput     int64  `json:"cached_input"`
	CacheWrite      int64  `json:"cache_write"`
	Output          int64  `json:"output"`
	ReasoningOutput int64  `json:"reasoning_output"`
}

type Bucket struct {
	Key           string     `json:"key"`
	UsedPercent   *float64   `json:"used_percent,omitempty"`
	ResetsAt      *time.Time `json:"resets_at,omitempty"`
	WindowMinutes *int       `json:"window_minutes,omitempty"`
}

type Snapshot struct {
	AccountRefHash         string `json:"account_ref_hash"`
	PreviousAccountRefHash string `json:"previous_account_ref_hash,omitempty"`
	// AccountHint and PlanType name the account when the device knows it
	// only from a ShareCodex sign-in; empty otherwise.
	AccountHint string    `json:"account_hint,omitempty"`
	PlanType    string    `json:"plan_type,omitempty"`
	Provider    string    `json:"provider"`
	Source      string    `json:"source"`
	ObservedAt  time.Time `json:"observed_at"`
	Buckets     []Bucket  `json:"buckets"`
}

type Observation struct {
	Provider string `json:"provider"`
	// Source is the app that reported the account; empty for the CLI.
	Source         string    `json:"source,omitempty"`
	AccountRefHash string    `json:"account_ref_hash"`
	Hint           string    `json:"hint"`
	PlanType       string    `json:"plan_type"`
	ObservedAt     time.Time `json:"observed_at"`
}

type LimitEvent struct {
	DedupeKey      string    `json:"dedupe_key"`
	AccountRefHash string    `json:"account_ref_hash"`
	Provider       string    `json:"provider"`
	OccurredAt     time.Time `json:"occurred_at"`
	ObservedAt     time.Time `json:"observed_at"`
	SessionID      string    `json:"session_id,omitempty"`
	RequestID      string    `json:"request_id,omitempty"`
	Kind           string    `json:"kind"`
	Source         string    `json:"source,omitempty"`
	Evidence       string    `json:"evidence,omitempty"`
	HTTPStatus     int       `json:"http_status,omitempty"`
}

type SyncRequest struct {
	Version      int           `json:"version"`
	Observations []Observation `json:"observations"`
	Events       []Event       `json:"events"`
	Snapshots    []Snapshot    `json:"snapshots"`
	LimitEvents  []LimitEvent  `json:"limit_events,omitempty"`
}

type SyncResponse struct {
	Accepted int `json:"accepted"`
	// Diverged counts events the server still attributes to a different
	// account than the one the client sent: another device recorded them
	// first and the correction did not apply. The client reports it so a
	// device does not assume its own view of the ledger won.
	Diverged int `json:"diverged,omitempty"`
}

type PairRequest struct {
	Version    int    `json:"version"`
	Code       string `json:"code"`
	DeviceName string `json:"device_name"`
	Platform   string `json:"platform"`
}

type PairResponse struct {
	DeviceID   string `json:"device_id"`
	PersonID   string `json:"person_id"`
	PersonName string `json:"person_name"`
	Token      string `json:"token"`
}

// InviteResponse is a join link code for another device of the same
// person. The client adds its own server URL to make the link.
type InviteResponse struct {
	Code      string    `json:"code"`
	ExpiresAt time.Time `json:"expires_at"`
}

type Error struct {
	Error string `json:"error"`
}

// Overview is everything the popup shows, computed by the server so the
// frontend only renders.
type Overview struct {
	GeneratedAt time.Time         `json:"generated_at"`
	Accounts    []AccountOverview `json:"accounts"`
	// You is the viewer's own usage across every account.
	You *PersonalUsage `json:"you,omitempty"`
	// DashboardPublished is set once an admin publishes the read-only
	// dashboard at /dashboard; older servers never set it.
	DashboardPublished bool `json:"dashboard_published,omitempty"`
	// LeftAccounts are the accounts the viewer left, which they can join
	// again; older servers never set it.
	LeftAccounts []LeftAccount `json:"left_accounts,omitempty"`
}

// LeftAccount is an account the viewer left.
type LeftAccount struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
	Label    string `json:"label"`
}

// PersonalUsage sums the viewer's requests since the start of their day
// (the client sends it, in its own time zone) and over the last 30 days.
type PersonalUsage struct {
	Today     UsageTotals `json:"today"`
	Last30Day UsageTotals `json:"last_30_days"`
}

type UsageTotals struct {
	Input       int64 `json:"input"`
	CachedInput int64 `json:"cached_input"`
	CacheWrite  int64 `json:"cache_write"`
	Output      int64 `json:"output"`
	Requests    int   `json:"requests"`
	// CostUSD is the API-equivalent price from the embedded price table, an
	// estimate rather than a bill.
	CostUSD float64 `json:"cost_usd"`
}

// MemberUsage is one member's usage over a period, for the popup's member
// view. Like the console's usage report, the totals, accounts and devices
// count only the quota's own models; third-party models never count against
// a quota, so they are listed apart.
type MemberUsage struct {
	PersonID string      `json:"person_id"`
	Name     string      `json:"name"`
	IsYou    bool        `json:"is_you"`
	Period   string      `json:"period"`
	Total    UsageTotals `json:"total"`
	// Accounts, Models and Devices are the member's busiest first.
	Accounts   []AccountUsage `json:"accounts"`
	Models     []ModelTotals  `json:"models"`
	ThirdParty []ModelTotals  `json:"third_party_models"`
	Devices    []DeviceUsage  `json:"devices"`
}

type AccountUsage struct {
	ID       string      `json:"id"`
	Provider string      `json:"provider"`
	Label    string      `json:"label"`
	Totals   UsageTotals `json:"totals"`
}

// ModelTotals is the totals of one model, with the gateway it was reached
// through when known.
type ModelTotals struct {
	Model   string      `json:"model"`
	Gateway string      `json:"gateway,omitempty"`
	Totals  UsageTotals `json:"totals"`
}

type DeviceUsage struct {
	Name   string      `json:"name"`
	Totals UsageTotals `json:"totals"`
}

type AccountOverview struct {
	ID       string           `json:"id"`
	Provider string           `json:"provider"`
	Label    string           `json:"label"`
	PlanType string           `json:"plan_type"`
	Buckets  []BucketOverview `json:"buckets"`
	// ActiveUsers are the people whose CLI is signed into this account right
	// now, the viewer first.
	ActiveUsers []ActiveUser `json:"active_users"`
	// Usage is the last 5 hours of an account with no quota reading yet,
	// shown in place of its windows: models, members and chart, without
	// any share of a quota (every UsedPercent is 0).
	Usage *BucketOverview `json:"usage,omitempty"`
}

// ActiveUser is one person signed into an account, with the devices they
// use it on.
type ActiveUser struct {
	PersonID string   `json:"person_id"`
	Name     string   `json:"name"`
	IsYou    bool     `json:"is_you"`
	Devices  []string `json:"devices"`
}

type BucketOverview struct {
	Key           string     `json:"key"`
	UsedPercent   float64    `json:"used_percent"`
	ResetsAt      *time.Time `json:"resets_at,omitempty"`
	WindowMinutes int        `json:"window_minutes"`
	ObservedAt    time.Time  `json:"observed_at"`
	// Reset is true when the last reading expired; UsedPercent and estimated
	// shares are unavailable until a new reading arrives.
	Reset bool `json:"reset"`
	// UnattributedPercent is quota consumed in the window with no matching
	// events from any member's device.
	UnattributedPercent float64       `json:"unattributed_percent"`
	Members             []MemberShare `json:"members"`
	Models              []ModelUsage  `json:"models"`
	// ThirdPartyModels are other vendors' models used on this account over
	// the span the Timeline covers, not only within the window. They never
	// count against the quota, so they have no share: UsedPercent is always
	// 0.
	ThirdPartyModels []ModelUsage `json:"third_party_models"`
	// Timeline is the tokens over the last window length, up to now.
	Timeline *Timeline `json:"timeline,omitempty"`
}

// Timeline splits about the last window length before now into equal bins
// that start on round times, the last one holding now. It
// is not the quota window itself, so a reset does not empty the chart: the
// previous window's usage stays in view, marked off by Resets.
type Timeline struct {
	Start      time.Time `json:"start"`
	BinMinutes int       `json:"bin_minutes"`
	Bins       int       `json:"bins"`
	// Points holds only bins with usage.
	Points []TimelinePoint `json:"points"`
	// Resets are the times a window reset inside the timeline.
	Resets []time.Time `json:"resets"`
}

type TimelinePoint struct {
	Bin        int    `json:"bin"`
	PersonID   string `json:"person_id"`
	Model      string `json:"model"`
	ThirdParty bool   `json:"third_party,omitempty"`
	Gateway    string `json:"gateway,omitempty"`
	// Tokens counts input, cached input, cache writes and output together.
	Tokens int64 `json:"tokens"`
}

// ModelUsage is one model's usage within a quota window, across members.
type ModelUsage struct {
	Model string `json:"model"`
	// Gateway is the service the model was used through, when known: for a
	// third-party model, or for the quota's own model reached from another
	// client, such as ChatGPT from Claude Code through OpenCodex.
	Gateway  string `json:"gateway,omitempty"`
	Requests int    `json:"requests"`
	// Tokens counts input, cached input, cache writes and output together.
	Tokens int64 `json:"tokens"`
	// UsedPercent is an estimate, apportioned by weighted token cost like
	// MemberShare.UsedPercent.
	UsedPercent float64 `json:"used_percent"`
}

type MemberShare struct {
	PersonID    string  `json:"person_id"`
	Name        string  `json:"name"`
	IsYou       bool    `json:"is_you"`
	ShareWeight float64 `json:"share_weight"`
	// AllottedPercent is the member's share of the whole bucket.
	AllottedPercent float64 `json:"allotted_percent"`
	// UsedPercent is an estimate, apportioned by weighted token cost.
	UsedPercent float64 `json:"used_percent"`
	Requests    int     `json:"requests"`
	// Models splits UsedPercent by model, in the bucket's Models order.
	Models []MemberModel `json:"models"`
	// Devices splits UsedPercent by the device the usage came from, most
	// used first.
	Devices []MemberDevice `json:"devices"`
}

type MemberDevice struct {
	Name        string  `json:"name"`
	UsedPercent float64 `json:"used_percent"`
}

type MemberModel struct {
	Model       string  `json:"model"`
	Gateway     string  `json:"gateway,omitempty"`
	UsedPercent float64 `json:"used_percent"`
}

func FromEvent(e usage.Event) Event {
	return Event{
		DedupeKey:       e.DedupeKey,
		AccountRefHash:  e.AccountRefHash,
		Provider:        string(e.Provider),
		Product:         string(e.Product),
		Originator:      e.Originator,
		SessionID:       e.SessionID,
		Model:           e.Model,
		OccurredAt:      e.OccurredAt.UTC(),
		ThirdParty:      e.ThirdParty,
		Gateway:         e.Gateway,
		RequestID:       e.RequestID,
		ParentRequestID: e.ParentRequestID,
		Effort:          e.Effort,
		Speed:           e.Speed,
		Status:          e.Status,
		Aggregated:      e.Aggregated,
		Input:           e.Tokens.Input,
		CachedInput:     e.Tokens.CachedInput,
		CacheWrite:      e.Tokens.CacheWrite,
		Output:          e.Tokens.Output,
		ReasoningOutput: e.Tokens.ReasoningOutput,
	}
}

func (e Event) ToDomain() usage.Event {
	return usage.Event{
		DedupeKey:       e.DedupeKey,
		AccountRefHash:  e.AccountRefHash,
		Provider:        account.Provider(e.Provider),
		Product:         usage.Product(e.Product),
		Originator:      e.Originator,
		SessionID:       e.SessionID,
		Model:           e.Model,
		OccurredAt:      e.OccurredAt,
		ThirdParty:      e.ThirdParty,
		Gateway:         e.Gateway,
		RequestID:       e.RequestID,
		ParentRequestID: e.ParentRequestID,
		Effort:          e.Effort,
		Speed:           e.Speed,
		Status:          e.Status,
		Aggregated:      e.Aggregated,
		Tokens: usage.Tokens{
			Input:           e.Input,
			CachedInput:     e.CachedInput,
			CacheWrite:      e.CacheWrite,
			Output:          e.Output,
			ReasoningOutput: e.ReasoningOutput,
		},
	}
}

func FromLimitEvent(l usage.LimitEvent) LimitEvent {
	return LimitEvent{
		DedupeKey:      l.DedupeKey,
		AccountRefHash: l.AccountRefHash,
		Provider:       string(l.Provider),
		OccurredAt:     l.OccurredAt.UTC(),
		ObservedAt:     l.ObservedAt.UTC(),
		SessionID:      l.SessionID,
		RequestID:      l.RequestID,
		Kind:           string(l.Kind),
		Source:         l.Source,
		Evidence:       l.Evidence,
		HTTPStatus:     l.HTTPStatus,
	}
}

func (l LimitEvent) ToDomain() usage.LimitEvent {
	return usage.LimitEvent{
		DedupeKey:      l.DedupeKey,
		AccountRefHash: l.AccountRefHash,
		Provider:       account.Provider(l.Provider),
		OccurredAt:     l.OccurredAt,
		ObservedAt:     l.ObservedAt,
		SessionID:      l.SessionID,
		RequestID:      l.RequestID,
		Kind:           usage.LimitKind(l.Kind),
		Source:         l.Source,
		Evidence:       l.Evidence,
		HTTPStatus:     l.HTTPStatus,
	}
}

func FromSnapshot(s quota.Snapshot) Snapshot {
	out := Snapshot{
		AccountRefHash: s.AccountRefHash,
		AccountHint:    s.AccountHint,
		PlanType:       s.PlanType,
		Provider:       string(s.Provider),
		Source:         string(s.Source),
		ObservedAt:     s.ObservedAt.UTC(),
	}
	for _, b := range s.Buckets {
		out.Buckets = append(out.Buckets, Bucket{
			Key:           string(b.Key),
			UsedPercent:   b.UsedPercent,
			ResetsAt:      b.ResetsAt,
			WindowMinutes: b.WindowMinutes,
		})
	}
	return out
}

func (s Snapshot) ToDomain() quota.Snapshot {
	out := quota.Snapshot{
		AccountRefHash: s.AccountRefHash,
		AccountHint:    s.AccountHint,
		PlanType:       s.PlanType,
		Provider:       account.Provider(s.Provider),
		Source:         quota.Source(s.Source),
		ObservedAt:     s.ObservedAt,
	}
	for _, b := range s.Buckets {
		out.Buckets = append(out.Buckets, quota.Bucket{
			Key:           quota.BucketKey(b.Key),
			UsedPercent:   b.UsedPercent,
			ResetsAt:      b.ResetsAt,
			WindowMinutes: b.WindowMinutes,
		})
	}
	return out
}

func FromObservation(o account.Observation) Observation {
	return Observation{
		Provider:       string(o.Provider),
		Source:         string(o.Source),
		AccountRefHash: o.ExternalRefHash,
		Hint:           o.Hint,
		PlanType:       o.PlanType,
		ObservedAt:     o.ObservedAt.UTC(),
	}
}

// CapacityReasonUnsupportedProvider is the reason a report has no
// calibration or scenarios: only Claude's plans are modelled.
const CapacityReasonUnsupportedProvider = "unsupported_provider"

// CapacityReport is an account's recorded demand, how its plans' limits were
// measured against it, and that demand replayed under other plans. Costs are
// API-equivalent USD, a weight and not a bill. Basis, fit and exclusion
// values are codes the viewers translate.
type CapacityReport struct {
	AccountID    string    `json:"account_id"`
	AccountLabel string    `json:"account_label"`
	Provider     string    `json:"provider"`
	CurrentPlan  string    `json:"current_plan"`
	Period       string    `json:"period"`
	Start        time.Time `json:"start"`
	End          time.Time `json:"end"`
	// Reason says why there is no calibration or scenario.
	Reason      string             `json:"reason,omitempty"`
	Demand      CapacityDemand     `json:"demand"`
	Members     []CapacityMember   `json:"members"`
	Plans       []PlanIntervalDTO  `json:"plans"`
	Calibration []CalibrationRow   `json:"calibration"`
	Multiples   []CapacityMultiple `json:"multiples"`
	Windows     []ObservedWindow   `json:"windows"`
	Saturation  []SaturationRow    `json:"saturation"`
	Scenarios   []CapacityScenario `json:"scenarios"`
	// Readings are the provider's own reports of the 5-hour limit's use in
	// the period, as Series points.
	Readings [][2]float64 `json:"readings"`
	// BorderlinePercent is the use of a limit from which its fit reads as
	// borderline, for the viewers' charts to mark.
	BorderlinePercent int `json:"borderline_percent"`
	// LimitHits are the limits and refusals Claude Code logged in the
	// period, newest first.
	LimitHits []LimitHit `json:"limit_hits"`
}

// LimitHit is one limit or refusal an account's member hit. Kind and
// Evidence are codes the viewers translate; Evidence "gateway" marks a
// throttle by a proxy, not by the plan. Plan is the account's plan at the
// time, empty when unknown.
type LimitHit struct {
	At       time.Time `json:"at"`
	Kind     string    `json:"kind"`
	Evidence string    `json:"evidence,omitempty"`
	Plan     string    `json:"plan"`
	Member   string    `json:"member"`
}

type CapacityDemand struct {
	Tokens        int64     `json:"tokens"`
	Requests      int       `json:"requests"`
	CostUSD       float64   `json:"cost_usd"`
	RollingPeak   float64   `json:"rolling_peak_usd"`
	RollingPeakAt time.Time `json:"rolling_peak_at"`
}

type CapacityMember struct {
	PersonID    string  `json:"person_id"`
	Name        string  `json:"name"`
	Tokens      int64   `json:"tokens"`
	Requests    int     `json:"requests"`
	CostUSD     float64 `json:"cost_usd"`
	RollingPeak float64 `json:"rolling_peak_usd"`
}

type PlanIntervalDTO struct {
	ID          string     `json:"id"`
	PlanType    string     `json:"plan_type"`
	EffectiveAt time.Time  `json:"effective_at"`
	EndedAt     *time.Time `json:"ended_at,omitempty"`
	Reason      string     `json:"reason"`
	Source      string     `json:"source"`
	Precision   string     `json:"precision"`
}

// CalibrationRow is how much of a plan's limit one USD of demand used,
// measured over its windows. Plan is empty for windows no plan could be
// told for.
type CalibrationRow struct {
	Bucket  string `json:"bucket"`
	Plan    string `json:"plan"`
	Samples int    `json:"samples"`
	// Rate is the median percent per USD, RateMin and RateMax its range.
	Rate    float64 `json:"rate"`
	RateMin float64 `json:"rate_min"`
	RateMax float64 `json:"rate_max"`
	// CapacityUSD is the demand that uses the whole limit, 100 / Rate.
	CapacityUSD float64 `json:"capacity_usd"`
}

// CapacityMultiple compares Max 20x with Max 5x. Official is what
// Anthropic publishes, zero where it publishes none.
type CapacityMultiple struct {
	Bucket   string  `json:"bucket"`
	Observed float64 `json:"observed"`
	Official float64 `json:"official"`
}

// ObservedWindow is one 5-hour window readings saw, to check a plan's
// calibration against what happened.
type ObservedWindow struct {
	Start      time.Time  `json:"start"`
	ResetsAt   time.Time  `json:"resets_at"`
	Plan       string     `json:"plan"`
	MaxPercent float64    `json:"max_percent"`
	Saturated  bool       `json:"saturated"`
	FirstFull  *time.Time `json:"first_full,omitempty"`
	// CostUSD is the demand recorded from the window's start to its peak.
	CostUSD float64 `json:"cost_usd"`
	// PredictedPercent is CostUSD at the plan's measured rate.
	PredictedPercent *float64 `json:"predicted_percent,omitempty"`
	// Excluded says why the window gives no calibration sample.
	Excluded string `json:"excluded,omitempty"`
	// LimitHit is whether a 5-hour limit was logged inside the window.
	LimitHit bool `json:"limit_hit,omitempty"`
}

// SaturationRow counts a plan's windows in the period that reached 100%, and
// the limit hits logged for it.
type SaturationRow struct {
	Bucket    string `json:"bucket"`
	Plan      string `json:"plan"`
	Windows   int    `json:"windows"`
	Saturated int    `json:"saturated"`
	Hits      int    `json:"hits"`
}

// CapacityScenario replays the account's demand under a plan: shared by
// everyone, or one plan for each member.
type CapacityScenario struct {
	ID       string           `json:"id"`
	Plan     string           `json:"plan"`
	Shared   bool             `json:"shared"`
	FiveHour FiveHourResult   `json:"five_hour"`
	Weekly   WeeklyResult     `json:"weekly"`
	Members  []ScenarioMember `json:"members,omitempty"`
}

// ScenarioMember is one member's own plan in a separate scenario.
type ScenarioMember struct {
	PersonID string         `json:"person_id"`
	Name     string         `json:"name"`
	FiveHour FiveHourResult `json:"five_hour"`
	Weekly   WeeklyResult   `json:"weekly"`
}

// FiveHourResult is demand replayed against a 5-hour limit. Basis says
// where the capacity came from, Fit how the peak reads. A scenario of
// separate plans sums its members' windows and takes their worst figures.
type FiveHourResult struct {
	Basis       string     `json:"basis"`
	CapacityUSD float64    `json:"capacity_usd"`
	Fit         string     `json:"fit,omitempty"`
	Windows     int        `json:"windows"`
	HitWindows  int        `json:"hit_windows"`
	FirstHit    *time.Time `json:"first_hit,omitempty"`
	// PeakPercent is the most use of any session's allowance.
	PeakPercent float64 `json:"peak_percent"`
	// BlockedPercent is the share of demand after a session's limit was hit.
	BlockedPercent     float64 `json:"blocked_percent"`
	RollingPeakPercent float64 `json:"rolling_peak_percent"`
	RollingP50Percent  float64 `json:"rolling_p50_percent"`
	RollingP95Percent  float64 `json:"rolling_p95_percent"`
	// Series is the use of the session limit over time, as [unix seconds,
	// percent] points each holding until the next; empty for the sum of
	// separate limits.
	Series [][2]float64 `json:"series,omitempty"`
}

// WeeklyResult is demand replayed against a weekly limit.
type WeeklyResult struct {
	Basis       string         `json:"basis"`
	CapacityUSD float64        `json:"capacity_usd"`
	Fit         string         `json:"fit,omitempty"`
	PeakPercent float64        `json:"peak_percent"`
	HitWindows  int            `json:"hit_windows"`
	Windows     []WeeklyWindow `json:"windows"`
	// Series is the week's running use of the limit, in the form of
	// FiveHourResult.Series; empty for the worst of separate limits.
	Series [][2]float64 `json:"series,omitempty"`
}

type WeeklyWindow struct {
	Start       time.Time  `json:"start"`
	End         time.Time  `json:"end"`
	PeakPercent float64    `json:"peak_percent"`
	HitAt       *time.Time `json:"hit_at,omitempty"`
}

// UsageReport is one member's usage over a period for the popup's usage
// view: totals, the cost split by kind and speed, each product and model,
// and a series over time. Like MemberUsage, the totals count only the
// quota's own models; third-party models are listed among Models with no
// cost.
type UsageReport struct {
	PersonID string    `json:"person_id"`
	Name     string    `json:"name"`
	IsYou    bool      `json:"is_you"`
	Period   string    `json:"period"`
	Start    time.Time `json:"start"`
	End      time.Time `json:"end"`
	// BinMinutes is the length of each Series bin: an hour over a day, a
	// day otherwise, aligned to the viewer's time zone.
	BinMinutes int         `json:"bin_minutes"`
	Total      UsageTotals `json:"total"`
	Sessions   int         `json:"sessions"`
	Cost       CostParts   `json:"cost"`
	// Speeds splits the cost by the speed requests were served at;
	// "standard" also holds requests logged without one.
	Speeds   []SpeedUsage   `json:"speeds"`
	Products []ProductUsage `json:"products"`
	// Models are the busiest first.
	Models []ReportModel `json:"models"`
	// Series holds only bins with usage, one point per product.
	Series []UsagePoint `json:"series"`
	// Devices are the member's devices, which QueryDevice may name.
	Devices []DeviceOption `json:"devices"`
}

// CostParts is an API-equivalent cost split by the kind of token, in USD.
type CostParts struct {
	Input       float64 `json:"input"`
	CachedInput float64 `json:"cached_input"`
	CacheWrite  float64 `json:"cache_write"`
	Output      float64 `json:"output"`
	// CacheSavings is what the cached input would have cost as plain input.
	CacheSavings float64 `json:"cache_savings"`
}

type SpeedUsage struct {
	Speed   string  `json:"speed"`
	Tokens  int64   `json:"tokens"`
	CostUSD float64 `json:"cost_usd"`
}

type ProductUsage struct {
	Product  string      `json:"product"`
	Sessions int         `json:"sessions"`
	Totals   UsageTotals `json:"totals"`
}

type ReportModel struct {
	Model      string      `json:"model"`
	Gateway    string      `json:"gateway,omitempty"`
	Product    string      `json:"product"`
	ThirdParty bool        `json:"third_party,omitempty"`
	Totals     UsageTotals `json:"totals"`
}

type UsagePoint struct {
	Start   time.Time `json:"start"`
	Product string    `json:"product"`
	// Tokens counts input, cached input, cache writes and output together.
	Tokens  int64   `json:"tokens"`
	CostUSD float64 `json:"cost_usd"`
}

type DeviceOption struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Member is one person on the server with their devices that can sync.
type Member struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	IsYou bool   `json:"is_you"`
	// Admin can revoke any member's device and hand the role on.
	Admin   bool         `json:"admin,omitempty"`
	Devices []DeviceInfo `json:"devices"`
}

type DeviceInfo struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	Platform   string     `json:"platform"`
	LastSeenAt *time.Time `json:"last_seen_at,omitempty"`
	// Current is the device asking.
	Current bool `json:"current,omitempty"`
}

// InviteInfo is one of the viewer's join links. Only a hash of the code is
// kept, so a link can be read only when it is made.
type InviteInfo struct {
	ID        string     `json:"id"`
	CreatedAt *time.Time `json:"created_at,omitempty"`
	ExpiresAt time.Time  `json:"expires_at"`
	UsedAt    *time.Time `json:"used_at,omitempty"`
	// DeviceName is the device that used the link.
	DeviceName string `json:"device_name,omitempty"`
}
