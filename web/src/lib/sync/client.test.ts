import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { SyncClient } from './client';
import { SyncError } from './types';
import type {
  AttachmentRecord,
  LogEntry,
  Meta,
  NoteRecord,
  Op,
  OpResult,
  OutboxEntry,
  PushRequest,
  PushResponse,
  Replica,
  ReplicaTx,
  SinceResponse,
  SnapshotResponse,
  BatchContentsResponse,
  Transport,
} from './types';

const hashHex = async (text: string): Promise<string> =>
  createHash('sha256').update(text).digest('hex');

// --- an in-memory replica with the same transaction rule as IndexedDB: all or nothing ----------------

class MemReplica implements Replica {
  notes = new Map<string, NoteRecord>();
  entries = new Map<number, OutboxEntry>();
  blobs = new Map<string, Blob>();
  attachments = new Map<string, AttachmentRecord>();
  links = new Map<string, import('./types').LinkIndexRecord>();
  meta: Meta | undefined;
  /** Test hook: throw when this many writes have happened inside one transaction (a crash mid-write). */
  crashAfterWrite: number | undefined;
  private writes = 0;
  private seq = 1;

  private tx(): ReplicaTx {
    return {
      getMeta: async () => (this.meta ? structuredClone(this.meta) : undefined),
      putMeta: async (m) => {
        this.meta = structuredClone(m);
      },
      getNote: async (p) => {
        const n = this.notes.get(p);
        return n ? structuredClone(n) : undefined;
      },
      putNote: async (n) => {
        this.bump();
        this.notes.set(n.path, structuredClone(n));
      },
      allNotes: async () => [...this.notes.values()].map((n) => structuredClone(n)),
      outbox: async () =>
        [...this.entries.values()].sort((a, b) => a.seq - b.seq).map((e) => structuredClone(e)),
      putOutbox: async (e) => {
        this.bump();
        this.entries.set(e.seq, structuredClone(e));
        this.seq = Math.max(this.seq, e.seq + 1);
      },
      deleteOutbox: async (seq) => {
        this.entries.delete(seq);
      },
      getBlob: async (hash) => this.blobs.get(hash),
      putBlob: async (hash, bytes, type) => {
        this.bump();
        this.blobs.set(hash, new Blob([bytes], { type }));
      },
      getAttachment: async (path) => this.attachments.get(path),
      putAttachment: async (rec) => {
        this.bump();
        this.attachments.set(rec.path, structuredClone(rec));
      },
      allAttachments: async () => [...this.attachments.values()].map((a) => structuredClone(a)),
      getLinkIndex: async (p) => {
        const r = this.links.get(p);
        return r ? structuredClone(r) : undefined;
      },
      putLinkIndex: async (rec) => {
        this.links.set(rec.path, structuredClone(rec));
      },
      deleteLinkIndex: async (p) => {
        this.links.delete(p);
      },
      allLinkIndex: async () => [...this.links.values()].map((r) => structuredClone(r)),
    };
  }

  private bump(): void {
    this.writes++;
    if (this.crashAfterWrite !== undefined && this.writes === this.crashAfterWrite) {
      throw new Error('simulated crash mid-transaction');
    }
  }

  async read<T>(fn: (tx: ReplicaTx) => Promise<T>): Promise<T> {
    return fn(this.tx());
  }

  async transaction<T>(fn: (tx: ReplicaTx) => Promise<T>): Promise<T> {
    const saved = {
      notes: structuredClone(this.notes),
      entries: structuredClone(this.entries),
      blobs: new Map(this.blobs),
      attachments: structuredClone(this.attachments),
      links: structuredClone(this.links),
      meta: structuredClone(this.meta),
      seq: this.seq,
    };
    this.writes = 0;
    try {
      return await fn(this.tx());
    } catch (err) {
      this.notes = saved.notes;
      this.entries = saved.entries;
      this.blobs = saved.blobs;
      this.attachments = saved.attachments;
      this.links = saved.links;
      this.meta = saved.meta;
      this.seq = saved.seq;
      throw err;
    }
  }

  outbox(): OutboxEntry[] {
    return [...this.entries.values()].sort((a, b) => a.seq - b.seq);
  }

  note(path: string): NoteRecord | undefined {
    return this.notes.get(path);
  }
}

// --- a fake server that mirrors the Go core's push/since/snapshot/content contract --------------------

interface FakeFile {
  hash: string;
  content: string;
  deleted: boolean;
  updatedAt: number;
}

class FakeServer implements Transport {
  files = new Map<string, FakeFile>();
  contents = new Map<string, string>();
  ledger = new Map<string, OpResult>();
  counters = new Map<string, number>();
  log: LogEntry[] = [];
  versions: { path: string; hash: string; device: string; kind: string }[] = [];
  ts = 0;
  loseNextPushResponse = false;
  /** Test hook: the epoch changes right after the next since() answer (a server swapped mid-sync). */
  rotateEpochAfterNextSince: string | undefined;

  constructor(epoch = 'epoch-1') {
    this.epoch = epoch;
  }

  epoch: string;

  clone(): FakeServer {
    const c = new FakeServer(this.epoch);
    c.files = new Map([...this.files].map(([k, v]) => [k, { ...v }]));
    c.contents = new Map(this.contents);
    c.ledger = new Map([...this.ledger].map(([k, v]) => [k, { ...v }]));
    c.counters = new Map(this.counters);
    c.log = this.log.map((e) => ({ ...e }));
    c.versions = this.versions.map((v) => ({ ...v }));
    c.ts = this.ts;
    return c;
  }

  private tick(): number {
    return ++this.ts;
  }

  async push(req: PushRequest): Promise<PushResponse> {
    const resp = this.applyPush(req);
    if (this.loseNextPushResponse) {
      this.loseNextPushResponse = false;
      throw new Error('network: the response was lost');
    }
    return resp;
  }

