<script lang="ts">
  let { onCommand }: { onCommand: (name: string) => void } = $props();

  const buttons = [
    { id: 'bold', label: 'B', title: 'Bold' },
    { id: 'italic', label: 'I', title: 'Italic' },
    { id: 'highlight', label: '==', title: 'Highlight' },
    { id: 'code', label: '`', title: 'Inline code' },
    { id: 'link', label: '[[', title: 'Link to a note' },
    { id: 'tag', label: '#', title: 'Tag' },
    { id: 'task', label: '[ ]', title: 'Task' },
    { id: 'callout', label: '>!', title: 'Callout' },
    { id: 'margin', label: '[^]', title: 'Margin note' },
  ];
</script>

<div class="format-bar" role="toolbar" aria-label="Formatting">
  {#each buttons as b (b.id)}
    <button type="button" aria-label={b.title} title={b.title} onclick={() => onCommand(b.id)}>
      {b.label}
    </button>
  {/each}
</div>
