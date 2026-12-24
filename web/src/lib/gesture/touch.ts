/**
 * The DOM half of swiping (D89). Touch events only, so a mouse or trackpad is never affected. A gesture
 * starts undecided; it is claimed (and the page stops scrolling) only once it locks onto a direction the
 * handler accepts and nothing under the finger wants it for itself.
 */
import type { Action } from 'svelte/action';

import { directionOf, Swipe, type Direction } from './swipe';

export interface Gesture {
  accepts(direction: Direction): boolean;
  /** The live offset along the claimed axis, for an element that follows the finger. */
  drag?(offset: number): void;
  /** The release: null means it fell short and anything dragged should settle back. */
  end(direction: Direction | null): void;
}

/** Returns the gesture to run for a touch that began here, or null to leave it alone. */
export type Begin = (target: Element, x: number) => Gesture | null;

/** Fields own their drags: caret, selection and text scrolling. */
const OWNS_DRAG = 'input, textarea, select, [data-noswipe]';

/** True when something between the finger and the root still has room to scroll that way. */
function scrollsFirst(from: Element, root: Element, direction: Direction): boolean {
  for (let el: Element | null = from; el; el = el === root ? null : el.parentElement) {
    const style = getComputedStyle(el);
    if (direction === 'down') {
      if (el.scrollTop > 0 && /auto|scroll/.test(style.overflowY)) return true;
    } else if (direction === 'left' || direction === 'right') {
      if (!/auto|scroll/.test(style.overflowX) || el.scrollWidth <= el.clientWidth + 1) continue;
      if (direction === 'right' && el.scrollLeft > 0) return true;
      if (direction === 'left' && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
    }
  }
  return false;
}

export const swipeable: Action<HTMLElement, Begin> = (node, initial) => {
  let begin = initial;
  let active: { swipe: Swipe; gesture: Gesture; target: Element; claimed: boolean } | null = null;

  function cancel(): void {
    if (active?.claimed) active.gesture.end(null);
    active = null;
  }

  function onStart(event: TouchEvent): void {
    cancel();
    const target = event.target instanceof Element ? event.target : null;
    if (!target || event.touches.length !== 1 || target.closest(OWNS_DRAG)) return;
    const { clientX: x, clientY: y } = event.touches[0];
    const gesture = begin(target, x);
    if (gesture) {
      const swipe = new Swipe({ x, y, t: event.timeStamp });
      active = { swipe, gesture, target, claimed: false };
    }
  }

  function onMove(event: TouchEvent): void {
    if (!active) return;
    const { clientX: x, clientY: y } = event.touches[0];
    const step = active.swipe.move({ x, y, t: event.timeStamp }, event.touches.length);
    if (!step) {
      if (event.touches.length > 1) cancel();
      return;
    }
    if (!active.claimed) {
      const direction = directionOf(step.axis, step.offset);
      const selecting = window.getSelection()?.isCollapsed === false;
      if (
        selecting ||
        !active.gesture.accepts(direction) ||
        scrollsFirst(active.target, node, direction)
      ) {
        active = null;
        return;
      }
      active.claimed = true;
    }
    if (event.cancelable) event.preventDefault();
    active.gesture.drag?.(step.offset);
  }

  function onEnd(event: TouchEvent): void {
    if (active?.claimed) active.gesture.end(active.swipe.end(event.timeStamp));
    active = null;
  }

  node.addEventListener('touchstart', onStart, { passive: true });
  node.addEventListener('touchmove', onMove, { passive: false });
  node.addEventListener('touchend', onEnd);
  node.addEventListener('touchcancel', cancel);
  return {
    update(next: Begin) {
      begin = next;
    },
    destroy() {
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', cancel);
    },
  };
};

/**
 * A gesture that drags `el` off in one direction and calls `dismiss` if let go far enough. `translate`
 * composes with the `transform` an element already uses for centring.
 */
export function dismissal(
  el: () => HTMLElement | undefined,
  directions: Direction[],
  dismiss: () => void,
): Gesture {
  let toward: Direction = directions[0];
  const set = (offset: number): void => {
    const node = el();
    if (!node) return;
    const horizontal = toward === 'left' || toward === 'right';
    const sign = toward === 'right' || toward === 'down' ? 1 : -1;
    const px = sign * Math.max(0, sign * offset);
    node.style.transition = 'none';
    node.style.translate = horizontal ? `${px}px 0` : `0 ${px}px`;
  };
  return {
    accepts(direction) {
      if (!directions.includes(direction)) return false;
      toward = direction;
      return true;
    },
    drag: set,
    end(direction) {
      const node = el();
      if (node) {
        node.style.transition = 'translate 160ms ease';
        node.style.translate = '';
      }
      if (direction === toward) dismiss();
    },
  };
}
