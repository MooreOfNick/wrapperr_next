package modules

// Plex-based access control.
//
// Wrapperr only lets in Plex accounts that can reach the Plex server(s) behind
// the configured Tautulli instance(s), and only the account that owns such a
// server may use the admin pages.
//
// Membership is checked with the signed-in user's own token: plex.tv lists the
// servers ("resources") an account can reach, each with its machine identifier
// and whether the account owns it. The machine identifiers of our own servers
// come from Tautulli's get_server_identity.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/aunefyren/wrapperr/models"
)

var (
	ErrPlexTokenInvalid   = errors.New("The Plex login is invalid or has expired. Please sign in again.")
	ErrNotServerMember    = errors.New("This Plex account does not have access to this Plex server.")
	ErrNotServerOwner     = errors.New("Only the owner of this Plex server can access the admin pages.")
	ErrServerUnknown      = errors.New("Could not identify the Plex server through Tautulli. Check the Tautulli settings.")
	ErrAdminAlreadyBound  = errors.New("The admin pages are already claimed by another Plex account.")
	errPlexTVUnavailable  = errors.New("Could not reach plex.tv to verify the login. Please try again.")
	plexTVBaseURL         = "https://plex.tv"
	plexAccessTTL         = 5 * time.Minute
	plexDeniedTTL         = time.Minute
	serverIdentityTTL     = 10 * time.Minute
	plexAccessClient      = &http.Client{Timeout: 15 * time.Second}
	plexAccessCache       = map[string]plexAccessEntry{}
	plexAccessMu          sync.Mutex
	serverIdentityCache   []string
	serverIdentityExpires time.Time
	serverIdentityKey     string
	serverIdentityMu      sync.Mutex
)

// PlexAccess is the result of checking a Plex token against our servers.
type PlexAccess struct {
	User   models.PlexGetUserReply
	Member bool
	Owner  bool
}

type plexAccessEntry struct {
	access  PlexAccess
	expires time.Time
}

type plexResource struct {
	Name             string `json:"name"`
	Provides         string `json:"provides"`
	ClientIdentifier string `json:"clientIdentifier"`
	Owned            bool   `json:"owned"`
}

// TautulliConfigured reports whether at least one Tautulli server has been set up.
func TautulliConfigured(configs []models.TautulliConfig) bool {
	for _, c := range configs {
		if c.TautulliIP != "" && c.TautulliApiKey != "" {
			return true
		}
	}
	return false
}

// AuthorizePlexMember returns the Plex user behind the token if the account
// can access one of our Plex servers. Results are cached briefly so the check
// can run on every request.
func AuthorizePlexMember(token string, config models.WrapperrConfig) (models.PlexGetUserReply, error) {
	access, err := CheckPlexAccess(token, config)
	if err != nil {
		return models.PlexGetUserReply{}, err
	}
	if !access.Member {
		return access.User, ErrNotServerMember
	}
	return access.User, nil
}

// AuthorizePlexAdmin decides whether the Plex account behind the token may use
// the admin pages. pinnedID is the Plex account currently recorded as admin
// (0 if unclaimed).
//
//   - Once Tautulli is configured, only the owner of one of its Plex servers is
//     admitted.
//   - If Tautulli is configured but cannot be reached, the recorded admin may
//     still sign in, so a broken Tautulli setting can be fixed.
//   - Before Tautulli is configured (first-time setup), the first Plex account
//     to sign in claims the admin pages; afterwards only that account may.
func AuthorizePlexAdmin(token string, config models.WrapperrConfig, pinnedID int) (user models.PlexGetUserReply, err error) {
	if !TautulliConfigured(config.TautulliConfig) {
		user, err = plexGetUser(token, config)
		if err != nil {
			return user, err
		}
		if pinnedID == 0 || pinnedID == user.ID {
			return user, nil
		}
		return user, ErrAdminAlreadyBound
	}

	access, err := CheckPlexAccess(token, config)
	user = access.User
	if errors.Is(err, ErrServerUnknown) {
		if pinnedID != 0 && pinnedID == user.ID {
			log.Println("[Plex access] Tautulli unreachable; admitting the recorded admin account.")
			return user, nil
		}
		return user, err
	} else if err != nil {
		return user, err
	}
	if !access.Owner {
		return user, ErrNotServerOwner
	}
	return access.User, nil
}

// CheckPlexAccess resolves the Plex account behind a token and whether it can
// access (or owns) one of our Plex servers.
func CheckPlexAccess(token string, config models.WrapperrConfig) (PlexAccess, error) {
	if token == "" {
		return PlexAccess{}, ErrPlexTokenInvalid
	}

	key := tokenKey(token)
	plexAccessMu.Lock()
	if entry, ok := plexAccessCache[key]; ok && time.Now().Before(entry.expires) {
		plexAccessMu.Unlock()
		return entry.access, nil
	}
	plexAccessMu.Unlock()

	user, err := plexGetUser(token, config)
	if err != nil {
		return PlexAccess{}, err
	}

	ids, err := ServerIdentifiers(config.TautulliConfig)
	if err != nil {
		return PlexAccess{User: user}, err
	}

	resources, err := plexGetResources(token, config)
	if err != nil {
		return PlexAccess{User: user}, err
	}

	access := PlexAccess{User: user}
	for _, r := range resources {
		if !strings.Contains(r.Provides, "server") {
			continue
		}
		for _, id := range ids {
			if r.ClientIdentifier == id {
				access.Member = true
				if r.Owned {
					access.Owner = true
				}
			}
		}
	}

	ttl := plexAccessTTL
	if !access.Member {
		ttl = plexDeniedTTL
		log.Printf("[Plex access] Denied Plex account '%s' (ID %d): no access to this server.", user.Username, user.ID)
	}
	plexAccessMu.Lock()
	plexAccessCache[key] = plexAccessEntry{access: access, expires: time.Now().Add(ttl)}
	plexAccessMu.Unlock()

	return access, nil
}

