// Package server holds the HTTP surface of Inky Letters: the health endpoint, the guards and headers around
// every route, and the embedded shell. A health response never touches a note, a database or a clock
// (docs/STANDARDS.md).
package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"html"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/AutumnsGrove/ink/internal/config"
	"github.com/AutumnsGrove/ink/internal/store"
	"github.com/AutumnsGrove/ink/internal/sync"
)

// BuildHeader names the build the server is serving on every /api/* response (G10). The shell is stamped
// with the same build, so a cached old shell can tell it is behind and offer a reload. /healthz keeps its
// exact two-field contract and carries no header.
const BuildHeader = "X-Ink-Build"

// Server is the HTTP service: the route table, guards, cache and security headers, the build string it
// reports on /healthz, and the embedded frontend it serves at /.
type Server struct {
	version    string
	log        *slog.Logger
	static     fs.FS
	mux        *http.ServeMux
	hosts      map[string]struct{}
	origins    map[string]struct{}
	ownerLogin string
	inFlight   atomic.Int64
	index      []byte
	shellETag  string
	csp        string
	data       *store.Store
	eng        *sync.Engine
	updateDir  string
	now        func() time.Time
}

// Option configures a Server.
type Option func(*Server)

// WithData wires the data layer: the API routes, the epoch header and the sync engine. Without it the
// server serves /healthz, /api/busy and the shell only (S1's shape, used by the S1 tests).
func WithData(s *store.Store, eng *sync.Engine) Option {
	return func(srv *Server) {
		srv.data = s
		srv.eng = eng
	}
}

// WithClock replaces the server's clock, which dates /api/today (D42, D75). Tests inject it.
func WithClock(now func() time.Time) Option {
	return func(srv *Server) {
		srv.now = now
	}
}

// New builds the route table for a given build version and validated configuration. log must be non-nil.
// static is the built frontend (webui.Dist in the real binary); nil or an FS with no index.html means the
// shell was never built, and / answers 404 until `make web` fills it.
func New(version string, log *slog.Logger, static fs.FS, cfg config.Config, opts ...Option) *Server {
	if log == nil {
		log = slog.Default()
	}
	s := &Server{
		version:    version,
		log:        log,
		static:     static,
		mux:        http.NewServeMux(),
		hosts:      make(map[string]struct{}, len(cfg.AllowedHosts)),
		origins:    make(map[string]struct{}, len(cfg.AllowedOrigins)),
		ownerLogin: cfg.OwnerLogin,
		updateDir:  cfg.UpdateDir,
		now:        time.Now,
	}
	for _, h := range cfg.AllowedHosts {
		if h = strings.ToLower(strings.TrimSpace(h)); h != "" {
			s.hosts[h] = struct{}{}
		}
	}
	for _, o := range cfg.AllowedOrigins {
		if canonical, ok := canonicalOrigin(o); ok {
			s.origins[canonical] = struct{}{}
		}
	}
	if static != nil {
		if b, err := fs.ReadFile(static, "index.html"); err == nil {
			// Stamp the build into the shell it serves (G10) and ETag the stamped bytes, so a new build is a
			// new shell to every cache and an old cached shell names the build it was served with.
			s.index = stampShell(b, s.version)
			sum := sha256.Sum256(s.index)
			s.shellETag = `"` + hex.EncodeToString(sum[:]) + `"`
		}
	}
	s.csp = buildCSP(s.index)
	for _, opt := range opts {
		opt(s)
	}

	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
	s.mux.HandleFunc("GET /api/busy", s.handleBusy)
	s.mux.HandleFunc("GET /api/update", s.handleUpdateGet)
	s.mux.HandleFunc("POST /api/update", s.handleUpdatePost)
	if s.data != nil && s.eng != nil {
		s.mux.HandleFunc("GET /api/status", s.handleStatus)
		s.mux.HandleFunc("GET /api/today", s.handleToday)
		s.mux.HandleFunc("GET /api/notes", s.handleListNotes)
		s.mux.HandleFunc("GET /api/notes/{path...}", s.handleGetNote)
		s.mux.HandleFunc("GET /api/versions/{path...}", s.handleVersions)
		s.mux.HandleFunc("GET /api/search", s.handleSearch)
		s.mux.HandleFunc("GET /api/related", s.handleRelated)
		s.mux.HandleFunc("GET /api/tags", s.handleTags)
		s.mux.HandleFunc("GET /api/links/{path...}", s.handleLinks)
		s.mux.HandleFunc("GET /api/graph", s.handleGraph)
		s.mux.HandleFunc("GET /api/index/links", s.handleLinkIndex)
		s.mux.HandleFunc("GET /api/contents/{hash}", s.handleContent)
		s.mux.HandleFunc("POST /api/contents/batch", s.handleContentsBatch)
		s.mux.HandleFunc("GET /api/blobs/{hash}", s.handleGetBlob)
		s.mux.HandleFunc("PUT /api/blobs/{hash}", s.handlePutBlob)
		s.mux.HandleFunc("GET /api/sync/since", s.handleSyncSince)
		s.mux.HandleFunc("GET /api/sync/snapshot", s.handleSyncSnapshot)
		s.mux.HandleFunc("POST /api/sync/push", s.handleSyncPush)
	}
	s.mux.Handle("GET /", s.staticHandler())
	return s
}

