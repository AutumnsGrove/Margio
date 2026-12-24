<script lang="ts">
  import { ChevronDown, ChevronRight, Folder, FolderOpen, Plus, X } from '@lucide/svelte';

  import { folderGroups, folderIndent, TOP_LEVEL } from '../app/folders';
  import { folderOf, titleOf } from '../app/paths';
  import { isPhoneLayout, type InkSession, type NoteTab } from '../app/session.svelte';
  import { dismissal, swipeable } from '../gesture/touch';
  import HistoryPanel from './HistoryPanel.svelte';

  let { session }: { session: InkSession } = $props();

  const tabs: { id: NoteTab; label: string }[] = [
    { id: 'notes', label: 'Notes' },
    { id: 'folders', label: 'Folders' },
    { id: 'tags', label: 'Tags' },
  ];

  const folders = $derived(folderGroups(session.notes));

  /** Which folders are open in the Folders tab; an open drawer starts with all rows closed (D96). */
  let openFolders = $state<Record<string, boolean>>({});

  const tags = $derived.by(() => {
    const counts: Record<string, number> = {};
    for (const n of session.notes) for (const t of n.tags) counts[t] = (counts[t] ?? 0) + 1;
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  });

  const kind = $derived(session.drawer === false ? 'notes' : session.drawer.kind);
  const shownNotes = $derived(
    session.tagFilter
      ? session.notes.filter((n) => n.tags.some((t) => t.toLowerCase() === session.tagFilter))
      : session.notes,
  );
  // The Links drawer also carries the note's version history as a second tab (S8b, G3).
  let linkTab = $state<'links' | 'history'>('links');

  let panelEl = $state<HTMLElement | undefined>(undefined);

  /** A swipe back toward the side it came from closes the panel (D94). */
  const swipeAway = () =>
    dismissal(
      () => panelEl,
      [kind === 'links' && isPhoneLayout() ? 'right' : 'left'],
      () => (session.drawer = false),
    );

  $effect(() => {
    if (session.drawer !== false && session.drawer.kind === 'links' && linkTab === 'history') {
      void session.loadHistory(session.currentPath);
    }
  });
</script>

<div
  class="scrim"
  role="presentation"
  use:swipeable={swipeAway}
  onclick={() => (session.drawer = false)}
></div>
<aside
  class="panel"
  class:right={kind === 'links'}
  aria-label={kind === 'notes' ? 'Note list' : 'Links'}
  bind:this={panelEl}
  use:swipeable={swipeAway}
