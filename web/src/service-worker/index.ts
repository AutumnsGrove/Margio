/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
/**
 * The service worker entry (S8a). Everything that can be tested lives in `src/lib/sw/shell.ts`; this file only
 * wires it to the worker's own events. The policy, precache list, cache key and fetch decision are the house
 * package `@autumnsgrove/shell`; the revalidating navigation and the reload-banner message are Ink's own.
 */
import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { self } from '$app/service-worker';

import {
  activate,
  assetResponse,
  navigateResponse,
  precache,
  refreshShell,
  routeRequest,
  type ShellBuild,
  type ShellEnv,
} from '../lib/sw/shell';

const build: ShellBuild = {
  immutable: immutable.map((file) => file.path),
  assets: assets.map((file) => String(file.path)),
  version,
};

const env: ShellEnv = {
  caches,
  fetch: (input, init) => fetch(input, init),
  notify: (message) => {
    void self.clients
      .matchAll({ type: 'window' })
      .then((clients) => clients.forEach((client) => client.postMessage(message)));
  },
};

self.addEventListener('install', (event) => {
  event.waitUntil(precache(env, build).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(activate(env, build).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const decision = routeRequest(event.request, self.location.origin, build);
  if (decision === 'network') return;
  if (decision === 'shell') {
    event.respondWith(navigateResponse(env, build, (work) => event.waitUntil(work)));
    return;
  }
  event.respondWith(assetResponse(env, build, new URL(event.request.url).pathname));
});

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null;
  if (!data || data.type !== 'refresh-shell') return;
  const port = event.ports[0];
  event.waitUntil(
    refreshShell(env, build).then((changed) => {
      port?.postMessage({ type: 'shell-refreshed', changed });
    }),
  );
});
