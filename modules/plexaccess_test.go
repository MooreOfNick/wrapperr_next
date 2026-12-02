package modules

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aunefyren/wrapperr/models"
)

// fakePlex serves plex.tv's user and resources endpoints for a few tokens.
func fakePlex(t *testing.T, calls *int32) *httptest.Server {
	t.Helper()
	users := map[string]int{"owner-token": 1, "friend-token": 2, "stranger-token": 3}
	resources := map[string][]plexResource{
		"owner-token":    {{Name: "Home", Provides: "server", ClientIdentifier: "machine-abc", Owned: true}},
		"friend-token":   {{Name: "Home", Provides: "server", ClientIdentifier: "machine-abc"}, {Name: "Phone", Provides: "client,player", ClientIdentifier: "phone"}},
		"stranger-token": {{Name: "Other", Provides: "server", ClientIdentifier: "machine-zzz", Owned: true}, {Name: "Spoof", Provides: "client", ClientIdentifier: "machine-abc"}},
	}
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(calls, 1)
		token := r.Header.Get("X-Plex-Token")
		id, ok := users[token]
		if !ok {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/v2/user":
			json.NewEncoder(w).Encode(models.PlexGetUserReply{ID: id, Username: "user" + strconv.Itoa(id)})
		case "/api/v2/resources":
			json.NewEncoder(w).Encode(resources[token])
		default:
			http.NotFound(w, r)
		}
	}))
}

func fakeTautulli(t *testing.T, machineID string, up *atomic.Bool) (*httptest.Server, models.TautulliConfig) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !up.Load() {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		if r.URL.Query().Get("cmd") != "get_server_identity" {
			http.Error(w, "unexpected", http.StatusBadRequest)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"response": map[string]any{
			"result": "success", "data": map[string]any{"machine_identifier": machineID},
		}})
	}))
	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	return srv, models.TautulliConfig{TautulliName: "T", TautulliIP: u.Hostname(), TautulliPort: port, TautulliApiKey: "k"}
}

func resetPlexAccess(t *testing.T, plexURL string) {
	t.Helper()
	old := plexTVBaseURL
	plexTVBaseURL = plexURL
	plexAccessCache = map[string]plexAccessEntry{}
	serverIdentityCache, serverIdentityKey = nil, ""
	t.Cleanup(func() {
		plexTVBaseURL = old
		plexAccessCache = map[string]plexAccessEntry{}
		serverIdentityCache, serverIdentityKey = nil, ""
	})
}

func TestAuthorizePlexMember(t *testing.T) {
	var calls int32
	plex := fakePlex(t, &calls)
	defer plex.Close()
	var up atomic.Bool
	up.Store(true)
	tautulli, tcfg := fakeTautulli(t, "machine-abc", &up)
	defer tautulli.Close()
	resetPlexAccess(t, plex.URL)
	config := models.WrapperrConfig{TautulliConfig: []models.TautulliConfig{tcfg}}

	for _, token := range []string{"owner-token", "friend-token"} {
		user, err := AuthorizePlexMember(token, config)
		if err != nil || user.ID == 0 {
			t.Errorf("%s should be a member, got user %+v err %v", token, user, err)
		}
	}

	// Owns a different server and has a non-server device with our ID: not a member.
	if _, err := AuthorizePlexMember("stranger-token", config); !errors.Is(err, ErrNotServerMember) {
		t.Errorf("stranger should be refused with ErrNotServerMember, got %v", err)
	}
	if _, err := AuthorizePlexMember("bogus", config); !errors.Is(err, ErrPlexTokenInvalid) {
		t.Errorf("bogus token should be ErrPlexTokenInvalid, got %v", err)
	}
	if _, err := AuthorizePlexMember("", config); !errors.Is(err, ErrPlexTokenInvalid) {
		t.Errorf("empty token should be ErrPlexTokenInvalid, got %v", err)
	}

	// Results are cached, so a repeated check does not call plex.tv again.
	before := atomic.LoadInt32(&calls)
	if _, err := AuthorizePlexMember("friend-token", config); err != nil {
		t.Fatal(err)
	}
	if atomic.LoadInt32(&calls) != before {
		t.Error("expected cached membership result")
	}
}

