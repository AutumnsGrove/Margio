package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// The update mailbox (docs/UPDATE.md): the app never updates itself. It reads what the host-side watcher
// wrote into INK_UPDATE_DIR and asks for an update or a check by writing one small file. The watcher owns
// every other file; the app only ever writes `requested` (the word `latest`) and `check`.
const (
	updateFileHeartbeat = "heartbeat"
	updateFileRequested = "requested"
	updateFileCheck     = "check"
	updateFileAvailable = "available.json"
	updateFileResult    = "result"

	updateActionUpdate = "update"
	updateActionCheck  = "check"

	// The mailbox files are tiny JSON or a timestamp; anything bigger is refused, not read into memory.
	updateFileMaxBytes = 16 << 10
	updateBodyMaxBytes = 1 << 10

	updaterInstalled = "installed"
	updaterMissing   = "not_installed"
)

// updateState is the GET /api/update body: what the server-side updater reports, nothing more.
type updateState struct {
	Build     string          `json:"build"`
	Updater   string          `json:"updater"`
	Heartbeat string          `json:"heartbeat,omitempty"`
	Requested bool            `json:"requested"`
	Check     bool            `json:"check"`
	Available json.RawMessage `json:"available,omitempty"`
	Result    json.RawMessage `json:"result,omitempty"`
}

// readMailboxFile reads one fixed mailbox file, bounded. A missing or oversized file is not an error to
// the caller: it just means the watcher has not written it.
func (s *Server) readMailboxFile(name string) ([]byte, bool) {
	if s.updateDir == "" {
		return nil, false
	}
	info, err := os.Stat(filepath.Join(s.updateDir, name))
	if err != nil || info.IsDir() || info.Size() > updateFileMaxBytes {
		return nil, false
	}
	b, err := os.ReadFile(filepath.Join(s.updateDir, name)) //nolint:gosec // fixed name in the configured update dir
	if err != nil {
		return nil, false
	}
	return b, true
}

func (s *Server) mailboxHas(name string) bool {
	_, ok := s.readMailboxFile(name)
	return ok
}

func (s *Server) jsonMailboxFile(name string) json.RawMessage {
	b, ok := s.readMailboxFile(name)
	if !ok {
		return nil
	}
	trimmed := strings.TrimSpace(string(b))
	if !json.Valid([]byte(trimmed)) {
		return nil
	}
	return json.RawMessage(trimmed)
}

func (s *Server) updateInstalled() bool {
	b, ok := s.readMailboxFile(updateFileHeartbeat)
	return ok && strings.TrimSpace(string(b)) != ""
}

// handleUpdateGet reports the updater's state: the build running, whether the updater is installed (a
// heartbeat exists), whether a request is pending, and the last available/result files parsed as written.
func (s *Server) handleUpdateGet(w http.ResponseWriter, _ *http.Request) {
	state := updateState{
		Build:     s.version,
		Updater:   updaterMissing,
		Requested: s.mailboxHas(updateFileRequested),
		Check:     s.mailboxHas(updateFileCheck),
		Available: s.jsonMailboxFile(updateFileAvailable),
		Result:    s.jsonMailboxFile(updateFileResult),
	}
	if b, ok := s.readMailboxFile(updateFileHeartbeat); ok {
		if hb := strings.TrimSpace(string(b)); hb != "" {
			state.Updater = updaterInstalled
			state.Heartbeat = hb
		}
	}
	writeJSON(w, http.StatusOK, state)
}

// handleUpdatePost asks for an update (`latest`) or a check by writing the mailbox file the watcher reads.
// The app can never name an image: the only content it writes is `latest`.
func (s *Server) handleUpdatePost(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Action string `json:"action"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, updateBodyMaxBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil || dec.Decode(&struct{}{}) != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid", "body must be a JSON object with an action")
		return
	}
	var name, content string
	switch req.Action {
	case updateActionUpdate:
		name, content = updateFileRequested, "latest\n"
	case updateActionCheck:
		name, content = updateFileCheck, "check\n"
	default:
		writeError(w, http.StatusBadRequest, "invalid", "action must be update or check")
		return
	}
	if !s.updateInstalled() {
		writeError(w, http.StatusConflict, "conflict", "the updater is not installed")
		return
	}
	if err := s.writeMailboxFile(name, content); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeError(w, http.StatusConflict, "conflict", "the updater is not installed")
			return
		}
		writeError(w, http.StatusInternalServerError, "internal", "could not write the update request")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"requested": req.Action})
}

// writeMailboxFile writes one mailbox file atomically (temp + rename in the same directory), the way the
// watcher does, so the reader never sees half a file.
func (s *Server) writeMailboxFile(name, content string) error {
	dir := s.updateDir
	if dir == "" {
		return os.ErrNotExist
	}
	if _, err := os.Stat(dir); err != nil {
		return os.ErrNotExist
	}
	tmp, err := os.CreateTemp(dir, ".ink-request-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.WriteString(content); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, filepath.Join(dir, name)); err != nil {
		return err
	}
	cleanup = false
	return nil
}
