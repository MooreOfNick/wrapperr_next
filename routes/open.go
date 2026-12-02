package routes

import (
	"errors"
	"log"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/aunefyren/wrapperr/files"
	"github.com/aunefyren/wrapperr/middlewares"
	"github.com/aunefyren/wrapperr/models"
	"github.com/aunefyren/wrapperr/modules"
	"github.com/aunefyren/wrapperr/utilities"

	"github.com/gin-gonic/gin"
)

// validThumbPath restricts poster thumb paths to Tautulli's metadata image form,
// preventing the download endpoint from being used to proxy arbitrary URLs.
var validThumbPath = regexp.MustCompile(`^/library/metadata/\d+/thumb(/\d+)?$`)

// validServerHash and validPosterFilename are strict allowlists for the poster
// serve route. They constrain the user-provided path segments to characters that
// cannot express a directory traversal (no "/", "\", "." beyond the extension),
// closing the path-injection surface before the values reach the filesystem.
var validServerHash = regexp.MustCompile(`^[a-f0-9]{16}$`)
var validPosterFilename = regexp.MustCompile(`^[0-9]+\.jpg$`)

// validLinkUserID and validLinkUUID constrain the share link file name taken
// from the (unauthenticated) share link request. Links are saved as either a
// user ID or a UUID, so nothing else should ever reach the filesystem.
var validLinkUserID = regexp.MustCompile(`^[0-9]+$`)
var validLinkUUID = regexp.MustCompile(`^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$`)

// API route which retrieves the Wrapperr version and some minor details (application name, Plex-Auth...).
func ApiGetWrapperrVersion(context *gin.Context) {
	configBool, err := files.GetConfigState()
	if err != nil {
		log.Println("Failed to retrieve configuration state. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve configuration state."})
		context.Abort()
		return
	}

	config, err := files.GetConfig()
	if err != nil {
		log.Println("Failed to load Wrapperr configuration. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load Wrapperr configuration."})
		context.Abort()
		return
	}

	versionReply := models.WrapperrVersion{
		WrapperrVersion:              config.WrapperrVersion,
		ApplicationName:              config.ApplicationName,
		PlexAuth:                     config.PlexAuth,
		WrapperrFrontPageTitle:       config.WrapperrCustomize.WrapperrFrontPageTitle,
		WrapperrFrontPageSubtitle:    config.WrapperrCustomize.WrapperrFrontPageSubtitle,
		WrapperrFrontPageSearchTitle: config.WrapperrCustomize.WrapperrFrontPageSearchTitle,
		ClientKey:                    config.ClientKey,
		WrapperrConfigured:           configBool,
		WinterTheme:                  config.WinterTheme,
		Message:                      "Retrieved Wrapperr version.",
		Error:                        false,
		WrapperrRoot:                 config.WrapperrRoot,
	}

	ipString := utilities.GetOriginIPString(context)
	log.Println("Retrieved Wrapperr version." + ipString)

	context.JSON(http.StatusOK, versionReply)
	return
}

// API route which returns if whether or not a Wrapperr admin is configured.
func ApiGetAdminState(context *gin.Context) {
	admin, err := files.GetAdminState()
	if err != nil {
		log.Println("Failed to load admin state. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load admin state."})
		context.Abort()
		return
	}

	ipString := utilities.GetOriginIPString(context)
	log.Println("Retrieved Wrapperr admin state." + ipString)

	context.JSON(http.StatusOK, gin.H{"message": "Retrieved Wrapperr version.", "error": false, "data": admin})
	return
}

// API route which retrieves the Wrapperr settings needed for the front-end.
func ApiGetFunctions(context *gin.Context) {
	config, err := files.GetConfig()
	if err != nil {
		log.Println("Failed to load Wrapperr configuration. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load Wrapperr configuration."})
		context.Abort()
		return
	}

	functionReply := models.WrapperrFunctions{
		WrapperrVersion:   config.WrapperrVersion,
		PlexAuth:          config.PlexAuth,
		WrapperrCustomize: config.WrapperrCustomize,
		CreateShareLinks:  config.CreateShareLinks,
	}

	ipString := utilities.GetOriginIPString(context)
	log.Println("Retrieved Wrapperr functions." + ipString)

	context.JSON(http.StatusOK, gin.H{"message": "Functions retrieved.", "data": functionReply})
	return
}

