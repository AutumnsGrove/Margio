import { describe, expect, it } from 'vitest';
import { shellConformance } from '@autumnsgrove/shell/conformance';

import {
  SHELL_CACHE_PREFIX,
  SHELL_URL,
  activate,
  assetResponse,
  cacheNameFor,
  isNeverCached,
  navigateResponse,
  policy,
  precache,
  refreshShell,
  revalidate,
  routeRequest,
  shellPaths,
  type ShellBuild,
  type ShellCache,
  type ShellCaches,
  type ShellEnv,
} from './shell';

const ORIGIN = 'https://ink.example.test';

const build: ShellBuild = {
  version: 'rev-1',
  immutable: ['_app/immutable/entry/app.abc123.js', '_app/immutable/entry/start.def456.js'],
  assets: ['manifest.webmanifest', 'icon-192.png', 'favicon.svg'],
};

/** An in-memory Cache that records every put, so a test can pin exactly what the worker cached. */
class FakeCache implements ShellCache {
  entries = new Map<string, Response>();
  /** A key whose put throws, so a test can fail a write half way through an install. */
  failPut: string | null = null;
  async match(key: string, options?: { ignoreVary?: boolean }): Promise<Response | undefined> {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    // Every response here says Vary: Accept-Encoding, as the Go server's does: a lookup without ignoreVary
    // has no such header to compare against and misses, which is the bug the flag exists to prevent.
    if (hit.headers.has('vary') && !options?.ignoreVary) return undefined;
    return hit.clone();
  }
  async put(key: string, response: Response): Promise<void> {
    if (this.failPut === key) throw new Error(`disk full: ${key}`);
    this.entries.set(key, response.clone());
  }
  keys(): string[] {
    return [...this.entries.keys()].sort();
  }
  peek(key: string): Response | undefined {
    return this.entries.get(key);
  }
}

/** The named caches, in creation order as CacheStorage.keys() promises. */
class FakeCaches implements ShellCaches {
  caches = new Map<string, FakeCache>();
  order: string[] = [];
  /** Handed to every cache this opens, so a test can make one key's write fail. */
  failPut: string | null = null;
  async open(name: string): Promise<ShellCache> {
    if (!this.caches.has(name)) {
      this.caches.set(name, new FakeCache());
      this.order.push(name);
    }
    const cache = this.caches.get(name)!;
    if (this.failPut !== null) cache.failPut = this.failPut;
    return cache;
  }
  async keys(): Promise<string[]> {
    return [...this.order];
  }
  async delete(name: string): Promise<boolean> {
    this.order = this.order.filter((key) => key !== name);
    return this.caches.delete(name);
  }
  seed(name: string, entries: Record<string, string>): FakeCache {
    const cache = new FakeCache();
    for (const [key, body] of Object.entries(entries)) {
      cache.entries.set(key, new Response(body, { headers: { vary: 'Accept-Encoding' } }));
    }
    this.caches.set(name, cache);
    this.order.push(name);
    return cache;
  }
}

interface FakeServer {
  files: Map<string, string>;
  down: boolean;
  calls: string[];
  csp: string;
}

function fakeEnv(server: FakeServer) {
  const notified: string[] = [];
  const caches = new FakeCaches();
  const env: ShellEnv = {
    caches,
    fetch: async (input: string, init?: RequestInit) => {
      server.calls.push(`${input}${init?.cache ? `:${init.cache}` : ''}`);
      if (server.down) throw new TypeError('offline');
      const body = server.files.get(input);
      if (body === undefined) return new Response('not found', { status: 404 });
      const type = input === SHELL_URL ? 'text/html; charset=utf-8' : 'application/octet-stream';
      // Vary as the Go server's gzip middleware sets it.
      const headers: Record<string, string> = { 'Content-Type': type, Vary: 'Accept-Encoding' };
      if (input === SHELL_URL) {
        headers['Content-Security-Policy'] = server.csp;
        headers['X-Content-Type-Options'] = 'nosniff';
        headers['Referrer-Policy'] = 'no-referrer';
      }
      return new Response(body, { status: 200, headers });
    },
    notify: (message) => notified.push(message.type),
  };
  return { env, caches, server, notified };
}

