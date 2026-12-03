package antigravity

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/provider"
	"github.com/KoukeNeko/ShareCodex/internal/quota"
)

// modelsURL is the endpoint agy itself asks for its models; each comes with
// the quota left in the pool it draws on.
const modelsURL = "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels"

// userAgent names the client; Google answers only Antigravity's.
const userAgent = "antigravity"

// keyringPrefix marks a value go-keyring stored base64-encoded, as agy's
// credential is on macOS.
const keyringPrefix = "go-keyring-base64:"

// credential is agy's sign-in as it stores it.
type credential struct {
	Email string `json:"id_token_email"`
	Token struct {
		AccessToken string    `json:"access_token"`
		Expiry      time.Time `json:"expiry"`
	} `json:"token"`
}

// ErrExpired is returned when agy's access token has expired. agy renews it
// when it next runs; ShareCodex never renews another app's sign-in.
var ErrExpired = errors.New("Antigravity's sign-in has expired; it renews when agy next runs")

// Antigravity's quota pools: every Gemini model draws on one, and the other
// vendors' models (Claude, GPT-OSS) on another. Each runs a 5-hour window.
var pools = []string{"gemini", "claude"}

// Quota reads the quota left in each of Antigravity's pools for the account
// agy is signed into. It returns fs.ErrNotExist when agy is not signed in on
// this computer, and ErrExpired when its sign-in needs renewing.
func Quota(ctx context.Context, now time.Time) ([]quota.Bucket, error) {
	raw, err := storedCredential(ctx)
	if err != nil {
		return nil, err
	}
	var cred credential
	if err := json.Unmarshal([]byte(strings.TrimSpace(decodeKeyring(raw))), &cred); err != nil {
		return nil, fmt.Errorf("read Antigravity's sign-in: %w", err)
	}
	if cred.Token.AccessToken == "" {
		return nil, fs.ErrNotExist
	}
	// agy renews its own sign-in when it runs, so asking it needs no live
	// token and also reads the weekly limits the API below leaves out.
	if bin := agyPath(); bin != "" {
		return usageFromCLI(ctx, bin)
	}
	if !cred.Token.Expiry.IsZero() && !now.Before(cred.Token.Expiry) {
		return nil, ErrExpired
	}
	body, err := json.Marshal(map[string]string{"project": projectID()})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, modelsURL, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+cred.Token.AccessToken)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", userAgent)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("read Antigravity quota: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
		return nil, fmt.Errorf("read Antigravity quota: %s", resp.Status)
	}
	var out modelsResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&out); err != nil {
		return nil, fmt.Errorf("decode Antigravity quota: %w", err)
	}
	return out.buckets(), nil
}

// readCredential is storedCredential, replaced in tests so they never read
// this computer's keychain.
var readCredential = storedCredential

// signedInEmail is the account of agy's stored sign-in, or "" when it has
// none or does not name one.
func signedInEmail(ctx context.Context) (string, error) {
	raw, err := readCredential(ctx)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	var cred credential
	if err := json.Unmarshal([]byte(strings.TrimSpace(decodeKeyring(raw))), &cred); err != nil {
		return "", fmt.Errorf("read Antigravity's sign-in: %w", err)
	}
	return strings.TrimSpace(cred.Email), nil
}

// agyPath finds the agy command: on PATH, or where its installer puts it,
// since an app started from the Dock does not get the shell's PATH.
func agyPath() string {
	if p, err := exec.LookPath("agy"); err == nil {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	p := filepath.Join(home, ".local", "bin", "agy")
	if info, err := os.Stat(p); err == nil && !info.IsDir() {
		return p
	}
	return ""
}

// usageTimeout bounds agy's /usage, which takes a few seconds to start.
const usageTimeout = 60 * time.Second

// usageFromCLI reads the limits agy's /usage command reports. It sends no
// prompt, so it uses none of the quota it reads.
func usageFromCLI(ctx context.Context, bin string) ([]quota.Bucket, error) {
	ctx, cancel := context.WithTimeout(ctx, usageTimeout)
	defer cancel()
	out, err := provider.Command(ctx, bin, "-p", "/usage", "--output-format", "json").Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return nil, fmt.Errorf("run agy /usage: %w: %s", err, strings.TrimSpace(string(exit.Stderr)))
		}
		return nil, fmt.Errorf("run agy /usage: %w", err)
	}
	var r usageReply
	if err := json.Unmarshal(out, &r); err != nil {
		return nil, fmt.Errorf("decode agy /usage: %w", err)
	}
	if r.Status != "SUCCESS" {
		return nil, fmt.Errorf("agy /usage: %s: %s", r.Status, strings.TrimSpace(r.Response))
	}
	return r.buckets(), nil
}

