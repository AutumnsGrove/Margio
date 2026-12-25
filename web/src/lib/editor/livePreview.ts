/**
 * The CodeMirror 6 live-preview editor: markdown grammar with GFM tables and task lists, fenced code
 * highlighting through the same Lezer grammars the reading renderer uses, and the live-preview decoration
 * plugin. The document is the markdown source, byte for byte.
 */
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, keymap } from '@codemirror/view';

import type { AttachmentLoader } from '../attachments';
import { livePreviewField } from './decorations';
import { renderMermaidLazy, type MermaidRender } from './widgets';

export interface LivePreviewConfig {
  /** Called with the whole document whenever an edit changes it. */
  onChange?: (text: string) => void;
  /**
   * The note's own line separator (`\r\n` for a CRLF file). CodeMirror normalises lines on load and
   * re-joins them with this on `sliceDoc()`, so a CRLF note stays byte-for-byte CRLF through an edit.
   */
  lineSeparator?: string;
  /** Injected by tests so Mermaid never loads in a unit test. */
  renderMermaid?: MermaidRender;
  /** True when a wikilink target has no live note (D89). */
  isDangling?: (target: string) => boolean;
  /** Loads an attachment embed's bytes on demand from the replica (S3c, D101). */
  loadAttachment?: AttachmentLoader;
}

export function livePreviewExtensions(config: LivePreviewConfig = {}): Extension[] {
  return [
    history(),
    drawSelection(),
    dropCursor(),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage, codeLanguages: languages }),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    keymap.of([...markdownKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
    livePreviewField({
      renderMermaid: config.renderMermaid ?? renderMermaidLazy,
      isDangling: config.isDangling,
      loadAttachment: config.loadAttachment,
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && config.onChange) config.onChange(update.state.sliceDoc());
    }),
    EditorView.contentAttributes.of({
      'aria-label': 'Note',
      spellcheck: 'true',
    }),
    ...(config.lineSeparator ? [EditorState.lineSeparator.of(config.lineSeparator)] : []),
  ];
}

/** A fresh editor state for a note; used by the shell and by tests. */
export function editorState(doc: string, config: LivePreviewConfig = {}): EditorState {
  return EditorState.create({ doc, extensions: livePreviewExtensions(config) });
}

/** The line separator a note uses: CRLF when its first line break is CRLF, else undefined (LF). */
export function lineSeparatorOf(doc: string): string | undefined {
  const at = doc.indexOf('\n');
  if (at > 0 && doc[at - 1] === '\r') return '\r\n';
  if (at < 0 && doc.includes('\r')) return '\r';
  return undefined;
}
