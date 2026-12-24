package vault

import (
	"strings"
	"testing"
)

func TestRewriteWikilinksTargetForms(t *testing.T) {
	in := strings.Join([]string{
		"[[Old]] and [[Old|the old one]] and [[Old#Heading]] and [[Old#Heading|shown]].",
		"An embed ![[Old]] and a block ref [[Old^abc]].",
		"Case folds: [[old]] and [[OLD.md]] here.",
		"Not ours: [[Newer]], [[Oldest]], [[folder/Old]], [[Other]].",
		"Path link [[folder/Old|still a path]] is left alone.",
	}, "\n")
	want := strings.Join([]string{
		"[[New]] and [[New|the old one]] and [[New#Heading]] and [[New#Heading|shown]].",
		"An embed ![[New]] and a block ref [[New^abc]].",
		"Case folds: [[New]] and [[New.md]] here.",
		"Not ours: [[Newer]], [[Oldest]], [[folder/Old]], [[Other]].",
		"Path link [[folder/Old|still a path]] is left alone.",
	}, "\n")
	if got := RewriteWikilinks(in, "Old", "New"); got != want {
		t.Fatalf("RewriteWikilinks =\n%s\nwant\n%s", got, want)
	}
}

func TestRewriteWikilinksPreservesWhitespaceAndBytes(t *testing.T) {
	in := "Before  \r\n[[  Old  |shown]]\r\nAfter [[Old]] tail"
	want := "Before  \r\n[[  New  |shown]]\r\nAfter [[New]] tail"
	if got := RewriteWikilinks(in, "Old", "New"); got != want {
		t.Fatalf("CRLF rewrite = %q, want %q", got, want)
	}
}

func TestRewriteWikilinksSkipsCodeAndFrontmatter(t *testing.T) {
	in := strings.Join([]string{
		"---",
		"title: Old",
		"alias: [[Old]]",
		"---",
		"Body [[Old]] and `[[Old]]` inline.",
		"```md",
		"[[Old]]",
		"```",
		"~~~",
		"[[Old]]",
		"~~~",
		"After [[Old]].",
	}, "\n") + "\n"
	want := strings.Join([]string{
		"---",
		"title: Old",
		"alias: [[Old]]",
		"---",
		"Body [[New]] and `[[Old]]` inline.",
		"```md",
		"[[Old]]",
		"```",
		"~~~",
		"[[Old]]",
		"~~~",
		"After [[New]].",
	}, "\n") + "\n"
	if got := RewriteWikilinks(in, "Old", "New"); got != want {
		t.Fatalf("code/frontmatter rewrite =\n%s\nwant\n%s", got, want)
	}
}

func TestRewriteWikilinksNoChangeIsIdentity(t *testing.T) {
	cases := []string{
		"",
		"plain text",
		"[[Oldest]] and [[Folder/Old]]",
		"unclosed [[Old",
	}
	for _, in := range cases {
		if got := RewriteWikilinks(in, "Old", "New"); got != in {
			t.Errorf("RewriteWikilinks(%q) = %q, want unchanged", in, got)
		}
	}
	if got := RewriteWikilinks("[[Old]]", "Old", "Old"); got != "[[Old]]" {
		t.Errorf("same title changed content: %q", got)
	}
	// An unclosed frontmatter block is body text (BUILD §3), so its links rewrite like any other.
	if got := RewriteWikilinks("---\n[[Old]]\n", "Old", "New"); got != "---\n[[New]]\n" {
		t.Errorf("unclosed frontmatter rewrite = %q", got)
	}
}

func TestRewriteWikilinksFineAfterFrontmatter(t *testing.T) {
	in := "---\r\ntitle: x\r\n---\r\n[[Old]]\r\n"
	want := "---\r\ntitle: x\r\n---\r\n[[New]]\r\n"
	if got := RewriteWikilinks(in, "Old", "New"); got != want {
		t.Fatalf("CRLF frontmatter rewrite = %q, want %q", got, want)
	}
}