// Handler returns the root HTTP handler, for tests and for Run.
func (s *Server) Handler() http.Handler { return http.HandlerFunc(s.serveHTTP) }

// healthz is the exact two-field body docs/STANDARDS.md promises. Adding a field here is a contract change.
type healthz struct {
	Status  string `json:"status"`
	Version string `json:"version"`
}

// handleHealthz answers with exactly {"status":"ok","version":"..."}. It reads no state, so it stays fast
// while a real request is slow; keep it that way.
func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	body, err := json.Marshal(healthz{Status: "ok", Version: s.version})
	if err != nil {
		// A two-string struct cannot fail to marshal; this is defensive only.
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	_, _ = w.Write(append(body, '\n'))
}

// handleBusy reports whether a state-changing request is in flight. The host update watcher uses it (with
// the operator's identity header) to wait briefly before taking its pre-update snapshot (docs/UPDATE.md).
func (s *Server) handleBusy(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	body := []byte(`{"busy":false}` + "\n")
	if s.inFlight.Load() > 0 {
		body = []byte(`{"busy":true}` + "\n")
	}
	_, _ = w.Write(body)
}

// serveHTTP applies the security/cache headers, then the route guards, then the mux.
//
//   - /healthz is exempt from Host, Origin and identity so probes and Meridian work.
//   - /api/ingest skips the identity header (it uses a service bearer token in S12), still checks Host, accepts
//     an absent Origin for server-to-server calls and refuses a mismatched one.
//   - everything else requires an allowlisted Host and the operator's Tailscale-User-Login; state-changing
//     requests and WebSocket upgrades also require an Origin in the allowlist.
func (s *Server) serveHTTP(w http.ResponseWriter, r *http.Request) {
	gz := newGzipWriter(w, r)
	defer gz.Close()
	w = gz
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy", s.csp)
	if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
		h.Set("Cache-Control", "no-store")
		// Every /api/* response names the build it is talking to (G10) and the instance epoch (D58);
		// /healthz stays exactly its two fields.
		h.Set(BuildHeader, s.version)
		if s.data != nil {
			h.Set(sync.EpochHeader, s.data.Epoch())
		}
	}

	if r.URL.Path == "/healthz" {
		s.mux.ServeHTTP(w, r)
		return
	}

	if !hostAllowed(r.Host, s.hosts) {
		http.Error(w, "misdirected request", http.StatusMisdirectedRequest)
		return
	}

	isIngest := r.URL.Path == "/api/ingest"
	if stateChanging(r) || isUpgrade(r) {
		origin := r.Header.Get("Origin")
		switch {
		case isIngest && origin == "":
			// Server-to-server ingest has no browser Origin; a present one is still checked.
		case originAllowed(origin, s.origins):
		default:
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
	}
	if !isIngest && !loginAllowed(r.Header.Get("Tailscale-User-Login"), s.ownerLogin) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if stateChanging(r) {
		s.inFlight.Add(1)
		defer s.inFlight.Add(-1)
	}
	s.mux.ServeHTTP(w, r)
}

func stateChanging(r *http.Request) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	default:
		return true
	}
}

func isUpgrade(r *http.Request) bool {
	return strings.Contains(strings.ToLower(r.Header.Get("Connection")), "upgrade") ||
		strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket")
}

