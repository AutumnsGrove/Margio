package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/AutumnsGrove/ink/internal/store"
	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// Request size limits (docs/BUILD.md §6).
const (
	maxJSONBody    = 4 << 20
	maxPushBody    = 16 << 20
	maxBatchHashes = 100
	maxBatchBytes  = 8 << 20
)

type apiErrorBody struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// writeError writes the contract's error shape. message is always a short fixed phrase or a safe reason
// token — never note content, never a path (a path is a title).
func writeError(w http.ResponseWriter, status int, code, message string) {
	var body apiErrorBody
	body.Error.Code = code
	body.Error.Message = message
	writeJSON(w, status, body)
}

// writeStoreError maps a sync/store error to the contract's status and code. Internal errors never echo
// the underlying message.
func writeStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, sync.ErrInvalid):
		writeError(w, http.StatusBadRequest, "invalid", safeReason(err))
	case errors.Is(err, sync.ErrGap):
		writeError(w, http.StatusConflict, "gap", "mutation ids must be contiguous")
	case errors.Is(err, sync.ErrTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "request too large")
	case errors.Is(err, sync.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "not found")
	default:
		writeError(w, http.StatusInternalServerError, "internal", "internal error")
	}
}

// safeReason extracts the short reason token after "invalid: " from a validation error, so a client gets
// "not_utf8" or "kind" without any chance of a path or content leaking through.
func safeReason(err error) string {
	msg := err.Error()
	if _, after, ok := strings.Cut(msg, "invalid: "); ok {
		msg = after
	}
	msg = strings.TrimSpace(msg)
	if msg == "" || len(msg) > 64 || strings.ContainsAny(msg, "/\\\n\r") {
		return "invalid request"
	}
	return msg
}

func decodeJSON(w http.ResponseWriter, r *http.Request, limit int64, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "too_large", "request too large")
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid", "malformed JSON")
		return false
	}
	return true
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	st, err := s.data.Status(r.Context())
	if err != nil {
		writeStoreError(w, err)
		return
	}
	at, ok, hbErr := s.data.BackupHeartbeat()
	writeJSON(w, http.StatusOK, map[string]any{
		"version":        s.version,
		"notes":          st.Notes,
		"attachments":    st.Attachments,
		"head_seq":       st.HeadSeq,
		"schema_version": st.SchemaVersion,
		"backup_age":     backupAgeLabel(s.now(), at, ok, hbErr),
	})
}

// backupAgeLabel is the one-line backup heartbeat the Meridian tile carries: the age of the last
// successful nightly backup, or a plain word when there is no heartbeat yet or it cannot be read. It is
// derived from data/backups/heartbeat, the file the backup job writes after a run succeeds.
func backupAgeLabel(now, at time.Time, ok bool, err error) string {
	switch {
	case err != nil:
		return "unknown"
	case !ok:
		return "none yet"
	}
	age := now.Sub(at)
	if age < 0 {
		age = 0
	}
	switch {
	case age < time.Minute:
		return "just now"
	case age < time.Hour:
		return fmt.Sprintf("%dm ago", int(age/time.Minute))
	case age < store.BackupHeartbeatStale:
		return fmt.Sprintf("%dh ago", int(age/time.Hour))
	default:
		return fmt.Sprintf("%dd ago", int(age/(24*time.Hour)))
	}
}

// handleToday answers the logical day and the home-zone capture time (D42, D75). The settings live in
// _ink/settings.md and fall back to America/New_York at midnight when missing or malformed; the clock is
// the server's (injected in tests), never the device's.
func (s *Server) handleToday(w http.ResponseWriter, r *http.Request) {
	settings := vault.DailySettings{Timezone: vault.DefaultZone, DayStart: vault.DefaultDayStart}
	note, err := s.data.NoteByPath(r.Context(), vault.SettingsPath)
	switch {
	case err == nil:
		settings = vault.ParseDailySettings(note.Content)
	case errors.Is(err, sync.ErrNotFound):
		// No settings file yet: the defaults stand.
	default:
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, vault.ComputeToday(s.now(), settings))
}

func (s *Server) handleListNotes(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, ok := parseLimit(w, q.Get("limit"))
	if !ok {
		return
	}
	notes, next, err := s.data.ListNotes(r.Context(), q.Get("folder"), q.Get("tag"), q.Get("cursor"), limit)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	body := map[string]any{"notes": notes}
	if next != "" {
		body["next_cursor"] = next
	}
	writeJSON(w, http.StatusOK, body)
}

func parseLimit(w http.ResponseWriter, raw string) (int, bool) {
	if raw == "" {
		return 0, true
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		writeError(w, http.StatusBadRequest, "invalid", "limit must be a positive integer")
		return 0, false
	}
	return n, true
}

// notePath reads and validates the {path...} wildcard.
func notePath(w http.ResponseWriter, r *http.Request) (string, bool) {
	p := r.PathValue("path")
	if problem := vault.PathProblem(p, true); problem != "" {
		writeError(w, http.StatusBadRequest, "invalid", problem)
		return "", false
	}
	return p, true
}

func (s *Server) handleGetNote(w http.ResponseWriter, r *http.Request) {
	path, ok := notePath(w, r)
	if !ok {
		return
	}
	note, err := s.data.NoteByPath(r.Context(), path)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, note)
}

