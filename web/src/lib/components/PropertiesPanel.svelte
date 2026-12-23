<script lang="ts">
  import { Pencil, Plus, Trash } from '@lucide/svelte';
  import { onDestroy } from 'svelte';

  import type { InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();

  let editing = $state<string | null>(null);
  let draft = $state('');
  let editStart = $state('');
  let adding = $state(false);
  let newKey = $state('');
  let newValue = $state('');

  const rows = $derived(session.properties());

  function startEdit(key: string, value: string, list: boolean): void {
    editing = key;
    draft = list ? value.split('\n').join(', ') : value;
    editStart = draft;
  }

  // A changed property value or a half-typed new row is a draft: tell the session so an update reload
  // never discards it.
  $effect(() => {
    session.propDraftDirty =
      (editing !== null && draft !== editStart) ||
      (adding && (newKey.trim() !== '' || newValue.trim() !== ''));
  });

  onDestroy(() => {
    session.propDraftDirty = false;
  });

  async function saveEdit(key: string, list: boolean): Promise<void> {
    const value = list
      ? draft
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s !== '')
      : draft;
    editing = null;
    await session.updateProperty(key, value);
  }

  async function add(): Promise<void> {
    const key = newKey.trim();
    if (!/^[A-Za-z0-9_-]+$/.test(key)) {
      session.toast = { message: 'A property name is letters, digits, dashes or underscores' };
      return;
    }
    const value = newValue.trim();
    adding = false;
    newKey = '';
    newValue = '';
    await session.updateProperty(key, value);
  }
</script>

{#if rows.length > 0 || adding}
  <section class="props" aria-label="Properties">
    <div class="props-head">
      <span>Properties</span>
      <button class="btn sm" type="button" onclick={() => session.tidyProperties()}> Tidy </button>
    </div>
    <dl class="props-list">
      {#each rows as p (p.key)}
        <div class="prop" data-prop-key={p.key}>
          <dt>{p.key}</dt>
          <dd>
            {#if editing === p.key}
              <!-- svelte-ignore a11y_autofocus -->
              <input
                type="text"
                aria-label="Value for {p.key}"
                autofocus
                bind:value={draft}
                onkeydown={(e) => {
                  if (e.key === 'Enter') void saveEdit(p.key, p.list);
                  if (e.key === 'Escape') editing = null;
                }}
              />
            {:else}
              {p.list ? p.items.join(', ') : p.value}
            {/if}
          </dd>
          <dd class="prop-actions">
            {#if editing === p.key}
              <button class="btn sm" type="button" onclick={() => saveEdit(p.key, p.list)}>
                Save
              </button>
            {:else}
              <button
                class="btn sm icon"
                type="button"
                aria-label="Edit {p.key}"
                title="Edit {p.key}"
                onclick={() => startEdit(p.key, p.value, p.list)}
              >
                <Pencil size={15} aria-hidden="true" />
              </button>
              <button
                class="btn sm icon"
                type="button"
                aria-label="Remove {p.key}"
                title="Remove {p.key}"
                onclick={() => session.removePropertyKey(p.key)}
              >
                <Trash size={15} aria-hidden="true" />
              </button>
            {/if}
          </dd>
        </div>
      {/each}
      {#if adding}
        <div class="prop">
          <dt>
            <input
              type="text"
              aria-label="New property name"
              placeholder="name"
              bind:value={newKey}
            />
          </dt>
          <dd>
            <input
              type="text"
              aria-label="New property value"
              placeholder="value"
              bind:value={newValue}
            />
          </dd>
          <dd class="prop-actions">
            <button class="btn sm" type="button" onclick={add}>Add</button>
            <button class="btn sm" type="button" onclick={() => (adding = false)}>Cancel</button>
          </dd>
        </div>
      {/if}
    </dl>
    {#if !adding}
      <button class="btn sm" type="button" onclick={() => (adding = true)}>
        <Plus size={14} aria-hidden="true" /> Add property
      </button>
    {/if}
  </section>
{:else}
  <p class="faint">
    <button class="btn sm" type="button" onclick={() => (adding = true)}>
      <Plus size={14} aria-hidden="true" /> Add property
    </button>
  </p>
{/if}
