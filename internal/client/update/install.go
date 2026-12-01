package update

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const downloadBase = "https://github.com/KoukeNeko/ShareCodex/releases/download/"

// maxAsset bounds a downloaded release asset; the app is tens of MB.
const maxAsset = 512 << 20

// ErrUnsupported is returned where the app cannot replace itself; the user
// updates with the package manager or installer instead.
var ErrUnsupported = errors.New("this system updates ShareCodex with its package manager")

// Install downloads rel's build for this system, checks it against the
// release's SHA256SUMS, and puts it in place of the app that executable
// belongs to. The running process keeps the old build until it restarts;
// call Relaunch after Install returns.
func Install(ctx context.Context, rel *Release, executable string) error {
	if !Installable(executable) {
		return ErrUnsupported
	}
	asset, err := assetName()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	base := downloadBase + "v" + rel.Version + "/"
	sums, err := fetch(ctx, base+"SHA256SUMS", 1<<20)
	if err != nil {
		return fmt.Errorf("download checksums: %w", err)
	}
	want, err := checksum(sums, asset)
	if err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(stagingDir(executable), ".sharecodex-update-")
	if err != nil {
		return fmt.Errorf("prepare update: %w", err)
	}
	defer os.RemoveAll(tmp)
	archive := filepath.Join(tmp, asset)
	if err := download(ctx, base+asset, archive, want); err != nil {
		return err
	}
	return replace(ctx, archive, tmp, executable)
}

// Installable reports whether Install can update the app executable belongs
// to: not where a package manager installed it, which would then lose track
// of its version.
func Installable(executable string) bool {
	if _, err := assetName(); err != nil {
		return false
	}
	return !managed(executable)
}

func checksum(sums []byte, asset string) (string, error) {
	sc := bufio.NewScanner(strings.NewReader(string(sums)))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && strings.TrimPrefix(f[1], "*") == asset {
			return strings.ToLower(f[0]), nil
		}
	}
	return "", fmt.Errorf("release lists no checksum for %s", asset)
}

func fetch(ctx context.Context, url string, limit int64) ([]byte, error) {
	resp, err := get(ctx, url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return io.ReadAll(io.LimitReader(resp.Body, limit))
}

func get(ctx context.Context, url string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("GitHub returned %s", resp.Status)
	}
	return resp, nil
}

// download saves url to path and fails unless its SHA-256 is want.
func download(ctx context.Context, url, path, want string) error {
	resp, err := get(ctx, url)
	if err != nil {
		return fmt.Errorf("download update: %w", err)
	}
	defer resp.Body.Close()
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, maxAsset))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("download update: %w", err)
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != want {
		return errors.New("the downloaded update does not match the release's checksum")
	}
	return nil
}
