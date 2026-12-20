// Package version holds the build string Inky Letters reports.
package version

// Version is the build string, overridden at build time with
// -ldflags "-X github.com/AutumnsGrove/ink/internal/version.Version=$VERSION".
// It is "r<commit count>.<short sha>" in a published image and "dev" in a local build.
var Version = "dev"
