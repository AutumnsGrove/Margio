<script lang="ts">
  import { CalendarDays, Ellipsis, Notebook, Plus, Search } from '@lucide/svelte';

  import type { InkSession, ScreenName } from '../app/session.svelte';
  import { dotClass } from './dots';

  let { session }: { session: InkSession } = $props();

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

  const places: { id: ScreenName; label: string; icon: typeof Notebook }[] = [
    { id: 'notes', label: 'Notes', icon: Notebook },
    { id: 'search', label: 'Search', icon: Search },
    { id: 'daily', label: 'Today', icon: CalendarDays },
    { id: 'more', label: 'More', icon: Ellipsis },
  ];
</script>

<nav class="tabbar" aria-label="Main">
  {#each places as p (p.id)}
    {#if p.id === 'daily'}
      <button
        class="tb cap"
        aria-label="Capture"
        title="Capture"
        onclick={tapPlus}
        onpointerdown={pressPlus}
        onpointerup={releasePlus}
        onpointercancel={releasePlus}
        onpointerleave={releasePlus}
      >
        <span class="circ"><Plus size={22} aria-hidden="true" /></span>
      </button>
    {/if}
    {@const Icon = p.icon}
    <button
      class="tb"
      aria-label={p.label}
      aria-current={(
        p.id === 'notes'
          ? session.drawer !== false && session.drawer.kind === 'notes'
          : session.screen === p.id
      )
        ? 'true'
        : 'false'}
      onclick={() => (p.id === 'notes' ? (session.drawer = { kind: 'notes' }) : session.go(p.id))}
    >
      <Icon size={20} aria-hidden="true" />
      <span>{p.label}</span>
      {#if p.id === 'more'}
        <span class="dot {dotClass(session.syncDot)}" aria-hidden="true"></span>
      {/if}
    </button>
  {/each}
</nav>
