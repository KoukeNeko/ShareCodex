// Command sharecodex-server is the central server: the sync API used by the
// desktop app, the web admin console under /admin, and the dashboard an
// admin can publish at /dashboard, /dashboard/usage and /dashboard/capacity.
//
// Configuration comes from the environment:
//
//	DATABASE_URL    Postgres connection string (required)
//	ADMIN_PASSWORD  password for the web admin console, at least 12 characters (required)
//	PUBLIC_URL      base URL members reach the server at, used in join links (required)
//	LISTEN_ADDR     address to listen on (default :8080)
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
	// Usage reports follow each member's time zone, which the distroless
	// image may not carry.
	_ "time/tzdata"

	"github.com/KoukeNeko/ShareCodex/internal/server/admin"
	"github.com/KoukeNeko/ShareCodex/internal/server/httpapi"
	"github.com/KoukeNeko/ShareCodex/internal/server/storage"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "sharecodex-server:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context) error {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		return errors.New("DATABASE_URL is not set")
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	store, err := storage.Open(ctx, url)
	if err != nil {
		return err
	}
	defer store.Close()

	console, err := admin.New(store, log, admin.Config{
		Password:  os.Getenv("ADMIN_PASSWORD"),
		PublicURL: os.Getenv("PUBLIC_URL"),
		Version:   version,
	})
	if err != nil {
		return err
	}
	mux := http.NewServeMux()
	mux.Handle("/admin/", console)
	mux.Handle("GET /dashboard", console)
	mux.Handle("GET /dashboard/usage", console)
	mux.Handle("GET /dashboard/capacity", console)
	mux.Handle("GET /lang/{lang}", console)
	mux.Handle("GET /manifest.webmanifest", console)
	mux.Handle("GET /icons/{name}", console)
	// The root opens the public dashboard once it is published, else the
	// console.
	mux.Handle("GET /{$}", console)
	mux.Handle("/", httpapi.New(store, log))

	addr := os.Getenv("LISTEN_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	srv := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(shutdownCtx)
	}()
	log.Info("listening", "addr", addr)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
