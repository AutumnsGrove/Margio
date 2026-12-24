import { describe, expect, it } from 'vitest';

import {
  filterCommands,
  paletteSections,
  parseSwitcher,
  pushRecent,
  readList,
  togglePin,
  writeList,
  type Command,
} from './commands';
import { fuzzyScore, switcherNotes, type SwitcherNote } from './switcher';

function cmd(id: string, group: Command['group'], title: string, enabled = true): Command {
  return { id, group, title, enabled };
}

const COMMANDS: Command[] = [
  cmd('new', 'Capture', 'New note'),
  cmd('fleeting', 'Capture', 'New fleeting note'),
  cmd('today', 'Go to', "Today's note"),
  cmd('search', 'Go to', 'Search'),
  cmd('reading', 'View', 'Toggle Reading mode'),
  cmd('sync', 'Sync', 'Sync now'),
  cmd('history', 'This note', 'Show history', false),
];

describe('filterCommands', () => {
  it('matches on the title, case-folded, and keeps enabled commands only', () => {
    expect(filterCommands(COMMANDS, 'NOTE').map((c) => c.id)).toEqual(['new', 'fleeting', 'today']);
    expect(filterCommands(COMMANDS, 'history')).toEqual([]);
  });

  it('matches on the group name too, and an empty query lists everything enabled', () => {
    expect(filterCommands(COMMANDS, 'sync').map((c) => c.id)).toEqual(['sync']);
    expect(filterCommands(COMMANDS, 'go to').map((c) => c.id)).toEqual(['today', 'search']);
    expect(filterCommands(COMMANDS, '')).toHaveLength(6);
  });
});

describe('paletteSections', () => {
  it('shows Pinned, then Recent without repeats, then the full grouped list', () => {
    const sections = paletteSections(COMMANDS, ['sync'], ['search', 'sync', 'today'], '');
    expect(sections.map((s) => s.label)).toEqual([
      'Pinned',
      'Recent',
      'Capture',
      'Go to',
      'View',
      'Sync',
    ]);
    expect(sections[0].commands.map((c) => c.id)).toEqual(['sync']);
    expect(sections[1].commands.map((c) => c.id)).toEqual(['search', 'today']);
    // The full grouped list still carries every enabled command, pinned or not.
    expect(sections.flatMap((s) => s.commands).filter((c) => c.id === 'sync')).toHaveLength(2);
  });

  it('drops a section that would be empty and forgets pins for commands that are gone', () => {
    const sections = paletteSections(COMMANDS, ['gone', 'history'], [], '');
    expect(sections.map((s) => s.label)).toEqual(['Capture', 'Go to', 'View', 'Sync']);
  });

  it('groups only the matches when there is a query, with no Pinned or Recent', () => {
    const sections = paletteSections(COMMANDS, ['sync'], ['search'], 'note');
    expect(sections.map((s) => s.label)).toEqual(['Capture', 'Go to']);
    expect(sections.flatMap((s) => s.commands.map((c) => c.id))).toEqual([
      'new',
      'fleeting',
      'today',
    ]);
    expect(paletteSections(COMMANDS, [], [], 'zzz')).toEqual([]);
  });
});

describe('pins and recents', () => {
  it('toggles a pin on and off and keeps the order', () => {
    expect(togglePin([], 'sync')).toEqual(['sync']);
    expect(togglePin(['sync'], 'search')).toEqual(['sync', 'search']);
    expect(togglePin(['sync', 'search'], 'sync')).toEqual(['search']);
  });

  it('pushes a recent to the front, deduplicated and capped', () => {
    expect(pushRecent(['a', 'b'], 'c', 3)).toEqual(['c', 'a', 'b']);
    expect(pushRecent(['a', 'b'], 'b', 3)).toEqual(['b', 'a']);
    expect(pushRecent(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
  });

  it('reads back only a list of strings and survives junk or a refused store', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    writeList(storage, 'pins', ['sync', 'search']);
    expect(readList(storage, 'pins')).toEqual(['sync', 'search']);
    store.set('bad', '{not json');
    expect(readList(storage, 'bad')).toEqual([]);
    store.set('mixed', JSON.stringify(['a', 4, null]));
    expect(readList(storage, 'mixed')).toEqual(['a']);
    expect(readList(null, 'pins')).toEqual([]);
    expect(() => writeList(null, 'pins', ['a'])).not.toThrow();
  });
});

describe('parseSwitcher', () => {
  it('is notes mode by default and palette mode behind a leading >', () => {
    expect(parseSwitcher('lamplit')).toEqual({ mode: 'notes', query: 'lamplit' });
    expect(parseSwitcher('> sync')).toEqual({ mode: 'palette', query: 'sync' });
    expect(parseSwitcher('  >')).toEqual({ mode: 'palette', query: '' });
    expect(parseSwitcher('')).toEqual({ mode: 'notes', query: '' });
  });
});

describe('fuzzyScore and switcherNotes', () => {
  const notes: SwitcherNote[] = [
    { path: 'Ideas/Lamplit doorway.md', title: 'Lamplit doorway', updatedAt: 10 },
    { path: 'Journal/2026-12-23.md', title: '2026-12-23', updatedAt: 30 },
    { path: 'Notes/Doors.md', title: 'Doors', updatedAt: 20 },
    { path: 'Notes/Lamp.md', title: 'Lamp', updatedAt: 5 },
  ];

  it('ranks exact, prefix, word prefix, substring, then subsequence', () => {
    const score = (q: string, t: string): number => fuzzyScore(q, t) ?? -1;
    expect(score('lamp', 'Lamp')).toBeGreaterThan(score('lamp', 'Lamplit doorway'));
    expect(score('lamp', 'Lamplit doorway')).toBeGreaterThan(score('door', 'Lamplit doorway'));
    expect(score('door', 'Lamplit doorway')).toBeGreaterThan(score('ldw', 'Lamplit doorway'));
    expect(fuzzyScore('zz', 'Lamp')).toBeNull();
    expect(fuzzyScore('', 'Lamp')).toBe(0);
  });

  it('lists the most recent notes for an empty query and the best matches for words', () => {
    expect(switcherNotes('', notes).map((n) => n.title)).toEqual([
      '2026-12-23',
      'Doors',
      'Lamplit doorway',
      'Lamp',
    ]);
    expect(switcherNotes('doo', notes).map((n) => n.title)).toEqual(['Doors', 'Lamplit doorway']);
    // A prefix tie goes to the more recently updated note, then the title.
    expect(switcherNotes('lam', notes).map((n) => n.title)).toEqual(['Lamplit doorway', 'Lamp']);
    expect(switcherNotes('dw', notes).map((n) => n.title)).toEqual(['Lamplit doorway']);
    expect(switcherNotes('zzz', notes)).toEqual([]);
  });

  it('honours the limit', () => {
    expect(switcherNotes('', notes, 2).map((n) => n.title)).toEqual(['2026-12-23', 'Doors']);
  });
});
