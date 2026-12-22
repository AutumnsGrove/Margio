import { describe, expect, it } from 'vitest';

import {
  analyse,
  buildConflictView,
  keepBothText,
  markSide,
  mergeWithChoices,
  type ConflictInput,
} from './conflict';

const base = [
  '# Weekend workshop',
  'Date: Saturday 9 January',
  'Room: back studio',
  'Bring:',
  '- apron',
  '- notebook',
  'Ends at 4 pm',
  '',
].join('\n');
const ours = [
  '# Weekend workshop',
  'Date: Saturday 9 January',
  'Room: upstairs studio',
  'Bring:',
  '- apron',
  '- tape',
  '- notebook',
  'Ends at 4 pm',
  '',
].join('\n');
const theirs = [
  '# Weekend workshop',
  'Date: Saturday 9 January',
  'Room: garden room',
  'Bring:',
  '- apron',
  '- notebook',
  'Ends at 3 pm',
  '',
].join('\n');

describe('marking a side against the base', () => {
  it('happy: marks a changed line and an added line, keeping the rest plain', () => {
    const side = markSide(base, ours);
    expect(side.lines[2]).toBe('Room: upstairs studio\n');
    expect(side.marks[2]).toBe('chg');
    expect(side.lines[5]).toBe('- tape\n');
    expect(side.marks[5]).toBe('add');
    expect(side.marks[0]).toBeUndefined();
    expect(side.marks[6]).toBeUndefined();
  });

  it('sad: a side identical to the base has no marks at all', () => {
    const side = markSide(base, base);
    expect(side.lines.join('')).toBe(base);
    expect(side.marks).toEqual({});
  });

  it('sad: an empty base (a new note both sides wrote) marks every line as added', () => {
    const side = markSide('', 'one\ntwo\n');
    expect(side.lines).toEqual(['one\n', 'two\n']);
    expect(side.marks).toEqual({ 0: 'add', 1: 'add' });
  });
});

describe('analysing a conflict (G7)', () => {
  it('happy: a clean merge applies both sides and needs no answer', () => {
    const cleanOurs = base.replace('- apron\n', '- apron\n- tape\n');
    const cleanTheirs = base.replace('Ends at 4 pm', 'Ends at 3 pm');
    const result = analyse(base, cleanOurs, cleanTheirs);
    expect(result.clean).toBe(true);
    expect(result.merged).toContain('- tape');
    expect(result.merged).toContain('Ends at 3 pm');
    expect(result.hunks).toEqual([]);
  });

  it('bad: a real clash returns hunks and no merged text', () => {
    const result = analyse(base, ours, theirs);
    expect(result.clean).toBe(false);
    expect(result.merged).toBe('');
    expect(result.hunks).toHaveLength(1);
    expect(result.hunks[0].ours).toBe('Room: upstairs studio\n');
    expect(result.hunks[0].theirs).toBe('Room: garden room\n');
  });

  it('happy: the identical change on both sides is not a conflict', () => {
    const same = base.replace('Room: back studio', 'Room: garden room');
    const result = analyse(base, same, same);
    expect(result.clean).toBe(true);
    expect(result.merged).toBe(same);
  });
});

describe('merging hunk by hunk', () => {
  it('happy: use mine, use theirs and keep both build the preview', () => {
    const mine = mergeWithChoices(base, ours, theirs, ['mine']);
    expect(mine.ready).toBe(true);
    expect(mine.text).toContain('Room: upstairs studio\n');
    expect(mine.text).toContain('- tape\n');
    expect(mine.text).toContain('Ends at 3 pm');
    const picked = mergeWithChoices(base, ours, theirs, ['theirs']);
    expect(picked.ready).toBe(true);
    expect(picked.text).toContain('Room: garden room\n');
    expect(picked.text).not.toContain('upstairs studio');
    // A merge keeps the non-overlapping change from either side, whichever way the clash goes.
    expect(picked.text).toContain('- tape\n');
    expect(picked.text).toContain('Ends at 3 pm');
    const both = mergeWithChoices(base, ours, theirs, ['both']);
    expect(both.ready).toBe(true);
    expect(both.text).toContain('Room: upstairs studio\nRoom: garden room\n');
    expect(both.text).toContain('- tape\n');
    expect(both.text).toContain('Ends at 3 pm');
  });

  it('bad: an unanswered hunk is not ready and says so in the preview', () => {
    const result = mergeWithChoices(base, ours, theirs, []);
    expect(result.ready).toBe(false);
    expect(result.text).toContain('(choose one above)');
  });

  it('happy: keep both puts both texts in, each on its own line', () => {
    expect(keepBothText('a', 'b')).toBe('a\nb\n');
    expect(keepBothText('a\n', 'b')).toBe('a\nb\n');
    expect(keepBothText('', 'b')).toBe('b\n');
    expect(keepBothText('a', '')).toBe('a\n');
  });
});

describe('loading one conflict', () => {
  const bodies: Record<string, string> = { base: base, head: theirs, other: ours };
  const fetchBody = async (hash: string): Promise<string> => {
    if (!(hash in bodies)) throw new Error('not found');
    return bodies[hash];
  };
  const input = (over: Partial<ConflictInput> = {}): ConflictInput => ({
    seq: 3,
    path: 'Notes/weekend.md',
    title: 'weekend',
    opKind: 'note.update',
    reason: 'stale',
    baseHash: 'base',
    headHash: 'head',
    headDeleted: false,
    ours,
    ...over,
  });

  it('happy: an update conflict loads base, ours and theirs and finds the clash', async () => {
    const view = await buildConflictView(input(), fetchBody);
    expect(view?.kind).toBe('merge');
    expect(view?.base).toBe(base);
    expect(view?.ours).toBe(ours);
    expect(view?.theirs).toBe(theirs);
    expect(view?.clean).toBe(false);
    expect(view?.hunks).toHaveLength(1);
  });

  it('sad: a failed body fetch is null, never a false clean merge over the other version', async () => {
    const failed = async (): Promise<string> => {
      throw new TypeError('offline');
    };
    expect(await buildConflictView(input(), failed)).toBeNull();
    // Only theirs fails: still no view, and so no one-tap Merge.
    expect(
      await buildConflictView(input(), async (h) => {
        if (h === 'head') throw new Error('offline');
        return bodies[h];
      }),
    ).toBeNull();
  });

  it('happy: a create conflict with no base hash loads with an empty base', async () => {
    const view = await buildConflictView(
      input({ opKind: 'note.create', baseHash: undefined }),
      fetchBody,
    );
    expect(view?.kind).toBe('merge');
    expect(view?.base).toBe('');
  });

  it('happy: a deleted-on-device move takes its words from the destination in the replica', async () => {
    const view = await buildConflictView(
      input({
        opKind: 'note.move',
        toPath: 'Notes/moved.md',
        reason: 'deleted',
        headDeleted: true,
        ours: '',
        moved: 'the moved words\n',
      }),
      fetchBody,
    );
    expect(view?.kind).toBe('deleted-on-device');
    expect(view?.ours).toBe('the moved words\n');
    expect(view?.toPath).toBe('Notes/moved.md');
  });
});
