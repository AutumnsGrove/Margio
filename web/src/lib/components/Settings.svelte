<script lang="ts">
  import { AlertTriangle, ChevronLeft, ChevronRight } from '@lucide/svelte';

  import { DAY_STARTS, ZONES } from '../app/daily';
  import type { InkSession } from '../app/session.svelte';
  import type { SizingMode } from '../sync/sizing';
  import { syncWord } from './dots';

  let { session }: { session: InkSession } = $props();

  // While Settings > Sync is open, check each conflict for a clean merge so the banner can offer one-tap
  // Merge (G7, D77).
  $effect(() => {
    if (session.prefsPage !== 'sync') return;
    void session.conflicts.length;
    void session.prepareConflicts();
  });

  function titleOf(path: string): string {
    const base = path.split('/').pop() ?? path;
    return base.replace(/\.md$/i, '');
  }

  const sizingOptions: { id: SizingMode; label: string }[] = [
    { id: 'everything', label: 'Everything' },
    { id: 'medium', label: 'Medium' },
    { id: 'titles', label: 'Titles only' },
  ];
  const sizingBlurb: Record<SizingMode, string> = {
    everything: "Every note's text is kept here, so the whole vault works offline.",
    medium:
      "Every title, today's note, recents and the last 200 notes you opened (up to 8 MiB). Anything else loads when you open it.",
    titles: 'Only titles and paths; note text loads when you open it and needs a connection.',
  };

  const pages = [
    {
      group: 'App',
      rows: [
        { id: 'updates', label: 'Updates', sub: 'What is running and the newest version' },
        {
          id: 'shortcuts',
          label: 'Shortcuts',
          sub: 'The keys that reach the switcher, search and more',
        },
      ],
    },
    {
      group: 'Notes',
      rows: [
        {
          id: 'daily',
          label: 'Daily notes',
          sub: 'Home time zone, day start and where daily notes live',
        },
      ],
    },
    {
      group: 'Sync',
      rows: [{ id: 'sync', label: 'Sync', sub: 'This device, the server and what is waiting' }],
    },
    {
      group: 'This device',
      rows: [
        {
          id: 'device',
          label: 'This device',
          sub: 'Its name, what it keeps offline, and the build it runs',
        },
      ],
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
    if (id === 'daily') {
      session.prefsPage = 'daily';
      void session.refreshToday();
      return;
    }
    if (id === 'shortcuts') {
      session.prefsPage = 'shortcuts';
      return;
    }
    if (id === 'data') void session.refreshTrash();
    session.prefsPage = id;
  }

  async function saveDaily(zone: string, dayStart: number): Promise<void> {
    const error = await session.saveDailySettings(zone, dayStart);
    session.toast = { message: error ?? 'Daily note settings saved' };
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
  {:else if session.prefsPage === 'shortcuts'}
    <button class="btn sm" type="button" onclick={() => (session.prefsPage = 'root')}>
      <ChevronLeft size={15} aria-hidden="true" /> Settings
    </button>
    <h1>Shortcuts</h1>
    <div class="card">
      <h2>Getting around</h2>
      <dl class="kv">
        <dt><kbd>Cmd/Ctrl</kbd> <kbd>K</kbd></dt>
        <dd>Quick switcher: notes by name, and the short command list</dd>
        <dt><kbd>Cmd/Ctrl</kbd> <kbd>Shift</kbd> <kbd>P</kbd></dt>
        <dd>Command palette (also the switcher with a &gt; in front)</dd>
        <dt><kbd>Cmd/Ctrl</kbd> <kbd>Shift</kbd> <kbd>F</kbd></dt>
        <dd>Search</dd>
        <dt><kbd>n</kbd></dt>
        <dd>Capture a thought (not while typing in a field)</dd>
        <dt><kbd>d</kbd></dt>
        <dd>Today's note</dd>
        <dt><kbd>g</kbd></dt>
        <dd>Graph</dd>
        <dt><kbd>e</kbd></dt>
        <dd>Reading mode</dd>
        <dt><kbd>Esc</kbd></dt>
        <dd>Close the switcher, a sheet or a menu</dd>
      </dl>
      <p class="faint">
        On a phone, tap the handle above the title, hold the + button, or open More for the palette.
      </p>
    </div>
    <div class="card">
      <h2>Writing</h2>
      <dl class="kv">
        <dt><kbd>[[</kbd></dt>
        <dd>Link a note, with a picker under the cursor</dd>
        <dt><kbd>#</kbd></dt>
        <dd>Tag autocomplete</dd>
        <dt><kbd>Cmd/Ctrl</kbd> <kbd>Enter</kbd></dt>
        <dd>Send the capture sheet</dd>
        <dt><kbd>/</kbd></dt>
        <dd>Commands, in an empty capture sheet</dd>
      </dl>
    </div>
  {:else if session.prefsPage === 'sync'}
    <button class="btn sm" type="button" onclick={() => (session.prefsPage = 'root')}>
      <ChevronLeft size={15} aria-hidden="true" /> Settings
    </button>
    <h1>Sync</h1>
    {#if session.conflicts.length > 0}
      {@const single = session.conflicts.length === 1 ? session.conflicts[0] : null}
      {@const preview = single ? session.conflictPreviews[single.seq] : undefined}
      <div class="banner alert" role="status">
        <AlertTriangle size={18} aria-hidden="true" />
        <div class="grow">
          <b>
            {session.conflicts.length === 1
              ? 'One note needs you.'
              : `${session.conflicts.length} notes need you.`}
          </b>
          <span>
            {#if single}
              {titleOf(single.op.path)} changed on two devices. Nothing was overwritten.
            {:else}
              Notes changed on two devices. Nothing was overwritten.
            {/if}
          </span>
        </div>
        {#if single && preview?.clean}
          <button
            class="btn accent sm"
            type="button"
            onclick={() => void session.mergeConflict(single.seq)}
          >
            Merge
          </button>
          <button
            class="btn sm"
            type="button"
            onclick={() => void session.openConflict(single.seq)}
          >
            Review
          </button>
        {:else if single}
          <button
            class="btn accent sm"
            type="button"
            onclick={() => void session.openConflict(single.seq)}
          >
            Review
          </button>
        {:else}
          <button class="btn accent sm" type="button" onclick={() => void session.openConflict()}>
            Review
          </button>
        {/if}
      </div>
    {/if}
    {#if session.syncDot === 'offline' || session.syncDot === 'failed'}
      <div class="banner accent" role="status">
        <div class="grow">
          <b>{session.syncReason ?? 'The sync did not finish.'}</b>
          <span>
            {session.syncRetryable
              ? 'Your changes are saved on this device and will send when the server answers.'
              : 'Those changes stay on this device; Try again will not send them.'}
          </span>
        </div>
        {#if session.syncRetryable}
          <button class="btn sm" type="button" onclick={() => void session.syncNow()}>
            Try again
          </button>
        {/if}
      </div>
    {/if}
    {#if session.stale}
      <div class="banner accent" role="status">
        <div class="grow">
          <b>A new version is ready</b>
          <span>
            This app is build {session.build}{session.serverBuild &&
            session.serverBuild !== session.build
              ? ` and the server is ${session.serverBuild}`
              : ''}. Reload to use it. Your open note stays as it is.
          </span>
        </div>
        <button class="btn sm" type="button" onclick={() => void session.reloadApp()}>
          Reload
        </button>
      </div>
    {/if}
    {#if session.outboxStale()}
      <div class="banner alert" role="status">
        <AlertTriangle size={18} aria-hidden="true" />
        <div class="grow">
          <b>A change has waited over 2 days to reach your server.</b>
          <span>
            Slow software exists only on this device until it sends. Connect to your server soon, or
            export the note now.
          </span>
        </div>
        <button class="btn sm" type="button" onclick={() => session.exportCurrent()}>
          Export note
        </button>
      </div>
    {/if}
    <div class="card">
      <h2>This device</h2>
      <dl class="kv">
        <dt>State</dt>
        <dd>{syncWord(session.syncDot)}</dd>
        <dt>Waiting to send</dt>
        <dd>{session.outboxWaiting}</dd>
        {#if session.outboxFailed > 0}
          <dt>Refused by the server</dt>
          <dd>{session.outboxFailed}</dd>
        {/if}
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
    <button
      class="btn sm"
      type="button"
      disabled={session.syncDot === 'syncing'}
      onclick={() => void session.syncNow()}
    >
      Sync now
    </button>
  {:else if session.prefsPage === 'daily'}
    <button class="btn sm" type="button" onclick={() => (session.prefsPage = 'root')}>
      <ChevronLeft size={15} aria-hidden="true" /> Settings
    </button>
    <h1>Daily notes</h1>
    <div class="card">
      <h2>Where they live</h2>
      <dl class="kv">
        <dt>Folder</dt>
        <dd>Journal/YYYY</dd>
        <dt>File name</dt>
        <dd>YYYY-MM-DD.md</dd>
        <dt>Template</dt>
        <dd>Blank, templates come later</dd>
      </dl>
    </div>
    <div class="card">
      <h2>Which day is today</h2>
      <p class="faint">New day starts at</p>
      <div class="picks" role="group" aria-label="New day starts at">
        {#each DAY_STARTS as d (d.value)}
          <button
            class="btn sm"
            type="button"
            aria-pressed={session.dailySettings.day_start === d.value}
            onclick={() => void saveDaily(session.dailySettings.zone, d.value)}
          >
            {d.label}
          </button>
        {/each}
      </div>
      <p class="faint">Home time zone</p>
      <div class="picks" role="group" aria-label="Home time zone">
        {#each ZONES as z (z.id)}
          <button
            class="btn sm"
            type="button"
            aria-pressed={session.dailySettings.zone === z.id}
            onclick={() => void saveDaily(z.id, session.dailySettings.day_start)}
          >
            {z.label}
          </button>
        {/each}
      </div>
      <p class="faint">
        One zone for every device, so a day is the same note everywhere. Saved in _ink/settings.md
        in your vault, so it syncs and survives a restore. Daylight saving is followed
        automatically.
      </p>
    </div>
  {:else if session.prefsPage === 'device'}
    <button class="btn sm" type="button" onclick={() => (session.prefsPage = 'root')}>
      <ChevronLeft size={15} aria-hidden="true" /> Settings
    </button>
    <h1>This device</h1>
    <div class="card">
      <h2>Storage</h2>
      <p class="faint">
        How much of the vault this device keeps. Your server always holds everything; this is the
        copy that works offline.
      </p>
      <div class="picks" role="group" aria-label="What this device keeps">
        {#each sizingOptions as opt (opt.id)}
          <button
            class="btn sm"
            type="button"
            aria-pressed={session.deviceSizing === opt.id}
            onclick={() => void session.setDeviceSizing(opt.id)}
          >
            {opt.label}
          </button>
        {/each}
      </div>
      <p class="faint">{sizingBlurb[session.deviceSizing]}</p>
      <dl class="kv">
        <dt>Notes on this device</dt>
        <dd>
          {session.replicaStats.held} of {session.replicaStats.notes} with text here
        </dd>
        <dt>Attachments</dt>
        <dd>Load when opened</dd>
        <dt>Storage is kept</dt>
        <dd>
          {session.persistGranted === true
            ? 'Persistent'
            : session.persistGranted === false
              ? 'Not kept'
              : 'The browser cannot say'}
        </dd>
      </dl>
      {#if session.persistGranted === false}
        <div class="banner accent" role="status">
          <AlertTriangle size={18} aria-hidden="true" />
          <div class="grow">
            <b>This browser has not agreed to keep your notes here</b>
            <span>
              Notes on your server are safe. A change not yet sent could be lost if the browser
              clears its storage. Adding Inky Letters to the Home Screen usually makes it agree.
            </span>
          </div>
          <button class="btn sm" type="button" onclick={() => void session.askPersistAgain()}>
            Ask again
          </button>
        </div>
      {/if}
      <p class="faint">
        Notes live on this device first. If the browser ever clears its storage, unsent changes
        would be lost, so this app asks it not to and warns you when something has waited too long.
      </p>
    </div>
    <div class="card">
      <h2>This build</h2>
      <dl class="kv">
        <dt>Build</dt>
        <dd>{session.build || 'unknown'}</dd>
        <dt>Server</dt>
        <dd>{session.serverBuild || 'unknown'}</dd>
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
    <div class="card">
      <h2>Your data</h2>
      <div class="row2">
        <button class="btn sm" type="button" onclick={() => void session.exportAll()}>
          Export all notes
        </button>
        <button class="btn sm" type="button" onclick={() => void session.openTrash()}>
          Trash ({session.trash.length})
        </button>
        <button class="btn sm" type="button" onclick={() => session.openFirstSync()}>
          First sync
        </button>
      </div>
      <p class="faint">
        The vault is plain markdown on the server. This export is a zip of the notes on this device
        and works even if the server is down. Deleted notes stay in the trash and come back with
        Restore.
      </p>
    </div>
  {/if}
</section>
