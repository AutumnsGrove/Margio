<script lang="ts">
  import { ChevronLeft, ChevronRight } from '@lucide/svelte';

  import type { InkSession } from '../app/session.svelte';
  import { syncWord } from './dots';

  let { session }: { session: InkSession } = $props();

  const pages = [
    {
      group: 'App',
      rows: [{ id: 'updates', label: 'Updates', sub: 'What is running and the newest version' }],
    },
    {
      group: 'Sync',
      rows: [{ id: 'sync', label: 'Sync', sub: 'This device, the server and what is waiting' }],
    },
    {
      group: 'This device',
      rows: [{ id: 'device', label: 'This device', sub: 'Its name, id and the build it runs' }],
    },
    {
      group: 'Your data',
      rows: [{ id: 'data', label: 'Your data', sub: 'Where notes live and how to take them out' }],
    },
  ];

  function open(id: string): void {
    if (id === 'updates') {
      session.screen = 'updates';
      return;
    }
    session.prefsPage = id;
  }
</script>

<section class="prefs" aria-label="Settings">
  {#if session.prefsPage === 'root'}
    <h1>Settings</h1>
    {#each pages as p (p.group)}
      <h2 class="pref-group">{p.group}</h2>
      {#each p.rows as row (row.id)}
        <button class="pref-row" type="button" onclick={() => open(row.id)}>
          <span>
            {row.label}
            <span class="sub">{row.sub}</span>
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      {/each}
    {/each}
    <p class="faint">Build {session.build || 'unknown'}</p>
  {:else if session.prefsPage === 'sync'}
    <button class="btn sm" type="button" onclick={() => (session.prefsPage = 'root')}>
      <ChevronLeft size={15} aria-hidden="true" /> Settings
    </button>
    <h1>Sync</h1>
    <div class="card">
      <h2>This device</h2>
      <dl class="kv">
        <dt>State</dt>
        <dd>{syncWord(session.syncDot)}</dd>
        <dt>Notes in the vault</dt>
        <dd>{session.stats?.notes ?? session.notes.length}</dd>
        <dt>Device</dt>
        <dd>{session.deviceId}</dd>
      </dl>
    </div>
    <p class="dim">
      Every change is written here first, then sent to the server. Editing never waits for the
      network.
    </p>
  {:else if session.prefsPage === 'device'}
    <button class="btn sm" type="button" onclick={() => (session.prefsPage = 'root')}>
      <ChevronLeft size={15} aria-hidden="true" /> Settings
    </button>
    <h1>This device</h1>
    <div class="card">
      <dl class="kv">
        <dt>Build</dt>
        <dd>{session.build || 'unknown'}</dd>
        <dt>Name</dt>
        <dd>This browser</dd>
        <dt>Device id</dt>
        <dd>{session.deviceId}</dd>
      </dl>
    </div>
  {:else}
    <button class="btn sm" type="button" onclick={() => (session.prefsPage = 'root')}>
      <ChevronLeft size={15} aria-hidden="true" /> Settings
    </button>
    <h1>Your data</h1>
    <p class="dim">
      Notes are plain markdown files in the vault directory on the server. Nothing here locks them
      in. Export and backup arrive with their own slices.
    </p>
  {/if}
</section>
