import { describe, expect, it } from 'vitest';

import { folderCrumb, folderGroups, folderIndent, folderLabel, TOP_LEVEL } from './folders';

describe('folderGroups', () => {
  it('returns nothing for an empty vault', () => {
    expect(folderGroups([])).toEqual([]);
  });

  it('names the root folder and sorts folders by name', () => {
    const groups = folderGroups([
      { path: 'Projects/Weekend workshop.md' },
      { path: 'Root note.md' },
      { path: 'Inbox/Untitled.md' },
    ]);
    expect(groups.map((g) => [g.path, g.label])).toEqual([
      ['', TOP_LEVEL],
      ['Inbox', 'Inbox'],
      ['Projects', 'Projects'],
    ]);
  });

  it('keeps notes in their own folder and sorts them by title', () => {
    const groups = folderGroups([
      { path: 'Notes/Slow software.md' },
      { path: 'Notes/Garden of small tools.md' },
      { path: 'Projects/Weekend workshop.md' },
    ]);
    expect(groups).toEqual([
      {
        path: 'Notes',
        label: 'Notes',
        depth: 0,
        notes: ['Notes/Garden of small tools.md', 'Notes/Slow software.md'],
      },
      {
        path: 'Projects',
        label: 'Projects',
        depth: 0,
        notes: ['Projects/Weekend workshop.md'],
      },
    ]);
  });

  it('gives a nested folder its depth without merging it into its parent', () => {
    const groups = folderGroups([
      { path: 'Journal/2026/2026-12-23.md' },
      { path: 'Journal/Inbox.md' },
    ]);
    expect(groups).toEqual([
      { path: 'Journal', label: 'Journal', depth: 0, notes: ['Journal/Inbox.md'] },
      {
        path: 'Journal/2026',
        label: 'Journal/2026',
        depth: 1,
        notes: ['Journal/2026/2026-12-23.md'],
      },
    ]);
  });

  it('keeps a real folder named (top level) apart from the root', () => {
    const groups = folderGroups([{ path: 'Root note.md' }, { path: '(top level)/Nested note.md' }]);
    expect(groups.map((g) => [g.path, g.depth])).toEqual([
      ['', 0],
      ['(top level)', 0],
    ]);
    expect(groups[0].notes).toEqual(['Root note.md']);
    expect(groups[1].notes).toEqual(['(top level)/Nested note.md']);
  });

  it('indents root rows at 12 px and each level by 18 px', () => {
    expect(folderIndent(0)).toBe(12);
    expect(folderIndent(1)).toBe(30);
  });
});

describe('folder labels', () => {
  it('reads the root as (top level) and keeps folders as paths', () => {
    expect(folderLabel('')).toBe(TOP_LEVEL);
    expect(folderLabel('Journal/2026')).toBe('Journal/2026');
  });

  it('spaces nested crumbs for the capture sheet', () => {
    expect(folderCrumb('')).toBe(TOP_LEVEL);
    expect(folderCrumb('Journal/2026')).toBe('Journal / 2026');
  });
});
