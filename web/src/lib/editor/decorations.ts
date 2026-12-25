/**
 * Live preview: CodeMirror decorations over plain markdown (docs/BUILD.md §8 S4). The document is never
 * rewritten by a decoration; markers are hidden only on lines the cursor is not on, so clicking into a
 * block brings its source back. Wikilinks and embeds are our own syntax (not in the Lezer markdown grammar)
 * and are scanned with the same rules the Reading mode renderer uses.
 */
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import {
  type EditorState,
  type Extension,
  type Range,
  StateField,
  type Text,
} from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';

import type { AttachmentLoader } from '../attachments';
import { remoteImageHost, scanWikiLinks } from '../markdown/links';
import {
  AudioEmbedWidget,
  CalloutTitleWidget,
  EmbedWidget,
  FrontmatterWidget,
  ImageWidget,
  MathWidget,
  type MermaidRender,
  MermaidWidget,
  NoteEmbedWidget,
  RemoteImageWidget,
  TableWidget,
  TaskWidget,
  WikiLinkWidget,
} from './widgets';

export interface LivePreviewOptions {
  renderMermaid: MermaidRender;
  /** True when a wikilink target has no live note (D89): renders the dangling affordance. */
  isDangling?: (target: string) => boolean;
  /** Loads an attachment embed's bytes on demand from the replica (S3c, D101). */
  loadAttachment?: AttachmentLoader;
}

interface Span {
  from: number;
  to: number;
}

const CALLOUT = /^(\s*>\s*)\[!([A-Za-z]+)\][+-]?\s*(.*)$/;

function lineStartOf(doc: Text, pos: number): number {
  return doc.lineAt(pos).from;
}

