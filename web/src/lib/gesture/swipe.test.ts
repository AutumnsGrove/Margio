import { describe, expect, it } from 'vitest';

import { Swipe } from './swipe';

/** Feeds a straight drag and returns what the release reports. */
function drag(dx: number, dy: number, ms = 200, fingers = 1) {
  const s = new Swipe({ x: 100, y: 300, t: 0 });
  s.move({ x: 100 + dx / 2, y: 300 + dy / 2, t: ms / 2 }, fingers);
  s.move({ x: 100 + dx, y: 300 + dy, t: ms }, fingers);
  return s.end(ms);
}

describe('Swipe', () => {
  it('happy: names each of the four directions', () => {
    expect(drag(120, 5)).toBe('right');
    expect(drag(-120, 5)).toBe('left');
    expect(drag(5, 120)).toBe('down');
    expect(drag(5, -120)).toBe('up');
  });

  it('happy: a short quick flick counts', () => {
    expect(drag(40, 0, 60)).toBe('right');
  });

  it('happy: reports the live offset on the locked axis only', () => {
    const s = new Swipe({ x: 0, y: 0, t: 0 });
    expect(s.move({ x: 30, y: 4, t: 20 }, 1)).toEqual({ axis: 'x', offset: 30 });
    expect(s.move({ x: 50, y: 90, t: 40 }, 1)).toEqual({ axis: 'x', offset: 50 });
  });

  it('bad: a diagonal drag is neither', () => {
    expect(drag(100, 90)).toBeNull();
  });

  it('bad: a short slow drag snaps back', () => {
    expect(drag(40, 0, 600)).toBeNull();
  });

  it('bad: two fingers are a pinch, not a swipe', () => {
    expect(drag(150, 0, 200, 2)).toBeNull();
  });

  it('bad: a long press before moving is a selection, not a swipe', () => {
    const s = new Swipe({ x: 0, y: 0, t: 0 });
    expect(s.move({ x: 150, y: 0, t: 500 }, 1)).toBeNull();
    expect(s.end(520)).toBeNull();
  });

  it('sad: a drag pulled back to its start does nothing', () => {
    const s = new Swipe({ x: 0, y: 0, t: 0 });
    s.move({ x: 150, y: 0, t: 100 }, 1);
    s.move({ x: 2, y: 0, t: 300 }, 1);
    expect(s.end(300)).toBeNull();
  });
});
