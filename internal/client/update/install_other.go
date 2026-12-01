//go:build !darwin && !windows

package update

import "context"

func assetName() (string, error) { return "", ErrUnsupported }

func managed(string) bool { return true }

func stagingDir(string) string { return "" }

func replace(context.Context, string, string, string) error { return ErrUnsupported }

func Relaunch(string) error { return ErrUnsupported }

func CleanUp(string) {}
