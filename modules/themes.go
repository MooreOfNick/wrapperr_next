package modules

// Theme music for the wrapped story.
//
// The story player asks for a short piece of music for the titles it shows (a
// show's theme song, a movie's soundtrack, the user's top track). Lookups are
// resolved here, on the server, so the viewer's browser never talks to a third
// party: the audio is downloaded once into ./config/themes and served from
// Wrapperr itself.
//
// Sources, in order:
//  1. TV shows: Plex's public TV theme library (tvthemes.plexapp.com), keyed by
//     the show's TVDB id, which is read from Tautulli's get_metadata.
//  2. Everything else (and shows without a Plex theme): a 30 second preview
//     from the iTunes Search API.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/aunefyren/wrapperr/files"
	"github.com/aunefyren/wrapperr/models"
)

// ThemeRequest describes the title a piece of music is wanted for.
type ThemeRequest struct {
	Kind       string // "movie", "show", "track", "artist" or "album"
	Title      string
	Artist     string
	Year       int
	ServerHash string
	RatingKey  int
}

// ThemeResult is what the story player receives. File is the cached audio file
// name, served by the theme-audio endpoint.
type ThemeResult struct {
	Found  bool   `json:"found"`
	File   string `json:"file,omitempty"`
	Source string `json:"source,omitempty"`
	Title  string `json:"title,omitempty"`
	Artist string `json:"artist,omitempty"`
}

var (
	themeBasePath, _ = filepath.Abs("./config/themes")

	// Overridable in tests.
	plexThemeBaseURL   = "https://tvthemes.plexapp.com"
	itunesSearchURL    = "https://itunes.apple.com/search"
	isAllowedAudioHost = defaultAllowedAudioHost

	themeHTTPClient = &http.Client{
		Timeout: 20 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 || !isAllowedAudioHost(req.URL) {
				return errors.New("redirect not allowed")
			}
			return nil
		},
	}

	// Theme files are a few hundred KB; anything much bigger is not a preview.
	themeMaxBytes int64 = 8 << 20

	// Misses are remembered for a while so a title without music is not looked
	// up again on every page view. Network failures are retried sooner.
	themeMissTTL      = 6 * time.Hour
	themeTransientTTL = 5 * time.Minute

	themeMemo   = map[string]themeMemoEntry{}
	themeMemoMu sync.Mutex

	themeLocks sync.Map // id -> *sync.Mutex, serialises work on one title

	// Global budget for outbound lookups (the endpoint is reachable without a
	// login so share-link viewers get music too).
	themeLookupLimit  = 60
	themeLookupWindow = time.Minute
	themeLookupCount  int
	themeLookupStart  time.Time
	themeLookupMu     sync.Mutex

	ValidThemeFile = regexp.MustCompile(`^[a-f0-9]{32}\.(mp3|m4a)$`)

	tvdbFromGUID       = regexp.MustCompile(`^tvdb://(\d+)$`)
	tvdbFromLegacyGUID = regexp.MustCompile(`thetvdb://(\d+)`)
	nonAlphaNumeric    = regexp.MustCompile(`[^\p{L}\p{N}]+`)
)

type themeMemoEntry struct {
	result  ThemeResult
	expires time.Time // zero for hits, which never expire in memory
}

var ErrThemeRateLimited = errors.New("theme lookup budget exhausted, try again later")

func defaultAllowedAudioHost(u *url.URL) bool {
	if u == nil || u.Scheme != "https" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "tvthemes.plexapp.com" ||
		host == "itunes.apple.com" ||
		strings.HasSuffix(host, ".itunes.apple.com") ||
		strings.HasSuffix(host, ".mzstatic.com")
}

// ThemeID is the stable cache key for a request.
func ThemeID(req ThemeRequest) string {
	key := strings.Join([]string{
		req.Kind,
		normalizeTitle(req.Title),
		normalizeTitle(req.Artist),
		strconv.Itoa(req.Year),
		req.ServerHash,
		strconv.Itoa(req.RatingKey),
	}, "|")
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])[:32]
}

