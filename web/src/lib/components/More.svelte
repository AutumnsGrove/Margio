<script lang="ts">
  import { ChevronRight } from '@lucide/svelte';

  import type { InkSession, ScreenName } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();

  const rows: { id: ScreenName | 'updates' | 'prefs'; label: string }[] = [
    { id: 'inbox', label: 'Slip box' },
    { id: 'literature', label: 'Literature' },
    { id: 'graph', label: 'Graph' },
    { id: 'trash', label: 'Trash' },
    { id: 'prefs', label: 'Settings' },
    { id: 'updates', label: 'Updates' },
  ];
</script>

<section class="prefs" aria-label="More">
  <h1>More</h1>
  {#each rows as row (row.id)}
    <button
      class="pref-row"
      type="button"
      onclick={() =>
        row.id === 'updates' ? (session.screen = 'updates') : session.go(row.id as ScreenName)}
    >
      <span>{row.label}</span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  {/each}
  <button class="pref-row" type="button" onclick={() => session.openSwitcher('palette')}>
    <span>Command palette</span>
    <ChevronRight size={18} aria-hidden="true" />
  </button>
  <p class="faint">Build {session.build || 'unknown'}</p>
</section>
