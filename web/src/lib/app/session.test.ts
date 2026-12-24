// @vitest-environment jsdom
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';

import { IdbReplica } from '../store/replica';
import { InkSession } from './session.svelte';

type SessionInternals = {
  replica: IdbReplica;
  passSeq: number;
  reloadFromReplica(): Promise<void>;
  handleSyncFailure(err: unknown, token: number): Promise<void>;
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

describe('a pass that records a refusal and then throws (issue #35)', () => {
  it('settles on refused, not offline, because the outbox is read before deciding', async () => {
    const replica = await replicaWithNote('refusal-then-throw', 'words\n');
    await replica.transaction(async (tx) => {
      await tx.putOutbox({
        seq: 1,
        op: { mutation_id: 1, kind: 'note.create', path: 'Inbox/stuck.md', content: 'too big' },
        status: 'failed',
        conflict: { base_hash: '', head_hash: '', head_deleted: false, reason: 'too_large' },
        createdAt: 1,
      });
    });
    const session = new InkSession();
    const inner = session as unknown as SessionInternals;
    inner.replica = replica;
    session.syncDot = 'syncing';
    // The pass failed with a network error after the refusal had already been stored.
    await inner.handleSyncFailure(new TypeError('Failed to fetch'), inner.passSeq);
    expect(session.syncDot).toBe('failed');
    expect(session.syncRetryable).toBe(false);
    expect(session.syncReason).toMatch(/refused by the server/);
  });

  it('does not let a stale settle overwrite a newer pass', async () => {
    const replica = await replicaWithNote('stale-settle', 'words\n');
    await replica.transaction(async (tx) => {
      await tx.putOutbox({
        seq: 1,
        op: { mutation_id: 1, kind: 'note.create', path: 'Inbox/stuck.md', content: 'too big' },
        status: 'failed',
        conflict: { base_hash: '', head_hash: '', head_deleted: false, reason: 'too_large' },
        createdAt: 1,
      });
    });
    const session = new InkSession();
    const inner = session as unknown as SessionInternals;
    inner.replica = replica;
    session.syncDot = 'syncing';
    const staleToken = inner.passSeq;
    inner.passSeq++; // a newer pass started
    await inner.handleSyncFailure(new TypeError('Failed to fetch'), staleToken);
    expect(session.syncDot).toBe('syncing');
  });
});

describe('going back (D89)', () => {
  it('happy: returns through screens and settings pages', () => {
    const session = new InkSession();
    session.visit(session.place());
    session.go('prefs');
    session.visit(session.place());
    session.prefsPage = 'sync';
    session.visit(session.place());
    expect(session.goBack()).toBe(true);
    expect([session.screen, session.prefsPage]).toEqual(['prefs', 'root']);
    expect(session.goBack()).toBe(true);
    expect(session.screen).toBe('note');
  });

  it('bad: will not return to a note that is gone', () => {
    const session = new InkSession();
    session.currentPath = 'Notes/gone.md';
    session.visit(session.place());
    session.go('search');
    session.visit(session.place());
    expect(session.goBack()).toBe(false);
  });

  it('sad: has nowhere to go on a cold start', () => {
    const session = new InkSession();
    session.visit(session.place());
    expect(session.goBack()).toBe(false);
  });
});
