/**
 * Fenced code highlighting for Reading mode: the same Lezer grammars CodeMirror uses, so a fence looks the
 * same in both modes. Grammars are loaded lazily by language name (`@codemirror/language-data`); an unknown
 * or plain fence is returned escaped.
 */
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { classHighlighter, highlightTree } from '@lezer/highlight';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Returns highlighted HTML spans (no outer `<pre>`) for `code` in `lang`, or escaped code. */
export async function highlightCode(code: string, lang: string): Promise<string> {
  const name = lang.trim().toLowerCase();
  if (name === '') return escapeHtml(code);
  const desc = LanguageDescription.matchLanguageName(languages, name, true);
  if (!desc) return escapeHtml(code);
  let support;
  try {
    support = await desc.load();
  } catch {
    return escapeHtml(code);
  }
  const tree = support.language.parser.parse(code);
  let out = '';
  let last = 0;
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (from > last) out += escapeHtml(code.slice(last, from));
    out += `<span class="${classes}">${escapeHtml(code.slice(from, to))}</span>`;
    last = to;
  });
  out += escapeHtml(code.slice(last));
  return out;
}
