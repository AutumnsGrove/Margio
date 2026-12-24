package vault

import (
	"net/url"
	"strings"
	"unicode"
)

// Link kinds stored in the links table (docs/BUILD.md §3).
const (
	KindWikilink = "wikilink"
	KindEmbed    = "embed"
	KindMDLink   = "mdlink"
)

// Link is one link target found in a note: the target as written (without an alias, heading or block
// suffix) and the kind of syntax it used.
type Link struct {
	DstRaw string
	Kind   string
}

// Parsed is what the index needs from one note: the body without frontmatter (for FTS), the links and the
// tags. It is a pure function of the content, so a rebuild reproduces it exactly.
type Parsed struct {
	Body    string
	Links   []Link
	Tags    []string
	Aliases []string
}

// Parse reads a note's markdown: frontmatter (tags only), wikilinks, embeds, markdown links and tags, with
// code fences and inline code spans excluded. S3 keeps the parser deliberately small — the full link
// syntax (aliases, block refs, same-folder resolution) is S5 — but the rules here are the ones the index
// and the reindex test rely on.
func Parse(content string) Parsed {
	body, fmTags, fmAliases := splitFrontmatter(content)
	out := Parsed{Body: body, Tags: fmTags, Aliases: fmAliases}

	seenLinks := make(map[Link]struct{})
	seenTags := make(map[string]struct{}, len(out.Tags))
	for _, t := range out.Tags {
		seenTags[t] = struct{}{}
	}
	addLink := func(l Link) {
		if l.DstRaw == "" {
			return
		}
		if _, ok := seenLinks[l]; ok {
			return
		}
		seenLinks[l] = struct{}{}
		out.Links = append(out.Links, l)
	}
	addTag := func(t string) {
		if t == "" {
			return
		}
		if _, ok := seenTags[t]; ok {
			return
		}
		seenTags[t] = struct{}{}
		out.Tags = append(out.Tags, t)
	}

	fenceChar, fenceLen := byte(0), 0
	// Normalise line endings first so a stray CR can never end up inside a link target or a tag.
	body = strings.ReplaceAll(body, "\r\n", "\n")
	body = strings.ReplaceAll(body, "\r", "\n")
	for _, trimmed := range strings.Split(body, "\n") {
		if c, n, ok := fenceOpen(trimmed); ok {
			switch {
			case fenceChar == 0:
				fenceChar, fenceLen = c, n
			case c == fenceChar && n >= fenceLen:
				fenceChar, fenceLen = 0, 0
			}
			continue
		}
		if fenceChar != 0 {
			continue
		}
		scanLine(trimmed, addLink, addTag)
	}
	return out
}

// fenceOpen reports whether a line opens or closes a fenced code block: at least three backticks or
// tildes, optionally indented.
func fenceOpen(line string) (byte, int, bool) {
	s := strings.TrimLeft(line, " ")
	if len(line)-len(s) > 3 || s == "" {
		return 0, 0, false
	}
	c := s[0]
	if c != '`' && c != '~' {
		return 0, 0, false
	}
	n := 0
	for n < len(s) && s[n] == c {
		n++
	}
	if n < 3 {
		return 0, 0, false
	}
	// An info string may follow an opening fence; a closing fence is only the fence and whitespace. Either
	// way the fence toggles, which is all this parser needs.
	return c, n, true
}

// scanLine walks one line outside a fence, skipping inline code spans, and reports links and tags.
func scanLine(line string, addLink func(Link), addTag func(string)) {
	for i := 0; i < len(line); {
		switch {
		case line[i] == '`':
			run := runLen(line, i)
			if end, ok := findCodeSpanEnd(line, i+run, run); ok {
				i = end
				continue
			}
			i += run
		case strings.HasPrefix(line[i:], "![["):
			if target, end, ok := wikilinkTarget(line, i+3); ok {
				addLink(Link{DstRaw: target, Kind: KindEmbed})
				i = end
				continue
			}
			i += 3
		case strings.HasPrefix(line[i:], "[["):
			if target, end, ok := wikilinkTarget(line, i+2); ok {
				addLink(Link{DstRaw: target, Kind: KindWikilink})
				i = end
				continue
			}
			i += 2
		case line[i] == '[':
			if target, end, ok := mdlinkTarget(line, i+1); end > 0 && ok {
				addLink(Link{DstRaw: target, Kind: KindMDLink})
				i = end
				continue
			}
			// External/anchor links are not vault links; scan their visible text, letting the `](` case
			// below skip the destination so a `#fragment` in the URL never becomes a tag.
			i++
		case line[i] == ']' && i+1 < len(line) && line[i+1] == '(':
			if end := strings.IndexByte(line[i+2:], ')'); end >= 0 {
				i += 2 + end + 1
				continue
			}
			i++
		case line[i] == '#':
			tag, end, ok := tagAt(line, i)
			if ok {
				addTag(tag)
				i = end
				continue
			}
			i++
		default:
			i++
		}
	}
}

