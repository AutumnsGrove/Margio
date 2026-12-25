<script lang="ts">
  import { Folder, Search, Tag, X } from '@lucide/svelte';

  import { filterRelated, markParts, parseQuery } from '../app/search';
  import type { InkSession } from '../app/session.svelte';
  import { folderOf, titleOf } from '../app/paths';
  import type { RelatedNote } from '../api/client';

  let { session }: { session: InkSession } = $props();

  let inputEl = $state<HTMLInputElement | undefined>(undefined);
  let box = $state<HTMLElement | undefined>(undefined);

  const parsed = $derived(parseQuery(session.searchBox));
  const hits = $derived(session.searchHits(50));
  const active = $derived(session.searchActive());
  const folders = $derived(session.searchFolders());
  const tags = $derived(session.searchTags());
  const empty = $derived(session.notes.length === 0);

  /** The path line under a result: the path, then its tags, or nothing when it carries none. */
  function tagLine(hit: { tags: string[] }): string {
    if (hit.tags.length === 0) return '';
    return ` · ${hit.tags.map((t) => `#${t}`).join(' ')}`;
  }

  /** Escape in the box clears it, then a second Escape leaves the screen alone. */
  // Related by meaning (D100): the anchors are the top word result; the server's meaning index names
  // notes that do not contain the words but sit close to it. Hidden offline, or with no index built yet.
  let related = $state<RelatedNote[]>([]);
  let relatedAnchor = $state<string | null>(null);
  const topPath = $derived(active && hits.length > 0 ? hits[0].path : null);

  $effect(() => {
    const anchor = topPath;
    const shown = hits.map((h) => ({ path: h.path }));
    related = [];
    relatedAnchor = null;
    if (!anchor) return;
    let live = true;
    const timer = setTimeout(() => {
      void session.relatedFor(anchor).then((notes) => {
        if (!live) return;
        const kept = filterRelated(shown, notes, 3);
        if (kept.length === 0) return;
        relatedAnchor = anchor;
        related = kept;
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  });

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && session.searchBox !== '') {
      event.preventDefault();
      event.stopPropagation();
      session.searchBox = '';
    }
  }
</script>

<section class="prefs search-screen" aria-label="Search" bind:this={box}>
  <h1>Search</h1>
  <div class="searchbar">
    <Search size={17} aria-hidden="true" />
    <input
      type="text"
      aria-label="Search notes"
      placeholder="Search notes"
      autocomplete="off"
      spellcheck="false"
      enterkeyhint="search"
      bind:this={inputEl}
      bind:value={session.searchBox}
      onkeydown={onKeydown}
    />
    {#if session.searchBox !== ''}
      <button
        class="btn sm icon"
        type="button"
        aria-label="Clear the search box"
        onclick={() => (session.searchBox = '')}
      >
        <X size={16} aria-hidden="true" />
      </button>
    {/if}
  </div>

  {#if folders.length > 0}
    <div class="chips" role="group" aria-label="Folder filters">
      <span class="chip-label"><Folder size={13} aria-hidden="true" /> Folder</span>
      {#each folders as f (f.folder)}
        <button
          class="fchip"
          type="button"
          aria-pressed={session.searchFolder === f.folder}
          onclick={() => session.selectSearchFolder(f.folder)}
        >
          {f.folder}
        </button>
      {/each}
    </div>
  {/if}
  {#if tags.length > 0}
    <div class="chips" role="group" aria-label="Tag filters">
      <span class="chip-label"><Tag size={13} aria-hidden="true" /> Tag</span>
      {#each tags as t (t.tag)}
        <button
          class="fchip"
          type="button"
          aria-pressed={session.searchTag === t.tag}
          onclick={() => session.selectSearchTag(t.tag)}
        >
          #{t.tag}
        </button>
      {/each}
    </div>
  {/if}
  {#if folders.length > 0 || tags.length > 0}
    <p class="faint">
      Filters are built from your vault's folders and tags, most used first. They are not past
      searches.
    </p>
  {/if}

  <div class="results" aria-live="polite">
    {#if empty}
      <p class="note">No notes to search yet. Write one and it shows up here.</p>
    {:else if !active}
      <p class="note">Type to search every note on this device.</p>
      <p class="note">
        Narrow it with <code>tag:work</code> or <code>path:Journal/2026</code>, or the chips above.
      </p>
    {:else if hits.length === 0}
      <div class="no-results">
        <p class="note">
          Nothing matches {session.searchBox.trim() === ''
            ? 'those filters'
            : `"${session.searchBox.trim()}"`}. Try fewer words or clear the filters.
        </p>
        <button class="btn sm" type="button" onclick={() => session.clearSearch()}>
          Clear search
        </button>
      </div>
    {:else}
      <p class="faint result-count">
        {hits.length}{hits.length === 50 ? '+' : ''}
        {hits.length === 1 && hits.length < 50 ? 'result' : 'results'}
      </p>
      {#each hits as hit (hit.path)}
        <button class="srow" type="button" onclick={() => void session.openNote(hit.path)}>
          <span class="srow-title">
            {#each markParts(hit.title, parsed.terms) as part, i (i)}{#if part.hit}<mark>
                  {part.text}
                </mark>{:else}{part.text}{/if}{/each}
          </span>
          <span class="srow-path">{hit.path}{tagLine(hit)}</span>
          {#if hit.snippet.length > 0}
            <span class="srow-snippet">
              {#each hit.snippet as part, i (i)}{#if part.hit}<mark>
                    {part.text}
                  </mark>{:else}{part.text}{/if}{/each}
            </span>
          {/if}
        </button>
      {/each}
    {/if}
    {#if related.length > 0 && relatedAnchor}
      <section class="related" aria-label="Related by meaning">
        <p class="related-head">Related by meaning</p>
        <p class="faint">
          These do not contain your words but sit close to "{titleOf(relatedAnchor)}".
        </p>
        {#each related as note (note.path)}
          <button class="srow" type="button" onclick={() => void session.openNote(note.path)}>
            <span class="srow-title">{titleOf(note.path)}</span>
            <span class="srow-path">{folderOf(note.path)}</span>
          </button>
        {/each}
      </section>
    {/if}
  </div>
  <p class="note">
    Searched on this device, so it works offline. Note text is searched for the notes this device
    holds; every title and path is always searchable.
  </p>
</section>
