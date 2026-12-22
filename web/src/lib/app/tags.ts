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

/** Inline tags in the body, skipping fenced code blocks and inline code spans (docs/BUILD.md §3). */
function inlineTags(content: string): string[] {
  const fm = parseFrontmatter(content);
  const lines = content.slice(fm.bodyStart).split('\n');
  let fenceChar = '';
  let fenceLen = 0;
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const fence = fenceAt(line);
    if (fence) {
      if (fenceChar === '') {
        fenceChar = fence.char;
        fenceLen = fence.len;
      } else if (fence.char === fenceChar && fence.len >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar !== '') continue;
    const chars = Array.from(line);
    for (let i = 0; i < chars.length;) {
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
      if (chars[i] === '#') {
        const found = tagAt(chars, i);
        if (found) {
          if (!out.includes(found.tag)) out.push(found.tag);
          i = found.end;
          continue;
        }
      }
      i++;
    }
  }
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
const WORDISH = /^[\p{L}\p{N}_\-/]/u;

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

function fenceAt(line: string): { char: string; len: number } | null {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  if (!m) return null;
  return { char: m[1][0], len: m[1].length };
}

function stripInlineOnLine(line: string, want: string): string {
  const chars = Array.from(line);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '`') {
      const end = codeSpanEnd(chars, i);
      if (end > -1) {
        out += chars.slice(i, end).join('');
        i = end;
        continue;
      }
      let run = 0;
      while (chars[i + run] === '`') run++;
      out += chars.slice(i, i + run).join('');
      i += run;
      continue;
    }
    if (chars[i] === '#') {
      const found = tagAt(chars, i);
      if (found) {
        if (found.tag !== want) out += chars.slice(found.start, found.end).join('');
        i = found.end;
        continue;
      }
    }
    out += chars[i];
    i++;
  }
  return out;
}

/**
 * Removes inline `#tag` occurrences from a note's body (outside fenced and inline code), so filing a
 * note that was tagged in its body takes it out of the slip box too. Frontmatter stays untouched here.
 */
function stripInlineTag(content: string, want: string): string {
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
    return stripInlineOnLine(line, want) + (cr ? '\r' : '');
  });
  return head + out.join('\n');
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
