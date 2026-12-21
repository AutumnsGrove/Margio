import type { SyncDot } from '../app/session.svelte';

/** The settings dot: green when saved, amber while saving, grey offline, red on conflict or failure. */
export function dotClass(dot: SyncDot): string {
  switch (dot) {
    case 'saved':
      return '';
    case 'saving':
    case 'syncing':
      return 'sync';
    case 'offline':
      return 'off';
    default:
      return 'conf';
  }
}

export function syncWord(dot: SyncDot): string {
  switch (dot) {
    case 'saved':
      return 'Saved';
    case 'saving':
      return 'Saving';
    case 'syncing':
      return 'Syncing';
    case 'offline':
      return 'Offline';
    case 'conflict':
      return 'Needs your answer';
    default:
      return 'Could not send';
  }
}
