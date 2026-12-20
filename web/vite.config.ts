import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-static';
import { defineConfig } from 'vitest/config';

// SvelteKit 3 configures the app from here rather than from svelte.config.js (the same shape as Sepia's
// web/vite.config.ts). The build lands in web/build and `make web` copies it into internal/webui/dist.
export default defineConfig(async () => ({
  plugins: [
    await sveltekit({
      adapter: adapter({
        pages: 'build',
        assets: 'build',
        fallback: 'index.html',
      }),
      // The production Content-Security-Policy is an HTTP header from the Go server; it hashes the exact
      // inline boot script the build emits. No SvelteKit meta CSP: one owner, one header (D49).
    }),
  ],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Until the first real test lands with the sync client. Remove once src/**/*.test.ts exists.
    passWithNoTests: true,
  },
}));