  private applyPush(req: PushRequest): PushResponse {
    const dev = req.device.id;
    let expected = (this.counters.get(dev) ?? 0) + 1;
    // A gap refuses the whole batch: check before applying anything.
    for (const op of req.ops) {
      const stored = this.ledger.get(`${dev}:${op.mutation_id}`);
      if (stored) {
        if (stored.result !== 'blocked') continue;
        continue; // a blocked id is re-evaluated in place, counter unchanged
      }
      if (op.mutation_id !== expected) {
        throw new SyncError('gap', `got mutation ${op.mutation_id}, want ${expected}`);
      }
      expected = op.mutation_id + 1;
    }

    expected = (this.counters.get(dev) ?? 0) + 1;
    const blocked = new Set<string>();
    const results: OpResult[] = [];
    for (const op of req.ops) {
      const key = `${dev}:${op.mutation_id}`;
      const stored = this.ledger.get(key);
      if (stored && stored.result !== 'blocked') {
        results.push(stored);
        if (stored.result !== 'ok') blocked.add(stored.path ?? op.path);
        continue;
      }
      const replay = stored !== undefined;
      const res: OpResult = blocked.has(op.path)
        ? { mutation_id: op.mutation_id, result: 'blocked', path: op.path }
        : this.applyOp(op, dev);
      if (res.result !== 'ok' && res.result !== 'blocked') blocked.add(op.path);
      this.ledger.set(key, res);
      this.counters.set(dev, Math.max(this.counters.get(dev) ?? 0, op.mutation_id));
      if (!replay) expected = op.mutation_id + 1;
      results.push(res);
    }
    return { epoch: this.epoch, results };
  }

  private applyOp(op: Op, dev: string): OpResult {
    const base = { mutation_id: op.mutation_id, path: op.path, base_hash: op.base_hash };
    const cur = this.files.get(op.path);
    switch (op.kind) {
      case 'note.create': {
        if (cur && !cur.deleted) {
          return {
            ...base,
            result: 'conflict',
            reason: 'exists',
            head_hash: cur.hash,
            head_deleted: false,
          };
        }
        return this.accept(op, op.content ?? '', 'create', dev);
      }
      case 'note.update': {
        if (!cur || cur.deleted) {
          return {
            ...base,
            result: 'conflict',
            reason: 'deleted',
            head_hash: cur?.hash ?? '',
            head_deleted: true,
          };
        }
        if (!op.base_hash || cur.hash !== op.base_hash) {
          return {
            ...base,
            result: 'conflict',
            reason: 'stale',
            head_hash: cur.hash,
            head_deleted: false,
          };
        }
        return this.accept(op, op.content ?? '', 'update', dev);
      }
      case 'note.append': {
        if (!cur || cur.deleted) {
          if (!op.create_if_absent) return { ...base, result: 'not_found', reason: 'missing' };
          return this.accept(op, op.content ?? '', 'create', dev);
        }
        return this.accept(op, cur.content + (op.content ?? ''), 'update', dev);
      }
      case 'note.delete': {
        if (!cur || cur.deleted) {
          return {
            ...base,
            result: 'conflict',
            reason: 'deleted',
            head_hash: cur?.hash ?? '',
            head_deleted: true,
          };
        }
        if (!op.base_hash || cur.hash !== op.base_hash) {
          return {
            ...base,
            result: 'conflict',
            reason: 'stale',
            head_hash: cur.hash,
            head_deleted: false,
          };
        }
        const ts = this.tick();
        cur.deleted = true;
        cur.updatedAt = ts;
        this.versions.push({ path: op.path, hash: cur.hash, device: dev, kind: 'delete' });
        const seq = this.appendLog({
          ts,
          device: dev,
          path: op.path,
          kind: 'delete',
          deleted: true,
        });
        return { ...base, result: 'ok', seq, head_hash: cur.hash };
      }
      case 'note.move': {
        const to = this.files.get(op.to_path ?? '');
        if (!cur || cur.deleted) {
          return { ...base, result: 'conflict', reason: 'deleted', head_deleted: true };
        }
        if (cur.hash !== op.base_hash) {
          return { ...base, result: 'conflict', reason: 'stale', head_hash: cur.hash };
        }
        if (to)
          return {
            ...base,
            result: 'conflict',
            reason: 'exists',
            head_hash: to.hash,
            path: op.to_path,
          };
        const ts = this.tick();
        this.files.set(op.to_path ?? '', {
          hash: cur.hash,
          content: cur.content,
          deleted: false,
          updatedAt: ts,
        });
        cur.deleted = true;
        cur.updatedAt = ts;
        const seq = this.appendLog({
          ts,
          device: dev,
          path: op.to_path ?? '',
          from_path: op.path,
          kind: 'move',
          head_hash: cur.hash,
        });
        return { ...base, result: 'ok', seq, head_hash: cur.hash, to_path: op.to_path };
      }
      case 'blob.put': {
        if (!op.hash || !this.uploaded.has(op.hash)) {
          return { ...base, result: 'invalid', reason: 'bytes' };
        }
        const seq = this.appendLog({
          ts: this.tick(),
          device: dev,
          path: op.path,
          kind: 'blob',
          head_hash: op.hash,
        });
        return { ...base, result: 'ok', seq, head_hash: op.hash };
      }
      default:
        return { ...base, result: 'invalid', reason: 'kind' };
    }
  }

  private accept(op: Op, content: string, kind: 'create' | 'update', dev: string): OpResult {
    const hash = createHash('sha256').update(content).digest('hex');
    const ts = this.tick();
    this.contents.set(hash, content);
    this.files.set(op.path, { hash, content, deleted: false, updatedAt: ts });
    this.versions.push({ path: op.path, hash, device: dev, kind });
    const seq = this.appendLog({ ts, device: dev, path: op.path, kind, head_hash: hash });
    return { mutation_id: op.mutation_id, result: 'ok', seq, head_hash: hash, path: op.path };
  }

  private appendLog(entry: Omit<LogEntry, 'seq'>): number {
    const seq = this.log.length === 0 ? 1 : this.log[this.log.length - 1].seq + 1;
    this.log.push({ ...entry, seq });
    return seq;
  }

  async since(after: number, limit = 200): Promise<SinceResponse> {
    const rest = this.log.filter((e) => e.seq > after);
    const ops = rest.slice(0, limit);
    const response: SinceResponse = {
      epoch: this.epoch,
      head_seq: this.log.length === 0 ? 0 : this.log[this.log.length - 1].seq,
      ops,
      more: rest.length > limit,
    };
    if (this.rotateEpochAfterNextSince) {
      this.epoch = this.rotateEpochAfterNextSince;
      this.rotateEpochAfterNextSince = undefined;
    }
    return response;
  }

  async snapshot(deviceId: string): Promise<SnapshotResponse> {
    const files = [...this.files.entries()]
      .filter(([, f]) => !f.deleted)
      .map(([path, f]) => ({
        path,
        kind: 'note' as const,
        head_hash: f.hash,
        size: f.content.length,
        updated_at: f.updatedAt,
        deleted: false,
      }));
    return {
      epoch: this.epoch,
      head_seq: this.log.length === 0 ? 0 : this.log[this.log.length - 1].seq,
      files,
      next_mutation_id: (this.counters.get(deviceId) ?? 0) + 1,
    };
  }

