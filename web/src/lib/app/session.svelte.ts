/**
 * The app session: boots the replica and sync client, lists notes, opens and saves the current note
 * through the sync client (debounced 500 ms, local replica + outbox), and holds the screen state the shell
 * renders. Svelte 5 runes; the DOM-free halves (API client, replica, sync core, renderers) live outside.
 */
import {
  createApi,
  listAllNotes,
  type InkApi,
  type LinkInfo,
  type NoteSummary,
  type UpdateState,
} from '../api/client';
import { parseFrontmatter, removeProperty, setProperty, tidyFrontmatter } from '../frontmatter';
import { deleteFootnote } from '../markdown/footnotes';
import { foldPath, renameTarget, todayISO } from './paths';
import { hashContent } from '../store/hash';
import { IdbReplica, newDeviceId } from '../store/replica';
import { SyncClient } from '../sync/client';

export type SyncDot = 'saved' | 'saving' | 'syncing' | 'offline' | 'conflict' | 'failed';

export type ScreenName =
  | 'note'
  | 'notes'
  | 'prefs'
  | 'updates'
  | 'more'
  | 'search'
  | 'daily'
  | 'inbox'
  | 'literature'
  | 'graph';

export type NoteTab = 'notes' | 'folders' | 'tags';

const SAVE_DEBOUNCE_MS = 500;

function titleOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  return base.replace(/\.md$/i, '');
}

function folderOf(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
}

export class InkSession {
  api: InkApi | null = null;
  private replica: IdbReplica | null = null;
  private client: SyncClient | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private updateTimer: ReturnType<typeof setTimeout> | null = null;

  booting = $state(true);
  bootError = $state<string | null>(null);
  build = $state('');
  deviceId = $state('');
  notes = $state<NoteSummary[]>([]);
  currentPath = $state<string | null>(null);
  content = $state('');
  savedContent = $state('');
  reading = $state(false);
  screen = $state<ScreenName>('note');
  moreOpen = $state(false);
  drawer = $state<false | { kind: 'notes' | 'links' }>(false);
  noteTab = $state<NoteTab>('notes');
  syncDot = $state<SyncDot>('saved');
  links = $state<LinkInfo | null>(null);
  updateState = $state<UpdateState | null>(null);
  updateBusy = $state(false);
  updateMessage = $state<string | null>(null);
  prefsPage = $state<string>('root');
  toast = $state<{ message: string; undo?: () => void } | null>(null);
  stats = $state<{ notes: number; attachments: number } | null>(null);
  chipsVisible = $state(false);
  private chipTimer: ReturnType<typeof setTimeout> | null = null;

  /** Open the replica, identify this device and bring it in step with the server. */
  async boot(): Promise<void> {
    this.api = createApi();
    try {
      const status = await this.api.status();
      this.build = status.version;
      this.stats = { notes: status.notes, attachments: status.attachments };
    } catch {
      this.bootError = 'The server did not answer. You can still write; changes wait to be sent.';
    }
    try {
      this.replica = await IdbReplica.open();
      this.client = new SyncClient(this.replica, this.api.transport, hashContent);
      let id = localStorage.getItem('ink-device-id');
      if (!id) {
        id = newDeviceId();
        localStorage.setItem('ink-device-id', id);
      }
      this.deviceId = id;
      const name = localStorage.getItem('ink-device-name') ?? 'This browser';
      await this.client.init(id, name);
    } catch {
      this.bootError = 'This browser would not keep a local copy of your notes.';
    }
    await this.refreshNotes();
    await this.syncNow();
    this.booting = false;
  }

  async refreshNotes(): Promise<void> {
    if (!this.api) return;
    try {
      const all = await listAllNotes(this.api);
      this.notes = all.sort((a, b) => b.updated_at - a.updated_at);
      return;
    } catch {
      // Offline or the server is down: fall back to what the replica holds.
    }
    if (!this.replica) return;
    const local = await this.replica.read((tx) => tx.allNotes());
    this.notes = local
      .filter((n) => !n.deleted)
      .map((n) => ({
        path: n.path,
        hash: n.hash,
        size: n.content.length,
        updated_at: n.updatedAt,
        title: titleOf(n.path),
        tags: [],
      }))
      .sort((a, b) => b.updated_at - a.updated_at);
  }