func runLen(s string, i int) int {
	n := 0
	for i+n < len(s) && s[i+n] == '`' {
		n++
	}
	return n
}

// findCodeSpanEnd looks for a closing run of exactly n backticks; CommonMark says an unmatched run is
// literal text.
func findCodeSpanEnd(line string, from, n int) (int, bool) {
	for i := from; i < len(line); {
		if line[i] != '`' {
			i++
			continue
		}
		run := runLen(line, i)
		if run == n {
			return i + run, true
		}
		i += run
	}
	return 0, false
}

// wikilinkTarget reads the text between [[ and ]], dropping an alias (|), a heading (#) and a block suffix
// (^). It returns the target, the index after the closing ]] and whether a closing ]] was found.
func wikilinkTarget(line string, from int) (string, int, bool) {
	rest := line[from:]
	end := strings.Index(rest, "]]")
	if end < 0 {
		return "", 0, false
	}
	inner := rest[:end]
	if i := strings.IndexAny(inner, "|"); i >= 0 {
		inner = inner[:i]
	}
	if i := strings.IndexAny(inner, "#^"); i >= 0 {
		inner = inner[:i]
	}
	inner = strings.TrimSpace(inner)
	return inner, from + end + 2, inner != ""
}

// mdlinkTarget reads a markdown link's destination after the opening bracket: [text](dest "title").
// External URLs, anchors and empty destinations are not vault links.
func mdlinkTarget(line string, from int) (string, int, bool) {
	closeText := strings.IndexByte(line[from:], ']')
	if closeText < 0 {
		return "", 0, false
	}
	afterText := from + closeText + 1
	if afterText >= len(line) || line[afterText] != '(' {
		return "", 0, false
	}
	rest := line[afterText+1:]
	end := strings.IndexByte(rest, ')')
	if end < 0 {
		return "", 0, false
	}
	inner := rest[:end]
	inner = strings.TrimSpace(inner)
	var dest string
	if strings.HasPrefix(inner, "<") {
		if i := strings.IndexByte(inner, '>'); i > 0 {
			dest = inner[1:i]
		}
	} else if i := strings.IndexAny(inner, " \t"); i >= 0 {
		dest = inner[:i]
	} else {
		dest = inner
	}
	next := afterText + 1 + end + 1
	if dest == "" || strings.HasPrefix(dest, "#") || strings.Contains(dest, "://") ||
		strings.HasPrefix(dest, "mailto:") {
		return "", next, false
	}
	// A percent-encoded target is decoded so [x](My%20Note.md) resolves like [x](My Note.md), but a
	// target that decodes to a control character (a %0A newline, a NUL) is not a path: keep it as written.
	if decoded, err := url.PathUnescape(dest); err == nil && !hasControl(decoded) {
		dest = decoded
	}
	return dest, next, dest != ""
}

// tagAt reads a #tag at i: letters, digits, '_', '-' and '/' after the '#', starting with a letter or '_',
// not glued to a word, another tag or a slash (so a URL fragment and a#b are not tags).
func tagAt(line string, i int) (string, int, bool) {
	if i > 0 {
		prev := rune(line[i-1])
		if unicode.IsLetter(prev) || unicode.IsDigit(prev) || prev == '_' || prev == '-' || prev == '/' ||
			prev == '#' {
			return "", 0, false
		}
	}
	j := i + 1
	if j >= len(line) {
		return "", 0, false
	}
	first := rune(line[j])
	if !unicode.IsLetter(first) && first != '_' {
		return "", 0, false
	}
	for j < len(line) {
		r := rune(line[j])
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' || r == '-' || r == '/' {
			j++
			continue
		}
		break
	}
	tag := strings.TrimRight(strings.ToLower(line[i+1:j]), "/-")
	if tag == "" {
		return "", 0, false
	}
	return tag, j, true
}

