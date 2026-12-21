<script lang="ts">
  import { EditorView } from '@codemirror/view';
  import { onDestroy } from 'svelte';

  import type { InkSession } from '../app/session.svelte';
  import * as cmd from '../editor/commands';
  import { livePreviewExtensions } from '../editor/livePreview';

  let { session }: { session: InkSession } = $props();

  let host: HTMLDivElement;
  let view = $state<EditorView | undefined>(undefined);
  let syncing = false;
  let shownPath: string | null = null;

  function mount(path: string, doc: string): void {
    view?.destroy();
    view = new EditorView({
      parent: host,
      doc,
      extensions: livePreviewExtensions({
        onChange: (text) => {
          if (!syncing) session.onEdit(text);
        },
      }),
    });
    shownPath = path;
  }

  // Mount when a note opens; replace the document when something outside the editor changes it
  // (the properties panel, an undo toast, a pull from the server).
  $effect(() => {
    const path = session.currentPath;
    const doc = session.content;
    if (!host || path === null) return;
    if (!view || shownPath !== path) {
      mount(path, doc);
      return;
    }
    if (view.state.doc.toString() !== doc) {
      syncing = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } });
      syncing = false;
    }
  });

  onDestroy(() => {
    view?.destroy();
    view = undefined;
  });

  /** Runs a format-bar command against the live editor. */
  export function run(name: string): void {
    if (!view) return;
    const commands: Record<string, (v: EditorView) => boolean> = {
      bold: cmd.formatBold,
      italic: cmd.formatItalic,
      highlight: cmd.formatHighlight,
      code: cmd.formatInlineCode,
      link: cmd.formatWikilink,
      tag: cmd.insertTag,
      task: cmd.toggleTaskLine,
      callout: cmd.setCallout,
      margin: cmd.insertMarginNote,
    };
    commands[name]?.(view);
  }
</script>

<div class="editor-host" bind:this={host}></div>
