<script lang="ts">
  import { CalendarDays, Check, FilePlus, Folder, Send, X, Zap, ChevronDown } from '@lucide/svelte';
  import { onDestroy, onMount, untrack } from 'svelte';

  import type { InkSession } from '../app/session.svelte';
  import { CAPTURE_DESTS, type CaptureDest } from '../app/capture';
  import type { Draft } from '../app/draft';
  import { folderCrumb } from '../app/folders';
  import { dismissal, swipeable } from '../gesture/touch';

  let { session }: { session: InkSession } = $props();

  const kept = untrack(() => session.drafts.read());
  // A kept draft goes back to the folder it was headed for.
  if (kept) untrack(() => (session.captureFolder = kept.folder));

  let title = $state(kept?.title ?? '');
  let text = $state(kept?.text ?? '');
  let alsoLog = $state(kept?.alsoLog ?? false);
  let discardArmed = $state(false);
  let folderOpen = $state(false);
  let error = $state<string | null>(null);
  let saving = $state(false);
  let sheetEl = $state<HTMLElement | undefined>(undefined);
  let textareaEl = $state<HTMLTextAreaElement | undefined>(undefined);
  let opener: HTMLElement | null = null;

  const dest = $derived(session.captureDest);
  const folder = $derived(session.captureFolder);

  const dirty = $derived(title.trim() !== '' || text.trim() !== '');

  // Every change is kept at once (D95), and an open draft still holds off an update's reload.
  $effect(() => {
    session.captureDraftDirty = dirty;
    session.drafts.keep(snapshot());
  });

  // Typing again withdraws a half-confirmed Discard.
  $effect(() => {
    void title;
    void text;
    discardArmed = false;
  });

  function discard(): void {
    if (!discardArmed) {
      discardArmed = true;
      return;
    }
    title = '';
    text = '';
    alsoLog = false;
    error = null;
    textareaEl?.focus();
  }
  const todayPath = $derived(session.todayInfo?.path ?? 'today');
  const offline = $derived(session.syncDot === 'offline');

  const destIcons = { note: FilePlus, fleeting: Zap, today: CalendarDays } as const;
  const destPhrase: Record<CaptureDest, string> = {
    note: 'a new note',
    fleeting: 'the slip box',
    today: "today's note",
  };

  const folders = $derived.by(() => {
    // The vault root is always offered, under its visible name (D96).
    const all: string[] = ['', 'Inbox'];
    const add = (value: string): void => {
      if (!all.includes(value)) all.push(value);
    };
    for (const n of session.notes) {
      const at = n.path.lastIndexOf('/');
      if (at <= 0) continue;
      const parts = n.path.slice(0, at).split('/');
      for (let i = 1; i <= parts.length; i++) add(parts.slice(0, i).join('/'));
    }
    if (folder.trim() !== '') add(folder.replace(/^\/+|\/+$/g, ''));
    return all.sort((a, b) => {
      if (a === '' || b === '') return a === b ? 0 : a === '' ? -1 : 1;
      return a.localeCompare(b);
    });
  });

  onMount(() => {
    opener = document.activeElement as HTMLElement | null;
    textareaEl?.focus();
  });

  onDestroy(() => {
    session.captureDraftDirty = false;
    opener?.focus?.();
  });

  function pickDest(id: CaptureDest): void {
    session.rememberCaptureDest(id);
    folderOpen = false;
    error = null;
    void textareaEl?.focus();
  }

  function pickFolder(next: string): void {
    session.captureFolder = next;
    folderOpen = false;
    error = null;
    void textareaEl?.focus();
  }

  function snapshot(): Draft {
    return { title, text, folder: session.captureFolder, alsoLog };
  }

  async function save(): Promise<void> {
    if (saving || text.trim() === '') return;
    saving = true;
    const sent = snapshot();
    error = await session.capture({
      dest,
      title,
      text,
      folder,
      alsoLog: dest === 'today' ? false : alsoLog,
    });
    saving = false;
    if (error !== null) return;
    // Only what was sent is forgotten. Anything changed meanwhile, here or in a reopened sheet, stays.
    if (JSON.stringify(session.drafts.read() ?? sent) !== JSON.stringify(sent)) {
      error = 'Saved. What you changed since then is still here.';
      return;
    }
    session.drafts.keep(null);
    session.closeCapture();
  }

  /** Swipe down to close (D94); the words are kept like any other close (D95). */
  const swipeDown = () =>
    dismissal(
      () => sheetEl,
      ['down'],
      () => session.closeCapture(),
    );

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      session.closeCapture();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void save();
      return;
    }
    if (event.key === 'Tab' && sheetEl) {
      const nodes = [
        ...sheetEl.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled])',
        ),
      ].filter((el) => el.offsetParent !== null);
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="scrim capture-scrim"
  role="presentation"
  use:swipeable={swipeDown}
  onclick={() => session.closeCapture()}
