// @vitest-environment jsdom
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';

import { IdbReplica } from '../store/replica';
import { InkSession } from './session.svelte';

type SessionInternals = {
  replica: IdbReplica;
  passSeq: number;
  reloadFromReplica(): Promise<void>;
  handleSyncFailure(err: unknown, token: number): Promise<void>;
};

async function replicaWithNote(name: string, content: string): Promise<IdbReplica> {
  const replica = await IdbReplica.open(name, new IDBFactory());
  await replica.transaction(async (tx) => {
    await tx.putNote({
      path: 'Notes/race.md',
      hash: 'h1',
      content,
      updatedAt: 1,
      deleted: false,
      hasBody: true,
    });
  });
  return replica;
}

describe('reloading the open note from the replica', () => {
  it('adopts a newer replica body when the editor is clean', async () => {
    const replica = await replicaWithNote('reload-clean', 'old words\n');
    await replica.transaction(async (tx) => {
      await tx.putNote({
        path: 'Notes/race.md',
        hash: 'h2',
        content: 'newer words\n',
        updatedAt: 2,
        deleted: false,
        hasBody: true,
      });
    });
    const session = new InkSession();
    const inner = session as unknown as SessionInternals;
    inner.replica = replica;
    session.currentPath = 'Notes/race.md';
    session.content = 'old words\n';
    session.savedContent = 'old words\n';
    await inner.reloadFromReplica();
    expect(session.content).toBe('newer words\n');
    expect(session.savedContent).toBe('newer words\n');
  });

  it('never overwrites words typed while the replica read is in flight', async () => {
    const replica = await replicaWithNote('reload-race', 'old words\n');
    await replica.transaction(async (tx) => {
      await tx.putNote({
        path: 'Notes/race.md',
        hash: 'h2',
        content: 'from the server\n',
        updatedAt: 2,
        deleted: false,
        hasBody: true,
      });
    });
    const session = new InkSession();
    const inner = session as unknown as SessionInternals;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = replica.read.bind(replica);
    inner.replica = {
      read: async (fn: Parameters<IdbReplica['read']>[0]) => {
        const out = await read(fn);
        await gate;
        return out;
      },
      transaction: replica.transaction.bind(replica),
    } as unknown as IdbReplica;
    session.currentPath = 'Notes/race.md';
    session.content = 'old words\n';
    session.savedContent = 'old words\n';

    const pending = inner.reloadFromReplica();
    // The person starts typing before the read resolves (the debounced save has not fired yet).
    session.content = 'old words\nplus new words\n';
    release();
    await pending;

    expect(session.content).toBe('old words\nplus new words\n');
    expect(session.savedContent).toBe('old words\n');
  });
});

describe('a pass that records a refusal and then throws (issue #35)', () => {
  it('settles on refused, not offline, because the outbox is read before deciding', async () => {
    const replica = await replicaWithNote('refusal-then-throw', 'words\n');
    await replica.transaction(async (tx) => {
      await tx.putOutbox({
        seq: 1,
        op: { mutation_id: 1, kind: 'note.create', path: 'Inbox/stuck.md', content: 'too big' },
        status: 'failed',
        conflict: { base_hash: '', head_hash: '', head_deleted: false, reason: 'too_large' },
        createdAt: 1,
      });
    });
    const session = new InkSession();
    const inner = session as unknown as SessionInternals;
    inner.replica = replica;
    session.syncDot = 'syncing';
    // The pass failed with a network error after the refusal had already been stored.
    await inner.handleSyncFailure(new TypeError('Failed to fetch'), inner.passSeq);
    expect(session.syncDot).toBe('failed');
    expect(session.syncRetryable).toBe(false);
    expect(session.syncReason).toMatch(/refused by the server/);
  });

  it('does not let a stale settle overwrite a newer pass', async () => {
    const replica = await replicaWithNote('stale-settle', 'words\n');
    await replica.transaction(async (tx) => {
      await tx.putOutbox({
        seq: 1,
        op: { mutation_id: 1, kind: 'note.create', path: 'Inbox/stuck.md', content: 'too big' },
        status: 'failed',
        conflict: { base_hash: '', head_hash: '', head_deleted: false, reason: 'too_large' },
        createdAt: 1,
      });
    });
    const session = new InkSession();
    const inner = session as unknown as SessionInternals;
    inner.replica = replica;
    session.syncDot = 'syncing';
    const staleToken = inner.passSeq;
    inner.passSeq++; // a newer pass started
    await inner.handleSyncFailure(new TypeError('Failed to fetch'), staleToken);
    expect(session.syncDot).toBe('syncing');
  });
});

