/**
 * The `[[` / `![[` picker and `#` tag autocomplete helpers (D88, D89): pure logic for detecting the
 * trigger under the cursor, ranking and merging local + FTS5 results, choosing the inserted target, and
 * working out where a dangling link's note is created. No DOM and no Svelte.
 */
export interface LinkTrigger {
  kind: 'link' | 'tag';
  /** Where the replacement starts (the `[[`, `![[` or `#`). */
  start: number;
  /** The cursor position the query ends at. */
  end: number;
  /** What has been typed after `[[` / `#`. */
  query: string;
  embed: boolean;
}

export type PickerOptionType = 'note' | 'attachment' | 'create' | 'tag';

export interface PickerOption {
  type: PickerOptionType;
  title: string;
  /** For note/attachment/create: the vault path (the path that will exist for a create row). */
  path?: string;
  folder?: string;
  snippet?: string;
  /** What replaces the trigger's query (a link target without brackets, or a tag without `#`). */
  insert: string;
}

export interface LinkFileLike {
  path: string;
  kind?: string;
}

const WORDISH = /^[\p{L}\p{N}_\-/#]$/u;
const TAG_CHAR = /^[\p{L}\p{N}_\-/]$/u;
const TAG_FIRST = /^[\p{L}_]$/u;

function inInlineCode(line: string, at: number): boolean {
  let i = 0;
  while (i < at) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let run = 0;
    while (i + run < line.length && line[i + run] === '`') run++;
    let j = i + run;
    let close = -1;
    while (j < line.length) {
      if (line[j] !== '`') {
        j++;
        continue;
      }
      let n = 0;
      while (j + n < line.length && line[j + n] === '`') n++;
      if (n === run) {
        close = j + n;
        break;
      }
      j += n;
    }
    if (close < 0) {
      // An unmatched run is literal; if the cursor is past it keep scanning after the run.
      i += run;
      continue;
    }
    if (at > i && at < close) return true;
    i = close;
  }
  return false;
}

/**
 * Reads the trigger ending at `col` of one line: an unclosed `[[`/`![[` (outside inline code, with no
 * `|`, `#`, `^` or `]]` since it opened) or a `#tag` being typed after a delimiter. Returns undefined
 * when the cursor is not in one.
 */
