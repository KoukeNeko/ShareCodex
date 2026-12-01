package agent

import (
	"strings"
	"testing"
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/syncapi"
)

func TestQuotaNotices(t *testing.T) {
	now := time.Date(2026, 12, 2, 14, 32, 0, 0, time.Local)
	reset := now.Add(2*time.Hour + 36*time.Minute)
	overview := func(used float64, resetsAt time.Time) *syncapi.Overview {
		return &syncapi.Overview{Accounts: []syncapi.AccountOverview{{
			ID: "a1", Provider: "anthropic", Label: "Team",
			Buckets: []syncapi.BucketOverview{{Key: "five_hour", UsedPercent: used, ResetsAt: &resetsAt, WindowMinutes: 300}},
		}}}
	}
	var st notifyState

	if got := quotaNotices(overview(60, reset), &st, 15, true, "en", now); len(got) != 0 {
		t.Fatalf("40%% left notified: %+v", got)
	}
	got := quotaNotices(overview(90, reset), &st, 15, true, "zh-TW", now)
	if len(got) != 1 || got[0].Title != "Claude · Team 快用完了" || got[0].AccountID != "a1" {
		t.Fatalf("low notice = %+v", got)
	}
	// 90% used in 2h24m runs out 16 minutes later, 2h20m before the reset.
	if !strings.Contains(got[0].Body, "14:48") || !strings.Contains(got[0].Body, "2 小時 20 分") {
		t.Fatalf("low body = %q", got[0].Body)
	}
	if got := quotaNotices(overview(95, reset), &st, 15, true, "en", now); len(got) != 0 {
		t.Fatalf("low notified twice: %+v", got)
	}

	next := reset.Add(5 * time.Hour)
	got = quotaNotices(overview(2, next), &st, 15, true, "en", reset.Add(time.Minute))
	if len(got) != 1 || got[0].ID != "reset:a1:five_hour" || got[0].Body != "The 5-hour limit is back to 100%." {
		t.Fatalf("reset notice = %+v", got)
	}
	if got := quotaNotices(overview(2, next), &st, 15, true, "en", reset.Add(2*time.Minute)); len(got) != 0 {
		t.Fatalf("reset notified twice: %+v", got)
	}

	if got := quotaNotices(overview(95, next), &st, 0, true, "en", reset.Add(time.Hour)); len(got) != 0 {
		t.Fatalf("low notified while off: %+v", got)
	}
}

func TestSyncNotice(t *testing.T) {
	now := time.Date(2026, 12, 2, 14, 0, 0, 0, time.UTC)
	var st notifyState
	if got := syncNotice(&st, "server unreachable", true, "en", now); len(got) != 0 {
		t.Fatalf("first failure notified: %+v", got)
	}
	got := syncNotice(&st, "server unreachable", true, "en", now.Add(11*time.Minute))
	if len(got) != 1 || !strings.HasPrefix(got[0].Body, "server unreachable.") {
		t.Fatalf("stall notice = %+v", got)
	}
	if got := syncNotice(&st, "server unreachable", true, "en", now.Add(30*time.Minute)); len(got) != 0 {
		t.Fatalf("stall notified twice: %+v", got)
	}
	syncNotice(&st, "", true, "en", now.Add(31*time.Minute))
	syncNotice(&st, "server unreachable", true, "en", now.Add(32*time.Minute))
	if got := syncNotice(&st, "server unreachable", true, "en", now.Add(43*time.Minute)); len(got) != 1 {
		t.Fatalf("a new failure streak was not notified: %+v", got)
	}
}
