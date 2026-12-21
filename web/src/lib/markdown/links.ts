/**
 * Link and embed syntax shared by the live-preview editor and the Reading mode renderer. Pure functions,
 * no DOM: the rules come from docs/BUILD.md §3 as settled by the G6 audit of the real vault (D65).
 *
 * `[[Note]]`, `[[Note|display]]`, `[[Note#Heading]]`, `[[Note#Heading|display]]`, `![[file.png|300]]` and
 * `![[Note]]` (transclusion, S5). Block refs `[[Note^block]]` do not exist in the vault and are not
 * implemented in v1: the note part resolves and the rest stays as text.
 */

export interface WikiLink {
  /** The raw text inside the brackets, without `[[`/`]]`. */
  inner: string;
  /** The note or file name: the part before `#` or `^`, trimmed. */
  target: string;
  /** The heading after `#`, when present. */
  heading?: string;
  /** The block reference after `^`, when present (kept as text in v1). */
  block?: string;
  /** The display text after `|` for a wikilink, or the raw size for an embed. */
  pipe?: string;
  /** The embed width parsed from the pipe on an embed (`![[img.png|300]]` → 300). */
  width?: number;
  /** True when the link was written as `![[...]]`. */
  embed: boolean;
  /** True when an embed points at an image by extension. */
  image: boolean;
  /** The text shown for a wikilink: the display text, else the target with its heading. */
  display: string;
  start: number;
  end: number;
}

const WIKILINK = /(!?)\[\[([^\]\n]+)\]\]/g;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg)$/i;

function parsePipe(inner: string): { head: string; pipe?: string } {
  const at = inner.indexOf('|');
  if (at < 0) return { head: inner };
  return { head: inner.slice(0, at), pipe: inner.slice(at + 1).trim() };
}

/** Parses one `[[...]]` body (without the brackets). Returns undefined when the target is empty. */
export function parseWikiInner(
  inner: string,
  embed: boolean,
): Omit<WikiLink, 'start' | 'end'> | undefined {
  const { head, pipe } = parsePipe(inner);
  let target = head.trim();
  let heading: string | undefined;
  let block: string | undefined;
  const hash = target.indexOf('#');
  const caret = hash < 0 ? target.indexOf('^') : -1;
  if (hash >= 0) {
    heading = target.slice(hash + 1).trim() || undefined;
    target = target.slice(0, hash).trim();
  } else if (caret > 0) {
    block = target.slice(caret + 1).trim() || undefined;
    target = target.slice(0, caret).trim();
  }
  if (target === '' && !heading) return undefined;
  const image = embed && IMAGE_EXT.test(target);
  let width: number | undefined;
  if (embed && pipe) {
    const m = /^(\d+)(?:\s*x\s*\d+)?$/.exec(pipe);
    if (m) width = Number(m[1]);
  }
  let display: string;
  if (embed) display = target;
  else if (pipe !== undefined && pipe !== '') display = pipe;
  else display = heading ? `${target} > ${heading}` : target;
  return { inner, target, heading, block, pipe, width, embed, image, display };
}

/** Every wikilink and embed in a piece of markdown, in order. */
export function scanWikiLinks(text: string): WikiLink[] {
  const out: WikiLink[] = [];
  for (const m of text.matchAll(WIKILINK)) {
    const embed = m[1] === '!';
    const parsed = parseWikiInner(m[2], embed);
    if (!parsed) continue;
    const start = m.index ?? 0;
    out.push({ ...parsed, start, end: start + m[0].length });
  }
  return out;
}

/**
 * The host of a remote image URL, for the "load from <host>" control (never the full URL in copy). The
 * src is resolved against a fixed placeholder origin exactly as a browser would resolve it on the page, so
 * every spelling the browser would send off-origin counts as remote: `https://`, `//`, `///`, backslashes,
 * and the odd-scheme forms. Anything that resolves to the same origin (a vault path, `/api/blobs/...`) and
 * the `blob:`/`data:` URLs the CSP allows are local; any other scheme is gated too.
 */
const LOCAL_ORIGIN = 'https://ink.invalid/';

export function remoteImageHost(src: string): string | undefined {
  const s = src.trim();
  if (s === '') return undefined;
  if (/^(blob|data):/i.test(s)) return undefined;
  let url: URL;
  try {
    url = new URL(s, LOCAL_ORIGIN);
  } catch {
    return undefined;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    if (url.origin === new URL(LOCAL_ORIGIN).origin) return undefined;
    return url.host || 'the web';
  }
  // Any other scheme (javascript:, file:, ...) is never loaded on its own either.
  return url.protocol.replace(/:$/, '') || 'the web';
}

/** True for an `http(s)://` image source: these never load on their own (G13, D65). */
export function isRemoteImage(src: string): boolean {
  return remoteImageHost(src) !== undefined;
}

/** Inline tags per docs/BUILD.md §3: letters, digits, `_`, `-`, `/`; lowered for the index. */
export function scanTags(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(^|[\s(])#([A-Za-z0-9_][A-Za-z0-9_/-]*)/g)) {
    const tag = m[2].replace(/[-/]+$/, '').toLowerCase();
    if (tag) out.add(tag);
  }
  return [...out];
}