// API route which returns if whether or not Wrapperr is configured.
func ApiWrapperrConfigured(context *gin.Context) {
	configBool, err := files.GetConfigState()
	if err != nil {
		log.Println("Failed to retrieve configuration state. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve configuration state."})
		context.Abort()
		return
	} else {
		ipString := utilities.GetOriginIPString(context)
		log.Println("Retrieved Wrapperr configuration state." + ipString)

		context.JSON(http.StatusOK, gin.H{"message": "Retrieved Wrapperr configuration state.", "error": false, "data": configBool})
		return
	}
}

// APi route which trades admin login credentials for an admin JWT session token. Valid for three days.
func ApiGetTautulliConncection(context *gin.Context) {
	// Read payload from Post input
	var tautulli_connection models.TautulliConfig
	if err := context.ShouldBindJSON(&tautulli_connection); err != nil {
		log.Println("Failed to parse request. Error: " + err.Error())
		context.JSON(http.StatusBadRequest, gin.H{"error": "Failed to parse request."})
		context.Abort()
		return
	}

	if tautulli_connection.TautulliApiKey == "" || tautulli_connection.TautulliIP == "" || tautulli_connection.TautulliPort == 0 {
		log.Println("Cannot test Tautulli connection. Invalid Tautulli connection details received.")
		context.JSON(http.StatusBadRequest, gin.H{"error": "Tautulli connection details specified are invalid."})
		context.Abort()
		return
	}

	tautulli_state, err := modules.TautulliTestConnection(tautulli_connection.TautulliPort, tautulli_connection.TautulliIP, tautulli_connection.TautulliHttps, tautulli_connection.TautulliRoot, tautulli_connection.TautulliApiKey)
	if err != nil {
		context.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		context.Abort()
		return
	}

	booleanReply := models.BooleanReply{
		Message: "Tested Tautulli connection.",
		Error:   false,
		Data:    tautulli_state,
	}

	ipString := utilities.GetOriginIPString(context)
	log.Println("Tested Tautulli connection." + ipString)

	context.JSON(http.StatusOK, booleanReply)
	return
}

// Get shareable link
func ApiGetShareLink(context *gin.Context) {
	config_bool, err := files.GetConfigState()
	if err != nil {
		log.Println("Failed to retrieve configuration state. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve configuration state."})
		context.Abort()
		return
	} else if !config_bool {
		context.JSON(http.StatusBadRequest, gin.H{"error": "Wrapperr is not configured."})
		context.Abort()
		return
	}

	config, err := files.GetConfig()
	if err != nil {
		log.Println("Failed to load Wrapperr configuration. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load Wrapperr configuration."})
		context.Abort()
		return
	}

	if !config.CreateShareLinks {
		log.Println("Shareable links are not enabled in the Wrapperr configuration.")
		context.JSON(http.StatusBadRequest, gin.H{"error": "Shareable links are not enabled in the Wrapperr configuration."})
		context.Abort()
		return
	}

	// Read payload from Post input
	var link_payload models.WrapperrShareLinkGetRequest
	if err := context.ShouldBindJSON(&link_payload); err != nil {
		log.Println("Failed to parse request. Error: " + err.Error())
		context.JSON(http.StatusBadRequest, gin.H{"error": "Failed to parse request."})
		context.Abort()
		return
	}

	var fileName string
	var hash string

	hash_array := strings.Split(link_payload.Hash, "-")

	if len(hash_array) < 2 {
		log.Println("Failed to split hash string while looking for user ID.")
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Invalid shared link."})
		context.Abort()
		return
	}

	if config.PlexAuth {
		for j := 1; j < len(hash_array); j++ {
			if j != 1 {
				hash = hash + "-"
			}
			hash = hash + hash_array[j]
		}

		fileName = hash_array[0]
	} else {
		for j := 1; j < len(hash_array); j++ {
			if j != 1 {
				hash = hash + "-"
			}
			hash = hash + hash_array[j]
		}

		fileName = hash
	}

	if config.PlexAuth && !validLinkUserID.MatchString(fileName) {
		log.Println("Share link request contained an invalid user ID.")
		context.JSON(http.StatusBadRequest, gin.H{"error": "Invalid shared link."})
		context.Abort()
		return
	} else if !config.PlexAuth && !validLinkUUID.MatchString(fileName) {
		log.Println("Share link request contained an invalid hash.")
		context.JSON(http.StatusBadRequest, gin.H{"error": "Invalid shared link."})
		context.Abort()
		return
	}

	share_link_object, err := files.GetLink(fileName)
	if err != nil {
		log.Println("Failed to get link file. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Invalid shared link."})
		context.Abort()
		return
	}

	currentTime := time.Now()
	linkTime, err := time.Parse("2006-01-02", share_link_object.Date)
	if err != nil {
		log.Println("Failed to parse link date. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Invalid shared link."})
		context.Abort()
		return
	}

	linkTime = linkTime.Add(7 * 24 * time.Hour)

	if !linkTime.Before(currentTime) && share_link_object.Hash == hash && !share_link_object.Expired {
		share_link_object.Message = "Shared link retrieved."
		share_link_object.Error = false

		ipString := utilities.GetOriginIPString(context)
		log.Println("Retrieved Wrapperr share link made by User ID/with hash: " + fileName + "." + ipString)

		context.JSON(http.StatusCreated, share_link_object)
		return
	} else {
		returnError := errors.New("Invalid shared link.")

		if linkTime.Before(currentTime) {

			share_link_object.Expired = true
			err = files.SaveLink(share_link_object, config.PlexAuth)
			if err != nil {
				log.Println("Failed to save share link. Error: " + err.Error())
			}
			returnError = errors.New("This shared link has expired.")
		}

		log.Println("Failed to retrieve Wrapperr share link with hash: " + link_payload.Hash + ".")

		context.JSON(http.StatusBadRequest, returnError)
		return
	}
}

