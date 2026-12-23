// The names of a repository's settings. Until 2026-12-23 this app was called Factory: a repository that still
// has the old names keeps working, and the new name wins when both are there.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as git from '../shared/git.ts'

export const CONFIG_FILE = 'tigermilk.yaml'
const OLD_CONFIG_FILE = 'factory.yaml'

/** The settings file this repository has, in its checkout or else committed; the new name when it has none. */
export async function configFile(repoPath: string): Promise<string> {
  const names = [CONFIG_FILE, OLD_CONFIG_FILE]
  for (const name of names) if (existsSync(join(repoPath, name))) return name
  for (const name of names) if (await git.fileAt(repoPath, 'HEAD', name) !== null) return name
  return CONFIG_FILE
}

/** The files that steer Tigermilk itself. */
export const STEERING = /^((tigermilk|factory)\.yaml$|\.(tigermilk|factory)\/)/

/** Instructions of a step of the repo's own. */
export const STEP_PROMPT = /^\.(tigermilk|factory)\/[\w./-]+\.md$/