function serverWithShell(): FakeServer {
  const files = new Map<string, string>();
  for (const path of shellPaths(build)) {
    files.set(
      path,
      path === SHELL_URL
        ? '<!doctype html><meta name="ink-shell-build" content="r1">'
        : `body of ${path}`,
    );
  }
  return { files, down: false, calls: [], csp: "default-src 'self'; script-src 'self'" };
}

describe("the shell cache's policy", () => {
  for (const { name, fn } of shellConformance(policy)) it(name, fn);

  it('names the API and the health probe as Ink data, and no handler touches them', () => {
    expect(policy.cachePrefix).toBe(SHELL_CACHE_PREFIX);
    expect([...policy.dataPaths].sort()).toEqual(['/api', '/healthz']);
    expect(isNeverCached('/api/contents/abc123')).toBe(true);
    expect(isNeverCached('/healthz')).toBe(true);
    expect(isNeverCached('/notes')).toBe(false);
  });
});

describe('the shell precache list', () => {
  it('happy: holds the shell and the build assets, and nothing from the API', () => {
    const paths = shellPaths(build);
    expect(paths).toContain(SHELL_URL);
    expect(paths).toContain('/_app/immutable/entry/app.abc123.js');
    expect(paths).toContain('/manifest.webmanifest');
    for (const p of paths) {
      expect(p.startsWith('/api')).toBe(false);
      expect(p).not.toBe('/healthz');
    }
  });

  it('happy: the cache name turns over with the build, including app.html and static changes', () => {
    const a = cacheNameFor(build);
    expect(a.startsWith(SHELL_CACHE_PREFIX)).toBe(true);
    expect(cacheNameFor({ ...build, immutable: [...build.immutable] })).toBe(a);
    // A renamed hashed asset is a new build.
    expect(
      cacheNameFor({ ...build, immutable: [...build.immutable, '_app/immutable/x.zzz.js'] }),
    ).not.toBe(a);
    // A change to the shell or a static file (same paths, new digest) is a new build too — the bug this
    // cache name used to have, when it hashed only the immutable asset names.
    expect(cacheNameFor({ ...build, version: 'rev-2' })).not.toBe(a);
  });
});

describe('what the worker will handle', () => {
  it('happy: a navigation is answered with the shell, a built file from the cache', () => {
    expect(
      routeRequest({ method: 'GET', url: `${ORIGIN}/`, mode: 'navigate' }, ORIGIN, build),
    ).toBe('shell');
    expect(
      routeRequest(
        { method: 'GET', url: `${ORIGIN}/notes/some-note`, mode: 'navigate' },
        ORIGIN,
        build,
      ),
    ).toBe('shell');
    expect(
      routeRequest(
        { method: 'GET', url: `${ORIGIN}/_app/immutable/entry/app.abc123.js`, mode: 'no-cors' },
        ORIGIN,
        build,
      ),
    ).toBe('asset');
  });

  it('happy: a chunk this build does not list is looked for in the previous build', () => {
    expect(
      routeRequest(
        { method: 'GET', url: `${ORIGIN}/_app/immutable/chunks/old-build.js`, mode: 'no-cors' },
        ORIGIN,
        build,
      ),
    ).toBe('previous');
  });

  it('bad: the API, the health probe, note content, blobs and sockets are never handled', () => {
    for (const path of [
      '/api/notes',
      '/api/notes/Notes%2Fslow.md',
      '/api/contents/abc123',
      '/api/blobs/abc123',
      '/api/sync/push',
      '/api/update',
      '/api',
      '/healthz',
    ]) {
      expect(
        routeRequest({ method: 'GET', url: `${ORIGIN}${path}`, mode: 'cors' }, ORIGIN, build),
        path,
      ).toBe('network');
    }
  });

  it('bad: writes, ranges, cross-origin requests and unknown paths are left to the browser', () => {
    for (const request of [
      { method: 'POST', url: `${ORIGIN}/api/sync/push`, mode: 'cors' },
      { method: 'PUT', url: `${ORIGIN}/_app/immutable/x.js`, mode: 'cors' },
      { method: 'GET', url: 'https://elsewhere.test/', mode: 'navigate' },
      { method: 'GET', url: `${ORIGIN}/random.txt`, mode: 'cors' },
      {
        method: 'GET',
        url: `${ORIGIN}/_app/immutable/x.js`,
        mode: 'cors',
        headers: new Headers({ range: 'bytes=0-1' }),
      },
    ]) {
      expect(routeRequest(request, ORIGIN, build), JSON.stringify(request)).toBe('network');
    }
  });
});