></div>
<div
  class="capture-sheet"
  role="dialog"
  aria-modal="true"
  aria-label="Quick capture"
  bind:this={sheetEl}
  use:swipeable={swipeDown}
>
  <div class="grab" aria-hidden="true"></div>
  <header class="capture-head">
    <h2>Capture</h2>
    <div class="seg capseg" role="group" aria-label="Where it goes">
      {#each CAPTURE_DESTS as d (d.id)}
        {@const Icon = destIcons[d.id]}
        <button type="button" aria-pressed={dest === d.id} onclick={() => pickDest(d.id)}>
          <Icon size={15} aria-hidden="true" />
          <span>{d.label}</span>
        </button>
      {/each}
    </div>
    <button
      class="btn sm icon"
      type="button"
      aria-label="Close"
      onclick={() => session.closeCapture()}
    >
      <X size={18} aria-hidden="true" />
    </button>
  </header>

  <div class="capture-body">
    {#if dest === 'note'}
      <input
        class="capture-title"
        type="text"
        aria-label="Title"
        placeholder="Title, or leave empty to use the first line"
        autocomplete="off"
        bind:value={title}
      />
    {/if}
    <textarea
      aria-label="What do you want to capture?"
      placeholder={`Type a thought. It becomes ${destPhrase[dest]}.`}
      bind:value={text}
      bind:this={textareaEl}></textarea>

    <div class="capture-meta">
      {#if dest === 'note'}
        <div class="fpick-wrap">
          <button
            class="fpick"
            type="button"
            aria-haspopup="listbox"
            aria-expanded={folderOpen}
            aria-label={`Folder: ${folderCrumb(folder)}`}
            onclick={() => (folderOpen = !folderOpen)}
          >
            <Folder size={15} aria-hidden="true" />
            <span>{folderCrumb(folder)}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          {#if folderOpen}
            <div class="fmenu" role="listbox" aria-label="Folder">
              {#each folders as f (f)}
                <button
                  type="button"
                  role="option"
                  aria-selected={f === folder}
                  onclick={() => pickFolder(f)}
                >
                  {#if f === folder}
                    <Check size={15} aria-hidden="true" />
                  {:else}
                    <Folder size={15} aria-hidden="true" />
                  {/if}
                  <span>{folderCrumb(f)}</span>
                </button>
              {/each}
              <p class="faint">New folders: type a path in the title, such as Ideas/Drafts/Name.</p>
            </div>
          {/if}
        </div>
      {:else if dest === 'fleeting'}
        <span class="fpick static">
          <Folder size={15} aria-hidden="true" />
          <span>Inbox, waits in the slip box</span>
        </span>
      {:else}
        <span class="fpick static">
          <CalendarDays size={15} aria-hidden="true" />
          <span>{todayPath}</span>
        </span>
      {/if}
      <span class="grow"></span>
      {#if offline}<span class="tag">Offline, will queue</span>{/if}
    </div>

    {#if dest !== 'today'}
      <div class="capture-log">
        <button
          class="switch"
          type="button"
          role="switch"
          aria-checked={alsoLog}
          aria-label="Also log it in today's journal"
          onclick={() => (alsoLog = !alsoLog)}
        >
          <span></span>
        </button>
        <span>Also log it in today's journal under the date</span>
      </div>
    {/if}

    {#if error}<p class="capture-error" role="alert">{error}</p>{/if}

    <div class="capture-actions">
      <span class="faint capture-hint">
        Cmd/Ctrl+Enter sends. The day comes from your home time zone.
      </span>
      {#if dirty}
        <button class="btn sm" class:danger={discardArmed} type="button" onclick={discard}>
          {discardArmed ? 'Tap again to discard' : 'Discard'}
        </button>
      {/if}
      <button
        class="btn accent"
        type="button"
        disabled={text.trim() === '' || saving}
        onclick={() => void save()}
      >
        <Send size={15} aria-hidden="true" />
        Save
      </button>
    </div>
  </div>
</div>
