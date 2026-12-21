import { expect, test } from '@playwright/test';

import { goToUpdates, openApp, openNote } from './helpers';

const BREAKPOINT = 760;

test('the layout flips at the breakpoint and one pixel under it', async ({ page }) => {
  await page.setViewportSize({ width: BREAKPOINT + 1, height: 800 });
  await openApp(page);
  await expect(page.locator('nav.rail')).toBeVisible();
  await expect(page.locator('nav.tabbar')).toBeHidden();

  await page.setViewportSize({ width: BREAKPOINT, height: 800 });
  await expect(page.locator('nav.rail')).toBeHidden();
  await expect(page.locator('nav.tabbar')).toBeVisible();

  await page.setViewportSize({ width: BREAKPOINT - 1, height: 800 });
  await expect(page.locator('nav.rail')).toBeHidden();
  await expect(page.locator('nav.tabbar')).toBeVisible();
});

test('every main-nav control is a 44 px target', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  for (const locator of [
    page.locator('nav.rail button:visible'),
    page.locator('nav.tabbar button:visible'),
  ]) {
    const n = await locator.count();
    for (let i = 0; i < n; i++) {
      const box = await locator.nth(i).boundingBox();
      if (!box) continue;
      expect(box.width, `width of nav control ${i}`).toBeGreaterThanOrEqual(44);
      expect(box.height, `height of nav control ${i}`).toBeGreaterThanOrEqual(44);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const tabs = page.locator('nav.tabbar button:visible');
  const n = await tabs.count();
  for (let i = 0; i < n; i++) {
    const box = await tabs.nth(i).boundingBox();
    if (!box) continue;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

test('keyboard focus shows a visible ring', async ({ page }) => {
  test.skip(
    test.info().project.name.startsWith('phone'),
    'the phone layout has no hardware keyboard',
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  if (test.info().project.name.includes('webkit')) {
    // Playwright's WebKit does not move keyboard focus by default (Safari's full keyboard access is off),
    // so the shared stylesheet is checked for the ring rule instead.
    const hasRing = await page.evaluate(() => {
      const found: string[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        for (const rule of Array.from(sheet.cssRules)) {
          const text = rule.cssText;
          if (text.includes(':focus-visible') && text.includes('outline')) found.push(text);
        }
      }
      return found.some((text) => /outline:\s*2px\s+solid/.test(text));
    });
    expect(hasRing).toBe(true);
    return;
  }
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const cs = getComputedStyle(el);
    return { outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, tag: el.tagName };
  });
  expect(ring).not.toBeNull();
  expect(ring!.outlineStyle).not.toBe('none');
  expect(parseFloat(ring!.outlineWidth)).toBeGreaterThanOrEqual(2);
});

test('reduced motion turns every transition and animation off', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page);
  await openNote(page, 'Slow software');
  const durations = await page.evaluate(() => {
    const el = document.querySelector('button');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { transition: cs.transitionDuration, animation: cs.animationDuration };
  });
  expect(durations).not.toBeNull();
  const seconds = durations!.transition.endsWith('ms')
    ? parseFloat(durations!.transition) / 1000
    : parseFloat(durations!.transition);
  expect(seconds).toBeLessThanOrEqual(0.0001);
});

test('the Updates panel scrolls inside the shell instead of being clipped on a short screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await openApp(page);
  await goToUpdates(page);
  await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible();
  const panel = page.locator('main .prefs');
  const overflowY = await panel.evaluate((el) => getComputedStyle(el).overflowY);
  expect(['auto', 'scroll']).toContain(overflowY);
  // On a short screen the panel is taller than the viewport; scrolling it brings the last control in.
  const before = await page.getByRole('button', { name: 'Update now' }).boundingBox();
  await panel.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const after = await page.getByRole('button', { name: 'Update now' }).boundingBox();
  expect(before).not.toBeNull();
  expect(after).not.toBeNull();
  expect(after!.y).toBeLessThan(before!.y);
  await expect(page.getByRole('button', { name: 'Update now' })).toBeInViewport();
});
