import { sveltekit } from '@sveltejs/kit/vite';
import { svelteTesting } from '@testing-library/svelte/vite';
import adapter from '@sveltejs/adapter-static';
import { defineConfig } from 'vitest/config';
import { buildRevision } from '@autumnsgrove/shell/node';
import { fileURLToPath } from 'node:url';

const webRoot = fileURLToPath(new URL('.', import.meta.url));

// SvelteKit 3 configures the app from here rather than from svelte.config.js (the same shape as Sepia's
// web/vite.config.ts). The build lands in web/build and `make web` copies it into internal/webui/dist.
export default defineConfig(async () => ({
  plugins: [
    svelteTesting(),
    await sveltekit({
      adapter: adapter({
        pages: 'build',
        assets: 'build',
        fallback: 'index.html',
      }),
      // Pinned to the house digest of the build's sources (src/, static/, config and lockfile), so two builds
      // of the same source are byte-identical, the shell cache's name turns over on any change — the shell and
      // static files keep their paths forever — and SvelteKit's _app/version.json moves on a source-only
      // release too. Kit's default version is a per-build timestamp.
      version: { name: buildRevision(webRoot) },
      // The production Content-Security-Policy is an HTTP header from the Go server; it hashes the exact
      // inline boot script the build emits. No SvelteKit meta CSP: one owner, one header (D49).
    }),
  ],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
}));
