// One human action at a time on the same thing (double clicks, two devices).
import { HttpError } from '../repos/repos.ts'

/** `refusal`: what the second one is told while the first is still running. */
export function lock(refusal: string) {
  const held = new Set<number>()
  return {
    has: (id: number) => held.has(id),
    async run<T>(id: number, fn: () => Promise<T>): Promise<T> {
      if (held.has(id)) throw new HttpError(409, refusal)
      held.add(id)
      try {
        return await fn()
      } finally {
        held.delete(id)
      }
    },
  }
}
