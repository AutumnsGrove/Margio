/**
 * Reading mode: markdown in, sanitised HTML out (G13, D65).
 *
 * - `html: false`: raw HTML in a note is escaped, never executed.
 * - DOMPurify sanitises the whole result; the app never injects unsanitised markdown HTML.
 * - Remote images never get a `src` until tapped: they render as a button that names the host, one tap
 *   each, no same-site memory (D65).
 * - Mermaid fences are emitted as `<pre class="mermaid">` for the shell to render lazily with
 *   `securityLevel: 'strict'`; KaTeX renders with `trust: false`.
 * - Wikilinks become links to the note; image and audio embeds become placeholder figures the shell
 *   fills from the replica on demand (S3c, D101); `![[Note]]` transcludes.
 * - Task checkboxes are real inputs with `data-task-line` (the 0-based line in the note) so the shell can
 *   flip the source line.
 */
import MarkdownIt, { type MarkdownIt as MarkdownItInstance, type Token } from 'markdown-it';
import footnote from 'markdown-it-footnote';
import katex from 'katex';
import DOMPurify from 'dompurify';

import { parseFrontmatter } from '../frontmatter';
import { type WikiLink, parseWikiInner, remoteImageHost } from '../markdown/links';
import { escapeHtml, highlightCode } from './highlight';

const CALLOUT_TYPES = new Set(['note', 'tip', 'warning', 'info', 'danger', 'example', 'quote']);

