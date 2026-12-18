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
      csp: {
        // Hash mode: SvelteKit adds a hash for every inline script it emits, so the app runs no inline
        // script and loads nothing from a third-party origin.
        mode: 'hash',
        directives: {
          'default-src': ['self'],
          'script-src': ['self'],
          'style-src': ['self', 'unsafe-inline'],
          'img-src': ['self', 'data:', 'blob:'],
          'font-src': ['self'],
          'connect-src': ['self', 'ws:', 'wss:'],
          'base-uri': ['self'],
          'form-action': ['self'],
          'frame-ancestors': ['none'],
          'object-src': ['none'],
        },
      },
    }),
  ],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Until the first real test lands with the sync client. Remove once src/**/*.test.ts exists.
    passWithNoTests: true,
  },
}));
