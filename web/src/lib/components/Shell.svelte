<script lang="ts">
  import { untrack } from 'svelte';

  import type { InkSession, ScreenName } from '../app/session.svelte';
  import type { Direction } from '../gesture/swipe';
  import { swipeable, type Gesture } from '../gesture/touch';
  import CaptureSheet from './CaptureSheet.svelte';
  import Conflict from './Conflict.svelte';
  import DailyScreen from './DailyScreen.svelte';
  import Drawer from './Drawer.svelte';
  import FirstSyncScreen from './FirstSyncScreen.svelte';
  import HistoryScreen from './HistoryScreen.svelte';
  import More from './More.svelte';
  import NoteColumn from './NoteColumn.svelte';
  import Placeholder from './Placeholder.svelte';
  import Rail from './Rail.svelte';
  import SearchScreen from './SearchScreen.svelte';
  import Settings from './Settings.svelte';
  import SlipBox from './SlipBox.svelte';
  import Switcher from './Switcher.svelte';
  import TrashScreen from './TrashScreen.svelte';
  import TabBar from './TabBar.svelte';
  import Toast from './Toast.svelte';
  import Updates from './Updates.svelte';

  let { session }: { session: InkSession } = $props();

  const placeholders: Partial<Record<ScreenName, { title: string; body: string }>> = {
    literature: {
      title: 'Literature',
      body: 'Literature arrives later: a shelf of what you read and listened to.',
    },
    graph: {
      title: 'Graph',
      body: 'The graph arrives later: notes and how they connect.',
    },
  };

  /** How close to the left edge a swipe must start to mean "back" from a note. */
  const EDGE = 28;

  // Every place the main column shows is remembered, however it was reached (D94).
  $effect(() => {
    if (session.booting) return;
    const place = session.place();
    untrack(() => session.visit(place));
  });

  /**
   * Swipes on the page itself (D94). Right goes back: from anywhere on a side screen, from the left edge
   * on a note or a day. Otherwise right opens the note list and left opens the note's links.
   */
  function navigate(target: Element, x: number): Gesture | null {
    if (session.captureOpen || session.drawer !== false) return null;
    if (target.closest('.dialog, .note-menu, .scrim, .tabbar, .rail, .toast')) return null;
    if (document.querySelector('.dialog, .note-menu')) return null;
    const home = session.screen === 'note' || session.screen === 'daily';
    return {
      accepts: (d: Direction) =>
        d === 'right' || (d === 'left' && session.screen === 'note' && !!session.currentPath),
      end: (d) => {
        if (d === 'left') session.drawer = { kind: 'links' };
        if (d !== 'right') return;
        if ((!home || x <= EDGE) && session.goBack()) return;
        if (home) session.drawer = { kind: 'notes' };
        else session.go('note');
      },
    };
  }

  /**
   * The keyboard map (D98): Cmd/Ctrl+K the switcher, Cmd/Ctrl+Shift+P the palette and Cmd/Ctrl+Shift+F
   * search from anywhere (not while typing, which the box itself handles); `n`, `d`, `e` and `g` when
   * focus is not in a field (D75, the mockup's hints).
   */
  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      if (key === 'k' && !event.shiftKey) {
        event.preventDefault();
        session.openSwitcher('switcher');
        return;
      }
      if (key === 'p' && event.shiftKey) {
        event.preventDefault();
        session.openSwitcher('palette');
        return;
      }
      if (key === 'f' && event.shiftKey) {
        event.preventDefault();
        session.closeOverlay();
        session.go('search');
      }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const el = event.target as HTMLElement | null;
    if (el) {
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return;
    }
    if (session.captureOpen || session.overlay !== null) return;
    if (key === 'n') {
      event.preventDefault();
      session.openCapture();
      return;
    }
    if (key === 'd') {
      event.preventDefault();
      session.go('daily');
      return;
    }
    if (key === 'e') {
      if (!session.currentPath) return;
      event.preventDefault();
      session.reading = !session.reading;
      return;
    }
    if (key === 'g') {
      event.preventDefault();
      session.go('graph');
    }
  }
</script>

<!-- Capture phase: the editor's own Emacs-style Ctrl+K/Ctrl+F bindings must not swallow the switcher and
     the palette keys (D27, D98). -->
<svelte:window onkeydowncapture={onKeydown} />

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
  <div class="app" data-ready={session.ready} use:swipeable={navigate}>
    <Rail {session} />
    <main class="main">
      <button
        class="pull-handle"
        type="button"
        aria-label="Open the command palette"
        title="Commands"
        onclick={() => session.openSwitcher('palette')}
      >
        <i></i>
      </button>
      {#if session.screen === 'note'}
        <NoteColumn {session} />
      {:else if session.screen === 'prefs'}
        <Settings {session} />
      {:else if session.screen === 'updates'}
        <Updates {session} />
      {:else if session.screen === 'more'}
        <More {session} />
      {:else if session.screen === 'search'}
        <SearchScreen {session} />
      {:else if session.screen === 'daily'}
        <DailyScreen {session} />
      {:else if session.screen === 'inbox'}
        <SlipBox {session} />
      {:else if session.screen === 'conflict'}
        <Conflict {session} />
      {:else if session.screen === 'history'}
        <HistoryScreen {session} />
      {:else if session.screen === 'trash'}
        <TrashScreen {session} />
      {:else if session.screen === 'firstsync'}
        <FirstSyncScreen {session} />
      {:else}
        {@const p = placeholders[session.screen]}
        <Placeholder title={p?.title ?? ''} body={p?.body ?? ''} {session} />
      {/if}
    </main>
    <TabBar {session} />
    {#if session.drawer !== false}
      <Drawer {session} />
    {/if}
    {#if session.overlay !== null}
      {#key session.overlay}
        <Switcher {session} />
      {/key}
    {/if}
    {#if session.captureOpen}
      <CaptureSheet {session} />
    {/if}
    <Toast {session} />
    {#if session.stale && session.ready}
      <div class="update-bar" role="status">
        <span>A new version is ready</span>
        <button class="btn sm accent" type="button" onclick={() => void session.reloadApp()}>
          Update
        </button>
      </div>
    {/if}
  </div>
{/if}
