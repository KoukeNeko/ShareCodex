package antigravity

import (
	"encoding/base64"
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/quota"
)

// The figures come from a real reply: Gemini models share one pool that was
// in use, the other vendors' models another that had not started.
const sampleModels = `{"models": {
	"gemini-3.8-flash-tiered": {"quotaInfo": {"remainingFraction": 0.9899, "resetTime": "2026-10-01T14:16:51Z"}},
	"gemini-3.1-pro-high": {"displayName": "Gemini 3.1 Pro (High)", "quotaInfo": {"remainingFraction": 0.9899, "resetTime": "2026-10-01T14:16:51Z"}},
	"claude-opus-4-6-thinking": {"quotaInfo": {"remainingFraction": 1, "resetTime": "2026-10-01T14:35:15Z"}},
	"gpt-oss-120b-medium": {"quotaInfo": {"remainingFraction": 1, "resetTime": "2026-10-01T14:35:15Z"}},
	"chat_23310": {"quotaInfo": {"remainingFraction": 1}},
	"tab_flash_lite_preview": {"quotaInfo": {"remainingFraction": 1}}
}}`

func TestQuotaPools(t *testing.T) {
	var r modelsResponse
	if err := json.Unmarshal([]byte(sampleModels), &r); err != nil {
		t.Fatal(err)
	}
	got := map[quota.BucketKey]quota.Bucket{}
	for _, b := range r.buckets() {
		got[b.Key] = b
	}
	if len(got) != 2 {
		t.Fatalf("buckets = %+v, want one per pool", got)
	}
	gemini, claude := got["five_hour_gemini"], got["five_hour_claude"]
	if gemini.UsedPercent == nil || math.Abs(*gemini.UsedPercent-1.01) > 1e-9 || !gemini.ResetsAt.Equal(time.Date(2026, 10, 1, 14, 16, 51, 0, time.UTC)) || *gemini.WindowMinutes != 300 {
		t.Errorf("gemini = %v %v %v", *gemini.UsedPercent, gemini.ResetsAt, *gemini.WindowMinutes)
	}
	if claude.UsedPercent == nil || *claude.UsedPercent != 0 || !claude.ResetsAt.Equal(time.Date(2026, 10, 1, 14, 35, 15, 0, time.UTC)) {
		t.Errorf("claude = %v %v", *claude.UsedPercent, claude.ResetsAt)
	}
	if got := quota.BucketKey("five_hour_gemini").ModelFamily(); got != "gemini" {
		t.Errorf("family of five_hour_gemini = %q", got)
	}
}

func TestDecodeKeyring(t *testing.T) {
	plain := `{"token":{"access_token":"x"}}`
	if got := decodeKeyring("go-keyring-base64:" + base64.StdEncoding.EncodeToString([]byte(plain)) + "\n"); got != plain {
		t.Errorf("encoded value = %q", got)
	}
	if got := decodeKeyring(plain); got != plain {
		t.Errorf("plain value = %q", got)
	}
}

// From a real `agy -p /usage --output-format json`: the Claude pool's weekly
// limit used up, which disables its 5-hour one.
const sampleUsage = `{"conversation_id":"","status":"SUCCESS","command":{"name":"usage","data":{"groups":[
	{"name":"Gemini Models","buckets":[
		{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.49146223068237305,"reset_time":"2026-12-08T08:00:01Z"},
		{"id":"gemini-5h","window":"5h","remaining_fraction":0.46079158782958984,"reset_time":"2026-12-03T17:46:23Z"}]},
	{"name":"Claude and GPT models","buckets":[
		{"id":"3p-weekly","window":"weekly","remaining_fraction":0,"reset_time":"2026-12-04T04:58:44Z"},
		{"id":"3p-5h","window":"5h","disabled":true,"remaining_fraction":1}]}]}}}`

func TestUsagePools(t *testing.T) {
	var r usageReply
	if err := json.Unmarshal([]byte(sampleUsage), &r); err != nil {
		t.Fatal(err)
	}
	got := map[quota.BucketKey]quota.Bucket{}
	for _, b := range r.buckets() {
		got[b.Key] = b
	}
	if len(got) != 3 {
		t.Fatalf("buckets = %+v, want three: the disabled 5-hour limit left out", got)
	}
	week := got["weekly_gemini"]
	if week.UsedPercent == nil || math.Abs(*week.UsedPercent-50.853776931762695) > 1e-9 || *week.WindowMinutes != quota.WeeklyMinutes || !week.ResetsAt.Equal(time.Date(2026, 12, 8, 8, 0, 1, 0, time.UTC)) {
		t.Errorf("weekly_gemini = %v %v %v", *week.UsedPercent, *week.WindowMinutes, week.ResetsAt)
	}
	if b := got["five_hour_gemini"]; b.UsedPercent == nil || *b.WindowMinutes != quota.FiveHourMinutes {
		t.Errorf("five_hour_gemini = %+v", b)
	}
	if b := got["weekly_claude"]; b.UsedPercent == nil || *b.UsedPercent != 100 {
		t.Errorf("weekly_claude = %+v", b)
	}
}
