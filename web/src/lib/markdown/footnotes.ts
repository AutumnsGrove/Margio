/**
 * Margin notes are standard markdown footnotes (D34): `[^1]` in the text and `[^1]: the note` at the end.
 * Deleting one renumbers the rest so the order stays gapless (D65).
 */

export function footnoteNumbers(text: string): number[] {
  const seen = new Set<number>();
  for (const m of text.matchAll(/\[\^(\d+)\]/g)) seen.add(Number(m[1]));
  return [...seen].sort((a, b) => a - b);
}

/** Adds a new footnote after the caret: the reference at `pos`, the definition at the end of the note. */
export function addFootnote(
  text: string,
  pos: number,
  noteText: string,
): { text: string; refAt: number } {
  const numbers = footnoteNumbers(text);
  const n = numbers.length === 0 ? 1 : Math.max(...numbers) + 1;
  const ref = `[^${n}]`;
  const before = text.slice(0, pos);
  const after = text.slice(pos);
  const sep = text.length === 0 || text.endsWith('\n') ? '' : '\n';
  const out = `${before}${ref}${after}${sep}\n[^${n}]: ${noteText}\n`;
  return { text: out, refAt: pos + ref.length };
}

/**
 * Deletes footnote `label` (both every reference and its definition). A numeric label also renumbers the
 * ones after it down by one, so `[^3]` becomes `[^2]` (D65); a named label (`[^note]`) is simply removed.
 * Definitions keep their order; other text is untouched.
 */
export function deleteFootnote(text: string, label: string | number): string {
  const labelText = String(label);
  const escaped = labelText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The definition line first (anchored at the line start), then any references in the text.
  let out = text
    .replace(new RegExp(`^\\[\\^${escaped}\\]:[^\\n]*\\n?`, 'gm'), '')
    .replace(new RegExp(`\\[\\^${escaped}\\]`, 'g'), '');
  if (/^\d+$/.test(labelText)) {
    const n = Number(labelText);
    // Renumber every number greater than n down by one, in references and definitions.
    out = out.replace(/\[\^(\d+)\]/g, (whole, num: string) => {
      const k = Number(num);
      return k > n ? `[^${k - 1}]` : whole;
    });
  }
  // Tidy a doubled blank line left where the definition was.
  return out.replace(/\n{3,}$/, '\n\n');
}
