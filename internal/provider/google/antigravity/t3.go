package antigravity

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/account"
)

// T3 Code runs its own agy for each of its profiles, under
// ~/.t3/userdata/providers/antigravity/<profile>/antigravity-acp, and signs
// it into whichever Google account the profile uses at the time, not the
// one in ~/.gemini. Each start of agy's ACP server writes a log naming that
// account and the conversation it serves; nothing else records them.

func t3Dirs() []string {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	dirs, _ := filepath.Glob(filepath.Join(home, ".t3", "userdata", "providers", "antigravity", "*", "antigravity-acp"))
	return dirs
}

// T3Roots is where T3 Code's agy keeps its conversation databases.
func T3Roots() []string {
	var roots []string
	for _, dir := range t3Dirs() {
		roots = append(roots, filepath.Join(dir, "conversations"))
	}
	return roots
}

// T3Sessions maps each conversation of T3 Code's agy to the accounts the
// servers that ran it were signed into, from each server's start. Every
// conversation found has an entry, so one whose servers logged no account
// is known to have none rather than falling back to ~/.gemini's.
func T3Sessions() (map[string][]account.Observation, error) {
	sessions := map[string][]account.Observation{}
	for _, dir := range t3Dirs() {
		dbs, err := List([]string{filepath.Join(dir, "conversations")})
		if err != nil {
			return nil, err
		}
		for path := range dbs {
			sessions[strings.TrimSuffix(filepath.Base(path), ".db")] = nil
		}
		logs, err := filepath.Glob(filepath.Join(dir, "log", "acp-server-*.log"))
		if err != nil {
			return nil, err
		}
		for _, path := range logs {
			o, conversations, err := readServerLog(path)
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err != nil {
				return nil, err
			}
			for _, c := range conversations {
				sessions[c] = append(sessions[c], o)
			}
		}
	}
	return sessions, nil
}

// readServerLog reads the account an ACP server signed into and the
// conversations it served. The server's start, in local time, is in the
// log's name: acp-server-20261201_232535-45261.log.
func readServerLog(path string) (account.Observation, []string, error) {
	o := account.Observation{Provider: account.ProviderGoogle, Source: account.SourceT3Antigravity}
	stamp := strings.TrimPrefix(filepath.Base(path), "acp-server-")
	if len(stamp) < 15 {
		return o, nil, nil
	}
	start, err := time.ParseInLocation("20060102_150405", stamp[:15], time.Local)
	if err != nil {
		return o, nil, nil
	}
	o.ObservedAt = start.UTC()
	b, err := os.ReadFile(path)
	if err != nil {
		return o, nil, err
	}
	var conversations []string
	for line := range strings.Lines(string(b)) {
		if _, email, ok := strings.Cut(line, "OAuth: authenticated successfully as "); ok {
			if email = strings.TrimSpace(email); strings.Contains(email, "@") {
				o.ExternalRefHash = account.HashExternalRef(account.ProviderGoogle, strings.ToLower(email))
				o.Hint = account.MaskRef(email)
			}
		} else if _, id, ok := strings.Cut(line, "Starting conversation update stream for "); ok {
			if id = strings.TrimSpace(id); id != "" {
				conversations = append(conversations, id)
			}
		}
	}
	return o, conversations, nil
}
