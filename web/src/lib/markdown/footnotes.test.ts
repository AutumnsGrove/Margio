import { describe, expect, it } from 'vitest';

import { addFootnote, deleteFootnote, footnoteNumbers } from './footnotes';

describe('footnotes (D34 margin notes)', () => {
  it('finds the numbers in use', () => {
    expect(footnoteNumbers('a[^1] b[^3]\n\n[^1]: one\n[^3]: three\n')).toEqual([1, 3]);
    expect(footnoteNumbers('no notes')).toEqual([]);
  });

  it('adds a reference at the caret and a definition at the end', () => {
    const { text, refAt } = addFootnote('Some text.\n', 10, 'a thought');
    expect(text).toBe('Some text.[^1]\n\n[^1]: a thought\n');
    expect(refAt).toBe(10 + '[^1]'.length);
  });

  it('numbers a new footnote after the highest one', () => {
    const { text } = addFootnote('a[^1] b[^2]\n', 0, 'third');
    expect(text.startsWith('[^3]a')).toBe(true);
    expect(text).toContain('[^3]: third\n');
  });

  it('deletes a footnote and renumbers the ones after it (D65)', () => {
    const before = 'One[^1] two[^2] three[^3].\n\n[^1]: first\n[^2]: second\n[^3]: third\n';
    const after = deleteFootnote(before, 2);
    expect(after).toBe('One[^1] two three[^2].\n\n[^1]: first\n[^2]: third\n');
  });

  it('deletes by source label even when labels have gaps or are out of order', () => {
    const before =
      'Two first[^2] then one[^1] and three[^3].\n\n[^1]: first\n[^2]: second\n[^3]: third\n';
    // [^2] is the first reference but its label is 2: deleting label 2 removes the middle definition,
    // renumbers 3 down to 2, and leaves label 1 alone.
    expect(deleteFootnote(before, '2')).toBe(
      'Two first then one[^1] and three[^2].\n\n[^1]: first\n[^2]: third\n',
    );
  });

  it('removes a named footnote without renumbering numeric ones', () => {
    const before = 'Body[^n] and more[^1].\n\n[^n]: named\n[^1]: one\n';
    expect(deleteFootnote(before, 'n')).toBe('Body and more[^1].\n\n[^1]: one\n');
  });

  it('leaves the note alone when the number does not exist', () => {
    const before = 'Just text.\n';
    expect(deleteFootnote(before, 4)).toBe(before);
  });
});
