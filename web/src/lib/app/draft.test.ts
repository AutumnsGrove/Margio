import { describe, expect, it } from 'vitest';

import { DraftStore, type Draft } from './draft';

const draft: Draft = { title: 'T', text: 'synthetic words', folder: 'Notes', alsoLog: true };

function memory(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

const broken = {
  getItem: (): string => {
    throw new Error('private mode');
  },
  setItem: (): void => {
    throw new Error('quota');
  },
  removeItem: (): void => {
    throw new Error('private mode');
  },
};

describe('DraftStore', () => {
  it('happy: keeps the words across a restart', () => {
    const storage = memory();
    new DraftStore(() => storage).keep(draft);
    expect(new DraftStore(() => storage).read()).toEqual(draft);
  });

  it('happy: an emptied draft is forgotten', () => {
    const storage = memory();
    const store = new DraftStore(() => storage);
    store.keep(draft);
    store.keep({ ...draft, title: ' ', text: '' });
    expect(store.read()).toBeNull();
    expect(new DraftStore(() => storage).read()).toBeNull();
  });

  it('bad: ignores anything stored that is not a draft', () => {
    for (const junk of ['', 'null', '7', '[]', '{', '{"text":5}', '{"title":"a"}']) {
      const storage = memory();
      storage.setItem('ink-capture-draft', junk);
      expect(new DraftStore(() => storage).read(), junk).toBeNull();
    }
  });

  it('sad: still holds the words for this visit when the browser will not store them', () => {
    const store = new DraftStore(() => broken);
    store.keep(draft);
    expect(store.read()).toEqual(draft);
    store.keep(null);
    expect(store.read()).toBeNull();
  });
});
