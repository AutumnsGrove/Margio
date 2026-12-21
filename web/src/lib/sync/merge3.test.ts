import { describe, expect, it } from 'vitest';

import { diffLines, merge3, splitLines } from './merge3';

/** Small deterministic PRNG so the property tests run the same cases every time. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const base = ['one\n', 'two\n', 'three\n', 'four\n', 'five\n', 'six\n', 'seven\n'].join('');

describe('splitLines and diffLines', () => {
  it('splits and joins back to the exact bytes', () => {
    for (const text of ['', 'a', 'a\n', 'a\nb', 'a\nb\n', '\n\n', 'no newline at end']) {
      expect(splitLines(text).join('')).toBe(text);
    }
    expect(splitLines('a\nb\n')).toEqual(['a\n', 'b\n']);
    expect(splitLines('a\nb')).toEqual(['a\n', 'b']);
  });

  it('finds insertions, deletions and replacements', () => {
    expect(diffLines(['a\n'], ['a\n'])).toEqual([]);
    expect(diffLines([], ['x\n'])).toEqual([{ start: 0, end: 0, lines: ['x\n'] }]);
    expect(diffLines(['a\n'], [])).toEqual([{ start: 0, end: 1, lines: [] }]);
    expect(diffLines(['a\n', 'b\n', 'c\n'], ['a\n', 'B\n', 'c\n'])).toEqual([
      { start: 1, end: 2, lines: ['B\n'] },
    ]);
    expect(diffLines(['a\n', 'b\n'], ['a\n', 'x\n', 'b\n'])).toEqual([
      { start: 1, end: 1, lines: ['x\n'] },
    ]);
    // Two separate changes stay two hunks, not one.
    const two = diffLines(['a\n', 'b\n', 'c\n', 'd\n', 'e\n'], ['A\n', 'b\n', 'c\n', 'd\n', 'E\n']);
    expect(two).toEqual([
      { start: 0, end: 1, lines: ['A\n'] },
      { start: 4, end: 5, lines: ['E\n'] },
    ]);
  });
});

describe('merge3', () => {
  it('identity: a change against an unchanged side is the change, clean', () => {
    const changed = base.replace('three\n', 'THREE\n');
    expect(merge3(base, changed, base)).toMatchObject({
      clean: true,
      text: changed,
      conflicts: [],
    });
    expect(merge3(base, base, changed)).toMatchObject({
      clean: true,
      text: changed,
      conflicts: [],
    });
    expect(merge3(base, base, base)).toMatchObject({ clean: true, text: base, conflicts: [] });
  });

  it('applies two non-overlapping edits from both sides', () => {
    const ours = base.replace('one\n', 'ONE\n');
    const theirs = base.replace('seven\n', 'SEVEN\n');
    const merged = merge3(base, ours, theirs);
    expect(merged.clean).toBe(true);
    expect(merged.text).toBe('ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
  });

  it('turns overlapping edits into one per-hunk conflict with both sides', () => {
    const ours = base.replace('four\n', 'FOUR (mine)\n');
    const theirs = base.replace('four\n', 'FOUR (theirs)\n');
    const merged = merge3(base, ours, theirs);
    expect(merged.clean).toBe(false);
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0]).toEqual({
      baseStart: 3,
      baseEnd: 4,
      ours: 'FOUR (mine)\n',
      theirs: 'FOUR (theirs)\n',
    });
    expect(merged.text).toContain(
      '<<<<<<< ours\nFOUR (mine)\n=======\nFOUR (theirs)\n>>>>>>> theirs\n',
    );
    // Every other line is untouched.
    expect(merged.text).toContain('three\n');
    expect(merged.text).toContain('five\n');
  });

  it('turns adjacent edits into a conflict (the daily-note append case, G5)', () => {
    const ours = base.replace('five\n', 'five\nours appended\n'); // insertion after line five
    const theirs = base.replace('five\n', 'five\ntheirs appended\n');
    const merged = merge3(base, ours, theirs);
    expect(merged.clean).toBe(false);
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.text).toContain('<<<<<<< ours');
  });

  it('treats two insertions at the same spot as a conflict', () => {
    const ours = base + 'ours\n';
    const theirs = base + 'theirs\n';
    const merged = merge3(base, ours, theirs);
    expect(merged.clean).toBe(false);
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0].ours).toContain('ours\n');
    expect(merged.conflicts[0].theirs).toContain('theirs\n');
  });

  it('accepts the identical change from both sides once', () => {
    const same = base.replace('two\n', 'TWO\n');
    const merged = merge3(base, same, same);
    expect(merged.clean).toBe(true);
    expect(merged.text).toBe(same);
  });

  it('keeps two separate conflicts as separate hunks', () => {
    const ours = base.replace('one\n', 'ONE\n').replace('seven\n', 'SEVEN ours\n');
    const theirs = base.replace('one\n', 'one theirs\n').replace('seven\n', 'SEVEN theirs\n');
    const merged = merge3(base, ours, theirs);
    expect(merged.conflicts).toHaveLength(2);
    expect(merged.text).toContain('two\nthree\nfour\nfive\nsix\n');
  });

  it('resolves a conflict through the chooser', () => {
    const ours = base.replace('four\n', 'FOUR (mine)\n');
    const theirs = base.replace('four\n', 'FOUR (theirs)\n');
    const merged = merge3(base, ours, theirs, (c) => c.ours + c.theirs);
    expect(merged.clean).toBe(false);
    expect(merged.text).toBe(base.replace('four\n', 'FOUR (mine)\nFOUR (theirs)\n'));
  });

  it('handles empty and newline-less inputs without dropping bytes', () => {
    expect(merge3('', 'a', '').text).toBe('a');
    expect(merge3('', '', 'b').text).toBe('b');
    expect(merge3('', 'a', 'b').clean).toBe(false);
    expect(merge3('a', 'a\nb', 'a').text).toBe('a\nb');
    expect(merge3('a', 'a', 'c').text).toBe('c');
  });
});

describe('merge3 properties', () => {
  it('identity holds for random texts', () => {
    const rand = rng(7);
    for (let i = 0; i < 200; i++) {
      const lines = Array.from({ length: 1 + Math.floor(rand() * 12) }, (_, k) => `line ${k}\n`);
      const x = lines.join('');
      const y = lines.map((l) => (rand() < 0.4 ? l.toUpperCase() : l)).join('');
      expect(merge3(x, y, x)).toMatchObject({ clean: true, text: y });
      expect(merge3(x, x, y)).toMatchObject({ clean: true, text: y });
    }
  });

  it('never loses a word: every inserted line appears in the result, as text or in a conflict', () => {
    const rand = rng(11);
    for (let i = 0; i < 200; i++) {
      const n = 3 + Math.floor(rand() * 10);
      const b = Array.from({ length: n }, (_, k) => `b${k}\n`).join('');
      const oursLines = splitLines(b);
      const theirsLines = splitLines(b);
      // Each side inserts one marked line at a random position.
      const oi = Math.floor(rand() * (n + 1));
      const ti = Math.floor(rand() * (n + 1));
      oursLines.splice(oi, 0, 'OURS\n');
      theirsLines.splice(ti, 0, 'THEIRS\n');
      const merged = merge3(b, oursLines.join(''), theirsLines.join(''));
      expect(merged.text).toContain('OURS\n');
      expect(merged.text).toContain('THEIRS\n');
      // Resolving every conflict by keeping both sides preserves everything and stays clean.
      const resolved = merge3(
        b,
        oursLines.join(''),
        theirsLines.join(''),
        (c) => c.ours + c.theirs,
      );
      expect(resolved.text).toContain('OURS\n');
      expect(resolved.text).toContain('THEIRS\n');
      expect(splitLines(resolved.text).length).toBeGreaterThanOrEqual(n + 2);
    }
  });

  it('converges: disjoint random edits merge cleanly and in either order', () => {
    const rand = rng(23);
    for (let i = 0; i < 100; i++) {
      // 12 base lines; ours edits only lines 0..3, theirs only lines 8..11, so they never touch.
      const lines = Array.from({ length: 12 }, (_, k) => `L${k}\n`);
      const ours = [...lines];
      const theirs = [...lines];
      const o = Math.floor(rand() * 4);
      const t = 8 + Math.floor(rand() * 4);
      ours[o] = `OURS ${o}\n`;
      theirs[t] = `THEIRS ${t}\n`;
      const a = merge3(lines.join(''), ours.join(''), theirs.join(''));
      const c = merge3(lines.join(''), theirs.join(''), ours.join(''));
      expect(a.clean).toBe(true);
      expect(c.clean).toBe(true);
      expect(a.text).toBe(c.text);
      expect(a.text).toContain(`OURS ${o}\n`);
      expect(a.text).toContain(`THEIRS ${t}\n`);
    }
  });
});
