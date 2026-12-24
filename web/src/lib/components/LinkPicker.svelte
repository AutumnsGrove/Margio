<script lang="ts">
  import { FileText, Hash, Image, Plus } from '@lucide/svelte';
  import { tick } from 'svelte';

  import type { PickerOption } from '../app/wiki';

  let {
    options,
    selected,
    left,
    top,
    width,
    maxHeight,
    label,
    onpick,
    onhover,
  }: {
    options: PickerOption[];
    selected: number;
    left: number;
    top: number;
    width: number;
    maxHeight: number;
    label: string;
    onpick: (index: number) => void;
    onhover: (index: number) => void;
  } = $props();

  let list = $state<HTMLElement | undefined>(undefined);

  $effect(() => {
    const index = selected;
    if (!list) return;
    void tick().then(() => {
      const row = list?.querySelector<HTMLElement>(`[data-index="${index}"]`);
      row?.scrollIntoView({ block: 'nearest' });
    });
  });
</script>

<div
  class="link-picker"
  role="listbox"
  tabindex="-1"
  id="wiki-picker"
  aria-label={label}
  style={`left:${left}px; top:${top}px; width:${width}px; max-height:${maxHeight}px`}
  bind:this={list}
  onmousedown={(event) => event.preventDefault()}
>
  {#each options as option, i (option.type + ':' + (option.path ?? '') + ':' + option.insert)}
    <button
      type="button"
      class="picker-row"
      class:selected={i === selected}
      class:create={option.type === 'create'}
      role="option"
      id={`wiki-picker-opt-${i}`}
      aria-selected={i === selected}
      data-index={i}
      onmouseenter={() => onhover(i)}
      onclick={() => onpick(i)}
    >
      {#if option.type === 'note'}
        <FileText size={15} aria-hidden="true" />
      {:else if option.type === 'attachment'}
        <Image size={15} aria-hidden="true" />
      {:else if option.type === 'create'}
        <Plus size={15} aria-hidden="true" />
      {:else}
        <Hash size={15} aria-hidden="true" />
      {/if}
      <span class="picker-main">
        <span class="picker-title">{option.title}</span>
        {#if option.snippet}<span class="picker-snippet">{option.snippet}</span>{/if}
      </span>
      {#if option.folder}<span class="picker-folder">{option.folder}/</span>{/if}
    </button>
  {/each}
</div>
