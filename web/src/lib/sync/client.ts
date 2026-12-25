/**
 * The sync client core: local writes through an outbox, push-then-pull, the conflict flow, and the
 * restore diff. Plain TypeScript with no DOM or Svelte dependency so the PWA and the future desktop agent
 * share it (D4).
 *
 * The rules it implements are docs/BUILD.md §4–§5 and D56–D59: one transaction per local write (note +
 * outbox entry + id), order per path (a conflict blocks only its own path), idempotent retries under the
 * same mutation id, a resolution is a new outbox entry at the tail, and an instance mismatch diffs against
 * the snapshot and re-pushes — never wipes.
 */

import { sha256Bytes } from '../store/hash';
import { holdsBody, selectBodies, wantsBody, type SizingPolicy } from './sizing';
import { parseNote } from '../markdown/parse';
import { SyncError } from './types';
import type {
  AttachmentRecord,
  LogEntry,
  Meta,
  NoteRecord,
  Op,
  OpResult,
  OutboxEntry,
  Replica,
  ReplicaTx,
  Transport,
} from './types';

export type HashFn = (text: string) => Promise<string>;

export interface Clock {
  now(): number;
}

/** What one sync() call did. */
export interface ClientSyncReport {
  pushed: number;
  pulled: number;
  conflicts: number;
  failed: number;
  resynced: boolean;
}

export type ResolutionChoice = 'mine' | 'theirs' | 'merge' | 'new-note' | 'discard';

export interface Resolution {
  choice: ResolutionChoice;
  /** The text to push for mine / merge / new-note. Defaults to the local replica's content. */
  content?: string;
}

const BATCH_OPS = 200;

export class SyncClient {
  private sizing: SizingPolicy = { mode: 'everything' };

  constructor(
    private readonly replica: Replica,
    private readonly transport: Transport,
    private readonly hash: HashFn,
    private readonly clock: Clock = { now: () => Date.now() },
  ) {}

  /** Sets this device's replica sizing policy (D39, D44): everything, medium or titles (see sizing.ts). */
  setSizing(policy: SizingPolicy): void {
    this.sizing = policy;
  }

  getSizing(): SizingPolicy {
    return this.sizing;
  }

  /** Creates the device identity and cursor on first run; returns the stored meta afterwards. */
  async init(deviceId: string, deviceName: string): Promise<Meta> {
    return this.replica.transaction(async (tx) => {
      const existing = await tx.getMeta();
      if (existing) return existing;
      const meta: Meta = { deviceId, deviceName, lastMutationId: 0, cursor: 0, epoch: '' };
      await tx.putMeta(meta);
      return meta;
    });
  }

  // --- local writes: one replica transaction each (note + outbox entry + id, all or nothing) -----------

  async create(path: string, content: string): Promise<void> {
    const parsed = parseNote(content);
    await this.replica.transaction(async (tx) => {
      const meta = this.requireMeta(await tx.getMeta());
      const existing = await tx.getNote(path);
      if (existing && !existing.deleted) throw new Error(`sync: ${path} already exists`);
      const op = await this.assignId(tx, meta, { kind: 'note.create', path, content });
      await tx.putNote({
        path,
        hash: await this.hash(content),
        content,
        updatedAt: this.clock.now(),
        deleted: false,
        hasBody: true,
      });
      await tx.putLinkIndex({ path, aliases: parsed.aliases, links: parsed.links });
      await this.appendOutbox(tx, op);
    });
  }

  async update(path: string, content: string): Promise<void> {
    const parsed = parseNote(content);
    await this.replica.transaction(async (tx) => {
      const meta = this.requireMeta(await tx.getMeta());
      const existing = await tx.getNote(path);
      if (!existing || existing.deleted) throw new Error(`sync: ${path} is missing`);
      const op = await this.assignId(tx, meta, {
        kind: 'note.update',
        path,
        base_hash: existing.hash,
        content,
      });
      await tx.putNote({
        ...existing,
        hash: await this.hash(content),
        content,
        updatedAt: this.clock.now(),
        hasBody: true,
      });
      await tx.putLinkIndex({ path, aliases: parsed.aliases, links: parsed.links });
      await this.appendOutbox(tx, op);
    });
  }

  /**
   * Append text to a note (G5, D56). The op carries no base_hash — the server appends to the current head —
   * and create_if_absent creates today's note on the first capture of the day. The local replica shows the
   * appended text at once; the server's ordering may differ if another device appended meanwhile, which
   * the next pull corrects.
   */
  async append(path: string, text: string, createIfAbsent = false): Promise<void> {
    await this.replica.transaction(async (tx) => {
      const meta = this.requireMeta(await tx.getMeta());
      const existing = await tx.getNote(path);
      const live = existing && !existing.deleted ? existing : undefined;
      if (!live && !createIfAbsent) throw new Error(`sync: ${path} is missing`);
      const op = await this.assignId(tx, meta, {
        kind: 'note.append',
        path,
        content: text,
        create_if_absent: createIfAbsent,
      });
      // A live row whose body this device does not hold stays index-only (never assume it is here): the
      // server appends to its own head, and the body arrives when this device hydrates it (D39).
      const held = live === undefined || holdsBody(live);
      const content = held ? (live?.content ?? '') + text : '';
      await tx.putNote({
        path,
        hash: await this.hash(held ? content : text),
        content,
        updatedAt: this.clock.now(),
        deleted: false,
        hasBody: held,
        ...(live?.openedAt !== undefined ? { openedAt: live.openedAt } : {}),
      });
      if (held) {
        const parsed = parseNote(content);
        await tx.putLinkIndex({ path, aliases: parsed.aliases, links: parsed.links });
      }
      await this.appendOutbox(tx, op);
    });
  }

