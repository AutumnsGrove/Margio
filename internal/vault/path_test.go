package vault

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestNormalizeIsNFC(t *testing.T) {
	// "e" + combining acute (NFD) becomes the precomposed é (NFC).
	nfd := "Cafe\u0301.md"
	got := Normalize(nfd)
	if got != "Caf\u00e9.md" {
		t.Fatalf("Normalize(%q) = %q, want %q", nfd, got, "Caf\u00e9.md")
	}
	if !utf8.ValidString(got) {
		t.Fatalf("Normalize produced invalid UTF-8: %q", got)
	}
	// Already NFC is unchanged, and normalising twice is the same as once.
	if again := Normalize(got); again != got {
		t.Fatalf("Normalize is not idempotent: %q -> %q", got, again)
	}
}

func TestFoldFoldsCase(t *testing.T) {
	if got, want := Fold("Projects/Sync.MD"), "projects/sync.md"; got != want {
		t.Fatalf("Fold = %q, want %q", got, want)
	}
	if Fold("a.md") != Fold("A.md") {
		t.Fatal("Fold does not treat a.md and A.md as the same key")
	}
	// A Kelvin sign K (U+212A) case-folds to "k".
	if Fold("\u212aey.md") != Fold("Key.md") {
		t.Fatal("Fold does not use Unicode case folding")
	}
}

func TestPathProblemHappy(t *testing.T) {
	for _, p := range []string{
		"ideas.md",
		"Journal/2026/2026-12-18.md",
		"projects/ink/sync.md",
		"a b/c.md",
		"attachments/2026/12/shot.png",
	} {
		if got := PathProblem(p, strings.HasSuffix(p, ".md")); got != "" {
			t.Errorf("PathProblem(%q) = %q, want valid", p, got)
		}
	}
}

func TestPathProblemBad(t *testing.T) {
	cases := []struct {
		path string
		note bool
		want string
	}{
		{"", true, "empty"},
		{"/ideas.md", true, "slash"},
		{"ideas.md/", true, "slash"},
		{"a//b.md", true, "empty_segment"},
		{"../escape.md", true, "dot_segment"},
		{"a/./b.md", true, "dot_segment"},
		{`a\b.md`, true, "backslash"},
		{"a\x00b.md", true, "nul"},
		{"notes.txt", true, "not_markdown"},
		{".md", true, "empty_name"},
		{"a/.md", true, "empty_name"},
		{"Cafe\u0301.md", true, "not_nfc"},
		{strings.Repeat("a", 510) + ".md", true, "too_long"},
		{string([]byte{0xff, 0xfe}) + ".md", true, "not_utf8"},
	}
	for _, c := range cases {
		if got := PathProblem(c.path, c.note); got != c.want {
			t.Errorf("PathProblem(%q, %v) = %q, want %q", c.path, c.note, got, c.want)
		}
	}
}

func TestPathProblemAttachmentAllowsAnyExtension(t *testing.T) {
	if got := PathProblem("attachments/shot.png", false); got != "" {
		t.Errorf("attachment path refused: %q", got)
	}
	if got := PathProblem("attachments/notes.md", false); got != "" {
		t.Errorf("attachment path with .md refused: %q", got)
	}
}

func TestTitle(t *testing.T) {
	cases := map[string]string{
		"ideas.md":                    "ideas",
		"Journal/2026/2026-12-18.md":  "2026-12-18",
		"projects/ink/sync.md":        "sync",
		"deep/a/b/c.md":               "c",
		"weird.name.md":               "weird.name",
	}
	for path, want := range cases {
		if got := Title(path); got != want {
			t.Errorf("Title(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestFolder(t *testing.T) {
	cases := map[string]string{
		"ideas.md":            "",
		"Journal/2026/a.md":   "Journal/2026",
		"projects/ink/sync.md": "projects/ink",
	}
	for path, want := range cases {
		if got := Folder(path); got != want {
			t.Errorf("Folder(%q) = %q, want %q", path, got, want)
		}
	}
}

// FuzzPathProblem is the D62/G16 fuzz target: no input panics, and anything accepted satisfies every
// structural rule the store and the filesystem rely on.
func FuzzPathProblem(f *testing.F) {
	seeds := []string{
		"ideas.md",
		"Journal/2026/2026-12-18.md",
		"../etc/passwd",
		"/abs.md",
		"a\\b.md",
		"a\x00b.md",
		"Cafe\u0301.md",
		"Caf\u00e9.md",
		strings.Repeat("a", 600) + ".md",
		".md",
		"a//b.md",
		"attachments/shot.png",
		"\u212aey.md",
		"a/./b.md",
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, p string) {
		for _, note := range []bool{true, false} {
			problem := PathProblem(p, note)
			if problem != "" {
				continue
			}
			// Accepted: every rule must hold.
			if !utf8.ValidString(p) {
				t.Fatalf("accepted invalid UTF-8: %q", p)
			}
			if len(p) > MaxPathBytes {
				t.Fatalf("accepted overlong path: %d bytes", len(p))
			}
			if p != Normalize(p) {
				t.Fatalf("accepted non-NFC path: %q", p)
			}
			if strings.HasPrefix(p, "/") || strings.HasSuffix(p, "/") || strings.Contains(p, "//") {
				t.Fatalf("accepted bad slashes: %q", p)
			}
			if strings.ContainsAny(p, "\\\x00") {
				t.Fatalf("accepted backslash or NUL: %q", p)
			}
			for _, seg := range strings.Split(p, "/") {
				if seg == "" || seg == "." || seg == ".." {
					t.Fatalf("accepted bad segment %q in %q", seg, p)
				}
			}
			if note && !strings.HasSuffix(p, ".md") {
				t.Fatalf("accepted note path without .md: %q", p)
			}
			if Fold(p) == "" {
				t.Fatalf("empty fold for accepted path %q", p)
			}
		}
	})
}
