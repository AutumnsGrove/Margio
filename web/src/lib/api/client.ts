/**
 * The one typed API client module (docs/STANDARDS.md: components never call fetch themselves). Every
 * route in docs/BUILD.md §4 plus the update mailbox (D66), and the sync Transport the sync client pushes
 * through. No DOM, no Svelte.
 */
import type { TodayInfo } from '../app/daily';
import { SyncError } from '../sync/types';
import type {
  BatchContentsResponse,
  PushRequest,
  PushResponse,
  SinceResponse,
  SnapshotResponse,
  Transport,
  VersionRow,
} from '../sync/types';

export interface Status {
  version: string;
  notes: number;
  attachments: number;
  head_seq: number;
  schema_version: number;
}

export interface NoteSummary {
  path: string;
  hash: string;
  size: number;
  updated_at: number;
  title: string;
  tags: string[];
}

export interface NoteHead {
  path: string;
  hash: string;
  size: number;
  updated_at: number;
  content: string;
}

export interface LinkInfo {
  outgoing: { dst_raw: string; dst_path: string | null; kind: string }[];
  backlinks: { path: string; kind: string }[];
}

export interface SearchResult {
  path: string;
  title: string;
  snippet: string;
  score: number;
}

export interface SearchQuery {
  q: string;
  folder?: string;
  tag?: string;
  limit?: number;
}

/** One note the meaning index puts close to another (GET /api/related, S6b, D100). */
export interface RelatedNote {
  path: string;
  score: number;
}

export interface LinkIndexNote {
  path: string;
  aliases: string[];
  links: { dst_raw: string; kind: string }[];
}

export interface UpdateAvailable {
  current?: string;
  latest?: string;
  latest_digest?: string;
  checked_at?: string;
  update_available?: boolean;
}

export interface UpdateResult {
  status: string;
  detail?: string;
  target?: string;
  finished_at?: string;
}

