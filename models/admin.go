package models

// AdminConfig records which Plex account administers Wrapperr. Admin access is
// granted through Plex sign-in only: to the owner of the Plex server behind
// Tautulli, or during first-time setup to the first Plex account to sign in.
type AdminConfig struct {
	AdminPlexID       int    `json:"admin_plex_id"`
	AdminPlexUsername string `json:"admin_plex_username"`
}

type AdminIgnoreUser struct {
	Ignore bool `json:"user_ignore"`
}