/** Replaces a fence body with highlighted HTML. Async because grammars load lazily. */
async function preHighlight(markdown: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const fence = /^[ \t]*(```+|~~~+)[ \t]*([^\n]*)\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm;
  for (const m of markdown.matchAll(fence)) {
    const lang = m[2].trim().split(/\s+/)[0] ?? '';
    if (lang.toLowerCase() === 'mermaid') continue;
    const key = `${lang}\u0000${m[3]}`;
    if (map.has(key)) continue;
    map.set(key, await highlightCode(m[3], lang));
  }
  return map;
}

function noteHref(target: string): string {
  return `#/note/${encodeURIComponent(target)}`;
}

function wikilinkHtml(
  link: Omit<WikiLink, 'start' | 'end'>,
  embedToken?: string,
  sourcePath?: string,
): string {
  const title = escapeHtml(link.display);
  const heading = link.heading ? ` data-heading="${escapeHtml(link.heading)}"` : '';
  const source = sourcePath ? ` data-source="${escapeHtml(sourcePath)}"` : '';
  const target = escapeHtml(link.target);
  if (link.embed) {
    if (link.image) {
      const width = link.width ? ` data-width="${link.width}"` : '';
      return `<figure class="embed" data-embed="${target}" data-media="image"${width}${source}><figcaption>${target}</figcaption></figure>`;
    }
    if (link.audio) {
      return `<figure class="embed embed-audio" data-embed="${target}" data-media="audio"${source}><figcaption>${target}</figcaption></figure>`;
    }
    if (embedToken) return embedToken;
  }
  return `<a class="wikilink" href="${noteHref(link.target)}" data-note="${target}"${heading}${source}>${title}</a>`;
}

function buildRenderer(
  highlights: Map<string, string>,
  lineOffset = 0,
  embeds?: string[],
  sourcePath?: string,
): MarkdownItInstance {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: false });
  md.use(footnote);

  // Keep the source label on each footnote item: markdown-it-footnote's `fnN` ids are sequence numbers,
  // while the note's own `[^label]` is what an edit must match (labels can have gaps or be out of order).
  const footnoteOpen = md.renderer.rules.footnote_open;
  if (footnoteOpen) {
    md.renderer.rules.footnote_open = (tokens, idx, options, env, self) => {
      const html = footnoteOpen(tokens, idx, options, env, self);
      const label = (tokens[idx].meta as { label?: string } | null)?.label;
      if (label === undefined) return html;
      return html.replace('<li ', `<li data-footnote-label="${escapeHtml(String(label))}" `);
    };
  }

  md.renderer.rules.fence = (tokens, idx) => {
    const tok = tokens[idx];
    const info = tok.info.trim();
    const lang = info.split(/\s+/)[0] ?? '';
    if (lang.toLowerCase() === 'mermaid') {
      return `<pre class="mermaid">${escapeHtml(tok.content)}</pre>`;
    }
    const key = `${lang}\u0000${tok.content}`;
    const body = highlights.get(key) ?? escapeHtml(tok.content);
    const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
    return `<pre class="code"><code${cls}>${body}</code></pre>`;
  };

  // External links open with no referrer and no window handle; wikilinks are handled above.
  const defaultLink =
    md.renderer.rules.link_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = String(tokens[idx].attrGet('href') ?? '');
    if (/^https?:\/\//i.test(href)) {
      tokens[idx].attrSet('rel', 'noopener noreferrer');
    }
    return defaultLink(tokens, idx, options, env, self);
  };

  // Images: remote ones wait for a tap (G13, D65); anything else renders as a plain image.
  md.renderer.rules.image = (tokens, idx) => {
    const tok = tokens[idx];
    const src = String(tok.attrGet('src') ?? '');
    const alt = tok.content || '';
    const host = remoteImageHost(src);
    if (host) {
      return `<span class="rimg" data-src="${escapeHtml(src)}" data-host="${escapeHtml(host)}"><button type="button" class="rimg-load" data-act="load-image">Load image from ${escapeHtml(host)}</button><span class="rimg-alt">${escapeHtml(alt)}</span></span>`;
    }
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy">`;
  };

  // Wikilinks and embeds.
  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    const m = /^(!?)\[\[([^\]\n]+)\]\]/.exec(state.src.slice(state.pos));
    if (!m) return false;
    if (silent) return true;
    const parsed = parseWikiInner(m[2], m[1] === '!');
    if (!parsed) return false;
    const token = state.push('wikilink', '', 0);
    token.meta = parsed;
    state.pos += m[0].length;
    return true;
  });
  md.renderer.rules.wikilink = (tokens, idx) => {
    const link = tokens[idx].meta as Omit<WikiLink, 'start' | 'end'>;
    if (link.embed && !link.image && !link.audio && embeds) {
      const id = embeds.length;
      embeds.push(link.target);
      return `\u0000INKEMBED${id}\u0000`;
    }
    return wikilinkHtml(link, undefined, sourcePath);
  };

  // ==highlights==
  md.inline.ruler.before('emphasis', 'mark', (state, silent) => {
    const start = state.pos;
    if (state.src.charCodeAt(start) !== 0x3d || state.src.charCodeAt(start + 1) !== 0x3d) {
      return false;
    }
    const close = state.src.indexOf('==', start + 2);
    if (close < 0) return false;
    const inner = state.src.slice(start + 2, close);
    if (inner.length === 0 || inner.includes('\n')) return false;
    if (!silent) {
      const open = state.push('mark_open', 'mark', 1);
      open.markup = '==';
      const innerTokens: Token[] = [];
      state.md.inline.parse(inner, state.md, state.env, innerTokens);
      for (const tok of innerTokens) state.tokens.push(tok);
      const closeTok = state.push('mark_close', 'mark', -1);
      closeTok.markup = '==';
    }
    state.pos = close + 2;
    return true;
  });

  // $math$ inline with KaTeX, trust: false.
  md.inline.ruler.after('escape', 'math_inline', (state, silent) => {
    const src = state.src.slice(state.pos);
    if (src[0] !== '$' || src[1] === '$') return false;
    const m = /^\$([^$\n]+)\$/.exec(src);
    if (!m) return false;
    if (!silent) {
      const token = state.push('math_inline', 'math', 0);
      token.content = m[1];
    }
    state.pos += m[0].length;
    return true;
  });
  md.renderer.rules.math_inline = (tokens, idx) =>
    katex.renderToString(tokens[idx].content, {
      trust: false,
      throwOnError: false,
      displayMode: false,
    });

  // $$math block$$ on its own lines.
  md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
    const start = state.bMarks[startLine] + state.tShift[startLine];
    const line = state.src.slice(start, state.eMarks[startLine]);
    if (!line.startsWith('$$')) return false;
    const rest = line.slice(2);
    let content: string;
    let lastLine = startLine;
    const inlineClose = rest.lastIndexOf('$$');
    if (inlineClose > 0) {
      content = rest.slice(0, inlineClose);
    } else {
      let closed = false;
      const lines: string[] = rest.trim() === '' ? [] : [rest];
      for (let i = startLine + 1; i < endLine; i++) {
        const l = state.src.slice(state.bMarks[i] + state.tShift[i], state.eMarks[i]);
        if (l.trimEnd().endsWith('$$')) {
          lines.push(l.slice(0, l.lastIndexOf('$$')));
          lastLine = i;
          closed = true;
          break;
        }
        lines.push(l);
      }
      if (!closed) return false;
      content = lines.join('\n');
    }
    if (silent) return true;
    const token = state.push('math_block', 'math', 0);
    token.block = true;
    token.content = content.trim();
    token.map = [startLine, lastLine + 1];
    state.line = lastLine + 1;
    return true;
  });
  md.renderer.rules.math_block = (tokens, idx) =>
    `<div class="math-block">${katex.renderToString(tokens[idx].content, { trust: false, throwOnError: false, displayMode: true })}</div>`;

  // Core pass: callouts and task checkboxes, which need the token stream rather than a rule.
  md.core.ruler.after('block', 'ink_callouts', (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const open = tokens[i];
      if (open.type !== 'blockquote_open') continue;
      const firstInline = tokens.slice(i + 1).find((t) => t.type === 'inline');
      if (!firstInline) continue;
      const m = /^\[!([A-Za-z]+)\][+-]?[ \t]*(.*)(\n|$)/.exec(firstInline.content);
      if (!m) continue;
      const kind = m[1].toLowerCase();
      if (!CALLOUT_TYPES.has(kind)) continue;
      const title = m[2].trim() || kind.charAt(0).toUpperCase() + kind.slice(1);
      // Find the matching close.
      let depth = 0;
      let closeIdx = i + 1;
      for (let j = i; j < tokens.length; j++) {
        if (tokens[j].type === 'blockquote_open') depth++;
        if (tokens[j].type === 'blockquote_close') {
          depth--;
          if (depth === 0) {
            closeIdx = j;
            break;
          }
        }
      }
      open.tag = 'div';
      open.attrJoin('class', `callout callout-${kind}`);
      open.attrSet('data-callout', kind);
      tokens[closeIdx].tag = 'div';
      firstInline.content = firstInline.content.slice(m[0].length);
      const titleOpen = new state.Token('html_block', '', 0);
      titleOpen.content = `<div class="callout-title">${escapeHtml(title)}</div>`;
      tokens.splice(i + 1, 0, titleOpen);
      i++;
    }
  });

  md.core.ruler.after('ink_callouts', 'ink_tasks', (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== 'inline') continue;
      const tok = tokens[i];
      // A task item is the inline content of the first paragraph of a list item.
      let itemIdx = -1;
      const prev = tokens[i - 1];
      if (prev && prev.type === 'paragraph_open' && tokens[i - 2]?.type === 'list_item_open') {
        itemIdx = i - 2;
      } else if (prev && prev.type === 'list_item_open') {
        itemIdx = i - 1;
      }
      if (itemIdx < 0) continue;
      const m = /^\[([ xX])\][ \t]+/.exec(tok.content);
      if (!m) continue;
      const checked = m[1].toLowerCase() === 'x';
      const line = (tok.map ? tok.map[0] : 0) + lineOffset;
      tok.content = tok.content.slice(m[0].length);
      tok.children = [];
      const box = new state.Token('ink_task', '', 0);
      box.meta = { checked, line };
      box.level = tok.level;
      tokens.splice(i, 0, box);
      tokens[itemIdx].attrJoin('class', `task${checked ? ' done' : ''}`);
      i++;
    }
  });
  md.renderer.rules.ink_task = (tokens, idx) => {
    const meta = tokens[idx].meta as { checked: boolean; line: number };
    return `<input type="checkbox" class="task-box" data-task-line="${meta.line}"${meta.checked ? ' checked' : ''} aria-label="${meta.checked ? 'Done' : 'Not done'}"> `;
  };

  return md;
}

