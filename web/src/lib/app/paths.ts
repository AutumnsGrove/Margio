/** Vault path helpers shared by the shell: the title is the filename (G22, D65). */
import { parseFrontmatter } from '../frontmatter';
export function titleOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  return base.replace(/\.md$/i, '');
}

export function folderOf(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
}

/** Today as YYYY-MM-DD in the device's zone, for the D35 `updated` stamp on an explicit Tidy action. */
export function todayISO(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The comparison key two paths must not share (server: folder-equivalent, D62). */
export function foldPath(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/** A short plain-text preview of a note body (frontmatter dropped, whitespace collapsed). */
export function previewText(content: string, limit = 110): string {
  const fm = parseFrontmatter(content);
  const body = content.slice(fm.bodyStart).replace(/\s+/g, ' ').trim();
  return body.slice(0, limit).trimEnd();
}

export type RenameTarget = { ok: true; path: string; title: string } | { ok: false; error: string };

/**
 * Works out the new path for a note renamed to `rawTitle` (G22: the title is the filename, D70). The
 * folder stays put; a typed `.md` is dropped; the title is NFC, trimmed, single-line and cannot contain a
 * path separator. The result is checked against the vault's path limit (docs/BUILD.md §6).
 */
export function renameTarget(path: string, rawTitle: string): RenameTarget {
  let title = rawTitle.normalize('NFC').trim();
  if (title.toLowerCase().endsWith('.md')) title = title.slice(0, -3).trim();
  if (title === '') return { ok: false, error: 'A note needs a title.' };
  if (title === '.' || title === '..') return { ok: false, error: 'That is not a note title.' };
  if (/[\\/]/.test(title)) return { ok: false, error: 'A title cannot contain / or \\.' };
  if (/[\u0000-\u001f\u007f]/.test(title)) {
    return { ok: false, error: 'A title cannot contain control characters.' };
  }
  const folder = folderOf(path);
  const next = `${folder ? `${folder}/` : ''}${title}.md`;
  if (new TextEncoder().encode(next).length > 512) {
    return { ok: false, error: 'That title is too long.' };
  }
  return { ok: true, path: next, title };
}
