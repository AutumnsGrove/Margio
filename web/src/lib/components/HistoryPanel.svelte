<script lang="ts">
  import { RotateCcw } from '@lucide/svelte';

  import type { InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();

  const selected = $derived(session.versions.find((v) => v.id === session.versionSel));
  const isCurrent = $derived(
    !!selected && session.versions.length > 0 && session.versions[0].id === selected.id,
  );
</script>

<section class="history" aria-label="Version history">
  {#if session.versionsLoading}
    <p class="empty" role="status">Loading versions...</p>
  {:else if session.versionsError}
    <p class="empty" role="status">{session.versionsError}</p>
  {:else if session.versions.length === 0}
    <p class="empty">No versions yet.</p>
  {:else}
    <div class="sect"><span>Versions ({session.versions.length})</span></div>
    <div class="vlist">
      {#each session.versions as v (v.id)}
        <button
          class="vrow"
          type="button"
          aria-current={session.versionSel === v.id}
          onclick={() => void session.selectVersion(v.id)}
        >
          <span class="pt"></span>
          <span>
            <span class="w">
              {session.versionWhen(v.ts)}
              <span class="kd">{session.versionKind(v.kind)}</span>
            </span>
            <br />
            <span class="d">{session.versionDevice(v.device)}</span>
          </span>
        </button>
      {/each}
    </div>
    <div class="sect">
      <span>Changes in this version</span>
      <span class="faint">
        {session.versionDiffLoading ? 'Loading...' : session.selectedVersionNote()}
      </span>
    </div>
    <div class="diff" role="list" aria-label="Changes in this version">
      {#if session.versionDiffLoading}
        <div class="eq">Loading the diff...</div>
      {:else if session.versionDiff.length === 0}
        <div class="eq">No line changes in this version.</div>
      {:else}
        {#each session.versionDiff as line, i (i)}
          <div class={line.mark === '+' ? 'add' : line.mark === '-' ? 'del' : 'eq'} role="listitem">
            {line.text}
          </div>
        {/each}
      {/if}
    </div>
    {#if selected && session.restoreAskId === selected.id}
      <div class="banner accent history-banner" role="status">
        <div class="grow">
          <b>Restore {session.versionWhen(selected.ts)}?</b>
          <span>This writes a new version on top of today. Nothing is removed from history.</span>
        </div>
        <button
          class="btn accent sm"
          type="button"
          onclick={() => void session.restoreVersion(selected.id)}
        >
          Restore
        </button>
        <button class="btn sm" type="button" onclick={() => session.cancelRestoreVersion()}>
          Cancel
        </button>
      </div>
    {:else if selected}
      {#if isCurrent}
        <p class="faint history-note">This is the current version.</p>
      {:else}
        <button class="btn sm" type="button" onclick={() => session.askRestoreVersion(selected.id)}>
          <RotateCcw size={14} aria-hidden="true" /> Restore this version
        </button>
      {/if}
    {/if}
  {/if}
</section>