function frontmatterHtml(text: string): { html: string; body: string; lineOffset: number } {
  const fm = parseFrontmatter(text);
  if (fm.properties.length === 0) return { html: '', body: text, lineOffset: 0 };
  const rows = fm.properties
    .map(
      (p) =>
        `<div class="prop" data-prop-key="${escapeHtml(p.key)}"><dt>${escapeHtml(p.key)}</dt><dd>${escapeHtml(p.list ? p.items.join(', ') : p.value)}</dd></div>`,
    )
    .join('');
  return {
    html: `<dl class="props" aria-label="Properties">${rows}</dl>`,
    body: text.slice(fm.bodyStart),
    // Task checkboxes carry the line in the whole note so the shell can flip that exact line.
    lineOffset: text.slice(0, fm.bodyStart).split('\n').length - 1,
  };
}

export interface EmbedResolution {
  /** The resolved vault path of the embedded note (used for cycle detection). */
  path: string;
  title: string;
  /** The note body, or null when this device does not hold it (offline / medium cache). */
  content: string | null;
}

export interface RenderOptions {
  /** Override the sanitiser (tests); defaults to DOMPurify with the window it finds. */
  sanitize?: (html: string) => string;
  /**
   * Resolves a `![[Note]]` transclusion (D89). Return undefined for a dangling target; content null
   * when the note exists but this device does not hold its body.
   */
  resolveEmbed?: (
    target: string,
    sourcePath?: string,
  ) => Promise<EmbedResolution | undefined> | EmbedResolution | undefined;
  /** The path of the note being rendered: seeds the transclusion cycle guard and tags links (D89). */
  sourcePath?: string;
}

