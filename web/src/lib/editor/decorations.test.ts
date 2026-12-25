import { ensureSyntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { buildDecorations } from './decorations';
import { editorState, lineSeparatorOf, livePreviewExtensions } from './livePreview';
import {
  AudioEmbedWidget,
  CalloutTitleWidget,
  EmbedWidget,
  FrontmatterWidget,
  ImageWidget,
  MathWidget,
  MermaidWidget,
  NoteEmbedWidget,
  RemoteImageWidget,
  TableWidget,
  TaskWidget,
  WikiLinkWidget,
} from './widgets';

interface Seen {
  from: number;
  to: number;
  cls?: string;
  widget?: unknown;
  text?: string;
}

function decos(doc: string, cursorAt?: number): Seen[] {
  let state = EditorState.create({ doc, extensions: livePreviewExtensions() });
  if (cursorAt !== undefined) {
    state = state.update({ selection: EditorSelection.cursor(cursorAt) }).state;
  }
  ensureSyntaxTree(state, state.doc.length, 5000);
  const set = buildDecorations(state, [{ from: 0, to: state.doc.length }], {
    renderMermaid: () => {},
  });
  const seen: Seen[] = [];
  set.between(0, state.doc.length, (from, to, value) => {
    const spec = value.spec as { class?: string; widget?: unknown };
    seen.push({
      from,
      to,
      cls: spec.class,
      widget: spec.widget,
      text: doc.slice(from, to),
    });
  });
  return seen;
}

const cursorEnd = (doc: string) => doc.length;

describe('live preview decorations', () => {
  it('hides heading, emphasis, code and link markers away from the cursor', () => {
    const doc =
      '# Heading\n\nsome **bold** and *em* with `code` and [text](https://example.test/x)\n';
    const seen = decos(doc, cursorEnd(doc));
    const classes = seen.map((s) => s.cls).filter(Boolean);
    expect(classes).toContain('cm-h cm-h1');
    expect(classes).toContain('cm-strong');
    expect(classes).toContain('cm-em');
    expect(classes).toContain('cm-code');
    expect(classes).toContain('cm-link');
    // The markers are replaced on inactive lines (an empty replace decoration, no widget).
    expect(seen.some((s) => s.text?.startsWith('#') && s.widget === undefined)).toBe(true);
    expect(seen.some((s) => s.text === '**')).toBe(true);
    expect(seen.some((s) => s.text === 'https://example.test/x')).toBe(true);
  });

  it('reveals the source of the line the cursor is on', () => {
    const doc = '# Heading\n\nsome **bold** text\n';
    const onHeading = decos(doc, 2);
    expect(onHeading.some((s) => s.text === '#' && s.widget)).toBe(false);
    const onBold = decos(doc, doc.indexOf('bold'));
    expect(onBold.some((s) => s.text === '**')).toBe(false);
  });

  it('turns a task marker into an interactive checkbox widget', () => {
    const doc = '- [ ] one\n- [x] two\n';
    const seen = decos(doc, cursorEnd(doc));
    const tasks = seen.filter((s) => s.widget instanceof TaskWidget);
    expect(tasks).toHaveLength(2);
    expect((tasks[0].widget as TaskWidget).checked).toBe(false);
    expect((tasks[1].widget as TaskWidget).checked).toBe(true);
    expect(tasks[0].text).toBe('[ ]');
  });

  it('renders a wikilink as its display text and an image embed as a placeholder', () => {
    const doc = 'see [[Slow software|the essay]] and ![[trail.png|300]]\n';
    const seen = decos(doc, cursorEnd(doc));
    const wiki = seen.find((s) => s.widget instanceof WikiLinkWidget)?.widget as WikiLinkWidget;
    expect(wiki.target).toBe('Slow software');
    expect(wiki.display).toBe('the essay');
    const embed = seen.find((s) => s.widget instanceof EmbedWidget)?.widget as EmbedWidget;
    expect(embed.target).toBe('trail.png');
    expect(embed.width).toBe(300);
  });

  it('renders an audio embed as its own widget, not a note card (S3c)', () => {
    const doc = '![[Recording 1.m4a]] ![[Slow software]]\n';
    const seen = decos(doc, cursorEnd(doc));
    const audio = seen.find((s) => s.widget instanceof AudioEmbedWidget)
      ?.widget as AudioEmbedWidget;
    expect(audio.target).toBe('Recording 1.m4a');
    expect(seen.some((s) => s.widget instanceof NoteEmbedWidget)).toBe(true);
  });

  it('renders a note embed as a card and marks a dangling wikilink', () => {
    const doc = '![[Slow software]] and [[Missing]]\n\n';
    let state = EditorState.create({ doc, extensions: livePreviewExtensions() });
    state = state.update({ selection: EditorSelection.cursor(doc.length) }).state;
    ensureSyntaxTree(state, state.doc.length, 5000);
    const set = buildDecorations(state, [{ from: 0, to: state.doc.length }], {
      renderMermaid: () => {},
      isDangling: (target) => target === 'Missing',
    });
    const widgets: unknown[] = [];
    set.between(0, state.doc.length, (_from, _to, value) => {
      const spec = value.spec as { widget?: unknown };
      if (spec.widget) widgets.push(spec.widget);
    });
    const embed = widgets.find((w) => w instanceof NoteEmbedWidget) as NoteEmbedWidget;
    expect(embed.target).toBe('Slow software');
    expect(embed.dangling).toBe(false);
    const wiki = widgets.find((w) => w instanceof WikiLinkWidget) as WikiLinkWidget;
    expect(wiki.target).toBe('Missing');
    expect(wiki.dangling).toBe(true);
  });

  it('leaves a wikilink as source on the active line and inside code', () => {
    const doc = 'see [[Slow software]]\n\n`[[Not a link]]`\n';
    const active = decos(doc, 6).filter((s) => s.widget instanceof WikiLinkWidget);
    expect(active).toHaveLength(0);
    const inactive = decos(doc, cursorEnd(doc)).filter((s) => s.widget instanceof WikiLinkWidget);
    expect(inactive).toHaveLength(1);
  });

  it('keeps a remote image behind a Load widget and draws a local one', () => {
    const doc = '![a](https://tracker.example/p.png)\n\n![b](/api/blobs/abc)\n';
    const seen = decos(doc, cursorEnd(doc));
    const remote = seen.find((s) => s.widget instanceof RemoteImageWidget)
      ?.widget as RemoteImageWidget;
    expect(remote.src).toBe('https://tracker.example/p.png');
    expect(remote.alt).toBe('a');
    const local = seen.find((s) => s.widget instanceof ImageWidget)?.widget as ImageWidget;
    expect(local.src).toBe('/api/blobs/abc');
  });

  it('keeps a protocol-relative image behind the Load widget as well', () => {
    const doc =
      '![x](//tracker.example/p.png)' +
      String.fromCharCode(10) +
      String.fromCharCode(10) +
      'text' +
      String.fromCharCode(10);
    const seen = decos(doc, cursorEnd(doc));
    const remote = seen.find((s) => s.widget instanceof RemoteImageWidget)
      ?.widget as RemoteImageWidget;
    expect(remote?.src).toBe('//tracker.example/p.png');
    expect(seen.some((s) => s.widget instanceof ImageWidget)).toBe(false);
  });

  it('renders inline and display math as KaTeX widgets', () => {
    const doc = 'euler $e^{i\\pi} = -1$ yes\n\n$$\n\\frac{a}{b}\n$$\n';
    const seen = decos(doc, cursorEnd(doc));
    const maths = seen
      .filter((s) => s.widget instanceof MathWidget)
      .map((s) => s.widget as MathWidget);
    expect(maths).toHaveLength(2);
    expect(maths[0].display).toBe(false);
    expect(maths[1].display).toBe(true);
  });

  it('renders a GFM table as a table widget when the cursor is elsewhere', () => {
    const doc = '| a | b |\n|---|---|\n| 1 | 2 |\n\ntext\n\n';
    const seen = decos(doc, cursorEnd(doc));
    const table = seen.find((s) => s.widget instanceof TableWidget)?.widget as TableWidget;
    expect(table.source).toContain('| 1 | 2 |');
    // With the cursor inside the table the source stays visible.
    const inside = decos(doc, 4).filter((s) => s.widget instanceof TableWidget);
    expect(inside).toHaveLength(0);
  });

  it('folds the frontmatter block to a chip unless the cursor is in it', () => {
    const doc = '---\ntitle: Slow software\ntags: [writing]\n---\n\nBody.\n';
    const seen = decos(doc, cursorEnd(doc));
    const chip = seen.find((s) => s.widget instanceof FrontmatterWidget)
      ?.widget as FrontmatterWidget;
    expect(chip.count).toBe(2);
    const inside = decos(doc, 8).filter((s) => s.widget instanceof FrontmatterWidget);
    expect(inside).toHaveLength(0);
  });

  it('styles a callout and draws its title once, never eating the next line', () => {
    const doc = '> [!tip] A gentle tip\n> body\n\ntext\n\n';
    const seen = decos(doc, cursorEnd(doc));
    expect(seen.some((s) => s.cls === 'cm-callout cm-callout-tip')).toBe(true);
    expect(seen.some((s) => s.cls === 'cm-quote')).toBe(true);
    const replaced = seen.find((s) => s.widget instanceof CalloutTitleWidget)!;
    expect(replaced.text).toBe('[!tip] A gentle tip');
    expect((replaced.widget as CalloutTitleWidget).title).toBe('A gentle tip');
    // The body line and the text after it are untouched.
    expect(seen.some((s) => s.widget && s.text?.includes('body'))).toBe(false);
    // An untitled callout takes the capitalised kind as its title and stops at the line's end.
    const untitledDoc = '> [!note]\n> body\n\n';
    const untitled = decos(untitledDoc, untitledDoc.length).find(
      (s) => s.widget instanceof CalloutTitleWidget,
    )!;
    expect(untitled.text).toBe('[!note]');
    expect((untitled.widget as CalloutTitleWidget).title).toBe('Note');
  });

  it('replaces a Mermaid fence with a diagram widget via the injected renderer', () => {
    const doc = '```mermaid\ngraph TD; A-->B;\n```\n\ntext\n\n';
    const seen = decos(doc, cursorEnd(doc));
    const diagram = seen.find((s) => s.widget instanceof MermaidWidget)?.widget as MermaidWidget;
    expect(diagram.code).toBe('graph TD; A-->B;');
  });

  it('keeps a plain code fence as source with syntax highlighting', () => {
    const doc = '```js\nconst x = 1;\n```\n\ntext\n\n';
    const seen = decos(doc, cursorEnd(doc));
    expect(seen.some((s) => s.widget instanceof MermaidWidget)).toBe(false);
    expect(seen.some((s) => s.cls?.startsWith('cm-h'))).toBe(false);
  });
});

describe('line endings (byte-for-byte round trip)', () => {
  it('keeps CRLF through an edit when the note is CRLF', () => {
    const doc = 'one\r\ntwo\r\n';
    expect(lineSeparatorOf(doc)).toBe('\r\n');
    let state = editorState(doc, { lineSeparator: lineSeparatorOf(doc) });
    expect(state.sliceDoc()).toBe(doc);
    state = state.update({ changes: { from: 3, insert: ' and a half' } }).state;
    expect(state.sliceDoc()).toBe('one and a half\r\ntwo\r\n');
  });

  it('leaves an LF note as LF and a lone CR as CR', () => {
    expect(lineSeparatorOf('one\ntwo\n')).toBeUndefined();
    expect(lineSeparatorOf('one\rtwo\r')).toBe('\r');
    const state = editorState('one\ntwo\n');
    expect(state.sliceDoc()).toBe('one\ntwo\n');
  });

  it('slices an unchanged CRLF document identically', () => {
    const doc = '# Title\r\n\r\nbody\r\n';
    const state = editorState(doc, { lineSeparator: lineSeparatorOf(doc) });
    expect(state.sliceDoc()).toBe(doc);
  });
});
