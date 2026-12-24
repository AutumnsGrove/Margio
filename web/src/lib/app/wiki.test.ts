import { describe, expect, it } from 'vitest';

import {
  createTargetFromLink,
  insertionFor,
  insertTargetFor,
  localAttachmentOptions,
  localNoteOptions,
  mergePickerOptions,
  triggerAtCol,
  withCreateOption,
} from './wiki';

describe('triggerAtCol', () => {
  it('opens on [[ and ![[ with the typed query', () => {
    expect(triggerAtCol('see [[slow', 10)).toEqual({
      kind: 'link',
      start: 4,
      end: 10,
      query: 'slow',
      embed: false,
    });
    expect(triggerAtCol('see ![[trail', 12)).toMatchObject({
      kind: 'link',
      start: 4,
      query: 'trail',
      embed: true,
    });
  });

  it('closes on ]], |, # and ^ and ignores inline code', () => {
    expect(triggerAtCol('[[Note]] after', 13)).toBeUndefined();
    expect(triggerAtCol('see [[slow]]', 8)).toBeUndefined();
    expect(triggerAtCol('[[new and [[old]]', 5)).toMatchObject({ query: 'new', start: 0 });
    expect(triggerAtCol('[[Note|alias', 12)).toBeUndefined();
    expect(triggerAtCol('[[Note#Heading', 14)).toBeUndefined();
    expect(triggerAtCol('`[[code`', 8)).toBeUndefined();
    expect(triggerAtCol('plain text', 10)).toBeUndefined();
  });

  it('opens # tag autocomplete after a delimiter', () => {
    expect(triggerAtCol('text #wri', 9)).toEqual({
      kind: 'tag',
      start: 5,
      end: 9,
      query: 'wri',
      embed: false,
    });
    expect(triggerAtCol('#', 1)).toMatchObject({ kind: 'tag', query: '' });
    expect(triggerAtCol('email@a#b', 9)).toBeUndefined();
    expect(triggerAtCol('`#code`', 7)).toBeUndefined();
  });
});

describe('insertionFor', () => {
  it('replaces the typed query and closes an unclosed [[', () => {
    const trigger = triggerAtCol('see [[slow', 10)!;
    expect(insertionFor({ doc: 'see [[slow', trigger, insert: 'Slow software' })).toEqual({
      from: 4,
      to: 10,
      insert: '[[Slow software]]',
    });
  });

  it('does not duplicate closing brackets when the cursor is before ]]', () => {
    const trigger = { kind: 'link' as const, start: 4, end: 10, query: 'slow', embed: false };
    expect(insertionFor({ doc: 'see [[slow]]', trigger, insert: 'Slow' })).toEqual({
      from: 4,
      to: 10,
      insert: '[[Slow',
    });
  });

  it('keeps the ! on an embed and inserts a tag with #', () => {
    const trigger = triggerAtCol('![[pic', 6)!;
    expect(insertionFor({ doc: '![[pic', trigger, insert: 'pic.png' }).insert).toBe('![[pic.png]]');
    const tag = triggerAtCol('text #wri', 9)!;
    expect(insertionFor({ doc: 'text #wri', trigger: tag, insert: 'writing' })).toEqual({
      from: 5,
      to: 9,
      insert: '#writing',
    });
  });
});

describe('insertTargetFor', () => {
  it('uses the basename when unique and the vault path when ambiguous', () => {
    const files = [
      { path: 'Notes/Idea.md', kind: 'note' },
      { path: 'Other/Idea.md', kind: 'note' },
      { path: 'Projects/Slow.md', kind: 'note' },
      { path: 'attachments/pic.png', kind: 'attachment' },
    ];
    expect(insertTargetFor('Notes/Idea.md', 'note', files)).toBe('Notes/Idea');
    expect(insertTargetFor('Projects/Slow.md', 'note', files)).toBe('Slow');
    expect(insertTargetFor('attachments/pic.png', 'attachment', files)).toBe('pic.png');
  });
});

describe('createTargetFromLink', () => {
  it('creates a bare name in the source folder and a path target at that path', () => {
    expect(createTargetFromLink('New note', 'Inbox/old.md')).toEqual({
      ok: true,
      path: 'Inbox/New note.md',
      title: 'New note',
      target: 'New note',
    });
    expect(createTargetFromLink('Projects/Ink/Sync', 'Notes/A.md')).toEqual({
      ok: true,
      path: 'Projects/Ink/Sync.md',
      title: 'Sync',
      target: 'Projects/Ink/Sync',
    });
    expect(createTargetFromLink('New note', 'Top.md')).toMatchObject({ path: 'New note.md' });
    expect(createTargetFromLink('Projects/Ink/Sync.md', 'Notes/A.md')).toEqual({
      ok: true,
      path: 'Projects/Ink/Sync.md',
      title: 'Sync',
      target: 'Projects/Ink/Sync',
    });
  });

  it('refuses invalid names and paths', () => {
    expect(createTargetFromLink('', 'A.md').ok).toBe(false);
    expect(createTargetFromLink('../gone', 'A.md').ok).toBe(false);
    expect(createTargetFromLink('a//b', 'A.md').ok).toBe(false);
    expect(createTargetFromLink('bad\\name', 'A.md').ok).toBe(false);
    expect(createTargetFromLink('bad\u0000name', 'A.md').ok).toBe(false);
    expect(createTargetFromLink('x'.repeat(600), 'A.md').ok).toBe(false);
  });
});

describe('picker ranking and merging', () => {
  const notes = [
    { path: 'Notes/Slow mornings.md', title: 'Slow mornings', updated_at: 10 },
    { path: 'Projects/Slow software.md', title: 'Slow software', updated_at: 20 },
    { path: 'Ideas/Other.md', title: 'Other', updated_at: 30 },
  ];
  const files = notes.map((n) => ({ path: n.path, kind: 'note' }));

  it('ranks exact title, then prefix, then substring, then path; empty lists recent', () => {
    expect(localNoteOptions('slow', notes, files).map((o) => o.title)).toEqual([
      'Slow software',
      'Slow mornings',
    ]);
    expect(localNoteOptions('', notes, files).map((o) => o.title)).toEqual([
      'Other',
      'Slow software',
      'Slow mornings',
    ]);
    expect(localNoteOptions('morning', notes, files).map((o) => o.title)).toEqual([
      'Slow mornings',
    ]);
  });

  it('maps embeddings to attachment filenames', () => {
    const attachments = [{ path: 'attachments/trail.png' }, { path: 'attachments/tea.webp' }];
    const all = [...files, ...attachments.map((a) => ({ path: a.path, kind: 'attachment' }))];
    expect(localAttachmentOptions('trail', attachments, all).map((o) => o.insert)).toEqual([
      'trail.png',
    ]);
  });

  it('merges remote FTS results without duplicates and adds a create row', () => {
    const local = localNoteOptions('slow', notes, files);
    const merged = mergePickerOptions(
      local,
      [{ path: 'Journal/2026/slow day.md', title: 'slow day', snippet: 'a [slow] morning' }],
      [...files, { path: 'Journal/2026/slow day.md', kind: 'note' }],
    );
    expect(merged.map((o) => o.path)).toEqual([
      'Projects/Slow software.md',
      'Notes/Slow mornings.md',
      'Journal/2026/slow day.md',
    ]);
    const withCreate = withCreateOption(merged, 'tangent', 'Notes/A.md');
    expect(withCreate.at(-1)).toMatchObject({
      type: 'create',
      path: 'Notes/tangent.md',
      insert: 'tangent',
    });
  });
});
