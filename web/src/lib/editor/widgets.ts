/**
 * Live-preview widgets: the DOM a decoration substitutes for source text in CodeMirror. Everything here is
 * display over plain markdown — the document bytes are never rewritten by a widget except the task box,
 * which is an explicit edit.
 */
import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import katex from 'katex';

import { fillEmbed, type AttachmentLoader } from '../attachments';
import { remoteImageHost } from '../markdown/links';

/** An interactive task checkbox over the `[ ]`/`[x]` marker at `pos`. */
export class TaskWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
  ) {
    super();
  }
  eq(other: TaskWidget): boolean {
    return other.checked === this.checked && other.pos === this.pos;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-task-box task-box';
    box.checked = this.checked;
    box.setAttribute('aria-label', this.checked ? 'Done' : 'Not done');
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('change', () => {
      if (box.checked) box.setAttribute('aria-label', 'Done');
      else box.setAttribute('aria-label', 'Not done');
      view.dispatch({
        changes: { from: this.pos, to: this.pos + 3, insert: box.checked ? '[x]' : '[ ]' },
      });
    });
    return box;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** A wikilink shown as its display text; the click follows the note link through the shell's delegate. */
export class WikiLinkWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly display: string,
    readonly heading?: string,
    readonly dangling = false,
  ) {
    super();
  }
  eq(other: WikiLinkWidget): boolean {
    return (
      other.target === this.target &&
      other.display === this.display &&
      other.heading === this.heading &&
      other.dangling === this.dangling
    );
  }
  toDOM(): HTMLElement {
    const a = document.createElement('a');
    a.className = `cm-wikilink wikilink${this.dangling ? ' dangling' : ''}`;
    a.href = `#/note/${encodeURIComponent(this.target)}`;
    a.dataset.note = this.target;
    if (this.heading) a.dataset.heading = this.heading;
    if (this.dangling) a.title = `Create "${this.target}"`;
    a.textContent = this.display;
    return a;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** A `![[Note]]` transclusion in the live editor: a compact card that opens the note (D89). */
export class NoteEmbedWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly display: string,
    readonly dangling = false,
  ) {
    super();
  }
  eq(other: NoteEmbedWidget): boolean {
    return (
      other.target === this.target &&
      other.display === this.display &&
      other.dangling === this.dangling
    );
  }
  toDOM(): HTMLElement {
    const a = document.createElement('a');
    a.className = `cm-embed embed-card${this.dangling ? ' dangling' : ''}`;
    a.href = `#/note/${encodeURIComponent(this.target)}`;
    a.dataset.note = this.target;
    const title = document.createElement('span');
    title.className = 'embed-card-title';
    title.textContent = this.display;
    const hint = document.createElement('span');
    hint.className = 'embed-card-hint';
    hint.textContent = this.dangling ? 'create' : 'embedded note';
    a.append(title, hint);
    return a;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** A placeholder figure for an attachment embed (`![[image.png|300]]`, `![[voice.m4a]]`): it carries
 *  the name until the loader resolves, then fillEmbed draws the image inline (honoring the width) or an
 *  audio player (S3c, D101). */
function embedFigure(
  target: string,
  media: 'image' | 'audio',
  width: number | undefined,
  load: AttachmentLoader | undefined,
): HTMLElement {
  const fig = document.createElement('figure');
  fig.className = `cm-embed embed${media === 'audio' ? ' embed-audio' : ''}`;
  fig.dataset.embed = target;
  fig.dataset.media = media;
  if (width) {
    fig.dataset.width = String(width);
    fig.style.width = `${width}px`;
  }
  const cap = document.createElement('figcaption');
  cap.textContent = target;
  fig.append(cap);
  if (load) {
    fig.dataset.loadState = 'loading';
    void load(target)
      .then((att) => fillEmbed(fig, target, att))
      .catch(() => fillEmbed(fig, target, null));
  }
  return fig;
}

/** A `![[image.png|300]]` embed placeholder, sized when a width was given. */
export class EmbedWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly width?: number,
    readonly load?: AttachmentLoader,
  ) {
    super();
  }
  eq(other: EmbedWidget): boolean {
    return other.target === this.target && other.width === this.width && other.load === this.load;
  }
  toDOM(): HTMLElement {
    return embedFigure(this.target, 'image', this.width, this.load);
  }
}

/** A `![[voice.m4a]]` audio embed (S3c): an audio player filled on demand from the replica. */
export class AudioEmbedWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly load?: AttachmentLoader,
  ) {
    super();
  }
  eq(other: AudioEmbedWidget): boolean {
    return other.target === this.target && other.load === this.load;
  }
  toDOM(): HTMLElement {
    return embedFigure(this.target, 'audio', undefined, this.load);
  }
}

/** A local image, drawn in place. */
export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM(): HTMLElement {
    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt;
    img.loading = 'lazy';
    img.className = 'cm-image';
    return img;
  }
}

/**
 * A remote image: never loaded until tapped, one tap each, no same-site memory (G13, D65). The widget has
 * no src at all; the button sets one on the freshly built img, so returning to this spot builds a new
 * placeholder that needs its own tap.
 */
