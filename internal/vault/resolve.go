package vault

import "strings"

// FileTarget is one live vault file the resolver may choose: its path, kind and (for notes) the
// frontmatter aliases that resolve as link targets too (D10, D89).
type FileTarget struct {
	Path    string
	Kind    string
	Aliases []string
}

// LinkResolver resolves link targets against one snapshot of the live vault files (D10, D89). Build it
// once per transaction or move and reuse it; it indexes paths, basenames and aliases so a batch of links
// resolves without a scan per link (the D80 slow reindex).
type LinkResolver struct {
	byPath     map[string]string
	byBasename map[string][]string
	byAlias    map[string][]string
}

// NewLinkResolver indexes targets. Duplicate paths/folds are the store's problem before this point; the
// first entry wins deterministically.
func NewLinkResolver(files []FileTarget) *LinkResolver {
	r := &LinkResolver{
		byPath:     make(map[string]string, len(files)),
		byBasename: make(map[string][]string, len(files)),
		byAlias:    make(map[string][]string),
	}
	for _, f := range files {
		fold := Fold(Normalize(f.Path))
		if _, ok := r.byPath[fold]; !ok {
			r.byPath[fold] = f.Path
		}
		base := fold
		if i := strings.LastIndex(fold, "/"); i >= 0 {
			base = fold[i+1:]
		}
		r.byBasename[base] = appendUnique(r.byBasename[base], f.Path)
		for _, a := range f.Aliases {
			af := Fold(Normalize(a))
			if af == "" {
				continue
			}
			r.byAlias[af] = appendUnique(r.byAlias[af], f.Path)
		}
	}
	return r
}

func appendUnique(list []string, p string) []string {
	for _, x := range list {
		if x == p {
			return list
		}
	}
	return append(list, p)
}

// Resolve resolves one raw link target from srcPath: path-qualified exact (with/without .md), then
// basenames (with/without .md), then aliases; ties prefer the exact root path, then the source's own
// folder, then the shorter path, then lexicographic order (alias ties skip the exact-root rule). An empty
// string means dangling.
func (r *LinkResolver) Resolve(srcPath, raw string) string {
	raw = strings.TrimSpace(raw)
	target1 := Fold(Normalize(raw))
	if target1 == "" {
		return ""
	}
	target2 := target1 + ".md"
	if strings.Contains(target1, "/") {
		if p, ok := r.byPath[target1]; ok {
			return p
		}
		if p, ok := r.byPath[target2]; ok {
			return p
		}
		return ""
	}
	baseMatches := collect(r.byBasename[target1], r.byBasename[target2])
	if len(baseMatches) > 0 {
		best := baseMatches[0]
		for _, c := range baseMatches[1:] {
			if BetterLinkTarget(srcPath, target1, target2, c, best) {
				best = c
			}
		}
		return best
	}
	aliasMatches := collect(r.byAlias[target1], r.byAlias[target2])
	if len(aliasMatches) == 0 {
		return ""
	}
	best := aliasMatches[0]
	for _, c := range aliasMatches[1:] {
		if betterAliasTarget(srcPath, c, best) {
			best = c
		}
	}
	return best
}

func collect(a, b []string) []string {
	if len(a) == 0 && len(b) == 0 {
		return nil
	}
	out := make([]string, 0, len(a)+len(b))
	for _, p := range a {
		out = appendUnique(out, p)
	}
	for _, p := range b {
		out = appendUnique(out, p)
	}
	return out
}

// ResolveLink resolves one link target against a file list (builds a resolver per call; use a
// LinkResolver for batches).
func ResolveLink(srcPath, raw string, files []FileTarget) string {
	return NewLinkResolver(files).Resolve(srcPath, raw)
}

// ResolveBasename resolves a basename-only wikilink target (no `/`) from srcPath against the given live
// note paths. It returns the chosen live path or "" when the link is dangling; path-qualified targets are
// not handled here.
func ResolveBasename(srcPath, raw string, live []string) string {
	raw = strings.TrimSpace(raw)
	if strings.Contains(raw, "/") {
		return ""
	}
	targets := make([]FileTarget, len(live))
	for i, p := range live {
		targets[i] = FileTarget{Path: p, Kind: "note"}
	}
	return ResolveLink(srcPath, raw, targets)
}

// betterAliasTarget ranks two alias matches: the source's own folder, then the shorter path, then
// lexicographic order (the same tail as BetterLinkTarget without the exact-path rule).
func betterAliasTarget(srcPath, a, b string) bool {
	if Folder(a) != Folder(b) {
		return Folder(a) == Folder(srcPath)
	}
	if len(a) != len(b) {
		return len(a) < len(b)
	}
	return a < b
}

// BetterLinkTarget reports whether a ranks ahead of b for a link from srcPath (D10): exact path first,
// then same folder as the source, then the shorter path, then lexicographic order. target1 and target2 are
// the folded target without and with `.md`.
func BetterLinkTarget(srcPath, target1, target2, a, b string) bool {
	exact := func(p string) bool {
		fold := Fold(Normalize(p))
		return fold == target1 || fold == target2
	}
	switch {
	case exact(a) != exact(b):
		return exact(a)
	case Folder(a) != Folder(b):
		return Folder(a) == Folder(srcPath)
	case len(a) != len(b):
		return len(a) < len(b)
	default:
		return a < b
	}
}