  async remove(path: string): Promise<void> {
    await this.replica.transaction(async (tx) => {
      const meta = this.requireMeta(await tx.getMeta());
      const existing = await tx.getNote(path);
      if (!existing || existing.deleted) throw new Error(`sync: ${path} is missing`);
      const op = await this.assignId(tx, meta, {
        kind: 'note.delete',
        path,
        base_hash: existing.hash,
      });
      // Keep the row as a tombstone: the restore diff needs to see it (D58), the trash screen lists it
      // (G3), and it names the device that deleted it.
      await tx.putNote({
        ...existing,
        deleted: true,
        content: '',
        hasBody: false,
        updatedAt: this.clock.now(),
        deletedAt: this.clock.now(),
        deletedBy: meta.deviceId,
      });
      await tx.deleteLinkIndex(path);
      await this.appendOutbox(tx, op);
    });
  }

  async move(path: string, toPath: string): Promise<void> {
    await this.replica.transaction(async (tx) => {
      const meta = this.requireMeta(await tx.getMeta());
      const existing = await tx.getNote(path);
      if (!existing || existing.deleted) throw new Error(`sync: ${path} is missing`);
      const op = await this.assignId(tx, meta, {
        kind: 'note.move',
        path,
        to_path: toPath,
        base_hash: existing.hash,
      });
      await tx.putNote({
        ...existing,
        deleted: true,
        content: '',
        hasBody: false,
        updatedAt: this.clock.now(),
        deletedAt: this.clock.now(),
        deletedBy: meta.deviceId,
      });
      await tx.putNote({
        path: toPath,
        hash: existing.hash,
        content: existing.content,
        updatedAt: this.clock.now(),
        deleted: false,
        hasBody: holdsBody(existing),
        ...(existing.openedAt !== undefined ? { openedAt: existing.openedAt } : {}),
      });
      const oldIndex = await tx.getLinkIndex(path);
      if (!holdsBody(existing) && oldIndex) {
        await tx.putLinkIndex({ ...oldIndex, path: toPath });
      } else {
        const parsed = parseNote(existing.content);
        await tx.putLinkIndex({ path: toPath, aliases: parsed.aliases, links: parsed.links });
      }
      await tx.deleteLinkIndex(path);
      await this.appendOutbox(tx, op);
    });
  }

  // --- the sync loop ------------------------------------------------------------------------------------

  /** Push pending ops, then pull the log. A mismatch (D58) resyncs by diff instead of wiping. */
  async sync(): Promise<ClientSyncReport> {
    const report: ClientSyncReport = {
      pushed: 0,
      pulled: 0,
      conflicts: 0,
      failed: 0,
      resynced: false,
    };
    // Preflight (D60): a server restored from a backup keeps its epoch, so the only signals are a
    // head_seq below this device's cursor and — because a re-push can raise the head back past the
    // cursor while reusing seq numbers for different ops — the entry at the cursor not matching the
    // fingerprint this device stored when it applied it. One small Since before pushing settles both,
    // and a push cannot mask them by moving the head first.
    const meta = await this.meta();
    if (meta.epoch !== '') {
      const peek = await this.transport.since(Math.max(meta.cursor - 1, 0), 2);
      if (this.mismatch(meta, peek.epoch, peek.head_seq)) {
        await this.resync(report);
        return report;
      }
      if (meta.cursor > 0 && meta.cursorMark !== undefined) {
        const at = peek.ops.find((op) => op.seq === meta.cursor);
        if (!at || markOf(at) !== meta.cursorMark) {
          await this.resync(report);
          return report;
        }
      }
    }
    try {
      const pushed = await this.pushPending(report);
      if (pushed) {
        await this.resync(report);
        return report;
      }
    } catch (err) {
      if (err instanceof SyncError && err.code === 'gap') {
        // A restored server's ledger is behind this device's counter (D59): only a mismatch explains
        // a gap the outbox did not create.
        await this.resync(report);
        return report;
      }
      throw err;
    }
    const pulled = await this.pull(report);
    if (!pulled) {
      await this.resync(report);
      return report;
    }
    await this.enforceSizing();
    return report;
  }

