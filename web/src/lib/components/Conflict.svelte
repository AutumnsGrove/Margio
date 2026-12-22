<script lang="ts">
  import { AlertTriangle, Check, ChevronLeft } from '@lucide/svelte';

  import { UNCHOSEN, type MarkedSide, type MergeChoice } from '../app/conflict';
  import type { ConflictView, InkSession } from '../app/session.svelte';

  let { session }: { session: InkSession } = $props();

  const view = $derived(session.conflictView);

  const tabs: { id: 'base' | 'ours' | 'theirs'; label: string }[] = [
    { id: 'base', label: 'Base' },
    { id: 'ours', label: 'Yours' },
    { id: 'theirs', label: 'Theirs' },
  ];
  let tab = $state<'base' | 'ours' | 'theirs'>('ours');
  let picked = $state<'mine' | 'theirs' | 'merge' | null>(null);
  let choices = $state<(MergeChoice | undefined)[]>([]);
  let saving = $state(false);

  // Every new conflict starts with nothing chosen (D77: nothing is saved until Save and sync).
  $effect(() => {
    if (!view) return;
    tab = 'ours';
    picked = null;
    choices = view.hunks.map(() => undefined);
  });

  const preview = $derived(view && picked === 'merge' ? session.mergePreview(choices) : null);
  const ready = $derived(
    picked === 'mine' || picked === 'theirs' || (picked === 'merge' && !!preview?.ready),
  );
  const hint = $derived(
    picked === 'theirs'
      ? 'Your version stays in history and can be restored.'
      : picked === 'mine'
        ? 'Their version stays in history and can be restored.'
        : picked === 'merge'
          ? 'The merged text is saved as a new version. Both originals stay in history.'
          : 'Nothing is saved until you press the button.',
  );

  function strip(line: string): string {
    return line.endsWith('\n') ? line.slice(0, -1) : line;
  }

  async function save(): Promise<void> {
    if (!view || !ready || saving) return;
    saving = true;
    try {
      if (picked === 'merge' && preview)
        await session.answerConflict(view.seq, 'merge', preview.text);
      else if (picked === 'mine') await session.answerConflict(view.seq, 'mine');
      else if (picked === 'theirs') await session.answerConflict(view.seq, 'theirs');
    } finally {
      saving = false;
    }
  }

  async function answer(choice: 'mine' | 'theirs' | 'new-note' | 'discard', content?: string) {
    if (!view || saving) return;
    saving = true;
    try {
      await session.answerConflict(view.seq, choice, content);
    } finally {
      saving = false;
    }
  }

  function moveMessage(v: ConflictView): string {
    if (v.reason === 'exists') {
      return `Another note already has that name at ${v.toPath ?? 'the destination'}. This note stays where it was.`;
    }
    return `Another device changed this note while it was being moved to ${v.toPath ?? 'the new folder'}. Nothing has been overwritten.`;
  }

  function columnSub(kind: 'base' | 'ours' | 'theirs'): string {
    if (kind === 'base') return 'Where both started';
    return kind === 'ours' ? 'This device' : 'The server';
  }
</script>