describe('precaching the shell', () => {
  it('happy: caches the shell and every build asset under the build’s cache name', async () => {
    const server = serverWithShell();
    const { env, caches } = fakeEnv(server);
    await precache(env, build);
    const cache = caches.caches.get(cacheNameFor(build));
    expect(cache?.keys()).toEqual(shellPaths(build).sort());
    expect(await (await cache?.match(SHELL_URL, { ignoreVary: true }))?.text()).toContain(
      'ink-shell-build',
    );
  });

  it('sad: a failed fetch fails the install and leaves no cache behind', async () => {
    const server = serverWithShell();
    server.files.delete('/icon-192.png');
    const { env, caches } = fakeEnv(server);
    await expect(precache(env, build)).rejects.toThrow(/icon-192\.png/);
    // An empty cache would be kept by the next activation as the newest previous build and the real one
    // dropped, which is what pages still open on the old build need for their hashed chunks.
    expect(caches.caches.has(cacheNameFor(build))).toBe(false);
  });

  it('sad: a failed write also leaves no cache behind', async () => {
    const server = serverWithShell();
    const { env, caches } = fakeEnv(server);
    caches.failPut = '/icon-192.png';
    await expect(precache(env, build)).rejects.toThrow(/disk full/);
    expect(caches.caches.has(cacheNameFor(build))).toBe(false);
  });
});

