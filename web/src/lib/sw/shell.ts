/**
 * Ink's shell cache (docs/STANDARDS.md, S8a), built on the house package `@autumnsgrove/shell`.
 *
 * The policy, the precache list, the cache key, the fetch decision and the kept-previous-build rules are the
 * package's (homelab docs/project-start.md §2.16). What stays here is Ink's own: the revalidating navigation,
 * which serves the cached shell at once and checks for a newer one behind it, keeps the Go server's security
 * headers on the cached copy and tells open pages to offer the reload banner, plus the message handler that
 * brings the shell up to date before that reload. Ink is the one app where the shell is rewritten while a
 * page is open, so its wiring is its own; the rules underneath it are not.
 *
 * All of the logic takes injected caches and fetch, so Vitest pins it without a browser. The worker never
 * touches `/api/*` or `/healthz`, and nothing fetched from the network is ever written into a cache: only the
 * install writes the build's own files.
 */

import {
  SHELL,
  fallbackCaches,
  isDataPath,
  precachePaths,
  route,
  shellSetup,
  staleCaches,
  type Policy,
  type Route,
  type ShellWorkerOptions,
} from '@autumnsgrove/shell';

/** The fallback document every client-side route is served from. */
export const SHELL_URL = SHELL;

export const SHELL_CACHE_PREFIX = 'ink-shell-';

/**
 * Ink's half of the rule: the cache prefix and the paths that are always data. The API holds every note, blob
 * and sync body; the health probe is not a document either. The IndexedDB replica is the offline store (D49).
 */
export const policy: Policy = {
  cachePrefix: SHELL_CACHE_PREFIX,
  dataPaths: ['/api', '/healthz'],
};

/** The build the worker is running against: SvelteKit's two lists and the content digest (from `$app/env`). */
export interface ShellBuild {
  immutable: readonly string[];
  assets: readonly string[];
  version: string;
}

/** The slice of the Cache API the worker uses, keyed by pathname. */
export interface ShellCache {
  match(key: string, options?: { ignoreVary?: boolean }): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
}