{#snippet column(
  id: 'base' | 'ours' | 'theirs',
  title: string,
  side: MarkedSide,
  act: 'mine' | 'theirs' | null,
)}
  <section class="cfcol" class:pick={act !== null && picked === act} data-tab={id}>
    <header>
      <b>{title}</b>
      <span>{columnSub(id)}</span>
    </header>
    <pre>{#each side.lines as line, i (i)}<div class={side.marks[i] ?? ''}>{strip(
            line,
          )}</div>{/each}</pre>
    {#if act}
      <footer>
        <button
          class="btn sm"
          type="button"
          aria-pressed={picked === act}
          onclick={() => (picked = act)}
        >
          {act === 'mine' ? 'Keep mine' : 'Keep theirs'}
        </button>
      </footer>
    {/if}
  </section>
{/snippet}

<section class="conflict" aria-label="Conflict">
  <button class="btn sm" type="button" onclick={() => session.backToSync()}>
    <ChevronLeft size={15} aria-hidden="true" /> Settings
  </button>

  {#if view}
    <h1>Conflict</h1>

    {#if view.kind === 'merge'}
      <div class="banner alert" role="status">
        <AlertTriangle size={18} aria-hidden="true" />
        <div class="grow">
          <b>Two devices changed {view.title}</b>
          <span>{view.path}. Nothing has been overwritten.</span>
        </div>
      </div>

      <div class="seg cfseg" role="group" aria-label="Version">
        {#each tabs as t (t.id)}
          <button type="button" aria-pressed={tab === t.id} onclick={() => (tab = t.id)}>
            {t.label}
          </button>
        {/each}
      </div>

      <div class="cfx" data-active={tab}>
        {@render column('base', 'Base', view.baseSide, null)}
        {@render column('ours', 'Yours', view.oursSide, 'mine')}
        {@render column('theirs', 'Theirs', view.theirsSide, 'theirs')}
      </div>

      {#if picked === 'merge' && preview}
        <div class="hunks">
          {#each view.hunks as hunk, i (i)}
            <div class="hunk clash">
              <div class="hh">
                Change {i + 1}
                <span class="tag clash">Both changed this</span>
              </div>
              <div class="row2">
                <button
                  class="btn sm"
                  type="button"
                  aria-pressed={choices[i] === 'mine'}
                  onclick={() => (choices[i] = 'mine')}
                >
                  Use mine
                </button>
                <button
                  class="btn sm"
                  type="button"
                  aria-pressed={choices[i] === 'theirs'}
                  onclick={() => (choices[i] = 'theirs')}
                >
                  Use theirs
                </button>
                <button
                  class="btn sm"
                  type="button"
                  aria-pressed={choices[i] === 'both'}
                  onclick={() => (choices[i] = 'both')}
                >
                  Keep both
                </button>
              </div>
              <span class="note">Mine: {hunk.ours.trim() || 'nothing'}</span>
              <span class="note">Theirs: {hunk.theirs.trim() || 'nothing'}</span>
            </div>
          {/each}
          <div class="result">
            <div class="sect"><span>Result</span></div>
            <pre>{#each preview.text.split('\n') as line, i (i)}<div
                  class={line === UNCHOSEN ? 'unset' : ''}>{line}</div>{/each}</pre>
          </div>
        </div>
      {/if}

      <div class="cfactions">
        <div class="row2">
          <button
            class="btn"
            class:accent={picked === 'merge'}
            type="button"
            aria-pressed={picked === 'merge'}
            onclick={() => (picked = 'merge')}
          >
            Merge
          </button>
          <span class="note">{hint}</span>
          <button
            class="btn accent"
            type="button"
            disabled={!ready || saving}
            onclick={() => void save()}
          >
            <Check size={15} aria-hidden="true" /> Save and sync
          </button>
        </div>
      </div>
    {:else if view.kind === 'deleted-on-device'}
      <div class="banner alert" role="status">
        <AlertTriangle size={18} aria-hidden="true" />
        <div class="grow">
          <b>{view.title} was deleted on another device</b>
          <span>{view.path}. Your changes are still here and nothing was overwritten.</span>
        </div>
      </div>
      <div class="card">
        <h2>Your version</h2>
        <pre class="cftext">{view.ours}</pre>
      </div>
      <div class="row2">
        <button
          class="btn accent"
          type="button"
          disabled={saving}
          onclick={() => void answer('new-note', view.ours)}
        >
          Keep as a new note
        </button>
        <button class="btn" type="button" disabled={saving} onclick={() => void answer('discard')}>
          Discard
        </button>
        <span class="note">Keeping it writes the note again at the same path.</span>
      </div>
    {:else if view.kind === 'deleted-here'}
      <div class="banner alert" role="status">
        <AlertTriangle size={18} aria-hidden="true" />
        <div class="grow">
          <b>{view.title} was deleted here and changed on another device</b>
          <span>{view.path}. Their version is still here and nothing was overwritten.</span>
        </div>
      </div>
      <div class="card">
        <h2>Their version</h2>
        <pre class="cftext">{view.theirs}</pre>
      </div>
      <div class="row2">
        <button
          class="btn accent"
          type="button"
          disabled={saving}
          onclick={() => void answer('theirs')}
        >
          Keep theirs
        </button>
        <button class="btn" type="button" disabled={saving} onclick={() => void answer('mine')}>
          Delete anyway
        </button>
        <span class="note">Keeping theirs restores the note with their changes.</span>
      </div>
    {:else}
      <div class="banner alert" role="status">
        <AlertTriangle size={18} aria-hidden="true" />
        <div class="grow">
          <b>{view.title} could not be moved</b>
          <span>{moveMessage(view)}</span>
        </div>
      </div>
      <div class="row2">
        {#if view.reason === 'exists'}
          <button
            class="btn accent"
            type="button"
            disabled={saving}
            onclick={() => void answer('theirs')}
          >
            Keep it where it was
          </button>
        {:else}
          <button
            class="btn accent"
            type="button"
            disabled={saving}
            onclick={() => void answer('mine')}
          >
            Keep mine
          </button>
          <button class="btn" type="button" disabled={saving} onclick={() => void answer('theirs')}>
            Keep theirs
          </button>
          <span class="note">Keep theirs leaves the note at its old path with their changes.</span>
        {/if}
      </div>
    {/if}
  {:else}
    <h1>Conflict</h1>
    <p class="dim">No conflict is waiting.</p>
  {/if}
</section>