func ApiLoginPlexAuth(context *gin.Context) {
	config_bool, err := files.GetConfigState()
	if err != nil {
		log.Println("Failed to retrieve configuration state. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve configuration state."})
		context.Abort()
		return
	} else if !config_bool {
		context.JSON(http.StatusBadRequest, gin.H{"error": "Wrapperr is not configured."})
		context.Abort()
		return
	}

	config, err := files.GetConfig()
	if err != nil {
		log.Println("Failed to load Wrapperr configuration. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load Wrapperr configuration."})
		context.Abort()
		return
	}

	// Read payload from Post input
	var payload models.LoginPlexAuth
	if err := context.ShouldBindJSON(&payload); err != nil {
		log.Println("Failed to parse request. Error: " + err.Error())
		context.JSON(http.StatusBadRequest, gin.H{"error": "Failed to parse request."})
		context.Abort()
		return
	}

	// Confirm username length
	if payload.ID == 0 || payload.Code == "" {
		log.Println("Cannot retrieve Plex Auth login state. Invalid ID or Code received.")
		context.JSON(http.StatusUnauthorized, gin.H{"error": "Login ID and/or Code is invalid."})
		context.Abort()
		return
	}

	plex_auth, err := modules.GetPlexAuthLogin(payload.ID, payload.Code, config.WrapperrVersion, config.ClientKey)
	if err != nil {
		log.Println("Failed to retrieve Plex Auth pin. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to retrieve Plex Auth pin."})
		context.Abort()
		return
	}

	if plex_auth.AuthToken == "" {
		log.Println("Plex Auth response invalid. No Authtoken received.")
		context.JSON(http.StatusUnauthorized, gin.H{"error": "Plex Auth response invalid."})
		context.Abort()
		return
	}

	// Only Plex accounts with access to this Plex server may sign in.
	plexUser, err := modules.AuthorizePlexMember(plex_auth.AuthToken, config)
	if err != nil {
		log.Println("Plex sign-in refused. Error: " + err.Error() + utilities.GetOriginIPString(context))
		context.JSON(modules.PlexAccessHTTPStatus(err), gin.H{"error": err.Error()})
		context.Abort()
		return
	}

	token, err := modules.CreateToken(plexUser.Username, false, plex_auth.AuthToken, plexUser.ID)
	if err != nil {
		log.Println("Failed to create JWT token. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create JWT token."})
		context.Abort()
		return
	}

	string_reply := models.StringReply{
		Message: "Login cookie created",
		Error:   false,
		Data:    token,
	}

	ipString := utilities.GetOriginIPString(context)
	log.Println("Created and retrieved Plex Auth login JWT Token." + ipString)

	context.JSON(http.StatusCreated, string_reply)
	return
}

