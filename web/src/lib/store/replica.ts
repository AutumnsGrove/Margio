/**
 * The browser replica: the sync client's Replica over IndexedDB (docs/BUILD.md §5, S4's minimal half —
 * notes, outbox and meta; S8a adds the blobs store, the phone cache and the service worker).
 *
 * One module owns the database name, version and migrations. Each Replica call is one IndexedDB
 * transaction, so a local write (note + outbox entry + mutation id) commits entirely or not at all. The
 * callback only awaits IndexedDB requests and immediately-resolved promises (the synchronous hash): a real
 * macrotask inside the callback would let the transaction auto-commit early.
 */
import type {
  AttachmentRecord,
  LinkIndexRecord,
  Meta,
  NoteRecord,
  OutboxEntry,
  Replica,
  ReplicaTx,
} from '../sync/types';

export const DB_NAME = 'ink';
export const DB_VERSION = 4;

const STORES = ['notes', 'outbox', 'meta', 'blobs', 'attachments', 'links'] as const;

/**
 * Attachment bytes are stored in IndexedDB as an ArrayBuffer with their media type, not as a Blob:
 * WebKit refuses to put a Blob into an object store ("Error preparing Blob/File data to be stored in
 * object store", S3c). Older installs that stored a Blob directly still read back through storedBlob.
 */
interface StoredBlob {
  type: string;
  bytes: ArrayBuffer;
}

function storedBlob(raw: unknown): Blob | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw instanceof Blob) return raw;
  const rec = raw as StoredBlob;
  return new Blob([rec.bytes], { type: rec.type });
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexeddb request failed'));
  });
}

interface MetaRow {
  key: 'meta';
  value: Meta;
}

export class IdbReplica implements Replica {
  private constructor(private readonly db: IDBDatabase) {}

  /** Opens (and migrates) the replica database. `factory` lets tests hand in fake-indexeddb. */
  static open(name: string = DB_NAME, factory: IDBFactory = indexedDB): Promise<IdbReplica> {
    return new Promise((resolve, reject) => {
      const req = factory.open(name, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('notes'))
          db.createObjectStore('notes', { keyPath: 'path' });
        if (!db.objectStoreNames.contains('outbox'))
          db.createObjectStore('outbox', { keyPath: 'seq' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
        // Version 2 (S8a, G10): attachment bytes by content hash. Version 3 (S8b, D79): the attachment
        // index by path, while note rows gain the index/body split in place. Each check is by name, so a
        // v1 or v2 install keeps its notes, outbox, meta and blobs and only gains the new store.
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
        if (!db.objectStoreNames.contains('attachments')) {
          db.createObjectStore('attachments', { keyPath: 'path' });
        }
        // Version 4 (S5, D89): the device link index by source path, synced from GET /api/index/links.
        if (!db.objectStoreNames.contains('links')) {
          db.createObjectStore('links', { keyPath: 'path' });
        }
      };
      req.onsuccess = () => resolve(new IdbReplica(req.result));
      req.onerror = () => reject(req.error ?? new Error('indexeddb open failed'));
      req.onblocked = () => reject(new Error('indexeddb open blocked'));
    });
  }

  /** Closes the connection (tests, teardown). */
  close(): void {
    this.db.close();
  }

  /** Reads an attachment blob by its content hash (S8b syncs them; S8a only owns the store). */
  getBlob(hash: string): Promise<Blob | undefined> {
    return new Promise((resolve, reject) => {
      const req = this.db.transaction('blobs', 'readonly').objectStore('blobs').get(hash);
      req.onsuccess = () => resolve(storedBlob(req.result));
      req.onerror = () => reject(req.error ?? new Error('indexeddb blob read failed'));
    });
  }

  /** Stores an attachment blob under its content hash, idempotent by hash. */
  putBlob(hash: string, blob: Blob): Promise<void> {
    return blob.arrayBuffer().then(
      (bytes) =>
        new Promise<void>((resolve, reject) => {
          const tx = this.db.transaction('blobs', 'readwrite');
          tx.objectStore('blobs').put({ type: blob.type, bytes } satisfies StoredBlob, hash);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('indexeddb blob write failed'));
        }),
    );
  }