describe('going back (D94)', () => {
  it('happy: returns through screens and settings pages', async () => {
    const session = new InkSession();
    session.visit(session.place());
    session.go('prefs');
    session.visit(session.place());
    session.prefsPage = 'sync';
    session.visit(session.place());
    expect(session.goBack()).toBe(true);
    expect([session.screen, session.prefsPage]).toEqual(['prefs', 'root']);
    await new Promise<void>((done) => queueMicrotask(done)); // the first swipe has arrived
    // The home screen with no note is not a place; the shell falls back to it by itself.
    expect(session.goBack()).toBe(false);
  });

  it('bad: will not return to a note that is gone', () => {
    const session = new InkSession();
    session.currentPath = 'Notes/gone.md';
    session.visit(session.place());
    session.go('search');
    session.visit(session.place());
    expect(session.goBack()).toBe(false);
  });

  it('sad: has nowhere to go on a cold start', () => {
    const session = new InkSession();
    session.visit(session.place());
    expect(session.goBack()).toBe(false);
  });
});

describe('dangling wikilinks and the picker (D88, D89)', () => {
  type WikiSession = {
    replica: IdbReplica;
    client: import('../sync/client').SyncClient;
    refreshNotes(): Promise<void>;
  };
  async function wikiSession(name: string) {
    const replica = await IdbReplica.open(name, new IDBFactory());
    await replica.transaction(async (tx) => {
      await tx.putNote({
        path: 'Inbox/Seed.md',
        hash: 'h1',
        content: 'Seed #tag\n',
        updatedAt: 1,
        deleted: false,
        hasBody: true,
      });
    });
    const client = new (await import('../sync/client')).SyncClient(
      replica,
      {
        push: async () => {
          throw new Error('offline');
        },
        since: async () => {
          throw new Error('offline');
        },
        snapshot: async () => {
          throw new Error('offline');
        },
        content: async () => {
          throw new Error('offline');
        },
        contentsBatch: async () => {
          throw new Error('offline');
        },
        blob: async () => {
          throw new Error('offline');
        },
        putBlob: async () => {
          throw new Error('offline');
        },
      },
      (await import('../store/hash')).hashContent,
    );
    await client.init('dev-1', 'Test device');
    const session = new InkSession();
    const inner = session as unknown as WikiSession;
    inner.replica = replica;
    inner.client = client;
    session.currentPath = 'Inbox/Seed.md';
    await inner.refreshNotes();
    return { session, inner, replica, client };
  }

  it('tapping a dangling link creates it in the source folder and opens it once (even on double tap)', async () => {
    const { session, replica } = await wikiSession('wiki-create');
    await Promise.all([session.openTarget('New note'), session.openTarget('New note')]);
    expect(session.currentPath).toBe('Inbox/New note.md');
    expect(session.notes.some((n) => n.path === 'Inbox/New note.md')).toBe(true);
    const outbox = await replica.read((tx) => tx.outbox());
    expect(outbox.filter((e) => e.op.kind === 'note.create')).toHaveLength(1);
    expect(outbox[0]?.op.path).toBe('Inbox/New note.md');
  });

  it('uses the exact path for a path-qualified dangling link', async () => {
    const { session, replica } = await wikiSession('wiki-path');
    await session.openTarget('Projects/Ink/Sync');
    expect(session.currentPath).toBe('Projects/Ink/Sync.md');
    const note = await replica.read((tx) => tx.getNote('Projects/Ink/Sync.md'));
    expect(note?.deleted).toBe(false);
  });

  it('creates a dangling link relative to the transcluded note that authored it', async () => {
    const { session } = await wikiSession('wiki-source');
    await session.openTarget('From embed', undefined, 'Projects/Embedder.md');
    expect(session.currentPath).toBe('Projects/From embed.md');
  });

  it('refuses an invalid target and creates nothing', async () => {
    const { session, replica } = await wikiSession('wiki-invalid');
    await session.openTarget('../bad');
    expect(session.toast?.message).toMatch(/valid note path|cannot contain/i);
    expect((await replica.read((tx) => tx.outbox())).length).toBe(0);
  });

  it('resolves an alias target to the note that carries it', async () => {
    const { session, inner, client } = await wikiSession('wiki-alias');
    await client.create('Projects/Slow.md', '---\naliases: [Calm software]\n---\nBody\n');
    await inner.refreshNotes();
    await session.openTarget('calm software');
    expect(session.currentPath).toBe('Projects/Slow.md');
  });

  it('offers local matches, attachment filenames for embeds, a create row and tags', async () => {
    const { session, replica, client } = await wikiSession('wiki-picker');
    await client.create('Projects/Slow.md', '---\naliases: [Calm]\n---\nSlow body #writing\n');
    await replica.transaction(async (tx) => {
      await tx.putAttachment({
        path: 'attachments/trail.png',
        hash: 'abc',
        size: 3,
        updatedAt: 2,
        deleted: false,
      });
    });
    await (session as unknown as WikiSession).refreshNotes();
    const local = await session.pickerLocal('slo', false, 'Inbox/Seed.md');
    expect(local.local[0]).toMatchObject({ type: 'note', path: 'Projects/Slow.md' });
    expect(local.create).toBeDefined();
    const existing = await session.pickerLocal('Slow', false, 'Inbox/Seed.md');
    expect(existing.create).toBeUndefined();
    const alias = await session.pickerLocal('calm', false, 'Inbox/Seed.md');
    expect(alias.create).toBeUndefined();
    const missing = await session.pickerLocal('tangent', false, 'Inbox/Seed.md');
    expect(missing.create).toMatchObject({ type: 'create', path: 'Inbox/tangent.md' });
    const embed = await session.pickerLocal('trail', true, 'Inbox/Seed.md');
    expect(embed.local.some((o) => o.type === 'attachment' && o.insert === 'trail.png')).toBe(true);
    expect(embed.create).toBeUndefined();
    const tags = await session.pickerTags('wr', 'New #writing');
    expect(tags.map((t) => t.insert)).toContain('writing');
  });
});