// ApiGetPoster serves cached poster images
func ApiGetPoster(context *gin.Context) {
	serverHash := context.Param("serverHash")
	filename := context.Param("filename")

	// Strictly validate inputs against an allowlist before they are used to build a
	// filesystem path. The character classes forbid path separators and traversal
	// sequences, so the values cannot escape the posters directory.
	if !validServerHash.MatchString(serverHash) || !validPosterFilename.MatchString(filename) {
		ipString := utilities.GetOriginIPString(context)
		log.Printf("[Posters] Blocked invalid poster request: hash=%q file=%q %s", serverHash, filename, ipString)
		context.JSON(http.StatusBadRequest, gin.H{"error": "Invalid poster request"})
		return
	}

	// Get poster path with security validation
	posterPath, err := files.GetPosterPath(serverHash, filename)
	if err != nil {
		ipString := utilities.GetOriginIPString(context)
		log.Printf("[Posters] Blocked invalid path request: %s %s", err.Error(), ipString)
		context.JSON(http.StatusForbidden, gin.H{"error": "Invalid path"})
		return
	}

	// Check if file exists
	if _, err := os.Stat(posterPath); os.IsNotExist(err) {
		context.JSON(http.StatusNotFound, gin.H{"error": "Poster not found"})
		return
	}

	// Let browsers cache served posters to avoid repeated requests for the same art.
	context.Header("Cache-Control", "public, max-age=86400")

	// Serve the file
	context.File(posterPath)
}

// ApiDownloadPoster handles on-demand poster downloads (lazy loading)
func ApiDownloadPoster(context *gin.Context) {
	type PosterRequest struct {
		ServerHash string `json:"server_hash"`
		RatingKey  int    `json:"rating_key"`
		ThumbPath  string `json:"thumb_path"`
	}

	var request PosterRequest
	if err := context.BindJSON(&request); err != nil {
		context.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}

	// Load config
	config, err := files.GetConfig()
	if err != nil {
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load config"})
		return
	}

	// Check if posters are enabled
	if !config.WrapperrCustomize.EnablePosters {
		context.JSON(http.StatusForbidden, gin.H{"error": "Posters are disabled"})
		return
	}

	// When Plex-Auth is enabled, require a valid session before triggering a
	// server-side download to Tautulli (mirrors the statistics endpoint).
	if config.PlexAuth {
		adminConfig, err := files.GetAdminConfig()
		if err != nil {
			log.Println("Failed to load admin configuration. Error: " + err.Error())
			context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load admin configuration."})
			return
		}

		authorizationHeader := context.GetHeader("Authorization")
		_, _, err = middlewares.AuthGetPayloadFromAuthorization(authorizationHeader, config, adminConfig)
		if err != nil {
			ipString := utilities.GetOriginIPString(context)
			log.Println("Failed to authorize poster download request. Error: " + err.Error() + ipString)
			context.JSON(http.StatusUnauthorized, gin.H{"error": "Failed to authorize request."})
			return
		}
	}

	// Validate the thumb path so this endpoint cannot be used to make Wrapperr
	// request arbitrary URLs from Tautulli using its API key (SSRF protection).
	if !validThumbPath.MatchString(request.ThumbPath) {
		context.JSON(http.StatusBadRequest, gin.H{"error": "Invalid thumb path"})
		return
	}

	// Find matching Tautulli config
	var matchedConfig *models.TautulliConfig
	for _, tautulliConfig := range config.TautulliConfig {
		if files.GetTautulliServerHash(tautulliConfig) == request.ServerHash {
			matchedConfig = &tautulliConfig
			break
		}
	}

	if matchedConfig == nil {
		context.JSON(http.StatusNotFound, gin.H{"error": "Server not found"})
		return
	}

	// Queue the download through the bounded background worker pool (deduplicated,
	// concurrency-limited) rather than spawning an unbounded goroutine per request.
	files.EnqueuePoster(*matchedConfig, files.PosterReference{
		ServerHash: request.ServerHash,
		RatingKey:  request.RatingKey,
		ThumbPath:  request.ThumbPath,
	}, config.WrapperrCustomize.PosterCacheMaxAgeDays)

	// Return success immediately (download happens in background)
	context.JSON(http.StatusAccepted, gin.H{"message": "Poster download queued"})
}

var validThemeKinds = map[string]bool{"movie": true, "show": true, "track": true, "artist": true, "album": true}

