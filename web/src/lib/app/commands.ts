/**
 * The command registry and the switcher/palette query rules (S6b, D27, D28, D98): pure logic, no DOM and
 * no Svelte. A command is one thing the app can do; every new function registers one here, so the palette
 * is always the complete list of what Inky Letters can do. Pins and recents live per device in storage,
 * never in the vault.
 */

export type CommandGroup = 'Capture' | 'This note' | 'Go to' | 'View' | 'Sync' | 'Settings';

/** The order the palette groups commands in (D27). */
export const GROUP_ORDER: readonly CommandGroup[] = [
  'Capture',
  'This note',
  'Go to',
  'View',
  'Sync',
  'Settings',
];

export interface Command {
  id: string;
  group: CommandGroup;
  title: string;
  /** The keys that also reach it, for the hint at the right of the row. */
  shortcut?: string;
  /** False when the command cannot run right now (no note open, no conflict); it is hidden. */
  enabled: boolean;
}

export interface PaletteSection {
  label: string;
  commands: Command[];
}

const RECENT_SHOWN = 3;
const RECENT_KEPT = 6;

export function foldText(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Enabled commands whose title or group contains every word of `query`, case-folded. */
export function filterCommands(commands: readonly Command[], query: string): Command[] {
  const q = foldText(query.trim());
  const terms = q.split(/\s+/).filter(Boolean);
  return commands.filter((c) => {
    if (!c.enabled) return false;
    if (terms.length === 0) return true;
    const hay = foldText(`${c.title} ${c.group}`);
    return terms.every((t) => hay.includes(t));
  });
}

/**
 * The palette's list (D28): with no query, Pinned then Recent (never repeating a pin) then the full list
 * in group order; with a query, only the matches, grouped. Empty sections are dropped.
 */
export function paletteSections(
  commands: readonly Command[],
  pins: readonly string[],
  recents: readonly string[],
  query: string,
): PaletteSection[] {
  const enabled = commands.filter((c) => c.enabled);
  const byId = new Map(enabled.map((c) => [c.id, c]));
  const q = query.trim();
  if (q !== '') {
    return GROUP_ORDER.map((group) => ({
      label: group as string,
      commands: filterCommands(enabled, q).filter((c) => c.group === group),
    })).filter((s) => s.commands.length > 0);
  }

  const sections: PaletteSection[] = [];
  const pinned = pins.map((id) => byId.get(id)).filter((c): c is Command => !!c);
  if (pinned.length > 0) sections.push({ label: 'Pinned', commands: pinned });
  const pinSet = new Set(pinned.map((c) => c.id));
  const recent = recents
    .filter((id) => !pinSet.has(id))
    .map((id) => byId.get(id))
    .filter((c): c is Command => !!c)
    .slice(0, RECENT_SHOWN);
  if (recent.length > 0) sections.push({ label: 'Recent', commands: recent });
  for (const group of GROUP_ORDER) {
    const list = enabled.filter((c) => c.group === group);
    if (list.length > 0) sections.push({ label: group, commands: list });
  }
  return sections;
}

/** Pin or unpin one command, keeping the order pins were made in. */
export function togglePin(pins: readonly string[], id: string): string[] {
  return pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id];
}

/** Moves `id` to the front of the recents, without repeats, keeping at most `limit`. */
export function pushRecent(recents: readonly string[], id: string, limit = RECENT_KEPT): string[] {
  return [id, ...recents.filter((r) => r !== id)].slice(0, limit);
}

/** The part of the storage API this module uses; null stands for a store that is not available. */
export type ListStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
} | null;

/** Reads a stored list of ids; junk, a wrong shape or a refused store is an empty list, never a throw. */
export function readList(storage: ListStorage, key: string): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

export function writeList(storage: ListStorage, key: string, ids: readonly string[]): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(ids));
  } catch {
    // A full or refused store loses the pins, never the note.
  }
}

export interface SwitcherInput {
  mode: 'notes' | 'palette';
  query: string;
}

/** One box (D27): notes by default, commands behind a leading `>`. */
export function parseSwitcher(raw: string): SwitcherInput {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('>')) return { mode: 'palette', query: trimmed.slice(1).trim() };
  return { mode: 'notes', query: trimmed.trim() };
}
