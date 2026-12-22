/**
 * Per-device replica sizing (D39, D44, D79): the index is always whole; the bodies are the cache. This
 * module is pure so the policy is tested without IndexedDB, and the sync client and the settings screen
 * ask it the same questions.
 */
import type { NoteRecord } from './types';

export type SizingMode = 'everything' | 'medium' | 'titles';

/** Locked by the D44 measurements (D80): 200 opened notes or 8 MiB of note bodies, whichever first. */
export const MEDIUM_MAX_NOTES = 200;
export const MEDIUM_MAX_BYTES = 8 * 1024 * 1024;

/** How many of the most recently updated notes a medium device prefetches after its first sync. */
export const MEDIUM_RECENT_PREFETCH = 20;

export interface SizingPolicy {
  mode: SizingMode;
  /** Defaults to the D80 lock: 200 notes and 8 MiB. */
  maxNotes?: number;
  maxBytes?: number;
  /** Paths whose bodies are never evicted: today's note, the open note, outbox paths (D44, D79). */
  protectedPaths?: Iterable<string>;
}

/** True when the note row holds its body on this device. Absent `hasBody` means held (a v2 row). */
export function holdsBody(n: NoteRecord): boolean {
  return !n.deleted && n.hasBody !== false;
}

/** UTF-8 byte length of text: the unit the medium cap counts (D44: bytes of the markdown). */
export function textBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Whether this device wants the body of a note at `path`: always for everything; only protected paths
 * for titles; for medium, protected paths plus notes it already holds or has opened. A note it has never
 * seen stays index-only until opened (or explicitly hydrated).
 */
export function wantsBody(
  path: string,
  existing: NoteRecord | undefined,
  policy: SizingPolicy,
): boolean {
  if (protectedSet(policy).has(path)) return true;
  switch (policy.mode) {
    case 'everything':
      return true;
    case 'titles':
      return false;
    case 'medium':
      return existing !== undefined && (holdsBody(existing) || existing.openedAt !== undefined);
  }
}

export interface SizingResult {
  /** Paths whose bodies stay (or which should be hydrated). */
  keep: Set<string>;
  /** Paths whose bodies must be dropped from the replica, leaving the index row. */
  evict: string[];
}

/**
 * Which bodies to keep given the index rows and this device's policy. Protected paths always stay, even
 * past the caps ("never lose a word": outbox, today, the open note). Everything else is least-recently
 * opened first: the medium cap counts held bodies or opened notes against the note and byte budgets.
 */
export function selectBodies(notes: NoteRecord[], policy: SizingPolicy): SizingResult {
  const protectedPaths = protectedSet(policy);
  const live = notes.filter((n) => !n.deleted);
  const keep = new Set<string>();
  if (policy.mode === 'everything') {
    for (const n of live) if (holdsBody(n) || n.openedAt !== undefined) keep.add(n.path);
    return { keep, evict: [] };
  }
  if (policy.mode === 'titles') {
    for (const n of live) {
      if (holdsBody(n) && protectedPaths.has(n.path)) keep.add(n.path);
    }
    const evict = live.filter((n) => holdsBody(n) && !keep.has(n.path)).map((n) => n.path);
    return { keep, evict };
  }
  const maxNotes = policy.maxNotes ?? MEDIUM_MAX_NOTES;
  const maxBytes = policy.maxBytes ?? MEDIUM_MAX_BYTES;
  let count = 0;
  let bytes = 0;
  for (const n of live) {
    if (protectedPaths.has(n.path) && holdsBody(n)) {
      keep.add(n.path);
      count++;
      bytes += textBytes(n.content);
    }
  }
  const pool = live
    .filter((n) => !keep.has(n.path) && (holdsBody(n) || n.openedAt !== undefined))
    .sort((a, b) => {
      const ta = a.openedAt ?? a.updatedAt;
      const tb = b.openedAt ?? b.updatedAt;
      return tb - ta || a.path.localeCompare(b.path);
    });
  for (const n of pool) {
    if (count >= maxNotes) break;
    const size = textBytes(n.content);
    if (bytes + size > maxBytes) break;
    keep.add(n.path);
    count++;
    bytes += size;
  }
  const evict = live.filter((n) => holdsBody(n) && !keep.has(n.path)).map((n) => n.path);
  return { keep, evict };
}

/** The paths a medium device prefetches after its first sync: today plus the most recently updated. */
export function recentPaths(notes: NoteRecord[], todayPath: string | undefined): string[] {
  const live = notes.filter((n) => !n.deleted);
  live.sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));
  const out: string[] = [];
  if (todayPath && live.some((n) => n.path === todayPath)) out.push(todayPath);
  for (const n of live) {
    if (out.length >= MEDIUM_RECENT_PREFETCH) break;
    if (!out.includes(n.path)) out.push(n.path);
  }
  return out;
}

function protectedSet(policy: SizingPolicy): Set<string> {
  return new Set(policy.protectedPaths ?? []);
}
