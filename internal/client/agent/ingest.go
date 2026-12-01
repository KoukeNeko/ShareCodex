package agent

import (
	"context"
	"fmt"
	"os"
	"slices"
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/account"
	"github.com/KoukeNeko/ShareCodex/internal/provider/anthropic/desktop"
	"github.com/KoukeNeko/ShareCodex/internal/provider/anthropic/statusline"
	"github.com/KoukeNeko/ShareCodex/internal/provider/anthropic/transcript"
	"github.com/KoukeNeko/ShareCodex/internal/provider/google/antigravity"
	"github.com/KoukeNeko/ShareCodex/internal/provider/openai/codex/rollout"
	"github.com/KoukeNeko/ShareCodex/internal/provider/opencodex"
	"github.com/KoukeNeko/ShareCodex/internal/quota"
	"github.com/KoukeNeko/ShareCodex/internal/scan"
	"github.com/KoukeNeko/ShareCodex/internal/usage"
)

type parsed struct {
	events    []usage.Event
	limits    []usage.LimitEvent
	snapshots []quota.Snapshot
	badLines  int
}

type source struct {
	provider account.Provider
	roots    func() []string
	// list finds the session files under roots.
	list  func([]string) (map[string]scan.FileState, error)
	parse func(path string) (parsed, error)
}

var sources = []source{
	{account.ProviderAnthropic, claudeRoots, scan.List, func(path string) (parsed, error) {
		return parseFile(path, func(f *os.File) (parsed, error) {
			r, err := transcript.Parse(f)
			return parsed{events: r.Events, limits: r.LimitEvents, badLines: r.BadLines}, err
		})
	}},
	{account.ProviderOpenAI, rollout.Roots, scan.List, func(path string) (parsed, error) {
		return parseFile(path, func(f *os.File) (parsed, error) {
			r, err := rollout.Parse(f)
			return parsed{events: r.Events, snapshots: r.Snapshots, badLines: r.BadLines}, err
		})
	}},
	// agy keeps each conversation in a SQLite database rather than a log.
	{account.ProviderGoogle, googleRoots, antigravity.List, func(path string) (parsed, error) {
		events, err := antigravity.Parse(path)
		return parsed{events: events}, err
	}},
}

// parseFile opens a session log for a parser that reads it as a stream.
func parseFile(path string, parse func(*os.File) (parsed, error)) (parsed, error) {
	f, err := os.Open(path)
	if err != nil {
		return parsed{}, err
	}
	defer f.Close()
	return parse(f)
}

func (a *Agent) scanAll(ctx context.Context) {
	a.ledgerMu.Lock()
	defer a.ledgerMu.Unlock()
	known, err := a.store.KnownFiles(ctx)
	if err != nil {
		a.log.Error("load scanned files", "err", err)
		return
	}
	changed := false
	for _, src := range sources {
		n, err := a.scanSource(ctx, src, known)
		if err != nil {
			a.recordError(src.provider, err)
			continue
		}
		changed = changed || n > 0
	}
	n, err := a.ingestStatusLine(ctx)
	if err != nil {
		a.recordError(account.ProviderAnthropic, err)
	}
	if changed || n > 0 {
		kick(a.kickSync)
		a.changed()
	}
}

// claudeRoots adds the transcripts of Claude Desktop's Cowork sessions to
// Claude Code's own.
func claudeRoots() []string {
	roots := transcript.Roots()
	if dir, err := desktop.Dir(); err == nil {
		roots = append(roots, desktop.CoworkRoots(dir)...)
	}
	return roots
}

// googleRoots adds the conversations of the agy T3 Code runs to agy's own.
func googleRoots() []string {
	return append(antigravity.Roots(), antigravity.T3Roots()...)
}

// accounts attributes one provider's usage to pooled accounts.
type accounts struct {
	provider account.Provider
	// cli is the CLI's sign-in timeline.
	cli []account.Observation
	// desktopSeen is true once Claude Desktop has been observed.
	desktopSeen bool
	// desktop maps Claude Desktop's session IDs to the organization it filed
	// them under; see loadSessions.
	desktop map[string]string
	// t3 maps the conversations of the agy T3 Code runs to its sign-ins;
	// see loadSessions.
	t3 map[string][]account.Observation
	// since is the device's first observation from any app. Usage from
	// before it is not part of the shared ledger.
	since time.Time
}

