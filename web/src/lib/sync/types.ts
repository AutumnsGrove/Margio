/**
 * Wire and replica types for the sync client. These mirror the shapes in docs/BUILD.md §4 and the Go core
 * in internal/sync; keep the two in step. No DOM, no Svelte (D4).
 */

export type ResultCode = 'ok' | 'conflict' | 'not_found' | 'invalid' | 'too_large' | 'blocked';

export type OpKind =
  'note.create' | 'note.update' | 'note.delete' | 'note.move' | 'note.append' | 'blob.put';

/** One outbox entry as it goes on the wire. */
export interface Op {
  mutation_id: number;
  kind: OpKind;
  path: string;
  to_path?: string;
  base_hash?: string;
  content?: string;
  create_if_absent?: boolean;
  hash?: string;
  size?: number;
  media_type?: string;
}

/** The outcome of one op (D57: one per op, in order; a refusal blocks only its own path). */
export interface OpResult {
  mutation_id: number;
  result: ResultCode;
  seq?: number;
  head_hash?: string;
  path?: string;
  to_path?: string;
  base_hash?: string;
  head_deleted?: boolean;
  reason?: string;
}

export interface PushRequest {
  device: { id: string; name: string };
  ops: Op[];
}

export interface PushResponse {
  epoch: string;
  results: OpResult[];
}

export type LogKind = 'create' | 'update' | 'delete' | 'move' | 'restore' | 'blob';

/** One row of the append-only sync log. */
export interface LogEntry {
  seq: number;
  ts: number;
  device: string;
  path: string;
  from_path?: string;
  kind: LogKind;
  head_hash?: string;
  deleted?: boolean;
}

export interface SinceResponse {
  epoch: string;
  head_seq: number;
  ops: LogEntry[];
  more: boolean;
}

export interface SnapshotFile {
  path: string;
  kind: 'note' | 'attachment';
  head_hash: string;
  size: number;
  updated_at: number;
  deleted?: boolean;
}

/** GET /api/sync/snapshot?device= — next_mutation_id is D59, present when the request named a device. */
export interface SnapshotResponse {
  epoch: string;
  head_seq: number;
  files: SnapshotFile[];
  next_mutation_id?: number;
}

/** Raised by a Transport for an HTTP-level refusal: `gap` (409) is the one the client acts on. */
export class SyncError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'SyncError';
  }
}

// --- the replica (S8a: IndexedDB; the spike's tests: an in-memory implementation) ------------------------

/** One note in the local replica. A tombstone keeps `deleted: true` so a restore diff can see it (D58). */
export interface NoteRecord {
  path: string;
  hash: string;
  content: string;
  updatedAt: number;
  deleted: boolean;
  /**
   * False when the index row is here but the body is not held on this device (D39, D79). Absent means
   * held (a version-2 row keeps its body). The index is always whole; the body is the cache.
   */
  hasBody?: boolean;
  /** When this note was last opened on this device (ms), for LRU eviction of bodies (D44). */
  openedAt?: number;
  /** For a tombstone: when and on which device it was deleted, for the trash list (G3). */
  deletedAt?: number;
  deletedBy?: string;
  /** Tags as the server's list last reported them, so a medium device can filter offline (D79). */
  tags?: string[];
}

/** One attachment's index row in the replica (D79). Its bytes live in the `blobs` store and arrive only
 * on demand; the index row never carries them. */
export interface AttachmentRecord {
  path: string;
  hash: string;
  size: number;
  mediaType?: string;
  updatedAt: number;
  deleted: boolean;
}

export type IndexedLinkKind = 'wikilink' | 'embed' | 'mdlink';

/** One raw outgoing link in the device link index (D89). */
export interface IndexedLink {
  dst_raw: string;
  kind: IndexedLinkKind;
}

/** One live note's raw links and aliases in the device link index (D89). */
export interface LinkIndexRecord {
  path: string;
  aliases: string[];
  links: IndexedLink[];
}

