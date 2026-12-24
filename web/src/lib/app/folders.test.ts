import { describe, expect, it } from 'vitest';

import { folderGroups, folderIndent, TOP_LEVEL } from './folders';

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
    expect(groups.map((g) => g.name)).toEqual([TOP_LEVEL, 'Inbox', 'Projects']);
  });

  it('keeps notes in their own folder and sorts them by title', () => {
    const groups = folderGroups([
      { path: 'Notes/Slow software.md' },
      { path: 'Notes/Garden of small tools.md' },
      { path: 'Projects/Weekend workshop.md' },
    ]);
    expect(groups).toEqual([
      {
        name: 'Notes',
        depth: 0,
        notes: ['Notes/Garden of small tools.md', 'Notes/Slow software.md'],
      },
      { name: 'Projects', depth: 0, notes: ['Projects/Weekend workshop.md'] },
    ]);
  });

  it('gives a nested folder its depth without merging it into its parent', () => {
    const groups = folderGroups([
      { path: 'Journal/2026/2026-12-23.md' },
      { path: 'Journal/Inbox.md' },
    ]);
    expect(groups).toEqual([
      { name: 'Journal', depth: 0, notes: ['Journal/Inbox.md'] },
      { name: 'Journal/2026', depth: 1, notes: ['Journal/2026/2026-12-23.md'] },
    ]);
  });

  it('indents root rows at 12 px and each level by 18 px', () => {
    expect(folderIndent(0)).toBe(12);
    expect(folderIndent(1)).toBe(30);
  });
});
