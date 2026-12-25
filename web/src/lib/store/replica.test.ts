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

  async contentsBatch(hashes: string[]) {
    return {
      contents: hashes
        .filter((h) => this.contents.has(h))
        .map((hash) => ({ hash, content: this.contents.get(hash) ?? '' })),
      missing: hashes.filter((h) => !this.contents.has(h)),
    };
  }

  async blob(): Promise<Blob> {
    throw new Error('no blobs in this fixture');
  }

  async putBlob(): Promise<void> {
    throw new Error('no blobs in this fixture');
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
        hasBody: true,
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

/** Opens a database at the version-1 shape (before S8a added blobs), the way an existing install has it. */
function openV1(name: string, factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('notes', { keyPath: 'path' });
      db.createObjectStore('outbox', { keyPath: 'seq' });
      db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

describe('the replica migration (G10)', () => {
  it('happy: a version-1 install keeps its notes, outbox and meta and gains blobs', async () => {
    const name = 'ink-migrate-' + Math.random().toString(36).slice(2);
    const factory = new IDBFactory();
    const old = await openV1(name, factory);
    await new Promise<void>((resolve, reject) => {
      const tx = old.transaction(['notes', 'outbox', 'meta'], 'readwrite');
      tx.objectStore('notes').put({
        path: 'Notes/kept.md',
        hash: sha256Hex('kept words'),
        content: 'kept words',
        updatedAt: 42,
        deleted: false,
      });
      tx.objectStore('outbox').put({
        seq: 1,
        op: { mutation_id: 1, kind: 'note.create', path: 'Notes/kept.md' },
        status: 'pending',
      });
      tx.objectStore('meta').put({
        key: 'meta',
        value: {
          deviceId: 'device-a',
          deviceName: 'Laptop',
          lastMutationId: 1,
          cursor: 3,
          epoch: 'e1',
        },
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    old.close();

    const replica = await IdbReplica.open(name, factory);
    const notes = await replica.read((tx) => tx.allNotes());
    expect(notes.map((n) => n.path)).toEqual(['Notes/kept.md']);
    expect(notes[0].content).toBe('kept words');
    const outbox = await replica.read((tx) => tx.outbox());
    expect(outbox).toHaveLength(1);
    expect(outbox[0].status).toBe('pending');
    expect((await replica.read((tx) => tx.getMeta()))?.cursor).toBe(3);
    await replica.putBlob('hash-a', new Blob(['bytes'], { type: 'image/png' }));
    const blob = await replica.getBlob('hash-a');
    expect(await blob?.text()).toBe('bytes');
    replica.close();
  });

  it('bad: opening the same database again does not re-run the upgrade or lose data', async () => {
    const name = 'ink-migrate-' + Math.random().toString(36).slice(2);
    const factory = new IDBFactory();
    const first = await IdbReplica.open(name, factory);
    await first.putBlob('hash-b', new Blob(['one']));
    first.close();
    const second = await IdbReplica.open(name, factory);
    expect(await (await second.getBlob('hash-b'))?.text()).toBe('one');
    second.close();
  });

  it('sad: a blob that was never stored reads back as undefined, never a broken record', async () => {
    const replica = await freshReplica();
    expect(await replica.getBlob('never-stored')).toBeUndefined();
  });

  it('stores attachment bytes as an ArrayBuffer record and reads a legacy stored Blob back (S3c)', async () => {
    const name = 'ink-blob-rec-' + Math.random().toString(36).slice(2);
    const factory = new IDBFactory();
    const replica = await IdbReplica.open(name, factory);
    await replica.putBlob('hash-c', new Blob(['bytes'], { type: 'audio/mp4' }));
    // WebKit cannot put a Blob object into an object store, so the raw record is bytes + type.
    const db = (replica as unknown as { db: IDBDatabase }).db;
    const raw = await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction('blobs', 'readonly').objectStore('blobs').get('hash-c');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(raw instanceof Blob).toBe(false);
    expect(raw).toMatchObject({ type: 'audio/mp4' });
    expect((raw as { bytes: ArrayBuffer }).bytes.byteLength).toBe(5);
    // A v2/v3 install stored the Blob itself; getBlob still hands back a Blob.
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('blobs', 'readwrite');
      tx.objectStore('blobs').put(new Blob(['old'], { type: 'image/png' }), 'legacy');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    const legacy = await replica.getBlob('legacy');
    expect(await legacy?.text()).toBe('old');
    expect(legacy?.type).toBe('image/png');
    replica.close();
  });
});

describe('replica version 3 (S8b, D79)', () => {
  it('upgrades a version-2 database keeping its notes, outbox, meta and blobs', async () => {
    const factory = new IDBFactory();
    const name = 'ink-v2-' + Math.random().toString(36).slice(2);
    // A v2 install: notes, outbox, meta and blobs, no attachments store.
    await new Promise<void>((resolve, reject) => {
      const req = factory.open(name, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('notes', { keyPath: 'path' });
        db.createObjectStore('outbox', { keyPath: 'seq' });
        db.createObjectStore('meta', { keyPath: 'key' });
        db.createObjectStore('blobs');
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['notes', 'meta', 'blobs'], 'readwrite');
        tx.objectStore('notes').put({
          path: 'kept.md',
          hash: 'h1',
          content: 'the old words',
          updatedAt: 5,
          deleted: false,
        });
        tx.objectStore('meta').put({
          key: 'meta',
          value: {
            deviceId: 'dev-1',
            deviceName: 'Phone',
            lastMutationId: 3,
            cursor: 9,
            epoch: 'e',
          },
        });
        tx.objectStore('blobs').put(new Blob(['png'], { type: 'image/png' }), 'bh');
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    const replica = await IdbReplica.open(name, factory);
    const kept = await replica.read((tx) => tx.getNote('kept.md'));
    expect(kept?.content).toBe('the old words');
    const meta = await replica.read((tx) => tx.getMeta());
    expect(meta?.cursor).toBe(9);
    const blob = await replica.getBlob('bh');
    expect(blob?.size).toBe(3);

    // The new store is there and usable inside the same atomic transactions.
    await replica.transaction(async (tx) => {
      await tx.putAttachment({
        path: 'attachments/pic.png',
        hash: 'bh',
        size: 3,
        mediaType: 'image/png',
        updatedAt: 10,
        deleted: false,
      });
    });
    const rows = await replica.allAttachments();
    expect(rows.map((r) => r.path)).toEqual(['attachments/pic.png']);
    replica.close();
  });
});

describe('replica version 4 (S5, D89)', () => {
  it('upgrades a version-3 database keeping its notes, attachments and links store', async () => {
    const factory = new IDBFactory();
    const name = 'ink-v3-' + Math.random().toString(36).slice(2);
    await new Promise<void>((resolve, reject) => {
      const req = factory.open(name, 3);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('notes', { keyPath: 'path' });
        db.createObjectStore('outbox', { keyPath: 'seq' });
        db.createObjectStore('meta', { keyPath: 'key' });
        db.createObjectStore('blobs');
        db.createObjectStore('attachments', { keyPath: 'path' });
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['notes', 'attachments'], 'readwrite');
        tx.objectStore('notes').put({
          path: 'kept.md',
          hash: 'h1',
          content: 'kept',
          updatedAt: 5,
          deleted: false,
          hasBody: true,
        });
        tx.objectStore('attachments').put({
          path: 'attachments/pic.png',
          hash: 'bh',
          size: 3,
          updatedAt: 7,
          deleted: false,
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    const replica = await IdbReplica.open(name, factory);
    expect((await replica.read((tx) => tx.getNote('kept.md')))?.content).toBe('kept');
    expect((await replica.allAttachments())[0]?.path).toBe('attachments/pic.png');
    await replica.transaction(async (tx) => {
      await tx.putLinkIndex({
        path: 'kept.md',
        aliases: ['Calm'],
        links: [{ dst_raw: 'Other', kind: 'wikilink' }],
      });
    });
    const row = await replica.read((tx) => tx.getLinkIndex('kept.md'));
    expect(row?.aliases).toEqual(['Calm']);
    expect((await replica.read((tx) => tx.allLinkIndex())).map((r) => r.path)).toEqual(['kept.md']);
    replica.close();
  });
});
