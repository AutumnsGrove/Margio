import { describe, expect, it } from 'vitest';

import {
  MEDIUM_MAX_BYTES,
  MEDIUM_MAX_NOTES,
  holdsBody,
  recentPaths,
  selectBodies,
  textBytes,
  wantsBody,
} from './sizing';
import type { NoteRecord } from './types';

function note(path: string, content: string, extra: Partial<NoteRecord> = {}): NoteRecord {
  return {
    path,
    hash: `h-${path}`,
    content,
    updatedAt: extra.updatedAt ?? 1,
    deleted: false,
    ...extra,
  };
}

describe('the sizing policy (D39, D44, D79)', () => {
  it('locks the medium caps at the D80 numbers: 200 notes and 8 MiB', () => {
    expect(MEDIUM_MAX_NOTES).toBe(200);
    expect(MEDIUM_MAX_BYTES).toBe(8 * 1024 * 1024);
  });

  it('everything keeps every held body and never wants a eviction', () => {
    const notes = [note('a.md', 'aa'), note('b.md', 'bb')];
    const { keep, evict } = selectBodies(notes, { mode: 'everything' });
    expect([...keep].sort()).toEqual(['a.md', 'b.md']);
    expect(evict).toEqual([]);
  });

  it('titles keeps only protected bodies and evicts the rest', () => {
    const notes = [note('today.md', 'x'), note('a.md', 'aa')];
    const { keep, evict } = selectBodies(notes, {
      mode: 'titles',
      protectedPaths: ['today.md'],
    });
    expect([...keep]).toEqual(['today.md']);
    expect(evict).toEqual(['a.md']);
  });

  it('medium keeps protected, opened and held bodies up to the note cap, LRU evicted', () => {
    const notes = [
      note('open.md', 'protected', { openedAt: 1 }),
      note('opened-new.md', 'newest', { openedAt: 30 }),
      note('opened-mid.md', 'middle', { openedAt: 20 }),
      note('opened-old.md', 'oldest', { openedAt: 10 }),
    ];
    const { keep, evict } = selectBodies(notes, {
      mode: 'medium',
      maxNotes: 3,
      protectedPaths: ['open.md'],
    });
    expect(keep.has('open.md')).toBe(true);
    expect(keep.has('opened-new.md')).toBe(true);
    expect(keep.has('opened-mid.md')).toBe(true);
    expect(evict).toEqual(['opened-old.md']);
  });

  it('medium stops at the byte cap after the protected bodies, never evicting them', () => {
    const big = 'x'.repeat(60);
    const notes = [
      note('today.md', big, { openedAt: 1 }),
      note('a.md', big, { openedAt: 20 }),
      note('b.md', big, { openedAt: 10 }),
    ];
    const { keep, evict } = selectBodies(notes, {
      mode: 'medium',
      maxNotes: 100,
      maxBytes: 130,
      protectedPaths: ['today.md'],
    });
    expect([...keep]).toEqual(['today.md', 'a.md']);
    expect(evict).toEqual(['b.md']);
  });

  it('never keeps a body for an unopened note in medium, but keeps index rows alone', () => {
    const notes = [note('a.md', '', { hasBody: false }), note('b.md', 'held', { hasBody: true })];
    // A held body counts as held, so it stays within the budget.
    const { keep, evict } = selectBodies(notes, { mode: 'medium' });
    expect([...keep]).toEqual(['b.md']);
    expect(evict).toEqual([]);
    expect(holdsBody(notes[0])).toBe(false);
  });

  it('wantsBody answers per mode: everything always, titles only protected, medium held or opened', () => {
    const unheld = note('a.md', '', { hasBody: false });
    const opened = note('b.md', '', { hasBody: false, openedAt: 5 });
    const held = note('c.md', 'words');
    expect(wantsBody('new.md', undefined, { mode: 'everything' })).toBe(true);
    expect(wantsBody('new.md', undefined, { mode: 'titles' })).toBe(false);
    expect(wantsBody('new.md', undefined, { mode: 'medium' })).toBe(false);
    expect(wantsBody('a.md', unheld, { mode: 'medium' })).toBe(false);
    expect(wantsBody('b.md', opened, { mode: 'medium' })).toBe(true);
    expect(wantsBody('c.md', held, { mode: 'medium' })).toBe(true);
    expect(wantsBody('a.md', unheld, { mode: 'titles', protectedPaths: ['a.md'] })).toBe(true);
  });

  it('recentPaths puts today first then the most recently updated notes', () => {
    const notes = [
      note('old.md', 'x', { updatedAt: 1 }),
      note('mid.md', 'x', { updatedAt: 2 }),
      note('new.md', 'x', { updatedAt: 3 }),
      note('gone.md', '', { deleted: true, updatedAt: 9 }),
    ];
    const out = recentPaths(notes, 'mid.md');
    expect(out[0]).toBe('mid.md');
    expect(out.slice(1, 3)).toEqual(['new.md', 'old.md']);
    expect(out).not.toContain('gone.md');
  });

  it('measures bytes as UTF-8, not code units', () => {
    expect(textBytes('café')).toBe(5);
    expect(textBytes('x')).toBe(1);
  });
});
