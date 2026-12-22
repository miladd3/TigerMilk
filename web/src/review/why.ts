import type { ChangedFile } from '@shared/types'

/** Title of a file's explanation, worded for what happened to the file. */
export function whyTitle(f: Pick<ChangedFile, 'status'>): string {
  const verb = { added: 'created', deleted: 'deleted', renamed: 'moved', modified: 'changed' }[f.status]
  return `Why this file was ${verb}`
}
