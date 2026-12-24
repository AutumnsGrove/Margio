package vault

import (
	"net/url"
	"strings"
)

// RewriteWikilinks replaces the target of every basename-only wikilink or embed that points at oldTitle
// with newTitle, preserving every other byte of the note (D10, D70). A link is basename-only when its
// target has no `/`; path links are left alone, as are links inside frontmatter, fenced code blocks and
// inline code spans. An alias (`|shown`), heading (`#H`) or block suffix (`^b`) is kept, the whitespace
// around the target is kept, and a `.md` suffix on the link is kept with its own spelling. Matching is
// case-insensitive, the same way link resolution is (D10).
func RewriteWikilinks(content, oldTitle, newTitle string) string {
	oldTitle = strings.TrimSpace(oldTitle)
	newTitle = strings.TrimSpace(newTitle)
	if oldTitle == "" || newTitle == "" || oldTitle == newTitle {
		return content
	}
	offset := frontmatterEnd(content)
	var b strings.Builder
	b.Grow(len(content) + 8)
	b.WriteString(content[:offset])

	body := content[offset:]
	fenceChar, fenceLen := byte(0), 0
	for i := 0; i < len(body); {
		nl := strings.IndexByte(body[i:], '\n')
		rawEnd := len(body)
		if nl >= 0 {
			rawEnd = i + nl + 1
		}
		raw := body[i:rawEnd]
		text, eol := splitEOL(raw)
		if c, n, ok := fenceOpen(text); ok {
			switch {
			case fenceChar == 0:
				fenceChar, fenceLen = c, n
			case c == fenceChar && n >= fenceLen:
				fenceChar, fenceLen = 0, 0
			}
			b.WriteString(raw)
			i = rawEnd
			continue
		}
		if fenceChar != 0 {
			b.WriteString(raw)
			i = rawEnd
			continue
		}
		rewriteLine(text, oldTitle, newTitle, &b)
		b.WriteString(eol)
		i = rawEnd
	}
	return b.String()
}

// splitEOL separates a line's trailing CR/LF bytes so the rewriter can put them back byte-for-byte.
func splitEOL(raw string) (text, eol string) {
	if strings.HasSuffix(raw, "\r\n") {
		return raw[:len(raw)-2], "\r\n"
	}
	if strings.HasSuffix(raw, "\n") {
		return raw[:len(raw)-1], "\n"
	}
	if strings.HasSuffix(raw, "\r") {
		return raw[:len(raw)-1], "\r"
	}
	return raw, ""
}

// frontmatterEnd returns the byte offset where the body starts: 0 for a note without a closed leading
// YAML block, otherwise the index just past the closing delimiter's line (matching splitFrontmatter).
func frontmatterEnd(content string) int {
	if !strings.HasPrefix(content, "---\n") && !strings.HasPrefix(content, "---\r\n") {
		return 0
	}
	pos := strings.IndexByte(content, '\n') + 1
	for pos < len(content) {
		nl := strings.IndexByte(content[pos:], '\n')
		rawEnd := len(content)
		if nl >= 0 {
			rawEnd = pos + nl + 1
		}
		raw := content[pos:rawEnd]
		line := strings.TrimRight(strings.TrimSuffix(raw, "\n"), "\r")
		if line == "---" || line == "..." {
			return rawEnd
		}
		pos = rawEnd
		if nl < 0 {
			break
		}
	}
	return 0
}

// rewriteLine copies one line, skipping inline code spans, and rewrites qualifying wikilinks in place.
func rewriteLine(line, oldTitle, newTitle string, b *strings.Builder) {
	for i := 0; i < len(line); {
		switch {
		case line[i] == '`':
			run := runLen(line, i)
			if end, ok := findCodeSpanEnd(line, i+run, run); ok {
				b.WriteString(line[i:end])
				i = end
				continue
			}
			b.WriteString(line[i : i+run])
			i += run
		case line[i] == '[' && i+1 < len(line) && line[i+1] == '[':
			rel := strings.Index(line[i+2:], "]]")
			if rel < 0 {
				b.WriteString(line[i:])
				return
			}
			end := i + 2 + rel
			if next, ok := rewriteBrackets(line[i+2:end], oldTitle, newTitle); ok {
				b.WriteString("[[")
				b.WriteString(next)
				b.WriteString("]]")
			} else {
				b.WriteString(line[i : end+2])
			}
			i = end + 2
		default:
			b.WriteByte(line[i])
			i++
		}
	}
}

// rewriteBrackets rewrites the inside of one [[...]] pair. It keeps any leading/trailing whitespace and
// everything from the first `|`, `#` or `^` onward, and only replaces a basename target matching oldTitle.
func rewriteBrackets(inner, oldTitle, newTitle string) (string, bool) {
	head, tail := inner, ""
	if cut := strings.IndexAny(inner, "|#^"); cut >= 0 {
		head, tail = inner[:cut], inner[cut:]
	}
	trimmed := strings.TrimSpace(head)
	if trimmed == "" || strings.Contains(trimmed, "/") {
		return inner, false
	}
	var replacement string
	switch {
	case strings.EqualFold(trimmed, oldTitle):
		replacement = newTitle
	case strings.EqualFold(trimmed, oldTitle+".md"):
		replacement = newTitle + trimmed[len(trimmed)-len(".md"):]
	default:
		return inner, false
	}
	at := strings.Index(head, trimmed)
	return head[:at] + replacement + head[at+len(trimmed):] + tail, true
}