  async content(hash: string): Promise<string> {
    const body = this.contents.get(hash);
    if (body === undefined) throw new SyncError('not_found', hash);
    return body;
  }

  blobBatchCalls = 0;
  blobs = new Map<string, Blob>();
  uploaded = new Set<string>();

  batchCalls: string[][] = [];
  blobGets = 0;

  async contentsBatch(hashes: string[]): Promise<BatchContentsResponse> {
    this.blobBatchCalls++;
    this.batchCalls.push([...hashes]);
    const contents: { hash: string; content: string }[] = [];
    const missing: string[] = [];
    for (const hash of hashes) {
      const body = this.contents.get(hash);
      if (body === undefined) missing.push(hash);
      else contents.push({ hash, content: body });
    }
    return { contents, missing };
  }

  async blob(hash: string): Promise<Blob> {
    this.blobGets++;
    const b = this.blobs.get(hash);
    if (!b) throw new SyncError('not_found', hash);
    return b;
  }

  async putBlob(hash: string, bytes: Blob): Promise<void> {
    this.blobs.set(hash, bytes);
    this.uploaded.add(hash);
  }

  live(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [path, f] of this.files) if (!f.deleted) out[path] = f.content;
    return out;
  }
}

function makeClient(id: string, server: Transport, replica = new MemReplica()) {
  const client = new SyncClient(replica, server, hashHex);
  const ready = client.init(id, `Device ${id}`);
  return { client, replica, ready };
}

// --- the scenarios -------------------------------------------------------------------------------------