function defaultSanitize(html: string): string {
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true, mathMl: true, svg: true } });
}

/** Renders markdown to sanitised HTML for Reading mode. */
export async function renderReading(
  markdown: string,
  options: RenderOptions = {},
): Promise<string> {
  return renderWithEmbeds(markdown, options, options.sourcePath ? [options.sourcePath] : []);
}

async function renderWithEmbeds(
  markdown: string,
  options: RenderOptions,
  stack: string[],
): Promise<string> {
  const { html: propsHtml, body, lineOffset } = frontmatterHtml(markdown);
  const highlights = await preHighlight(body);
  const embeds: string[] = [];
  const effectiveSource = stack.length > 0 ? stack[stack.length - 1] : options.sourcePath;
  const md = buildRenderer(
    highlights,
    lineOffset,
    options.resolveEmbed ? embeds : undefined,
    effectiveSource,
  );
  let rendered = md.render(body);
  const sanitize = options.sanitize ?? defaultSanitize;
  if (embeds.length > 0 && options.resolveEmbed) {
    const sourcePath = effectiveSource;
    const parts = rendered.split(/(\u0000INKEMBED\d+\u0000)/);
    rendered = await Promise.all(
      parts.map(async (part) => {
        const m = /^\u0000INKEMBED(\d+)\u0000$/.exec(part);
        if (!m) return part;
        const target = embeds[Number(m[1])] ?? '';
        const resolved = await options.resolveEmbed!(target, sourcePath);
        const sourceAttr = sourcePath ? ` data-source="${escapeHtml(sourcePath)}"` : '';
        const link = (cls: string, title: string) =>
          `<a class="${cls}" href="${noteHref(target)}" data-note="${escapeHtml(target)}" data-embed-note="1"${sourceAttr}>${escapeHtml(title)}</a>`;
        if (!resolved) return link('wikilink dangling', target);
        if (resolved.content === null || resolved.content === undefined) {
          return `<section class="transclude unavailable" data-transclude="${escapeHtml(resolved.path)}"><div class="transclude-head">${link('wikilink', resolved.title)}</div><p class="faint">Not on this device yet.</p></section>`;
        }
        if (stack.includes(resolved.path) || stack.length >= 3) {
          return link('wikilink', resolved.title);
        }
        const inner = await renderWithEmbeds(resolved.content, options, [...stack, resolved.path]);
        return `<section class="transclude" data-transclude="${escapeHtml(resolved.path)}"><div class="transclude-head">${link('wikilink', resolved.title)}</div>${inner}</section>`;
      }),
    ).then((p) => p.join(''));
  }
  return sanitize(`${propsHtml}${rendered}`);
}

/** Exposed for the shell: does this fence need Mermaid rendered after insertion? */
export function isMermaidPre(el: Element): boolean {
  return el.tagName === 'PRE' && el.classList.contains('mermaid');
}

export { escapeHtml };
export default renderReading;