func (a *Agent) loadAccounts(ctx context.Context, p account.Provider) (accounts, error) {
	cli, err := a.store.Observations(ctx, p, account.SourceCLI)
	if err != nil {
		return accounts{}, err
	}
	ac := accounts{provider: p, cli: cli}
	if len(cli) > 0 {
		ac.since = cli[0].ObservedAt
	}
	if p != account.ProviderAnthropic {
		return ac, nil
	}
	dsk, err := a.store.Observations(ctx, p, account.SourceClaudeDesktop)
	if err != nil {
		return accounts{}, err
	}
	if len(dsk) > 0 {
		ac.desktopSeen = true
		if ac.since.IsZero() || dsk[0].ObservedAt.Before(ac.since) {
			ac.since = dsk[0].ObservedAt
		}
	}
	return ac, nil
}

// loadSessions reads Claude Desktop's sessions, or T3 Code's agy
// conversations, which resolve needs for their usage. It is separate from
// loadAccounts so a scan that finds no changed files does not read them.
func (ac *accounts) loadSessions() error {
	if ac.provider == account.ProviderGoogle {
		var err error
		if ac.t3, err = antigravity.T3Sessions(); err != nil {
			return fmt.Errorf("read T3 Code's agy logs: %w", err)
		}
		return nil
	}
	if !ac.desktopSeen {
		return nil
	}
	dir, err := desktop.Dir()
	if err != nil {
		return err
	}
	if ac.desktop, err = desktop.Sessions(dir); err != nil {
		return fmt.Errorf("read Claude Desktop sessions: %w", err)
	}
	return nil
}

// pooled reports whether any usage can be attributed yet: the CLI has been
// seen on a pooled account, or Claude Desktop has been used.
func (ac accounts) pooled() bool {
	return anyPooled(ac.cli) || ac.desktopSeen
}

// resolve returns the account of usage at t from a session and transcript
// entrypoint. Usage from Claude Desktop uses the organization Desktop filed
// its session under; any other usage, including a terminal session Desktop
// happens to list, uses the CLI's account at t. Desktop sessions whose
// metadata is gone, and Desktop set up for third-party inference, have no
// known pooled account.
func (ac accounts) resolve(sessionID, entrypoint string, t time.Time) (string, bool) {
	// A conversation of T3 Code's agy uses the account its server was
	// signed into, never agy's own.
	if obs, ok := ac.t3[sessionID]; ok {
		if t.Before(ac.since) {
			return "", false
		}
		ref, ok := account.ResolveAt(obs, ac.provider, t)
		return ref, ok && ref != ""
	}
	if ac.provider == account.ProviderAnthropic {
		switch {
		case desktop.ThirdParty(entrypoint):
			return "", false
		case desktop.FromDesktop(entrypoint):
			org, ok := ac.desktop[sessionID]
			if !ok || t.Before(ac.since) {
				return "", false
			}
			return account.HashExternalRef(account.ProviderAnthropic, org), true
		}
	}
	ref, ok := account.ResolveAt(ac.cli, ac.provider, t)
	return ref, ok && ref != ""
}

// scanSource ingests changed files of one provider. Nothing is read until
// the device has been seen signed into a pooled account: usage from before
// joining is not part of the shared ledger.
func (a *Agent) scanSource(ctx context.Context, src source, known map[string]scan.FileState) (int, error) {
	ac, err := a.loadAccounts(ctx, src.provider)
	if err != nil {
		return 0, err
	}
	if !ac.pooled() {
		return 0, nil
	}
	current, err := src.list(src.roots())
	if err != nil {
		return 0, fmt.Errorf("list session logs: %w", err)
	}
	paths := scan.Changed(known, current)
	if src.provider == account.ProviderAnthropic {
		reviewed, err := a.store.AttributionReviewed(ctx)
		if err != nil {
			return 0, err
		}
		if !reviewed {
			for path := range current {
				if _, seen := known[path]; seen && !slices.Contains(paths, path) {
					paths = append(paths, path)
				}
			}
		}
	}
	if len(paths) == 0 {
		if src.provider == account.ProviderAnthropic {
			return 0, a.store.MarkAttributionReviewed(ctx)
		}
		return 0, nil
	}

	// A new session may have started after an account switch; check the
	// identity before attributing it, at most once a minute.
	for _, p := range paths {
		if _, seen := known[p]; !seen && time.Since(lastObservedAt(ac.cli)) > time.Minute {
			a.observe(ctx, src.provider)
			if ac, err = a.loadAccounts(ctx, src.provider); err != nil {
				return 0, err
			}
			break
		}
	}
	if err := ac.loadSessions(); err != nil {
		return 0, err
	}

	total := 0
	for _, path := range paths {
		n, err := a.ingestFile(ctx, src, path, current[path], ac)
		if err != nil {
			return total, err
		}
		total += n
	}
	if src.provider == account.ProviderAnthropic {
		if err := a.store.MarkAttributionReviewed(ctx); err != nil {
			return total, err
		}
	}
	return total, nil
}

