package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// fakeApp makes a minimal ShareCodex.app under dir whose executable prints
// version, and returns the executable's path.
func fakeApp(t *testing.T, dir, version string) string {
	t.Helper()
	exe := filepath.Join(dir, "ShareCodex.app", "Contents", "MacOS", "ShareCodex")
	if err := os.MkdirAll(filepath.Dir(exe), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, []byte(version), 0o755); err != nil {
		t.Fatal(err)
	}
	return exe
}

// TestDownloadAndReplace runs Install's steps after the package-manager
// check: fetch the archive, verify its checksum, and swap the bundle.
func TestDownloadAndReplace(t *testing.T) {
	ctx := context.Background()
	src := t.TempDir()
	fakeApp(t, src, "new")
	archive := filepath.Join(t.TempDir(), "ShareCodex-macos-universal.zip")
	if b, err := exec.Command("ditto", "-c", "-k", "--keepParent", filepath.Join(src, "ShareCodex.app"), archive).CombinedOutput(); err != nil {
		t.Fatalf("ditto: %v: %s", err, b)
	}
	zip, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(zip)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write(zip) }))
	defer srv.Close()

	installed := t.TempDir()
	exe := fakeApp(t, installed, "old")
	tmp, err := os.MkdirTemp(stagingDir(exe), ".sharecodex-update-")
	if err != nil {
		t.Fatal(err)
	}
	got := filepath.Join(tmp, "ShareCodex-macos-universal.zip")

	if err := download(ctx, srv.URL, got, "00"); err == nil {
		t.Fatal("download accepted an archive whose checksum does not match")
	}
	if err := download(ctx, srv.URL, got, hex.EncodeToString(sum[:])); err != nil {
		t.Fatalf("download: %v", err)
	}
	if err := replace(ctx, got, tmp, exe); err != nil {
		t.Fatalf("replace: %v", err)
	}
	if b, err := os.ReadFile(exe); err != nil || string(b) != "new" {
		t.Fatalf("installed executable = %q, %v; want the new build", b, err)
	}
}
