/**
 * Markdown link/tag/alias parsing over one note (docs/BUILD.md §3, D89). The TS twin of
 * internal/vault/parse.go's Parse: frontmatter tags and aliases, wikilinks/embeds/markdown links and
 * inline tags, with code fences and inline code spans excluded. The shared JSON fixture in
 * internal/vault/testdata/conformance.json is checked by both this module's tests and the Go parser's.
 */
import { parseFrontmatter } from '../frontmatter';

export interface ParsedLink {
  dst_raw: string;
  kind: 'wikilink' | 'embed' | 'mdlink';
}

export interface ParsedNote {
  links: ParsedLink[];
  tags: string[];
  aliases: string[];
}

function normaliseTag(raw: string): string {
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  s = s.replace(/^#/, '');
  s = s.replace(/[/-]+$/, '');
  if (s === '') return '';
  return s.toLowerCase();
}

function frontmatterTags(content: string): string[] {
  const fm = parseFrontmatter(content);
  const out: string[] = [];
  for (const p of fm.properties) {
    if (p.key.toLowerCase() !== 'tags') continue;
    for (const item of p.items) {
      // An inline `tags: a b` (space separated) is read by the Go parser as two tags too.
      const parts = p.inlineList
        ? [item]
        : item.includes(',') || /\s/.test(item)
          ? item.split(/[,\s]+/)
          : [item];
      for (const part of parts) {
        const t = normaliseTag(part);
        if (t !== '') out.push(t);
      }
    }
  }
  return out;
}

function frontmatterAliases(content: string): string[] {
  const fm = parseFrontmatter(content);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of fm.properties) {
    if (p.key.toLowerCase() !== 'aliases') continue;
    for (const item of p.items) {
      const a = item.trim();
      if (a === '') continue;
      const key = a.normalize('NFC').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(a);
    }
  }
  return out;
}

const TAG_CHAR = /^[\p{L}\p{N}_\-/]$/u;
const TAG_FIRST = /^[\p{L}_]$/u;
const WORDISH = /^[\p{L}\p{N}_\-/#]$/u;

function codeSpanEnd(line: string, from: number, runLen: number): number {
  let i = from;
  while (i < line.length) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let run = 0;
    while (i + run < line.length && line[i + run] === '`') run++;
    if (run === runLen) return i + run;
    i += run;
  }
  return -1;
}

function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

interface WikiRaw {
  target: string;
  next: number;
}