// splitFrontmatter separates a leading YAML block from the body and reads its tags. A block that never
// closes is not frontmatter: the whole text stays the body (docs/BUILD.md §3).
func splitFrontmatter(content string) (body string, tags, aliases []string) {
	if !strings.HasPrefix(content, "---\n") && !strings.HasPrefix(content, "---\r\n") {
		return content, nil, nil
	}
	rest := content[strings.IndexByte(content, '\n')+1:]
	lines := strings.Split(rest, "\n")
	for i, line := range lines {
		trimmed := strings.TrimRight(line, "\r")
		if trimmed == "---" || trimmed == "..." {
			body = strings.Join(lines[i+1:], "\n")
			tags = frontmatterTags(lines[:i])
			aliases = frontmatterAliases(lines[:i])
			return body, tags, aliases
		}
	}
	return content, nil, nil
}

// frontmatterAliases reads `aliases:` from a YAML block: an inline list ([a, b]), a block list of `- item`
// lines, or a scalar. Values keep their spaces (aliases are titles, unlike tags) and surrounding quotes are
// dropped, matching the TS frontmatter reader (S5, D89).
func frontmatterAliases(lines []string) []string {
	var out []string
	seen := make(map[string]struct{})
	add := func(raw string) {
		a := strings.TrimSpace(unquoteYAML(strings.TrimSpace(raw)))
		if a == "" {
			return
		}
		key := Fold(Normalize(a))
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		out = append(out, a)
	}
	inAliases := false
	for _, raw := range lines {
		line := strings.TrimRight(raw, "\r")
		trimmed := strings.TrimSpace(line)
		if inAliases {
			if strings.HasPrefix(trimmed, "- ") {
				add(strings.TrimPrefix(trimmed, "- "))
				continue
			}
			if trimmed == "" {
				continue
			}
			inAliases = false
		}
		if key, value, ok := strings.Cut(trimmed, ":"); ok && strings.EqualFold(strings.TrimSpace(key), "aliases") {
			value = strings.TrimSpace(value)
			if value == "" {
				inAliases = true
				continue
			}
			if strings.HasPrefix(value, "[") && strings.HasSuffix(value, "]") {
				inner := strings.TrimSpace(value[1 : len(value)-1])
				if inner == "" {
					continue
				}
				for _, item := range strings.Split(inner, ",") {
					add(item)
				}
			} else {
				add(value)
			}
		}
	}
	return out
}

// frontmatterTags reads `tags:` from a YAML block: an inline list ([a, b] or a, b or a b) or a block list
// of `- item` lines. Anything else in the block is left alone (D35 settles ownership at S4).
func frontmatterTags(lines []string) []string {
	var tags []string
	inTags := false
	for _, raw := range lines {
		line := strings.TrimRight(raw, "\r")
		trimmed := strings.TrimSpace(line)
		if inTags {
			if strings.HasPrefix(trimmed, "- ") {
				if t := normaliseTag(strings.TrimSpace(strings.TrimPrefix(trimmed, "- "))); t != "" {
					tags = append(tags, t)
				}
				continue
			}
			if trimmed == "" {
				continue
			}
			inTags = false
		}
		if key, value, ok := strings.Cut(trimmed, ":"); ok && strings.EqualFold(strings.TrimSpace(key), "tags") {
			value = strings.TrimSpace(value)
			if value == "" {
				inTags = true
				continue
			}
			value = strings.TrimPrefix(value, "[")
			value = strings.TrimSuffix(value, "]")
			for _, item := range splitTagList(value) {
				if t := normaliseTag(item); t != "" {
					tags = append(tags, t)
				}
			}
		}
	}
	return dedupeStrings(tags)
}

func splitTagList(value string) []string {
	if strings.ContainsAny(value, ", ") {
		return strings.FieldsFunc(value, func(r rune) bool { return r == ',' || unicode.IsSpace(r) })
	}
	return []string{value}
}

func normaliseTag(raw string) string {
	raw = strings.TrimSpace(strings.Trim(raw, `"'`))
	raw = strings.TrimPrefix(raw, "#")
	raw = strings.TrimRight(raw, "/-")
	if raw == "" {
		return ""
	}
	return strings.ToLower(raw)
}

// hasControl reports whether s contains an ASCII control character or DEL.
func hasControl(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			return true
		}
	}
	return false
}

func dedupeStrings(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	return out
}
