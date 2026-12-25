/**
 * The device search index (S6b, G1, D79, D98): plain TypeScript over the replica, no library and no FTS
 * on the device. Every note's title, path and tags are indexed; the body is indexed only for the notes
 * this device holds (the index is always whole, the bodies are a cache). So search works offline and an
 * offline-created note is findable before it syncs, while a medium phone honestly covers the bodies it
 * holds. The `[[` picker reads the same index and the same ranking.
 *
 * A query is the AND of its plain words, with the last word treated as a prefix so live results keep up
 * with typing, plus two operators: `tag:<tag>` (exact tag, as the drawer's tag filter) and
 * `path:<text>` (the path contains the text). The Folder and Tag chips are filters on top.
 */

export interface SearchDoc {
  path: string;
  title: string;
  tags: readonly string[];
  updatedAt: number;
  /** The note body when this device holds it; null or undefined when it does not. */
  body?: string | null;
  /** True for a tombstone; it is not indexed. */
  deleted?: boolean;
}

export interface ParsedQuery {
  /** Plain words, folded and deduplicated, in the order typed. */
  terms: string[];
  /** `tag:` operators. */
  tags: string[];
  /** `path:` operators. */
  paths: string[];
}

export interface SnippetPart {
  text: string;
  hit: boolean;
}

export interface SearchHit {
  path: string;
  title: string;
  tags: string[];
  updatedAt: number;
  /** The body window around the first hit, marked; empty when no plain word hit the body. */
  snippet: SnippetPart[];
  score: number;
  /** True when every plain word appears in the title. */
  titleHit: boolean;
}

export interface SearchOptions {
  folder?: string | null;
  tag?: string | null;
  limit?: number;
}

const DEFAULT_LIMIT = 20;
/** Words kept on either side of the first hit in a snippet: 4 before, 8 after. */
const BEFORE = 4;
const AFTER = 8;
const WORD = /[\p{L}\p{N}]+/gu;

export function fold(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Splits text into folded words. */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(WORD)) out.push(fold(m[0]));
  return out;
}