  /**
   * Answer one conflict in the outbox. keep theirs / discard close the conflict; mine, merge and
   * new-note append a NEW outbox entry with a new mutation id at the tail (D57) — the conflicted entry is
   * removed, never rewritten in place.
   */
  async resolve(seq: number, resolution: Resolution): Promise<void> {
    const entries = await this.replica.read((tx) => tx.outbox());
    const entry = entries.find((e) => e.seq === seq);
    if (!entry || entry.status !== 'conflict') throw new Error(`sync: no conflict at seq ${seq}`);
    const conflict = entry.conflict;

    if (resolution.choice === 'theirs' || resolution.choice === 'discard') {
      // A move that did not happen on the server leaves the note at its source. A busy destination
      // (`exists`) named the destination's head, so the source's head is still the move's base_hash; a
      // stale source named the source's head. Either way the source comes back with the server's words.
      const move = entry.op.kind === 'note.move';
      const restoreHash = move
        ? conflict?.reason === 'exists'
          ? conflict.base_hash
          : conflict?.head_hash
        : conflict?.head_hash;
      let body: string | undefined;
      if (resolution.choice === 'theirs' && conflict && !conflict.head_deleted && restoreHash) {
        body = await this.transport.content(restoreHash);
      }
      await this.replica.transaction(async (tx) => {
        await tx.deleteOutbox(entry.seq);
        if (!conflict) return;
        const local = await tx.getNote(entry.op.path);
        if (conflict.head_deleted) {
          // Discard takes the deletion; keep theirs on a deleted head does the same (D77: never a silent
          // resurrection). Tombstoning the replica is what keeps a ghost note out of the offline list.
          if (local)
            await tx.putNote({ ...local, deleted: true, content: '', updatedAt: this.clock.now() });
        } else if (resolution.choice === 'theirs' && body !== undefined) {
          await tx.putNote({
            path: entry.op.path,
            hash: restoreHash ?? conflict.head_hash,
            content: body,
            updatedAt: this.clock.now(),
            deleted: false,
          });
        }
        if (move && entry.op.to_path) {
          // The local copy at the destination was this device's move, not the server's note; tombstone it
          // so the note list matches the server and opening it fetches the server's note if there is one.
          const dest = await tx.getNote(entry.op.to_path);
          if (dest && !dest.deleted) {
            await tx.putNote({ ...dest, deleted: true, content: '', updatedAt: this.clock.now() });
          }
        }
      });
      return;
    }

    // The conflicted op's own content is the device's words; the replica may have been refreshed by a
    // pull in the meantime, so it is only the fallback.
    const content =
      resolution.content ??
      entry.op.content ??
      (await this.replica.read(async (tx) => (await tx.getNote(entry.op.path))?.content ?? ''));

    await this.replica.transaction(async (tx) => {
      const meta = this.requireMeta(await tx.getMeta());
      await tx.deleteOutbox(entry.seq);
      if (resolution.choice === 'new-note') {
        // A move op carries no content: the device's words live at the destination in the replica, so the
        // new note at the source takes them before the destination copy is tombstoned (never lose a word).
        const dest =
          entry.op.kind === 'note.move' && entry.op.to_path
            ? await tx.getNote(entry.op.to_path)
            : undefined;
        const moved = dest && !dest.deleted ? dest.content : undefined;
        const words = resolution.content ?? entry.op.content ?? moved ?? content;
        const op = await this.assignId(tx, meta, {
          kind: 'note.create',
          path: entry.op.path,
          content: words,
        });
        await this.appendOutbox(tx, op);
        await tx.putNote({
          path: entry.op.path,
          hash: await this.hash(words),
          content: words,
          updatedAt: this.clock.now(),
          deleted: false,
        });
        if (dest && !dest.deleted) {
          // The moved copy at the destination is now a duplicate of the new note at the source.
          await tx.putNote({ ...dest, deleted: true, content: '', updatedAt: this.clock.now() });
        }
        return;
      }
      if (!conflict) throw new Error('sync: conflict entry has no detail');
      if (conflict.head_deleted)
        throw new Error('sync: a deleted conflict needs new-note or discard');
      // Keeping a delete or a move means pushing that same op onto the head the server has now; keeping
      // an edit or a create means pushing the text as an update on that head (D57: a new id at the tail).
      if (entry.op.kind === 'note.delete') {
        if (resolution.choice === 'merge')
          throw new Error('sync: a delete conflict cannot be merged');
        const op = await this.assignId(tx, meta, {
          kind: 'note.delete',
          path: entry.op.path,
          base_hash: conflict.head_hash,
        });
        await this.appendOutbox(tx, op);
        const local = await tx.getNote(entry.op.path);
        if (local)
          await tx.putNote({ ...local, deleted: true, content: '', updatedAt: this.clock.now() });
        return;
      }
      if (entry.op.kind === 'note.move') {
        if (resolution.choice === 'merge')
          throw new Error('sync: a move conflict cannot be merged');
        const op = await this.assignId(tx, meta, {
          kind: 'note.move',
          path: entry.op.path,
          to_path: entry.op.to_path,
          base_hash: conflict.head_hash,
        });
        await this.appendOutbox(tx, op);
        return;
      }
      const op = await this.assignId(tx, meta, {
        kind: 'note.update',
        path: entry.op.path,
        base_hash: conflict.head_hash,
        content,
      });
      await this.appendOutbox(tx, op);
      await tx.putNote({
        path: entry.op.path,
        hash: await this.hash(content),
        content,
        updatedAt: this.clock.now(),
        deleted: false,
      });
    });
  }

  // --- push ----------------------------------------------------------------------------------------------

