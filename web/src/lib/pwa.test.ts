import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import manifestText from '../../static/manifest.webmanifest?raw';
import appHtml from '../app.html?raw';
import masterSvg from '../../static/app-icon.svg?raw';

// Read the stylesheet from disk: a ?raw import of a processed .css file is empty under Vitest.
const appCss = readFileSync(new URL('../app.css', import.meta.url), 'utf8');

// The manifest half of the installable-app rule (homelab project-start 2.16): the manifest is installable,
// every icon it names exists at the size it claims, maskable art has its own entries and never shares a file
// with "any", and the colours agree with the page and the master icon. The service worker's own test lives
// in lib/sw/shell.test.ts (S8a); SvelteKit's generated shell registers it.

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

const manifest = JSON.parse(manifestText) as {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: Icon[];
};

const staticFiles = Object.keys(
  import.meta.glob('/static/**/*', { query: '?url', import: 'default' }),
);

// The PNGs as data URLs, so the test reads each one's real size rather than trusting the manifest.
const pngs = import.meta.glob('/static/*.png', {
  query: '?inline',
  import: 'default',
  eager: true,
}) as Record<string, string>;

// A PNG's width and height are the first two fields of its IHDR chunk: big-endian, at bytes 16 and 20,
// straight after the signature and the chunk header.
function pngSize(src: string): string {
  const dataUrl = pngs[`/static${src}`];
  if (!dataUrl) throw new Error(`no such png: ${src}`);
  const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (c) =>
    c.charCodeAt(0),
  );
  const view = new DataView(bytes.buffer);
  return `${view.getUint32(16)}x${view.getUint32(20)}`;
}

describe('the web manifest', () => {
  it('happy: has what an installable app needs', () => {
    expect(manifest.name).toBe('Inky Letters');
    expect(manifest.short_name).toBe('Inky Letters');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
  });

  it('happy: has any and maskable PNGs at 192 and 512', () => {
    const png = manifest.icons.filter((icon) => icon.type === 'image/png');
    for (const purpose of ['any', 'maskable']) {
      const sizes = png.filter((icon) => icon.purpose === purpose).map((icon) => icon.sizes);
      expect(sizes, purpose).toEqual(expect.arrayContaining(['192x192', '512x512']));
    }
  });

  it('happy: points every icon at a file that exists, at the size it claims', () => {
    for (const icon of manifest.icons) {
      expect(staticFiles, icon.src).toContain(`/static${icon.src}`);
      if (icon.type === 'image/png') expect(pngSize(icon.src), icon.src).toBe(icon.sizes);
    }
  });

  it('bad: never marks one file both any and maskable, because the crop eats the glyph', () => {
    for (const icon of manifest.icons) {
      expect(icon.purpose ?? 'any', icon.src).not.toMatch(
        /\bany\b.*\bmaskable\b|\bmaskable\b.*\bany\b/,
      );
    }
  });

  it('bad: never lists a maskable and an any entry that share a src', () => {
    const maskable = new Set(
      manifest.icons.filter((i) => i.purpose === 'maskable').map((i) => i.src),
    );
    for (const icon of manifest.icons.filter((i) => (i.purpose ?? 'any') === 'any')) {
      expect(maskable.has(icon.src), icon.src).toBe(false);
    }
  });

  it('sad: the colours are the page tone, the same in the manifest, the head and the master icon', () => {
    const themeColor = /<meta name="theme-color" content="(#[0-9a-f]{6})"/i.exec(appHtml)?.[1];
    const field = /<rect width="512" height="512" fill="(#[0-9a-f]{6})"/i.exec(masterSvg)?.[1];
    expect(themeColor).toBeDefined();
    expect(manifest.theme_color).toBe(themeColor);
    expect(manifest.background_color).toBe(themeColor);
    expect(field).toBe(themeColor);
  });
});

describe('the document head', () => {
  it('happy: links the manifest, the favicon and the touch icon', () => {
    expect(appHtml).toContain('rel="manifest" href="%sveltekit.assets%/manifest.webmanifest"');
    expect(appHtml).toContain('rel="icon" href="%sveltekit.assets%/favicon.svg"');
    expect(appHtml).toContain(
      'rel="apple-touch-icon" href="%sveltekit.assets%/apple-touch-icon.png"',
    );
  });

  it('sad: the touch icon is a PNG that exists at 180, because iOS ignores an SVG', () => {
    expect(staticFiles).toContain('/static/apple-touch-icon.png');
    expect(pngSize('/apple-touch-icon.png')).toBe('180x180');
  });

  it('happy: the installed-app frame keeps its full height on iOS (issue #30)', () => {
    // black-translucent made iOS 26+ Home Screen apps size the viewport short by the status bar; the
    // default style puts the status bar in its own strip, and standalone takes 100vh for the frame.
    expect(appHtml).toContain(
      '<meta name="apple-mobile-web-app-status-bar-style" content="default" />',
    );
    expect(appHtml).not.toMatch(
      /name="apple-mobile-web-app-status-bar-style" content="black-translucent"/,
    );
    expect(appCss).toMatch(
      /@media \(display-mode: standalone\), \(display-mode: fullscreen\) \{[\s\S]*?height: 100vh;/,
    );
  });
});