export class RemoteImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: RemoteImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM(): HTMLElement {
    const host = remoteImageHost(this.src) ?? 'the web';
    const wrap = document.createElement('span');
    wrap.className = 'cm-rimg rimg';
    wrap.dataset.src = this.src;
    wrap.dataset.host = host;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rimg-load';
    button.textContent = `Load image from ${host}`;
    button.addEventListener('click', () => {
      const img = document.createElement('img');
      img.referrerPolicy = 'no-referrer';
      img.alt = this.alt;
      img.src = this.src;
      wrap.replaceChildren(img);
    });
    const alt = document.createElement('span');
    alt.className = 'rimg-alt';
    alt.textContent = this.alt;
    wrap.append(button, alt);
    return wrap;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** KaTeX math, trust: false (G13). */
export class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
  ) {
    super();
  }
  eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.display === this.display;
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement(this.display ? 'div' : 'span');
    wrap.className = this.display ? 'cm-math cm-math-block math-block' : 'cm-math';
    wrap.innerHTML = katex.renderToString(this.tex, {
      trust: false,
      throwOnError: false,
      displayMode: this.display,
    });
    return wrap;
  }
}

/** Renders a Mermaid diagram into `el` lazily; injected so unit tests never pull Mermaid in. */
export type MermaidRender = (el: HTMLElement, code: string) => void;

let mermaidSeq = 0;

/** The real renderer: `securityLevel: 'strict'`, loaded on first use. */
export const renderMermaidLazy: MermaidRender = (el, code) => {
  void import('mermaid').then(async ({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark' });
    const id = `ink-mermaid-${++mermaidSeq}`;
    try {
      const { svg } = await mermaid.render(id, code);
      el.innerHTML = svg;
      const drawn = el.querySelector('svg');
      if (drawn) {
        drawn.setAttribute('role', 'img');
        drawn.setAttribute('aria-label', 'Mermaid diagram');
      }
    } catch {
      el.textContent = 'Mermaid diagram could not be drawn';
    }
  });
};

/** A Mermaid fence drawn as a diagram; the source stays in the document underneath. */
export class MermaidWidget extends WidgetType {
  constructor(
    readonly code: string,
    readonly render: MermaidRender,
  ) {
    super();
  }
  eq(other: MermaidWidget): boolean {
    return other.code === this.code;
  }
  toDOM(): HTMLElement {
    const div = document.createElement('div');
    div.className = 'cm-mermaid mermaid-block';
    div.textContent = 'Drawing diagram';
    this.render(div, this.code);
    return div;
  }
}

/** A GFM table rendered as a real table. */
export function parseTable(source: string): {
  header: string[];
  rows: string[][];
  aligns: string[];
} {
  const lines = source
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  const cells = (line: string) =>
    line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  if (lines.length === 0) return { header: [], rows: [], aligns: [] };
  const header = cells(lines[0]);
  let aligns: string[] = [];
  let body: string[][] = [];
  if (lines.length > 1 && /^[\s|:-]+$/.test(lines[1])) {
    aligns = cells(lines[1]).map((c) => {
      const left = c.startsWith(':');
      const right = c.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      return 'left';
    });
    body = lines.slice(2).map(cells);
  } else {
    body = lines.slice(1).map(cells);
  }
  return { header, rows: body, aligns };
}

export class TableWidget extends WidgetType {
  constructor(readonly source: string) {
    super();
  }
  eq(other: TableWidget): boolean {
    return other.source === this.source;
  }
  toDOM(): HTMLElement {
    const { header, rows, aligns } = parseTable(this.source);
    const table = document.createElement('table');
    table.className = 'cm-table table';
    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    header.forEach((cell, i) => {
      const th = document.createElement('th');
      th.textContent = cell;
      if (aligns[i]) th.style.textAlign = aligns[i];
      htr.append(th);
    });
    thead.append(htr);
    const tbody = document.createElement('tbody');
    for (const row of rows) {
      const tr = document.createElement('tr');
      row.forEach((cell, i) => {
        const td = document.createElement('td');
        td.textContent = cell;
        if (aligns[i]) td.style.textAlign = aligns[i];
        tr.append(td);
      });
      tbody.append(tr);
    }
    table.append(thead, tbody);
    return table;
  }
}

/** The frontmatter block folded to one chip; clicking it puts the cursor inside the block to edit it. */
export class FrontmatterWidget extends WidgetType {
  constructor(
    readonly count: number,
    readonly end: number,
  ) {
    super();
  }
  eq(other: FrontmatterWidget): boolean {
    return other.count === this.count && other.end === this.end;
  }
  toDOM(view: EditorView): HTMLElement {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'cm-fm-chip';
    chip.textContent = this.count === 1 ? '1 property' : `${this.count} properties`;
    chip.addEventListener('click', () => {
      view.dispatch({ selection: { anchor: Math.min(4, this.end) } });
      view.focus();
    });
    return chip;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

/** A callout's `[!type] Title` marker drawn as the callout title. */
export class CalloutTitleWidget extends WidgetType {
  constructor(readonly title: string) {
    super();
  }
  eq(other: CalloutTitleWidget): boolean {
    return other.title === this.title;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-callout-title callout-title';
    span.textContent = this.title;
    return span;
  }
}
