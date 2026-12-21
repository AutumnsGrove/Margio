package vault

import "testing"

func TestResolveBasenameRanking(t *testing.T) {
	live := []string{"notes/Idea.md", "Idea.md", "other/Idea.md", "notes/A.md"}
	cases := []struct {
		src, raw, want string
	}{
		// exact root path beats a folder match.
		{"notes/A.md", "Idea", "Idea.md"},
		{"other/A.md", "Idea", "Idea.md"},
		{"other/A.md", "idea.md", "Idea.md"},
		// missing and path-qualified targets are not resolved here.
		{"notes/A.md", "Nope", ""},
		{"notes/A.md", "notes/Idea", ""},
		{"notes/A.md", "  ", ""},
	}
	for _, c := range cases {
		if got := ResolveBasename(c.src, c.raw, live); got != c.want {
			t.Errorf("ResolveBasename(%q, %q) = %q, want %q", c.src, c.raw, got, c.want)
		}
	}

	// Without an exact root match, the same folder wins next.
	folder := []string{"notes/Idea.md", "other/Idea.md", "a/A.md"}
	if got := ResolveBasename("other/A.md", "Idea", folder); got != "other/Idea.md" {
		t.Errorf("same folder should win: got %q", got)
	}
	// Then the shortest path, then lexicographic order.
	length := []string{"longer/Idea.md", "b/x/Idea.md", "b/a/Idea.md"}
	if got := ResolveBasename("elsewhere/A.md", "Idea", length); got != "longer/Idea.md" {
		t.Errorf("shortest should win: got %q", got)
	}
}
