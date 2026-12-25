import { describe, expect, it } from 'vitest';

import {
  DeviceSearchIndex,
  filterRelated,
  markParts,
  parseQuery,
  plainText,
  type SearchDoc,
} from './search';

function doc(over: Partial<SearchDoc> & { path: string }): SearchDoc {
  return {
    title: over.path.split('/').pop()!.replace(/\.md$/, ''),
    tags: [],
    updatedAt: 0,
    body: '',
    ...over,
  };
}

describe('parseQuery', () => {
  it('splits plain words, lowered and deduplicated, keeping the typed order', () => {
    expect(parseQuery('  Lamplit  DOORWAY lamplit ')).toEqual({
      terms: ['lamplit', 'doorway'],
      tags: [],
      paths: [],
    });
  });

  it('reads tag: and path: operators out of the words', () => {
    expect(parseQuery('tag:Work lamplit path:Journal/2026')).toEqual({
      terms: ['lamplit'],
      tags: ['work'],
      paths: ['journal/2026'],
    });
  });

  it('strips a leading # from a tag operator and keeps a colon that is not an operator', () => {
    expect(parseQuery('tag:#writing/essays')).toEqual({
      terms: [],
      tags: ['writing/essays'],
      paths: [],
    });
    expect(parseQuery('12:30 standup')).toEqual({
      terms: ['12', '30', 'standup'],
      tags: [],
      paths: [],
    });
  });

  it('ignores empty operators and punctuation-only input', () => {
    expect(parseQuery('')).toEqual({ terms: [], tags: [], paths: [] });
    expect(parseQuery('tag: path:  ... ')).toEqual({ terms: [], tags: [], paths: [] });
  });
});

