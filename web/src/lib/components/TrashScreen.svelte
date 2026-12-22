<script lang="ts">
  import type { InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();
</script>

<section class="prefs trash-page" aria-label="Trash">
  <div class="trash-head">
    <h1>Trash</h1>
    <button class="btn sm" type="button" onclick={() => session.go('note')}>Notes</button>
  </div>
  <p class="faint">
    A deleted note is a marker in the log, not a lost file. Every version is still in its history.
    Restoring brings it back to where it was.
  </p>
  {#if session.trash.length === 0}
    <p class="empty">Nothing here. Deleted notes show up here and can always come back.</p>
  {:else}
    <div class="tlist">
      {#each session.trash as item (item.path)}
        <div class="trow">
          <span class="t">{item.title}</span>
          <button
            class="btn sm"
            type="button"
            onclick={() => void session.restoreFromTrash(item.path)}
          >
            Restore
          </button>
          <span class="m">
            {item.folder || 'top level'} · deleted {session.versionWhen(item.deletedAt)} on {item.deletedByLabel}
          </span>
        </div>
      {/each}
    </div>
  {/if}
</section>
