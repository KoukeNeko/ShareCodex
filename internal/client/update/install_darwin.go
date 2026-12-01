package update

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func assetName() (string, error) { return "ShareCodex-macos-universal.zip", nil }

// appBundle is the .app the executable runs from.
func appBundle(executable string) (string, error) {
	app := filepath.Dir(filepath.Dir(filepath.Dir(executable)))
	if filepath.Ext(app) != ".app" {
		return "", fmt.Errorf("%w: not running from an app bundle", ErrUnsupported)
	}
	return app, nil
}

// managed reports a Homebrew cask install, or a build not in a bundle.
func managed(executable string) bool {
	if _, err := appBundle(executable); err != nil {
		return true
	}
	for _, prefix := range []string{"/opt/homebrew", "/usr/local"} {
		if _, err := os.Stat(filepath.Join(prefix, "Caskroom", "sharecodex")); err == nil {
			return true
		}
	}
	return false
}

// stagingDir is beside the bundle, so the new one moves into place with a
// rename on the same volume.
func stagingDir(executable string) string {
	if app, err := appBundle(executable); err == nil {
		return filepath.Dir(app)
	}
	return ""
}

func replace(ctx context.Context, archive, tmp, executable string) error {
	app, err := appBundle(executable)
	if err != nil {
		return err
	}
	out := filepath.Join(tmp, "x")
	if b, err := exec.CommandContext(ctx, "ditto", "-x", "-k", archive, out).CombinedOutput(); err != nil {
		return fmt.Errorf("unpack update: %v: %s", err, strings.TrimSpace(string(b)))
	}
	fresh := filepath.Join(out, "ShareCodex.app")
	// A signed app only accepts a build signed by the same team.
	if team := teamID(ctx, app); team != "" {
		if b, err := exec.CommandContext(ctx, "codesign", "--verify", "--deep", "--strict", fresh).CombinedOutput(); err != nil {
			return fmt.Errorf("the update's signature is invalid: %s", strings.TrimSpace(string(b)))
		}
		if got := teamID(ctx, fresh); got != team {
			return fmt.Errorf("the update is signed by %q, not %q", got, team)
		}
	}
	old := filepath.Join(tmp, "old.app")
	if err := os.Rename(app, old); err != nil {
		return fmt.Errorf("move the current app aside: %w", err)
	}
	if err := os.Rename(fresh, app); err != nil {
		if rerr := os.Rename(old, app); rerr != nil {
			return fmt.Errorf("install update: %w; restoring the old app also failed: %v", err, rerr)
		}
		return fmt.Errorf("install update: %w", err)
	}
	return nil
}

func teamID(ctx context.Context, app string) string {
	b, _ := exec.CommandContext(ctx, "codesign", "-dv", app).CombinedOutput()
	for _, line := range strings.Split(string(b), "\n") {
		if v, ok := strings.CutPrefix(line, "TeamIdentifier="); ok && v != "not set" {
			return v
		}
	}
	return ""
}

// Relaunch starts the app again once this process has quit, which the
// caller then does.
func Relaunch(executable string) error {
	app, err := appBundle(executable)
	if err != nil {
		return err
	}
	// The wait lets this instance quit before the new one checks for a
	// running copy.
	return exec.Command("/bin/sh", "-c", `sleep 1; /usr/bin/open -n "$0"`, app).Start()
}

// CleanUp removes what an earlier update left behind; nothing on macOS.
func CleanUp(string) {}
