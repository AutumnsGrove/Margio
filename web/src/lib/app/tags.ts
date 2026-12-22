/**
 * Tags on the device: reading the tags a note carries (frontmatter `tags:` plus inline `#tag`), and the
 * D35-safe add/remove used by capture and the slip box. Only the `tags` property is rewritten; every other
 * frontmatter key and the body stay byte-for-byte (frontmatter.ts rewrites one property's lines).
 */
import { parseFrontmatter, removeProperty, setProperty } from '../frontmatter';

export const FLEETING_TAG = 'fleeting';

function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#/, '')
    .replace(/[-/]+$/, '')
    .toLowerCase();
}

function frontmatterTags(content: string): string[] {
  const fm = parseFrontmatter(content);
  const prop = fm.properties.find((p) => p.key.toLowerCase() === 'tags');
  if (!prop) return [];
  const items = prop.list ? prop.items : [prop.value];
  return items.map(normalizeTag).filter(Boolean);
}

function fenceAt(line: string): { char: string; len: number } | null {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  if (!m) return null;
  return { char: m[1][0], len: m[1].length };
}

/**
 * Maps every body line outside fenced code blocks (the trailing CR is peeled off before fn and restored
 * after), leaving the frontmatter head byte-for-byte.
 */
function mapBodyLines(content: string, fn: (line: string) => string): string {
  const fm = parseFrontmatter(content);
  const head = content.slice(0, fm.bodyStart);
  const lines = content.slice(fm.bodyStart).split('\n');
  let fenceChar = '';
  let fenceLen = 0;
  const out = lines.map((raw) => {
    const cr = raw.endsWith('\r');
    const line = cr ? raw.slice(0, -1) : raw;
    const fence = fenceAt(line);
    if (fence) {
      if (fenceChar === '') {
        fenceChar = fence.char;
        fenceLen = fence.len;
      } else if (fence.char === fenceChar && fence.len >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      return raw;
    }
    if (fenceChar !== '') return raw;
    return fn(line) + (cr ? '\r' : '');
  });
  return head + out.join('\n');
}

/** Inline tags in the body, skipping fenced code, inline code, wikilinks and vault links like Go. */
function inlineTags(content: string): string[] {
  const out: string[] = [];
  mapBodyLines(content, (line) => {
    for (const found of scanLine(line)) if (!out.includes(found.tag)) out.push(found.tag);
    return line;
  });
  return out;
}

/** Every tag on a note: frontmatter tags and inline tags, lowered and deduplicated. */
export function noteTags(content: string): string[] {
  const out = new Set<string>();
  for (const t of frontmatterTags(content)) out.add(t);
  for (const t of inlineTags(content)) out.add(t);
  return [...out].filter(Boolean);
}

/** Adds a tag to the frontmatter `tags` list, creating the block when needed; no-op when present. */
export function addTag(content: string, tag: string): string {
  const want = normalizeTag(tag);
  if (!want) return content;
  const have = frontmatterTags(content);
  if (have.includes(want)) return content;
  return setProperty(content, 'tags', [...have, want]);
}

const TAG_CHAR = /^[\p{L}\p{N}_\-/]$/u;
const TAG_FIRST = /^[\p{L}_]$/u;
const WORDISH = /^[\p{L}\p{N}_\-/#]$/u;

interface InlineTag {
  /** The normalised tag name, lowercased with trailing slashes and dashes trimmed. */
  tag: string;
  start: number;
  end: number;
}

/** Reads a `#tag` at index i of a line's code points, mirroring the Go parser's rules (docs/BUILD.md §3). */
function tagAt(chars: string[], i: number): InlineTag | null {
  const prev = i > 0 ? chars[i - 1] : '';
  if (prev !== '' && WORDISH.test(prev)) return null;
  const first = chars[i + 1];
  if (first === undefined || !TAG_FIRST.test(first)) return null;
  let j = i + 1;
  while (j < chars.length && TAG_CHAR.test(chars[j])) j++;
  const tag = chars
    .slice(i + 1, j)
    .join('')
    .toLowerCase()
    .replace(/[-/]+$/, '');
  if (tag === '') return null;
  return { tag, start: i, end: j };
}

/** Skips an inline code span starting at a backtick run; returns the index after it, or -1. */
function codeSpanEnd(chars: string[], from: number): number {
  let run = 0;
  while (chars[from + run] === '`') run++;
  for (let j = from + run; j < chars.length;) {
    if (chars[j] !== '`') {
      j++;
      continue;
    }
    let closing = 0;
    while (chars[j + closing] === '`') closing++;
    if (closing === run) return j + closing;
    j += closing;
  }
  return -1;
}

/** `[[...]]` as the Go parser reads it: ends at `]]`, refused when the target is empty. */
function wikilinkEnd(chars: string[], from: number): number {
  let close = -1;
  for (let j = from; j + 1 < chars.length; j++) {
    if (chars[j] === ']' && chars[j + 1] === ']') {
      close = j;
      break;
    }
  }
  if (close < 0) return -1;
  let inner = chars.slice(from, close).join('');
  const pipe = inner.indexOf('|');
  if (pipe >= 0) inner = inner.slice(0, pipe);
  const anchor = inner.search(/[#^]/);
  if (anchor >= 0) inner = inner.slice(0, anchor);
  if (inner.trim() === '') return -1;
  return close + 2;
}

/** `[text](target)` as the Go parser reads it; external and anchor targets are not skipped. */
function mdlinkEnd(chars: string[], from: number): number {
  let closeText = -1;
  for (let j = from; j < chars.length; j++) {
    if (chars[j] === ']') {
      closeText = j;
      break;
    }
  }
  if (closeText < 0) return -1;
  const afterText = closeText + 1;
  if (chars[afterText] !== '(') return -1;
  let close = -1;
  for (let j = afterText + 1; j < chars.length; j++) {
    if (chars[j] === ')') {
      close = j;
      break;
    }
  }
  if (close < 0) return -1;
  const inner = chars
    .slice(afterText + 1, close)
    .join('')
    .trim();
  let dest: string;
  if (inner.startsWith('<')) {
    const end = inner.indexOf('>');
    dest = end > 0 ? inner.slice(1, end) : '';
  } else {
    const space = inner.search(/[ \t]/);
    dest = space >= 0 ? inner.slice(0, space) : inner;
  }
  if (dest === '' || dest.startsWith('#') || dest.includes('://') || dest.startsWith('mailto:')) {
    return -1;
  }
  return close + 1;
}

/**
 * One line's tags, mirroring internal/vault/parse.go's scanLine: code spans, wikilinks, embeds and
 * vault-internal markdown links are skipped before a `#` is considered.
 */
function scanLine(line: string): InlineTag[] {
  const chars = Array.from(line);
  const out: InlineTag[] = [];
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '`') {
      const end = codeSpanEnd(chars, i);
      if (end > -1) {
        i = end;
        continue;
      }
      let run = 0;
      while (chars[i + run] === '`') run++;
      i += run;
      continue;
    }
    if (chars[i] === '!' && chars[i + 1] === '[' && chars[i + 2] === '[') {
      const end = wikilinkEnd(chars, i + 3);
      if (end > -1) {
        i = end;
        continue;
      }
      i += 3;
      continue;
    }
    if (chars[i] === '[' && chars[i + 1] === '[') {
      const end = wikilinkEnd(chars, i + 2);
      if (end > -1) {
        i = end;
        continue;
      }
      i += 2;
      continue;
    }
    if (chars[i] === '[') {
      const end = mdlinkEnd(chars, i + 1);
      if (end > -1) {
        i = end;
        continue;
      }
      i++;
      continue;
    }
    if (chars[i] === '#') {
      const found = tagAt(chars, i);
      if (found) {
        out.push(found);
        i = found.end;
        continue;
      }
    }
    i++;
  }
  return out;
}

function stripInlineOnLine(line: string, want: string): string {
  const found = scanLine(line).filter((t) => t.tag === want);
  if (found.length === 0) return line;
  const chars = Array.from(line);
  let out = '';
  let pos = 0;
  for (const t of found) {
    out += chars.slice(pos, t.start).join('');
    pos = t.end;
  }
  return out + chars.slice(pos).join('');
}

/**
 * Removes inline `#tag` occurrences from a note's body (outside fenced and inline code), so filing a
 * note that was tagged in its body takes it out of the slip box too. Frontmatter stays untouched here.
 */
function stripInlineTag(content: string, want: string): string {
  return mapBodyLines(content, (line) => stripInlineOnLine(line, want));
}

/**
 * Removes a tag from a note: the frontmatter `tags` list (dropping the key when it empties) and any
 * inline `#tag` in the body outside code. A no-op when neither carries it.
 */
export function removeTag(content: string, tag: string): string {
  const want = normalizeTag(tag);
  if (!want) return content;
  const have = frontmatterTags(content);
  let out = content;
  if (have.includes(want)) {
    const rest = have.filter((t) => t !== want);
    out = rest.length === 0 ? removeProperty(out, 'tags') : setProperty(out, 'tags', rest);
  }
  return stripInlineTag(out, want);
}

/** True when the note belongs in the slip box (D22, D75). */
export function isFleeting(tags: string[]): boolean {
  return tags.some((t) => normalizeTag(t) === FLEETING_TAG);
}
