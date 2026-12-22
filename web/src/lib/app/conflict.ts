/**
 * The conflict screen's pure half (S8a, D77, docs/BUILD.md §5): what changed on each side, whether a
 * conflict merges cleanly (G7's one-tap Merge), and the hunk-by-hunk merge preview. No DOM, no Svelte.
 */
import { diffLines, merge3, splitLines } from '../sync/merge3';

export type Mark = 'chg' | 'add';

/** One side's lines with the marks the mockup draws: changed lines and added lines. */
export interface MarkedSide {
  lines: string[];
  marks: Record<number, Mark>;
}

export type MergeChoice = 'mine' | 'theirs' | 'both';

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