func FuzzRewriteWikilinks(f *testing.F) {
	seeds := []string{
		"[[Old]]",
		"[[Old|alias]] [[Old#h]] ![[Old]]",
		"`[[Old]]` [[Old]]",
		"```\n[[Old]]\n```\n[[Old]]",
		"---\nt: [[Old]]\n---\n[[Old]]\r\n",
		"[[  Old  ]] [[Old.md]] [[Other/Old]]",
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, content string) {
		once := RewriteWikilinks(content, "Old", "New")
		if again := RewriteWikilinks(once, "Old", "New"); again != once {
			t.Fatalf("not idempotent:\n%q\n->%q\n->%q", content, once, again)
		}
		if RewriteWikilinks(content, "Old", "Old") != content {
			t.Fatalf("same-title rewrite changed %q", content)
		}
		if !strings.Contains(strings.ToLower(content), "old") && once != content {
			t.Fatalf("rewrote content with no Old: %q -> %q", content, once)
		}
	})
}

func TestRewriteMovedLinksPathQualifiedAndMarkdown(t *testing.T) {
	pre := NewLinkResolver([]FileTarget{
		{Path: "Projects/Old note.md", Kind: "note", Aliases: []string{"Calm"}},
		{Path: "Notes/A.md", Kind: "note"},
		{Path: "Notes/Other.md", Kind: "note"},
	})
	post := NewLinkResolver([]FileTarget{
		{Path: "Archive/New note.md", Kind: "note", Aliases: []string{"Calm"}},
		{Path: "Notes/A.md", Kind: "note"},
		{Path: "Notes/Other.md", Kind: "note"},
	})
	in := strings.Join([]string{
		"[[Projects/Old note]] and [[Projects/Old note|shown]] and [[Projects/Old note#H|h]].\n",
		"Embed ![[Projects/Old note|300]] and alias [[Calm]] stays.\n",
		"Markdown [text](Projects/Old%20note.md \"title\") and [spaced](<Projects/Old note.md>).\n",
		"Code `[[Projects/Old note]]` and [web](https://example.com/Projects/Old%20note.md).\n",
		"```\n[[Projects/Old note]]\n```\n",
	}, "")
	want := strings.Join([]string{
		"[[Archive/New note]] and [[Archive/New note|shown]] and [[Archive/New note#H|h]].\n",
		"Embed ![[Archive/New note|300]] and alias [[Calm]] stays.\n",
		"Markdown [text](Archive/New%20note.md \"title\") and [spaced](<Archive/New note.md>).\n",
		"Code `[[Projects/Old note]]` and [web](https://example.com/Projects/Old%20note.md).\n",
		"```\n[[Projects/Old note]]\n```\n",
	}, "")
	if got := RewriteMovedLinks(in, "Notes/A.md", "Projects/Old note.md", "Archive/New note.md", pre, post); got != want {
		t.Fatalf("RewriteMovedLinks =\n%s\nwant\n%s", got, want)
	}
}

func TestRewriteMovedLinksNeverRetargets(t *testing.T) {
	pre := NewLinkResolver([]FileTarget{
		{Path: "a/Old.md", Kind: "note"},
		{Path: "b/New.md", Kind: "note"},
		{Path: "b/Note.md", Kind: "note"},
	})
	post := NewLinkResolver([]FileTarget{
		{Path: "a/New.md", Kind: "note"},
		{Path: "b/New.md", Kind: "note"},
		{Path: "b/Note.md", Kind: "note"},
	})
	// From b/, [[New]] prefers b/New.md, so the link is left as written (dangling) rather than retargeted.
	in := "See [[Old]].\n"
	if got := RewriteMovedLinks(in, "b/Note.md", "a/Old.md", "a/New.md", pre, post); got != in {
		t.Fatalf("retargeting rewrite = %q, want unchanged", got)
	}
	// From a/, [[New]] resolves to the moved note and is rewritten.
	pre2 := NewLinkResolver([]FileTarget{
		{Path: "a/Old.md", Kind: "note"},
		{Path: "a/Other.md", Kind: "note"},
	})
	post2 := NewLinkResolver([]FileTarget{
		{Path: "a/New.md", Kind: "note"},
		{Path: "a/Other.md", Kind: "note"},
	})
	if got := RewriteMovedLinks(in, "a/Other.md", "a/Old.md", "a/New.md", pre2, post2); got != "See [[New]].\n" {
		t.Fatalf("safe rewrite = %q", got)
	}
}
