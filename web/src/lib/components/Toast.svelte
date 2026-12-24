<script lang="ts">
  import type { InkSession } from '../app/session.svelte';
  import { dismissal, swipeable } from '../gesture/touch';

  let { session }: { session: InkSession } = $props();

  let toastEl = $state<HTMLElement | undefined>(undefined);

  /** A toast can be flicked off either side (D89). */
  const swipeAside = () =>
    dismissal(
      () => toastEl,
      ['left', 'right'],
      () => session.dismissToast(),
    );
</script>

{#if session.toast}
  <div class="toast" role="status" bind:this={toastEl} use:swipeable={swipeAside}>
    <span>{session.toast.message}</span>
    {#if session.toast.undo}
      <button type="button" onclick={() => session.toast?.undo?.()}>Undo</button>
    {/if}
    <button type="button" aria-label="Dismiss" onclick={() => session.dismissToast()}>Close</button>
  </div>
{/if}