export function triggerAtCol(line: string, col: number): LinkTrigger | undefined {
  if (col < 0 || col > line.length) return undefined;
  if (inInlineCode(line, col)) return undefined;

  // The nearest unclosed [[ / ![[ before the cursor on this line, skipping inline code.
  let open = -1;
  let openEmbed = false;
  for (let i = 0; i < col;) {
    if (line[i] === '`') {
      let run = 0;
      while (i + run < line.length && line[i + run] === '`') run++;
      let j = i + run;
      let close = -1;
      while (j < line.length) {
        if (line[j] !== '`') {
          j++;
          continue;
        }
        let n = 0;
        while (j + n < line.length && line[j + n] === '`') n++;
        if (n === run) {
          close = j + n;
          break;
        }
        j += n;
      }
      if (close >= 0 && close <= col) {
        i = close;
        continue;
      }
      i += run;
      continue;
    }
    const hit = line.startsWith('![[', i) ? 3 : line.startsWith('[[', i) ? 2 : 0;
    if (hit > 0) {
      const closeAt = line.indexOf(']]', i + hit);
      let nextOpen = -1;
      for (let j = i + hit; j < line.length;) {
        if (line.startsWith('![[', j) || line.startsWith('[[', j)) {
          nextOpen = j;
          break;
        }
        j++;
      }
      const closed = closeAt >= 0 && (nextOpen < 0 || closeAt < nextOpen);
      if (closed) {
        if (closeAt < col) {
          i = closeAt + 2;
          continue;
        }
        // The cursor is inside a link that already has its `]]` after it: not an open trigger.
        return undefined;
      }
      open = hit === 3 ? i + 1 : i;
      openEmbed = hit === 3;
      break;
    }
    i++;
  }
  if (open >= 0) {
    const inner = line.slice(open + 2, col);
    if (/[|#^\]]/.test(inner)) return undefined;
    return {
      kind: 'link',
      start: open - (openEmbed ? 1 : 0),
      end: col,
      query: inner,
      embed: openEmbed,
    };
  }

  // #tag being typed: the # starts a token and what follows is tag chars.
  const before = line.slice(0, col);
  const m = /#([\p{L}\p{N}_\-/]*)$/u.exec(before);
  if (!m) return undefined;
  const hashAt = col - m[0].length;
  const prev = hashAt > 0 ? (Array.from(before.slice(0, hashAt)).pop() ?? '') : '';
  if (prev !== '' && WORDISH.test(prev)) return undefined;
  const typed = m[1];
  if (typed !== '' && !TAG_FIRST.test(Array.from(typed)[0] ?? '')) return undefined;
  if ([...typed].some((c) => !TAG_CHAR.test(c))) return undefined;
  return { kind: 'tag', start: hashAt, end: col, query: typed, embed: false };
}

export interface LinkInsertion {
  from: number;
  to: number;
  insert: string;
}

/** The replacement for an accepted picker row: keeps an existing `]]` if the cursor already sits before one. */
export function insertionFor(opts: {
  doc: string;
  trigger: LinkTrigger;
  insert: string;
}): LinkInsertion {
  const { doc, trigger, insert } = opts;
  if (trigger.kind === 'tag') {
    return { from: trigger.start, to: trigger.end, insert: `#${insert}` };
  }
  const prefix = trigger.embed ? '![[' : '[[';
  const hasClose = doc.slice(trigger.end, trigger.end + 2) === ']]';
  return {
    from: trigger.start,
    to: trigger.end,
    insert: `${prefix}${insert}${hasClose ? '' : ']]'}`,
  };
}

function fold(s: string): string {
  return s.normalize('NFC').toLowerCase();
}

function basename(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? path : path.slice(at + 1);
}

/** The target text that uniquely points at a file: basename when unique, else the vault path. */
export function insertTargetFor(
  path: string,
  kind: string,
  files: readonly LinkFileLike[],
): string {
  const targetKind = kind === 'attachment' ? 'attachment' : 'note';
  const base = kind === 'attachment' ? basename(path) : basename(path).replace(/\.md$/i, '');
  const baseFold = fold(base);
  const collisions = files.filter((f) => {
    const fk = f.kind === 'attachment' ? 'attachment' : 'note';
    if (fk !== targetKind) return false;
    const fBase = fk === 'attachment' ? basename(f.path) : basename(f.path).replace(/\.md$/i, '');
    return fold(fBase) === baseFold && fold(f.path) !== fold(path);
  });
  if (collisions.length === 0) return base;
  return kind === 'attachment' ? path : path.replace(/\.md$/i, '');
}

export type CreateTarget =
  { ok: true; path: string; title: string; target: string } | { ok: false; error: string };

function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * Works out where to create a note for a dangling link target (D89): a path-qualified target creates at
 * that path + `.md`; a bare name creates in the source note's folder (root for a source at top level).
 * NFC, trimmed, validated against the vault path rules; invalid input returns a sentence to show.
 */
export function createTargetFromLink(rawTarget: string, sourcePath: string): CreateTarget {
  const raw = rawTarget.normalize('NFC').trim();
  if (raw === '') return { ok: false, error: 'That link has no note name.' };
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) {
    return { ok: false, error: 'A note name cannot contain control characters or \\.' };
  }
  let title: string;
  let path: string;
  let target: string;
  if (raw.includes('/')) {
    const withoutMd = raw.replace(/\.md$/i, '');
    const parts = withoutMd.split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..' || p.trim() !== p)) {
      return { ok: false, error: 'That link path is not a valid note path.' };
    }
    path = `${withoutMd}.md`;
    title = withoutMd.slice(withoutMd.lastIndexOf('/') + 1);
    target = withoutMd;
  } else {
    title = raw.replace(/\.md$/i, '').trim();
    if (title === '' || title === '.' || title === '..') {
      return { ok: false, error: 'A note needs a name.' };
    }
    const at = sourcePath.lastIndexOf('/');
    const folder = at < 0 ? '' : sourcePath.slice(0, at);
    path = folder ? `${folder}/${title}.md` : `${title}.md`;
    target = title;
  }
  if (title === '') return { ok: false, error: 'A note needs a name.' };
  if (utf8Length(path) > 512) return { ok: false, error: 'That note path is too long.' };
  return { ok: true, path, title, target };
}

export interface PickerNote {
  path: string;
  title: string;
  updated_at?: number;
}

export interface PickerAttachment {
  path: string;
}

