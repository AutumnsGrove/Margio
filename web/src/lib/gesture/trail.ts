/** Where the person has been, so a swipe can go back (D94). Held in memory only; a reload starts fresh. */

export interface Place {
  screen: string;
  path?: string;
  date?: string;
  page?: string;
}

const LIMIT = 50;
/** Screens that are a step in a task, not somewhere to return to. */
const PASSING = new Set(['conflict', 'firstsync']);

function same(a: Place, b: Place): boolean {
  return a.screen === b.screen && a.path === b.path && a.date === b.date && a.page === b.page;
}

export class Trail {
  private stack: Place[] = [];
  private current: Place | null = null;

  visit(place: Place): void {
    // A note screen with no note on it (a cold start, a deleted note) is not somewhere to return to.
    const blank = (place.screen === 'note' || place.screen === 'history') && !place.path;
    if (PASSING.has(place.screen) || blank) return;
    if (this.current && same(this.current, place)) return;
    if (this.current) this.stack = [...this.stack, this.current].slice(-LIMIT);
    this.current = place;
  }

  /** The previous place that still exists, which becomes the current one; null when there is none. */
  back(exists: (place: Place) => boolean): Place | null {
    for (let place = this.stack.pop(); place; place = this.stack.pop()) {
      if (exists(place) && !(this.current && same(this.current, place))) {
        this.current = place;
        return place;
      }
    }
    return null;
  }

  rename(from: string, to: string): void {
    const moved = (p: Place): Place => (p.path === from ? { ...p, path: to } : p);
    this.stack = this.stack.map(moved);
    if (this.current) this.current = moved(this.current);
  }
}
