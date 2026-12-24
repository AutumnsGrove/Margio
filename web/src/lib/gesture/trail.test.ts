import { describe, expect, it } from 'vitest';

import { Trail, type Place } from './trail';

const note = (path: string): Place => ({ screen: 'note', path });
const always = (): boolean => true;

describe('Trail', () => {
  it('happy: walks back through the places in reverse order', () => {
    const t = new Trail();
    t.visit(note('a.md'));
    t.visit(note('b.md'));
    t.visit({ screen: 'prefs', page: 'root' });
    expect(t.back(always)).toEqual(note('b.md'));
    expect(t.back(always)).toEqual(note('a.md'));
    expect(t.back(always)).toBeNull();
  });

  it('happy: arriving where back() sent us records nothing', () => {
    const t = new Trail();
    t.visit(note('a.md'));
    t.visit(note('b.md'));
    t.back(always);
    t.visit(note('a.md'));
    expect(t.back(always)).toBeNull();
  });

  it('happy: a rename rewrites the history rather than adding to it', () => {
    const t = new Trail();
    t.visit(note('a.md'));
    t.visit(note('b.md'));
    t.visit(note('a.md'));
    t.rename('a.md', 'z.md');
    t.visit(note('z.md'));
    expect(t.back(always)).toEqual(note('b.md'));
    expect(t.back(always)).toEqual(note('z.md'));
  });

  it('bad: skips places that no longer exist', () => {
    const t = new Trail();
    t.visit(note('a.md'));
    t.visit(note('gone.md'));
    t.visit(note('c.md'));
    expect(t.back((p) => p.path !== 'gone.md')).toEqual(note('a.md'));
  });

  it('bad: passing screens are never somewhere to go back to', () => {
    const t = new Trail();
    t.visit(note('a.md'));
    t.visit({ screen: 'conflict' });
    t.visit({ screen: 'firstsync' });
    t.visit(note('b.md'));
    expect(t.back(always)).toEqual(note('a.md'));
  });

  it('sad: an empty trail has nowhere to go', () => {
    expect(new Trail().back(always)).toBeNull();
  });

  it('sad: stays bounded', () => {
    const t = new Trail();
    for (let i = 0; i < 500; i++) t.visit(note(`${i}.md`));
    let steps = 0;
    while (t.back(always)) steps++;
    expect(steps).toBe(50);
  });
});
