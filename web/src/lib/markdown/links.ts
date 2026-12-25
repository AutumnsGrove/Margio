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
  /** True when an embed points at an audio attachment by extension (`![[voice.m4a]]`, S3c). */
  audio: boolean;
  /** The text shown for a wikilink: the display text, else the target with its heading. */
  display: string;
  start: number;
  end: number;
}

const WIKILINK = /(!?)\[\[([^\]\n]+)\]\]/g;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg)$/i;
const AUDIO_EXT = /\.m4a$/i;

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
  const audio = embed && AUDIO_EXT.test(target);
  let width: number | undefined;
  if (embed && pipe) {
    const m = /^(\d+)(?:\s*x\s*\d+)?$/.exec(pipe);
    if (m) width = Number(m[1]);
  }
  let display: string;
  if (embed) display = target;
  else if (pipe !== undefined && pipe !== '') display = pipe;
  // `[[Note#Heading]]` keeps the heading as an anchor, not display text; only `|display` changes it (D89).
  else display = target;
  return { inner, target, heading, block, pipe, width, embed, image, audio, display };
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
 * src is resolved against placeholder origins exactly as a browser would resolve it on the page, under
 * both page schemes: the app runs over `https:` behind `tailscale serve` and over `http:` on the loopback
 * server, dev and the e2e suite, and forms like `https:/host/...` resolve off-origin on one and same-origin
 * on the other. A src is remote if it resolves off-origin under either scheme (`http(s)://`, `//`, `///`,
 * backslash forms), or to any non-http(s) scheme. Same-origin paths and the CSP-allowed `blob:`/`data:`
 * URLs stay local.
 */
const LOCAL_BASES = ['https://ink.invalid/', 'http://ink.invalid/'];

export function remoteImageHost(src: string): string | undefined {
  const s = src.trim();
  if (s === '') return undefined;
  if (/^(blob|data):/i.test(s)) return undefined;
  let gated: string | undefined;
  for (const base of LOCAL_BASES) {
    let url: URL;
    try {
      url = new URL(s, base);
    } catch {
      continue;
    }
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      if (url.origin === new URL(base).origin) continue;
      return url.host || 'the web';
    }
    gated = url.protocol.replace(/:$/, '') || 'the web';
  }
  return gated;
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
