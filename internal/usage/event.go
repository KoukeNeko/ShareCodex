// Package usage is the append-only ledger of coding-agent requests.
// Aggregates are always recomputed from events, never stored as the source
// of truth.
package usage

import (
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/account"
)

type Product string

const (
	ProductClaudeCode  Product = "claude-code"
	ProductCodex       Product = "codex"
	ProductAntigravity Product = "antigravity"
)

// Tokens uses one convention across providers: Input excludes cached input,
// and Output includes ReasoningOutput (reported separately for display).
type Tokens struct {
	Input           int64
	CachedInput     int64
	CacheWrite      int64
	Output          int64
	ReasoningOutput int64
}

func (t Tokens) Add(o Tokens) Tokens {
	return Tokens{
		Input:           t.Input + o.Input,
		CachedInput:     t.CachedInput + o.CachedInput,
		CacheWrite:      t.CacheWrite + o.CacheWrite,
		Output:          t.Output + o.Output,
		ReasoningOutput: t.ReasoningOutput + o.ReasoningOutput,
	}
}

// Event is one model request observed on a device. Prompts, working
// directories and project paths are never recorded.
type Event struct {
	// DedupeKey is unique per upstream request and is built by the provider
	// adapter that parsed it, so re-reading a file is idempotent.
	DedupeKey string

	// AccountRefHash is empty until the account timeline resolves it.
	AccountRefHash string
	DeviceID       string

	Provider   account.Provider
	Product    Product
	Originator string
	SessionID  string
	Model      string
	OccurredAt time.Time
	// ThirdParty marks a request to another vendor's model, or through a
	// third-party gateway, from a Claude client. It is recorded against the
	// account the client was signed into but never draws on its quota.
	ThirdParty bool
	// Gateway names the service a third-party request went through, when
	// the client's log shows it (GatewayOpenCodex, GatewayOllama); empty
	// otherwise.
	Gateway string

	RequestID       string
	ParentRequestID string
	Effort          string
	// Speed is the speed the request was served at, "standard" or "fast",
	// when the client logs it.
	Speed      string
	Status     string
	Aggregated bool

	Tokens Tokens
}

// Gateways a Claude client's third-party requests are recognised as going
// through.
const (
	GatewayOpenCodex = "opencodex"
	GatewayOllama    = "ollama"
)
