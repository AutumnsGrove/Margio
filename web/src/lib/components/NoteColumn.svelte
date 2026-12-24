<script lang="ts">
  import { Ellipsis, History, Inbox, Link, Notebook, Pencil, Trash } from '@lucide/svelte';
  import { onDestroy, tick } from 'svelte';

  import { folderOf, titleOf } from '../app/paths';
  import { FLEETING_TAG } from '../app/tags';
  import type { InkSession } from '../app/session.svelte';
  import { syncWord } from './dots';
  import EditorPane from './EditorPane.svelte';
  import FormatBar from './FormatBar.svelte';
  import PropertiesPanel from './PropertiesPanel.svelte';
  import ReadingPane from './ReadingPane.svelte';

  let { session }: { session: InkSession } = $props();

  let editor = $state<EditorPane | undefined>(undefined);
  let menuOpen = $state(false);
  let renaming = $state(false);
  let draft = $state('');
  let renameError = $state<string | null>(null);
  let confirming = $state(false);

  let titleInput = $state<HTMLInputElement | undefined>(undefined);
  let titleButton = $state<HTMLButtonElement | undefined>(undefined);
  let moreButton = $state<HTMLButtonElement | undefined>(undefined);
  let firstMenuItem = $state<HTMLButtonElement | undefined>(undefined);
  let cancelButton = $state<HTMLButtonElement | undefined>(undefined);
  let deleteButton = $state<HTMLButtonElement | undefined>(undefined);

  const title = $derived(session.currentPath ? titleOf(session.currentPath) : 'No note open');
  const folder = $derived(session.currentPath ? folderOf(session.currentPath) : '');
  const backlinks = $derived(session.links?.backlinks ?? []);
  const chips = $derived(session.chipsVisible ? session.chips() : []);
  const currentSummary = $derived(session.notes.find((n) => n.path === session.currentPath));
  const inSlipBox = $derived(currentSummary?.tags.includes(FLEETING_TAG) ?? false);

  // The rename draft is local to this component: tell the session so a reload never discards it.
  $effect(() => {
    session.renameDraftDirty = renaming && draft.trim() !== '';
  });

  onDestroy(() => {
    session.renameDraftDirty = false;
  });

  // Opening another note closes whatever the previous note had open.
  $effect(() => {
    if (session.currentPath !== undefined) {
      menuOpen = false;
      renaming = false;
      renameError = null;
      confirming = false;
    }
  });

  $effect(() => {
    if (renaming && titleInput) {
      titleInput.focus();
      titleInput.select();
    }
  });

  $effect(() => {
    if (menuOpen && firstMenuItem) firstMenuItem.focus();
  });

  $effect(() => {
    if (confirming && cancelButton) cancelButton.focus();
  });

  async function openHistory(): Promise<void> {
    menuOpen = false;
    await session.openHistoryScreen();
  }

  function startRename(): void {
    if (!session.currentPath) return;
    menuOpen = false;
    draft = titleOf(session.currentPath);
    renameError = null;
    renaming = true;
  }

  async function submitRename(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const error = await session.renameNote(draft);
    if (error) {
      renameError = error;
      return;
    }
    renaming = false;
    renameError = null;
  }

  function cancelRename(): void {
    renaming = false;
    renameError = null;
    void tick().then(() => titleButton?.focus());
  }

  function closeMenu(returnFocus: boolean): void {
    menuOpen = false;
    if (returnFocus) void tick().then(() => moreButton?.focus());
  }

  function askDelete(): void {
    menuOpen = false;
    confirming = true;
  }

  function cancelDelete(): void {
    confirming = false;
    void tick().then(() => moreButton?.focus());
  }

  async function confirmDelete(): Promise<void> {
    confirming = false;
    await session.deleteNote();
  }

  async function sendToSlipBox(): Promise<void> {
    const path = session.currentPath;
    if (!path) return;
    menuOpen = false;
    const error = await session.sendToSlipBox(path);
    session.toast = { message: error ?? 'Sent to the slip box' };
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    if (confirming) {
      event.preventDefault();
      cancelDelete();
    } else if (menuOpen) {
      event.preventDefault();
      closeMenu(true);
    } else if (renaming) {
      event.preventDefault();
      cancelRename();
    }
  }

  /** Keep keyboard focus inside the delete dialog while it is open. */
  function onDialogKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab') return;
    const order = [cancelButton, deleteButton].filter(Boolean) as HTMLButtonElement[];
    if (order.length === 0) return;
    const first = order[0];
    const last = order[order.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<header class="top">
  <button
    class="btn icon"
    aria-label="Notes"
    title="Notes"
    onclick={() => (session.drawer = { kind: 'notes' })}
  >
    <Notebook size={20} aria-hidden="true" />
  </button>
  <div class="grow">
    {#if folder}<span class="crumb">{folder}</span>{/if}
    {#if renaming}
      <form class="title-form" onsubmit={(event) => void submitRename(event)}>
        <input
          class="title-input"
          type="text"
          aria-label="Note title"
          bind:value={draft}
          bind:this={titleInput}
        />
        <button class="btn sm accent" type="submit">Rename</button>
        <button class="btn sm" type="button" onclick={cancelRename}>Cancel</button>
      </form>
      {#if renameError}<p class="title-error" role="alert">{renameError}</p>{/if}
    {:else if session.currentPath}
      <h1 class="title">
        <button
          class="title-btn"
          type="button"
          title="Rename note"
          onclick={startRename}
          bind:this={titleButton}
        >
          <span>{title}</span>
          <Pencil size={13} aria-hidden="true" />
        </button>
      </h1>
    {:else}
      <h1 class="title">No note open</h1>
    {/if}
  </div>
  {#if session.currentPath}
    <button
      class="btn sm"
      type="button"
      aria-pressed={session.reading}
      onclick={() => (session.reading = !session.reading)}
    >
      {session.reading ? 'Live preview' : 'Reading'}
    </button>
    <button
      class="btn sm icon"
      type="button"
      aria-label="Note actions"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      bind:this={moreButton}
      onclick={() => (menuOpen = !menuOpen)}
    >
      <Ellipsis size={18} aria-hidden="true" />
    </button>
  {/if}
</header>

<div class="scroll">
  <div class="column">
    {#if !session.currentPath}
      <div class="empty">
        {#if session.notes.length === 0}
          <p>No notes yet.</p>
          <p>Press the plus button to start one.</p>
        {:else}
          <p>Pick a note from the list to read or write.</p>
          <button
            class="btn accent"
            type="button"
            onclick={() => (session.drawer = { kind: 'notes' })}
          >
            Open the note list
          </button>
        {/if}
      </div>
    {:else}
      {#key session.noteIdentity}
        <PropertiesPanel {session} />
      {/key}
      {#if session.reading}
        <ReadingPane {session} />
      {:else}
        <EditorPane bind:this={editor} {session} />
      {/if}
    {/if}
  </div>
</div>

{#if chips.length > 0}
  <div class="chip-row" aria-label="Suggestions">
    {#each chips as chip (chip.path)}
      <button class="chip" type="button" onclick={() => session.openNote(chip.path)}>
        {chip.label}
      </button>
    {/each}
  </div>
{/if}

{#if session.currentPath && !session.reading}
  <FormatBar onCommand={(name) => editor?.run(name)} />
{/if}

<footer class="foot" aria-label="Links">
  <div class="foot-bar">
    <button class="btn sm" type="button" onclick={() => (session.drawer = { kind: 'links' })}>
      <Link size={15} aria-hidden="true" />
      {backlinks.length}
      {backlinks.length === 1 ? 'backlink' : 'backlinks'}
    </button>
    <span class="grow"></span>
    <span class="faint" aria-live="polite">{syncWord(session.syncDot)}</span>
  </div>
  {#if backlinks.length > 0}
    <div class="foot-strip">
      {#each backlinks as b (b.path + b.kind)}
        <button class="link-chip" type="button" onclick={() => session.openNote(b.path)}>
          {titleOf(b.path)}
        </button>
      {/each}
    </div>
  {/if}
</footer>

{#if menuOpen}
  <div class="scrim menu-scrim" role="presentation" onclick={() => closeMenu(true)}></div>
  <div class="note-menu" role="menu" aria-label="Note actions">
    <button
      class="mi"
      type="button"
      role="menuitem"
      onclick={startRename}
      bind:this={firstMenuItem}
    >
      <Pencil size={15} aria-hidden="true" />
      <span>Rename</span>
    </button>
    {#if !inSlipBox}
      <button class="mi" type="button" role="menuitem" onclick={() => void sendToSlipBox()}>
        <Inbox size={15} aria-hidden="true" />
        <span>Send to slip box</span>
      </button>
    {/if}
    <button class="mi" type="button" role="menuitem" onclick={() => void openHistory()}>
      <History size={15} aria-hidden="true" />
      <span>History</span>
    </button>
    <hr />
    <button class="mi danger" type="button" role="menuitem" onclick={askDelete}>
      <Trash size={15} aria-hidden="true" />
      <span>Delete note</span>
    </button>
  </div>
{/if}

{#if confirming}
  <div class="scrim dialog-scrim" role="presentation" onclick={cancelDelete}></div>
  <div
    class="dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="delete-title"
    aria-describedby="delete-body"
    tabindex="-1"
    onkeydown={onDialogKeydown}
  >
    <h2 id="delete-title">Delete {title}?</h2>
    <p id="delete-body">It moves to the trash. You can undo right after.</p>
    <div class="dialog-actions">
      <button class="btn sm" type="button" onclick={cancelDelete} bind:this={cancelButton}>
        Cancel
      </button>
      <button
        class="btn sm danger"
        type="button"
        onclick={() => void confirmDelete()}
        bind:this={deleteButton}
      >
        Delete
      </button>
    </div>
  </div>
{/if}