// usageReply is what `agy -p /usage --output-format json` prints: one group
// per pool, each with a 5-hour and a weekly limit.
type usageReply struct {
	Status   string `json:"status"`
	Response string `json:"response"`
	Command  struct {
		Data struct {
			Groups []struct {
				Buckets []struct {
					ID                string   `json:"id"`
					Window            string   `json:"window"`
					Disabled          bool     `json:"disabled"`
					RemainingFraction *float64 `json:"remaining_fraction"`
					ResetTime         string   `json:"reset_time"`
				} `json:"buckets"`
			} `json:"groups"`
		} `json:"data"`
	} `json:"command"`
}

// usagePools maps a bucket ID's prefix to its pool: "gemini-weekly",
// "3p-5h" (Claude and GPT models).
var usagePools = map[string]string{"gemini": "gemini", "3p": "claude"}

func (r usageReply) buckets() []quota.Bucket {
	var out []quota.Bucket
	for _, g := range r.Command.Data.Groups {
		for _, b := range g.Buckets {
			prefix, _, _ := strings.Cut(b.ID, "-")
			family, ok := usagePools[prefix]
			// A disabled limit does not apply now, such as the 5-hour one
			// while the weekly one is used up.
			if !ok || b.Disabled || b.RemainingFraction == nil {
				continue
			}
			var key quota.BucketKey
			var window int
			switch b.Window {
			case "5h":
				key, window = quota.FiveHourModelBucket(family), quota.FiveHourMinutes
			case "weekly":
				key, window = quota.WeeklyModelBucket(family), quota.WeeklyMinutes
			default:
				continue
			}
			used := (1 - *b.RemainingFraction) * 100
			bucket := quota.Bucket{Key: key, UsedPercent: &used, WindowMinutes: &window}
			if at, err := time.Parse(time.RFC3339, b.ResetTime); err == nil {
				bucket.ResetsAt = &at
			}
			out = append(out, bucket)
		}
	}
	return out
}

type modelsResponse struct {
	Models map[string]struct {
		QuotaInfo *struct {
			RemainingFraction *float64 `json:"remainingFraction"`
			ResetTime         string   `json:"resetTime"`
		} `json:"quotaInfo"`
	} `json:"models"`
}

// buckets turns the models' quota into one bucket per pool. Every model of a
// pool reports the same figures; the lowest remaining is taken, should they
// ever differ.
func (r modelsResponse) buckets() []quota.Bucket {
	var out []quota.Bucket
	for _, family := range pools {
		var used *float64
		var resets *time.Time
		for id, m := range r.Models {
			q := m.QuotaInfo
			if !quota.InFamily(id, family) || q == nil || q.RemainingFraction == nil || q.ResetTime == "" {
				continue
			}
			at, err := time.Parse(time.RFC3339, q.ResetTime)
			if err != nil {
				continue
			}
			u := (1 - *q.RemainingFraction) * 100
			if used == nil || u > *used {
				used, resets = &u, &at
			}
		}
		if used == nil {
			continue
		}
		window := quota.FiveHourMinutes
		out = append(out, quota.Bucket{Key: quota.FiveHourModelBucket(family), UsedPercent: used, ResetsAt: resets, WindowMinutes: &window})
	}
	return out
}

// decodeKeyring undoes go-keyring's encoding of a stored value.
func decodeKeyring(raw string) string {
	raw = strings.TrimSpace(raw)
	encoded, ok := strings.CutPrefix(raw, keyringPrefix)
	if !ok {
		return raw
	}
	b, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return raw
	}
	return string(b)
}

// projectID is the Google Cloud project agy runs under, if it chose one.
func projectID() string {
	dir, err := geminiDir()
	if err != nil {
		return ""
	}
	b, err := os.ReadFile(filepath.Join(dir, "antigravity-cli", "cache", "default_project_id.txt"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}
