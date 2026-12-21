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

import { livePreviewField } from './decorations';
import { renderMermaidLazy, type MermaidRender } from './widgets';

export interface LivePreviewConfig {
  /** Called with the whole document whenever an edit changes it. */
  onChange?: (text: string) => void;
  /** Injected by tests so Mermaid never loads in a unit test. */
  renderMermaid?: MermaidRender;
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
    livePreviewField({ renderMermaid: config.renderMermaid ?? renderMermaidLazy }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && config.onChange) config.onChange(update.state.doc.toString());
    }),
    EditorView.contentAttributes.of({
      'aria-label': 'Note',
      spellcheck: 'true',
    }),
  ];
}

/** A fresh editor state for a note; used by the shell and by tests. */
export function editorState(doc: string, config: LivePreviewConfig = {}): EditorState {
  return EditorState.create({ doc, extensions: livePreviewExtensions(config) });
}