// RewriteMovedLinks rewrites every wikilink, embed and internal markdown link in content that resolved
// from srcPath to oldPath before a move so it resolves to newPath after it (D89). pre and post are the
// live-file resolvers before and after the move. A link is only changed when the replacement resolves to
// newPath in post — never to another note — and every byte outside a rewritten destination is kept,
// including aliases, headings, embed widths and markdown link titles. Frontmatter, fenced code and inline
// code are skipped.
func RewriteMovedLinks(content, srcPath, oldPath, newPath string, pre, post *LinkResolver) string {
	return RewriteMovedLinksFrom(content, srcPath, srcPath, oldPath, newPath, pre, post)
}

// RewriteMovedLinksFrom is RewriteMovedLinks for a note that itself moved: its links resolved from
// preSrcPath before the move and are checked from postSrcPath afterwards (D91). For a moved note's own
// content the two are oldPath and newPath; for another note they are both its unchanged path.
func RewriteMovedLinksFrom(content, preSrcPath, postSrcPath, oldPath, newPath string, pre, post *LinkResolver) string {
	if content == "" || pre == nil || post == nil || oldPath == newPath {
		return content
	}
	offset := frontmatterEnd(content)
	var b strings.Builder
	b.Grow(len(content) + 16)
	b.WriteString(content[:offset])
	body := content[offset:]
	fenceChar, fenceLen := byte(0), 0
	for i := 0; i < len(body); {
		nl := strings.IndexByte(body[i:], '\n')
		rawEnd := len(body)
		if nl >= 0 {
			rawEnd = i + nl + 1
		}
		raw := body[i:rawEnd]
		text, eol := splitEOL(raw)
		if c, n, ok := fenceOpen(text); ok {
			switch {
			case fenceChar == 0:
				fenceChar, fenceLen = c, n
			case c == fenceChar && n >= fenceLen:
				fenceChar, fenceLen = 0, 0
			}
			b.WriteString(raw)
			i = rawEnd
			continue
		}
		if fenceChar != 0 {
			b.WriteString(raw)
			i = rawEnd
			continue
		}
		b.WriteString(rewriteMovedLine(text, preSrcPath, postSrcPath, oldPath, newPath, pre, post))
		b.WriteString(eol)
		i = rawEnd
	}
	return b.String()
}

func rewriteMovedLine(line, preSrcPath, postSrcPath, oldPath, newPath string, pre, post *LinkResolver) string {
	var b strings.Builder
	b.Grow(len(line))
	for i := 0; i < len(line); {
		switch {
		case line[i] == '`':
			run := runLen(line, i)
			if end, ok := findCodeSpanEnd(line, i+run, run); ok {
				b.WriteString(line[i:end])
				i = end
				continue
			}
			b.WriteString(line[i : i+run])
			i += run
		case strings.HasPrefix(line[i:], "![["):
			if inner, end, ok := bracketInner(line, i+3); ok {
				out, changed := rewriteWikiTarget(inner, preSrcPath, postSrcPath, oldPath, newPath, pre, post)
				if changed {
					b.WriteString("![[")
					b.WriteString(out)
					b.WriteString("]]")
				} else {
					b.WriteString(line[i:end])
				}
				i = end
				continue
			}
			b.WriteString("![[")
			i += 3
		case strings.HasPrefix(line[i:], "[["):
			if inner, end, ok := bracketInner(line, i+2); ok {
				out, changed := rewriteWikiTarget(inner, preSrcPath, postSrcPath, oldPath, newPath, pre, post)
				if changed {
					b.WriteString("[[")
					b.WriteString(out)
					b.WriteString("]]")
				} else {
					b.WriteString(line[i:end])
				}
				i = end
				continue
			}
			b.WriteString("[[")
			i += 2
		case line[i] == '[':
			if rep, end, ok := rewriteMdAt(line, i, preSrcPath, postSrcPath, oldPath, newPath, pre, post); ok {
				b.WriteString(rep)
				i = end
				continue
			}
			b.WriteByte(line[i])
			i++
		default:
			b.WriteByte(line[i])
			i++
		}
	}
	return b.String()
}

func bracketInner(line string, from int) (inner string, end int, ok bool) {
	rel := strings.Index(line[from:], "]]")
	if rel < 0 {
		return "", 0, false
	}
	closeStart := from + rel
	return line[from:closeStart], closeStart + 2, true
}