// staticHandler serves the embedded frontend. A path that is not a file is a client-side route, so it gets
// the shell (index.html); a checkout before the first web build has no shell and answers 404.
func (s *Server) staticHandler() http.Handler {
	if s.static == nil {
		return http.NotFoundHandler()
	}
	files := http.FileServerFS(s.static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Unknown API paths are API 404s, never the app shell.
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			http.NotFound(w, r)
			return
		}
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name != "" && name != "index.html" {
			if info, err := fs.Stat(s.static, name); err == nil && !info.IsDir() {
				if strings.HasPrefix(name, "_app/immutable/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "no-cache")
				}
				// Go's type table has no entry for .webmanifest, so it would go out as text/plain and a browser
				// that checks the type would refuse to install the app. FileServer keeps a type set before it.
				if path.Ext(name) == ".webmanifest" {
					w.Header().Set("Content-Type", "application/manifest+json")
				}
				files.ServeHTTP(w, r)
				return
			}
		}
		if len(s.index) == 0 {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("ETag", s.shellETag)
		if etagMatches(r.Header.Get("If-None-Match"), s.shellETag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(s.index)
	})
}

// stampShell inserts the build meta into the shell's head (G10). A shell with no head opening tag gets the
// meta at the end: prepending it before the doctype would drop the browser out of standards mode.
func stampShell(index []byte, version string) []byte {
	meta := []byte(`<meta name="ink-shell-build" content="` + html.EscapeString(version) + `">`)
	start := bytes.Index(index, []byte("<head"))
	if start < 0 {
		return append(append([]byte{}, index...), meta...)
	}
	open := bytes.IndexByte(index[start:], '>')
	if open < 0 {
		return append(append([]byte{}, index...), meta...)
	}
	at := start + open + 1
	out := make([]byte, 0, len(index)+len(meta))
	out = append(out, index[:at]...)
	out = append(out, meta...)
	out = append(out, index[at:]...)
	return out
}

func etagMatches(header, etag string) bool {
	if header == "" || etag == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		token := strings.TrimSpace(part)
		token = strings.TrimPrefix(token, "W/")
		if token == "*" || token == etag {
			return true
		}
	}
	return false
}

var scriptRE = regexp.MustCompile(`(?is)<script\b([^>]*)>(.*?)</script>`)

// buildCSP builds the production Content-Security-Policy header. SvelteKit's static build emits one inline
// boot script; its exact bytes are hashed so script-src stays 'self' without 'unsafe-inline'. style-src
// allows inline styles because Svelte's style directives and KaTeX's spans set style attributes; img-src
// allows https: only so a remote image the person tapped Load on can load, one tap each (G13, D65, D66).
func buildCSP(index []byte) string {
	hashes := make([]string, 0, 1)
	seen := make(map[string]struct{}, 1)
	for _, m := range scriptRE.FindAllSubmatch(index, -1) {
		attrs := strings.ToLower(string(m[1]))
		if strings.Contains(attrs, "src=") || len(m[2]) == 0 {
			continue
		}
		sum := sha256.Sum256(m[2])
		hash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		if _, ok := seen[hash]; ok {
			continue
		}
		seen[hash] = struct{}{}
		hashes = append(hashes, hash)
	}
	scriptSrc := "script-src 'self'"
	if len(hashes) > 0 {
		scriptSrc += " " + strings.Join(hashes, " ")
	}
	directives := []string{
		"default-src 'self'",
		scriptSrc,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' blob: data: https:",
		"media-src 'self' blob:",
		"font-src 'self' data:",
		"connect-src 'self'",
		"frame-ancestors 'none'",
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'",
	}
	return strings.Join(directives, "; ")
}

// Run serves on addr until ctx is cancelled, then shuts down gracefully. It returns nil after a clean
// shutdown. The caller owns the listener address (127.0.0.1:8902 in the compose file).
func (s *Server) Run(ctx context.Context, addr string) error {
	srv := &http.Server{
		Addr:              addr,
		Handler:           s.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
			return
		}
		errCh <- nil
	}()
	s.log.Info("ink listening", "addr", addr, "version", s.version)

	select {
	case err := <-errCh:
		if err != nil {
			return err
		}
		return nil
	case <-ctx.Done():
		// WithoutCancel keeps the derived context (contextcheck-clean) while giving shutdown its own 5 s
		// budget after the parent was already cancelled.
		shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		// Shutdown returns nil when the server stopped cleanly; a timeout is a real error worth returning.
		if err := srv.Shutdown(shutdownCtx); err != nil {
			return err
		}
		return nil
	}
}
