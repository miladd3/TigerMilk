// Where a floating card goes next to the thing it's about, in viewport pixels.
export interface Box { left: number; top: number; right: number; bottom: number }

const GAP = 6
const EDGE = 8

/** Above `target` when it fits, else below, else (a target as tall as the view) in the top right corner of `view`.
 *  `x`: where the pointer is, so the card is close to it. */
export function placeCard(target: Box, view: Box, card: { width: number; height: number }, x: number): { left: number; top: number } {
  const right = view.right - card.width - EDGE
  // On a phone the card is wider than the code beside the line numbers: cover those rather than run off the screen.
  const inside = (left: number) => Math.max(EDGE, Math.min(Math.max(view.left + EDGE, left), right))
  const left = inside(x - 48)
  if (target.top - GAP - card.height >= view.top) return { left, top: target.top - GAP - card.height }
  if (target.bottom + GAP + card.height <= view.bottom) return { left, top: target.bottom + GAP }
  return { left: inside(right), top: view.top + EDGE }
}