func rewriteWikiTarget(inner, preSrcPath, postSrcPath, oldPath, newPath string, pre, post *LinkResolver) (string, bool) {
	head, tail := inner, ""
	if cut := strings.IndexAny(inner, "|#^"); cut >= 0 {
		head, tail = inner[:cut], inner[cut:]
	}
	trimmed := strings.TrimSpace(head)
	if trimmed == "" || pre.Resolve(preSrcPath, trimmed) != oldPath {
		return inner, false
	}
	candidate, changed := movedLinkTarget(trimmed, postSrcPath, oldPath, newPath, post)
	if !changed || candidate == trimmed {
		return inner, false
	}
	at := strings.Index(head, trimmed)
	return head[:at] + candidate + head[at+len(trimmed):] + tail, true
}

// movedLinkTarget computes the replacement target for a raw LOCK that resolved to oldPath, or returns the
// unchanged raw with changed=false when no rewrite is needed or the replacement would resolve elsewhere.
func movedLinkTarget(raw, postSrcPath, oldPath, newPath string, post *LinkResolver) (string, bool) {
	oldTitle, newTitle := Title(oldPath), Title(newPath)
	suffix := ""
	if strings.HasSuffix(strings.ToLower(raw), ".md") {
		suffix = raw[len(raw)-3:]
	}
	if strings.Contains(raw, "/") {
		candidate := strings.TrimSuffix(newPath, ".md") + suffix
		if post.Resolve(postSrcPath, candidate) != newPath {
			return raw, false
		}
		return candidate, candidate != raw
	}
	if oldTitle == newTitle {
		if post.Resolve(postSrcPath, raw) == newPath {
			return raw, false
		}
		candidate := strings.TrimSuffix(newPath, ".md") + suffix
		if post.Resolve(postSrcPath, candidate) != newPath {
			return raw, false
		}
		return candidate, candidate != raw
	}
	rawTitle := raw
	if suffix != "" {
		rawTitle = raw[:len(raw)-len(suffix)]
	}
	// An alias target that still resolves to the moved note needs no rewrite; only a basename spelling
	// of the old title is rewritten (renames and case-only renames).
	if !strings.EqualFold(rawTitle, oldTitle) && post.Resolve(postSrcPath, raw) == newPath {
		return raw, false
	}
	candidate := newTitle + suffix
	if post.Resolve(postSrcPath, candidate) != newPath {
		return raw, false
	}
	return candidate, candidate != raw
}

// rewriteMdAt rewrites one markdown link `[text](dest "title")` at i when its destination resolved to
// oldPath. It returns the (possibly unchanged) segment and the index after `)`.
func rewriteMdAt(line string, i int, preSrcPath, postSrcPath, oldPath, newPath string, pre, post *LinkResolver) (string, int, bool) {
	closeTextRel := strings.IndexByte(line[i+1:], ']')
	if closeTextRel < 0 {
		return "", 0, false
	}
	afterText := i + 1 + closeTextRel + 1
	if afterText >= len(line) || line[afterText] != '(' {
		return "", 0, false
	}
	closeParenRel := strings.IndexByte(line[afterText+1:], ')')
	if closeParenRel < 0 {
		return "", 0, false
	}
	innerStart := afterText + 1
	innerEnd := innerStart + closeParenRel
	end := innerEnd + 1
	inner := line[innerStart:innerEnd]
	lead := len(inner) - len(strings.TrimLeft(inner, " \t"))
	rest := inner[lead:]
	if rest == "" {
		return line[i:end], end, true
	}
	var destRaw string
	var destStart, destEnd int // relative to inner
	angle := false
	if rest[0] == '<' {
		closeAngle := strings.IndexByte(rest, '>')
		if closeAngle <= 0 {
			return line[i:end], end, true
		}
		destRaw = rest[1:closeAngle]
		destStart = lead + 1
		destEnd = lead + closeAngle
		angle = true
	} else {
		space := strings.IndexAny(rest, " \t")
		destEndRel := len(rest)
		if space >= 0 {
			destEndRel = space
		}
		destRaw = rest[:destEndRel]
		destStart = lead
		destEnd = lead + destEndRel
	}
	if destRaw == "" || strings.HasPrefix(destRaw, "#") || strings.Contains(destRaw, "://") ||
		strings.HasPrefix(destRaw, "mailto:") {
		return line[i:end], end, true
	}
	decoded := destRaw
	if d, err := url.PathUnescape(destRaw); err == nil && !hasControl(d) {
		decoded = d
	}
	if pre.Resolve(preSrcPath, decoded) != oldPath {
		return line[i:end], end, true
	}
	candidate, changed := movedLinkTarget(decoded, postSrcPath, oldPath, newPath, post)
	if !changed || candidate == decoded {
		return line[i:end], end, true
	}
	outDest := candidate
	if !angle && (strings.ContainsAny(candidate, " \t") || strings.Contains(destRaw, "%")) {
		outDest = encodeLinkPath(candidate)
	}
	newInner := inner[:destStart] + outDest + inner[destEnd:]
	return line[i:innerStart] + newInner + line[innerEnd:end], end, true
}

// encodeLinkPath percent-encodes each path segment, keeping `/` separators.
func encodeLinkPath(p string) string {
	parts := strings.Split(p, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}
