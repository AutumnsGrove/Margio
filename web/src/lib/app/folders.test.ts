import { describe, expect, it } from 'vitest';

import {
  folderCrumb,
  folderIndent,
  folderLabel,
  folderName,
  folderTree,
  TOP_LEVEL,
} from './folders';

describe('folderTree', () => {
  it('returns nothing for an empty vault', () => {
    expect(folderTree([])).toEqual([]);
  });

  it('names the root folder and sorts top-level folders by name', () => {
    const tree = folderTree([
      { path: 'Projects/Weekend workshop.md' },
      { path: 'Root note.md' },
      { path: 'Inbox/Untitled.md' },
    ]);
    expect(tree.map((f) => [f.path, f.name, f.depth])).toEqual([
      ['', TOP_LEVEL, 0],
      ['Inbox', 'Inbox', 0],
      ['Projects', 'Projects', 0],
    ]);
    expect(tree[0].notes).toEqual(['Root note.md']);
  });

  it('keeps notes in their own folder and sorts them by title', () => {
    const tree = folderTree([
      { path: 'Notes/Slow software.md' },
      { path: 'Notes/Garden of small tools.md' },
      { path: 'Projects/Weekend workshop.md' },
    ]);
    expect(tree).toEqual([
      {
        path: 'Notes',
        name: 'Notes',
        depth: 0,
        notes: ['Notes/Garden of small tools.md', 'Notes/Slow software.md'],
        children: [],
        count: 2,
      },
      {
        path: 'Projects',
        name: 'Projects',
        depth: 0,
        notes: ['Projects/Weekend workshop.md'],
        children: [],
        count: 1,
      },
    ]);
  });

  it('nests subfolders under their parents and counts every note below', () => {
    const tree = folderTree([
      { path: 'Journal/2026/2026-12-23.md' },
      { path: 'Journal/Inbox.md' },
      { path: 'Journal/2024/2024-01-01.md' },
    ]);
    expect(tree).toEqual([
      {
        path: 'Journal',
        name: 'Journal',
        depth: 0,
        notes: ['Journal/Inbox.md'],
        count: 3,
        children: [
          {
            path: 'Journal/2024',
            name: '2024',
            depth: 1,
            notes: ['Journal/2024/2024-01-01.md'],
            children: [],
            count: 1,
          },
          {
            path: 'Journal/2026',
            name: '2026',
            depth: 1,
            notes: ['Journal/2026/2026-12-23.md'],
            children: [],
            count: 1,
          },
        ],
      },
    ]);
  });

  it('makes a row for an ancestor folder that holds no notes itself', () => {
    const tree = folderTree([
      { path: 'Journal/2024/3 - March/Day.md' },
      { path: 'Journal/Trans/Journal/Copy.md' },
    ]);
    expect(tree).toEqual([
      {
        path: 'Journal',
        name: 'Journal',
        depth: 0,
        notes: [],
        count: 2,
        children: [
          {
            path: 'Journal/2024',
            name: '2024',
            depth: 1,
            notes: [],
            count: 1,
            children: [
              {
                path: 'Journal/2024/3 - March',
                name: '3 - March',
                depth: 2,
                notes: ['Journal/2024/3 - March/Day.md'],
                children: [],
                count: 1,
              },
            ],
          },
          {
            path: 'Journal/Trans',
            name: 'Trans',
            depth: 1,
            notes: [],
            count: 1,
            children: [
              {
                path: 'Journal/Trans/Journal',
                name: 'Journal',
                depth: 2,
                notes: ['Journal/Trans/Journal/Copy.md'],
                children: [],
                count: 1,
              },
            ],
          },
        ],
      },
    ]);
  });

  it('keeps a real folder named (top level) apart from the root', () => {
    const tree = folderTree([{ path: 'Root note.md' }, { path: '(top level)/Nested note.md' }]);
    expect(tree.map((f) => [f.path, f.name, f.depth])).toEqual([
      ['', TOP_LEVEL, 0],
      ['(top level)', TOP_LEVEL, 0],
    ]);
    expect(tree[0].notes).toEqual(['Root note.md']);
    expect(tree[1].notes).toEqual(['(top level)/Nested note.md']);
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

  it('names a row by its last segment, or the root', () => {
    expect(folderName('')).toBe(TOP_LEVEL);
    expect(folderName('Journal')).toBe('Journal');
    expect(folderName('Journal/2026')).toBe('2026');
  });

  it('spaces nested crumbs for the capture sheet', () => {
    expect(folderCrumb('')).toBe(TOP_LEVEL);
    expect(folderCrumb('Journal/2026')).toBe('Journal / 2026');
  });
});
