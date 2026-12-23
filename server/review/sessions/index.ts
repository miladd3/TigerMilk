// Which prompt wrote which change, for code written outside Tigermilk and in its discussions: read from the agents'
// own session logs on this machine. No AI here: an edit the agent made is matched to the diff by its lines.
//
// One file per agent: claude.ts (Claude Code), codex.ts (Codex), copilot.ts (GitHub Copilot in VS Code and the
// Copilot CLI). read.ts finds and reads the logs; attribute.ts matches their edits to the diff.
//
// Changes the agent made with a shell command (sed, a script, a formatter) aren't in the log as edits, so they show
// as "not from an agent session", like changes written by hand.
export type { Attribution, DiffFile, Session, SessionEdit } from './common.ts'
export { parseClaude } from './claude.ts'
export { parseCodex } from './codex.ts'
export { parsePatch } from './patch.ts'
export { parseCopilotChat, parseCopilotEvents, replayChatLog } from './copilot.ts'
export { readSessions, repoCheck, sessionsOff, type ReadOptions, type RepoCheck, type RepoMatch } from './read.ts'
export { attribute } from './attribute.ts'
