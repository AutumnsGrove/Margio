<script lang="ts">
  import { EditorView } from '@codemirror/view';
  import { Prec } from '@codemirror/state';
  import { keymap } from '@codemirror/view';
  import { syntaxTree } from '@codemirror/language';
  import { onDestroy } from 'svelte';

  import type { InkSession } from '../app/session.svelte';
  import { insertionFor, triggerAtCol, type LinkTrigger, type PickerOption } from '../app/wiki';
  import * as cmd from '../editor/commands';
  import { lineSeparatorOf, livePreviewExtensions } from '../editor/livePreview';
  import LinkPicker from './LinkPicker.svelte';

  let { session }: { session: InkSession } = $props();

  let host: HTMLDivElement;
  let view = $state<EditorView | undefined>(undefined);
  let syncing = false;
  let shownPath: string | null = null;

  let pickerTrigger = $state<LinkTrigger | null>(null);
  let pickerOptions = $state<PickerOption[]>([]);
  let pickerSelected = $state(0);
  let pickerLeft = $state(0);
  let pickerTop = $state(0);
  let pickerWidth = $state(380);
  let pickerMaxHeight = $state(320);
  let pickerDismissedAt = $state(-1);
  let pickerLabel = $state('Link to a note');
  let pickerToken = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let cleanupViewListeners: (() => void) | null = null;

  const pickerVisible = $derived(
    pickerTrigger !== null && pickerOptions.length > 0 && pickerDismissedAt !== pickerTrigger.start,
  );

  function clearTimer(): void {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
  }

  function closePicker(): void {
    clearTimer();
    pickerToken++;
    pickerTrigger = null;
    pickerOptions = [];
    pickerSelected = 0;
  }

  function inFrontmatter(doc: string, pos: number): boolean {
    if (!doc.startsWith('---\n') && !doc.startsWith('---\r\n')) return false;
    const first = doc.indexOf('\n');
    let at = first + 1;
    while (at <= pos && at < doc.length) {
      const nl = doc.indexOf('\n', at);
      const end = nl < 0 ? doc.length : nl;
      const line = doc.slice(at, end).replace(/\r$/, '');
      if (line === '---' || line === '...') return pos <= end;
      if (nl < 0) break;
      at = nl + 1;
    }
    return false;
  }

  function inCodeBlock(view: EditorView, pos: number): boolean {
    let node: { name: string; parent: unknown } | null = syntaxTree(view.state).resolveInner(
      pos,
      -1,
    );
    while (node) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
      node = node.parent as { name: string; parent: unknown } | null;
    }
    return false;
  }

  function positionPicker(active: EditorView, trigger: LinkTrigger): void {
    const coords = active.coordsAtPos(trigger.start) ?? active.coordsAtPos(trigger.end);
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const ox = vv?.offsetLeft ?? 0;
    const oy = vv?.offsetTop ?? 0;
    const vw = vv?.width ?? (typeof window !== 'undefined' ? window.innerWidth : 1024);
    const vh = vv?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 768);
    const width = Math.min(420, Math.max(240, vw - 16));
    const maxHeight = Math.min(320, Math.max(160, vh * 0.45));
    let left = coords?.left ?? ox + 16;
    if (left + width > ox + vw - 8) left = ox + vw - 8 - width;
    if (left < ox + 8) left = ox + 8;
    let top = (coords?.bottom ?? oy + 40) + 4;
    if (top + maxHeight > oy + vh - 8) {
      const above = (coords?.top ?? top) - maxHeight - 4;
      top = above >= oy + 8 ? above : Math.max(oy + 8, oy + vh - 8 - maxHeight);
    }
    pickerLeft = left;
    pickerTop = top;
    pickerWidth = width;
    pickerMaxHeight = maxHeight;
  }

  function sameTrigger(a: LinkTrigger, b: LinkTrigger): boolean {
    return (
      a.kind === b.kind &&
      a.start === b.start &&
      a.end === b.end &&
      a.query === b.query &&
      a.embed === b.embed
    );
  }

  async function refreshOptions(trigger: LinkTrigger, token: number): Promise<void> {
    clearTimer();
    pickerOptions = [];
    pickerSelected = 0;
    if (trigger.kind === 'tag') {
      pickerLabel = 'Tags';
      const options = await session.pickerTags(trigger.query, session.content);
      if (token !== pickerToken) return;
      pickerOptions = options;
      pickerLabel = 'Tags';
      return;
    }
    pickerLabel = trigger.embed ? 'Embed a note or file' : 'Link to a note or create one';
    const local = await session.pickerLocal(trigger.query, trigger.embed, session.currentPath);
    if (token !== pickerToken) return;
    pickerOptions = session.pickerMerge(local.local, [], local.files, local.create);
    const query = trigger.query;
    if (query.trim() === '' || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    searchTimer = setTimeout(() => {
      searchTimer = null;
      void session.pickerRemote(query).then((remote) => {
        if (token !== pickerToken || remote.length === 0) return;
        const merged = session.pickerMerge(local.local, remote, local.files, local.create);
        pickerOptions = merged;
        if (pickerSelected >= merged.length) pickerSelected = Math.max(merged.length - 1, 0);
      });
    }, 120);
  }

  function syncTrigger(active: EditorView): void {
    const pos = active.state.selection.main.head;
    const line = active.state.doc.lineAt(pos);
    const col = pos - line.from;
    const doc = active.state.sliceDoc();
    const lineTrigger =
      inFrontmatter(doc, pos) || inCodeBlock(active, pos)
        ? undefined
        : triggerAtCol(line.text, col);
    // triggerAtCol's offsets are relative to the line; widen them to document offsets before storing or
    // replacing text, or a picker on any line but the first would rewrite the wrong bytes.
    const trigger: LinkTrigger | undefined = lineTrigger
      ? {
          ...lineTrigger,
          start: line.from + lineTrigger.start,
          end: line.from + lineTrigger.end,
        }
      : undefined;
    if (!trigger) {
      pickerDismissedAt = -1;
      closePicker();
      return;
    }
    if (pickerDismissedAt === trigger.start) {
      pickerTrigger = trigger;
      return;
    }
    if (pickerTrigger && sameTrigger(pickerTrigger, trigger)) {
      pickerTrigger = trigger;
      positionPicker(active, trigger);
      return;
    }
    pickerDismissedAt = -1;
    pickerTrigger = trigger;
    pickerOptions = [];
    pickerSelected = 0;
    positionPicker(active, trigger);
    const token = ++pickerToken;
    void refreshOptions(trigger, token);
  }

  function moveSelection(delta: number): boolean {
    if (!pickerVisible) return false;
    const len = pickerOptions.length;
    if (len === 0) return false;
    pickerSelected = (pickerSelected + delta + len) % len;
    return true;
  }

  function accept(index: number): void {
    if (!pickerVisible) return;
    const option = pickerOptions[index];
    const trigger = pickerTrigger;
    if (!option || !trigger || !view) return;
    if (option.type === 'create') {
      // A create round-trip is async: the editor may be remounted on another note before it resolves,
      // so only insert into the view/token that accepted this row.
      const acceptedView = view;
      const acceptedToken = pickerToken;
      void session.createLinkedNote(option.insert).then((res) => {
        if (!res.ok) {
          if (pickerToken === acceptedToken) {
            session.toast = { message: res.error };
            closePicker();
          }
          return;
        }
        if (view !== acceptedView || pickerToken !== acceptedToken) return;
        insertAccept(trigger, option.insert);
      });
      return;
    }
    insertAccept(trigger, option.insert);
  }

  function insertAccept(trigger: LinkTrigger, insert: string): void {
    if (!view) return;
    const doc = view.state.sliceDoc();
    const change = insertionFor({ doc, trigger, insert });
    view.dispatch({
      changes: { from: change.from, to: change.to, insert: change.insert },
      selection: { anchor: change.from + change.insert.length },
    });
    closePicker();
    view.focus();
  }

  function acceptSelected(): boolean {
    if (!pickerVisible) return false;
    accept(pickerSelected);
    return true;
  }

  function dismissPicker(): boolean {
    if (!pickerVisible) return false;
    pickerDismissedAt = pickerTrigger?.start ?? -1;
    clearTimer();
    pickerToken++;
    return true;
  }

  function mount(path: string, doc: string): void {
    closePicker();
    pickerDismissedAt = -1;
    cleanupViewListeners?.();
    cleanupViewListeners = null;
    view?.destroy();
    view = new EditorView({
      parent: host,
      doc,
      extensions: [
        ...livePreviewExtensions({
          lineSeparator: lineSeparatorOf(doc),
          onChange: (text) => {
            if (!syncing) session.onEdit(text);
          },
          isDangling: (target) => session.isDanglingTarget(target, path),
          loadAttachment: (target) => session.loadAttachment(target, path),
        }),
        Prec.highest(
          keymap.of([
            {
              key: 'ArrowDown',
              run: () => moveSelection(1),
            },
            {
              key: 'ArrowUp',
              run: () => moveSelection(-1),
            },
            {
              key: 'Enter',
              run: () => acceptSelected(),
            },
            {
              key: 'Tab',
              run: () => acceptSelected(),
            },
            {
              key: 'Escape',
              run: () => dismissPicker(),
            },
          ]),
        ),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet) syncTrigger(update.view);
        }),
      ],
    });
    const activeView = view;
    const onScroll = () => {
      if (pickerTrigger) positionPicker(activeView, pickerTrigger);
    };
    activeView.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    cleanupViewListeners = () => {
      activeView.scrollDOM.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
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

  // `[[Note#Heading]]` scrolls the live editor to the matching heading line after opening (D89).
  $effect(() => {
    const jump = session.headingJump;
    if (!jump || !view) return;
    const wanted = jump.heading.toLowerCase();
    const doc = view.state.doc;
    for (let n = 1; n <= doc.lines; n++) {
      const line = doc.line(n);
      const m = /^\s*#{1,6}\s+(.*?)\s*#*$/.exec(line.text);
      if (m && (m[1] ?? '').trim().toLowerCase() === wanted) {
        view.dispatch({
          selection: { anchor: line.from },
          effects: EditorView.scrollIntoView(line.from, { y: 'start' }),
        });
        view.focus();
        break;
      }
    }
  });

  onDestroy(() => {
    cleanupViewListeners?.();
    cleanupViewListeners = null;
    clearTimer();
    view?.destroy();
    view = undefined;
  });

  /** Live-preview wikilinks and embeds carry data-note; follow them the same way Reading mode does. */
  function onClick(event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('.link-picker')) return;
    const el = event.target as HTMLElement;
    const note = el.closest<HTMLElement>('[data-note]');
    if (!note) return;
    event.preventDefault();
    void session.openTarget(note.dataset.note ?? '', note.dataset.heading ?? undefined);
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
{#if pickerVisible && pickerTrigger}
  <LinkPicker
    options={pickerOptions}
    selected={pickerSelected}
    left={pickerLeft}
    top={pickerTop}
    width={pickerWidth}
    maxHeight={pickerMaxHeight}
    label={pickerLabel}
    onpick={(index) => accept(index)}
    onhover={(index) => (pickerSelected = index)}
  />
{/if}