export interface UpdateState {
  build: string;
  updater: 'installed' | 'not_installed';
  heartbeat?: string;
  requested: boolean;
  check: boolean;
  available?: UpdateAvailable;
  result?: UpdateResult;
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

interface ErrorBody {
  error?: { code?: string; message?: string };
}

export function noteHref(path: string): string {
  return (
    path
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/') || ''
  );
}

export interface ListNotesQuery {
  folder?: string;
  tag?: string;
  limit?: number;
  cursor?: string;
}

export interface InkApi {
  status(): Promise<Status>;
  today(): Promise<TodayInfo>;
  listNotes(q?: ListNotesQuery): Promise<{ notes: NoteSummary[]; next_cursor?: string }>;
  getNote(path: string): Promise<NoteHead>;
  links(path: string): Promise<LinkInfo>;
  search(q: SearchQuery): Promise<{ results: SearchResult[] }>;
  related(path: string, limit?: number): Promise<{ related: RelatedNote[] }>;
  linkIndex(): Promise<{ notes: LinkIndexNote[] }>;
  versions(path: string): Promise<{ versions: VersionRow[] }>;
  contentsBatch(hashes: string[]): Promise<BatchContentsResponse>;
  getBlob(hash: string): Promise<Blob>;
  putBlob(hash: string, bytes: Blob, mediaType?: string): Promise<void>;
  update(): Promise<UpdateState>;
  requestUpdate(action: 'update' | 'check'): Promise<void>;
  /** The sync client's network half. */
  transport: Transport;
}

/**
 * Every note, following `next_cursor` to the last page: the real vault is over 2,100 notes and one page
 * holds at most 1,000, so a single request would silently hide more than half of it (G6 audit).
 */
export async function listAllNotes(api: InkApi, pageSize = 1000): Promise<NoteSummary[]> {
  const all: NoteSummary[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 100; pages++) {
    const res = await api.listNotes({ limit: pageSize, cursor });
    all.push(...res.notes);
    if (!res.next_cursor || res.notes.length === 0) break;
    cursor = res.next_cursor;
  }
  return all;
}

export function createApi(fetchFn: FetchFn = fetch, onBuild?: (build: string) => void): InkApi {
  // Every /api/* response names the build the server is serving (G10); the shell compares it to its own
  // stamped build to know when a reload is due.
  function noteBuild(res: Response): void {
    const build = res.headers.get('X-Ink-Build');
    if (build && onBuild) onBuild(build);
  }

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const init: RequestInit = { method, headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      init.headers = { ...init.headers, 'Content-Type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    const res = await fetchFn(path, init);
    noteBuild(res);
    if (!res.ok) {
      let code = 'internal';
      let message = `request failed (${res.status})`;
      try {
        const parsed = (await res.json()) as ErrorBody;
        if (parsed.error?.code) code = parsed.error.code;
        if (parsed.error?.message) message = parsed.error.message;
      } catch {
        // not the JSON error shape: keep the generic message
      }
      throw new ApiError(code, res.status, message);
    }
    return (await res.json()) as T;
  }

  const transport: Transport = {
    async push(req: PushRequest): Promise<PushResponse> {
      return call<PushResponse>('POST', '/api/sync/push', req);
    },
    async since(after: number, limit = 200): Promise<SinceResponse> {
      return call<SinceResponse>('GET', `/api/sync/since?seq=${after}&limit=${limit}`);
    },
    async snapshot(deviceId: string): Promise<SnapshotResponse> {
      return call<SnapshotResponse>(
        'GET',
        `/api/sync/snapshot?device=${encodeURIComponent(deviceId)}`,
      );
    },
    async content(hash: string): Promise<string> {
      const res = await fetchFn(`/api/contents/${encodeURIComponent(hash)}`);
      noteBuild(res);
      if (!res.ok) {
        if (res.status === 409) throw new SyncError('gap');
        throw new ApiError('not_found', res.status, 'content not found');
      }
      return res.text();
    },
    contentsBatch,
    blob,
    putBlob,
  };

  async function contentsBatch(hashes: string[]): Promise<BatchContentsResponse> {
    return call<BatchContentsResponse>('POST', '/api/contents/batch', { hashes });
  }

  async function blob(hash: string): Promise<Blob> {
    const res = await fetchFn(`/api/blobs/${encodeURIComponent(hash)}`);
    noteBuild(res);
    if (!res.ok) throw new ApiError('not_found', res.status, 'blob not found');
    return res.blob();
  }

  async function putBlob(hash: string, bytes: Blob, mediaType?: string): Promise<void> {
    const res = await fetchFn(`/api/blobs/${encodeURIComponent(hash)}`, {
      method: 'PUT',
      headers: { 'Content-Type': mediaType ?? (bytes.type || 'application/octet-stream') },
      body: bytes,
    });
    noteBuild(res);
    if (!res.ok) throw new ApiError('invalid', res.status, 'blob upload failed');
  }

  return {
    status: () => call<Status>('GET', '/api/status'),
    today: () => call<TodayInfo>('GET', '/api/today'),
    listNotes: (q: ListNotesQuery = {}) => {
      const params = new URLSearchParams();
      if (q.folder) params.set('folder', q.folder);
      if (q.tag) params.set('tag', q.tag);
      if (q.limit) params.set('limit', String(q.limit));
      if (q.cursor) params.set('cursor', q.cursor);
      const qs = params.toString();
      return call<{ notes: NoteSummary[]; next_cursor?: string }>(
        'GET',
        `/api/notes${qs ? `?${qs}` : ''}`,
      );
    },
    getNote: (path: string) => call<NoteHead>('GET', `/api/notes/${noteHref(path)}`),
    links: (path: string) => call<LinkInfo>('GET', `/api/links/${noteHref(path)}`),
    search: (q: SearchQuery) => {
      const params = new URLSearchParams({ q: q.q });
      if (q.folder) params.set('folder', q.folder);
      if (q.tag) params.set('tag', q.tag);
      if (q.limit) params.set('limit', String(q.limit));
      return call<{ results: SearchResult[] }>('GET', `/api/search?${params.toString()}`);
    },
    related: (path: string, limit?: number) => {
      const params = new URLSearchParams({ path });
      if (limit) params.set('limit', String(limit));
      return call<{ related: RelatedNote[] }>('GET', `/api/related?${params.toString()}`);
    },
    linkIndex: () => call<{ notes: LinkIndexNote[] }>('GET', '/api/index/links'),
    versions: (path: string) =>
      call<{ versions: VersionRow[] }>('GET', `/api/versions/${noteHref(path)}`),
    contentsBatch,
    getBlob: blob,
    putBlob,
    update: () => call<UpdateState>('GET', '/api/update'),
    requestUpdate: async (action: 'update' | 'check') => {
      await call<{ requested: string }>('POST', '/api/update', { action });
    },
    transport,
  };
}
