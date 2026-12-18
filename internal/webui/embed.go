// Package webui embeds the built SvelteKit app into the binary. `make web` fills internal/webui/dist;
// before the first build only the .gitkeep placeholder is there, so `go build` still compiles.
package webui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// Dist returns the built app rooted so that index.html sits at the top. A checkout before the first web
// build returns an FS whose only file is the placeholder, and the server answers 404 at / until then.
func Dist() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		// fs.Sub only fails on an invalid path; "dist" is a constant here, so this cannot happen.
		panic(err)
	}
	return sub
}
