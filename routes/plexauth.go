package routes

import (
	"log"
	"net/http"

	"github.com/aunefyren/wrapperr/middlewares"
	"github.com/aunefyren/wrapperr/models"
	"github.com/aunefyren/wrapperr/modules"
	"github.com/aunefyren/wrapperr/utilities"

	"github.com/gin-gonic/gin"
)

// requirePlexMember authenticates a user session and confirms the Plex account
// behind it still has access to our Plex server. On failure it writes the error
// response and returns ok=false.
func requirePlexMember(context *gin.Context, config models.WrapperrConfig, adminConfig models.AdminConfig) (user models.PlexGetUserReply, ok bool) {
	payload, httpStatus, err := middlewares.AuthGetPayloadFromAuthorization(context.GetHeader("Authorization"), config, adminConfig)
	if err != nil {
		log.Println("Failed to get payload from Authorization token. Error: " + err.Error())
		context.JSON(httpStatus, gin.H{"error": err.Error()})
		context.Abort()
		return user, false
	}
	if payload.Admin || payload.AuthToken == "" {
		context.JSON(http.StatusUnauthorized, gin.H{"error": "Please sign in with Plex."})
		context.Abort()
		return user, false
	}

	user, err = modules.AuthorizePlexMember(payload.AuthToken, config)
	if err != nil {
		log.Println("Plex access check failed. Error: " + err.Error() + utilities.GetOriginIPString(context))
		context.JSON(modules.PlexAccessHTTPStatus(err), gin.H{"error": err.Error()})
		context.Abort()
		return user, false
	}
	return user, true
}
