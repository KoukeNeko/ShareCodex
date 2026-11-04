package agent

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	gosync "sync"
	"testing"

	"github.com/KoukeNeko/ShareCodex/internal/client/secret"
	"github.com/KoukeNeko/ShareCodex/internal/syncapi"
)

// fakeServer pairs one device per single-use code and answers its overview
// until it is revoked.
type fakeServer struct {
	mu      gosync.Mutex
	codes   map[string]bool
	revoked bool
	pairs   int
}

func (f *fakeServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	switch r.URL.Path {
	case syncapi.PathPair:
		var req syncapi.PairRequest
		json.NewDecoder(r.Body).Decode(&req)
		if !f.codes[req.Code] {
			w.WriteHeader(http.StatusForbidden)
			json.NewEncoder(w).Encode(syncapi.Error{Error: "invalid invite"})
			return
		}
		f.codes[req.Code] = false
		f.pairs++
		json.NewEncoder(w).Encode(syncapi.PairResponse{DeviceID: "dev-1", PersonID: "p-1", PersonName: "alice", Token: "tok"})
	case syncapi.PathOverview:
		if f.revoked || r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		json.NewEncoder(w).Encode(syncapi.Overview{})
	default:
		json.NewEncoder(w).Encode(struct{}{})
	}
}

// A device that left its server joins it again, even with the spent link it
// first joined with, until an admin revokes it.
func TestJoinAgainAfterLeaving(t *testing.T) {
	ctx := context.Background()
	a, _ := newTestAgent(t)
	f := &fakeServer{codes: map[string]bool{"code1": true}}
	srv := httptest.NewServer(f)
	defer srv.Close()
	link := srv.URL + syncapi.PathJoin + "code1"

	if err := a.Join(ctx, link); err != nil {
		t.Fatalf("join: %v", err)
	}
	if err := a.Leave(); err != nil {
		t.Fatalf("leave: %v", err)
	}
	st := a.State(ctx)
	if st.Paired || st.LeftServerURL != srv.URL || st.LeftPersonName != "alice" {
		t.Fatalf("state after leaving = paired %v, left %q as %q", st.Paired, st.LeftServerURL, st.LeftPersonName)
	}
	if _, err := secret.Token("dev-1"); err != nil {
		t.Fatalf("token dropped on leaving: %v", err)
	}

	if err := a.Join(ctx, link); err != nil {
		t.Fatalf("join again with the spent link: %v", err)
	}
	st = a.State(ctx)
	if !st.Paired || st.PersonName != "alice" || st.LeftServerURL != "" || f.pairs != 1 {
		t.Fatalf("state after joining again = paired %v as %q, left %q, pairs %d", st.Paired, st.PersonName, st.LeftServerURL, f.pairs)
	}

	if err := a.Leave(); err != nil {
		t.Fatal(err)
	}
	if err := a.Rejoin(ctx); err != nil {
		t.Fatalf("rejoin: %v", err)
	}
	if !a.State(ctx).Paired {
		t.Fatal("not paired after rejoin")
	}

	// Revoked after leaving: only a new join link brings the device back.
	if err := a.Leave(); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	f.revoked = true
	f.mu.Unlock()
	if err := a.Rejoin(ctx); !errors.Is(err, ErrRejoinRevoked) {
		t.Fatalf("rejoin a revoked device = %v, want ErrRejoinRevoked", err)
	}
	if st := a.State(ctx); st.Paired || st.LeftServerURL != "" {
		t.Fatalf("revoked device still offered for rejoining: %+v", st.LeftServerURL)
	}
}
