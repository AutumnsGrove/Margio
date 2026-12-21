import { describe, expect, it } from 'vitest';

import { foldPath, previewText, renameTarget } from './paths';

describe('renameTarget', () => {
  it('keeps the note in its folder and drops a typed extension', () => {
    expect(renameTarget('Projects/Ideas.md', 'New ideas')).toEqual({
      ok: true,
      path: 'Projects/New ideas.md',
      title: 'New ideas',
    });
    expect(renameTarget('Ideas.md', '  New ideas.md  ')).toEqual({
      ok: true,
      path: 'New ideas.md',
      title: 'New ideas',
    });
  });

  it('accepts a case-only change and normalises to NFC', () => {
    expect(renameTarget('ideas.md', 'Ideas')).toEqual({
      ok: true,
      path: 'Ideas.md',
      title: 'Ideas',
    });
    expect(renameTarget('a.md', 'Cafe\u0301')).toEqual({
      ok: true,
      path: 'Caf\u00e9.md',
      title: 'Caf\u00e9',
    });
  });

  it('refuses empty, path-like, dotted and overlong titles', () => {
    for (const bad of ['', '   ', '.', '..', 'a/b', 'a\\b', 'line\nbreak']) {
      const res = renameTarget('Ideas.md', bad);
      expect(res.ok, JSON.stringify(bad)).toBe(false);
    }
    const long = 'x'.repeat(520);
    const res = renameTarget('Ideas.md', long);
    expect(res.ok).toBe(false);
  });
});

describe('foldPath', () => {
  it('folds case and normalisation for collision checks', () => {
    expect(foldPath('Projects/Caf\u00e9.md')).toBe(foldPath('projects/cafe\u0301.md'));
  });
});

describe('previewText', () => {
  it('drops frontmatter, collapses whitespace and stops at the limit', () => {
    expect(previewText('---\ntags: [fleeting]\n---\n\nA quick   thought\nabout bread.\n')).toBe(
      'A quick thought about bread.',
    );
    expect(previewText('x'.repeat(200), 10)).toBe('xxxxxxxxxx');
  });
});
