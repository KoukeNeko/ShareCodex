package update

import (
	"archive/zip"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

func assetName() (string, error) { return "ShareCodex-windows-" + runtime.GOARCH + ".zip", nil }

// managed reports a Scoop install, which keeps each version in its own
// directory under scoop\apps.
func managed(executable string) bool {
	return strings.Contains(strings.ToLower(executable), `\scoop\apps\`)
}

func stagingDir(executable string) string { return filepath.Dir(executable) }

// replace swaps the executable: Windows lets a running program's file be
// renamed, though not overwritten.
func replace(_ context.Context, archive, tmp, executable string) error {
	zr, err := zip.OpenReader(archive)
	if err != nil {
		return fmt.Errorf("unpack update: %w", err)
	}
	defer zr.Close()
	var exe *zip.File
	for _, f := range zr.File {
		if filepath.Base(f.Name) == "ShareCodex.exe" {
			exe = f
		}
	}
	if exe == nil {
		return fmt.Errorf("unpack update: no ShareCodex.exe in %s", filepath.Base(archive))
	}
	fresh := executable + ".new"
	if err := extract(exe, fresh); err != nil {
		return fmt.Errorf("unpack update: %w", err)
	}
	old := executable + ".old"
	os.Remove(old)
	if err := os.Rename(executable, old); err != nil {
		os.Remove(fresh)
		return fmt.Errorf("move the current app aside: %w", err)
	}
	if err := os.Rename(fresh, executable); err != nil {
		if rerr := os.Rename(old, executable); rerr != nil {
			return fmt.Errorf("install update: %w; restoring the old app also failed: %v", err, rerr)
		}
		return fmt.Errorf("install update: %w", err)
	}
	return nil
}

func extract(f *zip.File, path string) error {
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	w, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, err = io.Copy(w, io.LimitReader(r, maxAsset))
	if cerr := w.Close(); err == nil {
		err = cerr
	}
	return err
}

// Relaunch starts the new executable; the caller then quits.
func Relaunch(executable string) error {
	return exec.Command(executable).Start()
}

// CleanUp removes the executable an earlier update moved aside, which
// could not be deleted while it was running.
func CleanUp(executable string) {
	os.Remove(executable + ".old")
}
