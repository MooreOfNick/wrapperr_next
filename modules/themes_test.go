package modules

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aunefyren/wrapperr/files"
	"github.com/aunefyren/wrapperr/models"
)

func TestTVDBIDFromGUIDs(t *testing.T) {
	cases := []struct {
		guids  []string
		legacy string
		want   string
	}{
		{[]string{"imdb://tt0903747", "tmdb://1396", "tvdb://81189"}, "plex://show/5d9c", "81189"},
		{nil, "com.plexapp.agents.thetvdb://81189?lang=en", "81189"},
		{[]string{"imdb://tt0903747"}, "plex://show/5d9c", ""},
		{[]string{"tvdb://abc"}, "", ""},
	}
	for _, c := range cases {
		if got := tvdbIDFromGUIDs(c.guids, c.legacy); got != c.want {
			t.Errorf("tvdbIDFromGUIDs(%v, %q) = %q, want %q", c.guids, c.legacy, got, c.want)
		}
	}
}

func TestContainsWordsUsesWordBoundaries(t *testing.T) {
	if !containsWords("up original motion picture soundtrack", "up") {
		t.Error("expected 'up' to match its soundtrack")
	}
	if containsWords("upside down", "up") {
		t.Error("'up' must not match inside 'upside'")
	}
	if containsWords("anything", "") {
		t.Error("empty needle must not match")
	}
}

func TestPickITunesTrack(t *testing.T) {
	results := []itunesTrack{
		{TrackName: "Lose Yourself", ArtistName: "Eminem", CollectionName: "8 Mile", PreviewURL: "p0"},
		{TrackName: "Interstellar Overdrive", ArtistName: "Pink Floyd", CollectionName: "Piper", PreviewURL: "p1"},
		{TrackName: "Cornfield Chase", ArtistName: "Hans Zimmer", CollectionName: "Interstellar (Original Motion Picture Soundtrack)", PreviewURL: "p2", ReleaseDate: "2014-11-17T08:00:00Z"},
		{TrackName: "Main Theme", ArtistName: "Hans Zimmer", CollectionName: "Interstellar (Original Motion Picture Soundtrack)", PreviewURL: "", ReleaseDate: "2014-11-17T08:00:00Z"},
	}

	got := pickITunesTrack(ThemeRequest{Kind: "movie", Title: "Interstellar", Year: 2014}, results)
	if got == nil || got.PreviewURL != "p2" {
		t.Fatalf("movie pick = %+v, want the soundtrack preview p2", got)
	}

	if got := pickITunesTrack(ThemeRequest{Kind: "movie", Title: "Arrival"}, results); got != nil {
		t.Errorf("unrelated movie should not match, got %+v", got)
	}

	tracks := []itunesTrack{
		{TrackName: "Yellow (Live)", ArtistName: "Coldplay", PreviewURL: "live"},
		{TrackName: "Yellow", ArtistName: "Coldplay", PreviewURL: "studio"},
		{TrackName: "Yellow", ArtistName: "Someone Else", PreviewURL: "cover"},
	}
	got = pickITunesTrack(ThemeRequest{Kind: "track", Title: "Yellow", Artist: "Coldplay"}, tracks)
	if got == nil || got.PreviewURL != "studio" {
		t.Fatalf("track pick = %+v, want exact studio match", got)
	}

	got = pickITunesTrack(ThemeRequest{Kind: "artist", Artist: "coldplay"}, tracks)
	if got == nil || got.PreviewURL != "live" {
		t.Fatalf("artist pick = %+v, want the first (most popular) song", got)
	}
}

func TestValidThemeFile(t *testing.T) {
	valid := []string{strings.Repeat("a", 32) + ".mp3", strings.Repeat("0", 32) + ".m4a"}
	invalid := []string{"../x.mp3", strings.Repeat("a", 32) + ".json", strings.Repeat("g", 32) + ".mp3", "a.mp3"}
	for _, v := range valid {
		if !ValidThemeFile.MatchString(v) {
			t.Errorf("%q should be valid", v)
		}
	}
	for _, v := range invalid {
		if ValidThemeFile.MatchString(v) {
			t.Errorf("%q should be invalid", v)
		}
	}
}

// withThemeFakes points the resolver at local fake servers and a temp cache.
func withThemeFakes(t *testing.T, plex, itunes *httptest.Server) {
	t.Helper()
	oldBase, oldPlex, oldITunes, oldHost := themeBasePath, plexThemeBaseURL, itunesSearchURL, isAllowedAudioHost
	oldClient := themeHTTPClient
	themeBasePath = t.TempDir()
	if plex != nil {
		plexThemeBaseURL = plex.URL
	}
	if itunes != nil {
		itunesSearchURL = itunes.URL
	}
	isAllowedAudioHost = func(u *url.URL) bool { return u.Hostname() == "127.0.0.1" }
	themeHTTPClient = &http.Client{Timeout: 5 * time.Second}
	themeMemo = map[string]themeMemoEntry{}
	themeLookupCount = 0
	t.Cleanup(func() {
		themeBasePath, plexThemeBaseURL, itunesSearchURL, isAllowedAudioHost = oldBase, oldPlex, oldITunes, oldHost
		themeHTTPClient = oldClient
		themeMemo = map[string]themeMemoEntry{}
	})
}

var fakeAudio = []byte(strings.Repeat("ID3audio", 512))

