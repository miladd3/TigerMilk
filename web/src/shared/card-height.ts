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
