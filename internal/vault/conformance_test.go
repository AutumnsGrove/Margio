package vault

import (
	"encoding/json"
	"os"
	"slices"
	"testing"
)

type conformanceFixture struct {
	Parse []struct {
		Name    string `json:"name"`
		Content string `json:"content"`
		Links   []struct {
			DstRaw string `json:"dst_raw"`
			Kind   string `json:"kind"`
		} `json:"links"`
		Tags    []string `json:"tags"`
		Aliases []string `json:"aliases"`
	} `json:"parse"`
	Resolve []struct {
		Name  string `json:"name"`
		Src   string `json:"src"`
		Raw   string `json:"raw"`
		Files []struct {
			Path    string   `json:"path"`
			Kind    string   `json:"kind"`
			Aliases []string `json:"aliases"`
		} `json:"files"`
		Want string `json:"want"`
	} `json:"resolve"`
}

// TestSharedConformance pins the Go parser and resolver to internal/vault/testdata/conformance.json,
// which web/src/lib/markdown/conformance.test.ts checks against the TypeScript twins (D89).
func TestSharedConformance(t *testing.T) {
	raw, err := os.ReadFile("testdata/conformance.json")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fx conformanceFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	for _, c := range fx.Parse {
		got := Parse(c.Content)
		if got.Links == nil {
			got.Links = []Link{}
		}
		wantLinks := make([]Link, len(c.Links))
		for i, l := range c.Links {
			wantLinks[i] = Link{DstRaw: l.DstRaw, Kind: l.Kind}
		}
		if got.Tags == nil {
			got.Tags = []string{}
		}
		if got.Aliases == nil {
			got.Aliases = []string{}
		}
		if !slices.Equal(got.Links, wantLinks) {
			t.Errorf("%s: links = %v, want %v", c.Name, got.Links, wantLinks)
		}
		if !slices.Equal(got.Tags, c.Tags) {
			t.Errorf("%s: tags = %v, want %v", c.Name, got.Tags, c.Tags)
		}
		if !slices.Equal(got.Aliases, c.Aliases) {
			t.Errorf("%s: aliases = %v, want %v", c.Name, got.Aliases, c.Aliases)
		}
	}
	for _, c := range fx.Resolve {
		files := make([]FileTarget, len(c.Files))
		for i, f := range c.Files {
			files[i] = FileTarget{Path: f.Path, Kind: f.Kind, Aliases: f.Aliases}
		}
		if got := ResolveLink(c.Src, c.Raw, files); got != c.Want {
			t.Errorf("%s: ResolveLink = %q, want %q", c.Name, got, c.Want)
		}
	}
}
