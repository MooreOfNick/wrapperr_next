package middlewares

import (
	"errors"
	"log"
	"net/http"
	"strings"

	"github.com/aunefyren/wrapperr/files"
	"github.com/aunefyren/wrapperr/models"
	"github.com/aunefyren/wrapperr/modules"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func AuthMiddleware(admin bool) gin.HandlerFunc {
	return func(context *gin.Context) {
		config, err := files.GetConfig()
		if err != nil {
			log.Println("Failed to load Wrapperr settings. Error: " + err.Error())
			context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load Wrapperr settings."})
			context.Abort()
			return
		}

		if admin && config.DisableAdminPage {
			context.JSON(http.StatusForbidden, gin.H{"error": "No access."})
			context.Abort()
			return
		}

		authorizationHeader := context.GetHeader("Authorization")
		if authorizationHeader == "" {
			context.JSON(401, gin.H{"error": "Request does not contain an access token"})
			context.Abort()
			return
		}

		adminConfig, err := files.GetAdminConfig()
		if err != nil {
			log.Println("Failed to load Wrapperr admin settings. Error: " + err.Error())
			context.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load Wrapperr admin settings."})
			context.Abort()
			return
		}

		payload, httpStatus, err := AuthGetPayloadFromAuthorization(authorizationHeader, config, adminConfig)
		if err != nil {
			log.Println("Failed to get payload from Authorization token. Error: " + err.Error())
			context.JSON(httpStatus, gin.H{"error": err.Error()})
			context.Abort()
			return
		}

		if admin {
			// Admin sessions come from a Plex sign-in by the server owner and are
			// bound to that Plex account. Sessions from before Plex-only admin
			// login (no Plex ID) or for a different account are rejected.
			if !payload.Admin || payload.PlexID == 0 || payload.PlexID != adminConfig.AdminPlexID {
				context.JSON(http.StatusUnauthorized, gin.H{"error": "Session is not a valid admin session. Please sign in with Plex."})
				context.Abort()
				return
			}
		} else {
			if payload.Admin {
				context.JSON(http.StatusUnauthorized, gin.H{"error": "Session is an admin session."})
				context.Abort()
				return
			}
			if payload.AuthToken == "" {
				context.JSON(http.StatusUnauthorized, gin.H{"error": "Session does not have a Plex Auth Token."})
				context.Abort()
				return
			}
		}

		context.Next()
	}
}

// AuthGetPayloadFromAuthorization parses a "Bearer <jwt>" session header.
func AuthGetPayloadFromAuthorization(authorizationHeader string, config models.WrapperrConfig, adminConfig models.AdminConfig) (payload models.Payload, httpStatus int, err error) {
	token, found := strings.CutPrefix(authorizationHeader, "Bearer ")
	if !found || token == "" {
		return payload, http.StatusUnauthorized, errors.New("Request does not contain a session token. Please sign in with Plex.")
	}

	parsed, err := modules.ParseToken(token, config.PrivateKey)
	if err != nil {
		log.Println("Session token not accepted. Error: " + err.Error())
		return payload, http.StatusUnauthorized, errors.New("Session token not accepted. Please relog.")
	}

	return *parsed, http.StatusOK, nil
}

func GetUserIDFromAuthorizationHeader(authorizationHeader string) (userID uuid.UUID, err error) {
	err = nil
	userID = uuid.UUID{}

	config, err := files.GetConfig()
	if err != nil {
		log.Println("Failed to load Wrapperr settings. Error: " + err.Error())
		return userID, errors.New("Failed to load Wrapperr settings.")
	}

	adminConfig, err := files.GetAdminConfig()
	if err != nil {
		log.Println("Failed to load Wrapperr admin settings. Error: " + err.Error())
		return userID, errors.New("Failed to load Wrapperr admin settings.")
	}

	payload, _, err := AuthGetPayloadFromAuthorization(authorizationHeader, config, adminConfig)
	if err != nil {
		log.Println("Failed to get payload from Authorization token. Error: " + err.Error())
		return userID, errors.New("Failed to get payload from Authorization token.")
	}

	return payload.ID, err
}
