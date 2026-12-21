import { describe, expect, it } from 'vitest';

import {
  appendBlock,
  captureBody,
  captureEntry,
  captureTarget,
  deriveTitle,
  fleetingBody,
  logEntry,
  parseCaptureEntries,
} from './capture';

describe('capture entries', () => {
  it('formats a today line and indents continuation lines', () => {
    expect(captureEntry('Bread tonight', '09:57')).toBe('- 09:57 Bread tonight\n');
    expect(captureEntry('First line\nsecond line\n\nfourth', '09:57')).toBe(
      '- 09:57 First line\n  second line\n\n  fourth\n',
    );
  });

  it('logs a captured note with a wikilink', () => {
    expect(logEntry('Bread tonight', '09:57')).toBe('- 09:57 Captured [[Bread tonight]]\n');
  });

  it('adds a separating newline only when the head needs one', () => {
    expect(appendBlock(null, '- 09:57 hi\n')).toBe('- 09:57 hi\n');
    expect(appendBlock('', '- 09:57 hi\n')).toBe('- 09:57 hi\n');
    expect(appendBlock('body\n', '- 09:57 hi\n')).toBe('- 09:57 hi\n');
    expect(appendBlock('body', '- 09:57 hi\n')).toBe('\n- 09:57 hi\n');
  });

  it('parses captured lines back out of a daily note', () => {
    const content = [
      '# 2026-12-21',
      '',
      '- 07:48 Checked the starter',
      '- 09:57 A thought',
      '  with a second line',
      'Ordinary prose.',
      '- 11:20 [[Slow software]]',
      '',
    ].join('\n');
    expect(parseCaptureEntries(content)).toEqual([
      { time: '07:48', text: 'Checked the starter' },
      { time: '09:57', text: 'A thought with a second line' },
      { time: '11:20', text: '[[Slow software]]' },
    ]);
  });
});

describe('capture bodies', () => {
  it('trims the text and ends it with one newline', () => {
    expect(captureBody('  A thought  \n\n')).toBe('A thought\n');
  });

  it('tags a fleeting note in frontmatter above the body', () => {
    const body = fleetingBody('A fleeting thought');
    expect(body).toBe('---\ntags:\n  - fleeting\n---\n\nA fleeting thought\n');
  });
});

describe('deriveTitle', () => {
  it('takes the first six words of the first line, markdown stripped', () => {
    expect(deriveTitle('# Slow software for a quiet morning\nmore words')).toBe(
      'Slow software for a quiet morning',
    );
    expect(deriveTitle('- [ ] Call Maya about the projector before Friday\nrest')).toBe(
      'Call Maya about the projector before',
    );
    expect(deriveTitle('**One** ==two== three four five six seven')).toBe(
      'One two three four five six',
    );
  });

  it('turns slashes into dashes and falls back to Untitled', () => {
    expect(deriveTitle('TCP/IP notes\n')).toBe('TCP-IP notes');
    expect(deriveTitle('   \n\n')).toBe('Untitled');
    expect(deriveTitle('# \n')).toBe('Untitled');
    expect(deriveTitle('..\n')).toBe('Untitled');
  });
});

describe('captureTarget', () => {
  const base = { existingPaths: [] as string[] };

  it('uses the picker folder and a typed title', () => {
    expect(
      captureTarget({ ...base, titleInput: 'Bread tonight', text: 'x', folder: 'Notes' }),
    ).toEqual({
      ok: true,
      path: 'Notes/Bread tonight.md',
      title: 'Bread tonight',
    });
  });

  it('derives a title from the text when the field is empty', () => {
    expect(
      captureTarget({ ...base, titleInput: '', text: 'Check the starter', folder: 'Inbox' }),
    ).toEqual({
      ok: true,
      path: 'Inbox/Check the starter.md',
      title: 'Check the starter',
    });
  });

  it('parses a folder path typed in the title, overriding the picker', () => {
    expect(
      captureTarget({ ...base, titleInput: 'Ideas/Drafts/New seed', text: 'x', folder: 'Inbox' }),
    ).toEqual({
      ok: true,
      path: 'Ideas/Drafts/New seed.md',
      title: 'New seed',
    });
  });

  it('refuses an empty, dotted or broken title path', () => {
    for (const bad of ['Ideas//Name', 'Ideas/../Name', '/Name', 'Ideas/', 'A\\B', 'line\nbreak']) {
      const res = captureTarget({ ...base, titleInput: bad, text: 'x', folder: 'Inbox' });
      expect(res.ok, JSON.stringify(bad)).toBe(false);
    }
    const long = 'x'.repeat(520);
    expect(captureTarget({ ...base, titleInput: long, text: 'x', folder: 'Inbox' }).ok).toBe(false);
  });

  it('adds a suffix when the title is taken, case-insensitively', () => {
    const first = captureTarget({
      titleInput: 'Bread tonight',
      text: 'x',
      folder: 'Inbox',
      existingPaths: ['Inbox/Bread tonight.md'],
    });
    expect(first).toEqual({ ok: true, path: 'Inbox/Bread tonight 2.md', title: 'Bread tonight 2' });
    const third = captureTarget({
      titleInput: 'Bread tonight',
      text: 'x',
      folder: 'Inbox',
      existingPaths: ['Inbox/bread tonight.md', 'Inbox/Bread tonight 2.md'],
    });
    expect(third).toEqual({ ok: true, path: 'Inbox/Bread tonight 3.md', title: 'Bread tonight 3' });
  });

  it('derives an Untitled path for text that yields no title', () => {
    expect(captureTarget({ ...base, titleInput: '', text: '!!', folder: 'Inbox' })).toEqual({
      ok: true,
      path: 'Inbox/Untitled.md',
      title: 'Untitled',
    });
  });
});
