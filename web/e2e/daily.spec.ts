import { expect, test, type APIRequestContext } from '@playwright/test';

import { afterPush, deleteNotes, goTo, noteContent, openApp } from './helpers';

interface Today {
  date: string;
  path: string;
  time: string;
  zone: string;
  day_start: number;
}

async function today(request: APIRequestContext): Promise<Today> {
  const res = await request.get('/api/today');
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as Today;
}

function headingFor(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).formatToParts(new Date(Date.UTC(y, m - 1, d)));
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${get('weekday')}, ${get('day')} ${get('month')}`;
}

function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function addDays(date: string, delta: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

test.describe('daily notes', () => {
  test('Today opens the day without creating it; a capture and the body create one note', async ({
    page,
    request,
  }) => {
    await openApp(page);
    const info = await today(request);
    await deleteNotes(page, request, [info.path]);

    await goTo(page, 'Today');
    await expect(
      page.getByRole('heading', { level: 1, name: headingFor(info.date) }),
    ).toBeVisible();
    await expect(page.locator('.daily-path')).toHaveText(info.path);
    await expect(page.getByText('No capture lines yet.')).toBeVisible();
    expect(await noteContent(request, info.path)).toBeNull();

    // Add to today opens the capture sheet on the Today destination.
    await page.getByRole('button', { name: 'Add to today' }).click();
    const sheet = page.getByRole('dialog', { name: 'Quick capture' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await sheet
      .getByRole('textbox', { name: 'What do you want to capture?' })
      .fill('Synthetic daily thought');
    await afterPush(page, () => sheet.getByRole('button', { name: 'Save' }).click());
    await expect(sheet).toBeHidden();
    await expect(page.getByText('Synthetic daily thought', { exact: true })).toBeVisible();
    expect(await noteContent(request, info.path)).toMatch(
      /^- \d{2}:\d{2} Synthetic daily thought\n$/,
    );

    // The calendar marks the day now that the note exists, and the note's own day cell is current.
    const cell = page.getByRole('button', { name: dayLabel(info.date), exact: true });
    await expect(cell).toHaveClass(/has/);

    // Typing in the body updates the same note, below the captured line.
    await page.locator('.daily-editor .cm-editor').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await afterPush(page, () => page.keyboard.type('Body words.'));
    await expect
      .poll(async () => noteContent(request, info.path))
      .toMatch(/^- \d{2}:\d{2} Synthetic daily thought\n- Body words\./);

    // The pager moves to the previous day without creating its file; today cannot be passed.
    await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled();
    await page.getByRole('button', { name: 'Previous day' }).click();
    const prev = addDays(info.date, -1);
    await expect(page.getByRole('heading', { level: 1, name: headingFor(prev) })).toBeVisible();
    await expect(page.locator('.daily-path')).toHaveText(`Journal/${prev.slice(0, 4)}/${prev}.md`);
    expect(await noteContent(request, `Journal/${prev.slice(0, 4)}/${prev}.md`)).toBeNull();
    await page.getByRole('button', { name: 'Next day' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: headingFor(info.date) }),
    ).toBeVisible();
    await expect(page.getByText('Synthetic daily thought', { exact: true })).toBeVisible();

    await deleteNotes(page, request, [info.path]);
  });

  test('the daily settings write _ink/settings.md and the server day follows them', async ({
    page,
    request,
  }) => {
    const settingsPath = '_ink/settings.md';
    await openApp(page);
    await deleteNotes(page, request, [settingsPath]);

    await goTo(page, 'Settings');
    await page.getByRole('button', { name: /Daily notes/ }).click();
    await expect(page.getByRole('heading', { name: 'Daily notes' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Midnight', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Eastern', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await afterPush(page, () => page.getByRole('button', { name: 'Pacific', exact: true }).click());
    await expect(page.getByRole('button', { name: 'Pacific', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await noteContent(request, settingsPath)).toContain('timezone: America/Los_Angeles');
    const list = await request.get('/api/notes');
    expect(await list.text()).not.toContain('_ink/settings.md');
    expect((await today(request)).zone).toBe('America/Los_Angeles');

    await afterPush(page, () => page.getByRole('button', { name: '3 am', exact: true }).click());
    await expect(page.getByRole('button', { name: '3 am', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect.poll(async () => noteContent(request, settingsPath)).toContain('day_start: 3');
    expect((await today(request)).day_start).toBe(3);

    await deleteNotes(page, request, [settingsPath]);
  });
});