describe('serving the shell offline', () => {
  it('happy: a navigation with no network serves the cached shell', async () => {
    const server = serverWithShell();
    const { env } = fakeEnv(server);
    await precache(env, build);
    server.down = true;
    const res = await navigateResponse(env, build, () => {});
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('ink-shell-build');
  });

  it('happy: an online navigation serves the cached shell at once and revalidates behind it', async () => {
    const server = serverWithShell();
    const { env, caches, notified } = fakeEnv(server);
    await precache(env, build);
    server.files.set(SHELL_URL, '<!doctype html><meta name="ink-shell-build" content="r2">');
    const pending: Promise<unknown>[] = [];
    const res = await navigateResponse(env, build, (p) => pending.push(p));
    expect(await res.text()).toContain('content="r1"');
    await Promise.all(pending);
    const cache = caches.caches.get(cacheNameFor(build));
    expect(await (await cache?.match(SHELL_URL, { ignoreVary: true }))?.text()).toContain(
      'content="r2"',
    );
    expect(notified).toEqual(['shell-updated']);
  });

  it('happy: a revalidated shell keeps the server security headers in the cache', async () => {
    const server = serverWithShell();
    const { env, caches } = fakeEnv(server);
    await precache(env, build);
    server.files.set(SHELL_URL, '<!doctype html><meta name="ink-shell-build" content="r2">');
    server.csp = "default-src 'self'; script-src 'self' 'sha256-new'";
    await revalidate(env, build);
    const cached = await caches.caches
      .get(cacheNameFor(build))
      ?.match(SHELL_URL, { ignoreVary: true });
    expect(cached?.headers.get('content-security-policy')).toBe(server.csp);
    expect(cached?.headers.get('x-content-type-options')).toBe('nosniff');
    expect(cached?.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('happy: a shell whose body is unchanged but whose headers changed is refreshed', async () => {
    const server = serverWithShell();
    const { env, caches, notified } = fakeEnv(server);
    await precache(env, build);
    server.csp = "default-src 'self'; script-src 'self' 'sha256-tighter'";
    expect(await revalidate(env, build)).toBe(true);
    const cached = await caches.caches
      .get(cacheNameFor(build))
      ?.match(SHELL_URL, { ignoreVary: true });
    expect(cached?.headers.get('content-security-policy')).toBe(server.csp);
    expect(notified).toEqual(['shell-updated']);
  });

  it('happy: an unchanged shell is not rewritten and not announced', async () => {
    const server = serverWithShell();
    const { env, notified } = fakeEnv(server);
    await precache(env, build);
    await revalidate(env, build);
    expect(notified).toEqual([]);
  });

  it('sad: a first visit with the network down rejects, and nothing is cached', async () => {
    const server = serverWithShell();
    server.down = true;
    const { env, caches } = fakeEnv(server);
    await expect(navigateResponse(env, build, () => {})).rejects.toThrow('offline');
    expect(caches.caches.get(cacheNameFor(build))?.keys() ?? []).toEqual([]);
  });

  it('sad: a failed revalidation keeps the cached shell and does not announce an update', async () => {
    const server = serverWithShell();
    const { env, caches, notified } = fakeEnv(server);
    await precache(env, build);
    server.down = true;
    expect(await revalidate(env, build)).toBe(false);
    const cached = await caches.caches
      .get(cacheNameFor(build))
      ?.match(SHELL_URL, { ignoreVary: true });
    expect(await cached?.text()).toContain('content="r1"');
    expect(notified).toEqual([]);
  });

  it('happy: refresh-shell fetches the new shell now, so the reload after the banner lands on it', async () => {
    const server = serverWithShell();
    const { env, caches, notified } = fakeEnv(server);
    await precache(env, build);
    server.files.set(SHELL_URL, '<!doctype html><meta name="ink-shell-build" content="r3">');
    expect(await refreshShell(env, build)).toBe(true);
    const cached = await caches.caches
      .get(cacheNameFor(build))
      ?.match(SHELL_URL, { ignoreVary: true });
    expect(await cached?.text()).toContain('content="r3"');
    expect(notified).toEqual(['shell-updated']);
  });
});

describe('shell assets', () => {
  it('happy: an asset is served from the cache without touching the network', async () => {
    const server = serverWithShell();
    const { env } = fakeEnv(server);
    await precache(env, build);
    server.calls.length = 0;
    const res = await assetResponse(env, build, '/favicon.svg');
    expect(await res.text()).toBe('body of /favicon.svg');
    expect(server.calls).toEqual([]);
  });

  it('happy: a chunk from the previous build is served from the kept previous cache', async () => {
    const server = serverWithShell();
    const { env, caches } = fakeEnv(server);
    const previous = cacheNameFor(build);
    caches.seed(previous, { '/_app/immutable/chunks/old-build.js': 'old chunk body' });
    const next: ShellBuild = { ...build, version: 'rev-2' };
    server.calls.length = 0;
    const res = await assetResponse(env, next, '/_app/immutable/chunks/old-build.js');
    expect(await res.text()).toBe('old chunk body');
    expect(server.calls).toEqual([]);
  });

  it('sad: an asset missing from every cache is fetched from the network and never written back', async () => {
    const server = serverWithShell();
    const { env, caches } = fakeEnv(server);
    const res = await assetResponse(env, build, '/icon-192.png');
    expect(await res.text()).toBe('body of /icon-192.png');
    expect(caches.caches.get(cacheNameFor(build))?.keys() ?? []).toEqual([]);
  });
});

describe('activation', () => {
  it('keeps the newest previous build, drops older ones and leaves a foreign cache alone', async () => {
    const server = serverWithShell();
    const { env, caches } = fakeEnv(server);
    const oldest = `${SHELL_CACHE_PREFIX}0000`;
    const previous = `${SHELL_CACHE_PREFIX}rev-0`;
    const foreign = 'another-app-shell-1';
    caches.seed(oldest, { '/': 'old' });
    caches.seed(previous, { '/': 'previous' });
    caches.seed(foreign, { '/': 'foreign' });
    await precache(env, build);
    await activate(env, build);
    expect((await caches.keys()).sort()).toEqual([previous, cacheNameFor(build), foreign].sort());
  });
});