func TestResolveShowThemeFromPlex(t *testing.T) {
	tautulli := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("cmd") != "get_metadata" || r.URL.Query().Get("rating_key") != "42" {
			http.Error(w, "unexpected", http.StatusBadRequest)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"response": map[string]any{
			"result": "success",
			"data":   map[string]any{"guid": "plex://show/abc", "guids": []string{"imdb://tt1", "tvdb://81189"}},
		}})
	}))
	defer tautulli.Close()

	var plexHits int32
	plex := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&plexHits, 1)
		if r.URL.Path != "/81189.mp3" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Write(fakeAudio)
	}))
	defer plex.Close()

	withThemeFakes(t, plex, nil)

	u, _ := url.Parse(tautulli.URL)
	port, _ := strconv.Atoi(u.Port())
	cfg := models.TautulliConfig{TautulliIP: u.Hostname(), TautulliPort: port, TautulliApiKey: "k"}
	req := ThemeRequest{Kind: "show", Title: "Breaking Bad", ServerHash: files.GetTautulliServerHash(cfg), RatingKey: 42}

	res, err := ResolveTheme(req, []models.TautulliConfig{cfg})
	if err != nil {
		t.Fatal(err)
	}
	if !res.Found || res.Source != "plex" || !strings.HasSuffix(res.File, ".mp3") {
		t.Fatalf("unexpected result %+v", res)
	}
	data, err := os.ReadFile(filepath.Join(themeBasePath, res.File))
	if err != nil || len(data) != len(fakeAudio) {
		t.Fatalf("theme file not cached correctly: %v", err)
	}

	// A second call is served from cache without touching the network.
	if _, err := ResolveTheme(req, []models.TautulliConfig{cfg}); err != nil {
		t.Fatal(err)
	}
	if hits := atomic.LoadInt32(&plexHits); hits != 1 {
		t.Errorf("expected 1 Plex download, got %d", hits)
	}
}

func TestResolveTrackFromITunesAndRememberMisses(t *testing.T) {
	var searches int32
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/preview.m4a" {
			w.Header().Set("Content-Type", "audio/x-m4a")
			w.Write(fakeAudio)
			return
		}
		atomic.AddInt32(&searches, 1)
		var results []itunesTrack
		if strings.Contains(r.URL.Query().Get("term"), "Coldplay") {
			results = []itunesTrack{{TrackName: "Yellow", ArtistName: "Coldplay", PreviewURL: server.URL + "/preview.m4a"}}
		}
		json.NewEncoder(w).Encode(itunesReply{Results: results})
	}))
	defer server.Close()

	withThemeFakes(t, nil, server)

	res, err := ResolveTheme(ThemeRequest{Kind: "track", Title: "Yellow", Artist: "Coldplay"}, nil)
	if err != nil || !res.Found || res.Source != "itunes" || res.Title != "Yellow" {
		t.Fatalf("unexpected result %+v, err %v", res, err)
	}
	if _, err := os.Stat(ThemeFilePath(res.File)); err != nil {
		t.Fatalf("preview not cached: %v", err)
	}

	miss := ThemeRequest{Kind: "track", Title: "Nothing", Artist: "Nobody"}
	for i := 0; i < 3; i++ {
		res, err := ResolveTheme(miss, nil)
		if err != nil || res.Found {
			t.Fatalf("expected a miss, got %+v err %v", res, err)
		}
	}
	if n := atomic.LoadInt32(&searches); n != 2 {
		t.Errorf("expected 2 searches (hit + one remembered miss), got %d", n)
	}
}

func TestNetworkFailureIsRetriedSooner(t *testing.T) {
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
	}))
	defer down.Close()
	withThemeFakes(t, nil, down)

	req := ThemeRequest{Kind: "movie", Title: "Arrival"}
	if res, err := ResolveTheme(req, nil); err != nil || res.Found {
		t.Fatalf("expected a miss, got %+v err %v", res, err)
	}
	entry := themeMemo[ThemeID(req)]
	if ttl := time.Until(entry.expires); ttl <= 0 || ttl > themeTransientTTL {
		t.Errorf("transient miss should expire within %v, expires in %v", themeTransientTTL, ttl)
	}
}

func TestDownloadRejectsDisallowedHost(t *testing.T) {
	withThemeFakes(t, nil, nil)
	isAllowedAudioHost = defaultAllowedAudioHost
	if err := downloadThemeAudio("http://169.254.169.254/latest", strings.Repeat("a", 32)+".mp3"); err == nil {
		t.Fatal("expected disallowed host to be rejected")
	}
	if defaultAllowedAudioHost(&url.URL{Scheme: "https", Host: "evil.com"}) {
		t.Error("evil.com must not be allowed")
	}
	if !defaultAllowedAudioHost(&url.URL{Scheme: "https", Host: "audio-ssl.itunes.apple.com"}) {
		t.Error("iTunes preview host must be allowed")
	}
}

func TestLookupBudget(t *testing.T) {
	oldLimit := themeLookupLimit
	themeLookupLimit, themeLookupCount, themeLookupStart = 2, 0, time.Now()
	defer func() { themeLookupLimit = oldLimit; themeLookupCount = 0 }()

	if !takeLookupBudget() || !takeLookupBudget() {
		t.Fatal("first two lookups should be allowed")
	}
	if takeLookupBudget() {
		t.Fatal("third lookup should be refused")
	}
}