  /** Push what is waiting and pull what is new; never throws at the UI. */
  async syncNow(): Promise<void> {
    if (!this.client || !this.api) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      this.flushSave();
    }
    this.syncDot = 'syncing';
    try {
      const report = await this.client.sync();
      await this.refreshNotes();
      if (report.conflicts > 0) this.syncDot = 'conflict';
      else if (report.failed > 0) this.syncDot = 'failed';
      else this.syncDot = 'saved';
      if (this.currentPath && this.content === this.savedContent) await this.reloadFromReplica();
    } catch {
      this.syncDot = 'offline';
    }
  }

  private async reloadFromReplica(): Promise<void> {
    if (!this.replica || !this.currentPath) return;
    const note = await this.replica.read((tx) => tx.getNote(this.currentPath as string));
    if (note && !note.deleted) {
      this.content = note.content;
      this.savedContent = note.content;
    }
  }

  async openNote(path: string): Promise<void> {
    await this.flushSave();
    let content: string | null = null;
    if (this.replica) {
      const note = await this.replica.read((tx) => tx.getNote(path));
      if (note && !note.deleted) content = note.content;
    }
    if (content === null && this.api) {
      try {
        const head = await this.api.getNote(path);
        content = head.content;
        // Seed the replica with the server's head so the next edit's outbox op carries the right
        // base_hash (an update against the real head, never a create that would conflict).
        if (this.replica) {
          const replica = this.replica;
          await replica.transaction(async (tx) => {
            await tx.putNote({
              path: head.path,
              hash: head.hash,
              content: head.content,
              updatedAt: head.updated_at,
              deleted: false,
            });
          });
        }
      } catch {
        this.toast = { message: 'That note could not be opened' };
        return;
      }
    }
    this.currentPath = path;
    this.content = content ?? '';
    this.savedContent = this.content;
    this.screen = 'note';
    this.drawer = false;
    this.chipsVisible = false;
    await this.loadLinks(path);
  }

  /** Follows a wikilink target: a path or a note title, by path or basename (D10). */
  async openTarget(target: string): Promise<void> {
    const wanted = target.replace(/\.md$/i, '').toLowerCase();
    const match = this.notes.find(
      (n) => n.path.toLowerCase() === `${wanted}.md` || n.title.toLowerCase() === wanted,
    );
    if (!match) {
      this.toast = { message: `No note called ${target} yet` };
      return;
    }
    await this.openNote(match.path);
  }

  async loadLinks(path: string): Promise<void> {
    if (!this.api) return;
    try {
      this.links = await this.api.links(path);
    } catch {
      this.links = null;
    }
  }

  /** Called on every editor change: shows a chip after a pause, saves 500 ms after the last keystroke. */
  onEdit(text: string): void {
    this.content = text;
    this.syncDot = 'saving';
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flushSave();
    }, SAVE_DEBOUNCE_MS);
    if (this.chipTimer) clearTimeout(this.chipTimer);
    this.chipsVisible = false;
    this.chipTimer = setTimeout(() => {
      this.chipsVisible = this.chips().length > 0;
    }, 900);
  }

  /** Writes the current content through the sync client (local replica + outbox) and pushes. */
  async flushSave(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.client || !this.currentPath) return;
    if (this.content === this.savedContent) {
      if (this.syncDot === 'saving') this.syncDot = 'saved';
      return;
    }
    const path = this.currentPath;
    const text = this.content;
    try {
      const existing = this.replica ? await this.replica.read((tx) => tx.getNote(path)) : undefined;
      if (existing && !existing.deleted) await this.client.update(path, text);
      else await this.client.create(path, text);
      this.savedContent = text;
      if (this.syncDot !== 'syncing') this.syncDot = 'saved';
      void this.pushSoon();
    } catch {
      this.syncDot = 'failed';
    }
  }

  private async pushSoon(): Promise<void> {
    if (!this.client || !this.api) return;
    try {
      const report = await this.client.sync();
      await this.refreshNotes();
      if (report.conflicts > 0) this.syncDot = 'conflict';
      else this.syncDot = 'saved';
    } catch {
      this.syncDot = 'offline';
    }
  }

  async newNote(): Promise<void> {
    if (!this.client) return;
    let n = 1;
    let path = 'Inbox/Untitled.md';
    while (this.notes.some((x) => x.path === path)) {
      n++;
      path = `Inbox/Untitled ${n}.md`;
    }
    try {
      await this.client.create(path, '');
      this.currentPath = path;
      this.content = '';
      this.savedContent = '';
      this.screen = 'note';
      this.reading = false;
      this.drawer = false;
      void this.pushSoon();
      void this.loadLinks(path);
    } catch {
      this.toast = { message: 'Could not make a new note' };
    }
  }

  // --- rename and delete (G22, D70) ---------------------------------------------------------------------

  /**
   * Renames the open note: the title is the filename (G22), so this queues a path move through the sync
   * client. Returns an error for the field to show, or null when the rename was queued.
   */
  async renameNote(rawTitle: string): Promise<string | null> {
    const from = this.currentPath;
    if (!from || !this.client) return 'No note is open.';
    const target = renameTarget(from, rawTitle);
    if (!target.ok) return target.error;
    if (target.path === from) return null;
    const taken = this.notes.some(
      (n) => n.path !== from && foldPath(n.path) === foldPath(target.path),
    );
    if (taken) return `A note called ${target.title} already exists in this folder.`;
    await this.flushSave();
    try {
      await this.client.move(from, target.path);
    } catch {
      return 'That note could not be renamed.';
    }
    const now = Date.now();
    this.currentPath = target.path;
    this.notes = this.notes
      .map((n) =>
        n.path === from ? { ...n, path: target.path, title: target.title, updated_at: now } : n,
      )
      .sort((a, b) => b.updated_at - a.updated_at);
    this.toast = { message: `Renamed to ${target.title}` };
    // Backlinks for the new path only exist once the move has been pushed, so reload after the sync.
    void this.pushSoon().then(() => {
      if (this.currentPath === target.path) void this.loadLinks(target.path);
    });
    return null;
  }

  /**
   * Deletes the open note as a tombstone (D70): nothing is lost, and the toast's Undo re-creates the note
   * at the same path with the same words.
   */
  async deleteNote(): Promise<void> {
    const path = this.currentPath;
    if (!path || !this.client) return;
    await this.flushSave();
    const title = titleOf(path);
    const content = this.content;
    try {
      await this.client.remove(path);
    } catch {
      this.toast = { message: 'That note could not be deleted' };
      return;
    }
    this.currentPath = null;
    this.content = '';
    this.savedContent = '';
    this.links = null;
    this.notes = this.notes.filter((n) => n.path !== path);
    this.toast = {
      message: `Deleted ${title}`,
      undo: () => {
        void this.restoreDeleted(path, content, title);
      },
    };
    void this.pushSoon();
  }

  private async restoreDeleted(path: string, content: string, title: string): Promise<void> {
    if (!this.client) return;
    if (this.notes.some((n) => foldPath(n.path) === foldPath(path))) {
      this.toast = { message: `${title} could not be restored: that name is taken now.` };
      return;
    }
    try {
      await this.client.create(path, content);
    } catch {
      this.toast = { message: `${title} could not be restored.` };
      return;
    }
    this.toast = null;
    await this.openNote(path);
    // The restored note's links are indexed on the server once the create is pushed.
    void this.pushSoon().then(() => {
      if (this.currentPath === path) void this.loadLinks(path);
    });
  }

  /** The suggestion chips: contacts, bookmarks and related notes this note could mention. */
  chips(): { label: string; path: string }[] {
    if (!this.currentPath) return [];
    const text = this.content.toLowerCase();
    const title = titleOf(this.currentPath).toLowerCase();
    const out: { label: string; path: string }[] = [];
    const seen: string[] = [];
    for (const note of this.notes) {
      if (note.path === this.currentPath) continue;
      if (out.length >= 4) break;
      const person = note.tags.includes('person');
      const folder = folderOf(note.path);
      const related =
        folder !== '' && folderOf(this.currentPath) === folder
          ? true
          : (this.links?.backlinks.some((b) => b.path === note.path) ?? false);
      const mentioned = text.includes(note.title.toLowerCase());
      if ((person && !mentioned) || (related && !mentioned && note.title.toLowerCase() !== title)) {
        if (seen.includes(note.path)) continue;
        if (related && !person && out.filter((c) => !c.label.startsWith('Link ')).length >= 2)
          continue;
        seen.push(note.path);
        out.push({
          label: person ? `Link ${note.title}` : `Related: ${note.title}`,
          path: note.path,
        });
      }
    }
    return out;
  }

  // --- properties (D35, D65) ---------------------------------------------------------------------------

  properties() {
    return parseFrontmatter(this.content).properties;
  }

  async updateProperty(key: string, value: string | string[]): Promise<void> {
    const before = this.content;
    this.content = setProperty(this.content, key, value);
    await this.flushSave();
    this.toast = {
      message: `Updated ${key}`,
      undo: () => {
        this.content = before;
        void this.flushSave();
        this.toast = null;
      },
    };
  }

  async removePropertyKey(key: string): Promise<void> {
    const before = this.content;
    this.content = removeProperty(this.content, key);
    await this.flushSave();
    this.toast = {
      message: `Removed ${key}`,
      undo: () => {
        this.content = before;
        void this.flushSave();
        this.toast = null;
      },
    };
  }

  /** Deletes a margin note (its reference and definition) and renumbers the rest (D65). */
  async removeMarginNote(label: string): Promise<void> {
    const before = this.content;
    const next = deleteFootnote(this.content, label);
    if (next === before) return;
    this.content = next;
    await this.flushSave();
    this.toast = {
      message: `Removed margin note ${label}`,
      undo: () => {
        this.content = before;
        void this.flushSave();
        this.toast = null;
      },
    };
  }

  async tidyProperties(): Promise<void> {
    const before = this.content;
    const next = tidyFrontmatter(this.content, todayISO());
    if (next === before) {
      this.toast = { message: 'Properties are already tidy' };
      return;
    }
    this.content = next;
    await this.flushSave();
    this.toast = {
      message: 'Tidied properties',
      undo: () => {
        this.content = before;
        void this.flushSave();
        this.toast = null;
      },
    };
  }

  // --- the update screen (D66) -------------------------------------------------------------------------

  async loadUpdate(): Promise<void> {
    if (!this.api) return;
    try {
      this.updateState = await this.api.update();
      if (!this.build) this.build = this.updateState.build;
    } catch {
      this.updateState = null;
    }
  }

  async requestUpdate(action: 'update' | 'check'): Promise<void> {
    if (!this.api || this.updateBusy) return;
    this.updateBusy = true;
    this.updateMessage = null;
    try {
      await this.api.requestUpdate(action);
      this.updateMessage =
        action === 'update'
          ? 'Update requested. The server saves a snapshot and restarts.'
          : 'Check requested. The newest version is looked up.';
      await this.loadUpdate();
      this.followUpdate();
    } catch (err) {
      const code = (err as { code?: string }).code;
      this.updateMessage =
        code === 'conflict' ? 'The updater is not installed.' : 'That request could not be sent.';
    } finally {
      this.updateBusy = false;
    }
  }

  private followUpdate(): void {
    if (this.updateTimer) clearTimeout(this.updateTimer);
    let ticks = 0;
    const tick = async (): Promise<void> => {
      ticks++;
      const before = JSON.stringify(this.updateState);
      await this.loadUpdate();
      const after = JSON.stringify(this.updateState);
      if (
        after !== before &&
        this.updateState &&
        !this.updateState.requested &&
        !this.updateState.check
      ) {
        this.updateMessage = null;
        return;
      }
      if (ticks < 10) this.updateTimer = setTimeout(() => void tick(), 2000);
    };
    this.updateTimer = setTimeout(() => void tick(), 1200);
  }

  // --- navigation --------------------------------------------------------------------------------------

  go(screen: ScreenName): void {
    if (screen === 'prefs') this.prefsPage = 'root';
    this.screen = screen;
    this.drawer = false;
    this.moreOpen = false;
  }

  dismissToast(): void {
    this.toast = null;
  }
}
