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
  type RelatedNote,
  type UpdateState,
} from '../api/client';
import {
  buildConflictView,
  mergeWithChoices,
  type ConflictView,
  type MergeChoice,
} from './conflict';
import type { LoadedAttachment } from '../attachments';
import { parseFrontmatter, removeProperty, setProperty, tidyFrontmatter } from '../frontmatter';
import { deleteFootnote } from '../markdown/footnotes';
import { createLinkResolver, type LinkFile, type LinkResolver } from '../markdown/resolve';
import {
  appendBlock,
  captureBody,
  captureEntry,
  captureTarget,
  fleetingBody,
  isCaptureDest,
  logEntry,
  type CaptureDest,
} from './capture';
import {
  currentToday,
  dailyPath,
  DEFAULT_DAY_START,
  DEFAULT_ZONE,
  validDayStart,
  type TodayInfo,
} from './daily';
import { foldPath, previewText, renameTarget, todayISO } from './paths';
import {
  createTargetFromLink,
  insertTargetFor,
  localAttachmentOptions,
  localNoteOptions,
  finalPickerOptions,
  type LinkFileLike,
  type PickerOption,
  type RemoteResult,
} from './wiki';
import { addTag, FLEETING_TAG, isFleeting, noteTags, removeTag } from './tags';
import { DraftStore } from './draft';
import { Trail, type Place } from '../gesture/trail';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { hashContent } from '../store/hash';
import { IdbReplica, newDeviceId } from '../store/replica';
import {
  SyncClient,
  touchedPaths,
  type ClientSyncReport,
  type ResolutionChoice,
} from '../sync/client';
import { SyncLoop, originLock } from '../sync/loop';
import { recentPaths, textBytes, type SizingMode } from '../sync/sizing';
import type {
  AttachmentRecord,
  LinkIndexRecord,
  NoteRecord,
  OutboxEntry,
  VersionRow,
} from '../sync/types';
import {
  filterCommands,
  paletteSections as sectionsFor,
  pushRecent,
  readList,
  togglePin,
  writeList,
  type Command,
  type ListStorage,
  type PaletteSection,
} from './commands';
import { DeviceSearchIndex, parseQuery, plainText, type SearchHit } from './search';
import { switcherNotes as rankSwitcherNotes, type SwitcherNote } from './switcher';
import { describeSyncFailure } from './syncstatus';
import { canAutoUpdate, claimAutoUpdate, stillSafeToReload } from './updates';
import { buildZip, exportName } from './zip';
import {
  deviceLabel,
  diffCounts,
  formatWhen,
  versionDiff,
  versionKindLabel,
  versionSummary,
  type DiffLine,
} from './history';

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
  | 'graph'
  | 'conflict'
  | 'history'
  | 'trash'
  | 'firstsync';

export type { ConflictKind, ConflictView } from './conflict';

export type NoteTab = 'notes' | 'folders' | 'tags';

const SAVE_DEBOUNCE_MS = 500;
const DAILY_SETTINGS_KEY = 'ink-daily-settings';
const CAPTURE_DEST_KEY = 'ink-capture-dest';
const SIZING_KEY = 'ink-device-sizing';
const PINS_KEY = 'ink-palette-pins';
const RECENTS_KEY = 'ink-palette-recent';
/** The commands the switcher offers under a note query when the box is empty (as the mockup draws it). */
export const SWITCHER_COMMAND_IDS = [
  'new',
  'today',
  'search',
  'reading',
  'graph',
  'capture-today',
  'inbox',
  'sync',
] as const;
const SETTINGS_PATH = '_ink/settings.md';

/** A pending outbox entry older than this shows the slow-software warning (D79, mockup: two days). */
export const OLD_OUTBOX_MS = 48 * 3600 * 1000;

/** Phone layout: the same 760 px breakpoint the stylesheet uses; picks the medium default on first run. */
export function isPhoneLayout(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 760px)').matches
  );
}

function isSizingMode(value: unknown): value is SizingMode {
  return value === 'everything' || value === 'medium' || value === 'titles';
}

export interface CaptureInput {
  dest: CaptureDest;
  title: string;
  text: string;
  folder: string;
  alsoLog: boolean;
}