// ApiGetTheme resolves a short piece of music (theme song, soundtrack or track
// preview) for a title shown in the wrapped story. The audio is cached on the
// server and served by ApiGetThemeAudio, so viewers never contact third parties.
func ApiGetTheme(context *gin.Context) {
	config, err := files.GetConfig()
	if err != nil {
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load config"})
		return
	}
	if !config.WrapperrCustomize.EnableThemeMusic {
		context.JSON(http.StatusForbidden, gin.H{"error": "Theme music is disabled"})
		return
	}

	kind := context.Query("kind")
	title := strings.TrimSpace(context.Query("title"))
	artist := strings.TrimSpace(context.Query("artist"))
	serverHash := context.Query("server_hash")

	if !validThemeKinds[kind] || len(title) > 200 || len(artist) > 200 || (title == "" && artist == "") {
		context.JSON(http.StatusBadRequest, gin.H{"error": "Invalid theme request"})
		return
	}
	if serverHash != "" && !validServerHash.MatchString(serverHash) {
		context.JSON(http.StatusBadRequest, gin.H{"error": "Invalid theme request"})
		return
	}

	year, _ := strconv.Atoi(context.Query("year"))
	ratingKey, _ := strconv.Atoi(context.Query("rating_key"))

	result, err := modules.ResolveTheme(modules.ThemeRequest{
		Kind:       kind,
		Title:      title,
		Artist:     artist,
		Year:       year,
		ServerHash: serverHash,
		RatingKey:  ratingKey,
	}, config.TautulliConfig)
	if errors.Is(err, modules.ErrThemeRateLimited) {
		context.JSON(http.StatusTooManyRequests, gin.H{"error": err.Error()})
		return
	} else if err != nil {
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Theme lookup failed"})
		return
	}

	context.Header("Cache-Control", "public, max-age=3600")
	context.JSON(http.StatusOK, gin.H{"data": result})
}

// ApiGetThemeAudio serves a cached theme file.
func ApiGetThemeAudio(context *gin.Context) {
	filename := context.Param("filename")
	if !modules.ValidThemeFile.MatchString(filename) {
		context.JSON(http.StatusBadRequest, gin.H{"error": "Invalid theme file"})
		return
	}

	path := modules.ThemeFilePath(filename)
	if _, err := os.Stat(path); err != nil {
		context.JSON(http.StatusNotFound, gin.H{"error": "Theme not found"})
		return
	}

	if strings.HasSuffix(filename, ".mp3") {
		context.Header("Content-Type", "audio/mpeg")
	} else {
		context.Header("Content-Type", "audio/mp4")
	}
	context.Header("Cache-Control", "public, max-age=604800")
	context.File(path)
}

// ApiLoginPlexAdmin completes a Plex sign-in for the admin pages. Only the owner
// of the Plex server behind Tautulli is admitted; during first-time setup (no
// Tautulli configured yet) the first Plex account to sign in claims the pages.
func ApiLoginPlexAdmin(context *gin.Context) {
	config, err := files.GetConfig()
	if err != nil {
		log.Println("Failed to load Wrapperr configuration. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load Wrapperr configuration."})
		return
	}
	if config.DisableAdminPage {
		context.JSON(http.StatusForbidden, gin.H{"error": "No access."})
		return
	}

	adminConfig, err := files.GetAdminConfig()
	if err != nil {
		log.Println("Failed to load Wrapperr admin configuration. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load Wrapperr admin configuration."})
		return
	}

	var payload models.LoginPlexAuth
	if err := context.ShouldBindJSON(&payload); err != nil || payload.ID == 0 || payload.Code == "" {
		context.JSON(http.StatusBadRequest, gin.H{"error": "Login ID and/or Code is invalid."})
		return
	}

	pin, err := modules.GetPlexAuthLogin(payload.ID, payload.Code, config.WrapperrVersion, config.ClientKey)
	if err != nil || pin.AuthToken == "" {
		context.JSON(http.StatusUnauthorized, gin.H{"error": "Plex sign-in was not completed."})
		return
	}

	ipString := utilities.GetOriginIPString(context)
	user, err := modules.AuthorizePlexAdmin(pin.AuthToken, config, adminConfig.AdminPlexID)
	if err != nil {
		log.Printf("Admin sign-in refused for Plex account '%s' (ID %d). Error: %s%s", user.Username, user.ID, err.Error(), ipString)
		context.JSON(modules.PlexAccessHTTPStatus(err), gin.H{"error": err.Error()})
		return
	}

	if adminConfig.AdminPlexID != user.ID || adminConfig.AdminPlexUsername != user.Username {
		adminConfig.AdminPlexID = user.ID
		adminConfig.AdminPlexUsername = user.Username
		if err := files.SaveAdminConfig(adminConfig); err != nil {
			log.Println("Failed to save admin configuration. Error: " + err.Error())
			context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save admin configuration."})
			return
		}
		log.Printf("Admin pages are now bound to Plex account '%s' (ID %d).%s", user.Username, user.ID, ipString)
	}

	token, err := modules.CreateToken(user.Username, true, "", user.ID)
	if err != nil {
		log.Println("Failed to create JWT token. Error: " + err.Error())
		context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create JWT token."})
		return
	}

	log.Printf("Admin signed in with Plex account '%s'.%s", user.Username, ipString)
	context.JSON(http.StatusOK, gin.H{"message": "Login cookie created.", "error": false, "data": token, "username": user.Username})
}
