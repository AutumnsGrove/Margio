<script lang="ts">
  import { Archive, Folder } from '@lucide/svelte';

  import { folderOf, titleOf } from '../app/paths';
  import type { InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();

  let picker = $state<string | null>(null);
  let previews = $state<Record<string, string>>({});
  let busy = $state(false);

  const notes = $derived(session.fleetingNotes());

  const folders = $derived.by(() => {
    const all: string[] = [];
    const add = (value: string): void => {
      if (value !== 'Inbox' && !all.includes(value)) all.push(value);
    };
    for (const n of session.notes) {
      const at = n.path.lastIndexOf('/');
      if (at <= 0) continue;
      const parts = n.path.slice(0, at).split('/');
      for (let i = 1; i <= parts.length; i++) add(parts.slice(0, i).join('/'));
    }
    add('Archive');
    return all.sort((a, b) => a.localeCompare(b));
  });

  // Load plain-text previews from the local replica whenever the slip box list changes.
  $effect(() => {
    const paths = notes.map((n) => n.path);
    let live = true;
    void session.notePreviews(paths).then((out) => {
      if (live) previews = out;
    });
    return () => {
      live = false;
    };
  });

  function age(ms: number): string {
    const mins = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins} m`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} h`;
    return `${Math.floor(hours / 24)} d`;
  }

  async function file(path: string, folder: string): Promise<void> {
    if (busy) return;
    busy = true;
    picker = null;
    const err = await session.fileNote(path, folder);
    busy = false;
    session.toast = {
      message: err ?? `Moved "${titleOf(path)}" to ${folder.split('/').join(' / ')}`,
    };
  }

  async function letGo(path: string): Promise<void> {
    if (busy) return;
    busy = true;
    const err = await session.letGo(path);
    busy = false;
    session.toast = { message: err ?? `Moved "${titleOf(path)}" to Archive` };
  }
</script>

<section class="prefs slipbox" aria-label="Slip box">
  <h1>Slip box</h1>
  {#if notes.length === 0}
    <p class="faint empty-slip">Nothing waiting here.</p>
  {:else}
    <p class="dim lead">
      Quick thoughts wait here until you know what they are. Come when you like; nothing is due.
      Letting one go moves it to Archive, where search still finds it.
    </p>
    <div class="slips">
      {#each notes as note (note.path)}
        <article class="icard" aria-label={note.title}>
          <header>
            <button
              class="slip-open"
              type="button"
              onclick={() => void session.openNote(note.path)}
            >
              {note.title}
            </button>
            <span class="faint">{age(note.updated_at)}</span>
          </header>
          {#if previews[note.path]}
            <p class="slip-text">{previews[note.path]}</p>
          {/if}
          <div class="slip-actions">
            <button
              class="btn sm"
              type="button"
              aria-expanded={picker === note.path}
              aria-label={`Move ${note.title} to a folder`}
              onclick={() => (picker = picker === note.path ? null : note.path)}
            >
              <Folder size={15} aria-hidden="true" />
              Move to folder
            </button>
            <button
              class="btn sm"
              type="button"
              aria-label={`Let ${note.title} go`}
              onclick={() => void letGo(note.path)}
            >
              <Archive size={15} aria-hidden="true" />
              Let it go
            </button>
          </div>
          {#if picker === note.path}
            <div class="fmenu slip-folders" role="menu" aria-label={`Folders for ${note.title}`}>
              {#each folders as f (f)}
                <button type="button" role="menuitem" onclick={() => void file(note.path, f)}>
                  <Folder size={15} aria-hidden="true" />
                  <span>{f.split('/').join(' / ')}</span>
                </button>
              {/each}
            </div>
          {/if}
          <p class="faint slip-path">{folderOf(note.path)}</p>
        </article>
      {/each}
    </div>
  {/if}
</section>
