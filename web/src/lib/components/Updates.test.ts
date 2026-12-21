// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';

import type { InkSession } from '../app/session.svelte';
import type { UpdateState } from '../api/client';
import Updates from './Updates.svelte';

function sessionWith(state: UpdateState | null) {
  const requestUpdate = vi.fn();
  const session = {
    updateState: state,
    build: 'r99.abc1234',
    updateBusy: false,
    updateMessage: null,
    loadUpdate: vi.fn(async () => {}),
    requestUpdate,
  };
  return { session: session as unknown as InkSession, requestUpdate };
}

const installed: UpdateState = {
  build: 'r99.abc1234',
  updater: 'installed',
  heartbeat: '2026-12-21T20:34:19Z',
  requested: false,
  check: false,
  available: {
    current: 'sha256:aa',
    latest_digest: 'ghcr.io/autumnsgrove/ink@sha256:bbbbbbbbbbbbbbbb',
    checked_at: '2026-12-21T20:30:00Z',
    update_available: true,
  },
  result: { status: 'ok', detail: 'updated to the newest', finished_at: '2026-12-21T20:34:28Z' },
};

describe('Updates screen', () => {
  it('shows the build, the watcher state and the last result, and asks for a check or an update', async () => {
    const { session, requestUpdate } = sessionWith(installed);
    render(Updates, { props: { session } });
    expect(screen.getByText('r99.abc1234')).toBeTruthy();
    expect(screen.getByText('Installed')).toBeTruthy();
    expect(screen.getByText('2026-12-21T20:34:19Z')).toBeTruthy();
    expect(screen.getByText('updated to the newest')).toBeTruthy();
    const check = screen.getByRole('button', { name: /Check for an update/ });
    const update = screen.getByRole('button', { name: /Update now/ });
    expect(check.hasAttribute('disabled')).toBe(false);
    expect(update.hasAttribute('disabled')).toBe(false);
    await fireEvent.click(check);
    expect(requestUpdate).toHaveBeenCalledWith('check');
    await fireEvent.click(update);
    expect(requestUpdate).toHaveBeenCalledWith('update');
  });

  it('says the updater is not installed when there is no heartbeat, and disables both buttons', () => {
    const { session } = sessionWith({
      build: 'r99.abc1234',
      updater: 'not_installed',
      requested: false,
      check: false,
    });
    render(Updates, { props: { session } });
    expect(screen.getByRole('heading', { name: 'The updater is not installed' })).toBeTruthy();
    expect(screen.getByText('Not installed')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Update now/ }).hasAttribute('disabled')).toBe(true);
  });

  it('shows a waiting request and disables the buttons while it is pending', () => {
    const { session } = sessionWith({ ...installed, requested: true });
    render(Updates, { props: { session } });
    expect(screen.getByText('An update has been requested')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Check for an update/ }).hasAttribute('disabled'),
    ).toBe(true);
  });
});
