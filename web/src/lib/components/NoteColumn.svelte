<script lang="ts">
  import { Link, Notebook } from '@lucide/svelte';

  import { folderOf, titleOf } from '../app/paths';
  import type { InkSession } from '../app/session.svelte';
  import { syncWord } from './dots';
  import EditorPane from './EditorPane.svelte';
  import FormatBar from './FormatBar.svelte';
  import PropertiesPanel from './PropertiesPanel.svelte';
  import ReadingPane from './ReadingPane.svelte';

  let { session }: { session: InkSession } = $props();

  let editor = $state<EditorPane | undefined>(undefined);

  const title = $derived(session.currentPath ? titleOf(session.currentPath) : 'No note open');
  const folder = $derived(session.currentPath ? folderOf(session.currentPath) : '');
  const backlinks = $derived(session.links?.backlinks ?? []);
  const chips = $derived(session.chipsVisible ? session.chips() : []);
</script>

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
    <h1 class="title">{title}</h1>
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
      <PropertiesPanel {session} />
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
      {#each backlinks as b (b.path)}
        <button class="link-chip" type="button" onclick={() => session.openNote(b.path)}>
          {titleOf(b.path)}
        </button>
      {/each}
    </div>
  {/if}
</footer>
