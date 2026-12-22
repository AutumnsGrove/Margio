<script lang="ts">
  import { dev } from '$app/env';
  import { onMount } from 'svelte';

  import 'katex/dist/katex.min.css';
  import '../app.css';

  let { children } = $props();

  // The service worker (S8a) precaches the shell so the app opens offline. It is production-only: in dev
  // there is no built shell to precache. A browser without service workers still runs the app online.
  onMount(() => {
    if (dev || !('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.register('/service-worker.js').catch(() => {
      // No worker: the app still opens online, and the replica and outbox still hold local edits.
    });
  });
</script>

<svelte:head>
  <title>Inky Letters</title>
</svelte:head>

{@render children()}
