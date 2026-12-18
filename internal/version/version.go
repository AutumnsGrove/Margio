// Package version holds the build string Margio reports.
package version

// Version is the build string, overridden at build time with
// -ldflags "-X github.com/AutumnsGrove/margio/internal/version.Version=$VERSION".
// It is "r<commit count>.<short sha>" in a published image and "dev" in a local build.
var Version = "dev"
