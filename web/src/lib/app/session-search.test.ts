// @vitest-environment jsdom
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IdbReplica } from '../store/replica';
import { InkSession } from './session.svelte';
import type { NoteRecord } from '../sync/types';

type SessionInternals = {
  replica: IdbReplica;
  readPalette(): void;
  refreshSearchIndex(): Promise<void>;
  client: {
    openBody(path: string): Promise<string | null>;
    setSizing?(opts: unknown): void;
  } | null;
};

const note = (over: Partial<NoteRecord> & { path: string }): NoteRecord => ({
  hash: 'h1',
  content: '',
  updatedAt: 10,
  deleted: false,
  hasBody: true,
  ...over,
});

async function sessionWith(name: string, rows: NoteRecord[]): Promise<InkSession> {
  const replica = await IdbReplica.open(name, new IDBFactory());
  await replica.transaction(async (tx) => {
    for (const row of rows) await tx.putNote(row);
  });
  const session = new InkSession();
  const inner = session as unknown as SessionInternals;
  inner.replica = replica;
  inner.readPalette();
  await session.refreshNotes();
  return session;
}

beforeEach(() => {
  localStorage.clear();
});

describe('the device search index in the session', () => {
  it('finds a held body and a title of a note whose body is not held', async () => {
    const session = await sessionWith('search-held', [
      note({ path: 'Ideas/Lamplit doorway.md', content: 'a lamplit room\n' }),
      note({
        path: 'Journal/2026-12-23.md',
        content: '',
        hasBody: false,
        tags: ['work'],
      }),
    ]);
    session.searchBox = 'lamplit';
    expect(session.searchHits().map((h) => h.path)).toEqual(['Ideas/Lamplit doorway.md']);
    session.searchBox = '2026-12-23';
    expect(session.searchHits().map((h) => h.path)).toEqual(['Journal/2026-12-23.md']);
    // The body word of an unheld note is not on this device to find.
    session.searchBox = 'lamplit tag:work';
    expect(session.searchHits()).toEqual([]);
    session.searchBox = '';
    session.selectSearchTag('work');
    expect(session.searchActive()).toBe(true);
    expect(session.searchHits().map((h) => h.path)).toEqual(['Journal/2026-12-23.md']);
  });

  it('drops a note that became a tombstone, and reports empty before anything is typed', async () => {
    const session = await sessionWith('search-tombstone', [
      note({ path: 'Notes/Alpha.md', content: 'alpha words\n' }),
    ]);
    expect(session.searchActive()).toBe(false);
    expect(session.searchHits()).toEqual([]);
    session.searchBox = 'alpha';
    expect(session.searchHits()).toHaveLength(1);
    const inner = session as unknown as SessionInternals;
    await inner.replica.transaction(async (tx) => {
      await tx.putNote(note({ path: 'Notes/Alpha.md', content: 'alpha words\n', deleted: true }));
    });
    await inner.refreshSearchIndex();
    expect(session.searchHits()).toEqual([]);
  });

  it('builds folder and tag chips from the vault, busiest first', async () => {
    const session = await sessionWith('search-chips', [
      note({ path: 'Journal/a.md', content: '#work one\n' }),
      note({ path: 'Journal/b.md', content: '#work two\n' }),
      note({ path: 'Ideas/c.md', content: '#life\n' }),
    ]);
    expect(session.searchFolders()[0]).toEqual({ folder: 'Journal', count: 2 });
    const tags = session.searchTags();
    expect(tags[0]).toEqual({ tag: 'work', count: 2 });
    expect(tags.map((t) => t.tag)).toContain('life');
    session.selectSearchFolder('Journal');
    session.selectSearchTag('work');
    session.searchBox = 'one';
    expect(session.searchHits().map((h) => h.path)).toEqual(['Journal/a.md']);
    session.clearSearch();
    expect(session.searchActive()).toBe(false);
  });
});

describe('bodies that arrive after the index was built', () => {
  /** A stand-in sync client whose openBody writes the body into the replica, as the real one does. */
  function hydratingClient(replica: IdbReplica, bodies: Record<string, string>) {
    return {
      setSizing: () => {},
      openBody: async (path: string): Promise<string | null> => {
        const body = bodies[path];
        if (body === undefined) return null;
        await replica.transaction(async (tx) => {
          const row = await tx.getNote(path);
          if (!row) return;
          await tx.putNote({ ...row, content: body, hasBody: true });
        });
        return body;
      },
    };
  }

  it('a body hydrated for Today is searchable at once on a device that held only its index row', async () => {
    const session = await sessionWith('hydrate-today', [
      note({
        path: 'Journal/2026/2026-12-23.md',
        content: '',
        hasBody: false,
      }),
    ]);
    session.searchBox = 'lambert';
    expect(session.searchHits()).toEqual([]);
    const inner = session as unknown as SessionInternals;
    inner.client = hydratingClient(inner.replica, {
      'Journal/2026/2026-12-23.md': 'a lambert room today\n',
    });
    await session.openDaily('2026-12-23');
    await vi.waitFor(() =>
      expect(session.searchHits().map((h) => h.path)).toEqual(['Journal/2026/2026-12-23.md']),
    );
  });

  it('a transcluded note hydrated by embedNote is searchable too', async () => {
    const session = await sessionWith('hydrate-embed', [
      note({ path: 'Notes/Embedded.md', content: '', hasBody: false }),
    ]);
    const inner = session as unknown as SessionInternals;
    inner.client = hydratingClient(inner.replica, {
      'Notes/Embedded.md': 'a quiet lambert page\n',
    });
    const out = await session.embedNote('Embedded');
    expect(out?.content).toBe('a quiet lambert page\n');
    session.searchBox = 'lambert';
    await vi.waitFor(() =>
      expect(session.searchHits().map((h) => h.path)).toEqual(['Notes/Embedded.md']),
    );
  });
});

