package agent

import (
	"context"
	"errors"
	"os/exec"
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/account"
	"github.com/KoukeNeko/ShareCodex/internal/provider/anthropic/desktop"
	claudeidentity "github.com/KoukeNeko/ShareCodex/internal/provider/anthropic/identity"
	"github.com/KoukeNeko/ShareCodex/internal/provider/google/antigravity"
	"github.com/KoukeNeko/ShareCodex/internal/provider/openai/codex/appserver"
)

// observeAll records which account each CLI is signed into. Codex also
// reports its current rate limits in the same call.
func (a *Agent) observeAll(ctx context.Context) {
	a.observe(ctx, account.ProviderAnthropic)
	a.observe(ctx, account.ProviderOpenAI)
	a.observe(ctx, account.ProviderGoogle)
	a.observeDesktop(ctx)
	a.observeT3(ctx)
}

// observeT3 records the accounts T3 Code's agy signed into, at each of its
// server's starts, so they reach the server with their hints.
func (a *Agent) observeT3(ctx context.Context) {
	sessions, err := antigravity.T3Sessions()
	if err != nil {
		a.recordError(account.ProviderGoogle, err)
		return
	}
	added := false
	for _, obs := range sessions {
		for _, o := range obs {
			if err := a.store.AddObservation(ctx, o); err != nil {
				a.recordError(account.ProviderGoogle, err)
				return
			}
			added = added || o.ExternalRefHash != ""
		}
	}
	if added {
		kick(a.kickSync)
	}
}

// observeDesktop records the account Claude Desktop last used, at the time
// it used it. Desktop's sign-in cannot be asked for without reading its
// credentials, so its latest recorded usage stands in for it. Until Desktop
// has recorded usage, a first sighting without an account marks when its
// usage starts counting; it is never sent to the server.
func (a *Agent) observeDesktop(ctx context.Context) {
	ref, at, err := a.store.LastUse(ctx, account.ProviderAnthropic, desktop.Entrypoints)
	if err != nil {
		a.log.Error("load Claude Desktop usage", "err", err)
		return
	}
	o := account.Observation{Provider: account.ProviderAnthropic, Source: account.SourceClaudeDesktop, ExternalRefHash: ref, ObservedAt: at}
	if ref == "" {
		seen, err := a.store.Observations(ctx, account.ProviderAnthropic, account.SourceClaudeDesktop)
		if err != nil {
			a.log.Error("load Claude Desktop observations", "err", err)
			return
		}
		if len(seen) > 0 {
			return
		}
		dir, err := desktop.Dir()
		if err != nil {
			a.log.Warn("locate Claude Desktop", "err", err)
			return
		}
		sessions, err := desktop.Sessions(dir)
		if err != nil {
			a.log.Warn("read Claude Desktop sessions", "err", err)
			return
		}
		if len(sessions) == 0 {
			return
		}
		o.ObservedAt = time.Now()
	}
	if err := a.store.AddObservation(ctx, o); err != nil {
		a.log.Error("save Claude Desktop account", "err", err)
		return
	}
	kick(a.kickSync)
}

func (a *Agent) observe(ctx context.Context, p account.Provider) {
	var (
		o   account.Observation
		err error
	)
	switch p {
	case account.ProviderAnthropic:
		o, err = claudeidentity.Observe(ctx)
	case account.ProviderOpenAI:
		var res appserver.Result
		res, err = appserver.Read(ctx, a.version)
		o = res.Observation
		if err == nil && res.Snapshot != nil {
			if err := a.store.AddSnapshot(ctx, *res.Snapshot); err != nil {
				a.log.Error("save codex rate limits", "err", err)
			}
		}
	case account.ProviderGoogle:
		o, err = antigravity.Observe()
	}
	if errors.Is(err, exec.ErrNotFound) {
		a.setProvider(p, func(s *ProviderState) { *s = ProviderState{Provider: p, Status: StatusNotInstalled} })
		return
	}
	if err != nil {
		a.recordError(p, err)
		return
	}
	if err := a.store.AddObservation(ctx, o); err != nil {
		a.recordError(p, err)
		return
	}
	now := time.Now()
	a.setProvider(p, func(s *ProviderState) {
		s.Error = ""
		s.LastSuccess = &now
		s.AccountHint, s.PlanType = o.Hint, o.PlanType
		s.Status = StatusOK
		if o.ExternalRefHash == "" {
			s.Status = StatusNotPooled
		}
	})
	kick(a.kickSync)
}

// lastObservedAt is when the provider's identity was last recorded.
func lastObservedAt(obs []account.Observation) time.Time {
	if len(obs) == 0 {
		return time.Time{}
	}
	return obs[len(obs)-1].ObservedAt
}