export interface RemoteResult {
  path: string;
  title: string;
  snippet: string;
}

function noteScore(query: string, note: PickerNote): number {
  const q = fold(query.trim());
  if (q === '') return 0;
  const title = fold(note.title);
  const path = fold(note.path);
  if (title === q) return 1;
  if (title.startsWith(q)) return 2;
  if (title.includes(q)) return 3;
  if (path.includes(q)) return 4;
  return 0;
}

/** Local note matches by title/path, exact title first; an empty query returns recent notes. */
export function localNoteOptions(
  query: string,
  notes: readonly PickerNote[],
  files: readonly LinkFileLike[],
  limit = 12,
): PickerOption[] {
  const q = query.trim();
  const ranked: { note: PickerNote; score: number }[] = [];
  for (const n of notes) {
    const score = noteScore(q, n);
    if (q === '' || score > 0) ranked.push({ note: n, score });
  }
  ranked.sort((a, b) => {
    if (q === '') return (b.note.updated_at ?? 0) - (a.note.updated_at ?? 0);
    return (
      a.score - b.score ||
      (b.note.updated_at ?? 0) - (a.note.updated_at ?? 0) ||
      a.note.title.localeCompare(b.note.title)
    );
  });
  return ranked.slice(0, limit).map(({ note }) => {
    const at = note.path.lastIndexOf('/');
    return {
      type: 'note' as const,
      title: note.title,
      path: note.path,
      folder: at < 0 ? '' : note.path.slice(0, at),
      insert: insertTargetFor(note.path, 'note', files),
    };
  });
}

/** Attachment matches by filename/path, for `![[` (or a query with a file extension). */
export function localAttachmentOptions(
  query: string,
  attachments: readonly PickerAttachment[],
  files: readonly LinkFileLike[],
  limit = 12,
): PickerOption[] {
  const q = fold(query.trim());
  const matches: PickerAttachment[] = [];
  for (const a of attachments) {
    const f = fold(a.path);
    if (q === '' || f.includes(q) || fold(basename(a.path)).includes(q)) matches.push(a);
  }
  matches.sort(
    (a, b) => basename(a.path).localeCompare(basename(b.path)) || a.path.localeCompare(b.path),
  );
  return matches.slice(0, limit).map((a) => {
    const at = a.path.lastIndexOf('/');
    return {
      type: 'attachment' as const,
      title: basename(a.path),
      path: a.path,
      folder: at < 0 ? '' : a.path.slice(0, at),
      insert: insertTargetFor(a.path, 'attachment', files),
    };
  });
}

/** Merges FTS5 remote results into the local options, deduped by path, local matches first (D89). */
export function mergePickerOptions(
  local: readonly PickerOption[],
  remote: readonly RemoteResult[],
  files: readonly LinkFileLike[],
  limit = 12,
): PickerOption[] {
  const out: PickerOption[] = [...local];
  const seen = new Set(out.map((o) => `${o.type}\u0000${o.path ?? ''}`));
  for (const r of remote) {
    const key = `note\u0000${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const at = r.path.lastIndexOf('/');
    out.push({
      type: 'note',
      title: r.title,
      path: r.path,
      folder: at < 0 ? '' : r.path.slice(0, at),
      snippet: r.snippet,
      insert: insertTargetFor(r.path, 'note', files),
    });
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** Adds the create-new row (only when the typed name matches no existing note or alias) at the tail. */
export function withCreateOption(
  options: readonly PickerOption[],
  query: string,
  sourcePath: string,
  limit = 12,
): PickerOption[] {
  const create = createTargetFromLink(query, sourcePath);
  if (!create.ok) return [...options];
  const existing = options.slice(0, Math.max(limit - 1, 0));
  return [
    ...existing,
    {
      type: 'create',
      title: `Create note "${query.trim()}"`,
      path: create.path,
      insert: create.target,
    },
  ];
}

/** Merges local + remote options and pins the create-new row at the tail when offered (D89). */
export function finalPickerOptions(
  local: readonly PickerOption[],
  remote: readonly RemoteResult[],
  files: readonly LinkFileLike[],
  create: PickerOption | undefined,
  limit = 12,
): PickerOption[] {
  const merged = mergePickerOptions(local, remote, files, limit);
  if (!create) return merged;
  return [...merged.slice(0, Math.max(limit - 1, 0)), create];
}