  /** Push pending ops in outbox order until nothing more can go. Returns true on an instance mismatch. */
  private async pushPending(report: ClientSyncReport): Promise<boolean> {
    for (let round = 0; round < 100; round++) {
      const meta = await this.meta();
      const entries = await this.replica.read((tx) => tx.outbox());

      // Order per path (D57): a conflicted or failed entry blocks later pending ops on its path only;
      // everything on other paths is sent.
      const blocked = new Set<string>();
      const batch: OutboxEntry[] = [];
      for (const entry of entries) {
        if (entry.status !== 'pending') {
          blocked.add(entry.op.path);
          continue;
        }
        if (blocked.has(entry.op.path)) continue;
        batch.push(entry);
        if (batch.length === BATCH_OPS) break;
      }
      if (batch.length === 0) return false;

      // Attachment bytes go up first, by hash: the server refuses a blob.put with no matching upload
      // (docs/BUILD.md §4), and the upload is idempotent by hash.
      for (const entry of batch) {
        if (entry.op.kind !== 'blob.put' || !entry.op.hash) continue;
        const bytes = await this.replica.read((tx) => tx.getBlob(entry.op.hash!));
        if (!bytes) {
          await this.replica.transaction(async (tx) => {
            await tx.putOutbox({
              ...entry,
              status: 'failed',
              conflict: {
                base_hash: '',
                head_hash: '',
                head_deleted: false,
                reason: 'missing bytes',
              },
            });
          });
          report.failed++;
          continue;
        }
        await this.transport.putBlob(entry.op.hash, bytes);
      }
      const resp = await this.transport.push({
        device: { id: meta.deviceId, name: meta.deviceName },
        ops: batch.map((e) => e.op),
      });
      // The per-op results are valid for the epoch that answered them, so they are recorded into the
      // outbox even when that epoch turns out to be a mismatch: ops the server already applied are
      // removed rather than left pending to be renumbered and re-pushed into a conflict.
      const mismatch = this.mismatch(meta, resp.epoch);
      let progressed = false;
      await this.replica.transaction(async (tx) => {
        const m = this.requireMeta(await tx.getMeta());
        if (m.epoch === '') {
          m.epoch = resp.epoch;
          await tx.putMeta(m);
        }
        for (let i = 0; i < batch.length; i++) {
          const entry = batch[i];
          const res = resp.results[i];
          if (!res) break;
          const step = await this.recordResult(tx, entry, res, report);
          if (step) progressed = true;
        }
      });
      if (mismatch) return true;
      if (!progressed) return false;
    }
    throw new Error('sync: push did not quiesce');
  }

  /** Applies one op result to the outbox. Returns whether the outbox changed (progress). */
  private async recordResult(
    tx: ReplicaTx,
    entry: OutboxEntry,
    res: OpResult,
    report: ClientSyncReport,
  ): Promise<boolean> {
    switch (res.result) {
      case 'ok':
        await tx.deleteOutbox(entry.seq);
        report.pushed++;
        return true;
      case 'conflict':
        await tx.putOutbox({
          ...entry,
          status: 'conflict',
          conflict: {
            base_hash: res.base_hash ?? entry.op.base_hash ?? '',
            head_hash: res.head_hash ?? '',
            head_deleted: res.head_deleted ?? false,
            reason: res.reason,
          },
        });
        report.conflicts++;
        return true;
      case 'blocked':
        return false;
      default:
        await tx.putOutbox({
          ...entry,
          status: 'failed',
          conflict: {
            base_hash: entry.op.base_hash ?? '',
            head_hash: res.head_hash ?? '',
            head_deleted: res.head_deleted ?? false,
            reason: res.reason ?? res.result,
          },
        });
        report.failed++;
        return true;
    }
  }

  // --- pull ----------------------------------------------------------------------------------------------

  /** Pull everything after the cursor. Returns false when the instance mismatch shows up mid-pull. */
  private async pull(report: ClientSyncReport): Promise<boolean> {
    for (let pages = 0; pages < 10_000; pages++) {
      const meta = await this.meta();
      const page = await this.transport.since(meta.cursor);
      if (this.mismatch(meta, page.epoch, page.head_seq)) return false;
      if (page.ops.length === 0) {
        if (meta.epoch === '') await this.adoptEpoch(page.epoch);
        return true;
      }

      // Bodies are fetched outside the transaction: a replica transaction never spans network I/O. Only
      // the bodies this device wants are fetched (D39, D79): everything wants all; medium wants protected
      // paths and bodies it already holds or has opened; titles wants only protected paths. The index
      // rows apply either way.
      const policy = await this.effectivePolicy();
      const rows = await this.replica.read(async (tx) => {
        const out = new Map<string, NoteRecord | undefined>();
        for (const entry of page.ops) {
          if (!needsBody(entry) || out.has(entry.path)) continue;
          out.set(entry.path, await tx.getNote(entry.path));
        }
        return out;
      });
      const wanted: string[] = [];
      for (const entry of page.ops) {
        if (!needsBody(entry) || !entry.head_hash) continue;
        if (wantsBody(entry.path, rows.get(entry.path), policy)) wanted.push(entry.head_hash);
      }
      const bodies = await this.fetchBodies(wanted);
      await this.replica.transaction(async (tx) => {
        const m = this.requireMeta(await tx.getMeta());
        if (m.epoch === '') m.epoch = page.epoch;
        const busyPaths = touchedPaths(await tx.outbox());
        for (const entry of page.ops) {
          // A skipped path is still watched: a conflict waiting for the person keeps its head current, so
          // answering mine/merge pushes onto the head as it is now instead of bouncing into a new conflict.
          await this.refreshConflictHead(tx, entry);
          await this.applyLogEntry(tx, entry, bodies, busyPaths);
        }
        const last = page.ops[page.ops.length - 1];
        m.cursor = last.seq;
        m.cursorMark = markOf(last);
        await tx.putMeta(m);
      });
      report.pulled += page.ops.length;
      if (!page.more) return true;
    }
    return true;
  }