describe('the sync client', () => {
  it('writes the note and its outbox entry in one transaction (scenario 3, client half)', async () => {
    const server = new FakeServer();
    const { client, replica, ready } = makeClient('dev-a', server);
    await ready;

    replica.crashAfterWrite = 2; // the outbox write fails after the note was written
    await expect(client.create('ideas.md', 'hello\n')).rejects.toThrow('simulated crash');
    expect(replica.note('ideas.md')).toBeUndefined();
    expect(replica.outbox()).toHaveLength(0);
    expect(replica.meta?.lastMutationId).toBe(0);

    replica.crashAfterWrite = undefined;
    await client.create('ideas.md', 'hello\n');
    expect(replica.note('ideas.md')?.content).toBe('hello\n');
    expect(replica.outbox()).toHaveLength(1);
    expect(replica.outbox()[0].op.mutation_id).toBe(1);
  });

  it('scenario 1: two devices edit offline, the conflict carries base and head, keep mine keeps both', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('ideas.md', 'the first line\n');
    await a.client.sync();
    await b.client.sync();
    expect(b.replica.note('ideas.md')?.content).toBe('the first line\n');

    // Both edit offline from the same base; A reconnects first.
    await a.client.update('ideas.md', "A's edit\n");
    await b.client.update('ideas.md', "B's edit\n");
    await a.client.sync();
    const reportB = await b.client.sync();
    expect(reportB.conflicts).toBe(1);

    const conflict = b.replica.outbox()[0];
    expect(conflict.status).toBe('conflict');
    expect(conflict.conflict).toMatchObject({ head_deleted: false, reason: 'stale' });
    expect(conflict.conflict?.base_hash).toBe(await hashHex('the first line\n'));
    expect(conflict.conflict?.head_hash).toBe(await hashHex("A's edit\n"));
    // The conflicted op is the only thing in the outbox, and its words are intact.
    expect(conflict.op.content).toBe("B's edit\n");

    // Keep mine: a NEW outbox entry at the tail with a new mutation id, based on the current head.
    await b.client.resolve(conflict.seq, { choice: 'mine', content: "B's edit\n" });
    const tail = b.replica.outbox()[0];
    expect(tail.op.mutation_id).toBeGreaterThan(conflict.op.mutation_id);
    expect(tail.op.base_hash).toBe(conflict.conflict?.head_hash);
    await b.client.sync();
    expect(b.replica.outbox()).toHaveLength(0);

    // The server kept both versions: create, A's edit, B's edit.
    expect(server.versions.filter((v) => v.path === 'ideas.md').map((v) => v.kind)).toEqual([
      'create',
      'update',
      'update',
    ]);
    expect(server.contents.get(await hashHex("A's edit\n"))).toBe("A's edit\n");
    expect(server.live()['ideas.md']).toBe("B's edit\n");
    await a.client.sync();
    expect(a.replica.note('ideas.md')?.content).toBe("B's edit\n");
  });

  it('scenario 2: a lost response is retried under the same id and applies exactly once', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    await a.ready;
    await a.client.sync();

    await a.client.create('ideas.md', 'one\n');
    server.loseNextPushResponse = true;
    await expect(a.client.sync()).rejects.toThrow('response was lost');
    // The op is still pending with the same mutation id.
    expect(a.replica.outbox()).toHaveLength(1);
    expect(a.replica.outbox()[0].op.mutation_id).toBe(1);

    await a.client.sync();
    expect(a.replica.outbox()).toHaveLength(0);
    expect(server.versions).toHaveLength(1);
    expect(server.log).toHaveLength(1);
  });

  it('scenario 4: a delete vs an edit is a deleted conflict, never a silent resurrection', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('note.md', 'original\n');
    await a.client.sync();
    await b.client.sync();

    await a.client.remove('note.md');
    await a.client.sync();
    expect(server.live()['note.md']).toBeUndefined();

    await b.client.update('note.md', "b's unsaved words\n");
    const report = await b.client.sync();
    expect(report.conflicts).toBe(1);
    const conflict = b.replica.outbox()[0];
    expect(conflict.conflict?.head_deleted).toBe(true);
    // Nothing came back to life on the server, and B's words are still in the outbox.
    expect(server.live()['note.md']).toBeUndefined();
    expect(conflict.op.content).toBe("b's unsaved words\n");

    // Keep as a new note: a create on the tombstoned path, and B's words survive.
    await b.client.resolve(conflict.seq, { choice: 'new-note', content: "b's unsaved words\n" });
    await b.client.sync();
    expect(server.live()['note.md']).toBe("b's unsaved words\n");
    await a.client.sync();
    expect(a.replica.note('note.md')?.content).toBe("b's unsaved words\n");
  });

  it('G5: two devices capture into the same daily note offline and both succeed', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;
    const path = 'Journal/2026/2026-12-20.md';

    await a.client.append(path, '- 08:01 coffee\n', true);
    await b.client.append(path, '- 09:14 a thought\n', true);
    a.client.sync();
    // B's push must wait for A's to be on the server for this deterministic assertion.
    await a.client.sync();
    const report = await b.client.sync();
    expect(report.conflicts).toBe(0);

    // Both appends are in the note, and nothing conflicted: the two orders are both correct.
    const body = server.live()[path];
    expect(body).toContain('- 08:01 coffee\n');
    expect(body).toContain('- 09:14 a thought\n');
    expect(server.versions.filter((v) => v.path === path)).toHaveLength(2);
  });

  it('G11: a conflict on one note does not stop another note from syncing', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('one.md', 'v1\n');
    await a.client.create('two.md', 't1\n');
    await a.client.sync();
    await b.client.sync();

    // A changes one.md; B edits both notes offline.
    await a.client.update('one.md', 'v2 from a\n');
    await a.client.sync();
    await b.client.update('two.md', 't2 from b\n');
    await b.client.update('one.md', 'v2 from b\n');
    // Also queue a second op on the blocked path behind the conflict.
    await b.client.append('one.md', 'more from b\n');

    const report = await b.client.sync();
    expect(report.conflicts).toBe(1);
    const outbox = b.replica.outbox();
    const conflicted = outbox.find((e) => e.status === 'conflict');
    expect(conflicted?.op.path).toBe('one.md');
    // The other path went through; the ops behind the conflict wait as pending.
    expect(server.live()['two.md']).toBe('t2 from b\n');
    const waiting = outbox.filter((e) => e.status === 'pending');
    expect(waiting.map((e) => e.op.kind)).toContain('note.append');
    expect(waiting.every((e) => e.op.path === 'one.md')).toBe(true);
  });

  it('G12: a restored server makes the device diff and re-push instead of wiping', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('a.md', 'v1\n');
    await a.client.create('b.md', 'b1\n');
    await a.client.sync();
    await b.client.sync();
    const backup = server.clone(); // the backup, taken before the next two edits

    await a.client.update('a.md', 'v2\n');
    await a.client.create('c.md', 'c1\n');
    await a.client.remove('b.md');
    await a.client.sync();
    expect(server.live()).toEqual({ 'a.md': 'v2\n', 'c.md': 'c1\n' });

    // Restore: the same database (same epoch) from before those edits, so the head_seq is lower than
    // a's cursor. Point a's client at it.
    const restored = backup.clone();
    const a2 = makeClient('dev-a', restored, a.replica);
    await a2.ready;
    const report = await a2.client.sync();
    expect(report.resynced).toBe(true);

    // The re-push put a's newer state back, and nothing was wiped on the device.
    expect(restored.live()).toEqual({ 'a.md': 'v2\n', 'c.md': 'c1\n' });
    expect(a.replica.note('a.md')?.content).toBe('v2\n');
    expect(a.replica.note('c.md')?.content).toBe('c1\n');
    expect(a.replica.note('b.md')?.deleted).toBe(true);

    // b, whose cursor was at the restored head, pulls a's re-pushed ops and converges.
    const b2 = makeClient('dev-b', restored, b.replica);
    await b2.client.sync();
    expect(b.replica.note('a.md')?.content).toBe('v2\n');
    expect(b.replica.note('c.md')?.content).toBe('c1\n');
    expect(b.replica.note('b.md')?.deleted).toBe(true);
  });

  it('a fresh device bootstraps by pulling from cursor 0', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    await a.ready;
    await a.client.create('one.md', '1\n');
    await a.client.create('two.md', '2\n');
    await a.client.update('one.md', '1b\n');
    await a.client.sync();

    const fresh = makeClient('dev-c', server);
    await fresh.ready;
    const report = await fresh.client.sync();
    expect(report.pulled).toBe(3);
    expect(fresh.replica.note('one.md')?.content).toBe('1b\n');
    expect(fresh.replica.note('two.md')?.content).toBe('2\n');
    expect(fresh.replica.meta?.epoch).toBe('epoch-1');
    expect(fresh.replica.meta?.cursor).toBe(3);
  });

  it('resolves a conflict by taking theirs, and by merging', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;
    await a.client.create('ideas.md', 'one\ntwo\nthree\n');
    await a.client.sync();
    await b.client.sync();

    await a.client.update('ideas.md', 'ONE\ntwo\nthree\n');
    await b.client.update('ideas.md', 'one\ntwo\nTHREE\n');
    await a.client.sync();
    await b.client.sync();
    const conflict = b.replica.outbox()[0];
    expect(conflict.conflict?.head_hash).toBe(await hashHex('ONE\ntwo\nthree\n'));

    // Merge: the local replica keeps the merged text and pushes it on the current head.
    await b.client.resolve(conflict.seq, { choice: 'merge', content: 'ONE\ntwo\nTHREE\n' });
    await b.client.sync();
    expect(server.live()['ideas.md']).toBe('ONE\ntwo\nTHREE\n');

    // Now a pulls the merged note, edits it, and b edits from the old base so it conflicts; b takes theirs.
    await a.client.sync();
    await a.client.update('ideas.md', 'ONE\ntwo\nTHREE\nmine\n');
    await a.client.sync();
    await b.client.update('ideas.md', 'ONE\ntwo\nTHREE\nb\n');
    await b.client.sync();
    const conflictB = b.replica.outbox().find((e) => e.status === 'conflict');
    expect(conflictB).toBeDefined();
    await b.client.resolve(conflictB!.seq, { choice: 'theirs' });
    await b.client.sync();
    expect(b.replica.note('ideas.md')?.content).toBe('ONE\ntwo\nTHREE\nmine\n');
    expect(b.replica.outbox()).toHaveLength(0);
  });

  it('discard on a deleted-on-device conflict tombstones the local note, never a ghost', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;
    await a.client.create('note.md', 'base\n');
    await a.client.sync();
    await b.client.sync();

    await a.client.remove('note.md');
    await a.client.sync();
    await b.client.update('note.md', "b's words\n");
    await b.client.sync();
    const conflict = b.replica.outbox()[0];
    expect(conflict.conflict?.head_deleted).toBe(true);

    await b.client.resolve(conflict.seq, { choice: 'discard' });
    expect(b.replica.outbox()).toHaveLength(0);
    expect(b.replica.note('note.md')?.deleted).toBe(true);
    expect(b.replica.note('note.md')?.content).toBe('');

    // No ghost: another sync neither resurrects the note nor raises the same conflict again.
    const report = await b.client.sync();
    expect(report.conflicts).toBe(0);
    expect(server.live()['note.md']).toBeUndefined();
    expect(b.replica.note('note.md')?.deleted).toBe(true);
  });

  it('a move whose source was deleted on another device keeps the moved words as a new note', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;
    await a.client.create('inbox/idea.md', 'the moved words\n');
    await a.client.sync();
    await b.client.sync();

    // A deletes the source while B moves it offline.
    await a.client.remove('inbox/idea.md');
    await a.client.sync();
    await b.client.move('inbox/idea.md', 'notes/idea.md');
    const report = await b.client.sync();
    expect(report.conflicts).toBe(1);
    const conflict = b.replica.outbox()[0];
    expect(conflict.op.kind).toBe('note.move');
    expect(conflict.conflict?.head_deleted).toBe(true);
    // The moved words are at the destination in the replica.
    expect(b.replica.note('notes/idea.md')?.content).toBe('the moved words\n');

    // No content passed: the client itself takes the words from the destination before tombstoning it.
    await b.client.resolve(conflict.seq, { choice: 'new-note' });
    await b.client.sync();
    expect(server.live()['inbox/idea.md']).toBe('the moved words\n');
    expect(b.replica.note('inbox/idea.md')?.content).toBe('the moved words\n');
    // The destination copy is gone, not a duplicate.
    expect(b.replica.note('notes/idea.md')?.deleted).toBe(true);
  });

  it('resolves a delete conflict: delete anyway pushes onto the new head, keep theirs brings it back', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;
    await a.client.create('note.md', 'base\n');
    await a.client.sync();
    await b.client.sync();

    // A edits on the server while B deletes offline: B's delete conflicts against the newer head.
    await a.client.update('note.md', 'edited on a\n');
    await a.client.sync();
    await b.client.remove('note.md');
    const report = await b.client.sync();
    expect(report.conflicts).toBe(1);
    const conflict = b.replica.outbox()[0];
    expect(conflict.op.kind).toBe('note.delete');
    expect(conflict.conflict?.head_deleted).toBe(false);
    expect(server.live()['note.md']).toBe('edited on a\n');

    // Delete anyway: the delete lands on the head the server has now, and history keeps A's version.
    await b.client.resolve(conflict.seq, { choice: 'mine' });
    await b.client.sync();
    expect(server.live()['note.md']).toBeUndefined();
    expect(server.versions.map((v) => v.kind)).toContain('update');

    // Now the other way round: A deletes, B's delete conflicts against a live head and keeps theirs.
    await a.client.sync();
    await a.client.create('note.md', 'again\n');
    await a.client.sync();
    await b.client.sync();
    await a.client.update('note.md', 'a again\n');
    await a.client.sync();
    await b.client.remove('note.md');
    await b.client.sync();
    const second = b.replica.outbox()[0];
    expect(second.conflict?.head_deleted).toBe(false);
    await b.client.resolve(second.seq, { choice: 'theirs' });
    await b.client.sync();
    expect(server.live()['note.md']).toBe('a again\n');
    expect(b.replica.note('note.md')?.content).toBe('a again\n');
  });

  it('resolves a move conflict: a busy destination keeps the note at its source, a stale source moves anyway', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;
    await a.client.create('inbox/idea.md', 'idea\n');
    await a.client.create('notes/idea.md', 'the other idea\n');
    await a.client.sync();
    await b.client.sync();

    // B moves onto a path that is already live on the server: conflict exists, the destination's head.
    await b.client.move('inbox/idea.md', 'notes/idea.md');
    const report = await b.client.sync();
    expect(report.conflicts).toBe(1);
    const busy = b.replica.outbox()[0];
    expect(busy.conflict?.reason).toBe('exists');
    await b.client.resolve(busy.seq, { choice: 'theirs' });
    await b.client.sync();
    expect(server.live()['inbox/idea.md']).toBe('idea\n');
    expect(server.live()['notes/idea.md']).toBe('the other idea\n');
    expect(b.replica.note('inbox/idea.md')?.content).toBe('idea\n');
    expect(b.replica.note('inbox/idea.md')?.deleted).toBe(false);
    // The local copy at the destination is gone (the server's note there is fetched when opened).
    expect(b.replica.note('notes/idea.md')?.deleted).toBe(true);

    // A changes the source while B is offline and B moves it from the old base: stale source, and keep
    // mine moves the newer head.
    await a.client.update('inbox/idea.md', 'idea, improved on a\n');
    await a.client.sync();
    await b.client.move('inbox/idea.md', 'archive/idea.md');
    await b.client.sync();
    const stale = b.replica.outbox()[0];
    expect(stale.conflict?.reason).toBe('stale');
    await b.client.resolve(stale.seq, { choice: 'mine' });
    await b.client.sync();
    expect(server.live()['archive/idea.md']).toBe('idea, improved on a\n');
    expect(server.live()['inbox/idea.md']).toBeUndefined();
  });

  it('keeps a conflicted edit safe from a pull, and keep-mine with no content keeps the device words', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('ideas.md', 'base\n');
    await a.client.sync();
    await b.client.sync();

    await a.client.update('ideas.md', 'A1\n');
    await a.client.sync();
    await b.client.update('ideas.md', "B's edit\n");
    await b.client.sync();
    const conflict = b.replica.outbox().find((e) => e.status === 'conflict');
    expect(conflict).toBeDefined();

    // A keeps editing while B's conflict is unresolved; the next pull must not overwrite B's replica.
    await a.client.update('ideas.md', 'A2\n');
    await a.client.sync();
    await b.client.sync();
    expect(b.replica.note('ideas.md')?.content).toBe("B's edit\n");

    // keep-mine with no explicit content reads the conflicted op's words, not the server's.
    await b.client.resolve(conflict!.seq, { choice: 'mine' });
    await b.client.sync();
    expect(server.live()['ideas.md']).toBe("B's edit\n");
    expect(b.replica.outbox()).toHaveLength(0);
  });

  it('re-pushes pending offline edits once across a restore, with no spurious conflict', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('a.md', 'v1\n');
    await b.client.create('b.md', 'b1\n');
    await a.client.sync();
    await b.client.sync();
    const backup = server.clone(); // head_seq 2, a's counter 1, b's counter 1

    await a.client.update('a.md', 'v2\n');
    await a.client.sync();
    await b.client.sync(); // b pulls a's edit (cursor 3), then works offline

    await b.client.update('b.md', 'b2\n'); // pending, base b1

    const restored = backup.clone();
    const b2 = makeClient('dev-b', restored, b.replica);
    await b2.ready;
    const report = await b2.client.sync();

    expect(report.resynced).toBe(true);
    expect(report.conflicts).toBe(0);
    expect(restored.live()).toEqual({ 'a.md': 'v2\n', 'b.md': 'b2\n' });
    expect(restored.versions.filter((v) => v.path === 'a.md')).toHaveLength(2);
    expect(restored.versions.filter((v) => v.path === 'b.md')).toHaveLength(2);
    expect(b.replica.outbox()).toHaveLength(0);
  });

  it('records a push answered under a new epoch before resyncing', async () => {
    const server = new FakeServer('epoch-1');
    const a = makeClient('dev-a', server);
    await a.ready;
    await a.client.create('one.md', 'one\n');
    await a.client.sync();

    // A pending create whose id the answering server accepts, while the epoch changes after the peek.
    await a.client.create('two.md', 'two\n');
    server.rotateEpochAfterNextSince = 'epoch-2';
    const report = await a.client.sync();

    expect(report.resynced).toBe(true);
    expect(report.conflicts).toBe(0);
    expect(report.pushed).toBe(1);
    expect(server.live()).toEqual({ 'one.md': 'one\n', 'two.md': 'two\n' });
    expect(server.versions.filter((v) => v.path === 'two.md')).toHaveLength(1);
    expect(a.replica.outbox()).toHaveLength(0);
  });

  it('detects a restored server after another device raised the head past the cursor again (D60)', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('a.md', 'v1\n');
    await b.client.create('b.md', 'b1\n');
    await a.client.sync();
    await b.client.sync();
    const backup = server.clone();

    await a.client.update('a.md', 'v2\n');
    await a.client.sync();
    await b.client.sync();

    await b.client.update('b.md', 'b2\n');
    await b.client.sync(); // the old server: head_seq 4, b at seq 4

    // Restore to the backup, then let B reconnect first: B's re-push raises head_seq to 4 again while
    // reusing seq 3 and 4 for different ops than A applied there.
    const restored = backup.clone();
    const b2 = makeClient('dev-b', restored, b.replica);
    await b2.ready;
    await b2.client.sync();
    const a2 = makeClient('dev-a', restored, a.replica);
    await a2.ready;
    const reportA = await a2.client.sync();

    expect(reportA.resynced).toBe(true);
    expect(a.replica.note('a.md')?.content).toBe('v2\n');
    expect(a.replica.note('b.md')?.content).toBe('b2\n');
  });

  it('tombstones the moved-from note even when the destination path is busy', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('src.md', 's1\n');
    await a.client.sync();
    await b.client.sync();

    await b.client.create('dst.md', 'local dst\n'); // pending on the destination
    await a.client.move('src.md', 'dst.md');
    await a.client.sync(); // server: dst.md live (from src), src.md tombstoned

    await b.client.sync(); // push create dst.md -> conflict exists; pull the move
    expect(b.replica.note('dst.md')?.content).toBe('local dst\n'); // own words intact
    expect(b.replica.note('src.md')?.deleted).toBe(true); // the source was tombstoned
  });

  it('refreshes a conflicted entry head from the snapshot across a restore', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;

    await a.client.create('note.md', 'v1\n');
    await a.client.sync();
    await b.client.sync();
    const backup = server.clone(); // head_seq 1, only v1 exists

    await a.client.update('note.md', 'v2\n');
    await a.client.sync();
    await b.client.sync(); // b pulls v2
    await a.client.update('note.md', 'v3\n');
    await a.client.sync();
    await b.client.update('note.md', 'b3\n');
    await b.client.sync(); // conflict, head stored = hash(v3), which the backup does not have
    const conflict = b.replica.outbox().find((e) => e.status === 'conflict');
    expect(conflict?.conflict?.head_hash).toBe(await hashHex('v3\n'));

    // Restore to the backup: v2 does not exist on the restored server at all.
    const restored = backup.clone();
    const b2 = makeClient('dev-b', restored, b.replica);
    await b2.ready;
    const report = await b2.client.sync();
    expect(report.resynced).toBe(true);

    const refreshed = b.replica.outbox().find((e) => e.status === 'conflict');
    expect(refreshed?.conflict?.head_hash).toBe(await hashHex('v1\n'));

    // keep-mine now pushes onto the refreshed head and applies.
    await b2.client.resolve(refreshed!.seq, { choice: 'mine' });
    await b2.client.sync();
    expect(restored.live()['note.md']).toBe('b3\n');
  });

  it('spots a reused seq even when the op kind and hash collide (two deletes)', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const c = makeClient('dev-c', server);
    const d = makeClient('dev-d', server);
    await a.ready;
    await c.ready;
    await d.ready;

    await a.client.create('x.md', 'x\n'); // seq 1
    await c.client.create('z.md', 'z\n'); // seq 2
    await d.client.create('w.md', 'w\n'); // seq 3
    await a.client.sync();
    await c.client.sync();
    await d.client.sync();
    const backup = server.clone(); // head_seq 3

    await c.client.remove('z.md');
    await c.client.sync(); // seq 4: delete z.md

    const b = makeClient('dev-b', server);
    await b.ready;
    await b.client.sync(); // cursor 4; the last entry it applied is delete z.md
    expect(b.replica.meta?.cursor).toBe(4);

    // Restore to the backup; d's pending delete of w.md (id 2 = restored counter + 1) lands on seq 4.
    const restored = backup.clone();
    const d2 = makeClient('dev-d', restored, d.replica);
    await d2.ready;
    await d2.client.remove('w.md');
    await d2.client.sync();
    expect(restored.live()).toEqual({ 'x.md': 'x\n', 'z.md': 'z\n' });

    // b reconnects: head_seq is 4 again, not below b's cursor, and seq 4 is now a different delete.
    const b2 = makeClient('dev-b', restored, b.replica);
    await b2.ready;
    const report = await b2.client.sync();
    expect(report.resynced).toBe(true);
    expect(b.replica.note('w.md')?.deleted).toBe(true);
    expect(b.replica.note('z.md')?.content).toBe('z\n');
  });
});

