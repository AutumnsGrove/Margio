<script lang="ts">
  import type { InkSession, ScreenName } from '../app/session.svelte';
  import Drawer from './Drawer.svelte';
  import More from './More.svelte';
  import NoteColumn from './NoteColumn.svelte';
  import Placeholder from './Placeholder.svelte';
  import Rail from './Rail.svelte';
  import Settings from './Settings.svelte';
  import TabBar from './TabBar.svelte';
  import Toast from './Toast.svelte';
  import Updates from './Updates.svelte';

  let { session }: { session: InkSession } = $props();

  const placeholders: Partial<Record<ScreenName, { title: string; body: string }>> = {
    search: {
      title: 'Search',
      body: 'Search arrives with its slice: full-text search over the vault, filters and the quick switcher.',
    },
    daily: {
      title: 'Today',
      body: "Daily notes arrive with the next slice: today's note, the day pager and quick capture.",
    },
    inbox: {
      title: 'Slip box',
      body: 'The slip box arrives with the next slice: fleeting notes waiting for you to decide what they are.',
    },
    literature: {
      title: 'Literature',
      body: 'Literature arrives later: a shelf of what you read and listened to.',
    },
    graph: {
      title: 'Graph',
      body: 'The graph arrives later: notes and how they connect.',
    },
  };
</script>

{#if session.booting}
  <div class="app">
    <main class="main">
      <section class="prefs" aria-label="Opening Inky Letters">
        <h1>Inky Letters</h1>
        <p class="dim">Opening your notes.</p>
      </section>
    </main>
  </div>
{:else}
  <div class="app">
    <Rail {session} />
    <main class="main">
      {#if session.screen === 'note'}
        <NoteColumn {session} />
      {:else if session.screen === 'prefs'}
        <Settings {session} />
      {:else if session.screen === 'updates'}
        <Updates {session} />
      {:else if session.screen === 'more'}
        <More {session} />
      {:else}
        {@const p = placeholders[session.screen]}
        <Placeholder title={p?.title ?? ''} body={p?.body ?? ''} {session} />
      {/if}
    </main>
    <TabBar {session} />
    {#if session.drawer !== false}
      <Drawer {session} />
    {/if}
    <Toast {session} />
  </div>
{/if}
