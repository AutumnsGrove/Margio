<script lang="ts">
  import type { InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();
</script>

{#if session.toast}
  <div class="toast" role="status">
    <span>{session.toast.message}</span>
    {#if session.toast.undo}
      <button type="button" onclick={() => session.toast?.undo?.()}>Undo</button>
    {/if}
    <button type="button" aria-label="Dismiss" onclick={() => session.dismissToast()}>Close</button>
  </div>
{/if}