  /** One attachment's index row (D79); its bytes stay in the `blobs` store. */
  getAttachment(path: string): Promise<AttachmentRecord | undefined> {
    return new Promise((resolve, reject) => {
      const req = this.db
        .transaction('attachments', 'readonly')
        .objectStore('attachments')
        .get(path);
      req.onsuccess = () => resolve(req.result as AttachmentRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error('indexeddb attachment read failed'));
    });
  }

  allAttachments(): Promise<AttachmentRecord[]> {
    return new Promise((resolve, reject) => {
      const req = this.db
        .transaction('attachments', 'readonly')
        .objectStore('attachments')
        .getAll();
      req.onsuccess = () => resolve(req.result as AttachmentRecord[]);
      req.onerror = () => reject(req.error ?? new Error('indexeddb attachment read failed'));
    });
  }

  read<T>(fn: (tx: ReplicaTx) => Promise<T>): Promise<T> {
    return this.run('readonly', fn);
  }

  transaction<T>(fn: (tx: ReplicaTx) => Promise<T>): Promise<T> {
    return this.run('readwrite', fn);
  }

  private async run<T>(mode: IDBTransactionMode, fn: (tx: ReplicaTx) => Promise<T>): Promise<T> {
    const idb = this.db.transaction([...STORES], mode);
    const done = new Promise<void>((resolve, reject) => {
      idb.oncomplete = () => resolve();
      idb.onerror = () => reject(idb.error ?? new Error('indexeddb transaction failed'));
      idb.onabort = () => reject(idb.error ?? new Error('indexeddb transaction aborted'));
    });
    const store = (name: (typeof STORES)[number]) => idb.objectStore(name);
    const tx: ReplicaTx = {
      getMeta: async () => {
        const row = (await request(store('meta').get('meta'))) as MetaRow | undefined;
        return row?.value;
      },
      putMeta: async (meta) => {
        await request(store('meta').put({ key: 'meta', value: meta } satisfies MetaRow));
      },
      getNote: async (path) => (await request(store('notes').get(path))) as NoteRecord | undefined,
      putNote: async (note) => {
        await request(store('notes').put(note));
      },
      allNotes: async () => (await request(store('notes').getAll())) as NoteRecord[],
      outbox: async () => {
        const rows = (await request(store('outbox').getAll())) as OutboxEntry[];
        return rows.sort((a, b) => a.seq - b.seq);
      },
      putOutbox: async (entry) => {
        await request(store('outbox').put(entry));
      },
      deleteOutbox: async (seq) => {
        await request(store('outbox').delete(seq));
      },
      getBlob: async (hash) => storedBlob(await request(store('blobs').get(hash))),
      putBlob: async (hash, bytes, type) => {
        await request(store('blobs').put({ type, bytes } satisfies StoredBlob, hash));
      },
      getAttachment: async (path) =>
        (await request(store('attachments').get(path))) as AttachmentRecord | undefined,
      putAttachment: async (rec) => {
        await request(store('attachments').put(rec));
      },
      allAttachments: async () =>
        (await request(store('attachments').getAll())) as AttachmentRecord[],
      getLinkIndex: async (path) =>
        (await request(store('links').get(path))) as LinkIndexRecord | undefined,
      putLinkIndex: async (rec) => {
        await request(store('links').put(rec));
      },
      deleteLinkIndex: async (path) => {
        await request(store('links').delete(path));
      },
      allLinkIndex: async () => (await request(store('links').getAll())) as LinkIndexRecord[],
    };
    let result: T;
    try {
      result = await fn(tx);
    } catch (err) {
      try {
        idb.abort();
      } catch {
        // already finished
      }
      await done.catch(() => {});
      throw err;
    }
    await done;
    return result;
  }
}

/** A fresh device id: the replica's identity is persisted per device (D59, docs/BUILD.md §5). */
export function newDeviceId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
