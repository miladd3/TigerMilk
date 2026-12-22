// Short forms of what the human typed.

/** The start of a long line, cut between words. */
export const shorten = (line: string, max: number) =>
  line.length > max ? `${line.slice(0, max - 3).replace(/\s+\S*$/, '')}…` : line

/** The end of a branch name: `-add-refunds`, or nothing when the title has no plain letters. */
export function slug(title: string): string {
  const s = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '')
  return s && `-${s}`
}