// ThemeFilePath returns the absolute path of a cached theme file. The name must
// already have been validated against ValidThemeFile.
func ThemeFilePath(name string) string {
	return filepath.Join(themeBasePath, filepath.Base(name))
}

// ResolveTheme finds (and caches) a piece of music for the request.
func ResolveTheme(req ThemeRequest, tautulliConfigs []models.TautulliConfig) (ThemeResult, error) {
	id := ThemeID(req)

	if res, ok := memoGet(id); ok {
		return res, nil
	}

	lock, _ := themeLocks.LoadOrStore(id, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()

	// Another request may have finished the work while this one waited.
	if res, ok := memoGet(id); ok {
		return res, nil
	}

	if res, ok := readThemeMeta(id); ok {
		memoPut(id, res, 0)
		return res, nil
	}

	if !takeLookupBudget() {
		return ThemeResult{}, ErrThemeRateLimited
	}

	res, transient := lookupTheme(id, req, tautulliConfigs)
	if res.Found {
		writeThemeMeta(id, res)
		memoPut(id, res, 0)
	} else if transient {
		memoPut(id, res, themeTransientTTL)
	} else {
		memoPut(id, res, themeMissTTL)
	}
	return res, nil
}

// lookupTheme returns the result and, for misses, whether the miss was caused
// by a (possibly temporary) failure rather than there being no music.
func lookupTheme(id string, req ThemeRequest, tautulliConfigs []models.TautulliConfig) (ThemeResult, bool) {
	if req.Kind == "show" && req.ServerHash != "" && req.RatingKey > 0 {
		if tvdbID := showTVDBID(req, tautulliConfigs); tvdbID != "" {
			themeURL := strings.TrimRight(plexThemeBaseURL, "/") + "/" + tvdbID + ".mp3"
			file := id + ".mp3"
			if err := downloadThemeAudio(themeURL, file); err == nil {
				return ThemeResult{Found: true, File: file, Source: "plex", Title: req.Title, Artist: "Theme"}, false
			} else {
				log.Printf("[Themes] No Plex theme for '%s' (tvdb %s): %v", req.Title, tvdbID, err)
			}
		}
	}

	track, err := searchITunes(req)
	if err != nil {
		log.Printf("[Themes] iTunes lookup failed for %s '%s': %v", req.Kind, req.Title+req.Artist, err)
		return ThemeResult{}, true
	}
	if track == nil {
		return ThemeResult{}, false
	}

	file := id + ".m4a"
	if err := downloadThemeAudio(track.PreviewURL, file); err != nil {
		log.Printf("[Themes] Failed to download preview for '%s': %v", track.TrackName, err)
		return ThemeResult{}, true
	}
	return ThemeResult{Found: true, File: file, Source: "itunes", Title: track.TrackName, Artist: track.ArtistName}, false
}

// --- Plex TV themes --------------------------------------------------------

type tautulliMetadataReply struct {
	Response struct {
		Result string `json:"result"`
		Data   struct {
			GUID  string   `json:"guid"`
			GUIDs []string `json:"guids"`
		} `json:"data"`
	} `json:"response"`
}

func showTVDBID(req ThemeRequest, tautulliConfigs []models.TautulliConfig) string {
	for _, cfg := range tautulliConfigs {
		if files.GetTautulliServerHash(cfg) != req.ServerHash {
			continue
		}

		apiURL, err := buildTautulliAPIURL(cfg.TautulliPort, cfg.TautulliIP, cfg.TautulliHttps, cfg.TautulliRoot, cfg.TautulliApiKey,
			"get_metadata", url.Values{"rating_key": {strconv.Itoa(req.RatingKey)}})
		if err != nil {
			return ""
		}

		resp, err := tautulliClient.Get(apiURL)
		if err != nil {
			log.Printf("[Themes] Tautulli get_metadata failed: %v", err)
			return ""
		}
		defer resp.Body.Close()

		var reply tautulliMetadataReply
		if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&reply); err != nil {
			return ""
		}
		return tvdbIDFromGUIDs(reply.Response.Data.GUIDs, reply.Response.Data.GUID)
	}
	return ""
}