function refusedReason(count: number): string {
  return `${count} ${count === 1 ? 'change was' : 'changes were'} refused by the server.`;
}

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
  private loop: SyncLoop | null = null;
  private afterSyncWork: Promise<void> = Promise.resolve();
  private failureWork: Promise<void> = Promise.resolve();
  private linkIndexSynced = false;
  private pendingCreates = new SvelteMap<
    string,
    Promise<{ ok: true; path: string } | { ok: false; error: string }>
  >();
  private aliasesByPath = new SvelteMap<string, string[]>();
  private resolverEpoch = 0;
  private resolverCache: { epoch: number; resolver: LinkResolver } | null = null;
  private passSeq = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private updateTimer: ReturnType<typeof setTimeout> | null = null;

  private trail = new Trail();
  /** More than zero while a swipe back is rebuilding a place, whose half-built steps are not places. */
  private restoring = 0;

  booting = $state(true);
  /** True once the first background sync pass after boot has finished (or failed offline). */
  ready = $state(false);
  bootError = $state<string | null>(null);
  /** The build this shell was served with (stamped into the page, G10). */
  build = $state('');
  /** The build the server named on its last /api/* response (G10). */
  serverBuild = $state('');
  /** True when this shell is older than the server, or the worker cached a newer shell (G10). */
  stale = $state(false);
  deviceId = $state('');
  notes = $state<NoteSummary[]>([]);
  currentPath = $state<string | null>(null);
  /** Changes only when a note is opened, not when the open note's path changes (rename/move), so a
   *  property draft survives a rename and a note switch still clears it (issue #30 follow-up). */
  noteIdentity = $state(0);
  content = $state('');
  savedContent = $state('');
  reading = $state(false);
  screen = $state<ScreenName>('note');
  moreOpen = $state(false);
  drawer = $state<false | { kind: 'notes' | 'links' }>(false);
  /** Tag filter from the note list's Tags tab (D89); null when showing every note. */
  tagFilter = $state<string | null>(null);
  noteTab = $state<NoteTab>('notes');
  syncDot = $state<SyncDot>('saved');
  /** Why the last sync failed, in words safe for Settings > Sync (issue #35). */
  syncReason = $state<string | null>(null);
  /** Whether Try again can help: false when the server refused ops, which are stored as failed. */
  syncRetryable = $state(true);
  /** Changes waiting in the outbox to reach the server. */
  outboxWaiting = $state(0);
  /** Outbox entries the server refused (status failed); Try again cannot resend them. */
  outboxFailed = $state(0);
  /** Outbox entries the server refused and only the person can answer (S8a). */
  conflicts = $state<OutboxEntry[]>([]);
  /** This device's replica sizing (D39, D44): everything, medium or titles. */
  deviceSizing = $state<SizingMode>('everything');
  /** Whether the browser agreed to keep this device's storage (G4): true, false or null when unsupported. */
  persistGranted = $state<boolean | null>(null);
  private persistAsked = false;
  /** Oldest unresolved outbox entry's queue time (ms), for the slow-software warning (D79). */
  oldestOutboxAt = $state<number | null>(null);
  /** What the replica holds on this device, for Settings > This device. */
  replicaStats = $state<{ notes: number; held: number; bodyBytes: number; attachments: number }>({
    notes: 0,
    held: 0,
    bodyBytes: 0,
    attachments: 0,
  });
  /** Per conflict: whether a clean merge can be one tap, and its merged text (G7). */
  conflictPreviews = $state<Record<number, { clean: boolean; merged: string }>>({});
  // --- version history and trash (S8b, G3) --------------------------------------------------------------
  /** The note whose history is loaded (the note drawer's History tab or the full screen). */
  historyPath = $state<string | null>(null);
  versions = $state<VersionRow[]>([]);
  versionsLoading = $state(false);
  versionsError = $state<string | null>(null);
  versionSel = $state<number | null>(null);
  versionDiff = $state<DiffLine[]>([]);
  versionDiffLoading = $state(false);
  restoreAskId = $state<number | null>(null);
  /**
   * First sync on a fresh device (S8b, mockup `firstsync`): how much of the index and its bodies has
   * landed, whether the connection dropped on the way, and whether this device started empty.
   */
  firstSync = $state<{
    fresh: boolean;
    interrupted: boolean;
    /** True once a sync pass has succeeded, so the index (all live notes) is here in full. */
    indexSynced: boolean;
    serverTotal: number;
    total: number;
    held: number;
    needed: number;
  }>({
    fresh: false,
    interrupted: false,
    indexSynced: false,
    serverTotal: 0,
    total: 0,
    held: 0,
    needed: 0,
  });
  trash = $state<
    {
      path: string;
      title: string;
      folder: string;
      deletedAt: number;
      deletedByLabel: string;
    }[]
  >([]);
  /** The conflict the conflict screen is showing. */
  conflictView = $state<ConflictView | null>(null);
  links = $state<LinkInfo | null>(null);
  updateState = $state<UpdateState | null>(null);
  updateBusy = $state(false);
  updateMessage = $state<string | null>(null);
  prefsPage = $state<string>('root');
  toast = $state<{ message: string; undo?: () => void } | null>(null);
  stats = $state<{ notes: number; attachments: number } | null>(null);
  chipsVisible = $state(false);
  private chipTimer: ReturnType<typeof setTimeout> | null = null;

  // --- search, the quick switcher and the command palette (S6b, D98) -----------------------------------
  /** The device search index: plain TS over the replica, titles always and bodies this device holds. */
  private searchIndex = new DeviceSearchIndex();
  /** What the index was last built from, per path, so only changed notes re-index. */
  private searchIndexed = new SvelteMap<string, string>();
  /** Bumped whenever the index changes, so anything reading results reactively re-reads them. */
  searchEpoch = $state(0);
  /** The Search screen's box text and the Folder and Tag chips. */
  searchBox = $state('');
  searchFolder = $state<string | null>(null);
  searchTag = $state<string | null>(null);
  /** The switcher/palette overlay ('switcher' notes mode, 'palette' commands first), or null. */
  overlay = $state<'switcher' | 'palette' | null>(null);
  palettePins = $state<string[]>([]);
  paletteRecents = $state<string[]>([]);

  // --- capture, daily notes and the slip box (D42, D74, D75) -------------------------------------------
  captureOpen = $state(false);
  /** True while the capture sheet holds typed words (its inputs are local to the sheet). */
  captureDraftDirty = $state(false);
  /** True while the note's rename or a property edit/new row holds typed words. */
  renameDraftDirty = $state(false);
  propDraftDirty = $state(false);
  /** The capture sheet's unsent words, kept across closing and restarts (D95). */
  readonly drafts = new DraftStore();
  captureDest = $state<CaptureDest>('note');
  captureFolder = $state('Inbox');
  dailyDate = $state('');
  dailyToday = $state('');
  todayInfo = $state<TodayInfo | null>(null);
  dailySettings = $state<{ zone: string; day_start: number }>({
    zone: DEFAULT_ZONE,
    day_start: DEFAULT_DAY_START,
  });

  /**
   * Opens the replica, shows the replica's own index and gets out of the way: no network is awaited before
   * the shell can be written in (S8b). Syncing, status and the day's settings run behind the rendered shell.
   */
  async boot(): Promise<void> {
    this.readDailyCache();
    this.readCaptureDest();
    this.readPalette();
    this.readShellBuild();
    this.readSizing();
    if (this.dailyToday === '') {
      const info = currentToday(this.dailySettings.zone, this.dailySettings.day_start);
      this.todayInfo = info;
      this.dailyToday = info.date;
    }
    this.api = createApi(undefined, (build) => this.noteServerBuild(build));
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
      this.applySizing();
      this.loop = this.createLoop();
    } catch {
      this.bootError = 'This browser would not keep a local copy of your notes.';
    }
    await this.refreshNotes();
    this.firstSync.fresh = this.notes.length === 0;
    await this.refreshOutbox();
    this.booting = false;
    void this.refreshPersist();
    // The sync triggers (S8a, docs/BUILD.md §5): startup, online, becoming visible, a 30 s poll while
    // visible, and a debounced pass after each local write, all under the origin lock.
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      window.addEventListener('online', () => this.loop?.online());
      document.addEventListener('visibilitychange', () => this.loop?.setVisible(!document.hidden));
      this.loop?.start(!document.hidden);
    } else {
      this.loop?.start(true);
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        const data = event.data as { type?: string } | null;
        if (data?.type === 'shell-updated') this.stale = true;
      });
    }
    // On the phone a cold start goes straight to capture: the sheet opens first, as the mockup draws.
    if (isPhoneLayout() && this.currentPath === null) this.openCapture();
    void this.afterBoot();
  }

  /** Everything the shell does not need to render before it can be written in. */
  private async afterBoot(): Promise<void> {
    if (this.api) {
      try {
        const status = await this.api.status();
        this.build = this.build || status.version;
        this.stats = { notes: status.notes, attachments: status.attachments };
        this.firstSync.serverTotal = status.notes;
      } catch {
        // offline: the replica is enough to write, and the sync loop retries behind the editor
      }
    }
    // A fresh device with notes waiting on the server watches them arrive (desktop only: the phone's
    // cold start belongs to the capture sheet, D81).
    if (this.firstSync.fresh && this.firstSync.serverTotal > 0 && !isPhoneLayout()) {
      this.screen = 'firstsync';
    }
    await this.refreshToday();
    try {
      await this.syncNow();
    } finally {
      await this.refreshNotes();
      const complete = this.firstSyncComplete();
      this.firstSync.interrupted =
        this.firstSync.fresh &&
        !complete &&
        this.firstSync.serverTotal > 0 &&
        (this.syncDot === 'offline' || this.syncDot === 'failed');
      if (this.screen === 'firstsync' && complete) this.screen = 'note';
      this.ready = true;
      this.maybeAutoUpdateOnBoot();
    }
  }

  /** True when the index and the bodies this device's sizing wants have all arrived. The index is
   * settled by a successful sync pass (the server's count includes `_ink/` notes and may drift), so
   * after that only the wanted bodies decide. Before it, the server's count is the best guide. */
  firstSyncComplete(): boolean {
    const f = this.firstSync;
    if (!f.indexSynced) {
      if (f.serverTotal === 0 && f.total === 0) return true;
      return f.total > 0 && f.total >= f.serverTotal;
    }
    if (f.total === 0) return true;
    if (this.deviceSizing === 'titles') return true;
    return f.held >= f.needed;
  }

  /** The list itself has arrived (every live note's title and path). */
  firstSyncListDone(): boolean {
    const f = this.firstSync;
    if (f.indexSynced) return true;
    return f.total > 0 && f.total >= Math.max(f.serverTotal, 1);
  }

  /** The notes total to show: the synced count once the index is complete, the server's before it. */
  firstSyncTotal(): number {
    const f = this.firstSync;
    return f.indexSynced ? f.total : Math.max(f.serverTotal, f.total);
  }

  /** 0 to 100 for the first-sync progress bar: the index first, then the bodies. */
  firstSyncPercent(): number {
    const f = this.firstSync;
    if (!f.indexSynced && f.serverTotal > 0 && f.total < f.serverTotal) {
      return Math.max(0, Math.round((f.total / f.serverTotal) * 100));
    }
    if (this.firstSyncComplete()) return 100;
    if (f.needed === 0) return f.total > 0 ? 100 : 0;
    return Math.min(99, Math.round((f.held / f.needed) * 100));
  }

  /** Opens the first-sync screen from Settings > Your data. */
  openFirstSync(): void {
    this.drawer = false;
    this.moreOpen = false;
    this.screen = 'firstsync';
    void this.refreshNotes();
  }

  /** Try again from the interrupted banner: one sync pass, then settle the screen. */
  async retryFirstSync(): Promise<void> {
    this.firstSync.interrupted = false;
    await this.syncNow();
    await this.refreshNotes();
    this.firstSync.interrupted =
      !this.firstSyncComplete() &&
      this.firstSync.serverTotal > 0 &&
      (this.syncDot === 'offline' || this.syncDot === 'failed');
  }

  /** Leaves the first-sync screen for the note (or the capture sheet when the vault is empty). */
  leaveFirstSync(): void {
    this.screen = 'note';
    if (this.notes.length === 0) this.openCapture();
  }

  // --- this device: sizing, persist and storage stats (D39, D44, G4, D79) ------------------------------

  private readSizing(): void {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(SIZING_KEY);
    } catch {
      // private mode: the default stands for this visit
    }
    if (isSizingMode(stored)) this.deviceSizing = stored;
    else this.deviceSizing = isPhoneLayout() ? 'medium' : 'everything';
  }

  /** Paths whose bodies this device never evicts: the open note and today's note (outbox joins them). */
  private protectedPaths(): string[] {
    const out: string[] = [];
    if (this.currentPath) out.push(this.currentPath);
    if (this.dailyToday) out.push(dailyPath(this.dailyToday));
    return out;
  }

  private applySizing(): void {
    this.client?.setSizing({ mode: this.deviceSizing, protectedPaths: this.protectedPaths() });
  }

  /** Switches how much of the vault this device keeps and brings in what the new mode wants. */
  async setDeviceSizing(mode: SizingMode): Promise<void> {
    this.deviceSizing = mode;
    try {
      localStorage.setItem(SIZING_KEY, mode);
    } catch {
      // private mode: the choice lasts for this visit
    }
    this.applySizing();
    if (!this.client || !this.replica) return;
    if (mode !== 'titles') {
      const rows = await this.replica.read((tx) => tx.allNotes());
      const paths =
        mode === 'everything'
          ? rows.filter((n) => !n.deleted && !n.path.startsWith('_ink/')).map((n) => n.path)
          : recentPaths(rows, this.dailyToday ? dailyPath(this.dailyToday) : undefined);
      try {
        await this.client.prefetch(paths);
      } catch {
        // offline: the next sync hydrates what the mode wants
      }
    }
    await this.client.enforceSizing();
    await this.refreshNotes();
    this.toast = { message: 'Storage setting saved for this device' };
  }

  /** Asks the browser to keep this device's storage on first run; the result shows in settings (G4). */
  async refreshPersist(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.storage) {
      this.persistGranted = null;
      return;
    }
    try {
      if (
        typeof navigator.storage.persisted === 'function' &&
        (await navigator.storage.persisted())
      ) {
        this.persistGranted = true;
        this.persistAsked = true;
        return;
      }
      if (this.persistAsked) {
        this.persistGranted = false;
        return;
      }
      this.persistAsked = true;
      this.persistGranted =
        typeof navigator.storage.persist === 'function' ? await navigator.storage.persist() : null;
    } catch {
      this.persistGranted = false;
    }
  }

  /** The Ask again button in Settings > This device. */
  async askPersistAgain(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return;
    try {
      this.persistGranted = await navigator.storage.persist();
    } catch {
      this.persistGranted = false;
    }
    this.persistAsked = true;
  }

  /** Reads the build the server stamped into the shell it served (G10); empty in dev. */
  private readShellBuild(): void {
    if (typeof document === 'undefined') return;
    const meta = document.querySelector('meta[name="ink-shell-build"]');
    const content = meta?.getAttribute('content') ?? '';
    // The dev placeholder never counts as a build, so dev never shows a stale banner.
    if (content !== '' && !content.includes('%')) this.build = content;
  }

  /** Every /api/* response names the server's build (G10); a different one means a reload is due. */
  private noteServerBuild(build: string): void {
    this.serverBuild = build;
    if (this.build !== '' && build !== this.build) this.stale = true;
  }

  /** Any component-local text draft (capture sheet, note rename, property editor) holds typed words. */
  private textDraftDirty(): boolean {
    return this.captureDraftDirty || this.renameDraftDirty || this.propDraftDirty;
  }

  /**
   * A cold open may load a cached shell the server has since replaced (G10). Refresh it and reload once,
   * before anything is being typed; guarded per target build in sessionStorage so a shell that cannot
   * refresh never loops. A shell that goes stale while the app is open shows the update bar instead.
   */
  private maybeAutoUpdateOnBoot(): void {
    if (
      !canAutoUpdate({
        stale: this.stale,
        ready: this.ready,
        saving: this.saveTimer !== null,
        dirty: this.content !== this.savedContent,
        draft: this.textDraftDirty(),
      })
    ) {
      return;
    }
    const target = this.serverBuild || this.build;
    const storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    if (!claimAutoUpdate(storage, target)) return;
    void this.reloadApp();
  }

  /** The reload banner's button (and the update bar's): flush what is typed, refresh the cached shell,
   *  then reload (G10). Never loses a word: a component draft blocks the reload, and the editor must be
   *  saved to the replica before the reload can proceed. A focused but saved editor does not block. */
  async reloadApp(): Promise<void> {
    if (this.textDraftDirty()) {
      this.toast = { message: 'Save or close your draft first, then update.' };
      return;
    }
    const saved = await this.flushSave();
    if (!saved || !stillSafeToReload(this.textDraftDirty(), this.content !== this.savedContent)) {
      this.toast = {
        message: 'That change is not saved on this device yet. Try again in a moment.',
      };
      return;
    }
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    const controller = sw?.controller;
    if (controller) {
      await new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(resolve, 2000);
        channel.port1.onmessage = () => {
          clearTimeout(timer);
          resolve();
        };
        controller.postMessage({ type: 'refresh-shell' }, [channel.port2]);
      });
    }
    // Typing can start while the worker refreshes (up to 2 s): check again right before reloading.
    if (!stillSafeToReload(this.textDraftDirty(), this.content !== this.savedContent)) {
      this.toast = {
        message:
          'You started typing while the update was preparing. Finish or save it, then update.',
      };
      return;
    }
    if (typeof location !== 'undefined') location.reload();
  }

  private createLoop(): SyncLoop {
    return new SyncLoop({
      sync: () => (this.client as SyncClient).sync(),
      acquire: originLock(typeof navigator !== 'undefined' ? navigator.locks : undefined),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (id) => clearInterval(id as ReturnType<typeof setTimeout>),
      random: () => Math.random(),
      onStart: () => {
        this.passSeq++;
        this.syncDot = 'syncing';
      },
      onReport: (report) => {
        this.afterSyncWork = this.afterSync(report);
      },
      onFailure: (err) => {
        const token = this.passSeq;
        this.failureWork = this.handleSyncFailure(err, token).catch(() => {
          // A failed outbox read must never leave the dot stuck on Syncing.
          if (token !== this.passSeq) return;
          this.syncReason = 'The sync did not finish. Try again.';
          this.syncRetryable = true;
          this.syncDot = 'failed';
        });
      },
      onBusy: () => {
        // Another tab is flushing this origin's outbox; this tab's next trigger or poll catches up.
        if (this.syncDot === 'syncing') this.syncDot = 'saved';
      },
    });
  }

  /** Settles the state after a failed pass. The outbox is read first: a pass can record a refusal (or a
   *  conflict) and then throw later (e.g. the following pull fails), and automatic loop passes only come
   *  through here — deciding from stale in-memory counts would hide the refused entries. */
  private async handleSyncFailure(err: unknown, token: number): Promise<void> {
    await this.refreshOutbox();
    // A newer pass started while the outbox was being read: its state wins, not this stale settle.
    if (token !== this.passSeq) return;
    // An unresolved conflict outranks a failed pass; refused ops outrank a network failure because Try
    // again can never resend them, so the banner must keep saying so.
    if (this.conflicts.length > 0) {
      this.syncDot = 'conflict';
      this.syncReason = null;
      this.syncRetryable = true;
      return;
    }
    if (this.outboxFailed > 0) {
      this.syncDot = 'failed';
      this.syncRetryable = false;
      this.syncReason = refusedReason(this.outboxFailed);
      return;
    }
    const failure = describeSyncFailure(err);
    this.syncReason = failure.reason;
    this.syncRetryable = true;
    this.syncDot = failure.dot;
  }

  /** After one sync pass: refresh the list and the conflict queue, then settle the status dot. */
  private async afterSync(report: ClientSyncReport): Promise<void> {
    this.syncReason = null;
    this.syncRetryable = true;
    if (!this.linkIndexSynced || report.pulled > 0 || report.pushed > 0 || report.resynced) {
      await this.refreshLinkIndex();
    }
    if (report.pulled > 0 || report.pushed > 0 || report.resynced) {
      await this.hydrateWanted();
      await this.refreshTags();
    }
    await this.refreshOutbox();
    await this.refreshNotes();
    if (this.conflicts.length > 0 || report.conflicts > 0) {
      this.syncDot = 'conflict';
    } else if (this.outboxFailed > 0) {
      // Refused entries stay in the outbox as failed, so the state survives later clean passes.
      this.syncDot = 'failed';
      this.syncRetryable = false;
      this.syncReason = refusedReason(this.outboxFailed);
    } else {
      this.syncDot = 'saved';
    }
    // A successful pass means the whole index is here, whatever the server's `_ink/`-inclusive count says.
    this.firstSync.indexSynced = true;
    if (this.firstSync.interrupted && this.firstSyncComplete()) this.firstSync.interrupted = false;
    if (this.currentPath && this.content === this.savedContent) await this.reloadFromReplica();
  }

  /** Brings in the missing bodies this device's sizing wants (D44, D79): today and recents for medium. */
  private async hydrateWanted(): Promise<void> {
    if (!this.client || !this.replica) return;
    const rows = await this.replica.read((tx) => tx.allNotes());
    let paths: string[] = [];
    if (this.deviceSizing === 'everything') {
      paths = rows
        .filter((n) => !n.deleted && !n.path.startsWith('_ink/') && n.hasBody === false)
        .map((n) => n.path);
    } else if (this.deviceSizing === 'medium') {
      paths = recentPaths(rows, this.dailyToday ? dailyPath(this.dailyToday) : undefined);
    }
    if (paths.length === 0) return;
    try {
      await this.client.prefetch(paths);
    } catch {
      // offline: the next sync retries
    }
  }

  /** Copies the server's tag lists onto the replica's index rows so offline lists can filter (D79). */
  private async refreshTags(): Promise<void> {
    if (!this.api || !this.replica) return;
    try {
      const all = await listAllNotes(this.api);
      const byPath: Record<string, (typeof all)[number]> = {};
      for (const n of all) byPath[n.path] = n;
      await this.replica.transaction(async (tx) => {
        for (const row of await tx.allNotes()) {
          const summary = byPath[row.path];
          if (!summary) continue;
          const same =
            row.tags !== undefined &&
            row.tags.length === summary.tags.length &&
            row.tags.every((t, i) => t === summary.tags[i]);
          if (!same) await tx.putNote({ ...row, tags: summary.tags });
        }
      });
    } catch {
      // offline or the server is down: keep whatever tags the replica knows
    }
  }

  /**
   * Restocks the device link index from GET /api/index/links (D89). Paths with pending outbox entries
   * keep their locally parsed rows until they resolve; every other path follows the server.
   */
  private async refreshLinkIndex(): Promise<void> {
    if (!this.api || !this.replica) return;
    try {
      const res = await this.api.linkIndex();
      const replica = this.replica;
      await replica.transaction(async (tx) => {
        const pending = touchedPaths(await tx.outbox());
        const server = new SvelteMap(res.notes.map((n) => [n.path, n]));
        for (const rec of await tx.allLinkIndex()) {
          if (!pending.has(rec.path) && !server.has(rec.path)) await tx.deleteLinkIndex(rec.path);
        }
        for (const n of res.notes) {
          if (pending.has(n.path)) continue;
          await tx.putLinkIndex({
            path: n.path,
            aliases: Array.isArray(n.aliases) ? n.aliases : [],
            links: (Array.isArray(n.links) ? n.links : []) as LinkIndexRecord['links'],
          });
        }
      });
      this.linkIndexSynced = true;
      await this.loadAliasesFromReplica();
    } catch {
      // offline or the server is down: the replica's index stays what this device has
    }
  }

  private async loadAliasesFromReplica(): Promise<void> {
    if (!this.replica) return;
    const rows = await this.replica.read((tx) => tx.allLinkIndex());
    this.aliasesByPath = new SvelteMap(rows.map((r) => [r.path, r.aliases ?? []]));
    this.resolverEpoch++;
  }

  /** Reads the outbox: unresolved conflicts for the banners, and the oldest wait for the warning (D79). */
  async refreshOutbox(): Promise<void> {
    if (!this.replica) return;
    const entries = await this.replica.read((tx) => tx.outbox());
    this.conflicts = entries.filter((e) => e.status === 'conflict');
    this.outboxWaiting = entries.filter((e) => e.status === 'pending').length;
    this.outboxFailed = entries.filter((e) => e.status === 'failed').length;
    let oldest: number | null = null;
    for (const e of entries) {
      if (e.status === 'conflict' || typeof e.createdAt !== 'number') continue;
      if (oldest === null || e.createdAt < oldest) oldest = e.createdAt;
    }
    this.oldestOutboxAt = oldest;
  }

  /** Reads the outbox's unresolved conflicts (kept for the S8a callers). */
  async refreshConflicts(): Promise<void> {
    await this.refreshOutbox();
  }

  /** True when something has waited longer than the slow-software threshold (D79). */
  outboxStale(now = Date.now()): boolean {
    return this.oldestOutboxAt !== null && now - this.oldestOutboxAt > OLD_OUTBOX_MS;
  }

  /** The note list comes from the replica's index: the whole vault's titles, even offline (D39, D79). */
  async refreshNotes(): Promise<void> {
    if (!this.replica) return;
    const local = await this.replica.read((tx) => tx.allNotes());
    const attachments = await this.replica.read((tx) => tx.allAttachments());
    const linkIndex = await this.replica.read((tx) => tx.allLinkIndex());
    this.aliasesByPath = new SvelteMap(linkIndex.map((r) => [r.path, r.aliases ?? []]));
    this.resolverEpoch++;
    const live = local.filter((n) => !n.deleted && !n.path.startsWith('_ink/'));
    this.syncSearchIndex(local);
    this.notes = live
      .map((n) => ({
        path: n.path,
        hash: n.hash,
        size: n.hasBody === false ? 0 : n.content.length,
        updated_at: n.updatedAt,
        title: titleOf(n.path),
        tags: n.hasBody === false ? (n.tags ?? []) : noteTags(n.content),
      }))
      .sort((a, b) => b.updated_at - a.updated_at);
    const heldPaths = live.filter((n) => n.hasBody !== false).map((n) => n.path);
    this.replicaStats = {
      notes: live.length,
      held: heldPaths.length,
      bodyBytes: live.reduce((sum, n) => sum + (n.hasBody === false ? 0 : textBytes(n.content)), 0),
      attachments: attachments.filter((a) => !a.deleted).length,
    };
    const neededPaths =
      this.deviceSizing === 'everything'
        ? live.map((n) => n.path)
        : this.deviceSizing === 'medium'
          ? recentPaths(live, this.dailyToday ? dailyPath(this.dailyToday) : undefined)
          : [];
    this.firstSync.total = live.length;
    this.firstSync.needed = neededPaths.length;
    this.firstSync.held = neededPaths.filter((p) => heldPaths.includes(p)).length;
  }

  /** Push what is waiting and pull what is new; never throws at the UI. */
  async syncNow(): Promise<void> {
    if (!this.client || !this.api || !this.loop) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      await this.flushSave();
    }
    try {
      await this.loop.now();
      await this.afterSyncWork;
      await this.failureWork;
    } finally {
      // Also after a failed or partial pass: a write that queued directly and called syncNow (no
      // pushSoon) or a push that landed before the pull failed must leave the count honest.
      await this.refreshOutbox();
    }
  }

  private async reloadFromReplica(): Promise<void> {
    const path = this.currentPath;
    if (!this.replica || !path) return;
    const note = await this.replica.read((tx) => tx.getNote(path));
    if (!note || note.deleted) return;
    // Never clobber editor words typed while the read was in flight: if the path changed or there are
    // unsaved edits now, the next save flushes and pushes them instead.
    if (this.currentPath !== path || this.content !== this.savedContent) return;
    if (note.content === this.savedContent) return;
    this.content = note.content;
    this.savedContent = note.content;
  }

  async openNote(path: string): Promise<void> {
    await this.flushSave();
    let content: string | null = null;
    if (this.client) {
      try {
        // Hydrates by head hash when this device holds only the index row (D39, D79).
        content = await this.client.openBody(path);
      } catch {
        this.toast = { message: 'This note is not on this device yet. Connect and open it again.' };
        return;
      }
    }
    if (content === null && this.api) {
      // Not in the replica at all yet (a brand-new device before its first sync): seed from the server,
      // so the next edit's outbox op carries the right base_hash.
      try {
        const head = await this.api.getNote(path);
        content = head.content;
        if (this.replica) {
          const replica = this.replica;
          await replica.transaction(async (tx) => {
            await tx.putNote({
              path: head.path,
              hash: head.hash,
              content: head.content,
              updatedAt: head.updated_at,
              deleted: false,
              hasBody: true,
            });
          });
        }
      } catch {
        this.toast = { message: 'That note could not be opened' };
        return;
      }
    }
    if (content === null) {
      this.toast = { message: 'That note could not be opened' };
      return;
    }
    this.currentPath = path;
    this.noteIdentity++;
    this.applySizing();
    this.content = content;
    this.savedContent = this.content;
    this.screen = 'note';
    // Opening a note may have hydrated its body or seeded it from the server: both change what the
    // device index can find, so it re-reads the replica rather than waiting for the next sync pass.
    void this.refreshSearchIndex();
    this.drawer = false;
    this.chipsVisible = false;
    await this.loadLinks(path);
  }

  /** A cached resolver over the replica's live notes and their aliases (D89). */
  private noteResolver(): LinkResolver {
    if (this.resolverCache && this.resolverCache.epoch === this.resolverEpoch) {
      return this.resolverCache.resolver;
    }
    const files: LinkFile[] = this.notes
      .filter((n) => !n.path.startsWith('_ink/'))
      .map((n) => ({ path: n.path, kind: 'note', aliases: this.aliasesByPath.get(n.path) ?? [] }));
    const resolver = createLinkResolver(files);
    this.resolverCache = { epoch: this.resolverEpoch, resolver };
    return resolver;
  }

  /** Resolves a wikilink target among live notes (path, basename or alias) without touching the network. */
  resolveTargetPath(target: string, sourcePath = this.currentPath ?? ''): string | undefined {
    return this.noteResolver().resolve(sourcePath, target);
  }

  /** True when a wikilink target has no live note: shown as dangling and creates on tap (D89). */
  isDanglingTarget(target: string, sourcePath = this.currentPath ?? ''): boolean {
    return this.resolveTargetPath(target, sourcePath) === undefined;
  }

  /** Follows a wikilink target; a dangling one creates and opens the note (D88, D89). */
  async openTarget(target: string, heading?: string, sourcePath?: string): Promise<void> {
    const raw = target.trim();
    const source = sourcePath ?? this.currentPath ?? '';
    const match = this.resolveTargetPath(raw, source);
    if (match) {
      await this.openNote(match);
      if (heading) this.requestHeadingScroll(heading);
      return;
    }
    if (!this.client) {
      this.toast = { message: 'Notes cannot be created yet.' };
      return;
    }
    const create = createTargetFromLink(raw, source);
    if (!create.ok) {
      this.toast = { message: create.error };
      return;
    }
    const existing = this.notes.find((n) => foldPath(n.path) === foldPath(create.path));
    if (existing) {
      await this.openNote(existing.path);
      if (heading) this.requestHeadingScroll(heading);
      return;
    }
    const result = await this.createNoteForLink(raw, source);
    if (!result.ok) {
      this.toast = { message: result.error };
      return;
    }
    await this.openNote(result.path);
    if (heading) this.requestHeadingScroll(heading);
  }

  /**
   * Creates the note a dangling link or the picker's create row names, deduped per target (D89): a
   * second tap while the first is in flight awaits the same create, then opens it.
   */
  private createNoteForLink(
    rawTarget: string,
    sourcePath?: string,
  ): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
    if (!this.client) return Promise.resolve({ ok: false, error: 'Notes cannot be created yet.' });
    const create = createTargetFromLink(rawTarget, sourcePath ?? this.currentPath ?? '');
    if (!create.ok) return Promise.resolve(create);
    const existing = this.notes.find((n) => foldPath(n.path) === foldPath(create.path));
    if (existing) return Promise.resolve({ ok: true as const, path: existing.path });
    const key = foldPath(create.path);
    const pending = this.pendingCreates.get(key);
    if (pending) return pending;
    const work = (async (): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
      try {
        const row = this.replica
          ? await this.replica.read((tx) => tx.getNote(create.path))
          : undefined;
        if (!row || row.deleted) await this.client!.create(create.path, '');
      } catch {
        return { ok: false as const, error: `"${create.title}" could not be created.` };
      }
      await this.refreshNotes();
      const online = typeof navigator === 'undefined' || navigator.onLine;
      this.toast = {
        message: online
          ? `Created "${create.title}"`
          : 'Saved on this device, will send when online',
      };
      this.pushSoon();
      return { ok: true as const, path: create.path };
    })();
    this.pendingCreates.set(key, work);
    void work.finally(() => this.pendingCreates.delete(key));
    return work;
  }

  /** Creates the note named by the picker's create row without navigating (D89). */
  async createLinkedNote(
    rawTarget: string,
  ): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
    return this.createNoteForLink(rawTarget);
  }

  private async pickerData(): Promise<{
    notes: NoteSummary[];
    attachments: AttachmentRecord[];
    files: LinkFileLike[];
    resolver: LinkResolver;
  }> {
    const notes = this.notes.filter((n) => !n.path.startsWith('_ink/'));
    let attachments: AttachmentRecord[] = [];
    if (this.replica) {
      try {
        attachments = (await this.replica.read((tx) => tx.allAttachments())).filter(
          (a) => !a.deleted,
        );
      } catch {
        attachments = [];
      }
    }
    const files: LinkFileLike[] = [
      ...notes.map((n) => ({ path: n.path, kind: 'note' })),
      ...attachments.map((a) => ({ path: a.path, kind: 'attachment' })),
    ];
    const resolver = createLinkResolver(
      files.map((f) => ({
        ...f,
        aliases: f.kind === 'note' ? (this.aliasesByPath.get(f.path) ?? []) : [],
      })),
    );
    return { notes, attachments, files, resolver };
  }

  /** Immediate local picker matches by title/path (and attachment filenames for ![[), plus a create row. */
  async pickerLocal(
    query: string,
    embed: boolean,
    sourcePath: string | null,
  ): Promise<{ local: PickerOption[]; create?: PickerOption; files: LinkFileLike[] }> {
    const data = await this.pickerData();
    const trimmed = query.trim();
    const limit = embed ? 8 : 12;
    const local = localNoteOptions(query, data.notes, data.files, limit);
    if (embed) {
      const atts = localAttachmentOptions(query, data.attachments, data.files, 8);
      const seen = new SvelteSet(local.map((o) => o.path));
      for (const a of atts) if (!seen.has(a.path)) local.push(a);
    }
    // Body words from the device index (D98): offline this is the only body search there is, and online
    // the server's FTS5 results merge in on top. The same index and ranking as the Search screen.
    if (trimmed !== '') {
      void this.searchEpoch;
      const seen = new SvelteSet(local.map((o) => o.path));
      for (const hit of this.searchIndex.bodyMatches(trimmed, limit)) {
        if (local.length >= limit) break;
        if (seen.has(hit.path)) continue;
        seen.add(hit.path);
        local.push({
          type: 'note',
          title: hit.title,
          path: hit.path,
          folder: folderOf(hit.path),
          snippet: plainText(hit.snippet),
          insert: insertTargetFor(hit.path, 'note', data.files),
        });
      }
    }
    let create: PickerOption | undefined;
    if (!embed && trimmed !== '') {
      const src = sourcePath ?? this.currentPath ?? '';
      const target = createTargetFromLink(trimmed, src);
      if (target.ok && data.resolver.resolve(src, trimmed) === undefined) {
        create = {
          type: 'create',
          title: `Create note "${trimmed}"`,
          path: target.path,
          insert: target.target,
        };
      }
    }
    return { local, create, files: data.files };
  }

  /** FTS5 body matches from the server for the picker (online only; local matching is instant). */
  async pickerRemote(query: string): Promise<RemoteResult[]> {
    const q = query.trim();
    if (!q || !this.api) return [];
    try {
      const res = await this.api.search({ q, limit: 8 });
      return res.results.map((r) => ({ path: r.path, title: r.title, snippet: r.snippet }));
    } catch {
      return [];
    }
  }

  /** Combines local + remote picker options and pins a create row at the tail (D89). */
  pickerMerge(
    local: readonly PickerOption[],
    remote: readonly RemoteResult[],
    files: readonly LinkFileLike[],
    create: PickerOption | undefined,
  ): PickerOption[] {
    return finalPickerOptions(local, remote, files, create);
  }

  /** Tag autocomplete options from the replica's tag rows and the open note's current words. */
  async pickerTags(query: string, currentContent: string): Promise<PickerOption[]> {
    const q = query.trim().toLowerCase();
    const counts = new SvelteMap<string, number>();
    const add = (tag: string) => counts.set(tag, (counts.get(tag) ?? 0) + 1);
    for (const n of this.notes) for (const t of n.tags) add(t);
    for (const t of noteTags(currentContent)) add(t);
    const tags = [...counts.keys()].filter(
      (t) =>
        t.toLowerCase() !== q &&
        (q === '' || t.toLowerCase().startsWith(q) || t.toLowerCase().includes(q)),
    );
    tags.sort((a, b) => {
      const aPrefix = q !== '' && a.toLowerCase().startsWith(q) ? 0 : 1;
      const bPrefix = q !== '' && b.toLowerCase().startsWith(q) ? 0 : 1;
      return aPrefix - bPrefix || (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b);
    });
    return tags.slice(0, 12).map((tag) => ({
      type: 'tag' as const,
      title: `#${tag}`,
      insert: tag,
    }));
  }

  /** Object URLs (and the media type known with them) for attachment bytes fetched into this session,
   *  keyed by content hash (S3c). */
  private attachmentUrls = new SvelteMap<string, { url: string; mediaType: string }>();

  /**
   * One attachment embed's bytes on demand (S3c, D101; D79): the target resolves among the replica's
   * live attachments with the wikilink ranking (bare name first, same folder preferred), then
   * `fetchBlob` reads the replica or fetches once into IndexedDB (never the HTTP cache). Returns null
   * when no attachment matches; `url` is null when the bytes are neither held nor fetchable.
   */
  async loadAttachment(target: string, sourcePath = ''): Promise<LoadedAttachment | null> {
    if (!this.replica) return null;
    let rows: AttachmentRecord[];
    try {
      const all = await this.replica.read((tx) => tx.allAttachments());
      rows = all.filter((a) => !a.deleted);
    } catch {
      return null;
    }
    const resolver = createLinkResolver(
      rows.map((a) => ({ path: a.path, kind: 'attachment' as const })),
    );
    const path = resolver.resolve(sourcePath || (this.currentPath ?? ''), target);
    const att = path ? rows.find((a) => a.path === path) : undefined;
    if (!att) return null;
    const mediaType = att.mediaType ?? '';
    const cached = this.attachmentUrls.get(att.hash);
    if (cached)
      return { path: att.path, mediaType: cached.mediaType || mediaType, url: cached.url };
    let blob: Blob | null = null;
    try {
      blob = this.client
        ? await this.client.fetchBlob(att.hash)
        : ((await this.replica.read((tx) => tx.getBlob(att.hash))) ?? null);
    } catch {
      blob = null;
    }
    if (!blob) return { path: att.path, mediaType, url: null };
    const url = URL.createObjectURL(blob);
    const known = mediaType || blob.type;
    this.attachmentUrls.set(att.hash, { url, mediaType: known });
    return { path: att.path, mediaType: known, url };
  }

  /** Renders one `![[Note]]` transclusion: resolves the target and reads its body if held (D89). */
  async embedNote(
    target: string,
    sourcePath?: string,
  ): Promise<{ path: string; title: string; content: string | null } | undefined> {
    const path = this.resolveTargetPath(target, sourcePath ?? this.currentPath ?? '');
    if (!path) return undefined;
    let content: string | null = null;
    if (this.replica) {
      const row = await this.replica.read((tx) => tx.getNote(path));
      if (row && !row.deleted) {
        if (row.hasBody !== false) content = row.content;
        else if (this.client) {
          try {
            content = await this.client.openBody(path);
            // The body landed in the replica (and may have evicted another): keep the index honest.
            if (content !== null) void this.refreshSearchIndex();
          } catch {
            content = null;
          }
        }
      }
    }
    return { path, title: titleOf(path), content };
  }

  /** Filters the Notes list to one tag; selecting the same tag again clears it (D89). */
  selectTag(tag: string): void {
    const next = tag.toLowerCase();
    this.tagFilter = this.tagFilter === next ? null : next;
    this.noteTab = 'notes';
  }

  clearTagFilter(): void {
    this.tagFilter = null;
  }

  /** Heading anchor requests from a `[[Note#Heading]]` link; the editor/reading pane scrolls on change. */
  headingJump = $state<{ heading: string; nonce: number } | null>(null);

  requestHeadingScroll(heading: string): void {
    const clean = heading.trim();
    if (clean === '') return;
    this.headingJump = { heading: clean, nonce: (this.headingJump?.nonce ?? 0) + 1 };
  }

  async loadLinks(path: string): Promise<void> {
    if (this.replica) {
      try {
        this.links = await this.localLinks(path);
        return;
      } catch {
        // fall back to the server when the replica read failed
      }
    }
    if (!this.api) return;
    try {
      this.links = await this.api.links(path);
    } catch {
      this.links = null;
    }
  }

  /** Backlinks and links out computed from the replica's synced link index, so they work offline (D89). */
  private async localLinks(path: string): Promise<LinkInfo> {
    const replica = this.replica;
    if (!replica) throw new Error('no replica');
    const data = await replica.read(async (tx) => ({
      notes: await tx.allNotes(),
      attachments: await tx.allAttachments(),
      index: await tx.allLinkIndex(),
    }));
    const byPath = new SvelteMap(data.index.map((r) => [r.path, r]));
    const live = new SvelteSet<string>();
    const files: LinkFile[] = [];
    for (const n of data.notes) {
      if (n.deleted) continue;
      live.add(n.path);
      files.push({ path: n.path, kind: 'note', aliases: byPath.get(n.path)?.aliases ?? [] });
    }
    for (const a of data.attachments) {
      if (!a.deleted) files.push({ path: a.path, kind: 'attachment' });
    }
    const resolver = createLinkResolver(files);
    const outgoing = (byPath.get(path)?.links ?? []).map((l) => ({
      dst_raw: l.dst_raw,
      dst_path: resolver.resolve(path, l.dst_raw) ?? null,
      kind: l.kind,
    }));
    const back = new SvelteMap<string, { path: string; kind: string }>();
    for (const rec of data.index) {
      if (!live.has(rec.path)) continue;
      for (const l of rec.links) {
        if (resolver.resolve(rec.path, l.dst_raw) === path) {
          // One backlink row per source note (the UI lists a note once even if it links several ways).
          if (!back.has(rec.path)) back.set(rec.path, { path: rec.path, kind: l.kind });
        }
      }
    }
    return { outgoing, backlinks: [...back.values()].sort((a, b) => a.path.localeCompare(b.path)) };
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

  /** Writes the current content through the sync client (local replica + outbox) and pushes. Returns
   *  whether the words are now safe on this device (true when there was nothing to save). */
  async flushSave(): Promise<boolean> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.client || !this.currentPath) return true;
    if (this.content === this.savedContent) {
      if (this.syncDot === 'saving') this.syncDot = 'saved';
      return true;
    }
    const path = this.currentPath;
    const text = this.content;
    try {
      const existing = this.replica ? await this.replica.read((tx) => tx.getNote(path)) : undefined;
      if (existing && !existing.deleted && existing.hasBody === false) {
        // The body never reached this device: hydrate it rather than overwrite the server with a blank base.
        try {
          await this.client.openBody(path);
          void this.refreshSearchIndex();
        } catch {
          this.toast = { message: 'Connect once to bring this note here before editing it.' };
          if (this.syncDot !== 'syncing') this.syncDot = 'offline';
          return false;
        }
      }
      if (existing && !existing.deleted) await this.client.update(path, text);
      else await this.client.create(path, text);
      this.savedContent = text;
      if (this.syncDot !== 'syncing') this.syncDot = 'saved';
      this.pushSoon();
      return true;
    } catch {
      this.syncDot = 'failed';
      return false;
    }
  }

  /** A local write landed in the outbox: refresh the waiting count and sync after a short debounce (S8a). */
  private pushSoon(): void {
    this.loop?.wrote();
    void this.refreshOutbox();
    // A local write is searchable at once, before it syncs (S6b done-when).
    void this.refreshSearchIndex();
  }

  // --- search, the quick switcher and the command palette (S6b, D98) -----------------------------------

  /** localStorage for the palette's pins and recents, or null when the browser refuses it. */
  private listStorage(): ListStorage {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  }

  private readPalette(): void {
    const storage = this.listStorage();
    this.palettePins = readList(storage, PINS_KEY);
    this.paletteRecents = readList(storage, RECENTS_KEY);
  }

  /** Re-reads the replica's notes into the search index; cheap enough to run after a local write. */
  async refreshSearchIndex(): Promise<void> {
    if (!this.replica) return;
    const rows = await this.replica.read((tx) => tx.allNotes());
    this.syncSearchIndex(rows);
  }

  /**
   * Makes the search index match the replica: a note whose hash or held body changed is re-indexed,
   * a note that is gone or tombstoned is dropped. Everything else is left alone, so a sync pass that
   * brings one new note does not re-index the vault.
   */
  private syncSearchIndex(rows: readonly NoteRecord[]): void {
    const seen = new SvelteSet<string>();
    let changed = false;
    for (const n of rows) {
      if (n.deleted || n.path.startsWith('_ink/')) continue;
      seen.add(n.path);
      const held = n.hasBody !== false;
      const stamp = `${n.hash}:${held ? 'body' : 'index'}`;
      if (this.searchIndexed.get(n.path) === stamp) continue;
      this.searchIndex.set({
        path: n.path,
        title: titleOf(n.path),
        tags: held ? noteTags(n.content) : (n.tags ?? []),
        updatedAt: n.updatedAt,
        body: held ? n.content : null,
      });
      this.searchIndexed.set(n.path, stamp);
      changed = true;
    }
    for (const path of [...this.searchIndexed.keys()]) {
      if (seen.has(path)) continue;
      this.searchIndex.delete(path);
      this.searchIndexed.delete(path);
      changed = true;
    }
    if (changed) this.searchEpoch++;
  }

  /**
   * The notes closest in meaning to the note at path, from the server's meaning index (D100). Empty with
   * no connection, no API or no index built yet: the Search screen's Related section stays hidden.
   */
  async relatedFor(path: string, limit = 3): Promise<RelatedNote[]> {
    if (!this.api || path === '') return [];
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];
    try {
      const res = await this.api.related(path, limit);
      return res.related;
    } catch {
      return [];
    }
  }

  /** The Search screen's hits for the box text and chips, searched on this device (G1). */
  searchHits(limit = 30): SearchHit[] {
    void this.searchEpoch;
    return this.searchIndex.search(this.searchBox, {
      folder: this.searchFolder,
      tag: this.searchTag,
      limit,
    });
  }

  /** Whether the Search screen has anything to search on yet (a word, an operator or a chip). */
  searchActive(): boolean {
    void this.searchEpoch;
    const q = parseQuery(this.searchBox);
    return (
      q.terms.length > 0 ||
      q.tags.length > 0 ||
      q.paths.length > 0 ||
      this.searchFolder !== null ||
      this.searchTag !== null
    );
  }

  /** Folder chips for the Search screen, built from the vault, busiest first (D98). */
  searchFolders(): { folder: string; count: number }[] {
    const counts = new SvelteMap<string, number>();
    for (const n of this.notes) {
      const folder = folderOf(n.path);
      if (folder === '') continue;
      counts.set(folder, (counts.get(folder) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([folder, count]) => ({ folder, count }))
      .sort((a, b) => b.count - a.count || a.folder.localeCompare(b.folder))
      .slice(0, 8);
  }

  /** Tag chips for the Search screen, built from the vault, most used first (D98). */
  searchTags(): { tag: string; count: number }[] {
    const counts = new SvelteMap<string, number>();
    for (const n of this.notes) {
      for (const t of n.tags) counts.set(t.toLowerCase(), (counts.get(t.toLowerCase()) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, 8);
  }

  /** A Folder chip: selecting the same folder again clears it. */
  selectSearchFolder(folder: string): void {
    this.searchFolder = this.searchFolder === folder ? null : folder;
  }

  /** A Tag chip: selecting the same tag again clears it. */
  selectSearchTag(tag: string): void {
    const next = tag.toLowerCase();
    this.searchTag = this.searchTag === next ? null : next;
  }

  /** The no-match state's Clear: empties the box and both chips. */
  clearSearch(): void {
    this.searchBox = '';
    this.searchFolder = null;
    this.searchTag = null;
  }

  /** Every command Inky Letters can do right now, grouped for the palette (D28: new function, new command). */
  commands(): Command[] {
    const hasNote = this.currentPath !== null;
    const inSlipBox =
      this.notes.find((n) => n.path === this.currentPath)?.tags.includes(FLEETING_TAG) ?? false;
    return [
      { id: 'new', group: 'Capture', title: 'New note', shortcut: 'N', enabled: true },
      { id: 'fleeting', group: 'Capture', title: 'New fleeting note', enabled: true },
      { id: 'capture-today', group: 'Capture', title: "Add to today's note", enabled: true },
      { id: 'inbox', group: 'Capture', title: 'Process the slip box', enabled: true },
      {
        id: 'send-slip',
        group: 'This note',
        title: 'Send to slip box',
        enabled: hasNote && !inSlipBox,
      },
      { id: 'history', group: 'This note', title: 'Show history', enabled: hasNote },
      { id: 'export', group: 'This note', title: 'Export this note', enabled: hasNote },
      { id: 'notes', group: 'Go to', title: 'Notes', enabled: true },
      { id: 'today', group: 'Go to', title: "Today's note", shortcut: 'D', enabled: true },
      { id: 'search', group: 'Go to', title: 'Search', shortcut: 'Ctrl+Shift+F', enabled: true },
      { id: 'literature', group: 'Go to', title: 'Literature', enabled: true },
      { id: 'graph', group: 'Go to', title: 'Graph', shortcut: 'G', enabled: true },
      { id: 'trash', group: 'Go to', title: 'Trash', enabled: true },
      {
        id: 'reading',
        group: 'View',
        title: 'Toggle Reading mode',
        shortcut: 'E',
        enabled: hasNote,
      },
      { id: 'sync', group: 'Sync', title: 'Sync now', enabled: true },
      {
        id: 'conflict',
        group: 'Sync',
        title: 'Review a conflict',
        enabled: this.conflicts.length > 0,
      },
      { id: 'prefs', group: 'Settings', title: 'Open settings', enabled: true },
    ];
  }

  /** The palette's sections for a query: Pinned, Recent, then the grouped list (D28). */
  paletteSections(query: string): PaletteSection[] {
    return sectionsFor(this.commands(), this.palettePins, this.paletteRecents, query);
  }

  /** The switcher's commands for the typed text (D98: notes first, then a short command list). */
  switcherCommands(query: string): Command[] {
    const commands = this.commands();
    const q = query.trim();
    if (q === '') {
      return commands.filter(
        (c) => c.enabled && (SWITCHER_COMMAND_IDS as readonly string[]).includes(c.id),
      );
    }
    return filterCommands(commands, q).slice(0, 6);
  }

  /** The switcher's notes for the typed text: fuzzy titles, most recent first when empty (G2). */
  switcherNotes(query: string, limit?: number): SwitcherNote[] {
    void this.searchEpoch;
    const notes: SwitcherNote[] = this.notes.map((n) => ({
      path: n.path,
      title: n.title,
      updatedAt: n.updated_at,
    }));
    return rankSwitcherNotes(query, notes, limit ?? (query.trim() === '' ? 5 : 7));
  }

  /** Opens the switcher (Cmd/Ctrl+K) or the palette (Cmd/Ctrl+Shift+P), or closes it when already open. */
  openSwitcher(which: 'switcher' | 'palette'): void {
    // The capture sheet owns the keyboard while it is open (its own Escape and Cmd/Ctrl+Enter rules).
    if (this.captureOpen) return;
    this.overlay = this.overlay === which ? null : which;
  }

  closeOverlay(): void {
    this.overlay = null;
  }

  /** Pins or unpins a command, per device, in storage (D28). */
  pinCommand(id: string): void {
    this.palettePins = togglePin(this.palettePins, id);
    writeList(this.listStorage(), PINS_KEY, this.palettePins);
  }

  /** Records a command as recently used, per device, in storage (D28). */
  private rememberCommand(id: string): void {
    this.paletteRecents = pushRecent(this.paletteRecents, id);
    writeList(this.listStorage(), RECENTS_KEY, this.paletteRecents);
  }

  /** Runs one command by id from the palette or the capture sheet's command mode. */
  async runCommand(id: string): Promise<void> {
    this.closeOverlay();
    const command = this.commands().find((c) => c.id === id);
    if (!command || !command.enabled) return;
    this.rememberCommand(id);
    switch (id) {
      case 'new':
        this.openCapture('note');
        break;
      case 'fleeting':
        this.openCapture('fleeting');
        break;
      case 'capture-today':
        this.openCapture('today');
        break;
      case 'inbox':
        this.go('inbox');
        break;
      case 'send-slip': {
        const path = this.currentPath;
        if (!path) break;
        const error = await this.sendToSlipBox(path);
        this.toast = { message: error ?? 'Sent to the slip box' };
        break;
      }
      case 'history':
        await this.openHistoryScreen();
        break;
      case 'export':
        this.exportCurrent();
        break;
      case 'notes':
        this.drawer = { kind: 'notes' };
        break;
      case 'today':
        this.go('daily');
        break;
      case 'search':
        this.go('search');
        break;
      case 'literature':
        this.go('literature');
        break;
      case 'graph':
        this.go('graph');
        break;
      case 'trash':
        this.go('trash');
        break;
      case 'reading':
        if (this.currentPath) this.reading = !this.reading;
        break;
      case 'sync':
        await this.syncNow();
        break;
      case 'conflict':
        await this.openConflict();
        break;
      case 'prefs':
        this.go('prefs');
        break;
      default:
        break;
    }
  }

  // --- capture, daily notes and the slip box (D42, D74, D75) -------------------------------------------

  private readDailyCache(): void {
    try {
      const raw = localStorage.getItem(DAILY_SETTINGS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { zone?: unknown; day_start?: unknown };
      if (
        typeof parsed.zone === 'string' &&
        parsed.zone !== '' &&
        typeof parsed.day_start === 'number' &&
        validDayStart(parsed.day_start)
      ) {
        this.dailySettings = { zone: parsed.zone, day_start: parsed.day_start };
      }
    } catch {
      // a broken cache just means the defaults until /api/today answers
    }
  }

  private writeDailyCache(): void {
    try {
      localStorage.setItem(DAILY_SETTINGS_KEY, JSON.stringify(this.dailySettings));
    } catch {
      // private mode: the cache is optional
    }
  }

  private readCaptureDest(): void {
    try {
      const stored = localStorage.getItem(CAPTURE_DEST_KEY);
      this.captureDest = isCaptureDest(stored) ? stored : 'note';
    } catch {
      this.captureDest = 'note';
    }
  }

  rememberCaptureDest(dest: CaptureDest): void {
    this.captureDest = dest;
    try {
      localStorage.setItem(CAPTURE_DEST_KEY, dest);
    } catch {
      // private mode: the destination just is not remembered
    }
  }

  /** Opens the capture sheet; with no argument it reopens on the remembered destination (D74). */
  openCapture(dest?: CaptureDest): void {
    if (dest) this.rememberCaptureDest(dest);
    else this.readCaptureDest();
    this.captureFolder = 'Inbox';
    this.captureOpen = true;
    void this.refreshToday();
  }

  /**
   * Opens the capture sheet for a new note in a chosen folder (the drawer's folder plus, D96). Unlike
   * openCapture it does not change the remembered destination; a kept draft still keeps its own folder (D95).
   */
  openCaptureIn(folder: string): void {
    this.captureDest = 'note';
    this.captureFolder = folder;
    this.captureOpen = true;
    void this.refreshToday();
  }

  closeCapture(): void {
    this.captureOpen = false;
  }

  /** The server's day when it answers, otherwise the same rule computed from the cached settings. */
  async refreshToday(): Promise<TodayInfo> {
    if (this.api) {
      try {
        const info = await this.api.today();
        this.todayInfo = info;
        this.dailySettings = { zone: info.zone, day_start: info.day_start };
        this.dailyToday = info.date;
        this.applySizing();
        this.writeDailyCache();
        return info;
      } catch {
        // offline or the server is down: compute the same rule from the cached settings
      }
    }
    const info = currentToday(this.dailySettings.zone, this.dailySettings.day_start);
    this.todayInfo = info;
    this.dailyToday = info.date;
    this.applySizing();
    return info;
  }

  async openToday(): Promise<void> {
    const info = await this.refreshToday();
    await this.openDaily(info.date);
  }

  /**
   * Opens a daily note in the Today screen. A day with no note opens as an empty draft: nothing is written
   * until the first edit or capture (D42, D75).
   */
  async openDaily(date: string): Promise<void> {
    await this.flushSave();
    const path = dailyPath(date);
    const content = await this.loadNoteIntoReplica(path);
    this.currentPath = path;
    this.applySizing();
    this.dailyDate = date;
    this.content = content ?? '';
    this.savedContent = this.content;
    this.screen = 'daily';
    this.reading = false;
    this.drawer = false;
    this.moreOpen = false;
    this.chipsVisible = false;
    this.links = null;
    if (content !== null) void this.loadLinks(path);
  }

  /** The live replica content for a note, hydrating an index-only row or seeding from the server. */
  private async loadNoteIntoReplica(path: string): Promise<string | null> {
    if (this.replica) {
      const note = await this.replica.read((tx) => tx.getNote(path));
      if (note && !note.deleted) {
        if (note.hasBody !== false) return note.content;
        if (this.client) {
          try {
            const body = await this.client.openBody(path);
            // Today's note and the slip box read through here: a hydrated body must be searchable at once.
            if (body !== null) void this.refreshSearchIndex();
            return body;
          } catch {
            return null;
          }
        }
        return null;
      }
    }
    if (!this.api || !this.replica) return null;
    try {
      const head = await this.api.getNote(path);
      const replica = this.replica;
      await replica.transaction(async (tx) => {
        await tx.putNote({
          path: head.path,
          hash: head.hash,
          content: head.content,
          updatedAt: head.updated_at,
          deleted: false,
          hasBody: true,
        });
      });
      void this.refreshSearchIndex();
      return head.content;
    } catch {
      return null;
    }
  }

  /** Appends one capture entry through the sync client, seeding the head for an exact separator. */
  private async appendToNote(path: string, entry: string): Promise<void> {
    if (!this.client) throw new Error('sync: no client');
    const existing = await this.loadNoteIntoReplica(path);
    await this.client.append(path, appendBlock(existing, entry), true);
    void this.refreshSearchIndex();
    if (this.currentPath === path && this.content === this.savedContent) {
      await this.reloadFromReplica();
    }
  }

  /** Sends the capture sheet's contents. Returns an error string for the sheet, or null when saved. */
  async capture(input: CaptureInput): Promise<string | null> {
    if (!this.client) return 'This browser cannot save yet.';
    const text = input.text.replace(/\r\n/g, '\n').trim();
    if (text === '') return 'Write something to capture first.';
    const online = typeof navigator === 'undefined' || navigator.onLine;
    const info = await this.refreshToday();
    try {
      if (input.dest === 'today') {
        await this.appendToNote(info.path, captureEntry(text, info.time));
        this.toast = {
          message: online ? "Added to today's note" : 'Saved on this device, will send when online',
        };
        this.pushSoon();
        return null;
      }
      const folder = input.dest === 'fleeting' ? 'Inbox' : input.folder;
      const target = captureTarget({
        // The title field belongs to New note; a Fleeting capture always derives its title from the text.
        titleInput: input.dest === 'fleeting' ? '' : input.title,
        text,
        folder,
        existingPaths: this.notes.map((n) => n.path),
      });
      if (!target.ok) return target.error;
      const content = input.dest === 'fleeting' ? fleetingBody(text) : captureBody(text);
      await this.client.create(target.path, content);
      const now = Date.now();
      this.notes = [
        {
          path: target.path,
          hash: '',
          size: content.length,
          updated_at: now,
          title: target.title,
          tags: input.dest === 'fleeting' ? [FLEETING_TAG] : [],
        },
        ...this.notes.filter((n) => n.path !== target.path),
      ].sort((a, b) => b.updated_at - a.updated_at);
      if (input.alsoLog) {
        await this.appendToNote(info.path, logEntry(target.title, info.time));
      }
      const created =
        input.dest === 'fleeting'
          ? 'Saved to the slip box'
          : `Created "${target.title}" in ${folderOf(target.path) || 'the top level'}`;
      this.toast = { message: online ? created : 'Saved on this device, will send when online' };
      this.pushSoon();
      return null;
    } catch {
      return 'That could not be saved.';
    }
  }

  /** Saves the day start and home zone to _ink/settings.md through normal sync ops (D42, D75). */
  async saveDailySettings(zone: string, dayStart: number): Promise<string | null> {
    if (!this.client) return 'Settings cannot be saved yet.';
    try {
      let content = '';
      let exists = false;
      if (this.replica) {
        const note = await this.replica.read((tx) => tx.getNote(SETTINGS_PATH));
        if (note && !note.deleted) {
          content = note.content;
          exists = true;
        }
      }
      if (!exists) {
        const fetched = await this.loadNoteIntoReplica(SETTINGS_PATH);
        if (fetched !== null) {
          content = fetched;
          exists = true;
        }
      }
      let next = setProperty(content, 'timezone', zone);
      next = setProperty(next, 'day_start', String(dayStart));
      if (exists) await this.client.update(SETTINGS_PATH, next);
      else await this.client.create(SETTINGS_PATH, next);
      this.dailySettings = { zone, day_start: dayStart };
      this.writeDailyCache();
      this.todayInfo = currentToday(zone, dayStart);
      this.dailyToday = this.todayInfo.date;
      void this.syncNow().then(() => this.refreshToday());
      return null;
    } catch {
      return 'The daily settings could not be saved.';
    }
  }

  /** The slip box: live notes carrying the fleeting tag (D22, D75), most recent first. */
  fleetingNotes(): NoteSummary[] {
    return this.notes.filter((n) => isFleeting(n.tags));
  }

  /** Short plain-text previews for the slip box cards, read from the local replica. */
  async notePreviews(paths: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    if (!this.replica || paths.length === 0) return out;
    const records = await this.replica.read((tx) => tx.allNotes());
    for (const r of records) {
      if (!r.deleted && paths.includes(r.path)) out[r.path] = previewText(r.content);
    }
    return out;
  }

  /** Files a fleeting note into a folder: strips the tag, then moves the note (D75). */
  async fileNote(path: string, folder: string): Promise<string | null> {
    return this.moveNote(path, folder);
  }

  /** Lets a fleeting note go to Archive/ (D29, D75). */
  async letGo(path: string): Promise<string | null> {
    return this.moveNote(path, 'Archive');
  }

  private async moveNote(path: string, folder: string): Promise<string | null> {
    if (!this.client) return 'That note could not be moved.';
    const title = titleOf(path);
    const clean = folder
      .normalize('NFC')
      .trim()
      .replace(/^\/+|\/+$/g, '');
    const target = clean === '' ? `${title}.md` : `${clean}/${title}.md`;
    const moves = foldPath(target) !== foldPath(path);
    if (moves && this.notes.some((n) => n.path !== path && foldPath(n.path) === foldPath(target))) {
      return `A note called ${title} already exists in ${clean || 'the top level'}.`;
    }
    if (this.currentPath === path) await this.flushSave();
    try {
      const content = await this.loadNoteIntoReplica(path);
      if (content === null) return 'That note could not be moved.';
      const next = removeTag(content, FLEETING_TAG);
      if (next !== content) {
        await this.client.update(path, next);
        if (this.currentPath === path) {
          this.content = next;
          this.savedContent = next;
        }
      }
      if (moves) await this.client.move(path, target);
    } catch {
      return 'That note could not be moved.';
    }
    // A filed note keeps its place in the history under its new path (D94).
    if (moves) this.trail.rename(path, target);
    const now = Date.now();
    this.notes = this.notes
      .map((n) =>
        n.path === path
          ? {
              ...n,
              path: moves ? target : n.path,
              updated_at: moves ? now : n.updated_at,
              tags: n.tags.filter((t) => t !== FLEETING_TAG),
            }
          : n,
      )
      .sort((a, b) => b.updated_at - a.updated_at);
    if (moves && this.currentPath === path) {
      this.currentPath = target;
      this.applySizing();
      void this.loadLinks(target);
    }
    this.pushSoon();
    return null;
  }

  /** Sends a note to the slip box from the note menu: adds the tag, then moves it to Inbox/ (D40, D75). */
  async sendToSlipBox(path: string): Promise<string | null> {
    if (!this.client) return 'That note could not be moved.';
    const title = titleOf(path);
    const target = `Inbox/${title}.md`;
    const moves = foldPath(folderOf(path)) !== 'inbox';
    if (moves && this.notes.some((n) => n.path !== path && foldPath(n.path) === foldPath(target))) {
      return `A note called ${title} already exists in Inbox.`;
    }
    if (this.currentPath === path) await this.flushSave();
    try {
      const content = await this.loadNoteIntoReplica(path);
      if (content === null) return 'That note could not be moved.';
      const next = addTag(content, FLEETING_TAG);
      if (next !== content) {
        await this.client.update(path, next);
        if (this.currentPath === path) {
          this.content = next;
          this.savedContent = next;
        }
      }
      if (moves) await this.client.move(path, target);
    } catch {
      return 'That note could not be moved.';
    }
    // A filed note keeps its place in the history under its new path (D94).
    if (moves) this.trail.rename(path, target);
    const now = Date.now();
    this.notes = this.notes
      .map((n) =>
        n.path === path
          ? {
              ...n,
              path: moves ? target : n.path,
              updated_at: now,
              tags: n.tags.includes(FLEETING_TAG) ? n.tags : [...n.tags, FLEETING_TAG],
            }
          : n,
      )
      .sort((a, b) => b.updated_at - a.updated_at);
    if (moves && this.currentPath === path) {
      this.currentPath = target;
      this.applySizing();
      void this.loadLinks(target);
    }
    this.pushSoon();
    return null;
  }

  // --- conflicts (S8a, D77, G7) ------------------------------------------------------------------------

  /**
   * Loads base, ours and theirs for one conflicted outbox entry. Base and theirs come from
   * GET /api/contents/{hash}; ours is the device's own words from the conflicted op.
   */
  private async loadConflict(entry: OutboxEntry): Promise<ConflictView | null> {
    if (!this.api || !this.replica) return null;
    const conflict = entry.conflict;
    const path = entry.op.path;
    const toPath = entry.op.to_path;
    const local = await this.replica.read((tx) => tx.getNote(path));
    const ours = entry.op.content ?? (local && !local.deleted ? local.content : '');
    // A move op carries no content: the moved words live at the destination in the replica.
    let moved: string | undefined;
    if (entry.op.kind === 'note.move' && toPath) {
      const dest = await this.replica.read((tx) => tx.getNote(toPath));
      if (dest && !dest.deleted) moved = dest.content;
    }
    const transport = this.api.transport;
    return buildConflictView(
      {
        seq: entry.seq,
        path,
        title: titleOf(path),
        opKind: entry.op.kind,
        toPath,
        reason: conflict?.reason ?? '',
        baseHash: conflict?.base_hash,
        headHash: conflict?.head_hash,
        headDeleted: conflict?.head_deleted === true,
        ours,
        moved,
      },
      (hash) => transport.content(hash),
    );
  }

  /** Checks each unresolved conflict for a clean merge, so the banner can offer one-tap Merge (G7). */
  async prepareConflicts(): Promise<void> {
    const next: Record<number, { clean: boolean; merged: string }> = {};
    for (const entry of this.conflicts) {
      const view = await this.loadConflict(entry);
      if (view)
        next[entry.seq] = { clean: view.kind === 'merge' && view.clean, merged: view.merged };
    }
    this.conflictPreviews = next;
  }

  /** Opens the conflict screen on one conflicted note (the first when no seq is given). */
  async openConflict(seq?: number): Promise<void> {
    await this.refreshConflicts();
    const entry = seq === undefined ? this.conflicts[0] : this.conflicts.find((e) => e.seq === seq);
    if (!entry) {
      this.screen = 'prefs';
      this.prefsPage = 'sync';
      return;
    }
    const view = await this.loadConflict(entry);
    if (!view) {
      this.toast = { message: 'That conflict could not be loaded' };
      return;
    }
    this.conflictView = view;
    this.screen = 'conflict';
    this.moreOpen = false;
    this.drawer = false;
  }

  /** One-tap merge from the banner when the conflict has no real clash (G7); otherwise opens it. */
  async mergeConflict(seq: number): Promise<void> {
    const preview = this.conflictPreviews[seq];
    if (!preview || !preview.clean) {
      await this.openConflict(seq);
      return;
    }
    await this.answerConflict(seq, 'merge', preview.merged);
  }

  /** Answers a conflict: a new outbox entry at the tail, then a sync (D57). */
  async answerConflict(seq: number, choice: ResolutionChoice, content?: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.resolve(seq, { choice, content });
    } catch {
      this.toast = { message: 'That answer could not be saved' };
      return;
    }
    this.conflictView = null;
    await this.syncNow();
    if (choice === 'merge') this.toast = { message: 'Merged and saved as a new version' };
    await this.refreshConflicts();
    if (this.conflicts.length > 0) {
      await this.openConflict();
      return;
    }
    this.screen = 'prefs';
    this.prefsPage = 'sync';
  }

  /** Back from the conflict screen to Settings > Sync. */
  backToSync(): void {
    this.screen = 'prefs';
    this.prefsPage = 'sync';
  }

  /** The merge preview for the conflict screen's per-hunk choices (D77). */
  mergePreview(choices: (MergeChoice | undefined)[]): { text: string; ready: boolean } {
    const view = this.conflictView;
    if (!view) return { text: '', ready: false };
    return mergeWithChoices(view.base, view.ours, view.theirs, choices);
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
    // The replica now holds the new path: re-read it so search knows the new title at once, offline too.
    void this.refreshSearchIndex();
    const now = Date.now();
    this.trail.rename(from, target.path);
    this.currentPath = target.path;
    this.applySizing();
    this.notes = this.notes
      .map((n) =>
        n.path === from ? { ...n, path: target.path, title: target.title, updated_at: now } : n,
      )
      .sort((a, b) => b.updated_at - a.updated_at);
    this.toast = { message: `Renamed to ${target.title}` };
    // Backlinks for the new path only exist once the move has been pushed, so reload after the sync.
    void this.syncNow().then(() => {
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
    this.applySizing();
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
    this.pushSoon();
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
    void this.syncNow().then(() => {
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

  // --- export (S8b, G8, D79) ----------------------------------------------------------------------------

  /**
   * Downloads every live note body this device holds as a zip, straight from the replica — the server may
   * be down or the browser offline. Returns how many notes went in.
   */
  async exportAll(): Promise<number> {
    if (!this.replica) return 0;
    const rows = await this.replica.read((tx) => tx.allNotes());
    const live = rows.filter(
      (n) => !n.deleted && n.hasBody !== false && !n.path.startsWith('_ink/'),
    );
    const enc = new TextEncoder();
    const zip = buildZip(
      live.map((n) => ({
        path: n.path,
        data: enc.encode(n.content),
        mtimeMs: n.updatedAt,
      })),
    );
    this.download(
      exportName(Date.now()),
      new Blob([zip.buffer as ArrayBuffer], { type: 'application/zip' }),
    );
    this.toast = {
      message: `Exported ${live.length} ${live.length === 1 ? 'note' : 'notes'}`,
    };
    return live.length;
  }

  /** Downloads the open note's words as a markdown file (the old-outbox warning's export). */
  exportCurrent(): boolean {
    if (!this.currentPath) {
      this.toast = { message: 'Open the note you want to export first.' };
      return false;
    }
    const name = this.currentPath.split('/').pop() ?? 'note.md';
    const bytes = new Uint8Array(new TextEncoder().encode(this.content));
    this.download(name, new Blob([bytes], { type: 'text/markdown;charset=utf-8' }));
    this.toast = { message: `Exported ${name}` };
    return true;
  }

  private download(filename: string, blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // --- version history (S8b, G3) ------------------------------------------------------------------------

  /**
   * Loads the note's version list from the server and shows the newest version's diff. History is server
   * data: offline it says so and the note keeps working (D79).
   */
  async loadHistory(path?: string | null): Promise<void> {
    const target = path ?? this.currentPath;
    if (!target) return;
    if (this.historyPath !== target) {
      this.historyPath = target;
      this.versionSel = null;
      this.versionDiff = [];
      this.restoreAskId = null;
    }
    this.versionsLoading = true;
    this.versionsError = null;
    try {
      if (!this.api) throw new Error('no api');
      const { versions } = await this.api.versions(target);
      this.versions = versions;
      const sel = versions.find((v) => v.id === this.versionSel) ?? versions[0];
      if (!sel) {
        this.versionSel = null;
        this.versionDiff = [];
        return;
      }
      await this.selectVersion(sel.id);
    } catch {
      this.versions = [];
      this.versionDiff = [];
      this.versionsError =
        'History needs a connection to your server. Your notes keep working offline.';
    } finally {
      this.versionsLoading = false;
    }
  }

  /** Selects one version and diffs it against the version before it. */
  async selectVersion(id: number): Promise<void> {
    this.versionSel = id;
    const idx = this.versions.findIndex((v) => v.id === id);
    const row = this.versions[idx];
    this.restoreAskId = null;
    this.versionDiff = [];
    if (!row || !this.api) return;
    this.versionDiffLoading = true;
    try {
      const transport = this.api.transport;
      const cur = await transport.content(row.hash);
      const prev = idx >= 0 ? this.versions[idx + 1] : undefined;
      const before = prev ? await transport.content(prev.hash) : null;
      if (this.versionSel === id) this.versionDiff = versionDiff(before, cur);
    } catch {
      if (this.versionSel === id) this.versionDiff = [];
    } finally {
      if (this.versionSel === id) this.versionDiffLoading = false;
    }
  }

  /** The summary of the selected version, for the changes header. */
  selectedVersionNote(): string {
    const row = this.versions.find((v) => v.id === this.versionSel);
    if (!row) return '';
    return versionSummary(row.kind, diffCounts(this.versionDiff));
  }

  versionKind(kind: string): string {
    return versionKindLabel(kind);
  }

  versionWhen(ts: number): string {
    return formatWhen(ts);
  }

  versionDevice(device: string): string {
    return deviceLabel(device, this.deviceId, this.deviceNameLabel());
  }

  private deviceNameLabel(): string {
    try {
      return localStorage.getItem('ink-device-name') ?? 'This browser';
    } catch {
      return 'This device';
    }
  }

  askRestoreVersion(id: number): void {
    this.restoreAskId = id;
  }

  cancelRestoreVersion(): void {
    this.restoreAskId = null;
  }

  /** Opens the note's history as its own screen (from the note menu). */
  async openHistoryScreen(): Promise<void> {
    if (!this.currentPath) return;
    await this.flushSave();
    this.drawer = false;
    this.moreOpen = false;
    this.screen = 'history';
    await this.loadHistory(this.currentPath);
  }

  backFromHistory(): void {
    this.screen = 'note';
  }

  /**
   * Restores a version as a NEW version on top of today's head (G3): nothing is removed from history.
   * Goes through the ordinary sync outbox, so it queues offline like any edit.
   */
  async restoreVersion(id: number): Promise<void> {
    const row = this.versions.find((v) => v.id === id);
    const path = this.historyPath;
    if (!row || !path || !this.client || !this.api) return;
    let content: string;
    try {
      content = await this.api.transport.content(row.hash);
    } catch {
      this.toast = { message: 'That version could not be loaded. Connect and try again.' };
      return;
    }
    try {
      const current = this.replica ? await this.replica.read((tx) => tx.getNote(path)) : undefined;
      if (current && !current.deleted) await this.client.update(path, content);
      else await this.client.create(path, content);
    } catch {
      this.toast = { message: 'That version could not be restored.' };
      return;
    }
    this.restoreAskId = null;
    this.toast = { message: 'Restored as a new version' };
    if (this.currentPath === path && this.content === this.savedContent) {
      this.content = content;
      this.savedContent = content;
    }
    this.pushSoon();
    // After the restore lands, show the new head: it is the newest version in the list.
    this.versionSel = null;
    void this.syncNow().then(async () => {
      if (this.historyPath === path) await this.loadHistory(path);
      await this.refreshNotes();
    });
  }

  // --- trash (S8b, G3): deleted notes are tombstones and can always come back ---------------------------

  /** Reads the tombstoned rows of the replica's index for the Trash screen. */
  async refreshTrash(): Promise<void> {
    if (!this.replica) return;
    const rows = await this.replica.read((tx) => tx.allNotes());
    const meta = await this.replica.read((tx) => tx.getMeta());
    const selfId = meta?.deviceId ?? this.deviceId;
    const selfName = meta?.deviceName ?? this.deviceNameLabel();
    this.trash = rows
      .filter((n) => n.deleted && !n.path.startsWith('_ink/'))
      .map((n) => ({
        path: n.path,
        title: titleOf(n.path),
        folder: folderOf(n.path),
        deletedAt: n.deletedAt ?? n.updatedAt,
        deletedByLabel: deviceLabel(n.deletedBy ?? '', selfId, selfName),
      }))
      .sort((a, b) => b.deletedAt - a.deletedAt);
  }

  /** Opens the Trash screen and loads its list. */
  async openTrash(): Promise<void> {
    await this.refreshTrash();
    this.screen = 'trash';
    this.drawer = false;
    this.moreOpen = false;
  }

  /**
   * Restores a trashed note to its old path with its last words, fetched from the head hash when this
   * device does not hold the body (D79). It is a normal `note.create`, so it queues offline too.
   */
  async restoreFromTrash(path: string): Promise<void> {
    if (!this.client || !this.replica || !this.api) return;
    const row = await this.replica.read((tx) => tx.getNote(path));
    const title = titleOf(path);
    if (!row || !row.deleted) {
      this.toast = { message: `${title} is not in the trash.` };
      return;
    }
    if (this.notes.some((n) => foldPath(n.path) === foldPath(path))) {
      this.toast = { message: `${title} could not be restored: that name is taken now.` };
      return;
    }
    let content: string;
    try {
      content = await this.api.transport.content(row.hash);
    } catch {
      this.toast = { message: 'Connect to restore this note.' };
      return;
    }
    try {
      await this.client.create(path, content);
    } catch {
      this.toast = { message: `${title} could not be restored.` };
      return;
    }
    this.toast = { message: `Restored ${title}` };
    await this.refreshTrash();
    this.pushSoon();
    await this.openNote(path);
    void this.syncNow();
  }

  go(screen: ScreenName): void {
    if (screen === 'prefs') this.prefsPage = 'root';
    if (screen === 'daily') {
      this.drawer = false;
      this.moreOpen = false;
      void this.openToday();
      return;
    }
    if (screen === 'trash') {
      void this.openTrash();
      return;
    }
    this.screen = screen;
    this.drawer = false;
    this.moreOpen = false;
  }

  // --- going back (D94) ---------------------------------------------------------------------------------

  /** What is on the main column now, as a place a swipe can return to. */
  place(): Place {
    const screen = this.screen;
    if (screen === 'note' || screen === 'history') {
      return { screen, path: this.currentPath ?? undefined };
    }
    if (screen === 'daily') return { screen, date: this.dailyDate };
    if (screen === 'prefs') return { screen, page: this.prefsPage };
    return { screen };
  }

  visit(place: Place): void {
    if (this.restoring === 0) this.trail.visit(place);
  }

  /** Starts returning to the previous place; false when there is nowhere to go back to. */
  goBack(): boolean {
    // One at a time: a swipe that lands while the last is still arriving would be undone by it.
    if (this.restoring > 0) return true;
    const place = this.trail.back(
      (p) => p.path === undefined || this.notes.some((n) => n.path === p.path),
    );
    if (!place) return false;
    void this.restore(place);
    return true;
  }

  private async restore(place: Place): Promise<void> {
    this.restoring++;
    try {
      await this.show(place);
    } finally {
      this.restoring--;
      // Records wherever this actually landed, including anywhere the person went in the meantime.
      this.visit(this.place());
    }
  }

  private async show(place: Place): Promise<void> {
    this.drawer = false;
    this.moreOpen = false;
    if (place.screen === 'note' && place.path) await this.openNote(place.path);
    else if (place.screen === 'daily' && place.date) await this.openDaily(place.date);
    else if (place.screen === 'history' && place.path) {
      await this.openNote(place.path);
      await this.openHistoryScreen();
    } else if (place.screen === 'trash') await this.openTrash();
    else {
      this.screen = place.screen as ScreenName;
      if (place.page) this.prefsPage = place.page;
    }
  }

  dismissToast(): void {
    this.toast = null;
  }
}
