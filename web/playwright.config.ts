import { defineConfig, devices } from '@playwright/test';

// Playwright against the real binary with a synthetic vault (docs/TESTING.md). The server script builds
// nothing: `make web && make build` runs first (the `e2e` CI job does it). WebKit and Chromium, desktop and
// phone viewports; the phone project is the one that crosses the 760px layout breakpoint.
// One real binary and one throwaway synthetic vault per project, so a test that edits a note never changes
// what another project sees.
const ports = { chromium: 8912, webkit: 8913, phone: 8914 };
const baseURL = (port: number) => `http://127.0.0.1:${port}`;
const owner = 'e2e@example.test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    extraHTTPHeaders: { 'Tailscale-User-Login': owner },
    trace: 'retain-on-failure',
  },
  webServer: [ports.chromium, ports.webkit, ports.phone].map((port) => ({
    command: 'node e2e/server.mjs',
    url: `${baseURL(port)}/healthz`,
    env: { INK_E2E_PORT: String(port) },
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  })),
  projects: [
    {
      name: 'desktop-chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
        baseURL: baseURL(ports.chromium),
      },
    },
    {
      name: 'desktop-webkit',
      use: {
        ...devices['Desktop Safari'],
        viewport: { width: 1280, height: 800 },
        baseURL: baseURL(ports.webkit),
      },
    },
    { name: 'phone-webkit', use: { ...devices['iPhone 13'], baseURL: baseURL(ports.phone) } },
  ],
});
