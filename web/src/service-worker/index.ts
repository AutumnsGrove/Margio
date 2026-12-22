/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
/**
 * The service worker entry (S8a). Everything that can be tested lives in `$lib/sw/shell.ts`; this file only
 * wires it to the worker's own events. It precaches the app shell and never caches `/api/*`, `/healthz`,
 * note content or blobs (docs/STANDARDS.md).
 */
import { assets, immutable } from '$app/manifest';
import { self } from '$app/service-worker';

import {
  SHELL_CACHE_PREFIX,
  assetResponse,
  cacheNameFor,
  navigateResponse,
  precache,
  refreshShell,
  routeRequest,
  shellPaths,
  type ShellCache,
  type ShellEnv,
  type ShellManifest,
} from '../lib/sw/shell';

const manifest: ShellManifest = {
  immutable: immutable.map((file) => file.path),
  assets: assets.map((file) => String(file.path)),
};

const cacheName = cacheNameFor(manifest);

const env: ShellEnv = {
  openCache: async (): Promise<ShellCache> => {
    const cache = await caches.open(cacheName);
    return {
      match: (key) => cache.match(key),
      put: (key, response) => cache.put(key, response),
    };
  },
  fetch: (input, init) => fetch(input, init),
  notify: (message) => {
    void self.clients
      .matchAll({ type: 'window' })
      .then((clients) => clients.forEach((client) => client.postMessage(message)));
  },
};

self.addEventListener('install', (event) => {
  event.waitUntil(precache(env, shellPaths(manifest)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(SHELL_CACHE_PREFIX) && name !== cacheName)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const route = routeRequest(event.request, self.location.origin, manifest);
  if (route === 'never' || route === 'pass') return;
  if (route === 'navigate') {
    event.respondWith(
      (async () => {
        const response = await navigateResponse(env, (work) => event.waitUntil(work));
        return response;
      })(),
    );
    return;
  }
  const pathname = new URL(event.request.url).pathname;
  event.respondWith(assetResponse(env, pathname));
});

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null;
  if (!data || data.type !== 'refresh-shell') return;
  const port = event.ports[0];
  event.waitUntil(
    refreshShell(env).then((changed) => {
      port?.postMessage({ type: 'shell-refreshed', changed });
    }),
  );
});
