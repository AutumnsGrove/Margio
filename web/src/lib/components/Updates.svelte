<script lang="ts">
  import { ArrowLeft, RefreshCw, Download } from '@lucide/svelte';
  import { onMount } from 'svelte';

  import type { InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();

  onMount(() => {
    void session.loadUpdate();
  });

  const state = $derived(session.updateState);
  const installed = $derived(state?.updater === 'installed');
  const busy = $derived(session.updateBusy || Boolean(state?.requested || state?.check));
</script>

<section class="prefs" aria-label="Updates">
  <button
    class="btn sm"
    type="button"
    onclick={() => {
      session.screen = 'prefs';
      session.prefsPage = 'root';
    }}
  >
    <ArrowLeft size={15} aria-hidden="true" /> Settings
  </button>
  <h1>Updates</h1>
  <p class="dim">
    The app never installs anything by itself. You ask, the server finishes any writes, saves a
    snapshot, starts the new version and goes back by itself if the new one is not healthy.
  </p>

  {#if !state}
    <p class="alert">The update mailbox could not be read.</p>
  {:else}
    {#if !installed}
      <div class="card">
        <h2>The updater is not installed</h2>
        <p class="dim">
          Nothing on this server answers update requests. Installing the update watcher turns this
          page on.
        </p>
      </div>
    {/if}

    <div class="card">
      <h2>What is running</h2>
      <dl class="kv">
        <dt>Version</dt>
        <dd>{state.build || session.build}</dd>
        <dt>Updater</dt>
        <dd class={installed ? 'ok' : 'alert'}>{installed ? 'Installed' : 'Not installed'}</dd>
        <dt>Last check-in</dt>
        <dd>{state.heartbeat ?? 'Never'}</dd>
        {#if state.requested}
          <dt>Waiting</dt>
          <dd class="accent">An update has been requested</dd>
        {/if}
        {#if state.check}
          <dt>Waiting</dt>
          <dd class="accent">A check has been requested</dd>
        {/if}
      </dl>
    </div>

    {#if state.available}
      <div class="card">
        <h2>Newest version</h2>
        <dl class="kv">
          {#if state.available.latest_digest}
            <dt>Newest</dt>
            <dd>{state.available.latest_digest.slice(0, 19)}</dd>
          {/if}
          {#if state.available.checked_at}
            <dt>Checked</dt>
            <dd>{state.available.checked_at}</dd>
          {/if}
          <dt>Update available</dt>
          <dd class={state.available.update_available ? 'accent' : 'dim'}>
            {state.available.update_available ? 'Yes' : 'No, you are on the newest'}
          </dd>
        </dl>
      </div>
    {/if}

    {#if state.result}
      <div class="card">
        <h2>Last result</h2>
        <dl class="kv">
          <dt>Result</dt>
          <dd
            class={state.result.status === 'ok'
              ? 'ok'
              : state.result.status === 'failed'
                ? 'alert'
                : 'dim'}
          >
            {state.result.status}
          </dd>
          {#if state.result.detail}
            <dt>Detail</dt>
            <dd>{state.result.detail}</dd>
          {/if}
          {#if state.result.finished_at}
            <dt>Finished</dt>
            <dd>{state.result.finished_at}</dd>
          {/if}
        </dl>
      </div>
    {/if}

    {#if session.updateMessage}
      <p class="accent" role="status">{session.updateMessage}</p>
    {/if}

    <div class="chip-row" style="border: 0; background: none; padding: 0">
      <button
        class="btn"
        type="button"
        disabled={!installed || busy}
        onclick={() => session.requestUpdate('check')}
      >
        <RefreshCw size={15} aria-hidden="true" /> Check for an update
      </button>
      <button
        class="btn accent"
        type="button"
        disabled={!installed || busy}
        onclick={() => session.requestUpdate('update')}
      >
        <Download size={15} aria-hidden="true" /> Update now
      </button>
    </div>
  {/if}
</section>
