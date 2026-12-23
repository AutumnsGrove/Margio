import { describe, expect, it } from 'vitest';

import {
  AUTO_UPDATE_KEY,
  canAutoUpdate,
  claimAutoUpdate,
  stillSafeToReload,
  type UpdateStorage,
} from './updates';

function memoryStorage(): UpdateStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

const clean = {
  stale: true,
  ready: true,
  saving: false,
  dirty: false,
  typing: false,
  captureDirty: false,
};

describe('auto-updating the installed shell on a cold open', () => {
  it('happy: allows a cold, clean stale app', () => {
    expect(canAutoUpdate(clean)).toBe(true);
  });

  it('bad: refuses when the shell is current, not ready, saving, dirty or a field is focused', () => {
    expect(canAutoUpdate({ ...clean, stale: false })).toBe(false);
    expect(canAutoUpdate({ ...clean, ready: false })).toBe(false);
    expect(canAutoUpdate({ ...clean, saving: true })).toBe(false);
    expect(canAutoUpdate({ ...clean, dirty: true })).toBe(false);
    expect(canAutoUpdate({ ...clean, typing: true })).toBe(false);
    // A typed capture draft survives even when focus has left its textarea.
    expect(canAutoUpdate({ ...clean, captureDirty: true })).toBe(false);
  });

  it('bad: the pre-reload check refuses a capture draft, unsaved editor words or typed-in field', () => {
    expect(stillSafeToReload(false, false, false)).toBe(true);
    expect(stillSafeToReload(true, false, false)).toBe(false);
    expect(stillSafeToReload(false, true, false)).toBe(false);
    expect(stillSafeToReload(false, false, true)).toBe(false);
    expect(stillSafeToReload(true, true, true)).toBe(false);
  });

  it('happy: claims once per target build, and again for a newer one', () => {
    const storage = memoryStorage();
    expect(claimAutoUpdate(storage, 'r180.a')).toBe(true);
    expect(storage.getItem(AUTO_UPDATE_KEY)).toBe('r180.a');
    expect(claimAutoUpdate(storage, 'r180.a')).toBe(false);
    expect(claimAutoUpdate(storage, 'r181.b')).toBe(true);
  });

  it('sad: no storage, an empty target or a throwing storage never claims a reload', () => {
    expect(claimAutoUpdate(null, 'r180.a')).toBe(false);
    expect(claimAutoUpdate(memoryStorage(), '')).toBe(false);
    const broken: UpdateStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(claimAutoUpdate(broken, 'r180.a')).toBe(false);
  });
});