// tvdbIDFromGUIDs reads a TVDB id from Plex's guid list (new agents) or the
// legacy TheTVDB agent guid.
func tvdbIDFromGUIDs(guids []string, legacy string) string {
	for _, guid := range guids {
		if m := tvdbFromGUID.FindStringSubmatch(guid); m != nil {
			return m[1]
		}
	}
	if m := tvdbFromLegacyGUID.FindStringSubmatch(legacy); m != nil {
		return m[1]
	}
	return ""
}

// --- iTunes previews -------------------------------------------------------

type itunesTrack struct {
	Kind           string `json:"kind"`
	TrackName      string `json:"trackName"`
	ArtistName     string `json:"artistName"`
	CollectionName string `json:"collectionName"`
	PreviewURL     string `json:"previewUrl"`
	ReleaseDate    string `json:"releaseDate"`
}

type itunesReply struct {
	Results []itunesTrack `json:"results"`
}

func itunesTerm(req ThemeRequest) string {
	switch req.Kind {
	case "movie":
		return req.Title + " soundtrack"
	case "show":
		return req.Title + " theme"
	case "track", "album":
		return req.Artist + " " + req.Title
	case "artist":
		return req.Artist
	}
	return req.Title
}

func searchITunes(req ThemeRequest) (*itunesTrack, error) {
	u, err := url.Parse(itunesSearchURL)
	if err != nil {
		return nil, err
	}
	u.RawQuery = url.Values{
		"term":   {strings.TrimSpace(itunesTerm(req))},
		"media":  {"music"},
		"entity": {"song"},
		"limit":  {"25"},
	}.Encode()

	resp, err := themeHTTPClient.Get(u.String())
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}

	var reply itunesReply
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&reply); err != nil {
		return nil, err
	}
	return pickITunesTrack(req, reply.Results), nil
}

// pickITunesTrack scores search results and returns the best plausible match,
// or nil when nothing clearly belongs to the requested title.
func pickITunesTrack(req ThemeRequest, results []itunesTrack) *itunesTrack {
	title := normalizeTitle(req.Title)
	artist := normalizeTitle(req.Artist)

	best, bestScore := -1, 0
	for i, r := range results {
		if r.PreviewURL == "" {
			continue
		}
		track := normalizeTitle(r.TrackName)
		album := normalizeTitle(r.CollectionName)
		artistName := normalizeTitle(r.ArtistName)

		score := 0
		switch req.Kind {
		case "track":
			if artist != "" && !containsWords(artistName, artist) {
				continue
			}
			if track == title {
				score = 100
			} else if containsWords(track, title) {
				score = 60
			} else {
				continue
			}
		case "album":
			if artist != "" && !containsWords(artistName, artist) {
				continue
			}
			if !containsWords(album, title) {
				continue
			}
			score = 50
		case "artist":
			if artistName == artist {
				score = 50
			} else if containsWords(artistName, artist) {
				score = 20
			} else {
				continue
			}
		case "movie", "show":
			if !containsWords(album, title) && !containsWords(track, title) {
				continue
			}
			score = 10
			for _, w := range []string{"soundtrack", "motion picture", "original score", "music from", "series", "television", "tv"} {
				if containsWords(album, w) {
					score += 15
					break
				}
			}
			for _, w := range []string{"theme", "main title", "opening", "end credits", "suite"} {
				if containsWords(track, w) {
					score += 10
					break
				}
			}
			if req.Year > 0 && len(r.ReleaseDate) >= 4 {
				if y, err := strconv.Atoi(r.ReleaseDate[:4]); err == nil && y >= req.Year-1 && y <= req.Year+1 {
					score += 10
				}
			}
		default:
			continue
		}

		// Earlier results are more popular; a small tiebreaker keeps that order.
		score = score*100 - i
		if best == -1 || score > bestScore {
			best, bestScore = i, score
		}
	}

	if best == -1 {
		return nil
	}
	return &results[best]
}

