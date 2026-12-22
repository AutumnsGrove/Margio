// @vitest-environment jsdom
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';

import { IdbReplica } from '../store/replica';
import { InkSession } from './session.svelte';

type SessionInternals = {
  replica: IdbReplica;
  reloadFromReplica(): Promise<void>;
};

async function replicaWithNote(name: string, content: string): Promise<IdbReplica> {
  const replica = await IdbReplica.open(name, new IDBFactory());
  await replica.transaction(async (tx) => {
    await tx.putNote({
      path: 'Notes/race.md',
      hash: 'h1',
      content,
      updatedAt: 1,
      deleted: false,
      hasBody: true,
    });
  });
  return replica;
}

describe('reloading the open note from the replica', () => {
  it('adopts a newer replica body when the editor is clean', async () => {
    const replica = await replicaWithNote('reload-clean', 'old words\n');
    await replica.transaction(async (tx) => {
      await tx.putNote({
        path: 'Notes/race.md',
        hash: 'h2',
        content: 'newer words\n',
        updatedAt: 2,
        deleted: false,
        hasBody: true,
      });
    });
    const session = new InkSession();
    const inner = session as unknown as SessionInternals;
    inner.replica = replica;
    session.currentPath = 'Notes/race.md';
    session.content = 'old words\n';
    session.savedContent = 'old words\n';
    await inner.reloadFromReplica();
    expect(session.content).toBe('newer words\n');
    expect(session.savedContent).toBe('newer words\n');
  });

  it('never overwrites words typed while the replica read is in flight', async () => {
    const replica = await replicaWithNote('reload-race', 'old words\n');
    await replica.transaction(async (tx) => {
      await tx.putNote({
        path: 'Notes/race.md',
        hash: 'h2',
        content: 'from the server\n',
        updatedAt: 2,
        deleted: false,
        hasBody: true,
      });
    });
    const session = new InkSession();
    const inner = session as unknown as SessionInternals;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = replica.read.bind(replica);
    inner.replica = {
      read: async (fn: Parameters<IdbReplica['read']>[0]) => {
        const out = await read(fn);
        await gate;
        return out;
      },
      transaction: replica.transaction.bind(replica),
    } as unknown as IdbReplica;
    session.currentPath = 'Notes/race.md';
    session.content = 'old words\n';
    session.savedContent = 'old words\n';

    const pending = inner.reloadFromReplica();
    // The person starts typing before the read resolves (the debounced save has not fired yet).
    session.content = 'old words\nplus new words\n';
    release();
    await pending;

    expect(session.content).toBe('old words\nplus new words\n');
    expect(session.savedContent).toBe('old words\n');
  });
});
