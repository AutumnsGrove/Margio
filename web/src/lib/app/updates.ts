/**
 * Deciding when the installed app may refresh itself to a newer shell (G10, issue #30 follow-up).
 *
 * A Home Screen app can sit on a cached shell for days: it resumes without navigating, so the worker's
 * `revalidate` never runs and the only Reload button was buried in Settings > Sync. On a cold open the
 * app refreshes and reloads itself once, guarded per target build in sessionStorage so a shell that
 * cannot refresh never loops. Mid-session a stale shell shows the update bar instead.
 */

export const AUTO_UPDATE_KEY = 'ink-auto-update-for';

/** The slice of sessionStorage the guard needs. */
export interface UpdateStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** True when a silent auto-reload is safe: stale, ready, nothing unsaved and no field focused. */
export function canAutoUpdate(state: {
  stale: boolean;
  ready: boolean;
  saving: boolean;
  dirty: boolean;
  typing: boolean;
  captureDirty: boolean;
}): boolean {
  return (
    state.stale &&
    state.ready &&
    !state.saving &&
    !state.dirty &&
    !state.typing &&
    !state.captureDirty
  );
}

/** The last check right before a reload: no capture draft, no unsaved editor words, no field being
 *  typed in (title rename, property inputs, capture; a focused but empty field does not count). */
export function stillSafeToReload(captureDirty: boolean, dirty: boolean, typing: boolean): boolean {
  return !captureDirty && !dirty && !typing;
}

/**
 * Claims the one silent auto-update for `target` (the newer build). Returns false when this session
 * already tried for that build, or when storage is unavailable (then the update bar is the way).
 */
export function claimAutoUpdate(storage: UpdateStorage | null, target: string): boolean {
  if (!storage || target === '') return false;
  try {
    if (storage.getItem(AUTO_UPDATE_KEY) === target) return false;
    storage.setItem(AUTO_UPDATE_KEY, target);
    return true;
  } catch {
    return false;
  }
}