func normalizeTitle(s string) string {
	s = strings.ToLower(s)
	s = nonAlphaNumeric.ReplaceAllString(s, " ")
	return strings.Join(strings.Fields(s), " ")
}

// containsWords reports whether needle appears in haystack on word boundaries,
// so "up" matches "up original soundtrack" but not "upside down".
func containsWords(haystack, needle string) bool {
	if needle == "" {
		return false
	}
	return strings.Contains(" "+haystack+" ", " "+needle+" ")
}

// --- Downloads & caching ---------------------------------------------------

func downloadThemeAudio(rawURL string, file string) error {
	if !ValidThemeFile.MatchString(file) {
		return errors.New("invalid theme file name")
	}
	u, err := url.Parse(rawURL)
	if err != nil || !isAllowedAudioHost(u) {
		return errors.New("audio host not allowed")
	}

	resp, err := themeHTTPClient.Get(u.String())
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("status %d", resp.StatusCode)
	}
	if ct := strings.ToLower(resp.Header.Get("Content-Type")); strings.HasPrefix(ct, "text/") || strings.Contains(ct, "json") {
		return fmt.Errorf("unexpected content type %q", ct)
	}

	if err := os.MkdirAll(themeBasePath, 0755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(themeBasePath, file+".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()

	n, err := io.Copy(tmp, io.LimitReader(resp.Body, themeMaxBytes+1))
	closeErr := tmp.Close()
	if err == nil {
		err = closeErr
	}
	if err == nil && n > themeMaxBytes {
		err = errors.New("audio file too large")
	}
	if err == nil && n < 1024 {
		err = errors.New("audio file too small")
	}
	if err != nil {
		os.Remove(tmpPath)
		return err
	}
	return os.Rename(tmpPath, ThemeFilePath(file))
}

func readThemeMeta(id string) (ThemeResult, bool) {
	data, err := os.ReadFile(filepath.Join(themeBasePath, id+".json"))
	if err != nil {
		return ThemeResult{}, false
	}
	var res ThemeResult
	if json.Unmarshal(data, &res) != nil || !res.Found || !ValidThemeFile.MatchString(res.File) {
		return ThemeResult{}, false
	}
	if _, err := os.Stat(ThemeFilePath(res.File)); err != nil {
		return ThemeResult{}, false
	}
	return res, true
}

func writeThemeMeta(id string, res ThemeResult) {
	data, err := json.Marshal(res)
	if err != nil {
		return
	}
	if err := os.WriteFile(filepath.Join(themeBasePath, id+".json"), data, 0644); err != nil {
		log.Printf("[Themes] Failed to save theme metadata: %v", err)
	}
}

func memoGet(id string) (ThemeResult, bool) {
	themeMemoMu.Lock()
	defer themeMemoMu.Unlock()
	entry, ok := themeMemo[id]
	if !ok {
		return ThemeResult{}, false
	}
	if !entry.expires.IsZero() && time.Now().After(entry.expires) {
		delete(themeMemo, id)
		return ThemeResult{}, false
	}
	return entry.result, true
}

// memoPut remembers a result; ttl 0 keeps it for the life of the process.
func memoPut(id string, res ThemeResult, ttl time.Duration) {
	entry := themeMemoEntry{result: res}
	if ttl > 0 {
		entry.expires = time.Now().Add(ttl)
	}
	themeMemoMu.Lock()
	themeMemo[id] = entry
	themeMemoMu.Unlock()
}

func takeLookupBudget() bool {
	themeLookupMu.Lock()
	defer themeLookupMu.Unlock()
	now := time.Now()
	if now.Sub(themeLookupStart) > themeLookupWindow {
		themeLookupStart = now
		themeLookupCount = 0
	}
	if themeLookupCount >= themeLookupLimit {
		return false
	}
	themeLookupCount++
	return true
}
