// Package vault is the vault directory and everything that reads or writes it: the path rules (D62),
// atomic file IO, the markdown parser that feeds the index, and the filesystem watcher that turns outside
// edits into `fs` versions (D8). It is a leaf package: it imports no store, sync or HTTP code, so the store
// can import it for path rules and parsing while the watcher reaches the store through a callback.
package vault

import (
	"strings"
	"unicode/utf8"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// MaxPathBytes is the vault path limit (docs/BUILD.md §6).
const MaxPathBytes = 512

var foldCaser = cases.Fold()

// Normalize returns p in Unicode NFC (D62): every path is normalised on the way in, so macOS's NFD names
// and a client's NFC names are the same path.
func Normalize(p string) string { return norm.NFC.String(p) }

// Fold returns the case-folded form of an already-normalised path: the key two paths must not share (D62,
// the files.path_fold column).
func Fold(p string) string { return foldCaser.String(p) }

// PathProblem names what is wrong with a vault-relative path, or returns "" when it is valid. The rules
// are docs/BUILD.md §3 and D62: UTF-8, NFC, '/'-separated, at most 512 bytes, no leading or trailing slash,
// no empty, '.' or '..' segment, no backslash or NUL; a note path ends in ".md" and keeps a name before the
// extension. Case-fold collisions are a store question (another file may already hold the fold) and are not
// here.
func PathProblem(p string, note bool) string {
	if problem := NameProblem(p, note); problem != "" {
		return problem
	}
	if p != Normalize(p) {
		return "not_nfc"
	}
	return ""
}

// NameProblem is PathProblem without the NFC requirement: the rules a name as the filesystem wrote it must
// pass before the caller normalises it. The fs watcher and reindex accept a name in whatever normalisation
// the disk gave it (macOS and Linux disagree) and normalise it to NFC themselves (D62).
func NameProblem(p string, note bool) string {
	switch {
	case p == "":
		return "empty"
	case len(p) > MaxPathBytes:
		return "too_long"
	case !utf8.ValidString(p):
		return "not_utf8"
	case strings.ContainsRune(p, 0):
		return "nul"
	case strings.ContainsRune(p, '\\'):
		return "backslash"
	case strings.HasPrefix(p, "/") || strings.HasSuffix(p, "/"):
		return "slash"
	case strings.Contains(p, "//"):
		return "empty_segment"
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "." || seg == ".." {
			return "dot_segment"
		}
	}
	if note {
		if !strings.HasSuffix(p, ".md") {
			return "not_markdown"
		}
		if strings.HasSuffix(p, "/.md") || p == ".md" {
			return "empty_name"
		}
	}
	return ""
}

// Title is a note's display title: its filename without the ".md" suffix. The mockup uses the filename and
// G22 (the title rule) is settled at S4; until then this is the one definition the index and the API share.
func Title(p string) string {
	base := p
	if i := strings.LastIndex(p, "/"); i >= 0 {
		base = p[i+1:]
	}
	return strings.TrimSuffix(base, ".md")
}

// Folder is the note's folder: the path without its last segment, "" for a root note.
func Folder(p string) string {
	if i := strings.LastIndex(p, "/"); i >= 0 {
		return p[:i]
	}
	return ""
}