  /** Keeps any conflicted outbox entry on this path pointed at the server's latest head for it. */
  private async refreshConflictHead(tx: ReplicaTx, entry: LogEntry): Promise<void> {
    const entries = await tx.outbox();
    const live = entry.kind !== 'delete' && entry.kind !== 'blob';
    for (const e of entries) {
      if (e.status !== 'conflict' || e.op.path !== entry.path) continue;
      await tx.putOutbox({
        ...e,
        conflict: {
          base_hash: e.conflict?.base_hash ?? '',
          head_hash: live ? (entry.head_hash ?? '') : '',
          head_deleted: !live,
          reason: e.conflict?.reason,
        },
      });
    }
  }

  /**
   * Applies one pulled op to the replica. Any path with an unresolved outbox entry — pending, conflicted
   * or failed — is left alone: those are the device's own words, they live in the outbox, and overwriting
   * the replica would make a later resolve() read the server's text instead of the device's.
   */
  private async applyLogEntry(
    tx: ReplicaTx,
    entry: LogEntry,
    bodies: Map<string, string>,
    busyPaths: Set<string>,
  ): Promise<void> {
    // A move is handled before the busy check: when only the destination is busy, the source still has
    // to be tombstoned, or the moved-from note would stay live in the replica for good.
    if (entry.kind === 'move') {
      const from = entry.from_path ?? '';
      if (busyPaths.has(from)) return;
      const local = await tx.getNote(from);
      if (!busyPaths.has(entry.path)) {
        const dest = await tx.getNote(entry.path);
        const hash = entry.head_hash ?? local?.hash ?? '';
        const body = entry.head_hash ? bodies.get(entry.head_hash) : undefined;
        const carried =
          local && holdsBody(local) && local.hash === hash ? local.content : undefined;
        const held = dest && holdsBody(dest) && dest.hash === hash ? dest.content : undefined;
        await tx.putNote({
          path: entry.path,
          hash,
          content: body ?? carried ?? held ?? '',
          hasBody: body !== undefined || carried !== undefined || held !== undefined,
          updatedAt: entry.ts,
          deleted: false,
          ...(dest?.openedAt !== undefined ? { openedAt: dest.openedAt } : {}),
        });
      }
      if (local) {
        await tx.putNote({
          ...local,
          deleted: true,
          content: '',
          hasBody: false,
          updatedAt: entry.ts,
          deletedAt: entry.ts,
          deletedBy: entry.device,
        });
      }
      return;
    }
    if (busyPaths.has(entry.path)) return;
    switch (entry.kind) {
      case 'delete': {
        const local = await tx.getNote(entry.path);
        if (local) {
          await tx.putNote({
            ...local,
            deleted: true,
            content: '',
            hasBody: false,
            updatedAt: entry.ts,
            deletedAt: entry.ts,
            deletedBy: entry.device,
          });
        }
        return;
      }
      case 'blob': {
        // The attachment's index row only; its bytes are fetched on demand (D79), never here.
        const prev = await tx.getAttachment(entry.path);
        await tx.putAttachment({
          path: entry.path,
          hash: entry.head_hash ?? '',
          size: prev?.size ?? 0,
          ...(prev?.mediaType !== undefined ? { mediaType: prev.mediaType } : {}),
          updatedAt: entry.ts,
          deleted: false,
        });
        return;
      }
      default: {
        // create, update, restore
        const hash = entry.head_hash ?? '';
        const local = await tx.getNote(entry.path);
        const body = bodies.get(hash);
        const held = local !== undefined && holdsBody(local) && local.hash === hash;
        await tx.putNote({
          path: entry.path,
          hash,
          content: body ?? (held ? local.content : ''),
          hasBody: body !== undefined || held,
          updatedAt: entry.ts,
          deleted: false,
          ...(local?.openedAt !== undefined ? { openedAt: local.openedAt } : {}),
        });
      }
    }
  }

  // --- instance mismatch: diff and re-push, never wipe (D58, D59) ----------------------------------------

