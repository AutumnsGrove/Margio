/**
 * The capture sheet's unsent words (D95). Closing the sheet keeps them, so does a restart; only Save or a
 * confirmed Discard lets them go. Device-local, never part of the vault until saved.
 */

export interface Draft {
  title: string;
  text: string;
  folder: string;
  alsoLog: boolean;
}

const KEY = 'ink-capture-draft';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function isDraft(value: unknown): value is Draft {
  const d = value as Partial<Draft> | null;
  return (
    typeof d?.title === 'string' &&
    typeof d.text === 'string' &&
    typeof d.folder === 'string' &&
    typeof d.alsoLog === 'boolean'
  );
}

export class DraftStore {
  /** Held in memory too, so a browser that refuses storage still keeps the words until the app closes. */
  private held: Draft | null | undefined;

  constructor(private readonly storage: () => Store = () => localStorage) {}

  read(): Draft | null {
    if (this.held !== undefined) return this.held;
    try {
      const value: unknown = JSON.parse(this.storage().getItem(KEY) ?? 'null');
      return isDraft(value) ? value : null;
    } catch {
      return null;
    }
  }

  /** Stores the draft, or forgets it when there are no words left in it. */
  keep(draft: Draft | null): void {
    this.held = draft && (draft.title.trim() !== '' || draft.text.trim() !== '') ? draft : null;
    try {
      if (this.held) this.storage().setItem(KEY, JSON.stringify(this.held));
      else this.storage().removeItem(KEY);
    } catch {
      // private mode or a full quota: the copy in memory stands
    }
  }
}
