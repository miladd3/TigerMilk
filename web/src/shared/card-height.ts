const MIN = 60
const MAX = 20_000

/**
 * A page sized by the frame (100vh and some padding) grows each time the frame follows it. Four small
 * steps in a row within a second and a half are such a loop: keep the size it had before.
 */
export function heightFollower() {
  let current: number | undefined
  let steps: { at: number; from: number }[] = []
  let held = false
  return (height: number, now: number): number => {
    const next = Math.min(MAX, Math.max(MIN, Math.ceil(height)))
    if (current === undefined) return (current = next)
    if (held) return current
    const grow = next - current
    steps = grow > 0 && grow <= 80 ? [...steps.filter((s) => now - s.at < 1500), { at: now, from: current }] : []
    if (steps.length >= 4) {
      held = true
      return (current = steps[0].from)
    }
    return (current = next)
  }
}

/** What a page told about itself. */
export interface CardPage {
  /** Its height in a frame that follows it. */
  height: number
  /** Its width when it doesn't fit the card, else 0. */
  wide: number
  /** Too big for the chat, or laid out by the height of its window: shown as a small browser window. */
  big: boolean
}

const PHONE = 600
const isPhone = (card: number) => card < PHONE

export const isBig = (height: number, card: number) => height > (isPhone(card) ? 2000 : 1200)

/**
 * The frame's own size, and how far it is zoomed out to fit a card this wide. A big page gets a desktop window;
 * on a phone it gets the phone's width, because the page's own phone layout is easier to read than a tiny desktop.
 */
export function cardBox({ height, wide, big }: CardPage, card: number): { width: number; height: number; scale: number } {
  const width = Math.max(card, Math.min(wide, 2000), big && !isPhone(card) ? 1280 : 0)
  const scale = card / width
  if (!big) return { width, height, scale }
  return { width, height: isPhone(card) ? Math.round(600 / scale) : 900, scale }
}
