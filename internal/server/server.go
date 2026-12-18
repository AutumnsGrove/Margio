// Package server holds Margio's HTTP surface: the health endpoint now, the vault API and the embedded
// shell later. It never touches a note, a database or a clock in a health response (docs/STANDARDS.md).
package server

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"
)

// Server is the HTTP service: the route table and the build string it reports on /healthz.
type Server struct {
	version string
	log     *slog.Logger
	mux     *http.ServeMux
}

// New builds the route table for a given build version. log must be non-nil.
func New(version string, log *slog.Logger) *Server {
	s := &Server{version: version, log: log, mux: http.NewServeMux()}
	s.mux.HandleFunc("GET /healthz", s.handleHealthz)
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
	s.log.Info("margio listening", "addr", addr, "version", s.version)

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