  private async resync(report: ClientSyncReport): Promise<void> {
    report.resynced = true;
    const meta = await this.meta();
    const snap = await this.transport.snapshot(meta.deviceId);
    const local = await this.replica.read(async (tx) => ({
      notes: await tx.allNotes(),
      outbox: await tx.outbox(),
    }));
    const snapByPath = new Map(snap.files.map((f) => [f.path, f]));
    const localByPath = new Map(local.notes.map((n) => [n.path, n]));
    // Every path with an unresolved outbox entry is the device's own words in flight: the pending ops are
    // renumbered and re-pushed, the conflicts stay for the person to answer, and none of them is also
    // queued as a snapshot diff or overwritten by a snapshot body.
    const busyPaths = touchedPaths(local.outbox);
    // Did the server lose log rows this device had already applied? Then the device can hold newer words
    // (a restore from an older backup). Otherwise the snapshot is the truth and nothing is re-pushed.
    const serverBehind = meta.cursor > snap.head_seq;

    // The fingerprint of the log entry at the snapshot's head, for the next preflight (D60).
    let tailMark: string | undefined;
    if (snap.head_seq > 0) {
      const tail = await this.transport.since(snap.head_seq - 1, 1);
      const at = tail.ops.find((op) => op.seq === snap.head_seq);
      if (at) tailMark = markOf(at);
    }

    const snapshotWins = (path: string, head: string): boolean => {
      if (busyPaths.has(path)) return false;
      const mine = localByPath.get(path);
      if (!mine) return true;
      if (mine.deleted) return !serverBehind; // restored-older: the local tombstone is the newer fact
      if (mine.hash === head) return false;
      return !serverBehind; // restored-older: the local copy is the newer one and is re-pushed below
    };

    // Only the bodies this device wants are fetched (D39, D79); the snapshot's index rows are always
    // applied, so a device can hold a note's title and hash without its words.
    const policy = await this.effectivePolicy();
    const wanted: string[] = [];
    for (const file of snap.files) {
      if (file.kind !== 'note' || !snapshotWins(file.path, file.head_hash)) continue;
      if (wantsBody(file.path, localByPath.get(file.path), policy)) wanted.push(file.head_hash);
    }
    const bodies = await this.fetchBodies(wanted);

    // Restored-older only: what this device holds that is newer than, or missing from, the snapshot.
    const repush: Omit<Op, 'mutation_id'>[] = [];
    if (serverBehind) {
      for (const note of local.notes) {
        if (busyPaths.has(note.path)) continue;
        const server = snapByPath.get(note.path);
        if (note.deleted) {
          if (server) {
            repush.push({ kind: 'note.delete', path: note.path, base_hash: server.head_hash });
          }
          continue;
        }
        // An index-only row has no words to re-push; it is re-hydrated below if the server has the body.
        if (!holdsBody(note)) continue;
        if (!server) {
          repush.push({ kind: 'note.create', path: note.path, content: note.content });
        } else if (server.head_hash !== note.hash) {
          repush.push({
            kind: 'note.update',
            path: note.path,
            base_hash: server.head_hash,
            content: note.content,
          });
        }
      }
    }

    await this.replica.transaction(async (tx) => {
      const m = this.requireMeta(await tx.getMeta());
      // A conflict that survived the restore keeps its answer options honest: its stored head now comes
      // from the snapshot, not the server that is gone (mine pushes onto this head; theirs fetches it).
      for (const entry of await tx.outbox()) {
        if (entry.status !== 'conflict') continue;
        const file = snapByPath.get(entry.op.path);
        await tx.putOutbox({
          ...entry,
          conflict: {
            base_hash: entry.conflict?.base_hash ?? '',
            head_hash: file ? file.head_hash : '',
            head_deleted: !file,
            reason: entry.conflict?.reason,
          },
        });
      }
      for (const file of snap.files) {
        if (file.kind === 'attachment') {
          const prev = await tx.getAttachment(file.path);
          await tx.putAttachment({
            path: file.path,
            hash: file.head_hash,
            size: file.size || prev?.size || 0,
            ...(prev?.mediaType !== undefined ? { mediaType: prev.mediaType } : {}),
            updatedAt: file.updated_at,
            deleted: Boolean(file.deleted),
          });
          continue;
        }
        if (!snapshotWins(file.path, file.head_hash)) continue;
        const mine = localByPath.get(file.path);
        const body = bodies.get(file.head_hash);
        const held = mine !== undefined && holdsBody(mine) && mine.hash === file.head_hash;
        await tx.putNote({
          path: file.path,
          hash: file.head_hash,
          content: body ?? (held ? mine.content : ''),
          hasBody: body !== undefined || held,
          updatedAt: file.updated_at,
          deleted: false,
          ...(mine?.openedAt !== undefined ? { openedAt: mine.openedAt } : {}),
        });
      }
      if (!serverBehind) {
        // The snapshot is the whole truth (a rebuilt instance): a local note absent from it is a tombstone.
        for (const note of local.notes) {
          if (note.deleted || busyPaths.has(note.path) || snapByPath.has(note.path)) continue;
          await tx.putNote({
            ...note,
            deleted: true,
            content: '',
            hasBody: false,
            updatedAt: this.clock.now(),
            deletedAt: this.clock.now(),
            deletedBy: m.deviceId,
          });
        }
      }
      // Renumber the pending outbox from the server's counter (D59): the restored ledger rolled back, so
      // the device's old ids would be a gap.
      let next = snap.next_mutation_id ?? 1;
      for (const entry of await tx.outbox()) {
        if (entry.status !== 'pending') continue;
        await tx.putOutbox({ ...entry, op: { ...entry.op, mutation_id: next++ } });
      }
      for (const op of repush) {
        await this.appendOutbox(tx, { ...op, mutation_id: next++ });
      }
      m.epoch = snap.epoch;
      m.cursor = snap.head_seq;
      m.cursorMark = tailMark;
      m.lastMutationId = next - 1;
      await tx.putMeta(m);
    });

    await this.pushPending(report);
    await this.pull(report);
    await this.enforceSizing();
  }

