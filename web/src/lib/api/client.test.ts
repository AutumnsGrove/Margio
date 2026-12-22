import { describe, expect, it } from 'vitest';

import { ApiError, createApi, listAllNotes, noteHref, type FetchFn } from './client';

interface Call {
  url: string;
  method: string;
  body?: string;
}

function fakeFetch(responses: Record<string, { status?: number; json?: unknown; text?: string }>): {
  fetch: FetchFn;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
    const entry = responses[url];
    if (!entry) return new Response('no route', { status: 404 });
    const status = entry.status ?? 200;
    if (entry.text !== undefined) return new Response(entry.text, { status });
    return new Response(JSON.stringify(entry.json ?? {}), { status });
  };
  return { fetch: fetchFn, calls };
}

describe('noteHref', () => {
  it('escapes each path segment, keeping the slashes', () => {
    expect(noteHref('Projects/ink notes/a#b.md')).toBe('Projects/ink%20notes/a%23b.md');
  });
});

describe('the api client', () => {
  it('fetches the status and the notes list with query parameters', async () => {
    const { fetch, calls } = fakeFetch({
      '/api/status': {
        json: { version: 'r99.abc1234', notes: 2, attachments: 0, head_seq: 7, schema_version: 1 },
      },
      '/api/notes?tag=work&limit=5': {
        json: {
          notes: [{ path: 'a.md', hash: 'h', size: 1, updated_at: 2, title: 'a', tags: [] }],
        },
      },
    });
    const api = createApi(fetch);
    expect((await api.status()).version).toBe('r99.abc1234');
    const list = await api.listNotes({ tag: 'work', limit: 5 });
    expect(list.notes[0].path).toBe('a.md');
    expect(calls.map((c) => c.url)).toEqual(['/api/status', '/api/notes?tag=work&limit=5']);
  });

  it('encodes a note path in the URL for getNote and links', async () => {
    const { fetch, calls } = fakeFetch({
      '/api/notes/Projects/my%20note.md': {
        json: { path: 'Projects/my note.md', hash: 'h', size: 2, updated_at: 1, content: '# Hi' },
      },
      '/api/links/Projects/my%20note.md': { json: { outgoing: [], backlinks: [] } },
    });
    const api = createApi(fetch);
    expect((await api.getNote('Projects/my note.md')).content).toBe('# Hi');
    await api.links('Projects/my note.md');
    expect(calls[0].url).toBe('/api/notes/Projects/my%20note.md');
  });

  it('turns an error body into an ApiError with its code and status', async () => {
    const { fetch } = fakeFetch({
      '/api/notes/missing.md': {
        status: 404,
        json: { error: { code: 'not_found', message: 'node missing' } },
      },
    });
    const api = createApi(fetch);
    await expect(api.getNote('missing.md')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'not_found',
      status: 404,
      message: 'node missing',
    });
    await expect(api.getNote('missing.md')).rejects.toBeInstanceOf(ApiError);
  });

  it('keeps a generic message when the error body is not the JSON shape', async () => {
    const { fetch } = fakeFetch({ '/api/status': { status: 500, text: 'boom' } });
    const api = createApi(fetch);
    await expect(api.status()).rejects.toMatchObject({ code: 'internal', status: 500 });
  });

  it('reads the update state and posts an update request', async () => {
    const { fetch, calls } = fakeFetch({
      '/api/update': {
        json: { build: 'r99.abc1234', updater: 'installed', requested: false, check: false },
      },
    });
    const api = createApi(fetch);
    // POST shares the path; the fake answers both with the same JSON, which is enough to check the call.
    expect((await api.update()).build).toBe('r99.abc1234');
    await api.requestUpdate('update');
    expect(calls[1]).toMatchObject({
      url: '/api/update',
      method: 'POST',
      body: '{"action":"update"}',
    });
  });

  it('implements the sync transport routes', async () => {
    const { fetch, calls } = fakeFetch({
      '/api/sync/since?seq=4&limit=200': {
        json: { epoch: 'e', head_seq: 4, ops: [], more: false },
      },
      '/api/sync/snapshot?device=dev-1': { json: { epoch: 'e', head_seq: 0, files: [] } },
      '/api/sync/push': { json: { epoch: 'e', results: [] } },
      '/api/contents/abc': { text: '# body' },
    });
    const api = createApi(fetch);
    expect((await api.transport.since(4)).head_seq).toBe(4);
    await api.transport.snapshot('dev-1');
    await api.transport.push({ device: { id: 'dev-1', name: 'Laptop' }, ops: [] });
    expect(await api.transport.content('abc')).toBe('# body');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/sync/since?seq=4&limit=200',
      'GET /api/sync/snapshot?device=dev-1',
      'POST /api/sync/push',
      'GET /api/contents/abc',
    ]);
  });

  it('marks a 409 content fetch as a sync gap', async () => {
    const { fetch } = fakeFetch({ '/api/contents/abc': { status: 409, text: 'gap' } });
    const api = createApi(fetch);
    await expect(api.transport.content('abc')).rejects.toMatchObject({
      name: 'SyncError',
      code: 'gap',
    });
  });
});