export interface ShellCaches {
  open(name: string): Promise<ShellCache>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export interface ShellEnv {
  caches: ShellCaches;
  fetch(input: string, init?: RequestInit): Promise<Response>;
  /** Tells open pages the cached shell changed, so they can offer the reload banner. */
  notify(message: { type: 'shell-updated' }): void;
}

function optionsFor(build: ShellBuild): ShellWorkerOptions {
  return { ...policy, version: build.version, immutable: build.immutable, assets: build.assets };
}

/** Everything the shell needs offline: the page, the immutable build assets and the static shell files. */
export function shellPaths(build: ShellBuild): string[] {
  return precachePaths(build.immutable, build.assets);
}

/**
 * The cache for one build: the prefix and the house key over the content digest and both build lists, so a
 * release that only touches `app.html` or a static file still gets a new cache name.
 */
export function cacheNameFor(build: ShellBuild): string {
  return shellSetup(optionsFor(build)).current;
}

/** What the fetch handler should do with a request. `network` leaves it to the browser untouched. */
export function routeRequest(
  request: { method: string; url: string; mode: string; headers?: { has(name: string): boolean } },
  swOrigin: string,
  build: ShellBuild,
): Route {
  const url = new URL(request.url);
  return route(
    {
      method: request.method,
      pathname: url.pathname,
      navigate: request.mode === 'navigate',
      range: request.headers?.has('range') ?? false,
      precached: new Set(shellPaths(build)),
      origin: url.origin,
      selfOrigin: swOrigin,
    },
    policy,
  );
}

/** Whether a path is Ink's data (`/api` and what is under it, `/healthz`). */
export function isNeverCached(pathname: string): boolean {
  return isDataPath(pathname, policy.dataPaths);
}

/**
 * Fetches every file of the build and writes them into this build's cache; a failure fails the install, never
 * half a shell.
 *
 * Nothing is opened or written until every file has been fetched, and a failed write deletes the cache this
 * install created: `caches.open` makes a cache visible at once and an empty one is legal, so a leftover empty
 * cache would be kept by the next activation as the newest previous build and the real one dropped (ink#37
 * review).
 */
export async function precache(env: ShellEnv, build: ShellBuild): Promise<void> {
  const setup = shellSetup(optionsFor(build));
  const responses = await Promise.all(
    setup.precache.map(async (path) => {
      const res = await env.fetch(path, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`shell precache failed: ${path} (${res.status})`);
      return res;
    }),
  );
  const existed = (await env.caches.keys()).includes(setup.current);
  const cache = await env.caches.open(setup.current);
  try {
    for (const [i, path] of setup.precache.entries()) await cache.put(path, responses[i]!);
  } catch (error) {
    if (!existed) await env.caches.delete(setup.current);
    throw error;
  }
}

/**
 * Activation: drop the shell's older caches but keep the newest previous one, which a page still open on the
 * build before this one needs for its own hashed chunks, and leave every other app's cache alone.
 */
export async function activate(env: ShellEnv, build: ShellBuild): Promise<void> {
  const setup = shellSetup(optionsFor(build));
  const names = await env.caches.keys();
  await Promise.all(
    staleCaches(names, setup.current, policy.cachePrefix).map((name) => env.caches.delete(name)),
  );
}

/**
 * A navigation: the cached shell at once (so it opens with no network wait), and a background check for a
 * newer shell. With nothing cached yet, the network answers and the shell is cached.
 */
export async function navigateResponse(
  env: ShellEnv,
  build: ShellBuild,
  waitUntil: (work: Promise<unknown>) => void,
): Promise<Response> {
  const setup = shellSetup(optionsFor(build));
  const cache = await env.caches.open(setup.current);
  // ignoreVary: the Go server says Vary: Accept-Encoding on the shell, and a pathname lookup has no such
  // header to compare, so a plain match would miss and the shell would come from the network every time.
  const cached = await cache.match(SHELL_URL, { ignoreVary: true });
  if (cached) {
    waitUntil(revalidate(env, build).catch(() => false));
    return cached;
  }
  const res = await env.fetch(SHELL_URL, { cache: 'no-cache' });
  if (res.ok) await cache.put(SHELL_URL, res.clone());
  return res;
}

// The headers that must survive a cache rewrite (the Go server's security and cache headers), compared
// without the volatile ones like Date so an unchanged shell is never rewritten on every navigation.
const SHELL_HEADERS = [
  'content-type',
  'content-security-policy',
  'x-content-type-options',
  'referrer-policy',
  'cache-control',
  'etag',
];

function headerKey(res: Response): string {
  return SHELL_HEADERS.map((name) => `${name}: ${res.headers.get(name) ?? ''}`).join('\n');
}

/**
 * Fetches the shell past the HTTP cache and updates the shell cache if it changed, telling open pages so
 * they can offer the reload banner. Returns whether the shell changed.
 */
export async function revalidate(env: ShellEnv, build: ShellBuild): Promise<boolean> {
  const setup = shellSetup(optionsFor(build));
  const cache = await env.caches.open(setup.current);
  let res: Response;
  try {
    res = await env.fetch(SHELL_URL, { cache: 'no-cache' });
  } catch {
    // Offline: the cached shell stays the shell, and nothing is announced.
    return false;
  }
  if (!res.ok) return false;
  const fresh = await res.text();
  const cached = await cache.match(SHELL_URL, { ignoreVary: true });
  if (cached) {
    const old = await cached.text();
    if (old === fresh && headerKey(cached) === headerKey(res)) return false;
  }
  // Keep the server's headers (CSP and friends) on the cached copy: a shell served from Cache Storage
  // must carry the same security headers as one served by the Go server.
  await cache.put(SHELL_URL, new Response(fresh, { status: 200, headers: res.headers }));
  env.notify({ type: 'shell-updated' });
  return true;
}

/** What the banner's Reload asks for: bring the cached shell up to date before the page reloads. */
export async function refreshShell(env: ShellEnv, build: ShellBuild): Promise<boolean> {
  return revalidate(env, build);
}

/**
 * A shell file: this build's cache first, then the previous build's (a page still open on it asks for its own
 * hashed chunks), then the network. Nothing from the network is written back: only install writes.
 */
export async function assetResponse(
  env: ShellEnv,
  build: ShellBuild,
  pathname: string,
): Promise<Response> {
  const setup = shellSetup(optionsFor(build));
  const cache = await env.caches.open(setup.current);
  const cached = await cache.match(pathname, { ignoreVary: true });
  if (cached) return cached;
  for (const name of fallbackCaches(await env.caches.keys(), setup.current, policy.cachePrefix)) {
    const older = await env.caches.open(name);
    const previous = await older.match(pathname, { ignoreVary: true });
    if (previous) return previous;
  }
  return env.fetch(pathname);
}
