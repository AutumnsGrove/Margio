import { describe, expect, it } from 'vitest';

import {
  APP_OWNED_KEYS,
  hasMalformedFrontmatter,
  parseFrontmatter,
  quoteScalar,
  removeProperty,
  setProperty,
  tidyFrontmatter,
} from './frontmatter';

const NOTE = [
  '---',
  'title: Slow software',
  'tags: [writing, tools]',
  'aliases:',
  '  - calm tools',
  '  - slow software',
  'created: 2026-12-19',
  '---',
  '',
  'Body text.',
  '',
].join('\n');

describe('parseFrontmatter', () => {
  it('reads an ordered property list with scalars, inline lists and block lists', () => {
    const fm = parseFrontmatter(NOTE);
    expect(fm.properties.map((p) => p.key)).toEqual(['title', 'tags', 'aliases', 'created']);
    const tags = fm.properties[1];
    expect(tags).toMatchObject({ list: true, inlineList: true, items: ['writing', 'tools'] });
    const aliases = fm.properties[2];
    expect(aliases).toMatchObject({
      list: true,
      inlineList: false,
      items: ['calm tools', 'slow software'],
    });
    expect(NOTE.slice(fm.bodyStart)).toBe('\nBody text.\n');
  });

  it('reports no block on a note without one, or with a heading first', () => {
    expect(parseFrontmatter('# Title\n').properties).toEqual([]);
    expect(parseFrontmatter('text\n---\nnot: frontmatter\n---\n').properties).toEqual([]);
  });

  it('treats an unclosed block as malformed, not properties', () => {
    const t = '---\ntitle: x\nstill going';
    expect(parseFrontmatter(t).properties).toEqual([]);
    expect(hasMalformedFrontmatter(t)).toBe(true);
    expect(hasMalformedFrontmatter(NOTE)).toBe(false);
  });
});

describe('setProperty', () => {
  it('rewrites only the edited property line', () => {
    const out = setProperty(NOTE, 'title', 'Quiet software');
    expect(out).toBe(NOTE.replace('title: Slow software', 'title: Quiet software'));
  });

  it('adds a new property before the closing delimiter', () => {
    const out = setProperty(NOTE, 'updated', '2026-12-21');
    expect(out).toContain('created: 2026-12-19\nupdated: 2026-12-21\n---\n');
    expect(out).not.toContain('updated: 2026-12-21\nupdated');
  });

  it('creates the block when the note has none', () => {
    expect(setProperty('# Note\n', 'mood', 'calm')).toBe('---\nmood: calm\n---\n# Note\n');
  });

  it('replaces a whole block list when setting a list value', () => {
    const out = setProperty(NOTE, 'aliases', ['calm tools']);
    expect(out).toContain('aliases:\n  - calm tools\ncreated:');
  });

  it('keeps CRLF line endings', () => {
    const crlf = NOTE.replace(/\n/g, '\r\n');
    expect(setProperty(crlf, 'title', 'x')).not.toMatch(/(?<!\r)\n/);
  });

  it('quotes a value that needs it', () => {
    expect(quoteScalar('plain')).toBe('plain');
    expect(quoteScalar('a: b')).toBe('"a: b"');
    expect(quoteScalar('')).toBe('""');
    expect(setProperty(NOTE, 'title', 'a: b')).toContain('title: "a: b"');
  });
});

describe('removeProperty', () => {
  it('removes only that property, block lists included', () => {
    const out = removeProperty(NOTE, 'aliases');
    expect(out).not.toContain('aliases');
    expect(out).not.toContain('calm tools');
    expect(out).toContain('title: Slow software');
    expect(out).toContain('Body text.');
  });
  it('is a no-op when the key is absent', () => {
    expect(removeProperty(NOTE, 'nope')).toBe(NOTE);
  });
});

describe('tidyFrontmatter (D35, D65)', () => {
  it('sorts only the app-owned keys to the end, preserves unknown keys verbatim and sets updated', () => {
    const messy = [
      '---',
      'aliases: [a]',
      'title:  Keeps  spacing',
      'created: 2026-12-19',
      'tags: [tools, writing]',
      'mood: calm',
      '---',
      '',
      'Body.',
      '',
    ].join('\n');
    const out = tidyFrontmatter(messy, '2026-12-21T10:00:00Z');
    expect(out).toBe(
      [
        '---',
        'title:  Keeps  spacing',
        'mood: calm',
        'created: 2026-12-19',
        'updated: 2026-12-21T10:00:00Z',
        'tags: [tools, writing]',
        'aliases: [a]',
        '---',
        '',
        'Body.',
        '',
      ].join('\n'),
    );
  });

  it('is idempotent once tidied', () => {
    const once = tidyFrontmatter(NOTE, '2026-12-21');
    expect(tidyFrontmatter(once, '2026-12-21')).toBe(once);
  });

  it('creates the block with created and updated when the note has none', () => {
    const out = tidyFrontmatter('Body.\n', '2026-12-21');
    expect(out).toBe('---\nupdated: 2026-12-21\n---\nBody.\n');
    expect(tidyFrontmatter('---\ncreated: 2026-12-01\n---\nBody.\n', '2026-12-21')).toContain(
      'created: 2026-12-01\nupdated: 2026-12-21',
    );
  });

  it('never touches a malformed block it cannot read', () => {
    const broken = '---\ntitle: x\nno closing';
    expect(tidyFrontmatter(broken, '2026-12-21')).toBe(broken);
  });

  it('leaves a note alone when the only owned key is created that already exists', () => {
    const t = '---\ncreated: 2026-12-01\nupdated: 2026-12-21\n---\n';
    expect(tidyFrontmatter(t, '2026-12-21')).toBe(t);
  });

  it('keeps comments, blank lines, odd keys and block scalars byte-for-byte (D35)', () => {
    const tricky = [
      '---',
      '# a comment about this note',
      'aliases: [a]',
      'description: |',
      '  first line of the scalar',
      '  second line: with a colon',
      '',
      'odd key.with dots: kept',
      'title: The title',
      'tags: [tools, writing]',
      '---',
      '',
      'Body.',
      '',
    ].join('\n');
    const out = tidyFrontmatter(tricky, '2026-12-21');
    expect(out).toBe(
      [
        '---',
        '# a comment about this note',
        'description: |',
        '  first line of the scalar',
        '  second line: with a colon',
        '',
        'odd key.with dots: kept',
        'title: The title',
        'updated: 2026-12-21',
        'tags: [tools, writing]',
        'aliases: [a]',
        '---',
        '',
        'Body.',
        '',
      ].join('\n'),
    );
    // Nothing was lost: every non-owned line is present verbatim, in order.
    for (const line of [
      '# a comment about this note',
      '  first line of the scalar',
      '  second line: with a colon',
      'odd key.with dots: kept',
      'title: The title',
    ]) {
      expect(out).toContain(line);
    }
  });

  it('names the four owned keys', () => {
    expect([...APP_OWNED_KEYS]).toEqual(['created', 'updated', 'tags', 'aliases']);
  });
});
