package vault

import (
	"slices"
	"strings"
	"testing"
)

func TestParseFrontmatterAndBody(t *testing.T) {
	content := "---\ntitle: Ideas\ntags: [writing, ideas]\n---\n\n# Ideas\n\nBody text with a [[link]].\n"
	got := Parse(content)
	if got.Body != "\n# Ideas\n\nBody text with a [[link]].\n" {
		t.Fatalf("Body = %q", got.Body)
	}
	if !slices.Contains(got.Tags, "writing") || !slices.Contains(got.Tags, "ideas") {
		t.Fatalf("frontmatter tags missing: %v", got.Tags)
	}
	if len(got.Links) != 1 || got.Links[0].DstRaw != "link" || got.Links[0].Kind != KindWikilink {
		t.Fatalf("Links = %v", got.Links)
	}
}

func TestParseFrontmatterBlockList(t *testing.T) {
	content := "---\ntags:\n  - one\n  - two/three\n---\nbody\n"
	got := Parse(content)
	if !slices.Contains(got.Tags, "one") || !slices.Contains(got.Tags, "two/three") {
		t.Fatalf("block tags missing: %v", got.Tags)
	}
}

func TestParseMalformedFrontmatterIsText(t *testing.T) {
	content := "---\ntitle: broken\nno closing fence\n[[inside]]\n"
	got := Parse(content)
	if got.Body != content {
		t.Fatalf("malformed frontmatter should stay in the body, got %q", got.Body)
	}
	if len(got.Links) != 1 {
		t.Fatalf("links in malformed frontmatter text should still parse: %v", got.Links)
	}
}

func TestParseLinksAndEmbeds(t *testing.T) {
	content := strings.Join([]string{
		"See [[Sync Engine]], [[projects/ink/sync|the sync doc]], and [[Note#Heading]].",
		"An embed ![[image.png|300]] and a block ref [[Note^abc123]].",
		"A markdown link [text](projects/ink/sync.md) and [web](https://example.com) and [anchor](#here).",
		"A [titled](notes/a.md \"A title\").",
	}, "\n")
	got := Parse(content)
	want := []Link{
		{DstRaw: "Sync Engine", Kind: KindWikilink},
		{DstRaw: "projects/ink/sync", Kind: KindWikilink},
		{DstRaw: "Note", Kind: KindWikilink},
		{DstRaw: "image.png", Kind: KindEmbed},
		{DstRaw: "projects/ink/sync.md", Kind: KindMDLink},
		{DstRaw: "notes/a.md", Kind: KindMDLink},
	}
	if !slices.Equal(got.Links, want) {
		t.Fatalf("Links =\n%v\nwant\n%v", got.Links, want)
	}
}

func TestParseLinksInCodeAreIgnored(t *testing.T) {
	content := strings.Join([]string{
		"```",
		"[[not a link]] #notatag",
		"```",
		"Inline `[[also not]] #nope` code.",
		"~~~md",
		"[[fence two]]",
		"~~~",
		"Real [[link]] and #realtag.",
	}, "\n")
	got := Parse(content)
	if len(got.Links) != 1 || got.Links[0].DstRaw != "link" {
		t.Fatalf("Links = %v, want only the real one", got.Links)
	}
	if !slices.Equal(got.Tags, []string{"realtag"}) {
		t.Fatalf("Tags = %v, want only realtag", got.Tags)
	}
}

func TestParseTags(t *testing.T) {
	content := "A #tag, a #nested/tag, a #with-dash and #UPPER. Not a tag: email@example.com, a#b, #123, http://x/#frag\n"
	got := Parse(content)
	for _, want := range []string{"tag", "nested/tag", "with-dash", "upper"} {
		if !slices.Contains(got.Tags, want) {
			t.Errorf("missing tag %q in %v", want, got.Tags)
		}
	}
	for _, bad := range []string{"123", "frag", "b"} {
		if slices.Contains(got.Tags, bad) {
			t.Errorf("unexpected tag %q in %v", bad, got.Tags)
		}
	}
}

func TestParseDeduplicates(t *testing.T) {
	got := Parse("[[a]] [[a]] #t #t")
	if len(got.Links) != 1 || len(got.Tags) != 1 {
		t.Fatalf("duplicates kept: %v %v", got.Links, got.Tags)
	}
}

func TestParseEmpty(t *testing.T) {
	got := Parse("")
	if got.Body != "" || len(got.Links) != 0 || len(got.Tags) != 0 {
		t.Fatalf("Parse(\"\") = %+v", got)
	}
}

// FuzzParse is the markdown parser fuzz target: never panics, links and tags are always well formed, and
// parsing is deterministic.
func FuzzParse(f *testing.F) {
	seeds := []string{
		"",
		"# Heading\n\n[[Note]] #tag\n",
		"---\ntags: [a, b]\n---\nbody [[x]]\n",
		"```\n[[code]]\n```\n",
		"![[image.png|300]] [a](b.md) `code` #nested/tag",
		"---\nunclosed",
		"[[\n]]",
		"[text](<a b.md>)",
		"#",
		"##not",
		strings.Repeat("#", 1000),
		strings.Repeat("[[", 500),
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, content string) {
		got := Parse(content)
		again := Parse(content)
		if got.Body != again.Body || !slices.Equal(got.Links, again.Links) || !slices.Equal(got.Tags, again.Tags) {
			t.Fatal("Parse is not deterministic")
		}
		for _, l := range got.Links {
			if l.DstRaw == "" {
				t.Fatalf("empty link target in %q", content)
			}
			if l.Kind != KindWikilink && l.Kind != KindEmbed && l.Kind != KindMDLink {
				t.Fatalf("unknown link kind %q", l.Kind)
			}
			if strings.ContainsAny(l.DstRaw, "\n\r") {
				t.Fatalf("link target has a newline: %q", l.DstRaw)
			}
		}
		for _, tag := range got.Tags {
			if tag == "" || tag != strings.ToLower(tag) {
				t.Fatalf("tag %q is empty or not lowercase", tag)
			}
		}
	})
}
