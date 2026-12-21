package vault

import "strings"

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
			run := runLen(line, i, '`')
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
