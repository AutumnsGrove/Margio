<script lang="ts">
  import { ChevronLeft } from '@lucide/svelte';

  import { titleOf } from '../app/paths';
  import type { InkSession } from '../app/session.svelte';
  import HistoryPanel from './HistoryPanel.svelte';

  let { session }: { session: InkSession } = $props();

  const title = $derived(session.historyPath ? titleOf(session.historyPath) : 'History');
</script>

<section class="prefs history-page" aria-label="Version history">
  <button class="btn sm" type="button" onclick={() => session.backFromHistory()}>
    <ChevronLeft size={15} aria-hidden="true" /> Back to note
  </button>
  <h1>History: {title}</h1>
  <p class="faint">
    Every save is a version. Restoring writes a new version on top of today; nothing leaves history.
  </p>
  <HistoryPanel {session} />
</section>