describe('DeviceSearchIndex', () => {
  it('finds a note by its title and marks the hit in the title', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: 'Ideas/Lamplit doorway.md', title: 'Lamplit doorway' }));
    const [hit] = idx.search('lamplit');
    expect(hit?.path).toBe('Ideas/Lamplit doorway.md');
    expect(hit?.titleHit).toBe(true);
    expect(markParts(hit.title, parseQuery('lamplit').terms)).toEqual([
      { text: 'Lamplit', hit: true },
      { text: ' doorway', hit: false },
    ]);
  });

  it('finds a note by its body when the device holds the body, with a snippet around the first hit', () => {
    const idx = new DeviceSearchIndex();
    idx.set(
      doc({
        path: 'Ideas/Doors.md',
        title: 'Doors',
        body: 'One two three four five six seven eight nine ten eleven twelve lamplit thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour',
      }),
    );
    const [hit] = idx.search('lamplit');
    expect(hit?.path).toBe('Ideas/Doors.md');
    expect(hit?.titleHit).toBe(false);
    const text = plainText(hit.snippet);
    expect(text).toContain('lamplit');
    expect(text.startsWith('…')).toBe(true);
    expect(text.endsWith('…')).toBe(true);
    expect(hit.snippet.find((p) => p.hit)?.text).toBe('lamplit');
    // Four words before the hit, eight after: the window stays small.
    const words = text.replace(/…/g, '').trim().split(/\s+/);
    expect(words.length).toBeGreaterThanOrEqual(10);
    expect(words.length).toBeLessThanOrEqual(16);
  });

  it('ANDs the words and prefix-matches the last one as you type', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: 'A.md', title: 'Lamplit doorway', body: '' }));
    idx.set(doc({ path: 'B.md', title: 'Lamplit window', body: '' }));
    expect(idx.search('lamplit door').map((h) => h.path)).toEqual(['A.md']);
    expect(idx.search('lamplit win').map((h) => h.path)).toEqual(['B.md']);
  });

  it('filters by tag: and path: operators, and by the folder and tag chips', () => {
    const idx = new DeviceSearchIndex();
    idx.set(
      doc({
        path: 'Journal/2026-12-23.md',
        title: '2026-12-23',
        tags: ['work', 'writing/essays'],
        body: 'a lamplit room',
      }),
    );
    idx.set(doc({ path: 'Notes/Walk.md', title: 'Walk', tags: ['life'], body: 'a lamplit path' }));
    expect(idx.search('lamplit tag:work').map((h) => h.path)).toEqual(['Journal/2026-12-23.md']);
    expect(idx.search('lamplit tag:writing/essays').map((h) => h.path)).toEqual([
      'Journal/2026-12-23.md',
    ]);
    expect(idx.search('lamplit tag:writing').map((h) => h.path)).toEqual([]);
    expect(idx.search('lamplit path:notes').map((h) => h.path)).toEqual(['Notes/Walk.md']);
    expect(idx.search('lamplit', { folder: 'Journal' }).map((h) => h.path)).toEqual([
      'Journal/2026-12-23.md',
    ]);
    expect(idx.search('lamplit', { tag: 'life' }).map((h) => h.path)).toEqual(['Notes/Walk.md']);
  });

  it('filters a folder chip by the whole folder and everything under it', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: 'Journal/2026/a.md', title: 'a', body: 'lamplit' }));
    idx.set(doc({ path: 'Journal/2027/b.md', title: 'b', body: 'lamplit' }));
    idx.set(doc({ path: 'Journalism/c.md', title: 'c', body: 'lamplit' }));
    expect(
      idx
        .search('lamplit', { folder: 'Journal/2026' })
        .map((h) => h.path)
        .sort(),
    ).toEqual(['Journal/2026/a.md']);
    expect(idx.search('lamplit', { folder: 'Journal' }).map((h) => h.path)).toHaveLength(2);
  });

  it('ranks a title hit above a body hit, then the more recently updated, then the path', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: 'Body.md', title: 'Body', body: 'lamplit here', updatedAt: 500 }));
    idx.set(doc({ path: 'Title b.md', title: 'Lamplit b', updatedAt: 100 }));
    idx.set(doc({ path: 'Title a.md', title: 'Lamplit a', updatedAt: 100 }));
    expect(idx.search('lamplit').map((h) => h.path)).toEqual([
      'Title a.md',
      'Title b.md',
      'Body.md',
    ]);
  });

  it('keeps a note whose body is not held searchable by title, path and tags, with no snippet', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: 'Held/Notes.md', title: 'Held notes', body: null, tags: ['kept'] }));
    expect(idx.search('held')[0]?.path).toBe('Held/Notes.md');
    expect(idx.search('kept')[0]?.path).toBe('Held/Notes.md');
    expect(idx.search('kept')[0]?.snippet).toEqual([]);
    // A word that only lives in the body cannot match when the device does not hold the body.
    expect(idx.search('elsewhere')).toEqual([]);
  });

  it('returns nothing for an empty query, and nothing for an unknown word', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: 'A.md', title: 'Alpha', body: 'alpha' }));
    expect(idx.search('')).toEqual([]);
    expect(idx.search('   ')).toEqual([]);
    expect(idx.search('beta')).toEqual([]);
  });

  it('replaces a note on set and forgets it on delete', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: 'A.md', title: 'Alpha', body: 'alpha lamplit' }));
    idx.set(doc({ path: 'A.md', title: 'Alpha', body: 'alpha' }));
    expect(idx.search('lamplit')).toEqual([]);
    expect(idx.search('alpha')).toHaveLength(1);
    idx.delete('A.md');
    expect(idx.search('alpha')).toEqual([]);
    expect(idx.docs()).toHaveLength(0);
  });

  it('ignores notes under _ink/ and tombstones', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: '_ink/settings.md', title: 'settings', body: 'lamplit' }));
    idx.set(doc({ path: 'Gone.md', title: 'Gone', body: 'lamplit', deleted: true }));
    expect(idx.search('lamplit')).toEqual([]);
  });

  it('honours the limit and clear()', () => {
    const idx = new DeviceSearchIndex();
    for (let i = 0; i < 5; i++) idx.set(doc({ path: `N${i}.md`, title: `Lamplit ${i}` }));
    expect(idx.search('lamplit', { limit: 3 })).toHaveLength(3);
    idx.clear();
    expect(idx.search('lamplit')).toEqual([]);
  });

  it('answers bodyMatches for the picker from the same index and ranking', () => {
    const idx = new DeviceSearchIndex();
    idx.set(doc({ path: 'A.md', title: 'Alpha', body: 'a lamplit room' }));
    idx.set(doc({ path: 'B.md', title: 'Lamplit', body: 'nothing here' }));
    expect(idx.bodyMatches('lamplit').map((h) => h.path)).toEqual(['A.md']);
    expect(idx.bodyMatches('   ')).toEqual([]);
  });
});

describe('filterRelated', () => {
  it('drops notes the word results already show, dedupes, and keeps the server order up to the limit', () => {
    const hits = [{ path: 'Notes/a.md' }];
    const related = [
      { path: 'Notes/a.md' },
      { path: 'Notes/b.md' },
      { path: 'Notes/b.md' },
      { path: 'Notes/c.md' },
      { path: 'Notes/d.md' },
    ];
    expect(filterRelated(hits, related, 2).map((r) => r.path)).toEqual([
      'Notes/b.md',
      'Notes/c.md',
    ]);
    expect(filterRelated([], related, 10).map((r) => r.path)).toEqual([
      'Notes/a.md',
      'Notes/b.md',
      'Notes/c.md',
      'Notes/d.md',
    ]);
    expect(filterRelated(hits, [], 3)).toEqual([]);
  });
});
