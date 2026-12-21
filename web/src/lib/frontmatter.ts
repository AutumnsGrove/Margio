/**
 * YAML-ish frontmatter properties for the properties editor (docs/BUILD.md §3, D35, D65).
 *
 * The block is never re-serialised as a whole: editing one value rewrites only that property's lines, and
 * removing one deletes only those lines. Unknown keys and their positions are left verbatim. The app owns
 * exactly four keys — created, updated, tags, aliases (`APP_OWNED_KEYS`) — and `tidyFrontmatter` may sort
 * those into a fixed order and set the dates; that is the only automatic rewrite, and it is a version. A
 * malformed block (no closing `---`) is not frontmatter at all: callers show it as text.
 */

export const APP_OWNED_KEYS = ['created', 'updated', 'tags', 'aliases'] as const;
export type AppOwnedKey = (typeof APP_OWNED_KEYS)[number];

export interface Property {
  key: string;
  /** The raw value text: a scalar's text, or a list's items joined by newline (see `items`). */
  value: string;
  /** True when the value is a YAML list (block `- item` lines or inline `[a, b]`). */
  list: boolean;
  /** Items for a list; the scalar value as a one-element array otherwise. */
  items: string[];
  /** True when a list was written inline (`[a, b]`) rather than as block lines. */
  inlineList: boolean;
  /** Character offsets of the whole property (from its first line's start to the end of its last line, including
   *  the trailing newline). */
  start: number;
  end: number;
  /** 0-based line index of the property's first line. */
  line: number;
}

export interface Frontmatter {
  /** Character offset where the frontmatter block ends (after the closing `---` line's newline), else 0. */
  bodyStart: number;
  /** The closing `---` line's start offset (where a new property is inserted), undefined without a block. */
  insertAt?: number;
  properties: Property[];
}

function unquote(raw: string): string {
  const s = raw.trim();
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    return s.slice(1, -1);
  }
  return s;
}

/** Quotes a scalar only when YAML would otherwise misread it. */
export function quoteScalar(value: string): string {
  if (value === '') return '""';
  const needs =
    /^\s|\s$/.test(value) ||
    /:\s|:$|\s#/.test(value) ||
    /^[-?[\]{}&*!|>'"%@`]/.test(value) ||
    value.includes('\n');
  return needs ? JSON.stringify(value) : value;
}

function parseInlineList(raw: string): string[] | undefined {
  const s = raw.trim();
  if (!(s.startsWith('[') && s.endsWith(']'))) return undefined;
  const inner = s.slice(1, -1).trim();
  if (inner === '') return [];
  return inner.split(',').map((x) => unquote(x));
}

/** Reads the frontmatter block at the top of `text`, or reports that there is none. */
export function parseFrontmatter(text: string): Frontmatter {
  if (!text.startsWith('---')) return { bodyStart: 0, properties: [] };
  const lines = text.split('\n');
  if (lines[0].replace(/\r$/, '').trim() !== '---') return { bodyStart: 0, properties: [] };
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].replace(/\r$/, '').trim() === '---') {
      close = i;
      break;
    }
  }
  if (close < 0) return { bodyStart: 0, properties: [] };

  const lineOffsets: number[] = [];
  let off = 0;
  for (const l of lines) {
    lineOffsets.push(off);
    off += l.length + 1;
  }
  const props: Property[] = [];
  for (let i = 1; i < close; i++) {
    const startLine = i;
    const line = lines[i].replace(/\r$/, '');
    const m = /^([A-Za-z0-9_-]+)\s*:(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const rest = m[2].trim();
    let endLine = i;
    let value = unquote(rest);
    let list = false;
    let items: string[] = [];
    let inlineList = false;
    if (rest === '') {
      // Possibly a block list: following `- item` lines.
      const collected: string[] = [];
      let j = i + 1;
      while (j < close && /^\s*-\s+/.test(lines[j])) {
        collected.push(unquote(lines[j].replace(/^\s*-\s+/, '').replace(/\r$/, '')));
        j++;
      }
      if (collected.length > 0) {
        list = true;
        items = collected;
        value = collected.join('\n');
        endLine = j - 1;
        i = endLine;
      }
    } else {
      const inline = parseInlineList(rest);
      if (inline) {
        list = true;
        inlineList = true;
        items = inline;
        value = inline.join('\n');
      } else {
        items = [value];
      }
    }
    props.push({
      key,
      value,
      list,
      items,
      inlineList,
      start: lineOffsets[startLine],
      end: endLine + 1 < lineOffsets.length ? lineOffsets[endLine + 1] : text.length,
      line: startLine + 1,
    });
  }
  return {
    bodyStart: close + 1 < lineOffsets.length ? lineOffsets[close + 1] : text.length,
    insertAt: lineOffsets[close],
    properties: props,
  };
}