// ServerIdentifiers returns the Plex machine identifiers of the servers behind
// the configured Tautulli instances. It fails closed: if no server can be
// identified, nobody is treated as a member.
func ServerIdentifiers(configs []models.TautulliConfig) ([]string, error) {
	cacheKey := ""
	for _, c := range configs {
		cacheKey += fmt.Sprintf("%s|%d|%s|%t|%s;", c.TautulliIP, c.TautulliPort, c.TautulliRoot, c.TautulliHttps, tokenKey(c.TautulliApiKey))
	}

	serverIdentityMu.Lock()
	defer serverIdentityMu.Unlock()
	if cacheKey == serverIdentityKey && len(serverIdentityCache) > 0 && time.Now().Before(serverIdentityExpires) {
		return serverIdentityCache, nil
	}

	var ids []string
	for _, c := range configs {
		if c.TautulliIP == "" || c.TautulliApiKey == "" {
			continue
		}
		id, err := tautulliServerIdentity(c)
		if err != nil {
			log.Printf("[Plex access] Failed to get server identity from Tautulli '%s': %v", c.TautulliName, err)
			continue
		}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil, ErrServerUnknown
	}

	serverIdentityCache, serverIdentityKey, serverIdentityExpires = ids, cacheKey, time.Now().Add(serverIdentityTTL)
	return ids, nil
}

type tautulliIdentityReply struct {
	Response struct {
		Result string `json:"result"`
		Data   struct {
			MachineIdentifier string `json:"machine_identifier"`
		} `json:"data"`
	} `json:"response"`
}

func tautulliServerIdentity(c models.TautulliConfig) (string, error) {
	apiURL, err := buildTautulliAPIURL(c.TautulliPort, c.TautulliIP, c.TautulliHttps, c.TautulliRoot, c.TautulliApiKey, "get_server_identity", nil)
	if err != nil {
		return "", err
	}
	resp, err := tautulliClient.Get(apiURL)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("status %d", resp.StatusCode)
	}
	var reply tautulliIdentityReply
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&reply); err != nil {
		return "", err
	}
	if reply.Response.Result != "success" || reply.Response.Data.MachineIdentifier == "" {
		return "", errors.New("no machine identifier in reply")
	}
	return reply.Response.Data.MachineIdentifier, nil
}

func plexRequest(path string, token string, config models.WrapperrConfig) (*http.Response, error) {
	req, err := http.NewRequest("GET", plexTVBaseURL+path, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-Plex-Token", token)
	req.Header.Set("X-Plex-Client-Identifier", config.ClientKey)
	req.Header.Set("X-Plex-Product", x_plex_product)
	req.Header.Set("X-Plex-Version", config.WrapperrVersion)
	return plexAccessClient.Do(req)
}

// plexGetUser returns the Plex account behind a token.
func plexGetUser(token string, config models.WrapperrConfig) (models.PlexGetUserReply, error) {
	var user models.PlexGetUserReply
	if token == "" {
		return user, ErrPlexTokenInvalid
	}
	resp, err := plexRequest("/api/v2/user", token, config)
	if err != nil {
		log.Println("[Plex access] plex.tv user lookup failed: " + err.Error())
		return user, errPlexTVUnavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return user, ErrPlexTokenInvalid
	}
	if resp.StatusCode != http.StatusOK {
		return user, errPlexTVUnavailable
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&user); err != nil || user.ID == 0 {
		return models.PlexGetUserReply{}, ErrPlexTokenInvalid
	}
	return user, nil
}

func plexGetResources(token string, config models.WrapperrConfig) ([]plexResource, error) {
	resp, err := plexRequest("/api/v2/resources?includeHttps=1&includeRelay=0", token, config)
	if err != nil {
		log.Println("[Plex access] plex.tv resource lookup failed: " + err.Error())
		return nil, errPlexTVUnavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, ErrPlexTokenInvalid
	}
	if resp.StatusCode != http.StatusOK {
		return nil, errPlexTVUnavailable
	}
	var resources []plexResource
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&resources); err != nil {
		return nil, errPlexTVUnavailable
	}
	return resources, nil
}

// PlexAccessHTTPStatus maps an access error to an HTTP status code.
func PlexAccessHTTPStatus(err error) int {
	switch {
	case errors.Is(err, ErrPlexTokenInvalid):
		return http.StatusUnauthorized
	case errors.Is(err, ErrNotServerMember), errors.Is(err, ErrNotServerOwner), errors.Is(err, ErrAdminAlreadyBound):
		return http.StatusForbidden
	default:
		return http.StatusServiceUnavailable
	}
}

func tokenKey(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
