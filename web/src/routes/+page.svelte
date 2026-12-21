<script lang="ts">
  import { onMount } from 'svelte';

  import { InkSession } from '../lib/app/session.svelte';
  import Shell from '../lib/components/Shell.svelte';

  const session = new InkSession();

  onMount(() => {
    void session.boot();
  });
</script>

<Shell {session} />
