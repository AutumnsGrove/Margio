import { describe, expect, it } from 'vitest';

import { addTag, isFleeting, noteTags, removeTag } from './tags';

describe('noteTags', () => {
  it('reads frontmatter tags and inline tags, lowered and deduped', () => {
    const content = [
      '---',
      'title: A note',
      'tags:',
      '  - Fleeting',
      '  - Reading',
      '---',
      '',
      'Body with #fleeting and #ideas/sub and `#notatag`.',
      '',
    ].join('\n');
    expect(noteTags(content).sort()).toEqual(['fleeting', 'ideas/sub', 'reading']);
  });

  it('handles inline frontmatter lists and notes without frontmatter', () => {
    expect(noteTags('---\ntags: [one, Two]\n---\nbody #three\n').sort()).toEqual([
      'one',
      'three',
      'two',
    ]);
    expect(noteTags('just #one tag\n')).toEqual(['one']);
    expect(noteTags('no tags here')).toEqual([]);
  });
});

describe('addTag and removeTag', () => {
  it('creates a frontmatter block when the note has none', () => {
    const out = addTag('A quick thought.\n', 'fleeting');
    expect(out).toBe('---\ntags:\n  - fleeting\n---\nA quick thought.\n');
    expect(noteTags(out)).toContain('fleeting');
  });

  it('adds to existing tags and leaves unknown keys and body untouched', () => {
    const before = '---\ntitle: Kept\ntags:\n  - writing\n---\n\nWords. #existing\n';
    const out = addTag(before, 'fleeting');
    expect(out).toContain('title: Kept');
    expect(out).toContain('  - writing');
    expect(out).toContain('  - fleeting');
    expect(out).toContain('Words. #existing');
  });

  it('is a no-op when the tag is already there', () => {
    const before = '---\ntags:\n  - fleeting\n---\nBody\n';
    expect(addTag(before, 'fleeting')).toBe(before);
    expect(addTag(before, 'Fleeting')).toBe(before);
  });

  it('removes an inline tag from the body and leaves code and other tags alone', () => {
    const before = [
      '---',
      'title: Kept',
      '---',
      '',
      'A thought about #fleeting things and #other.',
      'Inline `#fleeting` stays code, and [[Note#fleeting]] stays a link.',
      '```',
      '#fleeting inside a fence stays',
      '```',
      '',
    ].join('\n');
    const out = removeTag(before, 'fleeting');
    expect(out).toContain('A thought about  things and #other.');
    expect(out).toContain('Inline `#fleeting` stays code');
    expect(out).toContain('[[Note#fleeting]] stays a link');
    expect(out).toContain('#fleeting inside a fence stays');
    expect(out).toContain('title: Kept');
    expect(noteTags(out)).not.toContain('fleeting');
    expect(noteTags(out)).toContain('other');
  });

  it('removes both frontmatter and inline occurrences of the tag', () => {
    const before = '---\ntags:\n  - fleeting\n---\n\nBody #fleeting here.\n';
    const out = removeTag(before, 'Fleeting');
    expect(out).not.toContain('tags:');
    expect(out).not.toContain('#fleeting');
    expect(out).toContain('Body  here.');
    expect(noteTags(out)).not.toContain('fleeting');
  });

  it('removes only the requested tag and drops an empty tags key', () => {
    const before = '---\ntitle: Kept\ntags:\n  - fleeting\n  - writing\n---\nBody\n';
    const out = removeTag(before, 'fleeting');
    expect(out).toContain('  - writing');
    expect(out).not.toContain('fleeting');
    expect(out).toContain('title: Kept');
    const only = removeTag('---\ntags:\n  - fleeting\n---\nBody\n', 'fleeting');
    expect(only).toBe('---\n---\nBody\n');
    expect(removeTag('Body\n', 'fleeting')).toBe('Body\n');
  });
});

describe('isFleeting', () => {
  it('is true only when the fleeting tag is present', () => {
    expect(isFleeting(['fleeting', 'reading'])).toBe(true);
    expect(isFleeting(['reading'])).toBe(false);
    expect(isFleeting([])).toBe(false);
  });

  it('mirrors the server parser for links, embeds and heading hashes', () => {
    const cases: [string, string[]][] = [
      ['[#fleeting](https://example.com)', ['fleeting']],
      ['[#fleeting](Note.md)', []],
      ['[[Note|#fleeting]]', []],
      ['[[Note #fleeting]]', []],
      ['[[Note#fleeting]]', []],
      ['![#fleeting](img.png)', []],
      ['##fleeting', []],
      ['a#fleeting', []],
      ['see #fleeting here', ['fleeting']],
    ];
    for (const [content, tags] of cases) {
      expect(noteTags(content), content).toEqual(tags);
    }
  });

  it('leaves link syntax and heading hashes alone when removing a tag', () => {
    const content =
      '[[Note|#fleeting]] [[Note #fleeting]] [x](Note.md) ![#fleeting](img.png) ##fleeting\n';
    expect(removeTag(content, 'fleeting')).toBe(content);
    expect(removeTag('Text #fleeting here.\n', 'fleeting')).toBe('Text  here.\n');
  });
});
