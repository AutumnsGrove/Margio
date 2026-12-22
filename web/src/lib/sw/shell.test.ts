import { describe, expect, it } from 'vitest';

import {
  SHELL_CACHE_PREFIX,
  SHELL_URL,
  assetResponse,
  cacheNameFor,
  navigateResponse,
  precache,
  refreshShell,
  revalidate,
  routeRequest,
  shellPaths,
  type ShellEnv,
  type ShellManifest,
} from './shell';

const ORIGIN = 'https://ink.example.test';

const manifest: ShellManifest = {
  immutable: ['_app/immutable/entry/app.abc123.js', '_app/immutable/entry/start.def456.js'],
  assets: ['manifest.webmanifest', 'icon-192.png', 'favicon.svg'],
};

/** An in-memory Cache that records every put, so a test can pin exactly what the worker cached. */
class FakeCache {
  entries = new Map<string, Response>();
  async match(key: string): Promise<Response | undefined> {
    const hit = this.entries.get(key);
    return hit ? hit.clone() : undefined;
  }
  async put(key: string, response: Response): Promise<void> {
    this.entries.set(key, response.clone());
  }
  keys(): string[] {
    return [...this.entries.keys()].sort();
  }
}

interface FakeServer {
  files: Map<string, string>;
  down: boolean;
  calls: string[];
  csp: string;
}

function fakeEnv(server: FakeServer, cache = new FakeCache()) {
  const notified: string[] = [];
  const env: ShellEnv = {
    openCache: async () => cache,
    fetch: async (input: string, init?: RequestInit) => {
      server.calls.push(`${input}${init?.cache ? `:${init.cache}` : ''}`);
      if (server.down) throw new TypeError('offline');
      const body = server.files.get(input);
      if (body === undefined) return new Response('not found', { status: 404 });
      const type = input === SHELL_URL ? 'text/html; charset=utf-8' : 'application/octet-stream';
      const headers: Record<string, string> = { 'Content-Type': type };
      if (input === SHELL_URL) {
        headers['Content-Security-Policy'] = server.csp;
        headers['X-Content-Type-Options'] = 'nosniff';
        headers['Referrer-Policy'] = 'no-referrer';
      }
      return new Response(body, { status: 200, headers });
    },
    notify: (message) => notified.push(message.type),
  };
  return { env, cache, server, notified };
}

function serverWithShell(): FakeServer {
  const files = new Map<string, string>();
  for (const path of shellPaths(manifest)) {
    files.set(
      path,
      path === SHELL_URL
        ? '<!doctype html><meta name="ink-shell-build" content="r1">'
        : `body of ${path}`,
    );
  }
  return { files, down: false, calls: [], csp: "default-src 'self'; script-src 'self'" };
}

describe('the shell precache list', () => {
  it('happy: holds the shell and the build assets, and nothing from the API', () => {
    const paths = shellPaths(manifest);
    expect(paths).toContain(SHELL_URL);
    expect(paths).toContain('/_app/immutable/entry/app.abc123.js');
    expect(paths).toContain('/manifest.webmanifest');
    for (const p of paths) {
      expect(p.startsWith('/api')).toBe(false);
      expect(p).not.toBe('/healthz');
    }
  });

  it('happy: the cache name is versioned with the build', () => {
    const a = cacheNameFor(manifest);
    expect(a.startsWith(SHELL_CACHE_PREFIX)).toBe(true);
    expect(cacheNameFor({ ...manifest, immutable: [...manifest.immutable] })).toBe(a);
    const next = cacheNameFor({
      ...manifest,
      immutable: ['_app/immutable/entry/app.zzz999.js', manifest.immutable[1]],
    });
    expect(next).not.toBe(a);
  });
});

describe('what the worker will handle', () => {
  it('happy: a navigation and a shell asset are handled', () => {
    expect(
      routeRequest({ method: 'GET', url: `${ORIGIN}/`, mode: 'navigate' }, ORIGIN, manifest),
    ).toBe('navigate');
    expect(
      routeRequest(
        { method: 'GET', url: `${ORIGIN}/notes/some-note`, mode: 'navigate' },
        ORIGIN,
        manifest,
      ),
    ).toBe('navigate');
    expect(
      routeRequest(
        {
          method: 'GET',
          url: `${ORIGIN}/_app/immutable/entry/app.abc123.js`,
          mode: 'no-cors',
        },
        ORIGIN,
        manifest,
      ),
    ).toBe('asset');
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
        routeRequest({ method: 'GET', url: `${ORIGIN}${path}`, mode: 'cors' }, ORIGIN, manifest),
        path,
      ).toBe('never');
    }
  });

  it('bad: writes, cross-origin requests and unknown same-origin paths are left to the browser', () => {
    expect(
      routeRequest(
        { method: 'POST', url: `${ORIGIN}/api/sync/push`, mode: 'cors' },
        ORIGIN,
        manifest,
      ),
    ).toBe('never');
    expect(
      routeRequest(
        { method: 'PUT', url: `${ORIGIN}/_app/immutable/x.js`, mode: 'cors' },
        ORIGIN,
        manifest,
      ),
    ).toBe('never');
    expect(
      routeRequest(
        { method: 'GET', url: 'https://elsewhere.test/', mode: 'navigate' },
        ORIGIN,
        manifest,
      ),
    ).toBe('never');
    expect(
      routeRequest({ method: 'GET', url: `${ORIGIN}/random.txt`, mode: 'cors' }, ORIGIN, manifest),
    ).toBe('pass');
  });
});