// --- S8b: medium cache, bodies on demand, attachments, trash fields (D39, D44, D79) --------------------

describe('the phone cache and attachments (S8b)', () => {
  it('medium pulls the whole index with no bodies, then hydrates one note on open', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    await a.ready;
    await a.client.create('one.md', 'first words\n');
    await a.client.create('two.md', 'second words\n');
    await a.client.sync();
    server.batchCalls = []; // the laptop (everything) fetched its own bodies; watch the phone from here

    const phone = makeClient('dev-b', server);
    await phone.ready;
    phone.client.setSizing({ mode: 'medium' });
    await phone.client.sync();

    expect(phone.replica.notes.size).toBe(2);
    for (const path of ['one.md', 'two.md']) {
      const row = phone.replica.note(path);
      expect(row?.hasBody).toBe(false);
      expect(row?.content).toBe('');
      expect(row?.hash).toBe(await hashHex(path === 'one.md' ? 'first words\n' : 'second words\n'));
    }
    expect(server.batchCalls).toEqual([]);

    const body = await phone.client.openBody('one.md');
    expect(body).toBe('first words\n');
    expect(phone.replica.note('one.md')?.content).toBe('first words\n');
    expect(phone.replica.note('one.md')?.hasBody).toBe(true);
    expect(phone.replica.note('one.md')?.openedAt).toBeGreaterThan(0);
    expect(phone.replica.note('two.md')?.hasBody).toBe(false);

    // Sad routes: a missing or tombstoned note opens as null.
    expect(await phone.client.openBody('nope.md')).toBeNull();
    await a.client.remove('two.md');
    await a.client.sync();
    await phone.client.sync();
    expect(await phone.client.openBody('two.md')).toBeNull();
  });

  it('medium refreshes a body it holds on remote update, and leaves an unheld note index-only', async () => {
    const server = new FakeServer();
    const laptop = makeClient('dev-a', server);
    await laptop.ready;
    await laptop.client.create('one.md', 'v1\n');
    await laptop.client.create('two.md', 'v1\n');
    await laptop.client.sync();

    const phone = makeClient('dev-b', server);
    await phone.ready;
    phone.client.setSizing({ mode: 'medium' });
    await phone.client.sync();
    await phone.client.openBody('one.md');

    await laptop.client.update('one.md', 'one v2\n');
    await laptop.client.update('two.md', 'two v2\n');
    await laptop.client.sync();
    await phone.client.sync();

    expect(phone.replica.note('one.md')).toMatchObject({ content: 'one v2\n', hasBody: true });
    expect(phone.replica.note('two.md')).toMatchObject({ content: '', hasBody: false });
  });

  it('titles mode keeps index rows only and protects a note while it is being opened', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    await a.ready;
    await a.client.create('notes/a.md', 'words\n');
    await a.client.sync();

    const phone = makeClient('dev-b', server);
    await phone.ready;
    phone.client.setSizing({ mode: 'titles' });
    await phone.client.sync();
    expect(phone.replica.note('notes/a.md')?.hasBody).toBe(false);

    // Open while not yet recorded as the session's open note: the body arrives and the enforce that
    // follows protects the path being opened, so titles mode does not evict it straight back.
    expect(await phone.client.openBody('notes/a.md')).toBe('words\n');
    expect(phone.replica.note('notes/a.md')?.hasBody).toBe(true);

    // Once the session stops protecting it, the next enforce drops the body but keeps the row and hash.
    const before = phone.replica.note('notes/a.md')!;
    phone.client.setSizing({ mode: 'titles' });
    await phone.client.enforceSizing();
    expect(phone.replica.note('notes/a.md')).toMatchObject({
      hasBody: false,
      content: '',
      hash: before.hash,
    });
  });

  it('openBody does not roll a newer head back while its older body is in flight', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    await a.ready;
    await a.client.create('notes/race.md', 'old words\n');
    await a.client.sync();

    const phone = makeClient('dev-b', server);
    await phone.ready;
    phone.client.setSizing({ mode: 'medium' });
    await phone.client.sync();

    // Another device updates the note; the phone has not pulled it yet.
    await a.client.update('notes/race.md', 'new words\n');
    await a.client.sync();
    const newerHash = await hashHex('new words\n');
    const olderHash = await hashHex('old words\n');

    // Mid-way through the phone's fetch of the OLD body, a pull lands the newer head (index only).
    const orig = server.content.bind(server);
    let raced = false;
    server.content = async (hash) => {
      const body = await orig(hash);
      if (!raced && hash === olderHash) {
        raced = true;
        await phone.replica.transaction(async (tx) => {
          await tx.putNote({
            path: 'notes/race.md',
            hash: newerHash,
            content: '',
            updatedAt: 99,
            deleted: false,
            hasBody: false,
          });
        });
      }
      return body;
    };

    // openBody must not overwrite the newer row with the stale older body: it goes round again with the
    // new hash and ends up with the newer words, hash and open time.
    expect(await phone.client.openBody('notes/race.md')).toBe('new words\n');
    expect(phone.replica.note('notes/race.md')).toMatchObject({
      hash: newerHash,
      content: 'new words\n',
      hasBody: true,
    });
    expect(phone.replica.note('notes/race.md')?.openedAt).toBeGreaterThan(0);
  });

  it('medium evicts least recently opened bodies at the cap, never touching protected or outbox paths', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    await a.ready;
    for (const name of ['one', 'two', 'three']) {
      await a.client.create(`${name}.md`, `${name} words\n`);
    }
    await a.client.sync();

    const phone = makeClient('dev-b', server);
    await phone.ready;
    phone.client.setSizing({ mode: 'medium', maxNotes: 2, protectedPaths: ['three.md'] });
    await phone.client.sync();
    await phone.client.prefetch(['one.md', 'two.md', 'three.md']);
    // Open one, then two: two is newest. Now edit one offline, so its pending outbox entry protects it.
    await phone.client.openBody('one.md');
    await phone.client.update('one.md', 'one edited\n');
    await phone.client.openBody('two.md');
    await phone.client.enforceSizing();

    expect(phone.replica.note('three.md')?.hasBody).toBe(true); // protected
    expect(phone.replica.note('one.md')?.hasBody).toBe(true); // outbox
    // two.md is the least recently opened of the unprotected, non-outbox bodies over the note cap.
    expect(phone.replica.note('two.md')?.hasBody).toBe(false);
    expect(phone.replica.note('two.md')?.content).toBe('');
    expect(phone.replica.note('two.md')?.hash).toBe(await hashHex('two words\n'));
  });

  it('prefetch hydrates bodies in one batch and skips paths the server or index lacks', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    await a.ready;
    for (const name of ['one', 'two', 'three']) {
      await a.client.create(`${name}.md`, `${name} words\n`);
    }
    await a.client.sync();

    const phone = makeClient('dev-b', server);
    await phone.ready;
    phone.client.setSizing({ mode: 'medium' });
    await phone.client.sync();
    server.batchCalls = [];
    const got = await phone.client.prefetch(['one.md', 'two.md', 'missing.md']);
    expect(got).toBe(2);
    expect(server.batchCalls).toHaveLength(1);
    expect(server.batchCalls[0].length).toBe(2);
    expect(phone.replica.note('one.md')).toMatchObject({ content: 'one words\n', hasBody: true });
    expect(phone.replica.note('two.md')).toMatchObject({ content: 'two words\n', hasBody: true });
    expect(phone.replica.note('three.md')?.hasBody).toBe(false);
  });

  it('uploads attachment bytes before the op and fetches them on demand once, never on pull', async () => {
    const server = new FakeServer();
    const laptop = makeClient('dev-a', server);
    await laptop.ready;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const hash = await laptop.client.saveAttachment('attachments/pic.png', png, 'image/png');
    expect(hash).toHaveLength(64);
    expect(laptop.replica.outbox()[0].op).toMatchObject({
      kind: 'blob.put',
      path: 'attachments/pic.png',
      hash,
      media_type: 'image/png',
      size: 7,
    });
    await laptop.client.sync();
    expect(server.uploaded.has(hash)).toBe(true);
    expect(laptop.replica.outbox()).toHaveLength(0);

    const phone = makeClient('dev-b', server);
    await phone.ready;
    phone.client.setSizing({ mode: 'medium' });
    await phone.client.sync();
    expect((await phone.client.allAttachments())[0]).toMatchObject({
      path: 'attachments/pic.png',
      hash,
    });
    // Pull indexed the attachment but never fetched its bytes.
    expect(phone.replica.blobs.has(hash)).toBe(false);
    expect(server.blobGets).toBe(0);

    const fetched = await phone.client.fetchBlob(hash);
    expect(new Uint8Array(await fetched!.arrayBuffer())).toEqual(png);
    expect(fetched?.type).toBe('image/png');
    expect(phone.replica.blobs.has(hash)).toBe(true);
    expect(server.blobGets).toBe(1);
    await phone.client.fetchBlob(hash);
    expect(server.blobGets).toBe(1); // second read comes from the replica
    expect(await phone.client.fetchBlob('f'.repeat(64))).toBeNull();
  });

  it('still returns attachment bytes when the replica write fails (S3c)', async () => {
    const server = new FakeServer();
    const laptop = makeClient('dev-a', server);
    await laptop.ready;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9]);
    const hash = await laptop.client.saveAttachment('attachments/pic.png', png, 'image/png');
    await laptop.client.sync();

    const phone = makeClient('dev-b', server);
    await phone.ready;
    await phone.client.sync();
    phone.replica.crashAfterWrite = 1; // the IndexedDB write fails (WebKit's Blob refusal, disk full)
    const fetched = await phone.client.fetchBlob(hash);
    expect(fetched).not.toBeNull();
    expect(new Uint8Array(await fetched!.arrayBuffer())).toEqual(png);
    expect(fetched?.type).toBe('image/png');
    expect(phone.replica.blobs.has(hash)).toBe(false);
  });

  it('records who and when deleted a note for the trash list, and syncs the tombstone', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    const b = makeClient('dev-b', server);
    await a.ready;
    await b.ready;
    await a.client.create('gone.md', 'bye\n');
    await a.client.sync();
    await b.client.sync();

    await a.client.remove('gone.md');
    const local = a.replica.note('gone.md');
    expect(local).toMatchObject({ deleted: true, hasBody: false, deletedBy: 'dev-a' });
    expect(local?.deletedAt).toBeGreaterThan(0);
    await a.client.sync();
    await b.client.sync();
    const tomb = b.replica.note('gone.md');
    expect(tomb).toMatchObject({ deleted: true, deletedBy: 'dev-a', hasBody: false });
    expect(tomb?.deletedAt).toBeGreaterThan(0);
  });

  it('never re-pushes an index-only note as empty words across a restored server', async () => {
    const server = new FakeServer();
    const a = makeClient('dev-a', server);
    await a.ready;
    await a.client.create('kept.md', 'the real words\n');
    await a.client.sync();

    const phone = makeClient('dev-b', server);
    await phone.ready;
    phone.client.setSizing({ mode: 'medium' });
    await phone.client.sync();
    expect(phone.replica.note('kept.md')?.hasBody).toBe(false);

    // The server instance is rebuilt with an empty vault and a new epoch.
    const rebuilt = new FakeServer('epoch-2');
    const phone2 = new SyncClient(phone.replica, rebuilt, hashHex);
    phone2.setSizing({ mode: 'medium' });
    await phone2.sync();
    expect(rebuilt.live()).toEqual({});
    expect(phone.replica.note('kept.md')).toMatchObject({
      hasBody: false,
      content: '',
      deleted: false,
    });
  });
});

