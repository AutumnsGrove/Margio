/**
 * Format-bar commands. Each is a plain CodeMirror command so the keyboard and the buttons share one path;
 * each edits the markdown source explicitly (never a hidden rewrite).
 */
import type { EditorView } from '@codemirror/view';

import { addFootnote } from '../markdown/footnotes';

export function wrapSelection(view: EditorView, before: string, after = before): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);
  view.dispatch({
    changes: { from, to, insert: `${before}${selected}${after}` },
    selection:
      selected.length > 0
        ? { anchor: from + before.length, head: from + before.length + selected.length }
        : { anchor: from + before.length },
  });
  view.focus();
  return true;
}

export function formatBold(view: EditorView): boolean {
  return wrapSelection(view, '**');
}

export function formatItalic(view: EditorView): boolean {
  return wrapSelection(view, '*');
}

export function formatHighlight(view: EditorView): boolean {
  return wrapSelection(view, '==');
}

export function formatInlineCode(view: EditorView): boolean {
  return wrapSelection(view, '`');
}

export function formatWikilink(view: EditorView): boolean {
  return wrapSelection(view, '[[', ']]');
}

export function insertTag(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to).replace(/\s+/g, '-').toLowerCase();
  const insert = `#${selected}`;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
  view.focus();
  return true;
}

/** Makes the current line a task line, or untoggles it when it already is one. */
export function toggleTaskLine(view: EditorView): boolean {
  const line = view.state.doc.lineAt(view.state.selection.main.from);
  const m = /^(\s*)(?:[-*]\s+)?(?:\[([ xX])\]\s+)?(.*)$/.exec(line.text);
  const indent = m?.[1] ?? '';
  const rest = m?.[3] ?? line.text.trimStart();
  const isTask = /^\s*[-*]\s+\[[ xX]\]\s+/.test(line.text);
  const insert = isTask ? `${indent}${rest}` : `${indent}- [ ] ${rest}`;
  view.dispatch({ changes: { from: line.from, to: line.to, insert } });
  view.focus();
  return true;
}

/** Turns the current line into a note callout. */
export function setCallout(view: EditorView): boolean {
  const line = view.state.doc.lineAt(view.state.selection.main.from);
  const text = line.text.replace(/^\s*>\s*/, '');
  const insert = `> [!note] ${text}`;
  view.dispatch({ changes: { from: line.from, to: line.to, insert } });
  view.focus();
  return true;
}

/** Adds a margin note: the `[^n]` reference at the caret and the definition at the end of the note. */
export function insertMarginNote(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  const doc = view.state.doc.toString();
  const { text, refAt } = addFootnote(doc, to, view.state.sliceDoc(from, to) || '');
  view.dispatch({
    changes: { from: 0, to: doc.length, insert: text },
    selection: { anchor: refAt },
  });
  view.focus();
  return true;
}
