/**
 * Line-based three-way merge for the sync client (D2, docs/BUILD.md §5).
 *
 * `merge3(base, ours, theirs)` diffs base→ours and base→theirs (Myers), applies hunks from both sides, and
 * turns overlapping or adjacent hunks into per-hunk conflicts. Nothing here touches the DOM or any browser
 * API, so a desktop app can reuse it (D4).
 */

/** A change to the base: replace base lines [start, end) with `lines`. */
export interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

/** One conflict region, line-indexed against the base. */
export interface Conflict {
  baseStart: number;
  baseEnd: number;
  ours: string;
  theirs: string;
}

/** The merge outcome: the text with conflict markers where choices are needed, and the conflicts. */
export interface MergeResult {
  text: string;
  clean: boolean;
  conflicts: Conflict[];
}

/** Split text into lines that keep their newlines, so a join is the exact original bytes. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * Myers' shortest edit script between two line arrays, returned as hunks that replace base[start:end) with
 * `lines`. Insertions have start === end.
 */
export function diffLines(base: string[], other: string[]): Hunk[] {
  // Trim the common prefix and suffix first: notes usually differ in a few lines, and Myers is O(ND).
  let prefix = 0;
  while (prefix < base.length && prefix < other.length && base[prefix] === other[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < base.length - prefix &&
    suffix < other.length - prefix &&
    base[base.length - 1 - suffix] === other[other.length - 1 - suffix]
  ) {
    suffix++;
  }
  const a = base.slice(prefix, base.length - suffix);
  const b = other.slice(prefix, other.length - suffix);

  const edits = myers(a, b); // operations over a (base middle) and b (other middle)
  const hunks: Hunk[] = [];
  let ai = 0;
  let bi = 0;
  let cur: Hunk | null = null;
  const flush = () => {
    if (cur) {
      cur.start += prefix;
      cur.end += prefix;
      hunks.push(cur);
      cur = null;
    }
  };
  for (const op of edits) {
    if (op === 'equal') {
      flush();
      ai++;
      bi++;
      continue;
    }
    if (!cur) cur = { start: ai, end: ai, lines: [] };
    if (op === 'delete') {
      ai++;
      cur.end = ai;
    } else {
      cur.lines.push(b[bi]);
      bi++;
    }
  }
  flush();
  return hunks;
}

type EditOp = 'equal' | 'delete' | 'insert';

/** Myers O(ND) diff, returning the edit script over two arrays. */
function myers(a: string[], b: string[]): EditOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map(() => 'insert' as EditOp);
  if (m === 0) return a.map(() => 'delete' as EditOp);

  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];

  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const ki = k + offset;
      let x: number;
      if (k === -d || (k !== d && v[ki - 1] < v[ki + 1])) {
        x = v[ki + 1]; // move down: insertion
      } else {
        x = v[ki - 1] + 1; // move right: deletion
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[ki] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }

  // Walk the trace backwards to recover the edit script.
  const ops: EditOp[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const prev = trace[d];
    const k = x - y;
    const ki = k + offset;
    let prevK: number;
    if (k === -d || (k !== d && prev[ki - 1] < prev[ki + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prev[prevK + offset];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push('equal');
      x--;
      y--;
    }
    if (x === prevX) {
      ops.push('insert');
      y--;
    } else {
      ops.push('delete');
      x--;
    }
  }
  while (x > 0 && y > 0) {
    ops.push('equal');
    x--;
    y--;
  }
  while (x > 0) {
    ops.push('delete');
    x--;
  }
  while (y > 0) {
    ops.push('insert');
    y--;
  }
  ops.reverse();
  return ops;
}

interface SideHunk extends Hunk {
  side: 'ours' | 'theirs';
}

/** Reconstruct what one side's text is over the base range [from, to). */
function variant(base: string[], hunks: Hunk[], from: number, to: number): string {
  let out = '';
  let pos = from;
  for (const h of hunks) {
    if (h.end < from || h.start > to) continue;
    out += base.slice(pos, h.start).join('') + h.lines.join('');
    pos = h.end;
  }
  out += base.slice(pos, to).join('');
  return out;
}

function sameHunk(a: SideHunk, b: SideHunk): boolean {
  return a.start === b.start && a.end === b.end && a.lines.join('') === b.lines.join('');
}

/**
 * Three-way merge. Non-overlapping hunks from both sides apply; hunks that overlap or touch (adjacent
 * edits, including two insertions at the same spot) become a conflict. If both sides made the identical
 * change, it applies once and is not a conflict.
 *
 * With `choose`, each conflict is replaced by the text the chooser returns (indices follow `conflicts`);
 * without it, conflict markers are written into `text`.
 */
export function merge3(
  base: string,
  ours: string,
  theirs: string,
  choose?: (c: Conflict, index: number) => string,
): MergeResult {
  const baseLines = splitLines(base);
  const ourHunks = diffLines(baseLines, splitLines(ours));
  const theirHunks = diffLines(baseLines, splitLines(theirs));

  const all: SideHunk[] = [
    ...ourHunks.map((h) => ({ ...h, side: 'ours' as const })),
    ...theirHunks.map((h) => ({ ...h, side: 'theirs' as const })),
  ].sort((x, y) => x.start - y.start || x.end - y.end);

  const conflicts: Conflict[] = [];
  const out: string[] = [];
  let pos = 0;
  let i = 0;

  while (i < all.length) {
    // Grow a cluster while the next hunk overlaps or touches the cluster's base range.
    let clusterStart = all[i].start;
    let clusterEnd = all[i].end;
    let j = i + 1;
    while (j < all.length && all[j].start <= clusterEnd) {
      clusterEnd = Math.max(clusterEnd, all[j].end);
      j++;
    }
    clusterStart = all[i].start;

    const cluster = all.slice(i, j);
    out.push(baseLines.slice(pos, clusterStart).join(''));
    pos = clusterEnd;

    const oursIn = cluster.filter((h) => h.side === 'ours');
    const theirsIn = cluster.filter((h) => h.side === 'theirs');
    if (oursIn.length === 0 || theirsIn.length === 0) {
      // One side only: apply its hunks in order.
      for (const h of cluster) {
        out.push(h.lines.join(''));
      }
    } else if (oursIn.length === 1 && theirsIn.length === 1 && sameHunk(oursIn[0], theirsIn[0])) {
      out.push(oursIn[0].lines.join(''));
    } else {
      const conflict: Conflict = {
        baseStart: clusterStart,
        baseEnd: clusterEnd,
        ours: variant(baseLines, oursIn, clusterStart, clusterEnd),
        theirs: variant(baseLines, theirsIn, clusterStart, clusterEnd),
      };
      const index = conflicts.length;
      conflicts.push(conflict);
      if (choose) {
        out.push(choose(conflict, index));
      } else {
        out.push(conflictMarkers(conflict));
      }
    }
    i = j;
  }
  out.push(baseLines.slice(pos).join(''));

  return { text: out.join(''), clean: conflicts.length === 0, conflicts };
}

function conflictMarkers(c: Conflict): string {
  const ours = c.ours.endsWith('\n') || c.ours === '' ? c.ours : c.ours + '\n';
  const theirs = c.theirs.endsWith('\n') || c.theirs === '' ? c.theirs : c.theirs + '\n';
  return `<<<<<<< ours\n${ours}=======\n${theirs}>>>>>>> theirs\n`;
}
