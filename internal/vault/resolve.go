package vault

import "strings"

// ResolveBasename resolves a basename-only wikilink target (no `/`) from srcPath against the given live
// note paths, following D10: a raw name matches a note's basename case-insensitively (with or without a
// `.md` suffix), and ties rank by exact path first, then the same folder as the source, then the shortest
// path, then lexicographic order. It returns the chosen live path or "" when the link is dangling.
// Path-qualified targets are S5's resolution and not handled here.
func ResolveBasename(srcPath, raw string, live []string) string {
	raw = strings.TrimSpace(raw)
	target1 := Fold(Normalize(raw))
	if target1 == "" || strings.Contains(target1, "/") {
		return ""
	}
	target2 := target1 + ".md"
	candidates := make([]string, 0, 2)
	for _, p := range live {
		fold := Fold(Normalize(p))
		base := fold
		if i := strings.LastIndex(fold, "/"); i >= 0 {
			base = fold[i+1:]
		}
		if fold == target1 || fold == target2 || base == target1 || base == target2 {
			candidates = append(candidates, p)
		}
	}
	if len(candidates) == 0 {
		return ""
	}
	best := candidates[0]
	for _, c := range candidates[1:] {
		if BetterLinkTarget(srcPath, target1, target2, c, best) {
			best = c
		}
	}
	return best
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
