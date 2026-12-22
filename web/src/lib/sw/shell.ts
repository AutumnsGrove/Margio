/**
 * The service worker's shell-only cache (docs/STANDARDS.md, S8a).
 *
 * The worker precaches the app shell — the page at `/`, the build's immutable assets and the static shell
 * files (manifest, icons) — versioned with the build, so the app opens offline. It never intercepts or
 * caches `/api/*`, `/healthz`, a socket upgrade, note content or blobs: those requests go straight to the
 * network, and the IndexedDB replica is the offline store (D49).
 *
 * All of the logic lives here, plain TypeScript over injected caches and fetch, so Vitest can pin both
 * halves without a browser. `src/service-worker.ts` is the thin wiring.
 */

/** The build manifest SvelteKit hands the worker: immutable build files and the files from `static/`. */
export interface ShellManifest {
  immutable: string[];
  assets: string[];
}

export const SHELL_URL = '/';
export const SHELL_CACHE_PREFIX = 'ink-shell-';

/** The slice of the Cache API the worker uses, keyed by pathname. */
export interface ShellCache {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
}

export interface ShellEnv {
  openCache(): Promise<ShellCache>;
  fetch(input: string, init?: RequestInit): Promise<Response>;
  /** Tells open pages the cached shell changed, so they can offer the reload banner. */
  notify(message: { type: 'shell-updated' }): void;
}

export type Route = 'never' | 'navigate' | 'asset' | 'pass';

function toPath(p: string): string {
  return p.startsWith('/') ? p : `/${p}`;
}

/** Everything the shell needs offline: the page, the immutable build assets and the static shell files. */
export function shellPaths(manifest: ShellManifest): string[] {
  const paths = [SHELL_URL];
  for (const p of manifest.immutable) paths.push(toPath(p));
  for (const p of manifest.assets) paths.push(toPath(p));
  return [...new Set(paths)];
}

/** FNV-1a over the immutable asset names: the cache name changes whenever the build does. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function cacheNameFor(manifest: ShellManifest): string {
  return SHELL_CACHE_PREFIX + fnv1a([...manifest.immutable].sort().join('\n'));
}

/** The API and the health probe are never cached or intercepted, whatever the method or mode. */
export function isNeverCached(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/') || pathname === '/healthz';
}

export function isShellAsset(pathname: string, manifest: ShellManifest): boolean {
  return pathname !== SHELL_URL && shellPaths(manifest).includes(pathname);
}

/** What the fetch handler should do with a request: handle a navigation, serve a shell asset, or pass. */
export function routeRequest(
  request: { method: string; url: string; mode: string },
  swOrigin: string,
  manifest: ShellManifest,
): Route {
  if (request.method !== 'GET') return 'never';
  const url = new URL(request.url);
  if (url.origin !== swOrigin) return 'never';
  if (isNeverCached(url.pathname)) return 'never';
  if (request.mode === 'navigate') return 'navigate';
  if (isShellAsset(url.pathname, manifest)) return 'asset';
  return 'pass';
}

/** Fetches the shell and every build asset into the cache; a failure fails the install, never half a shell. */
export async function precache(env: ShellEnv, paths: string[]): Promise<void> {
  const cache = await env.openCache();
  await Promise.all(
    paths.map(async (path) => {
      const res = await env.fetch(path, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`shell precache failed: ${path} (${res.status})`);
      await cache.put(path, res);
    }),
  );
}

/**
 * A navigation: the cached shell at once (so it opens with no network wait), and a background check for a
 * newer shell. With nothing cached yet, the network answers and the shell is cached.
 */
export async function navigateResponse(
  env: ShellEnv,
  waitUntil: (work: Promise<unknown>) => void,
): Promise<Response> {
  const cache = await env.openCache();
  const cached = await cache.match(SHELL_URL);
  if (cached) {
    waitUntil(revalidate(env).catch(() => false));
    return cached;
  }
  const res = await env.fetch(SHELL_URL, { cache: 'no-cache' });
  if (res.ok) await cache.put(SHELL_URL, res.clone());
  return res;
}

/**
 * Fetches the shell past the HTTP cache and updates the shell cache if it changed, telling open pages so
 * they can offer the reload banner. Returns whether the shell changed.
 */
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

export async function revalidate(env: ShellEnv): Promise<boolean> {
  const cache = await env.openCache();
  let res: Response;
  try {
    res = await env.fetch(SHELL_URL, { cache: 'no-cache' });
  } catch {
    // Offline: the cached shell stays the shell, and nothing is announced.
    return false;
  }
  if (!res.ok) return false;
  const fresh = await res.text();
  const cached = await cache.match(SHELL_URL);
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
export async function refreshShell(env: ShellEnv): Promise<boolean> {
  return revalidate(env);
}

/** A shell asset: from the cache when it is there, otherwise the network, kept for next time. */
export async function assetResponse(env: ShellEnv, pathname: string): Promise<Response> {
  const cache = await env.openCache();
  const cached = await cache.match(pathname);
  if (cached) return cached;
  const res = await env.fetch(pathname);
  if (res.ok) await cache.put(pathname, res.clone());
  return res;
}
