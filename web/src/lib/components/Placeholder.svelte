<script lang="ts">
  import { ArrowLeft } from '@lucide/svelte';

  import type { InkSession } from '../app/session.svelte';

  let { title, body, session }: { title: string; body: string; session: InkSession } = $props();
</script>

<section class="prefs" aria-label={title}>
  <button class="btn sm" type="button" onclick={() => session.go('note')}>
    <ArrowLeft size={15} aria-hidden="true" /> Back to the note
  </button>
  <h1>{title}</h1>
  <p class="dim">{body}</p>
</section>
