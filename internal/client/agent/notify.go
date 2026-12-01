package agent

import (
	"fmt"
	"strings"
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/syncapi"
)

const (
	// DefaultNotifyLow is the remaining share of a window, in percent, at
	// which a notification says it is running low unless set otherwise.
	DefaultNotifyLow = 15
	// syncStallAfter is how long syncing may fail before a notification
	// says so.
	syncStallAfter = 10 * time.Minute
)

// Notification is a system notification for the desktop to show.
// AccountID, when set, is the account it is about.
type Notification struct {
	ID        string
	Title     string
	Body      string
	AccountID string
}

// notifyState remembers what was already notified, so each event is
// notified once.
type notifyState struct {
	// low holds the windows notified as low, by account and bucket, with
	// the reset they were waiting for.
	low map[string]time.Time
	// syncFailingSince is when the current run of failed syncs began.
	syncFailingSince time.Time
	syncNotified     bool
}

// notifyLow is the low threshold in effect, 0 when off.
func notifyLow(setting int) int {
	switch {
	case setting < 0:
		return 0
	case setting == 0:
		return DefaultNotifyLow
	}
	return setting
}

// quotaNotices compares a fresh overview with what was notified: a window
// at or under the low threshold is notified once per reset, and a window
// notified as low is notified again once it resets.
func quotaNotices(o *syncapi.Overview, st *notifyState, low int, notifyReset bool, lang string, now time.Time) []Notification {
	if o == nil {
		return nil
	}
	if st.low == nil {
		st.low = map[string]time.Time{}
	}
	var out []Notification
	seen := map[string]bool{}
	for _, a := range o.Accounts {
		for _, b := range a.Buckets {
			key := a.ID + ":" + b.Key
			seen[key] = true
			waiting, wasLow := st.low[key]
			reset := b.Reset || (b.ResetsAt != nil && !b.ResetsAt.After(now)) ||
				(wasLow && b.ResetsAt != nil && b.ResetsAt.After(waiting))
			if wasLow && reset {
				delete(st.low, key)
				if notifyReset {
					out = append(out, Notification{
						ID:        "reset:" + key,
						Title:     fmt.Sprintf(notifyText(lang, "resetTitle"), accountName(a)),
						Body:      fmt.Sprintf(notifyText(lang, "resetBody"), windowName(b, lang)),
						AccountID: a.ID,
					})
				}
				continue
			}
			if reset || wasLow || low == 0 || b.ResetsAt == nil || 100-b.UsedPercent > float64(low) {
				continue
			}
			st.low[key] = *b.ResetsAt
			out = append(out, Notification{
				ID:        "low:" + key,
				Title:     fmt.Sprintf(notifyText(lang, "lowTitle"), accountName(a)),
				Body:      lowBody(b, lang, now),
				AccountID: a.ID,
			})
		}
	}
	// An account the viewer left, or a window gone, stops waiting.
	for key := range st.low {
		if !seen[key] {
			delete(st.low, key)
		}
	}
	return out
}

// syncNotice notifies once when syncing has failed for syncStallAfter, and
// forgets it once a sync succeeds.
func syncNotice(st *notifyState, syncErr string, enabled bool, lang string, now time.Time) []Notification {
	if syncErr == "" {
		st.syncFailingSince, st.syncNotified = time.Time{}, false
		return nil
	}
	if st.syncFailingSince.IsZero() {
		st.syncFailingSince = now
	}
	if !enabled || st.syncNotified || now.Sub(st.syncFailingSince) < syncStallAfter {
		return nil
	}
	st.syncNotified = true
	return []Notification{{ID: "sync", Title: notifyText(lang, "syncTitle"), Body: fmt.Sprintf(notifyText(lang, "syncBody"), syncErr)}}
}

func lowBody(b syncapi.BucketOverview, lang string, now time.Time) string {
	left := fmt.Sprintf("%.0f%%", max(0, 100-b.UsedPercent))
	reset := b.ResetsAt.Local().Format("15:04")
	if out := runsOutAt(b, now); !out.IsZero() {
		return fmt.Sprintf(notifyText(lang, "lowOutBody"), windowName(b, lang), left, out.Local().Format("15:04"), spanText(b.ResetsAt.Sub(out), lang))
	}
	return fmt.Sprintf(notifyText(lang, "lowBody"), windowName(b, lang), left, reset)
}

// runsOutAt is when a window runs out at its pace so far, if before it
// resets; zero otherwise. It matches the popup's pace.
func runsOutAt(b syncapi.BucketOverview, now time.Time) time.Time {
	if b.ResetsAt == nil || b.WindowMinutes <= 0 || b.UsedPercent <= 0 {
		return time.Time{}
	}
	remaining := b.ResetsAt.Sub(now)
	elapsed := time.Duration(b.WindowMinutes)*time.Minute - remaining
	if remaining <= 0 || elapsed <= 0 {
		return time.Time{}
	}
	left := time.Duration((100 - b.UsedPercent) / b.UsedPercent * float64(elapsed))
	if left >= remaining {
		return time.Time{}
	}
	return now.Add(left)
}

func accountName(a syncapi.AccountOverview) string {
	names := map[string]string{"anthropic": "Claude", "openai": "Codex", "google": "Antigravity"}
	name := names[a.Provider]
	if name == "" {
		name = a.Provider
	}
	if a.Label == "" {
		return name
	}
	return name + " · " + a.Label
}

func windowName(b syncapi.BucketOverview, lang string) string {
	switch {
	case b.Key == "five_hour" || strings.HasPrefix(b.Key, "five_hour_"):
		return notifyText(lang, "fiveHour")
	case b.Key == "weekly" || strings.HasPrefix(b.Key, "weekly_"):
		return notifyText(lang, "weekly")
	}
	return b.Key
}

func spanText(d time.Duration, lang string) string {
	m := int(d.Round(time.Minute) / time.Minute)
	h, m := m/60, m%60
	if h > 0 {
		return fmt.Sprintf(notifyText(lang, "hoursMinutes"), h, m)
	}
	return fmt.Sprintf(notifyText(lang, "minutes"), max(1, m))
}

var notifyTexts = map[string]map[string]string{
	"en": {
		"lowTitle":     "%s is running low",
		"lowBody":      "%s limit: %s left, resets at %s.",
		"lowOutBody":   "%s limit: %s left. At this pace it runs out at %s, %s before it resets.",
		"resetTitle":   "%s has reset",
		"resetBody":    "The %s limit is back to 100%%.",
		"syncTitle":    "ShareCodex can't sync",
		"syncBody":     "%s. Usage stays on this device and uploads once the server is reachable.",
		"fiveHour":     "5-hour",
		"weekly":       "Weekly",
		"hoursMinutes": "%dh %dm",
		"minutes":      "%dm",
	},
	"zh-TW": {
		"lowTitle":     "%s 快用完了",
		"lowBody":      "%s剩 %s，%s 重置。",
		"lowOutBody":   "%s剩 %s，照目前速度 %s 用完，比重置早 %s。",
		"resetTitle":   "%s 已重置",
		"resetBody":    "%s額度恢復 100%%。",
		"syncTitle":    "ShareCodex 無法同步",
		"syncBody":     "%s。用量會先存在這台裝置，連上伺服器後再上傳。",
		"fiveHour":     "5 小時",
		"weekly":       "每週",
		"hoursMinutes": "%d 小時 %d 分",
		"minutes":      "%d 分鐘",
	},
}

func notifyText(lang, key string) string {
	if t, ok := notifyTexts[lang][key]; ok {
		return t
	}
	return notifyTexts["en"][key]
}
