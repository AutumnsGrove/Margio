<script lang="ts">
  import { Pin } from '@lucide/svelte';
  import { tick } from 'svelte';

  import type { Command, PaletteSection } from '../app/commands';

  let {
    sections,
    active,
    pinned = [],
    pinable = false,
    offset = 0,
    idPrefix = 'pal',
    onrun,
    onpin,
    onhover,
  }: {
    sections: PaletteSection[];
    active: number;
    pinned?: readonly string[];
    pinable?: boolean;
    offset?: number;
    idPrefix?: string;
    onrun: (cmd: Command) => void;
    onpin?: (cmd: Command) => void;
    onhover?: (index: number) => void;
  } = $props();

  let root = $state<HTMLElement | undefined>(undefined);

  /** Groups with one running index across all of them, shared with the notes above in switcher mode. */
  const groups = $derived.by(() => {
    let i = offset;
    return sections.map((s) => ({
      label: s.label,
      items: s.commands.map((cmd) => ({ cmd, index: i++ })),
    }));
  });

  /** A long press (or right click) on a palette row offers the same pin as the footer button. */
  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  function pressStart(cmd: Command): void {
    if (!pinable) return;
    pressEnd();
    pressTimer = setTimeout(() => {
      pressTimer = null;
      onpin?.(cmd);
    }, 550);
  }
  function pressEnd(): void {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  $effect(() => {
    const index = active;
    if (!root) return;
    void tick().then(() => {
      root?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({
        block: 'nearest',
      });
    });
  });
</script>

<div class="pal-groups" bind:this={root}>
  {#each groups as g (g.label)}
    <div class="pal-group" role="group" aria-label={g.label}>
      <div class="pal-head" aria-hidden="true">{g.label}</div>
      {#each g.items as it (g.label + ':' + it.cmd.id)}
        <button
          type="button"
          class="pal-row"
          role="option"
          id={`${idPrefix}-opt-${it.index}`}
          data-index={it.index}
          aria-selected={it.index === active}
          onmouseenter={() => onhover?.(it.index)}
          onclick={() => onrun(it.cmd)}
          oncontextmenu={(event) => {
            if (!pinable) return;
            event.preventDefault();
            onpin?.(it.cmd);
          }}
          onpointerdown={() => pressStart(it.cmd)}
          onpointerup={pressEnd}
          onpointercancel={pressEnd}
          onpointerleave={pressEnd}
        >
          <span class="pal-title">{it.cmd.title}</span>
          {#if it.cmd.shortcut}<kbd class="pal-kbd">{it.cmd.shortcut}</kbd>{/if}
          {#if pinable && g.label !== 'Pinned' && pinned.includes(it.cmd.id)}
            <Pin size={13} aria-hidden="true" />
          {/if}
        </button>
      {/each}
    </div>
  {/each}
</div>
