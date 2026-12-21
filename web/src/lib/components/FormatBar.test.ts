// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';

import FormatBar from './FormatBar.svelte';

describe('FormatBar', () => {
  it('runs the command for the button pressed, on desktop and phone alike', async () => {
    const onCommand = vi.fn();
    render(FormatBar, { props: { onCommand } });
    for (const label of [
      'Bold',
      'Italic',
      'Highlight',
      'Inline code',
      'Link to a note',
      'Tag',
      'Task',
      'Callout',
      'Margin note',
    ]) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    await fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(onCommand).toHaveBeenCalledWith('bold');
    await fireEvent.click(screen.getByRole('button', { name: 'Margin note' }));
    expect(onCommand).toHaveBeenLastCalledWith('margin');
  });
});