/** Builds every decoration for the visible ranges against the current syntax tree and selection. */
export function buildDecorations(
  state: EditorState,
  ranges: readonly Span[],
  options: LivePreviewOptions,
): DecorationSet {
  const doc = state.doc;
  const deco: Range<Decoration>[] = [];
  const covered: Span[] = [];
  const codeSpans: Span[] = [];
  const blocked = (pos: number, spans: Span[]) => spans.some((s) => pos >= s.from && pos < s.to);

  // Lines that hold a selection reveal their source.
  const active = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = doc.lineAt(r.from).number;
    const b = doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) active.add(n);
  }
  const lineActiveAt = (pos: number) => active.has(doc.lineAt(pos).number);
  const rangeActive = (from: number, to: number) => {
    const a = doc.lineAt(from).number;
    const b = doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (active.has(n)) return true;
    return false;
  };

  const hide = (from: number, to: number) => {
    if (to > from) deco.push(Decoration.replace({}).range(from, to));
  };
  const lineDeco = (from: number, cls: string) => {
    deco.push(Decoration.line({ class: cls }).range(lineStartOf(doc, from)));
  };

  ensureSyntaxTree(state, doc.length, 200);
  const tree = syntaxTree(state);
  for (const range of ranges) {
    tree.iterate({
      from: range.from,
      to: range.to,
      enter: (node) => {
        const from = node.from;
        const to = node.to;
        const name = node.name;
        switch (name) {
          case 'ATXHeading1':
          case 'ATXHeading2':
          case 'ATXHeading3':
          case 'ATXHeading4':
          case 'ATXHeading5':
          case 'ATXHeading6': {
            const level = Number(name.slice(-1));
            lineDeco(from, `cm-h cm-h${level}`);
            return;
          }
          case 'HeaderMark': {
            let end = to;
            if (doc.sliceString(to, Math.min(to + 1, doc.length)) === ' ') end = to + 1;
            if (!lineActiveAt(from)) hide(from, end);
            return false;
          }
          case 'StrongEmphasis': {
            deco.push(Decoration.mark({ class: 'cm-strong' }).range(from, to));
            return;
          }
          case 'Emphasis': {
            deco.push(Decoration.mark({ class: 'cm-em' }).range(from, to));
            return;
          }
          case 'Strikethrough': {
            deco.push(Decoration.mark({ class: 'cm-strike' }).range(from, to));
            return;
          }
          case 'InlineCode': {
            deco.push(Decoration.mark({ class: 'cm-code' }).range(from, to));
            codeSpans.push({ from, to });
            return;
          }
          case 'EmphasisMark':
          case 'StrikethroughMark':
          case 'CodeMark': {
            if (!lineActiveAt(from)) hide(from, to);
            return false;
          }
          case 'Link': {
            deco.push(Decoration.mark({ class: 'cm-link' }).range(from, to));
            return;
          }
          case 'LinkMark':
          case 'URL': {
            if (!lineActiveAt(from)) hide(from, to);
            return false;
          }
          case 'Image': {
            if (!rangeActive(from, to)) {
              const raw = doc.sliceString(from, to);
              const m = /^!\[([^\]]*)\]\(([^)\s]+)[^)]*\)$/.exec(raw);
              if (m) {
                const alt = m[1];
                const src = m[2];
                const widget = remoteImageHost(src)
                  ? new RemoteImageWidget(src, alt)
                  : new ImageWidget(src, alt);
                deco.push(Decoration.replace({ widget }).range(from, to));
                covered.push({ from, to });
                return false;
              }
            }
            return;
          }
          case 'TaskMarker': {
            const checked = doc.sliceString(from, to).toLowerCase().includes('x');
            deco.push(
              Decoration.replace({ widget: new TaskWidget(checked, from) }).range(from, to),
            );
            return false;
          }
          case 'FencedCode':
          case 'CodeBlock': {
            codeSpans.push({ from, to });
            let info = '';
            const child = node.node.getChild('CodeInfo');
            if (child) info = doc.sliceString(child.from, child.to).trim().split(/\s+/)[0] ?? '';
            if (info.toLowerCase() === 'mermaid' && !rangeActive(from, to)) {
              const code = doc.sliceString(from, to);
              const body = code.split('\n').slice(1, -1).join('\n');
              const a = doc.lineAt(from).from;
              const b = doc.lineAt(to).to;
              deco.push(
                Decoration.replace({
                  widget: new MermaidWidget(body, options.renderMermaid),
                  block: true,
                }).range(a, b),
              );
              covered.push({ from: a, to: b });
              return false;
            }
            return false;
          }
          case 'Table': {
            if (!rangeActive(from, to)) {
              const a = doc.lineAt(from).from;
              const b = doc.lineAt(to).to;
              deco.push(
                Decoration.replace({
                  widget: new TableWidget(doc.sliceString(a, b)),
                  block: true,
                }).range(a, b),
              );
              covered.push({ from: a, to: b });
              return false;
            }
            return;
          }
          case 'Blockquote': {
            const first = doc.lineAt(from).number;
            const last = doc.lineAt(to).number;
            for (let n = first; n <= last; n++) {
              const line = doc.line(n);
              const m = CALLOUT.exec(line.text);
              if (m) {
                const kind = m[2].toLowerCase();
                lineDeco(line.from, `cm-callout cm-callout-${kind}`);
                // The title rule replaces the marker and the source title together (to the end of the line,
                // never past it), so the title is drawn once and no newline is swallowed.
                const markerStart = line.from + m[1].length;
                const title = m[3].trim() || kind.charAt(0).toUpperCase() + kind.slice(1);
                if (!active.has(n)) {
                  deco.push(
                    Decoration.replace({ widget: new CalloutTitleWidget(title) }).range(
                      markerStart,
                      line.to,
                    ),
                  );
                }
              } else {
                lineDeco(line.from, 'cm-quote');
              }
            }
            return;
          }
          default:
            return;
        }
      },
    });
  }

  // Frontmatter: fold the leading `---` block to one chip unless the cursor is inside it.
  let frontmatterEnd = 0;
  if (doc.line(1).text.trim() === '---') {
    for (let n = 2; n <= doc.lines; n++) {
      if (doc.line(n).text.trim() === '---') {
        const end = doc.line(n).to;
        let keys = 0;
        for (let k = 2; k < n; k++) if (/^[A-Za-z0-9_-]+\s*:/.test(doc.line(k).text)) keys++;
        if (!rangeActive(1, end)) {
          deco.push(
            Decoration.replace({
              widget: new FrontmatterWidget(keys, end),
              block: true,
            }).range(0, end),
          );
          covered.push({ from: 0, to: end });
        }
        frontmatterEnd = end;
        break;
      }
    }
  }

  // Wikilinks, embeds and math, scanned over the text (not in the markdown grammar).
  for (const range of ranges) {
    const text = doc.sliceString(range.from, range.to);
    for (const link of scanWikiLinks(text)) {
      const from = range.from + link.start;
      const to = range.from + link.end;
      if (from < frontmatterEnd) continue;
      if (blocked(from, codeSpans) || blocked(from, covered)) continue;
      if (lineActiveAt(from)) continue;
      let widget;
      const dangling = options.isDangling?.(link.target) ?? false;
      if (link.embed && link.image) {
        widget = new EmbedWidget(link.target, link.width, options.loadAttachment);
      } else if (link.embed && link.audio) {
        widget = new AudioEmbedWidget(link.target, options.loadAttachment);
      } else if (link.embed) {
        widget = new NoteEmbedWidget(link.target, link.display, dangling);
      } else {
        widget = new WikiLinkWidget(link.target, link.display, link.heading, dangling);
      }
      deco.push(Decoration.replace({ widget }).range(from, to));
      covered.push({ from, to });
    }

    // $$ display math on its own lines.
    const blockRe = /\$\$([\s\S]+?)\$\$/g;
    for (const m of text.matchAll(blockRe)) {
      const from = range.from + (m.index ?? 0);
      const to = from + m[0].length;
      if (from < frontmatterEnd || blocked(from, codeSpans) || blocked(from, covered)) continue;
      if (rangeActive(from, to)) continue;
      const a = doc.lineAt(from).from;
      const b = doc.lineAt(to).to;
      if (a !== from || b !== to) continue;
      deco.push(
        Decoration.replace({
          widget: new MathWidget(m[1].trim(), true),
          block: true,
        }).range(a, b),
      );
      covered.push({ from: a, to: b });
    }
    // $inline math$ (a single dollar, not part of $$).
    const inlineRe = /(?<!\$)\$([^$\n]+)\$(?!\$)/g;
    for (const m of text.matchAll(inlineRe)) {
      const from = range.from + (m.index ?? 0);
      const to = from + m[0].length;
      if (from < frontmatterEnd || blocked(from, codeSpans) || blocked(from, covered)) continue;
      if (lineActiveAt(from)) continue;
      deco.push(Decoration.replace({ widget: new MathWidget(m[1], false) }).range(from, to));
      covered.push({ from, to });
    }
  }

  deco.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);
  return Decoration.set(deco, true);
}

/**
 * The decoration field. A StateField rather than a view plugin because block replacements (tables, Mermaid,
 * the folded frontmatter) may only come from a state field; it rebuilds when the document or the selection
 * changes, which is when the active line's source should reveal or hide.
 */
export function livePreviewField(options: LivePreviewOptions): Extension {
  const build = (state: EditorState): DecorationSet =>
    buildDecorations(state, [{ from: 0, to: state.doc.length }], options);
  return StateField.define<DecorationSet>({
    create: (state) => build(state),
    update: (deco, tr) => (!tr.docChanged && !tr.selection ? deco : build(tr.state)),
    provide: (field) => EditorView.decorations.from(field),
  });
}
