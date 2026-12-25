<script lang="ts">
  import {
    BookOpen,
    CalendarDays,
    Feather,
    Inbox,
    Notebook,
    Plus,
    Search,
    Settings,
    Waypoints,
  } from '@lucide/svelte';

  import type { InkSession } from '../app/session.svelte';
  import { dotClass } from './dots';

  let { session }: { session: InkSession } = $props();

  const slipCount = $derived(session.fleetingNotes().length);

  // Tap the + to capture; hold it for the command palette (D28, D98).
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let held = false;
  function pressPlus(): void {
    releasePlus();
    held = false;
    holdTimer = setTimeout(() => {
      holdTimer = null;
      held = true;
      session.openSwitcher('palette');
    }, 550);
  }
  function releasePlus(): void {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  }
  function tapPlus(): void {
    releasePlus();
    if (held) {
      held = false;
      return;
    }
    session.openCapture();
  }
</script>

<nav class="rail" aria-label="Main">
  <button
    class="rbtn"
    aria-label="Inky Letters, back to the note"
    title="Inky Letters {session.build}"
    onclick={() => session.go('note')}
  >
    <Feather size={22} aria-hidden="true" />
  </button>
  <button
    class="rbtn"
    aria-label="Notes"
    aria-current={session.drawer === false
      ? session.screen === 'notes'
        ? 'true'
        : 'false'
      : 'false'}
    onclick={() => (session.drawer = { kind: 'notes' })}
  >
    <Notebook size={20} aria-hidden="true" />
  </button>
  <button
    class="rbtn"
    aria-label="Search"
    aria-current={session.screen === 'search' ? 'true' : 'false'}
    onclick={() => session.go('search')}
  >
    <Search size={20} aria-hidden="true" />
  </button>
  <button
    class="rbtn"
    aria-label="Today"
    aria-current={session.screen === 'daily' ? 'true' : 'false'}
    onclick={() => session.go('daily')}
  >
    <CalendarDays size={20} aria-hidden="true" />
  </button>
  <button
    class="rbtn"
    aria-label={slipCount > 0 ? `Slip box, ${slipCount} waiting` : 'Slip box'}
    aria-current={session.screen === 'inbox' ? 'true' : 'false'}
    onclick={() => session.go('inbox')}
  >
    <Inbox size={20} aria-hidden="true" />
    {#if slipCount > 0}<span class="dot" aria-hidden="true"></span>{/if}
  </button>
  <button
    class="rbtn"
    aria-label="Literature"
    aria-current={session.screen === 'literature' ? 'true' : 'false'}
    onclick={() => session.go('literature')}
  >
    <BookOpen size={20} aria-hidden="true" />
  </button>
  <button
    class="rbtn"
    aria-label="Graph"
    aria-current={session.screen === 'graph' ? 'true' : 'false'}
    onclick={() => session.go('graph')}
  >
    <Waypoints size={20} aria-hidden="true" />
  </button>
  <button
    class="rbtn cap"
    aria-label="Capture"
    title="Capture"
    onclick={tapPlus}
    onpointerdown={pressPlus}
    onpointerup={releasePlus}
    onpointercancel={releasePlus}
    onpointerleave={releasePlus}
  >
    <Plus size={20} aria-hidden="true" />
  </button>
  <span class="spacer"></span>
  <button
    class="rbtn"
    aria-label="Settings"
    aria-current={session.screen === 'prefs' || session.screen === 'updates' ? 'true' : 'false'}
    onclick={() => session.go('prefs')}
  >
    <Settings size={20} aria-hidden="true" />
    <span class="dot {dotClass(session.syncDot)}" aria-hidden="true"></span>
  </button>
</nav>