describe('local link index writes (D89)', () => {
  it('updates the link index with create, update, move and delete', async () => {
    const replica = new MemReplica();
    const client = new SyncClient(replica, new FakeServer(), hashHex);
    await client.init('device-a', 'Laptop');
    await client.create('A.md', '---\naliases: [Calm]\n---\nSee [[B]] and [x](C.md).\n');
    expect(await replica.read((tx) => tx.getLinkIndex('A.md'))).toEqual({
      path: 'A.md',
      aliases: ['Calm'],
      links: [
        { dst_raw: 'B', kind: 'wikilink' },
        { dst_raw: 'C.md', kind: 'mdlink' },
      ],
    });
    await client.update('A.md', 'Now [[D]].\n');
    expect((await replica.read((tx) => tx.getLinkIndex('A.md')))?.links).toEqual([
      { dst_raw: 'D', kind: 'wikilink' },
    ]);
    await client.move('A.md', 'Notes/A.md');
    expect(await replica.read((tx) => tx.getLinkIndex('A.md'))).toBeUndefined();
    expect((await replica.read((tx) => tx.getLinkIndex('Notes/A.md')))?.links).toEqual([
      { dst_raw: 'D', kind: 'wikilink' },
    ]);
    await client.remove('Notes/A.md');
    expect(await replica.read((tx) => tx.getLinkIndex('Notes/A.md'))).toBeUndefined();
  });
});