  // --- bodies on demand, sizing and attachments (D39, D44, D79) ----------------------------------------

  /**
   * Opens a note's body, hydrating it by its head hash when this device only holds its index row. Records
   * the open time for LRU eviction. Returns null when the note is missing or tombstoned; throws when the
   * body is not on this device and the network cannot reach it.
   */
  async openBody(path: string): Promise<string | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const note = await this.replica.read((tx) => tx.getNote(path));
      if (!note || note.deleted) return null;
      const now = this.clock.now();
      if (holdsBody(note)) {
        await this.touch(path, now);
        return note.content;
      }
      if (!note.hash) return null;
      const content = await this.transport.content(note.hash);
      const landed = await this.replica.transaction(async (tx) => {
        const cur = await tx.getNote(path);
        if (!cur || cur.deleted) return null;
        // A sync pull may have brought a newer head while the body was fetching: never roll the row
        // back to the hash this fetch started from (the cursor already passed the newer op).
        if (cur.hash !== note.hash) return cur;
        const next: NoteRecord = {
          ...cur,
          hash: note.hash,
          content,
          hasBody: true,
          openedAt: now,
        };
        await tx.putNote(next);
        return next;
      });
      if (!landed) return null;
      if (landed.hash === note.hash) {
        // The path being opened is protected from eviction during this enforce (it may not yet be the
        // session's currentPath in titles mode or at the medium caps).
        await this.enforceSizing([path]);
        return content;
      }
      // A newer head landed mid-fetch: go round again with the new hash (it may already have a body).
    }
    throw new Error(`sync: ${path} kept changing while opening`);
  }

  /** Records that a note was opened on this device (LRU for the medium cache). */
  async touch(path: string, at = this.clock.now()): Promise<void> {
    await this.replica.transaction(async (tx) => {
      const cur = await tx.getNote(path);
      if (cur && !cur.deleted) await tx.putNote({ ...cur, openedAt: at });
    });
  }

  /**
   * Fetches and stores the missing bodies for these paths, in batches of 100 (first sync, recents). Rows
   * whose body the server does not have stay index-only. Returns how many bodies landed.
   */
  async prefetch(paths: string[]): Promise<number> {
    const wanted = [...new Set(paths)];
    const rows = await this.replica.read(async (tx) => {
      const out = new Map<string, NoteRecord>();
      for (const p of wanted) {
        const n = await tx.getNote(p);
        if (n && !n.deleted && !holdsBody(n) && n.hash) out.set(p, n);
      }
      return out;
    });
    if (rows.size === 0) return 0;
    const bodies = await this.fetchBodies([...rows.values()].map((n) => n.hash));
    let got = 0;
    await this.replica.transaction(async (tx) => {
      for (const [path, row] of rows) {
        const cur = await tx.getNote(path);
        if (!cur || cur.deleted || holdsBody(cur) || cur.hash !== row.hash) continue;
        const body = bodies.get(row.hash);
        if (body === undefined) continue;
        await tx.putNote({ ...cur, content: body, hasBody: true });
        got++;
      }
    });
    if (got > 0) await this.enforceSizing(rows.keys());
    return got;
  }

  /**
   * One attachment's bytes: from the replica, or fetched once into it (never the HTTP cache, D79).
   * WebKit refuses to store a fetch-backed Blob in IndexedDB ("Error preparing Blob/File data to be
   * stored in object store"), so the bytes are materialised into a fresh in-memory Blob first (S3c).
   * If the replica write still fails the bytes are still returned for display; the next open fetches
   * them again.
   */
  async fetchBlob(hash: string): Promise<Blob | null> {
    const have = await this.replica.read((tx) => tx.getBlob(hash));
    if (have) return have;
    let blob: Blob;
    let bytes: ArrayBuffer;
    try {
      const fetched = await this.transport.blob(hash);
      bytes = await fetched.arrayBuffer();
      blob = new Blob([bytes], { type: fetched.type });
    } catch {
      return null;
    }
    try {
      await this.replica.transaction(async (tx) => {
        await tx.putBlob(hash, bytes, blob.type);
        const att = (await tx.allAttachments()).find((a) => a.hash === hash);
        if (att) {
          await tx.putAttachment({
            ...att,
            size: blob.size,
            mediaType: att.mediaType ?? blob.type,
          });
        }
      });
    } catch {
      // The replica is a cache of attachment bytes (D79): a failed write must not hide the bytes.
    }
    return blob;
  }

  /**
   * Adds an attachment on this device: the bytes in the replica, its index row, and a `blob.put` op in the
   * outbox (D79). The bytes upload by hash before the op is pushed. Returns the content hash.
   */
  async saveAttachment(path: string, bytes: Uint8Array | Blob, mediaType: string): Promise<string> {
    const raw = bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : bytes;
    const blob = new Blob([new Uint8Array(raw)], { type: mediaType });
    const hash = sha256Bytes(raw);
    const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    await this.replica.transaction(async (tx) => {
      const meta = this.requireMeta(await tx.getMeta());
      const op = await this.assignId(tx, meta, {
        kind: 'blob.put',
        path,
        hash,
        size: blob.size,
        media_type: mediaType,
      });
      await tx.putBlob(hash, buffer, mediaType);
      await tx.putAttachment({
        path,
        hash,
        size: blob.size,
        mediaType,
        updatedAt: this.clock.now(),
        deleted: false,
      });
      await this.appendOutbox(tx, op);
    });
    return hash;
  }

  /** Attachment index rows in the replica (no bytes). */
  async allAttachments(): Promise<AttachmentRecord[]> {
    return this.replica.read((tx) => tx.allAttachments());
  }

  /** Drops bodies beyond this device's sizing policy, keeping their index rows (D44, D79). Paths passed
   * in (a note being opened or just prefetched) are protected for this pass even if the caller has not
   * recorded them as the open note yet. */
  async enforceSizing(extraProtected: Iterable<string> = []): Promise<void> {
    const policy = await this.effectivePolicy(extraProtected);
    const notes = await this.replica.read((tx) => tx.allNotes());
    const { evict } = selectBodies(notes, policy);
    if (evict.length === 0) return;
    await this.replica.transaction(async (tx) => {
      const busy = touchedPaths(await tx.outbox());
      const protectedPaths = new Set(policy.protectedPaths ?? []);
      for (const path of evict) {
        if (busy.has(path) || protectedPaths.has(path)) continue;
        const n = await tx.getNote(path);
        if (!n || n.deleted || n.hasBody === false) continue;
        await tx.putNote({ ...n, content: '', hasBody: false });
      }
    });
  }

  /** The sizing policy plus every path with an unresolved outbox entry: those are never evicted. */
  private async effectivePolicy(extra: Iterable<string> = []): Promise<SizingPolicy> {
    const outbox = await this.replica.read((tx) => tx.outbox());
    const protectedPaths = new Set(this.sizing.protectedPaths ?? []);
    for (const p of extra) protectedPaths.add(p);
    for (const p of touchedPaths(outbox)) protectedPaths.add(p);
    return { ...this.sizing, protectedPaths };
  }

  /** Many bodies in batches of 100; anything the batch leaves out is asked for one at a time. */
  private async fetchBodies(hashes: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(hashes)];
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const res = await this.transport.contentsBatch(chunk);
      for (const c of res.contents) out.set(c.hash, c.content);
      for (const hash of res.missing) {
        if (out.has(hash)) continue;
        try {
          out.set(hash, await this.transport.content(hash));
        } catch {
          // the server does not have this body: the index row stays, without words
        }
      }
    }
    return out;
  }

  // --- small helpers ------------------------------------------------------------------------------------

  private mismatch(meta: Meta, epoch: string, headSeq?: number): boolean {
    if (meta.epoch === '') return false; // a fresh device adopts the server's epoch
    if (epoch !== meta.epoch) return true;
    return headSeq !== undefined && headSeq < meta.cursor;
  }

  private async adoptEpoch(epoch: string): Promise<void> {
    await this.replica.transaction(async (tx) => {
      const m = this.requireMeta(await tx.getMeta());
      if (m.epoch === '') {
        m.epoch = epoch;
        await tx.putMeta(m);
      }
    });
  }

  private async meta(): Promise<Meta> {
    const meta = await this.replica.read((tx) => tx.getMeta());
    return this.requireMeta(meta);
  }

  private requireMeta(meta: Meta | undefined): Meta {
    if (!meta) throw new Error('sync: init() must run before any other call');
    return meta;
  }

  private async assignId(tx: ReplicaTx, meta: Meta, op: Omit<Op, 'mutation_id'>): Promise<Op> {
    meta.lastMutationId += 1;
    await tx.putMeta(meta);
    return { ...op, mutation_id: meta.lastMutationId };
  }

  private async appendOutbox(tx: ReplicaTx, op: Op): Promise<void> {
    const entries = await tx.outbox();
    const seq = entries.length === 0 ? 1 : entries[entries.length - 1].seq + 1;
    await tx.putOutbox({ seq, op, status: 'pending', createdAt: this.clock.now() });
  }
}

/** Log entries that carry a note body this device may want: create, update, restore and a move's destination. */
function needsBody(entry: LogEntry): boolean {
  return entry.kind !== 'blob' && entry.kind !== 'delete';
}

/** Every path with an unresolved outbox entry — both ends of a move. */
export function touchedPaths(entries: OutboxEntry[]): Set<string> {
  const out = new Set<string>();
  for (const entry of entries) {
    out.add(entry.op.path);
    if (entry.op.to_path) out.add(entry.op.to_path);
  }
  return out;
}

/**
 * The fingerprint of one log entry: what the device remembers about the seq it last applied (D60). It
 * covers the whole entry — seq, kind, paths, hash, device and time — so two different ops at the same seq
 * (a delete and a delete, or equal-content updates of different notes) can never pass for each other.
 */
function markOf(entry: LogEntry): string {
  return [
    entry.seq,
    entry.kind,
    entry.path,
    entry.from_path ?? '',
    entry.head_hash ?? '',
    entry.device,
    entry.ts,
  ].join('|');
}