func (a *Agent) ingestFile(ctx context.Context, src source, path string, st scan.FileState, ac accounts) (int, error) {
	res, err := src.parse(path)
	if err != nil {
		return 0, fmt.Errorf("parse %s: %w", path, err)
	}
	if res.badLines > 0 {
		a.log.Warn("skipped unreadable lines", "file", path, "count", res.badLines)
	}

	// A client can reach another provider's subscription through a gateway,
	// such as Claude Code using ChatGPT through OpenCodex. Those requests go
	// with that provider's CLI account at the time.
	others := map[account.Provider]accounts{}
	events := res.events[:0]
	for _, e := range res.events {
		if e.Provider == account.ProviderOpenAI && e.Gateway == usage.GatewayOpenCodex {
			// OpenCodex may have sent it to a ChatGPT account other than
			// Codex's own; that usage is not this account's quota.
			if r, ok := opencodex.Match(a.openCodex.records(a.log), e.OccurredAt, e.Tokens); ok && r.Provider != opencodex.MainChatGPT {
				e.ThirdParty = true
			}
		}
		if e.Provider != src.provider {
			other, ok := others[e.Provider]
			if !ok {
				if other, err = a.loadAccounts(ctx, e.Provider); err != nil {
					return 0, err
				}
				others[e.Provider] = other
			}
			if ref, ok := other.resolve("", "", e.OccurredAt); ok {
				e.AccountRefHash = ref
				events = append(events, e)
			}
			continue
		}
		entrypoint := e.Originator
		// Claude Desktop set up for third-party inference has no Claude
		// account, so its usage is third-party and goes with the device's
		// Claude Code account.
		if desktop.ThirdParty(entrypoint) {
			e.ThirdParty, entrypoint = true, ""
		}
		if ref, ok := ac.resolve(e.SessionID, entrypoint, e.OccurredAt); ok {
			e.AccountRefHash = ref
			events = append(events, e)
		}
	}
	// Rollout snapshots carry no session; they follow the CLI's timeline.
	var snaps []quota.Snapshot
	for _, snap := range res.snapshots {
		if ref, ok := ac.resolve("", "", snap.ObservedAt); ok {
			snap.AccountRefHash = ref
			snaps = append(snaps, snap)
		}
	}
	// Limit events belong to the account in use when they were logged,
	// resolved like usage from the same session.
	var limits []usage.LimitEvent
	now := time.Now()
	for _, l := range res.limits {
		if ref, ok := ac.resolve(l.SessionID, l.Originator, l.OccurredAt); ok {
			l.AccountRefHash, l.ObservedAt = ref, now
			limits = append(limits, l)
		}
	}
	return a.store.IngestFile(ctx, path, st, events, snaps, limits)
}

func (a *Agent) ingestStatusLine(ctx context.Context) (int, error) {
	dir := a.SpoolDir()
	if err := statusline.PruneSpool(dir, spoolMaxAge, time.Now()); err != nil {
		return 0, err
	}
	spooled, err := statusline.ReadSpool(dir)
	if err != nil || len(spooled) == 0 {
		return 0, err
	}
	ac, err := a.loadAccounts(ctx, account.ProviderAnthropic)
	if err != nil {
		return 0, err
	}
	if err := ac.loadSessions(); err != nil {
		return 0, err
	}
	// Snapshots have no session ID in the ledger. Do not move one when more
	// than one spooled session could have produced a reading at that time.
	readingsAt := make(map[int64]int, len(spooled))
	for _, sp := range spooled {
		readingsAt[sp.Snapshot.ObservedAt.UnixMilli()]++
	}
	n := 0
	for _, sp := range spooled {
		// Claude Desktop's sessions run the statusLine too, under Desktop's
		// own account; the session's recorded usage tells which app ran it.
		entrypoint, err := a.store.SessionOriginatorAt(ctx, sp.SessionID, sp.Snapshot.ObservedAt)
		if err != nil {
			return n, err
		}
		if entrypoint == "" {
			continue
		}
		ref, ok := ac.resolve(sp.SessionID, entrypoint, sp.Snapshot.ObservedAt)
		if !ok {
			continue
		}
		sp.Snapshot.AccountRefHash = ref
		if readingsAt[sp.Snapshot.ObservedAt.UnixMilli()] == 1 {
			corrected, err := a.store.CorrectSnapshot(ctx, sp.Snapshot)
			if err != nil {
				return n, err
			}
			if corrected {
				n++
				continue
			}
		}
		if err := a.store.AddSnapshot(ctx, sp.Snapshot); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

func anyPooled(obs []account.Observation) bool {
	for _, o := range obs {
		if o.ExternalRefHash != "" {
			return true
		}
	}
	return false
}