func (s *Server) handleVersions(w http.ResponseWriter, r *http.Request) {
	path, ok := notePath(w, r)
	if !ok {
		return
	}
	versions, err := s.data.Versions(r.Context(), path)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": versions})
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, ok := parseLimit(w, q.Get("limit"))
	if !ok {
		return
	}
	results, err := s.data.Search(r.Context(), q.Get("q"), q.Get("folder"), q.Get("tag"), limit)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

// handleRelated is GET /api/related?path=&limit= (S6b, D99): the live notes closest in meaning to the
// note at path, by max chunk cosine over the index `ink embed` built. An empty index, a note that was
// never embedded, or a note that changed since it was embedded is an empty list, never an error: there
// is simply nothing to relate it to yet.
func (s *Server) handleRelated(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, ok := parseLimit(w, q.Get("limit"))
	if !ok {
		return
	}
	path := q.Get("path")
	if problem := vault.PathProblem(path, true); problem != "" {
		writeError(w, http.StatusBadRequest, "invalid", problem)
		return
	}
	related, err := s.data.Related(r.Context(), path, limit)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"related": related})
}

func (s *Server) handleTags(w http.ResponseWriter, r *http.Request) {
	tags, err := s.data.Tags(r.Context())
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tags": tags})
}

func (s *Server) handleLinks(w http.ResponseWriter, r *http.Request) {
	path, ok := notePath(w, r)
	if !ok {
		return
	}
	outgoing, backlinks, err := s.data.Links(r.Context(), path)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"outgoing": outgoing, "backlinks": backlinks})
}

func (s *Server) handleLinkIndex(w http.ResponseWriter, r *http.Request) {
	notes, err := s.data.LinkIndex(r.Context())
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"notes": notes})
}

func (s *Server) handleGraph(w http.ResponseWriter, r *http.Request) {
	nodes, edges, err := s.data.Graph(r.Context())
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"nodes": nodes, "edges": edges})
}

func (s *Server) handleContent(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	if !sync.ValidHash(hash) {
		writeError(w, http.StatusBadRequest, "invalid", "hash")
		return
	}
	content, err := s.eng.Content(r.Context(), hash)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	// #nosec G705 -- content is a stored markdown body served as text/markdown (never HTML), with
	// X-Content-Type-Options: nosniff and the CSP header already set; the client renders it sanitised.
	_, _ = io.WriteString(w, content)
}

type batchRequest struct {
	Hashes []string `json:"hashes"`
}

type batchContent struct {
	Hash    string `json:"hash"`
	Content string `json:"content"`
}

func (s *Server) handleContentsBatch(w http.ResponseWriter, r *http.Request) {
	var req batchRequest
	if !decodeJSON(w, r, maxJSONBody, &req) {
		return
	}
	if len(req.Hashes) > maxBatchHashes {
		writeError(w, http.StatusBadRequest, "invalid", "at most 100 hashes per request")
		return
	}
	contents := []batchContent{}
	missing := []string{}
	total := 0
	for _, h := range req.Hashes {
		if !sync.ValidHash(h) {
			writeError(w, http.StatusBadRequest, "invalid", "hash")
			return
		}
		content, err := s.eng.Content(r.Context(), h)
		if err != nil {
			if errors.Is(err, sync.ErrNotFound) {
				missing = append(missing, h)
				continue
			}
			writeStoreError(w, err)
			return
		}
		// The response is capped: a request that would exceed the cap returns what fits, the rest in missing.
		if total+len(content) > maxBatchBytes {
			missing = append(missing, h)
			continue
		}
		total += len(content)
		contents = append(contents, batchContent{Hash: h, Content: content})
	}
	writeJSON(w, http.StatusOK, map[string]any{"contents": contents, "missing": missing})
}

func (s *Server) handleGetBlob(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	if !sync.ValidHash(hash) {
		writeError(w, http.StatusBadRequest, "invalid", "hash")
		return
	}
	blob, err := s.data.BlobByHash(r.Context(), hash)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	w.Header().Set("Content-Type", blob.MediaType)
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(blob.Data)
}

func (s *Server) handlePutBlob(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	if !sync.ValidHash(hash) {
		writeError(w, http.StatusBadRequest, "invalid", "hash")
		return
	}
	mediaType, _, _ := strings.Cut(r.Header.Get("Content-Type"), ";")
	mediaType = strings.ToLower(strings.TrimSpace(mediaType))
	if !sync.ValidMediaType(mediaType) {
		writeError(w, http.StatusBadRequest, "invalid", "media_type")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, sync.MaxBlobBytes+1)
	data, err := io.ReadAll(r.Body)
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "too_large", "blob too large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid", "could not read body")
		return
	}
	if len(data) > sync.MaxBlobBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "blob too large")
		return
	}
	sum := sha256.Sum256(data)
	if got := hex.EncodeToString(sum[:]); got != hash {
		writeError(w, http.StatusBadRequest, "invalid", "hash mismatch")
		return
	}
	blob, err := s.data.PutBlob(r.Context(), mediaType, data)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"hash": blob.Hash, "size": blob.Size, "media_type": blob.MediaType,
	})
}

func (s *Server) handleSyncSince(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var after int64
	if raw := q.Get("seq"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "invalid", "seq must be a non-negative integer")
			return
		}
		after = n
	}
	limit, ok := parseLimit(w, q.Get("limit"))
	if !ok {
		return
	}
	resp, err := s.eng.Since(r.Context(), after, limit)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleSyncSnapshot(w http.ResponseWriter, r *http.Request) {
	snap, err := s.eng.Snapshot(r.Context(), r.URL.Query().Get("device"))
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleSyncPush(w http.ResponseWriter, r *http.Request) {
	var req sync.PushRequest
	if !decodeJSON(w, r, maxPushBody, &req) {
		return
	}
	resp, err := s.eng.Push(r.Context(), req)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}