describe('the build header (G10)', () => {
  it('happy: reports the build the server names on api responses and content fetches', async () => {
    const builds: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      const headers = new Headers({ 'X-Ink-Build': 'r2.new' });
      if (url === '/api/contents/abc') return new Response('# body', { headers });
      return new Response(
        JSON.stringify({
          version: 'r2.new',
          notes: 0,
          attachments: 0,
          head_seq: 0,
          schema_version: 1,
        }),
        { headers },
      );
    };
    const api = createApi(fetchFn, (build) => builds.push(build));
    await api.status();
    await api.transport.content('abc');
    expect(builds).toEqual(['r2.new', 'r2.new']);
  });

  it('sad: a response without the header reports nothing and does not fail the call', async () => {
    const builds: string[] = [];
    const fetchFn: FetchFn = async () =>
      new Response(
        JSON.stringify({
          version: 'dev',
          notes: 0,
          attachments: 0,
          head_seq: 0,
          schema_version: 1,
        }),
      );
    const api = createApi(fetchFn, (build) => builds.push(build));
    expect((await api.status()).version).toBe('dev');
    expect(builds).toEqual([]);
  });
});

describe('listAllNotes', () => {
  it('follows next_cursor until the last page', async () => {
    const { fetch, calls } = fakeFetch({
      '/api/notes?limit=2': {
        json: {
          notes: [
            { path: 'a.md', hash: 'h', size: 1, updated_at: 3, title: 'a', tags: [] },
            { path: 'b.md', hash: 'h', size: 1, updated_at: 2, title: 'b', tags: [] },
          ],
          next_cursor: 'c2',
        },
      },
      '/api/notes?limit=2&cursor=c2': {
        json: {
          notes: [{ path: 'c.md', hash: 'h', size: 1, updated_at: 1, title: 'c', tags: [] }],
          next_cursor: 'c3',
        },
      },
      '/api/notes?limit=2&cursor=c3': { json: { notes: [] } },
    });
    const api = createApi(fetch);
    const notes = await listAllNotes(api, 2);
    expect(notes.map((n) => n.path)).toEqual(['a.md', 'b.md', 'c.md']);
    expect(calls.map((c) => c.url)).toEqual([
      '/api/notes?limit=2',
      '/api/notes?limit=2&cursor=c2',
      '/api/notes?limit=2&cursor=c3',
    ]);
  });

  it('stops when a single page has no cursor', async () => {
    const { fetch, calls } = fakeFetch({
      '/api/notes?limit=1000': {
        json: {
          notes: [{ path: 'only.md', hash: 'h', size: 1, updated_at: 1, title: 'only', tags: [] }],
        },
      },
    });
    const api = createApi(fetch);
    expect((await listAllNotes(api)).map((n) => n.path)).toEqual(['only.md']);
    expect(calls).toHaveLength(1);
  });
});
