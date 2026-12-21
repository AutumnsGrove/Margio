<script lang="ts">
  import 'katex/dist/katex.min.css';
  import '../app.css';

  let { children } = $props();
</script>

<svelte:head>
  <title>Inky Letters</title>
</svelte:head>

{@render children()}