function wikilinkTarget(line: string, from: number): WikiRaw | undefined {
  const end = line.indexOf(']]', from);
  if (end < 0) return undefined;
  let inner = line.slice(from, end);
  const pipe = inner.indexOf('|');
  if (pipe >= 0) inner = inner.slice(0, pipe);
  const anchor = inner.search(/[#^]/);
  if (anchor >= 0) inner = inner.slice(0, anchor);
  const target = inner.trim();
  if (target === '') return undefined;
  return { target, next: end + 2 };
}

interface MdRaw {
  dest: string;
  next: number;
  found: boolean;
}

function mdlinkTarget(line: string, from: number): MdRaw | undefined {
  const closeText = line.indexOf(']', from);
  if (closeText < 0) return undefined;
  const afterText = closeText + 1;
  if (line[afterText] !== '(') return undefined;
  const end = line.indexOf(')', afterText + 1);
  if (end < 0) return undefined;
  const inner = line.slice(afterText + 1, end).trim();
  let dest = '';
  if (inner.startsWith('<')) {
    const closeAngle = inner.indexOf('>');
    if (closeAngle > 0) dest = inner.slice(1, closeAngle);
  } else {
    const space = inner.search(/[ \t]/);
    dest = space >= 0 ? inner.slice(0, space) : inner;
  }
  if (dest === '' || dest.startsWith('#') || dest.includes('://') || dest.startsWith('mailto:')) {
    return { dest: '', next: end + 1, found: true };
  }
  try {
    const decoded = decodeURIComponent(dest);
    if (!hasControl(decoded)) dest = decoded;
  } catch {
    // malformed percent escape stays as written, like Go's failed PathUnescape
  }
  return { dest, next: end + 1, found: dest !== '' };
}

interface TagHit {
  tag: string;
  next: number;
}

function tagAt(line: string, i: number): TagHit | undefined {
  if (i > 0) {
    const prev = String.fromCodePoint(line.codePointAt(i - 1) ?? 0);
    // Look back over a surrogate pair too (cheap: use code point index only for ASCII-ish tags).
    if (WORDISH.test(prev)) return undefined;
  }
  let j = i + 1;
  if (j >= line.length) return undefined;
  const first = String.fromCodePoint(line.codePointAt(j) ?? 0);
  if (!TAG_FIRST.test(first)) return undefined;
  j += first.length;
  while (j < line.length) {
    const ch = String.fromCodePoint(line.codePointAt(j) ?? 0);
    if (!TAG_CHAR.test(ch)) break;
    j += ch.length;
  }
  const tag = line
    .slice(i + 1, j)
    .toLowerCase()
    .replace(/[/-]+$/, '');
  if (tag === '') return undefined;
  return { tag, next: j };
}

function scanLine(
  line: string,
  addLink: (raw: string, kind: ParsedLink['kind']) => void,
  addTag: (tag: string) => void,
): void {
  for (let i = 0; i < line.length;) {
    if (line[i] === '`') {
      let run = 0;
      while (i + run < line.length && line[i + run] === '`') run++;
      const end = codeSpanEnd(line, i + run, run);
      if (end >= 0) {
        i = end;
        continue;
      }
      i += run;
      continue;
    }
    if (line.startsWith('![[', i)) {
      const hit = wikilinkTarget(line, i + 3);
      if (hit) {
        addLink(hit.target, 'embed');
        i = hit.next;
        continue;
      }
      i += 3;
      continue;
    }
    if (line.startsWith('[[', i)) {
      const hit = wikilinkTarget(line, i + 2);
      if (hit) {
        addLink(hit.target, 'wikilink');
        i = hit.next;
        continue;
      }
      i += 2;
      continue;
    }
    if (line[i] === '[') {
      const hit = mdlinkTarget(line, i + 1);
      if (hit && hit.dest !== '') {
        addLink(hit.dest, 'mdlink');
        i = hit.next;
        continue;
      }
      // External/anchor links are not vault links; scan their visible text and skip the destination
      // below at `](` so a `#fragment` in the URL never becomes a tag.
      i++;
      continue;
    }
    if (line[i] === ']' && line[i + 1] === '(') {
      const close = line.indexOf(')', i + 2);
      if (close >= 0) {
        i = close + 1;
        continue;
      }
    }
    if (line[i] === '#') {
      const hit = tagAt(line, i);
      if (hit) {
        addTag(hit.tag);
        i = hit.next;
        continue;
      }
      i++;
      continue;
    }
    i++;
  }
}

function fenceOpen(line: string): { char: string; len: number } | undefined {
  const trimmed = line.replace(/^ +/, '');
  if (line.length - trimmed.length > 3 || trimmed === '') return undefined;
  const c = trimmed[0];
  if (c !== '`' && c !== '~') return undefined;
  let n = 0;
  while (n < trimmed.length && trimmed[n] === c) n++;
  if (n < 3) return undefined;
  return { char: c, len: n };
}

/** Parses one note's links, tags and frontmatter aliases (the TS twin of vault.Parse). */
export function parseNote(content: string): ParsedNote {
  const aliases = frontmatterAliases(content);
  const tags: string[] = [];
  const tagSeen = new Set<string>();
  const addTag = (t: string) => {
    if (t === '' || tagSeen.has(t)) return;
    tagSeen.add(t);
    tags.push(t);
  };
  for (const t of frontmatterTags(content)) addTag(t);

  const links: ParsedLink[] = [];
  const linkSeen = new Set<string>();
  const addLink = (raw: string, kind: ParsedLink['kind']) => {
    if (raw === '') return;
    const key = `${kind}\u0000${raw}`;
    if (linkSeen.has(key)) return;
    linkSeen.add(key);
    links.push({ dst_raw: raw, kind });
  };

  const fm = parseFrontmatter(content);
  const body = content.slice(fm.bodyStart).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of body.split('\n')) {
    const fence = fenceOpen(line);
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
    scanLine(line, addLink, addTag);
  }
  return { links, tags, aliases };
}

/** Every indexed link in a note (deduped, kinds wikilink/embed/mdlink). */
export function scanLinks(content: string): ParsedLink[] {
  return parseNote(content).links;
}

/** Frontmatter aliases only, for the device link index. */
export function scanAliases(content: string): string[] {
  return frontmatterAliases(content);
}
