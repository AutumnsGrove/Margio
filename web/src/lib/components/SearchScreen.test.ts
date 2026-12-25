// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/svelte';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';

import { IdbReplica } from '../store/replica';
import { InkSession } from '../app/session.svelte';
import SearchScreen from './SearchScreen.svelte';

type Internals = { replica: IdbReplica };

async function sessionWithNote(name: string): Promise<InkSession> {
  const replica = await IdbReplica.open(name, new IDBFactory());
  await replica.transaction(async (tx) => {
    await tx.putNote({
      path: 'Notes/Anchor.md',
      hash: 'h1',
      content: 'a lamplit room\n',
      updatedAt: 10,
      deleted: false,
      hasBody: true,
    });
  });
  const session = new InkSession();
  (session as unknown as Internals).replica = replica;
  await session.refreshNotes();
  return session;
}

describe('SearchScreen related by meaning', () => {
  it('shows the neighbours the server names, without repeating the word results, and hides them offline', async () => {
    const session = await sessionWithNote('searchscreen-related');
    (session as unknown as { api: unknown }).api = {
      related: async () => ({
        related: [
          { path: 'Notes/Anchor.md', score: 1 },
          { path: 'Notes/Close.md', score: 0.82 },
          { path: 'Notes/Far.md', score: 0.41 },
        ],
      }),
    };
    render(SearchScreen, { props: { session } });
    session.searchBox = 'lamplit';
    await waitFor(() => expect(screen.getByText('Related by meaning')).toBeTruthy());
    // The anchor itself is already the top word result: it is not repeated under Related.
    expect(screen.getByText('"Anchor"', { exact: false })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Close/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Far/ })).toBeTruthy();
    expect(screen.getAllByText('Anchor')).toHaveLength(1);

    // With no server the section is simply absent, and the word results are still there.
    (session as unknown as { api: unknown }).api = null;
    session.searchBox = 'room';
    await waitFor(() => expect(screen.queryByText('Related by meaning')).toBeNull());
    expect(screen.getByRole('button', { name: /Anchor/ })).toBeTruthy();
  });

  it('opens a neighbour when it is picked', async () => {
    const session = await sessionWithNote('searchscreen-open');
    const opened: string[] = [];
    vi.spyOn(session, 'openNote').mockImplementation(async (path: string) => {
      opened.push(path);
    });
    (session as unknown as { api: unknown }).api = {
      related: async () => ({ related: [{ path: 'Notes/Close.md', score: 0.82 }] }),
    };
    render(SearchScreen, { props: { session } });
    session.searchBox = 'lamplit';
    await waitFor(() => expect(screen.getByRole('button', { name: /Close/ })).toBeTruthy());
    screen.getByRole('button', { name: /Close/ }).click();
    await waitFor(() => expect(opened).toEqual(['Notes/Close.md']));
  });
});