/** True when the text begins with a `---` line that never closes (shown as text, not props). */
export function hasMalformedFrontmatter(text: string): boolean {
  if (!/^---\r?\n/.test(text)) return false;
  const fm = parseFrontmatter(text);
  return fm.bodyStart === 0;
}

function formatProperty(key: string, value: string | string[], inlineList: boolean): string {
  if (Array.isArray(value)) {
    if (inlineList) return `${key}: [${value.map(quoteScalar).join(', ')}]`;
    if (value.length === 0) return `${key}:`;
    return `${key}:\n${value.map((v) => `  - ${quoteScalar(v)}`).join('\n')}`;
  }
  return `${key}: ${quoteScalar(value)}`;
}

function normalize(text: string): string {
  // Internally work in LF; CRLF documents are converted back at the boundary.
  return text.replace(/\r\n/g, '\n');
}

/** Sets (or adds) one property, rewriting only that property's lines. */
export function setProperty(text: string, key: string, value: string | string[]): string {
  const crlf = text.includes('\r\n');
  const t = normalize(text);
  const fm = parseFrontmatter(t);
  const next = formatProperty(key, value, false);
  let out: string;
  const existing = fm.properties.find((p) => p.key === key);
  if (existing) {
    const hadNewline = t.slice(existing.start, existing.end).endsWith('\n');
    out = t.slice(0, existing.start) + next + (hadNewline ? '\n' : '') + t.slice(existing.end);
  } else if (fm.insertAt !== undefined) {
    out = t.slice(0, fm.insertAt) + next + '\n' + t.slice(fm.insertAt);
  } else {
    out = `---\n${next}\n---\n${t}`;
  }
  return crlf ? out.replace(/\n/g, '\r\n') : out;
}

/** Removes one property's lines; returns the text unchanged when the key is absent. */
export function removeProperty(text: string, key: string): string {
  const crlf = text.includes('\r\n');
  const t = normalize(text);
  const fm = parseFrontmatter(t);
  const existing = fm.properties.find((p) => p.key === key);
  if (!existing) return text;
  const out = t.slice(0, existing.start) + t.slice(existing.end);
  return crlf ? out.replace(/\n/g, '\r\n') : out;
}

/**
 * The one automatic rewrite the app may make (D35, D65): the owned keys are moved to the end of the block
 * in their fixed order (created, updated, tags, aliases) with `updated` set to `now`. Every other line in
 * the block — comments, blank lines, keys the reader does not recognise, continuation lines of a block
 * scalar — is kept byte-for-byte, in place; only the spans of the four owned properties are lifted out.
 * Returns the text unchanged when it already matches.
 */
export function tidyFrontmatter(text: string, now: string): string {
  if (hasMalformedFrontmatter(text)) return text;
  const crlf = text.includes('\r\n');
  const t = normalize(text);
  const fm = parseFrontmatter(t);
  const owned = new Set<string>(APP_OWNED_KEYS);
  const ownedProps = fm.properties.filter((p) => owned.has(p.key));
  const ownedByKey = new Map<string, Property>();
  for (const p of ownedProps) ownedByKey.set(p.key, p);

  const rendered = new Map<string, string>();
  const created = ownedByKey.get('created');
  if (created) rendered.set('created', formatProperty('created', created.value, false));
  rendered.set('updated', formatProperty('updated', now, false));
  for (const key of ['tags', 'aliases'] as const) {
    const p = ownedByKey.get(key);
    if (p) rendered.set(key, formatProperty(key, p.items, p.inlineList));
  }
  const ownedLines: string[] = [];
  for (const key of APP_OWNED_KEYS) {
    const line = rendered.get(key);
    if (line !== undefined) ownedLines.push(line);
  }

  if (fm.insertAt === undefined) {
    const next = `---\n${ownedLines.join('\n')}\n---\n${t}`;
    const out = crlf ? next.replace(/\n/g, '\r\n') : next;
    return out === text ? text : out;
  }

  // The raw block between the opening and closing `---`, minus the owned properties' spans.
  const blockStart = t.indexOf('\n') + 1;
  const blockEnd = fm.insertAt;
  let kept = '';
  let pos = blockStart;
  for (const p of [...ownedProps].sort((a, b) => a.start - b.start)) {
    kept += t.slice(pos, p.start);
    pos = p.end;
  }
  kept += t.slice(pos, blockEnd);
  if (kept !== '' && !kept.endsWith('\n')) kept += '\n';
  const block = `${kept}${ownedLines.join('\n')}${ownedLines.length > 0 ? '\n' : ''}`;
  const next = `${t.slice(0, blockStart)}${block}${t.slice(blockEnd)}`;
  const out = crlf ? next.replace(/\n/g, '\r\n') : next;
  return out === text ? text : out;
}
