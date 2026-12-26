package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/AutumnsGrove/ink/internal/sync"
)

// maxResponseBytes bounds one server response the agent will read into memory. The server caps snapshot
// and contents/batch responses at 8 MiB; the margin covers JSON overhead and a full push batch.
const maxResponseBytes = 64 << 20

// APIError is an HTTP error response from the ink server, keeping the contract's error code
// (docs/BUILD.md §4) so callers can tell a mutation-id gap from a transport failure.
type APIError struct {
	Status  int
	Code    string
	Message string
}

// Error renders the code and status without any note content (the server never puts content in errors).
func (e *APIError) Error() string {
	if e.Message != "" {
		return fmt.Sprintf("ink server: %s (%d): %s", e.Code, e.Status, e.Message)
	}
	return fmt.Sprintf("ink server: %s (%d)", e.Code, e.Status)
}

// Transport is the agent's network half: the sync contract endpoints from docs/BUILD.md §4.
type Transport struct {
	baseURL string
	origin  string
	http    *http.Client
}

// NewTransport builds a client for baseURL. A nil httpClient gets a 60 s timeout. Requests go through
// tailscale serve, which adds the operator's Tailscale-User-Login header on the tailnet.
func NewTransport(baseURL string, httpClient *http.Client) *Transport {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 60 * time.Second}
	}
	base := strings.TrimRight(baseURL, "/")
	origin := base
	if u, err := url.Parse(base); err == nil && u.Scheme != "" && u.Host != "" {
		origin = strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
	}
	return &Transport{baseURL: base, origin: origin, http: httpClient}
}

func (t *Transport) call(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, t.baseURL+path, reader)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet {
		// State-changing requests need a matching Origin behind the server's CSRF guard; the browser sends
		// it automatically, Go does not. The mirror only talks to its configured server URL.
		req.Header.Set("Origin", t.origin)
	}
	resp, err := t.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("reach ink server: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var shape struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		apiErr := &APIError{Status: resp.StatusCode, Code: fmt.Sprintf("http_%d", resp.StatusCode)}
		if json.Unmarshal(data, &shape) == nil {
			if shape.Error.Code != "" {
				apiErr.Code = shape.Error.Code
			}
			apiErr.Message = shape.Error.Message
		}
		return nil, apiErr
	}
	return data, nil
}

func (t *Transport) getJSON(ctx context.Context, path string, out any) error {
	data, err := t.call(ctx, http.MethodGet, path, nil)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

func (t *Transport) postJSON(ctx context.Context, path string, in, out any) error {
	body, err := json.Marshal(in)
	if err != nil {
		return fmt.Errorf("encode request: %w", err)
	}
	data, err := t.call(ctx, http.MethodPost, path, body)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

// Since pulls log entries after the cursor.
func (t *Transport) Since(ctx context.Context, after int64, limit int) (sync.SinceResponse, error) {
	var out sync.SinceResponse
	path := fmt.Sprintf("/api/sync/since?seq=%d&limit=%d", after, limit)
	err := t.getJSON(ctx, path, &out)
	return out, err
}

// Snapshot fetches the full live state for the device.
func (t *Transport) Snapshot(ctx context.Context, device string) (sync.Snapshot, error) {
	var out sync.Snapshot
	path := "/api/sync/snapshot?device=" + url.QueryEscape(device)
	err := t.getJSON(ctx, path, &out)
	return out, err
}

// Push sends one outbox batch.
func (t *Transport) Push(ctx context.Context, req sync.PushRequest) (sync.PushResponse, error) {
	var out sync.PushResponse
	err := t.postJSON(ctx, "/api/sync/push", req, &out)
	return out, err
}

type batchContent struct {
	Hash    string `json:"hash"`
	Content string `json:"content"`
}

type batchResponse struct {
	Contents []batchContent `json:"contents"`
	Missing  []string       `json:"missing"`
}

// ContentsBatch fetches up to 100 note bodies by hash in one response.
func (t *Transport) ContentsBatch(ctx context.Context, hashes []string) (batchResponse, error) {
	var out batchResponse
	req := struct {
		Hashes []string `json:"hashes"`
	}{Hashes: hashes}
	err := t.postJSON(ctx, "/api/contents/batch", req, &out)
	return out, err
}

// Content fetches one note body by hash. Bodies are UTF-8 markdown, not JSON.
func (t *Transport) Content(ctx context.Context, hash string) (string, error) {
	data, err := t.call(ctx, http.MethodGet, "/api/contents/"+url.PathEscape(hash), nil)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func isAPICode(err error, code string) bool {
	var apiErr *APIError
	return errors.As(err, &apiErr) && apiErr.Code == code
}
