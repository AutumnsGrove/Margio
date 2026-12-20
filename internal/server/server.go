// Package server holds the HTTP surface of Inky Letters: the health endpoint and the embedded shell now, the
// vault API and the sync engine later. A health response never touches a note, a database or a clock
// (docs/STANDARDS.md).
package server

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"strings"
	"time"
)

// Server is the HTTP service: the route table, the build string it reports on /healthz, and the embedded
// frontend it serves at /.
type Server struct {
	version string
	log     *slog.Logger
	static  fs.FS
	mux     *http.ServeMux
}

// New builds the route table for a given build version. log must be non-nil. static is the built frontend
// (webui.Dist in the real binary); nil or an FS with no index.html means the shell was never built, and /
// answers 404 until `make web` fills it.
func New(version string, log *slog.Logger, static fs.FS) *Server {
	s := &Server{version: version, log: log, static: static, mux: http.NewServeMux()}
	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
	s.mux.Handle("GET /", s.staticHandler())
	return s
}

// Handler returns the root HTTP handler, for tests and for Run.
func (s *Server) Handler() http.Handler { return s.mux }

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

// staticHandler serves the embedded frontend. A path that is not a file is a client-side route, so it gets
// the shell (index.html); a checkout before the first web build has no shell and answers 404.
func (s *Server) staticHandler() http.Handler {
	if s.static == nil {
		return http.NotFoundHandler()
	}
	files := http.FileServerFS(s.static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name != "" {
			if info, err := fs.Stat(s.static, name); err == nil && !info.IsDir() {
				files.ServeHTTP(w, r)
				return
			}
		}
		if _, err := fs.Stat(s.static, "index.html"); err != nil {
			http.NotFound(w, r)
			return
		}
		http.ServeFileFS(w, r, s.static, "index.html")
	})
}

// Run serves on addr until ctx is cancelled, then shuts down gracefully. It returns nil after a clean
// shutdown. The caller owns the listener address (127.0.0.1:8901 in the compose file).
func (s *Server) Run(ctx context.Context, addr string) error {
	srv := &http.Server{
		Addr:              addr,
		Handler:           s.mux,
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
