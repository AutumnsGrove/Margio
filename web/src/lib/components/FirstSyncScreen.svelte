<script lang="ts">
  import { Check, CloudOff, X } from '@lucide/svelte';

  import type { InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();

  const total = $derived(Math.max(session.firstSync.serverTotal, session.firstSync.total));
  const percent = $derived(session.firstSyncPercent());
  const done = $derived(session.firstSyncComplete());
  const listDone = $derived(
    session.firstSync.total > 0 && session.firstSync.total >= Math.max(total, 1),
  );
</script>

<section class="prefs firstsync" aria-label="Setting up this device">
  <div class="firstsync-head">
    <h1>Bringing your notes here</h1>
    <button
      class="btn sm icon"
      type="button"
      aria-label="Close"
      onclick={() => session.leaveFirstSync()}
    >
      <X size={18} aria-hidden="true" />
    </button>
  </div>
  <p class="faint">
    Notes arrive first. You can open one and start writing now. Attachments load the first time you
    open a note that uses them.
  </p>
  {#if session.firstSync.interrupted}
    <div class="banner alert" role="status">
      <CloudOff size={18} aria-hidden="true" />
      <div class="grow">
        <b>Stopped at {session.firstSync.total} of {total} notes</b>
        <span>
          The connection dropped. What arrived is already here and nothing was lost. It picks up
          where it stopped once the connection is back.
        </span>
      </div>
      <button class="btn sm accent" type="button" onclick={() => void session.retryFirstSync()}>
        Try again
      </button>
    </div>
  {/if}
  <div class="card progress">
    <div class="firstsync-count">
      {session.firstSync.total}
      <span class="faint"> of {total} notes</span>
    </div>
    <div
      class="firstsync-bar"
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Notes arriving"
    >
      <i style="width: {percent}%"></i>
    </div>
    <ul class="firstsync-checks">
      <li class:done={listDone}>
        {#if listDone}<Check size={15} aria-hidden="true" />{/if} List of notes
      </li>
      <li class:done>
        {#if done}<Check size={15} aria-hidden="true" />{/if} Note text
        <span class="faint">
          ({session.firstSync.held} of {session.firstSync.needed}
          {session.firstSync.needed === 1 ? 'note' : 'notes'} on this device)
        </span>
      </li>
      <li class="faint">Links and tags arrive with the links slice</li>
      <li class="faint">Search arrives on this device with search</li>
    </ul>
    <div class="row2">
      <button class="btn accent" type="button" onclick={() => session.leaveFirstSync()}>
        Open a note now
      </button>
    </div>
  </div>
  <p class="faint">
    Stored on this device only. The app asks the browser to keep it; Settings &gt; This device shows
    the answer.
  </p>
</section>
