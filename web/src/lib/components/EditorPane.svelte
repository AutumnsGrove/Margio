<script lang="ts">
  import { EditorView } from '@codemirror/view';
  import { onDestroy } from 'svelte';

  import type { InkSession } from '../app/session.svelte';
  import * as cmd from '../editor/commands';
  import { lineSeparatorOf, livePreviewExtensions } from '../editor/livePreview';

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
        lineSeparator: lineSeparatorOf(doc),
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
    if (view.state.sliceDoc() !== doc) {
      syncing = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } });
      syncing = false;
    }
  });

  onDestroy(() => {
    view?.destroy();
    view = undefined;
  });

  /** Live-preview wikilinks and embeds carry data-note; follow them the same way Reading mode does. */
  function onClick(event: MouseEvent): void {
    const el = event.target as HTMLElement;
    const note = el.closest<HTMLElement>('[data-note]');
    if (!note) return;
    event.preventDefault();
    void session.openTarget(note.dataset.note ?? '');
  }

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

<!-- The rendered wikilink anchors are the interactive elements; the container only delegates their clicks,
     the same way Reading mode does. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="editor-host" bind:this={host} onclick={onClick}></div>
