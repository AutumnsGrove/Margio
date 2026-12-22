/**
 * Version history helpers (S8b, G3): line diffs between two versions of a note, the version list's
 * labels and the short dates the history and trash screens show. Pure, so Vitest pins the formatting.
 */
import { diffLines, splitLines } from '../sync/merge3';

export type DiffMark = '+' | '-' | '=' | '…';

export interface DiffLine {
  mark: DiffMark;
  text: string;
}

function trimContext(lines: DiffLine[], context: number): DiffLine[] {
  const out: DiffLine[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].mark !== '=') {
      out.push(lines[i++]);
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].mark === '=') j++;
    const run = lines.slice(i, j);
    if (run.length <= context * 2 + 1) {
      out.push(...run);
    } else {
      out.push(...run.slice(0, context));
      out.push({ mark: '…', text: '' });
      out.push(...run.slice(run.length - context));
    }
    i = j;
  }
  return out;
}

/**
 * The line diff between a version and the one before it. `previous` null means the first version: every
 * line is an addition. Long unchanged stretches collapse to an ellipsis with a few lines of context.
 */
export function versionDiff(previous: string | null, current: string, context = 3): DiffLine[] {
  const cur = splitLines(current);
  if (previous === null) {
    return cur.map((text) => ({ mark: '+' as const, text: stripNl(text) }));
  }
  const base = splitLines(previous);
  const hunks = diffLines(base, cur);
  if (hunks.length === 0) return [];
  const lines: DiffLine[] = [];
  let at = 0;
  for (const h of hunks) {
    for (let i = at; i < h.start; i++) lines.push({ mark: '=', text: stripNl(base[i]) });
    for (let i = h.start; i < h.end; i++) lines.push({ mark: '-', text: stripNl(base[i]) });
    for (const l of h.lines) lines.push({ mark: '+', text: stripNl(l) });
    at = h.end;
  }
  for (let i = at; i < base.length; i++) lines.push({ mark: '=', text: stripNl(base[i]) });
  return trimContext(lines, context);
}

function stripNl(line: string): string {
  return line.endsWith('\n') ? line.slice(0, -1) : line;
}

export function diffCounts(diff: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of diff) {
    if (l.mark === '+') added++;
    else if (l.mark === '-') removed++;
  }
  return { added, removed };
}

/** A short human label for a version's kind (the server's LogKind). */
export function versionKindLabel(kind: string): string {
  switch (kind) {
    case 'create':
      return 'Created';
    case 'update':
      return 'Edited';
    case 'restore':
      return 'Restored';
    case 'move':
      return 'Moved';
    case 'delete':
      return 'Deleted';
    case 'append':
      return 'Captured';
    default:
      return kind;
  }
}

/** A short description of a change, from its kind and diff counts. */
export function versionSummary(kind: string, counts: { added: number; removed: number }): string {
  if (kind === 'create') return 'First version';
  if (kind === 'move') return 'Moved in the vault';
  if (counts.added === 0 && counts.removed === 0) return 'No line changes';
  const bits: string[] = [];
  if (counts.added > 0) bits.push(`+${counts.added}`);
  if (counts.removed > 0) bits.push(`−${counts.removed}`);
  return `${bits.join(' ')} lines`;
}

/** Who made a version: this device by name, or the server's reserved attributions by what they are. */
export function deviceLabel(device: string, selfId: string, selfName: string): string {
  if (device === '') return 'Unknown device';
  if (device === selfId) return selfName;
  if (device === 'fs') return 'Changed on disk';
  if (device === 'import') return 'Imported';
  if (device === 'rename') return 'Renamed links';
  if (device === 'reindex') return 'Reindexed';
  return 'Another device';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * A short date for history and trash rows: "Today 09:41", "Yesterday 18:02", "Dec 2" (with the year when
 * it is another year). Calendar days are the device's local days.
 */
export function formatWhen(tsMs: number, nowMs: number = Date.now()): string {
  const d = new Date(tsMs);
  const n = new Date(nowMs);
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const dayOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((dayOf(n) - dayOf(d)) / 86_400_000);
  if (diffDays === 0) return `Today ${hhmm}`;
  if (diffDays === 1) return `Yesterday ${hhmm}`;
  const base = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === n.getFullYear() ? base : `${base}, ${d.getFullYear()}`;
}
