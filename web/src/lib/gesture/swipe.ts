/**
 * The pure half of swipe recognition (D94): points and timestamps in, a direction or nothing out. No DOM,
 * no clock; the caller passes each event's own time.
 */

export interface Point {
  x: number;
  y: number;
  t: number;
}

export type Axis = 'x' | 'y';
export type Direction = 'left' | 'right' | 'up' | 'down';

/** Movement before an axis is decided, in CSS px. */
const SLOP = 10;
/** How much one axis must dominate, so a diagonal is neither a swipe nor a stolen scroll. */
const DOMINANCE = 1.5;
/** A finger that rests this long before moving is selecting text, not swiping. */
const HOLD_MS = 400;
/** A slow drag must travel this far; a flick only needs the shorter distance at this speed (px/ms). */
const DISTANCE = 70;
const FLICK_DISTANCE = 30;
const FLICK_SPEED = 0.4;

export class Swipe {
  private axis: Axis | null = null;
  private offset = 0;
  private dead = false;

  constructor(private readonly start: Point) {}

  /** The locked axis and the finger's offset along it, or null while undecided or not a swipe. */
  move(p: Point, fingers: number): { axis: Axis; offset: number } | null {
    if (fingers > 1) this.dead = true;
    if (this.dead) return null;
    const dx = p.x - this.start.x;
    const dy = p.y - this.start.y;
    if (this.axis === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) return null;
      if (p.t - this.start.t > HOLD_MS) this.dead = true;
      else if (Math.abs(dx) > Math.abs(dy) * DOMINANCE) this.axis = 'x';
      else if (Math.abs(dy) > Math.abs(dx) * DOMINANCE) this.axis = 'y';
      else this.dead = true;
      if (this.axis === null) return null;
    }
    this.offset = this.axis === 'x' ? dx : dy;
    return { axis: this.axis, offset: this.offset };
  }

  /** What the release at time `t` means. */
  end(t: number): Direction | null {
    if (this.dead || this.axis === null) return null;
    const distance = Math.abs(this.offset);
    const speed = distance / Math.max(t - this.start.t, 1);
    if (distance < DISTANCE && !(distance >= FLICK_DISTANCE && speed >= FLICK_SPEED)) return null;
    return directionOf(this.axis, this.offset);
  }
}

export function directionOf(axis: Axis, offset: number): Direction {
  if (axis === 'x') return offset > 0 ? 'right' : 'left';
  return offset > 0 ? 'down' : 'up';
}