describe('swipe back at the edges (D94)', () => {
  const step = (session: InkSession, screen: Parameters<InkSession['go']>[0]): void => {
    session.go(screen);
    session.visit(session.place());
  };

  it('bad: falling back to the empty home does not make the screen left a step', () => {
    const session = new InkSession();
    session.visit(session.place());
    step(session, 'more');
    expect(session.goBack()).toBe(false);
    step(session, 'note'); // the shell's fallback
    expect(session.goBack()).toBe(false);
  });

  it('bad: a second swipe while the first is still arriving is ignored', async () => {
    const session = new InkSession();
    step(session, 'search');
    step(session, 'graph');
    step(session, 'literature');
    expect(session.goBack()).toBe(true);
    expect(session.goBack()).toBe(true);
    expect(session.screen).toBe('graph');
    await Promise.resolve();
    await Promise.resolve();
    expect(session.goBack()).toBe(true);
    expect(session.screen).toBe('search');
  });
});

describe('a new note in a folder from the Folders tab (D96)', () => {
  it('preselects the folder without changing the remembered destination', () => {
    const session = new InkSession();
    session.rememberCaptureDest('fleeting');
    session.openCaptureIn('Projects');
    expect(session.captureOpen).toBe(true);
    expect(session.captureDest).toBe('note');
    expect(session.captureFolder).toBe('Projects');

    session.closeCapture();
    session.openCapture();
    expect(session.captureDest).toBe('fleeting');
    expect(session.captureFolder).toBe('Inbox');
  });
});

describe('attachment embeds on demand (S3c)', () => {
  type WithInternals = { replica: IdbReplica };

  it('resolves a bare name to the attachment, reads the replica blob and caches the URL', async () => {
    const replica = await IdbReplica.open('att-load', new IDBFactory());
    await replica.transaction(async (tx) => {
      await tx.putAttachment({
        path: 'Journal/2024/attachments/IMG_1.png',
        hash: 'h-att',
        size: 3,
        mediaType: 'image/png',
        updatedAt: 2,
        deleted: false,
      });
      await tx.putBlob('h-att', new Uint8Array([1, 2, 3]).buffer, 'image/png');
      await tx.putAttachment({
        path: 'Journal/2024/attachments/Voice.m4a',
        hash: 'h-voice',
        size: 5,
        mediaType: 'audio/mp4',
        updatedAt: 3,
        deleted: false,
      });
    });
    const session = new InkSession();
    (session as unknown as WithInternals).replica = replica;
    const original = URL.createObjectURL;
    let made = 0;
    URL.createObjectURL = () => {
      made++;
      return 'blob:unit-attachment';
    };
    try {
      const att = await session.loadAttachment('IMG_1.png', 'Journal/2024/note.md');
      expect(att).toEqual({
        path: 'Journal/2024/attachments/IMG_1.png',
        mediaType: 'image/png',
        url: 'blob:unit-attachment',
      });
      // Same hash → the cached object URL is reused, not minted twice.
      await session.loadAttachment('IMG_1.png', 'Journal/2024/note.md');
      expect(made).toBe(1);
      // Held attachment with no bytes on this device and no transport: url is null.
      const voice = await session.loadAttachment('Voice.m4a', 'Journal/2024/note.md');
      expect(voice).toEqual({
        path: 'Journal/2024/attachments/Voice.m4a',
        mediaType: 'audio/mp4',
        url: null,
      });
      // Nothing by that name → null.
      expect(await session.loadAttachment('nope.png', 'Journal/2024/note.md')).toBeNull();
    } finally {
      URL.createObjectURL = original;
    }
  });
});
