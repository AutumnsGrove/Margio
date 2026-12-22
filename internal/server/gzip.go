package server

import (
	"compress/gzip"
	"net/http"
	"strconv"
	"strings"
)

// gzip responses (D44, D79): compressible responses the server generated or stamps — JSON, markdown note
// bodies, the stamped shell and build assets — go out gzipped when the client accepts it. Blobs are raw
// images and never compressed, and /healthz stays exactly its two-field contract with nothing added.
//
// The compressed bytes are produced on the fly from Go's standard library; the ETag stays the hash of the
// identity bytes, so a conditional request still matches whichever encoding was served.

// gzipResponseWriter defers the status line until the first write so it can see the content type, then
// either wraps the body in a gzip writer or passes it straight through.
type gzipResponseWriter struct {
	w          http.ResponseWriter
	req        *http.Request
	status     int
	wroteHead  bool
	decided    bool
	compressed bool
	gz         *gzip.Writer
}

func newGzipWriter(w http.ResponseWriter, r *http.Request) *gzipResponseWriter {
	return &gzipResponseWriter{w: w, req: r, status: http.StatusOK}
}

// skipGzip is true for paths that are never compressed: `/healthz` is exempt from every header change,
// and `/api/blobs/` serves already-compressed image bytes.
func skipGzip(path string) bool {
	return path == "/healthz" || strings.HasPrefix(path, "/api/blobs/")
}

func (g *gzipResponseWriter) Header() http.Header { return g.w.Header() }

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHead {
		return
	}
	g.wroteHead = true
	g.status = code
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHead {
		g.wroteHead = true
		g.status = http.StatusOK
	}
	if !g.decided {
		g.decide(p)
	}
	if g.compressed {
		return g.gz.Write(p)
	}
	return g.w.Write(p)
}

func (g *gzipResponseWriter) decide(first []byte) {
	g.decided = true
	if g.status != http.StatusOK || g.req.Method == http.MethodHead || skipGzip(g.req.URL.Path) {
		g.w.WriteHeader(g.status)
		return
	}
	if g.w.Header().Get("Content-Encoding") != "" {
		g.w.WriteHeader(g.status)
		return
	}
	ct := g.w.Header().Get("Content-Type")
	if ct == "" {
		ct = http.DetectContentType(first)
		g.w.Header().Set("Content-Type", ct)
	}
	if !compressible(ct) {
		g.w.WriteHeader(g.status)
		return
	}
	// A compressible resource varies by encoding even when this client did not ask for gzip.
	g.w.Header().Add("Vary", "Accept-Encoding")
	if !acceptsGzip(g.req.Header.Get("Accept-Encoding")) {
		g.w.WriteHeader(g.status)
		return
	}
	g.w.Header().Set("Content-Encoding", "gzip")
	g.w.Header().Del("Content-Length")
	g.compressed = true
	g.gz = gzip.NewWriter(g.w)
	g.w.WriteHeader(g.status)
}

func (g *gzipResponseWriter) Close() {
	if !g.decided {
		g.decide(nil)
	}
	if g.gz != nil {
		_ = g.gz.Close()
	}
}

// compressible reports whether a content type is text-like enough that gzip is worth it.
func compressible(contentType string) bool {
	ct := strings.ToLower(strings.TrimSpace(strings.SplitN(contentType, ";", 2)[0]))
	switch {
	case strings.HasPrefix(ct, "text/"):
		return true
	case ct == "application/json", ct == "application/manifest+json", ct == "application/javascript",
		ct == "application/xml", ct == "image/svg+xml":
		return true
	default:
		return false
	}
}

// acceptsGzip parses Accept-Encoding and honours an explicit `q=0`. A missing or `*`-only header does not
// enable gzip unless it names the token (RFC 9110's `*` case is left off: browsers always name gzip).
func acceptsGzip(header string) bool {
	for _, part := range strings.Split(header, ",") {
		token := strings.TrimSpace(part)
		if token == "" {
			continue
		}
		name, params, _ := strings.Cut(token, ";")
		if !strings.EqualFold(strings.TrimSpace(name), "gzip") {
			continue
		}
		q := 1.0
		for _, param := range strings.Split(params, ";") {
			k, v, ok := strings.Cut(strings.TrimSpace(param), "=")
			if ok && strings.EqualFold(strings.TrimSpace(k), "q") {
				if f, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil {
					q = f
				}
			}
		}
		return q > 0
	}
	return false
}