export type OutboxStatus = 'pending' | 'conflict' | 'failed';

export interface ConflictDetail {
  base_hash: string;
  head_hash: string;
  head_deleted: boolean;
  reason?: string;
}

export interface OutboxEntry {
  seq: number;
  op: Op;
  status: OutboxStatus;
  conflict?: ConflictDetail;
  /** When the entry was queued (ms), for the old-outbox warning (D79). */
  createdAt?: number;
}

export interface Meta {
  deviceId: string;
  deviceName: string;
  lastMutationId: number;
  cursor: number;
  epoch: string;
  /** Fingerprint of the log entry at `cursor` (D60): a restored server can reuse seq numbers for
   *  different ops, and this is what tells the device its cursor still means what it applied. */
  cursorMark?: string;
}

/**
 * The replica operations the sync client needs. Every method runs inside a Replica transaction, so a local
 * write (the note and its outbox entry, ids and all) is one atomic commit, and nothing is held across
 * network I/O.
 */
export interface ReplicaTx {
  getMeta(): Promise<Meta | undefined>;
  putMeta(meta: Meta): Promise<void>;
  getNote(path: string): Promise<NoteRecord | undefined>;
  putNote(note: NoteRecord): Promise<void>;
  allNotes(): Promise<NoteRecord[]>;
  outbox(): Promise<OutboxEntry[]>;
  putOutbox(entry: OutboxEntry): Promise<void>;
  deleteOutbox(seq: number): Promise<void>;
  /** Attachment bytes in the replica's `blobs` store, by content hash. */
  getBlob(hash: string): Promise<Blob | undefined>;
  /** Bytes go in as an ArrayBuffer + media type: WebKit cannot put a Blob in an object store (S3c). */
  putBlob(hash: string, bytes: ArrayBuffer, type: string): Promise<void>;
  getAttachment(path: string): Promise<AttachmentRecord | undefined>;
  putAttachment(rec: AttachmentRecord): Promise<void>;
  allAttachments(): Promise<AttachmentRecord[]>;
  getLinkIndex(path: string): Promise<LinkIndexRecord | undefined>;
  putLinkIndex(rec: LinkIndexRecord): Promise<void>;
  deleteLinkIndex(path: string): Promise<void>;
  allLinkIndex(): Promise<LinkIndexRecord[]>;
}

export interface Replica {
  /** A read-only view. */
  read<T>(fn: (tx: ReplicaTx) => Promise<T>): Promise<T>;
  /** One atomic readwrite transaction: commit entirely or not at all. */
  transaction<T>(fn: (tx: ReplicaTx) => Promise<T>): Promise<T>;
}

/** One version row from GET /api/versions/{path} (docs/BUILD.md §4). */
export interface VersionRow {
  id: number;
  hash: string;
  size: number;
  ts: number;
  device: string;
  kind: string;
  parent_hash?: string;
}

/** POST /api/contents/batch: many note bodies in one response, the rest named missing. */
export interface BatchContentsResponse {
  contents: { hash: string; content: string }[];
  missing: string[];
}

/** The network half: the sync endpoints the client uses, plus batch bodies and attachment blobs. */
export interface Transport {
  push(req: PushRequest): Promise<PushResponse>;
  since(after: number, limit?: number): Promise<SinceResponse>;
  snapshot(deviceId: string): Promise<SnapshotResponse>;
  content(hash: string): Promise<string>;
  /** Many bodies at once (at most 100 hashes a call); used when a device hydrates a batch of notes. */
  contentsBatch(hashes: string[]): Promise<BatchContentsResponse>;
  /** One attachment's bytes; fetched on demand into the replica, never through the HTTP cache. */
  blob(hash: string): Promise<Blob>;
  /** Uploads an attachment's bytes by hash before its `blob.put` op is pushed. */
  putBlob(hash: string, bytes: Blob): Promise<void>;
}
