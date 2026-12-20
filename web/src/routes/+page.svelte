<svelte:head>
  <title>Inky Letters</title>
</svelte:head>

<main>
  <h1>Inky Letters</h1>
  <p>A markdown notebook with only the good parts.</p>
  <p class="hint">The shell is up. The vault, the sync engine and the editor are next.</p>
</main>

<style>
  main {
    min-height: 100dvh;
    max-width: 34rem;
    margin-inline: auto;
    padding: 2rem;
    display: grid;
    place-content: center;
    gap: 0.5rem;
  }

  h1 {
    margin: 0;
    font-size: 2rem;
    letter-spacing: -0.01em;
  }

  p {
    margin: 0;
    color: var(--ink-dim);
  }

  .hint {
    margin-top: 1.5rem;
    font-size: 0.9rem;
    border-top: 1px solid var(--rule);
    padding-top: 1rem;
  }
</style>
