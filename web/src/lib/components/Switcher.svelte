<script lang="ts">
  import { Command as CommandIcon, FileText } from '@lucide/svelte';
  import { tick, untrack } from 'svelte';

  import { parseSwitcher, type Command } from '../app/commands';
  import { markParts, parseQuery, type SnippetPart } from '../app/search';
  import type { InkSession } from '../app/session.svelte';
  import { folderOf } from '../app/paths';
  import CommandList from './CommandList.svelte';

  let { session }: { session: InkSession } = $props();

  // The palette opens with its `>` already typed, so one box does both (D27).
  let raw = $state(untrack(() => (session.overlay === 'palette' ? '>' : '')));
  let active = $state(0);
  let inputEl = $state<HTMLInputElement | undefined>(undefined);
  let listEl = $state<HTMLElement | undefined>(undefined);

  const parsed = $derived(parseSwitcher(raw));
  const queryTerms = $derived(parseQuery(parsed.query).terms);
  const paletteMode = $derived(parsed.mode === 'palette');

  const noteHits = $derived(paletteMode ? [] : session.switcherNotes(parsed.query));
  const switcherCmds = $derived(paletteMode ? [] : session.switcherCommands(parsed.query));
  const sections = $derived(paletteMode ? session.paletteSections(parsed.query) : []);
  const paletteFlat = $derived(sections.flatMap((s) => s.commands));
  const total = $derived(paletteMode ? paletteFlat.length : noteHits.length + switcherCmds.length);
  const switcherSection = $derived(
    switcherCmds.length > 0 ? [{ label: 'Commands', commands: switcherCmds }] : [],
  );
  const activeCommand = $derived(paletteMode ? paletteFlat[active] : undefined);
  const pinned = $derived(activeCommand ? session.palettePins.includes(activeCommand.id) : false);

  $effect(() => {
    inputEl?.focus();
  });

  // The list shrinks as the query narrows; keep the highlight inside it.
  $effect(() => {
    if (active >= total) active = Math.max(0, total - 1);
  });

  $effect(() => {
    const index = active;
    if (!listEl) return;
    void tick().then(() => {
      listEl?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({
        block: 'nearest',
      });
    });
  });

  function ageLabel(ms: number): string {
    const mins = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins} m`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} h`;
    return `${Math.floor(hours / 24)} d`;
  }

  function marked(text: string): SnippetPart[] {
    return markParts(text, queryTerms);
  }

  async function runActive(): Promise<void> {
    if (paletteMode) {
      const cmd = paletteFlat[active];
      if (cmd) await session.runCommand(cmd.id);
      return;
    }
    if (active < noteHits.length) {
      const note = noteHits[active];
      session.closeOverlay();
      await session.openNote(note.path);
      return;
    }
    const cmd = switcherCmds[active - noteHits.length];
    if (cmd) await session.runCommand(cmd.id);
  }

  /**
   * The overlay's keys, attached to the dialog so they still work when focus is on a button inside it
   * (the footer's pin button, after a click). Enter on a focused button is that button's own click.
   */
  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      session.closeOverlay();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      active = total === 0 ? 0 : (active + 1) % total;
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      active = total === 0 ? 0 : (active + total - 1) % total;
      return;
    }
    if (event.key === 'Enter') {
      if (event.target !== inputEl) return;
      event.preventDefault();
      void runActive();
    }
  }

  /** Pinning from the footer keeps the keyboard in the box, so typing, arrows and Escape still work. */
  function pinFromFooter(id: string): void {
    session.pinCommand(id);
    void tick().then(() => inputEl?.focus());
  }

  async function onrun(cmd: Command): Promise<void> {
    await session.runCommand(cmd.id);
  }

  function onPin(cmd: Command): void {
    session.pinCommand(cmd.id);
  }
</script>

<div class="scrim pal-scrim" role="presentation" onclick={() => session.closeOverlay()}></div>
<div
  class="pal"
  class:pal-commands={paletteMode}
  role="dialog"
  aria-modal="true"
  aria-label={paletteMode ? 'Command palette' : 'Quick switcher'}
  tabindex="-1"
  onkeydown={onKeydown}
>
  <div class="pal-in">
    <CommandIcon size={16} aria-hidden="true" />
    <input
      class="pal-input"
      type="text"
      role="combobox"
      aria-expanded="true"
      aria-controls="pal-list"
      aria-autocomplete="list"
      aria-activedescendant={total > 0 ? `pal-opt-${active}` : undefined}
      aria-label="Jump to a note or run a command"
      placeholder={paletteMode ? 'Run a command' : 'Jump to a note, or type > for commands'}
      autocomplete="off"
      spellcheck="false"
      bind:this={inputEl}
      bind:value={raw}
      oninput={() => (active = 0)}
    />
    <kbd>Esc</kbd>
  </div>

  <div
    class="pal-res"
    id="pal-list"
    role="listbox"
    aria-label={paletteMode ? 'Commands' : 'Notes and commands'}
    bind:this={listEl}
  >
    {#if paletteMode}
      {#if sections.length === 0}
        <p class="pal-note">No command matches. Delete the words to see every command.</p>
      {:else}
        <CommandList
          {sections}
          {active}
          pinned={session.palettePins}
          pinable
          {onrun}
          onpin={onPin}
          onhover={(i) => (active = i)}
        />
      {/if}
    {:else}
      {#if noteHits.length > 0}
        <div class="pal-group" role="group" aria-label="Notes">
          <div class="pal-head" aria-hidden="true">Notes</div>
          {#each noteHits as note, i (note.path)}
            <button
              type="button"
              class="pal-row"
              role="option"
              id={`pal-opt-${i}`}
              data-index={i}
              aria-selected={i === active}
              onmouseenter={() => (active = i)}
              onclick={() => {
                session.closeOverlay();
                void session.openNote(note.path);
              }}
            >
              <FileText size={14} aria-hidden="true" />
              <span class="pal-title">
                {#each marked(note.title) as part, j (j)}{#if part.hit}<mark>
                      {part.text}
                    </mark>{:else}{part.text}{/if}{/each}
              </span>
              <span class="pal-foot-path">{folderOf(note.path)}</span>
              <span class="pal-hint">{ageLabel(note.updatedAt)}</span>
            </button>
          {/each}
        </div>
      {/if}
      {#if switcherCmds.length > 0}
        <CommandList
          sections={switcherSection}
          {active}
          offset={noteHits.length}
          {onrun}
          onhover={(i) => (active = i)}
        />
      {/if}
      {#if total === 0}
        <p class="pal-note">No note or command matches "{parsed.query}".</p>
      {/if}
    {/if}
  </div>

  <div class="pal-footer">
    <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
    <span><kbd>Enter</kbd> run</span>
    {#if paletteMode && activeCommand}
      <span class="grow"></span>
      <button class="btn sm" type="button" onclick={() => pinFromFooter(activeCommand.id)}>
        {pinned ? `Unpin ${activeCommand.title}` : `Pin ${activeCommand.title} to the top`}
      </button>
    {:else if paletteMode}
      <span class="grow"></span>
      <span class="faint">Hold a command, or right click it, to pin it</span>
    {:else}
      <span class="grow"></span>
      <span class="faint">Type &gt; for commands</span>
    {/if}
  </div>
</div>