/** Reads a search box's text: plain words plus the `tag:` and `path:` operators. */
export function parseQuery(text: string): ParsedQuery {
  const terms: string[] = [];
  const tags: string[] = [];
  const paths: string[] = [];
  for (const raw of text.split(/\s+/)) {
    const token = raw.trim();
    if (token === '') continue;
    const lower = fold(token);
    if (lower.startsWith('tag:')) {
      const value = lower
        .slice(4)
        .replace(/^#/, '')
        .replace(/[-/]+$/, '');
      if (value !== '' && !tags.includes(value)) tags.push(value);
      continue;
    }
    if (lower.startsWith('path:')) {
      const value = lower.slice(5).replace(/^\/+/, '').replace(/\/+$/, '');
      if (value !== '' && !paths.includes(value)) paths.push(value);
      continue;
    }
    for (const w of words(lower)) if (!terms.includes(w)) terms.push(w);
  }
  return { terms, tags, paths };
}

/** Whether the parsed query says nothing at all. */
export function isEmptyQuery(q: ParsedQuery): boolean {
  return q.terms.length === 0 && q.tags.length === 0 && q.paths.length === 0;
}

function wordHits(word: string, terms: readonly string[], prefixLast: boolean): boolean {
  for (let i = 0; i < terms.length; i++) {
    const t = terms[i];
    if (word === t) return true;
    if (prefixLast && i === terms.length - 1 && word.startsWith(t)) return true;
  }
  return false;
}

/**
 * Splits `text` into plain and marked parts: a word is a hit when it equals a term, or starts with the
 * last term (the prefix rule the index uses). Adjacent parts with the same mark merge.
 */
export function markParts(
  text: string,
  terms: readonly string[],
  prefixLast = true,
): SnippetPart[] {
  if (terms.length === 0) return text === '' ? [] : [{ text, hit: false }];
  const parts: SnippetPart[] = [];
  const push = (t: string, hit: boolean): void => {
    if (t === '') return;
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += t;
    else parts.push({ text: t, hit });
  };
  let at = 0;
  for (const m of text.matchAll(WORD)) {
    const start = m.index ?? 0;
    push(text.slice(at, start), false);
    push(m[0], wordHits(fold(m[0]), terms, prefixLast));
    at = start + m[0].length;
  }
  push(text.slice(at), false);
  return parts;
}

/** The plain text of marked parts, for accessible labels and tests. */
export function plainText(parts: readonly SnippetPart[]): string {
  return parts.map((p) => p.text).join('');
}

interface WordSpan {
  word: string;
  start: number;
  end: number;
}

interface Indexed {
  doc: SearchDoc;
  titleFold: string;
  pathFold: string;
  tagsFold: string[];
  flat: string;
  spans: WordSpan[];
  /** Every folded word in this note (title, path, tags and the held body). */
  terms: Set<string>;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function spansOf(flat: string): WordSpan[] {
  const spans: WordSpan[] = [];
  for (const m of flat.matchAll(WORD)) {
    const start = m.index ?? 0;
    spans.push({ word: fold(m[0]), start, end: start + m[0].length });
  }
  return spans;
}

/** The body window around the first word that hits a term, marked; empty when no word hits. */
function snippetFor(
  flat: string,
  spans: readonly WordSpan[],
  terms: readonly string[],
): SnippetPart[] {
  if (flat === '' || terms.length === 0) return [];
  let first = -1;
  for (let i = 0; i < spans.length; i++) {
    if (wordHits(spans[i].word, terms, true)) {
      first = i;
      break;
    }
  }
  if (first < 0) return [];
  const from = Math.max(0, first - BEFORE);
  const to = Math.min(spans.length, first + AFTER + 1);
  const start = spans[from].start;
  const end = spans[to - 1].end;
  const before = from > 0 ? '… ' : '';
  const after = to < spans.length ? ' …' : '';
  const parts = markParts(flat.slice(start, end), terms);
  if (before !== '') parts.unshift({ text: before, hit: false });
  if (after !== '') parts.push({ text: after, hit: false });
  return parts;
}

/**
 * The device search index. One instance per app session; `set` replaces a note and `delete` forgets
 * it, so it stays in step with the replica as notes are opened, written offline, pulled or evicted.
 */
export class DeviceSearchIndex {
  private entries = new Map<string, Indexed>();
  /** Folded word -> paths holding it. */
  private byTerm = new Map<string, Set<string>>();

  /** Every live note currently indexed. */
  docs(): SearchDoc[] {
    return [...this.entries.values()].map((d) => d.doc);
  }

  size(): number {
    return this.entries.size;
  }

  /**
   * Many notes at once: the fast path for the first build and for a batch pull. One note on a path
   * being replaced is dropped and re-indexed by `set`.
   */
  load(docs: readonly SearchDoc[]): void {
    for (const d of docs) this.set(d);
  }

  clear(): void {
    this.entries.clear();
    this.byTerm.clear();
  }

  delete(path: string): void {
    const old = this.entries.get(path);
    if (!old) return;
    for (const t of old.terms) {
      const set = this.byTerm.get(t);
      if (!set) continue;
      set.delete(path);
      if (set.size === 0) this.byTerm.delete(t);
    }
    this.entries.delete(path);
  }

  /** Adds or replaces one note. Tombstones and `_ink/` notes are not indexed. */
  set(doc: SearchDoc): void {
    this.delete(doc.path);
    if (doc.deleted || doc.path.startsWith('_ink/')) return;
    const titleFold = fold(doc.title);
    const pathFold = fold(doc.path);
    const tagsFold = doc.tags.map(fold);
    const held = typeof doc.body === 'string';
    const flat = held ? collapse(doc.body as string) : '';
    const spans = held ? spansOf(flat) : [];
    const terms = new Set<string>([
      ...words(titleFold),
      ...words(pathFold),
      ...tagsFold.flatMap(words),
      ...spans.map((s) => s.word),
    ]);
    this.entries.set(doc.path, { doc, titleFold, pathFold, tagsFold, flat, spans, terms });
    for (const t of terms) {
      let set = this.byTerm.get(t);
      if (!set) {
        set = new Set();
        this.byTerm.set(t, set);
      }
      set.add(doc.path);
    }
  }

  /** Paths holding a word exactly, or (when `prefix`) any word starting with it. */
  private lookup(term: string, prefix: boolean): Set<string> {
    if (!prefix) return this.byTerm.get(term) ?? new Set();
    const out = new Set<string>();
    for (const [word, set] of this.byTerm) {
      if (!word.startsWith(term)) continue;
      for (const p of set) out.add(p);
    }
    return out;
  }

  search(text: string, opts: SearchOptions = {}): SearchHit[] {
    return this.run(parseQuery(text), opts, false);
  }

  /**
   * Body-word matches for the `[[` picker: the plain words of `text`, no operators, no chips, and only
   * notes whose held body hits (so a title-only match stays a title match).
   */
  bodyMatches(text: string, limit = 8): SearchHit[] {
    return this.run(parseQuery(text), { limit }, true);
  }

  private run(q: ParsedQuery, opts: SearchOptions, bodyOnly: boolean): SearchHit[] {
    const folder = opts.folder ? fold(opts.folder).replace(/\/+$/, '') : '';
    const tagChip = opts.tag ? fold(opts.tag).replace(/^#/, '') : '';
    const limit = opts.limit ?? DEFAULT_LIMIT;
    if (
      q.terms.length === 0 &&
      (bodyOnly || (q.tags.length === 0 && q.paths.length === 0 && !folder && !tagChip))
    ) {
      return [];
    }

    // Narrow to the notes holding every plain word (a prefix on the last one).
    let candidates: Set<string> | null = null;
    for (let i = 0; i < q.terms.length; i++) {
      const set = this.lookup(q.terms[i], i === q.terms.length - 1);
      if (candidates === null) {
        candidates = new Set(set);
      } else {
        for (const p of [...candidates]) if (!set.has(p)) candidates.delete(p);
      }
      if (candidates.size === 0) return [];
    }
    const pool = candidates ?? new Set(this.entries.keys());

    const hits: SearchHit[] = [];
    for (const path of pool) {
      const d = this.entries.get(path);
      if (!d) continue;
      if (folder !== '' && d.pathFold !== folder && !d.pathFold.startsWith(`${folder}/`)) continue;
      if (tagChip !== '' && !d.tagsFold.includes(tagChip)) continue;
      if (q.tags.some((t) => !d.tagsFold.includes(t))) continue;
      if (q.paths.some((p) => !d.pathFold.includes(p))) continue;
      // Operators and chips alone select; no plain word means nothing to show in a result list.
      if (q.terms.length === 0) {
        hits.push({
          path: d.doc.path,
          title: d.doc.title,
          tags: [...d.doc.tags],
          updatedAt: d.doc.updatedAt,
          snippet: [],
          score: 1,
          titleHit: false,
        });
        continue;
      }
      const snippet = snippetFor(d.flat, d.spans, q.terms);
      if (bodyOnly && snippet.length === 0) continue;
      let score = 0;
      let titleHit = true;
      for (const t of q.terms) {
        const inTitle = d.titleFold.includes(t);
        if (inTitle) score += 3;
        else {
          titleHit = false;
          score += 1;
        }
      }
      hits.push({
        path: d.doc.path,
        title: d.doc.title,
        tags: [...d.doc.tags],
        updatedAt: d.doc.updatedAt,
        snippet,
        score,
        titleHit,
      });
    }
    hits.sort(
      (a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.path.localeCompare(b.path),
    );
    return hits.slice(0, limit);
  }
}

/**
 * The meaning index's neighbours for the Search screen (D100): the notes closest to the anchor note,
 * without any already listed as a word match, capped at `limit`. The server's answer is already ranked;
 * this only drops what the list above already shows.
 */
export function filterRelated<T extends { path: string }>(
  hits: readonly { path: string }[],
  related: readonly T[],
  limit = 3,
): T[] {
  const shown = new Set(hits.map((h) => h.path));
  const out: T[] = [];
  for (const r of related) {
    if (shown.has(r.path)) continue;
    shown.add(r.path);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}