describe('the device body index behind the [[ picker', () => {
  it('adds body matches from the device index with no server at all (offline)', async () => {
    const session = await sessionWith('picker-body', [
      note({ path: 'Ideas/Doors.md', content: 'One two three lamplit room\n' }),
      note({ path: 'Notes/Lamplit notes.md', content: 'a title match\n' }),
      note({ path: 'Notes/Walk.md', content: 'unrelated words\n' }),
    ]);
    // No api client, so nothing can come from the server: the match is the device index's.
    const out = await session.pickerLocal('lamplit', false, 'Notes/Walk.md');
    const bodyMatch = out.local.find((o) => o.path === 'Ideas/Doors.md');
    expect(bodyMatch?.type).toBe('note');
    expect(bodyMatch?.insert).toBe('Doors');
    expect(bodyMatch?.snippet).toContain('lamplit');
    // Title/path matches still come first, and a create row is still offered for the typed name.
    expect(out.local[0]?.path).toBe('Notes/Lamplit notes.md');
    expect(out.create).toBeDefined();
  });

  it('does not repeat a note that already matched by title', async () => {
    const session = await sessionWith('picker-body-dedupe', [
      note({ path: 'Ideas/Lamplit.md', content: 'a lamplit room\n' }),
    ]);
    const out = await session.pickerLocal('lamplit', false, null);
    expect(out.local.filter((o) => o.path === 'Ideas/Lamplit.md')).toHaveLength(1);
  });
});

describe('related by meaning in the session', () => {
  it('asks the server for the neighbours of a note and hides the failure as an empty list', async () => {
    const session = await sessionWith('related', []);
    type Api = {
      related(
        path: string,
        limit?: number,
      ): Promise<{ related: { path: string; score: number }[] }>;
    };
    const calls: [string, number | undefined][] = [];
    (session as unknown as { api: Api }).api = {
      related: async (path, limit) => {
        calls.push([path, limit]);
        return { related: [{ path: 'Notes/Other.md', score: 0.8 }] };
      },
    };
    const got = await session.relatedFor('Notes/Anchor.md', 4);
    expect(calls).toEqual([['Notes/Anchor.md', 4]]);
    expect(got).toEqual([{ path: 'Notes/Other.md', score: 0.8 }]);
    // No path or no api: nothing is asked and nothing is returned.
    expect(await session.relatedFor('')).toEqual([]);
    (session as unknown as { api: Api | null }).api = null;
    expect(await session.relatedFor('Notes/Anchor.md')).toEqual([]);
    // A failing request is hidden, never thrown at the screen.
    (session as unknown as { api: Api }).api = {
      related: async () => {
        throw new Error('offline');
      },
    };
    expect(await session.relatedFor('Notes/Anchor.md')).toEqual([]);
  });
});

describe('the command palette and the switcher in the session', () => {
  it('lists only the commands that exist and hides the note commands with no note open', async () => {
    const session = await sessionWith('palette-list', []);
    const ids = session.commands().map((c) => c.id);
    expect(ids).toContain('search');
    expect(ids).toContain('prefs');
    const history = session.commands().find((c) => c.id === 'history');
    expect(history?.enabled).toBe(false);
    expect(session.paletteSections('').flatMap((s) => s.commands.map((c) => c.id))).not.toContain(
      'history',
    );
  });

  it('runs a command, records it as a recent, and pins per device in storage', async () => {
    const session = await sessionWith('palette-run', []);
    await session.runCommand('search');
    expect(session.screen).toBe('search');
    expect(session.paletteRecents[0]).toBe('search');
    expect(JSON.parse(localStorage.getItem('ink-palette-recent') ?? '[]')).toEqual(['search']);
    session.pinCommand('sync');
    expect(session.palettePins).toEqual(['sync']);
    expect(JSON.parse(localStorage.getItem('ink-palette-pins') ?? '[]')).toEqual(['sync']);
    // A fresh session reads them back from the same storage.
    const next = new InkSession();
    (next as unknown as SessionInternals).readPalette();
    expect(next.palettePins).toEqual(['sync']);
    expect(next.paletteRecents[0]).toBe('search');
    session.pinCommand('sync');
    expect(session.palettePins).toEqual([]);
  });

  it('switcher notes rank fuzzy titles and honour the limit', async () => {
    const session = await sessionWith('switcher-notes', []);
    session.notes = [
      {
        path: 'Ideas/Lamplit doorway.md',
        hash: 'a',
        size: 1,
        updated_at: 10,
        title: 'Lamplit doorway',
        tags: [],
      },
      { path: 'Notes/Doors.md', hash: 'b', size: 1, updated_at: 20, title: 'Doors', tags: [] },
    ];
    expect(session.switcherNotes('doo').map((n) => n.title)).toEqual(['Doors', 'Lamplit doorway']);
    expect(session.switcherNotes('').map((n) => n.title)).toEqual(['Doors', 'Lamplit doorway']);
    expect(session.switcherNotes('', 1)).toHaveLength(1);
  });

  it('never opens the switcher over the capture sheet, and toggles the same one closed', async () => {
    const session = await sessionWith('switcher-guard', []);
    session.captureOpen = true;
    session.openSwitcher('switcher');
    expect(session.overlay).toBeNull();
    session.captureOpen = false;
    session.openSwitcher('palette');
    expect(session.overlay).toBe('palette');
    session.openSwitcher('switcher');
    expect(session.overlay).toBe('switcher');
    session.openSwitcher('switcher');
    expect(session.overlay).toBeNull();
  });
});