describe('precaching the shell', () => {
  it('happy: caches the shell and every build asset', async () => {
    const server = serverWithShell();
    const { env, cache } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    expect(cache.keys()).toEqual(shellPaths(manifest).sort());
    expect(await (await cache.match(SHELL_URL))?.text()).toContain('ink-shell-build');
  });

  it('sad: a failed fetch fails the install instead of half-caching a shell', async () => {
    const server = serverWithShell();
    server.files.delete('/icon-192.png');
    const { env } = fakeEnv(server);
    await expect(precache(env, shellPaths(manifest))).rejects.toThrow(/icon-192\.png/);
  });
});

describe('serving the shell offline', () => {
  it('happy: a navigation with no network serves the cached shell', async () => {
    const server = serverWithShell();
    const { env } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    server.down = true;
    const res = await navigateResponse(env, () => {});
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('ink-shell-build');
  });

  it('happy: an online navigation serves the cached shell at once and revalidates behind it', async () => {
    const server = serverWithShell();
    const { env, cache, notified } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    server.files.set(SHELL_URL, '<!doctype html><meta name="ink-shell-build" content="r2">');
    const pending: Promise<unknown>[] = [];
    const res = await navigateResponse(env, (p) => pending.push(p));
    expect(await res.text()).toContain('content="r1"');
    await Promise.all(pending);
    expect(await (await cache.match(SHELL_URL))?.text()).toContain('content="r2"');
    expect(notified).toEqual(['shell-updated']);
  });

  it('happy: a revalidated shell keeps the server security headers in the cache', async () => {
    const server = serverWithShell();
    const { env, cache } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    server.files.set(SHELL_URL, '<!doctype html><meta name="ink-shell-build" content="r2">');
    server.csp = "default-src 'self'; script-src 'self' 'sha256-new'";
    await revalidate(env);
    const cached = await cache.match(SHELL_URL);
    expect(cached?.headers.get('content-security-policy')).toBe(server.csp);
    expect(cached?.headers.get('x-content-type-options')).toBe('nosniff');
    expect(cached?.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('happy: a shell whose body is unchanged but whose headers changed is refreshed', async () => {
    const server = serverWithShell();
    const { env, cache, notified } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    server.csp = "default-src 'self'; script-src 'self' 'sha256-tighter'";
    expect(await revalidate(env)).toBe(true);
    expect((await cache.match(SHELL_URL))?.headers.get('content-security-policy')).toBe(server.csp);
    expect(notified).toEqual(['shell-updated']);
  });

  it('happy: an unchanged shell is not rewritten and not announced', async () => {
    const server = serverWithShell();
    const { env, notified } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    await revalidate(env);
    expect(notified).toEqual([]);
  });

  it('sad: a first visit with the network down rejects, and nothing is cached', async () => {
    const server = serverWithShell();
    server.down = true;
    const { env, cache } = fakeEnv(server);
    await expect(navigateResponse(env, () => {})).rejects.toThrow('offline');
    expect(cache.keys()).toEqual([]);
  });

  it('sad: a failed revalidation keeps the cached shell and does not announce an update', async () => {
    const server = serverWithShell();
    const { env, cache, notified } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    server.down = true;
    expect(await revalidate(env)).toBe(false);
    expect(await (await cache.match(SHELL_URL))?.text()).toContain('content="r1"');
    expect(notified).toEqual([]);
  });

  it('happy: refresh-shell fetches the new shell now, so the reload after the banner lands on it', async () => {
    const server = serverWithShell();
    const { env, cache, notified } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    server.files.set(SHELL_URL, '<!doctype html><meta name="ink-shell-build" content="r3">');
    expect(await refreshShell(env)).toBe(true);
    expect(await (await cache.match(SHELL_URL))?.text()).toContain('content="r3"');
    expect(notified).toEqual(['shell-updated']);
  });
});

describe('shell assets', () => {
  it('happy: an asset is served from the cache without touching the network', async () => {
    const server = serverWithShell();
    const { env } = fakeEnv(server);
    await precache(env, shellPaths(manifest));
    server.calls.length = 0;
    const res = await assetResponse(env, '/favicon.svg');
    expect(await res.text()).toBe('body of /favicon.svg');
    expect(server.calls).toEqual([]);
  });

  it('sad: an asset missing from the cache is fetched from the network and kept', async () => {
    const server = serverWithShell();
    const { env, cache } = fakeEnv(server);
    const res = await assetResponse(env, '/icon-192.png');
    expect(await res.text()).toBe('body of /icon-192.png');
    expect(cache.keys()).toEqual(['/icon-192.png']);
  });
});
