/**
 * The conflict screen's pure half (S8a, D77, docs/BUILD.md §5): what changed on each side, whether a
 * conflict merges cleanly (G7's one-tap Merge), and the hunk-by-hunk merge preview. No DOM, no Svelte.
 */
import { diffLines, merge3, splitLines } from '../sync/merge3';
import type { OpKind } from '../sync/types';

export type Mark = 'chg' | 'add';

/** One side's lines with the marks the mockup draws: changed lines and added lines. */
export interface MarkedSide {
  lines: string[];
  marks: Record<number, Mark>;
}

export type MergeChoice = 'mine' | 'theirs' | 'both';

export type ConflictKind = 'merge' | 'deleted-on-device' | 'deleted-here' | 'move';

/** One conflicted note as the conflict screen shows it (S8a, D77). */
export interface ConflictView {
  seq: number;
  path: string;
  title: string;
  kind: ConflictKind;
  reason: string;
  toPath?: string;
  base: string;
  ours: string;
  theirs: string;
  baseSide: MarkedSide;
  oursSide: MarkedSide;
  theirsSide: MarkedSide;
  clean: boolean;
  merged: string;
  hunks: HunkView[];
}

/** What the replica and the outbox know about one conflicted entry, before any bodies are fetched. */
export interface ConflictInput {
  seq: number;
  path: string;
  title: string;
  opKind: OpKind;
  toPath?: string;
  reason: string;
  baseHash?: string;
  headHash?: string;
  headDeleted: boolean;
  /** The device's own words: the conflicted op's content, else the replica's note at `path`. */
  ours: string;
  /** For a move, the replica's note at the destination: the moved words live there. */
  moved?: string;
}

export interface HunkView {
  ours: string;
  theirs: string;
}

export interface ConflictAnalysis {
  clean: boolean;
  /** The merged text when clean; empty when the person has to choose. */
  merged: string;
  hunks: HunkView[];
}

/** Marks one side against the base: replaced lines are `chg`, inserted lines are `add`. */
export function markSide(base: string, side: string): MarkedSide {
  const baseLines = splitLines(base);
  const hunks = diffLines(baseLines, splitLines(side));
  const lines: string[] = [];
  const marks: Record<number, Mark> = {};
  let pos = 0;
  for (const hunk of hunks) {
    for (let i = pos; i < hunk.start; i++) lines.push(baseLines[i]);
    const replaced = hunk.end - hunk.start;
    hunk.lines.forEach((line, i) => {
      marks[lines.length] = i < replaced ? 'chg' : 'add';
      lines.push(line);
    });
    pos = hunk.end;
  }
  for (let i = pos; i < baseLines.length; i++) lines.push(baseLines[i]);
  return { lines, marks };
}

/** Runs the three-way merge: clean means one tap can apply both sides; otherwise hunks need answers. */
export function analyse(base: string, ours: string, theirs: string): ConflictAnalysis {
  const result = merge3(base, ours, theirs);
  if (result.clean) return { clean: true, merged: result.text, hunks: [] };
  return {
    clean: false,
    merged: '',
    hunks: result.conflicts.map((c) => ({ ours: c.ours, theirs: c.theirs })),
  };
}

/** Both texts, each on its own line, for "keep both". */
export function keepBothText(ours: string, theirs: string): string {
  const a = ours === '' ? '' : ours.endsWith('\n') ? ours : `${ours}\n`;
  const b = theirs === '' ? '' : theirs.endsWith('\n') ? theirs : `${theirs}\n`;
  return a + b;
}

export const UNCHOSEN = '(choose one above)';

/** The merge preview for a set of per-hunk choices; ready only when every hunk has one. */
export function mergeWithChoices(
  base: string,
  ours: string,
  theirs: string,
  choices: (MergeChoice | undefined)[],
): { text: string; ready: boolean } {
  let ready = true;
  const result = merge3(base, ours, theirs, (conflict, index) => {
    const choice = choices[index];
    if (choice === undefined) {
      ready = false;
      return `${UNCHOSEN}\n`;
    }
    if (choice === 'mine') return conflict.ours;
    if (choice === 'theirs') return conflict.theirs;
    return keepBothText(conflict.ours, conflict.theirs);
  });
  return { text: result.text, ready };
}

/**
 * Loads one conflict into the shape the screen and the banner use. Base and theirs come from the server by
 * hash; a body that cannot be fetched returns null rather than an empty string, so a failed (or offline)
 * load can never look like a clean one-sided merge and offer one-tap Merge over the other version (D77).
 * A move op carries no content: its words sit at the destination in the replica.
 */
export async function buildConflictView(
  input: ConflictInput,
  fetchBody: (hash: string) => Promise<string>,
): Promise<ConflictView | null> {
  const safe = async (hash: string | undefined): Promise<string | null> => {
    if (!hash) return '';
    try {
      return await fetchBody(hash);
    } catch {
      return null;
    }
  };
  const base = await safe(input.baseHash);
  const theirs = input.headDeleted ? '' : await safe(input.headHash);
  if (base === null || theirs === null) return null;
  let kind: ConflictKind = 'merge';
  if (input.headDeleted) kind = 'deleted-on-device';
  else if (input.opKind === 'note.delete') kind = 'deleted-here';
  else if (input.opKind === 'note.move') kind = 'move';
  const ours = input.opKind === 'note.move' && input.ours === '' ? (input.moved ?? '') : input.ours;
  const analysis =
    kind === 'merge' ? analyse(base, ours, theirs) : { clean: false, merged: '', hunks: [] };
  return {
    seq: input.seq,
    path: input.path,
    title: input.title,
    kind,
    reason: input.reason,
    toPath: input.toPath,
    base,
    ours,
    theirs,
    baseSide: markSide(base, base),
    oursSide: markSide(base, ours),
    theirsSide: markSide(base, theirs),
    clean: analysis.clean,
    merged: analysis.merged,
    hunks: analysis.hunks,
  };
}
