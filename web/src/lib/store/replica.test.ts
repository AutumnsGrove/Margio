import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';

import { SyncClient } from '../sync/client';
import type {
  PushRequest,
  PushResponse,
  SinceResponse,
  SnapshotResponse,
  Transport,
} from '../sync/types';
import { hashContent, sha256Hex } from './hash';
import { IdbReplica, newDeviceId } from './replica';

async function freshReplica(): Promise<IdbReplica> {
  return IdbReplica.open('ink-test-' + Math.random().toString(36).slice(2), new IDBFactory());
}

/** A transport that accepts everything and keeps one log, enough to prove the replica commits atomically. */
class TinyServer implements Transport {
  ops: {
    seq: number;
    ts: number;
    device: string;
    path: string;
    kind: 'create' | 'update';
    head_hash: string;
    deleted: boolean;
  }[] = [];
  epoch = 'epoch-1';
  contents = new Map<string, string>();
  async push(req: PushRequest): Promise<PushResponse> {
    const results = req.ops.map((op) => {
      this.contents.set(sha256Hex(op.content ?? ''), op.content ?? '');
      const seq = this.ops.length + 1;
      this.ops.push({
        seq,
        ts: seq,
        device: req.device.id,
        path: op.path,
        kind: op.kind === 'note.create' ? 'create' : 'update',
        head_hash: sha256Hex(op.content ?? ''),
        deleted: false,
      });
      return { mutation_id: op.mutation_id, result: 'ok' as const, seq };
    });
    return { epoch: this.epoch, results };
  }
  async since(after: number): Promise<SinceResponse> {
    return {
      epoch: this.epoch,
      head_seq: this.ops.length,
      ops: this.ops.filter((o) => o.seq > after),
      more: false,
    };
  }
  async snapshot(): Promise<SnapshotResponse> {
    return { epoch: this.epoch, head_seq: this.ops.length, files: [] };
  }
  async content(hash: string): Promise<string> {
    return this.contents.get(hash) ?? '';
  }
}

describe('sha256Hex', () => {
  it('matches the Go core: sha256 hex of the UTF-8 bytes', async () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(await hashContent('hello')).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    );
    expect(sha256Hex('café')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('IdbReplica with the sync client', () => {
  it('writes a note and its outbox entry in one atomic transaction', async () => {
    const replica = await freshReplica();
    const client = new SyncClient(replica, new TinyServer(), hashContent, { now: () => 1000 });
    await client.init('device-a', 'Laptop');
    await client.create('Notes/hello.md', 'hello');
    const notes = await replica.read((tx) => tx.allNotes());
    const outbox = await replica.read((tx) => tx.outbox());
    expect(notes).toEqual([
      {
        path: 'Notes/hello.md',
        hash: sha256Hex('hello'),
        content: 'hello',
        updatedAt: 1000,
        deleted: false,
      },
    ]);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].op).toMatchObject({
      mutation_id: 1,
      kind: 'note.create',
      path: 'Notes/hello.md',
    });
  });

  it('rolls back the note when the transaction throws after writing it', async () => {
    const replica = await freshReplica();
    await replica.transaction(async (tx) => {
      await tx.putNote({
        path: 'a.md',
        hash: 'h',
        content: 'x',
        updatedAt: 1,
        deleted: false,
      });
      await tx.putOutbox({
        seq: 1,
        op: { mutation_id: 1, kind: 'note.create', path: 'a.md' },
        status: 'pending',
      });
    });
    await expect(
      replica.transaction(async (tx) => {
        await tx.putNote({ path: 'b.md', hash: 'h', content: 'y', updatedAt: 2, deleted: false });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const notes = await replica.read((tx) => tx.allNotes());
    expect(notes.map((n) => n.path)).toEqual(['a.md']);
  });

  it('syncs a local note through push, then pulls and applies an update from the server', async () => {
    const replica = await freshReplica();
    const server = new TinyServer();
    const client = new SyncClient(replica, server, hashContent, { now: () => 500 });
    await client.init('device-a', 'Laptop');
    await client.create('hello.md', 'hello');
    // First sync: adopt the epoch and push the pending create.
    await client.sync();
    expect(await replica.read((tx) => tx.outbox())).toHaveLength(0);
    expect(server.ops).toHaveLength(1);
    // A second device writes a new version; this device pulls it.
    server.contents.set(sha256Hex('hello again'), 'hello again');
    server.ops.push({
      seq: 2,
      ts: 10,
      device: 'device-b',
      path: 'hello.md',
      kind: 'update',
      head_hash: sha256Hex('hello again'),
      deleted: false,
    });
    await client.sync();
    const note = await replica.read((tx) => tx.getNote('hello.md'));
    expect(note?.content).toBe('hello again');
    expect(note?.hash).toBe(sha256Hex('hello again'));
  });

  it('keeps the outbox ordered by seq across entries', async () => {
    const replica = await freshReplica();
    const client = new SyncClient(replica, new TinyServer(), hashContent, { now: () => 1 });
    await client.init('device-a', 'Laptop');
    await client.create('a.md', 'one');
    await client.update('a.md', 'two');
    await client.update('a.md', 'three');
    const outbox = await replica.read((tx) => tx.outbox());
    expect(outbox.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(outbox.map((e) => e.op.mutation_id)).toEqual([1, 2, 3]);
  });

  it('mints a distinct v4 device id each time', () => {
    const a = newDeviceId();
    const b = newDeviceId();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