>
  <div class="panel-head">
    <h2>{kind === 'notes' ? 'Notes' : linkTab === 'links' ? 'Links' : 'History'}</h2>
    {#if kind === 'notes'}
      <button class="btn sm accent" type="button" onclick={() => session.openCapture('note')}>
        <Plus size={14} aria-hidden="true" /> New note
      </button>
    {/if}
    <button
      class="btn sm icon"
      type="button"
      aria-label="Close"
      onclick={() => (session.drawer = false)}
    >
      <X size={18} aria-hidden="true" />
    </button>
  </div>

  {#if kind === 'notes'}
    <section aria-label="Bookmarks">
      <p class="empty">No bookmarks yet. Bookmark a note to keep it here.</p>
    </section>
    <div class="tabs" role="tablist" aria-label="Note list views">
      {#each tabs as t (t.id)}
        <button
          type="button"
          role="tab"
          aria-selected={session.noteTab === t.id}
          onclick={() => (session.noteTab = t.id)}
        >
          {t.label}
        </button>
      {/each}
    </div>
    <div class="scroll" role="tabpanel" aria-label={session.noteTab}>
      {#if session.noteTab === 'notes' && session.tagFilter}
        <div class="tag-filter">
          <span>Showing #{session.tagFilter}</span>
          <button type="button" class="btn sm" onclick={() => session.clearTagFilter()}>
            Clear
          </button>
        </div>
      {/if}
      {#if session.notes.length === 0}
        <p class="empty">Your vault is empty. Press New note to write the first one.</p>
      {:else if session.noteTab === 'notes'}
        {#each shownNotes as note (note.path)}
          <button
            class="note-item"
            type="button"
            aria-current={session.currentPath === note.path ? 'true' : 'false'}
            onclick={() => session.openNote(note.path)}
          >
            <span class="t">{note.title}</span>
            {#if folderOf(note.path)}<span class="p">{folderOf(note.path)}</span>{/if}
          </button>
        {:else}
          <p class="empty">No notes carry #{session.tagFilter} yet.</p>
        {/each}
      {:else if session.noteTab === 'folders'}
        {#each folders as folder, i (folder.name)}
          {@const open = openFolders[folder.name] === true}
          {@const countLabel = `${folder.notes.length} ${folder.notes.length === 1 ? 'note' : 'notes'}`}
          <div class="folder-line" style="padding-left: {folderIndent(folder.depth)}px">
            <button
              class="folder-row"
              type="button"
              aria-expanded={open}
              aria-controls={`folder-notes-${i}`}
              aria-label={`${folder.name}, ${countLabel}`}
              onclick={() => (openFolders[folder.name] = !open)}
            >
              {#if open}
                <ChevronDown size={16} aria-hidden="true" />
                <FolderOpen size={16} aria-hidden="true" />
              {:else}
                <ChevronRight size={16} aria-hidden="true" />
                <Folder size={16} aria-hidden="true" />
              {/if}
              <span class="t">{folder.name}</span>
              <span class="n">{countLabel}</span>
            </button>
            <button
              class="folder-add"
              type="button"
              aria-label={`New note in ${folder.name}`}
              onclick={() => session.openCaptureIn(folder.name === TOP_LEVEL ? '' : folder.name)}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
          <div
            id={`folder-notes-${i}`}
            class="folder-notes"
            role="group"
            aria-label={`Notes in ${folder.name}`}
            hidden={!open}
          >
            {#each folder.notes as path (path)}
              <button
                class="note-item"
                type="button"
                style="padding-left: {folderIndent(folder.depth) + 22}px"
                aria-current={session.currentPath === path ? 'true' : 'false'}
                onclick={() => session.openNote(path)}
              >
                <span class="t">{titleOf(path)}</span>
              </button>
            {/each}
          </div>
        {:else}
          <p class="empty">No folders yet.</p>
        {/each}
      {:else}
        {#each tags as [tag, count] (tag)}
          <button
            class="note-item"
            type="button"
            aria-pressed={session.tagFilter === tag}
            onclick={() => session.selectTag(tag)}
          >
            <span class="t">#{tag}</span>
            <span class="p">{count} {count === 1 ? 'note' : 'notes'}</span>
          </button>
        {:else}
          <p class="empty">No tags yet.</p>
        {/each}
      {/if}
    </div>
  {:else}
    <div class="tabs" role="tablist" aria-label="Note details">
      <button
        type="button"
        role="tab"
        aria-selected={linkTab === 'links'}
        onclick={() => (linkTab = 'links')}
      >
        Links
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={linkTab === 'history'}
        onclick={() => (linkTab = 'history')}
      >
        History
      </button>
    </div>
    {#if linkTab === 'history'}
      <div class="scroll">
        <HistoryPanel {session} />
      </div>
    {:else}
      <div class="scroll">
        <section class="card" aria-label="Backlinks">
          <h2>Linked from</h2>
          {#if (session.links?.backlinks ?? []).length === 0}
            <p class="faint">Nothing links here yet.</p>
          {:else}
            {#each session.links?.backlinks ?? [] as b (b.path + b.kind)}
              <button class="note-item" type="button" onclick={() => session.openNote(b.path)}>
                <span class="t">{titleOf(b.path)}</span>
                <span class="p">{b.kind}</span>
              </button>
            {/each}
          {/if}
        </section>
        <section class="card" aria-label="Links out">
          <h2>Links out</h2>
          {#if (session.links?.outgoing ?? []).length === 0}
            <p class="faint">This note links nowhere yet.</p>
          {:else}
            {#each session.links?.outgoing ?? [] as o (o.dst_raw)}
              <p>{o.dst_raw} <span class="faint">{o.dst_path ? '' : 'not written yet'}</span></p>
            {/each}
          {/if}
        </section>
      </div>
    {/if}
  {/if}
</aside>
