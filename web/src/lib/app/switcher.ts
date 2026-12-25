/**
 * Fuzzy title matching for the quick switcher (S6b, G2, D98): pure logic. Tiers, best first: the whole
 * title, the title's start, the start of a word in the title (or a path segment), anywhere in the title
 * or path, then a subsequence of the title's letters. Equal tiers go to the more recently updated note,
 * then the title and path alphabetically, so one vault always lists the same way.
 */
import { foldText } from './commands';

export interface SwitcherNote {
  path: string;
  title: string;
  updatedAt: number;
}

export interface SwitcherMatch {
  note: SwitcherNote;
  score: number;
}

/** 0 for an empty query (every note matches), 1 to 5 for a match, null when the note does not match. */
export function fuzzyScore(query: string, title: string, path = ''): number | null {
  const q = foldText(query.trim());
  if (q === '') return 0;
  const t = foldText(title);
  if (t === q) return 5;
  if (t.startsWith(q)) return 4;
  const p = foldText(path);
  const words = `${t} ${p}`.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.some((w) => w.startsWith(q))) return 3;
  if (t.includes(q)) return 2;
  if (p.includes(q)) return 2;
  // A subsequence of the title's letters, e.g. "ldw" for "Lamplit doorway".
  let i = 0;
  for (const ch of t) {
    if (ch === q[i]) i++;
    if (i === q.length) return 1;
  }
  return null;
}

/** Ranks the notes for the switcher's query and returns at most `limit` of them. */
export function switcherNotes(
  query: string,
  notes: readonly SwitcherNote[],
  limit = 7,
): SwitcherNote[] {
  const matches: SwitcherMatch[] = [];
  for (const note of notes) {
    const score = fuzzyScore(query, note.title, note.path);
    if (score !== null) matches.push({ note, score });
  }
  matches.sort(
    (a, b) =>
      b.score - a.score ||
      b.note.updatedAt - a.note.updatedAt ||
      a.note.title.localeCompare(b.note.title) ||
      a.note.path.localeCompare(b.note.path),
  );
  return matches.slice(0, limit).map((m) => m.note);
}