func TestMembershipFailsClosedWithoutServerIdentity(t *testing.T) {
	var calls int32
	plex := fakePlex(t, &calls)
	defer plex.Close()
	var up atomic.Bool
	tautulli, tcfg := fakeTautulli(t, "machine-abc", &up) // down
	defer tautulli.Close()
	resetPlexAccess(t, plex.URL)

	_, err := AuthorizePlexMember("friend-token", models.WrapperrConfig{TautulliConfig: []models.TautulliConfig{tcfg}})
	if !errors.Is(err, ErrServerUnknown) {
		t.Fatalf("expected ErrServerUnknown when Tautulli is down, got %v", err)
	}
	if _, err := AuthorizePlexMember("friend-token", models.WrapperrConfig{}); !errors.Is(err, ErrServerUnknown) {
		t.Fatalf("expected ErrServerUnknown with no Tautulli configured, got %v", err)
	}
}

func TestAuthorizePlexAdmin(t *testing.T) {
	var calls int32
	plex := fakePlex(t, &calls)
	defer plex.Close()
	var up atomic.Bool
	up.Store(true)
	tautulli, tcfg := fakeTautulli(t, "machine-abc", &up)
	defer tautulli.Close()
	resetPlexAccess(t, plex.URL)

	configured := models.WrapperrConfig{TautulliConfig: []models.TautulliConfig{tcfg}}
	unconfigured := models.WrapperrConfig{TautulliConfig: []models.TautulliConfig{{TautulliPort: 80}}}

	cases := []struct {
		name   string
		token  string
		config models.WrapperrConfig
		pinned int
		up     bool
		want   error
	}{
		{"owner is admin", "owner-token", configured, 0, true, nil},
		{"owner is admin even if another account was pinned during setup", "owner-token", configured, 2, true, nil},
		{"shared user is not admin", "friend-token", configured, 0, true, ErrNotServerOwner},
		{"stranger is not admin", "stranger-token", configured, 0, true, ErrNotServerOwner},
		{"first sign-in claims during setup", "friend-token", unconfigured, 0, true, nil},
		{"claimed account keeps access during setup", "friend-token", unconfigured, 2, true, nil},
		{"others refused once claimed", "stranger-token", unconfigured, 2, true, ErrAdminAlreadyBound},
		{"recorded admin admitted while Tautulli is down", "owner-token", configured, 1, false, nil},
		{"others refused while Tautulli is down", "friend-token", configured, 1, false, ErrServerUnknown},
		{"invalid token refused", "bogus", configured, 0, true, ErrPlexTokenInvalid},
	}
	for _, c := range cases {
		plexAccessCache = map[string]plexAccessEntry{}
		serverIdentityCache, serverIdentityKey = nil, ""
		up.Store(c.up)
		_, err := AuthorizePlexAdmin(c.token, c.config, c.pinned)
		if c.want == nil && err != nil {
			t.Errorf("%s: expected success, got %v", c.name, err)
		}
		if c.want != nil && !errors.Is(err, c.want) {
			t.Errorf("%s: expected %v, got %v", c.name, c.want, err)
		}
	}
}

func TestServerIdentityIsCached(t *testing.T) {
	var up atomic.Bool
	up.Store(true)
	tautulli, tcfg := fakeTautulli(t, "machine-abc", &up)
	defer tautulli.Close()
	resetPlexAccess(t, "http://unused")

	ids, err := ServerIdentifiers([]models.TautulliConfig{tcfg})
	if err != nil || len(ids) != 1 || ids[0] != "machine-abc" {
		t.Fatalf("unexpected ids %v err %v", ids, err)
	}
	up.Store(false)
	if ids, err := ServerIdentifiers([]models.TautulliConfig{tcfg}); err != nil || ids[0] != "machine-abc" {
		t.Fatalf("expected cached identity, got %v %v", ids, err)
	}
	serverIdentityExpires = time.Now().Add(-time.Second)
	if _, err := ServerIdentifiers([]models.TautulliConfig{tcfg}); !errors.Is(err, ErrServerUnknown) {
		t.Fatalf("expected ErrServerUnknown after expiry with Tautulli down, got %v", err)
	}
}
