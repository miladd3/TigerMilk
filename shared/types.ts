// Types shared by the server and the web UI.

export type FileClass = 'important' | 'boring'
/** generated: `.gitattributes` marks the file `linguist-generated`, so it stays boring and the AI skips it. */
export type ClassSource = 'rule' | 'default' | 'ai' | 'human' | 'generated'
export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed'
export type Language = 'typescript' | 'javascript' | 'python' | 'rust' | 'yaml' | 'text'
export type ProviderName = 'claude' | 'codex'
/** What the spec agent writes its page in. */
export type SpecFormat = 'html' | 'md'

// ---------------------------------------------------------------- config (tigermilk.yaml, SPEC §7)

export interface ImportanceRule {
  path: string
  class: FileClass
}

/** A step of the repo's own, run after the code is written (SPEC §7.2). It has a prompt or a command. */
export interface PipelineStep {
  name: string
  after: 'implement' | 'verify'
  /** Path of the instructions, a Markdown file under .tigermilk/. */
  prompt?: string
  command?: string
  agent?: ProviderName
  model?: string
  effort?: string
  /** edit: it may change files, and TigerMilk commits what it changed. */
  tools: 'read' | 'edit'
  /** implement: back to the agent that writes the code, with what the step found. ask_me: the human decides. */
  on_fail: 'implement' | 'ask_me'
}

export type SkippableStage = 'spec' | 'ai_review'

/** How GitHub merges a pull request. */
export type MergeMethod = 'merge' | 'squash' | 'rebase'

/** Who does what. discussion: a new discussion. explain: the summary and the notes on the review page. */
export type AgentRole = 'default' | 'spec' | 'implement' | 'review' | 'discussion' | 'explain'

export interface TigerMilkConfig {
  version: 1
  agents: Record<AgentRole, ProviderName>
  /** Models by name, where tigermilk.yaml sets one (`spec: { use: claude, model: opus }`). fast: the one for `explain`. */
  models: Partial<Record<Exclude<AgentRole, 'explain'> | 'fast', string>>
  /** How hard each one thinks. */
  efforts: Partial<Record<AgentRole, string>>
  /** Files of the repo that go along with the role of every agent, like CLAUDE.md. */
  instructions: string[]
  /** What Claude may use, by the kind of work. */
  tools: { read: string[]; edit: string[]; discuss: string[]; subagent: string[] }
  /** subagents: how many may work at once; 0 = none. */
  discussions: { subagents: number }
  steps: PipelineStep[]
  skip: SkippableStage[]
  spec: { format: SpecFormat }
  limits: {
    max_parallel_runs: number
    /** 0..100, background runs stop at this plan usage. */
    reserve_for_review: number
    max_retries: number
  }
  importance: { rules: ImportanceRule[]; default: FileClass; ai_flags: boolean }
  gates: { spec_approval: boolean; code_review: 'all' | 'important_only' | 'off'; merge: 'human' }
  /** timeout: for each command, in ms. Without it the server's setting counts. */
  verify: { commands: string[]; timeout?: number }
  git: { host: 'github' | 'none'; branch_prefix: string; merge_method: MergeMethod }
  /** How to run the app from a task's worktree, to try the change (PORT is set; null = no preview). */
  preview: { command: string | null; path: string; timeout?: number }
}

export interface ConfigDoc {
  /** The name of the file: tigermilk.yaml, or factory.yaml in a repo that still has the old name. */
  file: string
  /** Raw YAML as stored in the repo (or the default text when the file does not exist). */
  text: string
  config: TigerMilkConfig
  /** Where the config came from. */
  source: 'worktree' | 'head' | 'default'
  /** Problems found while reading; the config falls back to defaults for those parts. */
  problems: string[]
  /** git status of tigermilk.yaml in the repo: '' = clean, 'M' modified, '?' untracked, 'missing'. */
  gitStatus: string
}

// ---------------------------------------------------------------- repos

/** Whether this browser may use TigerMilk. `password` is false on an open (localhost) server. */
export interface AuthState {
  state: 'ok' | 'login' | 'setup'
  password: boolean
}

export interface NewVersion {
  sha: string
  /** What each new commit says it does, newest first. */
  changes: string[]
  url: string
}

export interface UpdateState {
  /** The commit that runs now; null in a checkout, which never looks for updates. */
  version: string | null
  /** False in Docker: a container can't replace itself. */
  canUpdate: boolean
  latest: NewVersion | null
  updating: boolean
  /** Why the last try to install `latest` failed. */
  error: string | null
  tasksRunning: number
  discussionsRunning: number
}

export interface Connections {
  claude: boolean
  /** The command to sign in with on the server, while Claude isn't. */
  claudeLogin?: string
  github: GithubAccount[]
}

/** A connected GitHub token, without the token itself. */
export interface GithubAccount {
  id: string
  /** Missing when GitHub didn't say; `error` says why. */
  login?: string
  error?: string
  /** It comes from GITHUB_TOKEN, so it can't be removed in the UI. */
  fromEnv: boolean
}

export interface GithubRepo {
  /** owner/name */
  slug: string
  private: boolean
}

export interface Repo {
  id: number
  path: string
  name: string
  /** "owner/name" on the git host, or null for local-only repos. */
  github: string | null
  /** The GitHub login to use for it, or null to pick the one that has access. */
  githubLogin: string | null
  defaultBranch: string
}

// ---------------------------------------------------------------- review (M1, SPEC §6)

export interface ReviewRef {
  repo: string
  base: string
  head: string
}

/** One unbroken run of changed lines in an edited file. */
export interface Block {
  /** B1, B2, … per file */
  id: string
  /** Added lines in the new file, 1-based and inclusive. Nothing added: `endLine` is `startLine - 1`, and the
   *  removed lines were just before `startLine`. */
  startLine: number
  endLine: number
}

/** Why a change was made (AI), checked against the code. */
export interface Note {
  /** The blocks it explains. Empty for a key behavior of a new file. */
  blocks: string[]
  title: string
  text: string
  /** A line of the code that shows it, as it is in the code. */
  evidence?: string
  /** Where to look in the new file. */
  line?: number
  /** A guess: the AI wasn't sure, or the line it quoted isn't in the code. */
  likely: boolean
}

export interface FileNotes {
  notes: Note[]
  /** Blocks the AI left out because they're obvious, e.g. imports. */
  skipped: string[]
}

export type AgentName = ProviderName | 'copilot'

/** Something the human asked a coding agent: on a TigerMilk task or discussion, or in a session on this machine. */
export interface AgentPrompt {
  /** P1, P2, … in the order they were asked. */
  id: string
  agent: AgentName
  text: string
  /** ISO time, when known. */
  at: string
  session: string
  /** How many changed files it wrote part of (0: it changed nothing in this diff, e.g. a question). */
  files: number
}

/** Where a file's changes came from, matched line by line against the agent's edits. */
export interface FileAsk {
  /** The prompts that wrote part of it, in order. */
  prompts: string[]
  /** Each change block (B1…, or B1 for a new file) → the prompt that wrote it, or null: no agent session wrote it. */
  blocks: Record<string, string | null>
  /** Added lines inside a change the agent wrote that no agent edit wrote (up to 5 per change), by change block. */
  extra?: Record<string, string[]>
  /** Share of its changed lines that an agent wrote, 0 to 1. */
  fromAgent: number
  /** The AI's check against the prompts. `asked: false`: the change does something nobody asked for. */
  scope?: { asked: boolean; reason: string }
}

export type PassStatus = 'pending' | 'done' | 'error'

export interface ChangedFile {
  path: string
  oldPath?: string
  status: FileStatus
  language: Language
  additions: number
  deletions: number
  class: FileClass
  classSource: ClassSource
  /** Rule class before AI/human changes, so the UI can explain the decision. */
  ruleClass: FileClass
  aiReason?: string
  summary?: string
  /** Marked `linguist-generated` in `.gitattributes`: left out of the AI's diff and notes. */
  generated?: boolean
  /** Why the change needed this file, in simple words (AI). */
  why?: string
  /** Notes on an edited file's blocks, or the key behaviors of a new file. Missing: nobody explained it yet. */
  notes?: FileNotes
  /** How many change blocks it has (0 for new and deleted files). */
  blockCount: number
  reviewed: boolean
  /** Missing when it isn't known that an agent wrote any of the change. */
  ask?: FileAsk
}

export type GateMode = TigerMilkConfig['gates']['code_review']

export interface Review {
  key: string
  ref: ReviewRef
  baseSha: string
  headSha: string
  /** Set when this review belongs to a pipeline task. */
  taskId?: number
  /** Set when this review is for a discussion's pull request. */
  discussionId?: number
  pr?: { number: number; url: string }
  commits: { sha: string; subject: string; body: string }[]
  files: ChangedFile[]
  overview?: { overall: string; boringSummary: string }
  aiStatus: PassStatus
  aiError?: string
  /** The notes on the edits of the important files. */
  notesStatus: PassStatus
  notesError?: string
  /** What the human asked the agents that wrote this change. Empty: not known. */
  prompts: AgentPrompt[]
  /** Where the prompts are from: a TigerMilk task, or the agents' session logs on this machine. */
  promptSource: 'task' | 'logs'
  /** 'pending' while the prompts are being found. */
  askStatus: 'pending' | 'done'
  /** The AI's check of each file against the prompts. 'off' when there are none. */
  scopeStatus: PassStatus | 'off'
  /** Which files must be marked reviewed before Approve (from gates.code_review). */
  gate: GateMode
  approval?: { decision: Decision; at: string; comment?: string }
}

export type Decision = 'approved' | 'changes_requested'

export interface RemovedBlock {
  /** Show the removed lines just before this 1-based line of the new file (lines+1 = at end). */
  beforeLine: number
  lines: string[]
}

export interface FileView {
  path: string
  language: Language
  content: string
  addedLines: number[]
  removed: RemovedBlock[]
  /** Change blocks of an edited file. */
  blocks: Block[]
  /** Binary content is not shown. */
  binary?: boolean
}

export interface AskMessage {
  role: 'user' | 'assistant'
  text: string
  at: string
}

/** What a question is about: a change (`blocks`), a whole file (no `symbol`), or a name (older notes). */
export interface AskTarget {
  file: string
  /** The change's title or the name. Empty for a whole file. */
  symbol: string
  blocks?: string[]
}

export interface AskThread extends AskTarget {
  id: number
  messages: AskMessage[]
  updatedAt: string
}

// ---------------------------------------------------------------- pipeline (M3, SPEC §5)

export type TaskState =
  | 'backlog'
  | 'speccing'
  | 'awaiting_spec_approval'
  | 'implementing'
  | 'verifying'
  | 'awaiting_review'
  | 'ready_to_merge'
  | 'done'
  | 'blocked'
  | 'failed'

export interface TouchItem {
  /** Repo-relative path, or a glob for a locked path the human added. */
  path: string
  why: string
  class: FileClass
  /** 'human' when the human picked the class on the spec; it then wins in the review too. */
  classSource?: 'rule' | 'human'
  /** The agent must not change this path ("Don't touch"). */
  locked?: boolean
}

export interface TaskSpec {
  goal: string
  criteria: string[]
  touchMap: TouchItem[]
  updatedAt: string
}

/** One version of a task's spec. A new draft never replaces an old one. */
export interface SpecDraftInfo {
  n: number
  format: SpecFormat
  /** What the human asked for to get this draft; none for the first. */
  prompt?: string
  at: string
}

/** The page that explains the current draft. */
export interface SpecPage {
  n: number
  format: SpecFormat
  /** md: the source. */
  text?: string
  /** html: the address of the sealed page (server/shared/htmlcard.ts). */
  url?: string
  /** The human edited the goal or the checklist after the page was written. */
  stale: boolean
}

export type Gate = 'spec_approval' | 'code_review' | 'merge'

export interface Approval {
  gate: Gate
  decision: Decision
  comment?: string
  at: string
  /** The approval came from this message typed on the task (the timeline shows the message). */
  messageId?: number
}

export interface VerifyResult {
  command: string
  ok: boolean
  exitCode: number
  /** Last part of the output. */
  output: string
}

export interface AiReviewIssue {
  file: string
  line?: number
  severity: 'blocker' | 'minor'
  text: string
}

export interface VerifyReport {
  at: string
  commands: VerifyResult[]
  ai?: { provider: ProviderName; pass: boolean; summary: string; issues: AiReviewIssue[] }
  ok: boolean
}

/** step:<name> = a step of the repo's own. */
export type RunStage = 'spec' | 'implement' | 'verify' | `step:${string}`
export type RunStatus = 'queued' | 'running' | 'waiting_limit' | 'done' | 'failed' | 'cancelled'

export interface Run {
  id: number
  taskId: number
  stage: RunStage
  agent: ProviderName
  /** Only commands run: no agent takes part. */
  noAgent?: boolean
  status: RunStatus
  sessionId?: string
  tokens: number
  costUsd: number
  attempt: number
  /** When a run waits for the plan limit: epoch ms it resumes at. */
  resumeAt?: number
  error?: string
  startedAt: string
  finishedAt?: string
  /** While running: the agent's latest step ("Bash npm test") and when anything last happened. */
  lastActivity?: string
  lastActivityAt?: string
}

/** Exactly what an agent got, for one start or resume of a run. */
export interface SentPrompt {
  id: number
  at: string
  agent: ProviderName
  model: string
  /** Added to the CLI's own instructions, which TigerMilk can't see. */
  system: string
  prompt: string
  /** JSON schema of the answer. */
  answer: string
  resumed: boolean
}

export interface RunEvent {
  id: number
  runId: number
  at: string
  /** locked: the agent changed locked paths (text = the paths, one per line); TigerMilk reverted them. */
  kind: 'text' | 'tool' | 'status' | 'error' | 'locked'
  text: string
}

/** What a message the human typed on a task did, decided by the task's state when it was sent. */
export type MessageEffect =
  | 'steer'         // went into the running (or queued) AI stage
  | 'spec_changes'  // asked for a new spec
  | 'answer'        // answered the agent's question
  | 'code_changes'  // sent the code back to the agent
  | 'retry'         // restarted a failed task with this message

export interface TaskMessage {
  id: number
  at: string
  text: string
  effect: MessageEffect
}

/** A file changed in a task's worktree so far (committed or not). */
export interface TaskChange {
  path: string
  status: 'added' | 'modified' | 'deleted'
  additions: number
  deletions: number
  class: FileClass
  locked: boolean
}

export interface Task {
  id: number
  repoId: number
  title: string
  body: string
  state: TaskState
  base: string
  branch?: string
  worktree?: string
  /** Set while an AI stage waits for the plan limit (epoch ms). */
  limitUntil?: number
  question?: string
  /** The question comes from this step of the repo's own: the human can also let the task go on. */
  blockedStep?: string
  error?: string
  /** Implement attempts used (real errors and failed verifies), for max_retries. */
  attempts: number
  pr?: { number: number; url: string }
  reviewKey?: string
  /** The task this one continues (a follow-up). */
  parentId?: number
  /** The discussion it was made from. */
  discussionId?: number
  createdAt: string
  updatedAt: string
}

/** A task in a list, with its newest run: where it is now, or where it stopped. */
export interface TaskListItem extends Task {
  run?: Pick<Run, 'stage' | 'status' | 'startedAt'>
}

export interface TaskDetail extends Task {
  repo: Repo
  spec?: TaskSpec
  /** The spec as the agent wrote it, before the human's edits (to show what the human changed). */
  originalSpec?: TaskSpec
  /** Missing when the agent wrote no usable page: the contract is then shown alone. */
  specPage?: SpecPage
  specDrafts: SpecDraftInfo[]
  /** The discussion that holds the questions asked about the spec, once there is one. */
  specChatId?: number
  approvals: Approval[]
  runs: Run[]
  verify?: VerifyReport
  /** Feedback the next implement run will get (request-changes comments, failed checks). */
  feedback: string[]
  /** What the human typed on the task, oldest first. */
  messages: TaskMessage[]
  /** Follow-up tasks started from this one. */
  children: { id: number; title: string; state: TaskState }[]
  /** The repo has a preview command (tigermilk.yaml preview.command). */
  previewable: boolean
}

// ---------------------------------------------------------------- preview (try the change)

export type PreviewTarget = 'task' | 'base'

export interface PreviewState {
  target: PreviewTarget
  status: 'starting' | 'running' | 'failed' | 'stopped'
  port?: number
  /** Path to open, from tigermilk.yaml preview.path. */
  path: string
  /** The commit the base preview runs (base only). */
  sha?: string
  error?: string
  /** Last lines of the command's output. */
  output: string
}

// ---------------------------------------------------------------- review change requests (SPEC §6, "Fix this")

export interface ReviewComment {
  id: number
  file: string
  /** 1-based line in the new file, for a comment on a line. */
  line?: number
  /** The change or name it is about, for a fix from a change's card or an Ask thread. */
  symbol?: string
  text: string
  source: 'line' | 'symbol' | 'ask'
  /** open = part of the next change request; sent = went to the agent. */
  status: 'open' | 'sent'
  at: string
}

// ---------------------------------------------------------------- discussions (SPEC §6.5)

/** interrupted = TigerMilk stopped while the agent was answering. */
export type DiscussionStatus = 'idle' | 'running' | 'waiting_limit' | 'interrupted'

export interface Discussion {
  id: number
  repoId: number
  title: string
  agent: ProviderName
  /** Picked by you; the default when missing. */
  model?: string
  effort?: string
  status: DiscussionStatus
  base: string
  branch?: string
  /** Set while it waits for the plan limit (epoch ms). */
  limitUntil?: number
  /** The agent asked a question and you have not written since. */
  asking: boolean
  pr?: { number: number; url: string; state: 'open' | 'merged' | 'closed' }
  createdAt: string
  updatedAt: string
}

/** A piece of an agent's reply: text, an HTML page shown as a card, or a page it is still writing. */
export type ReplyPart =
  | { kind: 'text'; text: string }
  | { kind: 'html'; title: string; /** Address of the sealed page. */ url: string }
  | { kind: 'drawing' }

/** A choice Claude asks for. You can also answer in your own words. */
export interface Question {
  question: string
  /** A word or two that names it. */
  header: string
  multiSelect: boolean
  options: { label: string; description: string }[]
}

/** An agent that Claude started to look into one thing. It only reads. */
export interface Subagent {
  title: string
  state: 'running' | 'completed' | 'failed' | 'stopped'
  steps: string[]
  /** What it told Claude at the end. */
  report?: string
}

export interface DiscussionMessage {
  id: number
  at: string
  /** tool = one step ("Read src/a.ts"); note = something TigerMilk did or saw. */
  role: 'you' | 'agent' | 'tool' | 'subagent' | 'note' | 'error'
  parts: ReplyPart[]
  subagent?: Subagent
  /** On the last message of a finished reply. */
  work?: { ms: number; tokens: number }
}

/** The verify commands, run for the pull request's commit. */
export interface DiscussionChecks {
  status: 'running' | 'passed' | 'failed' | 'stopped'
  results: VerifyResult[]
}

export interface DiscussionDetail extends Discussion {
  repo: Repo
  messages: DiscussionMessage[]
  /** The reply being written now; `block` counts replies so late pieces are not mixed up. */
  live: { block: number; text: string }
  /** Once a reply finished. `context` is 0..100, when the CLI reports it; `costUsd` is the CLI's estimate, 0 when it gives none. */
  used?: { tokens: number; costUsd: number; context?: number }
  changes: Omit<TaskChange, 'class' | 'locked'>[]
  /** There is code that is not in the pull request yet (or no pull request yet). */
  unpushed: boolean
  /** Why a pull request can't be opened from this repo, if it can't. */
  prProblem?: string
  checks?: DiscussionChecks
  reviewKey?: string
  /** Decision on the pull request's current code. */
  approval?: Decision
  /** gates.code_review is off: merging needs no review. */
  reviewOff: boolean
  tasks: { id: number; title: string; state: TaskState }[]
}

/** What the agent drafts for a pull request or a task; the human edits it before it is used. */
export interface HandoffDraft {
  title: string
  body: string
}

// ---------------------------------------------------------------- usage (SPEC §8.2)

export interface ProviderUsage {
  provider: ProviderName
  available: boolean
  /** 0..100 when known. */
  utilization?: number
  /** Where the number came from. */
  utilizationSource?: 'cli' | 'estimate'
  /** Epoch ms when the current window resets, when known. */
  resetsAt?: number
  /** Provider blocked for background work until (epoch ms). */
  pausedUntil?: number
  runningBackground: number
  runningInteractive: number
  queued: number
}

/** A model as the agent's own CLI lists it. */
export interface AgentModel {
  /** What the CLI takes, like opus. */
  value: string
  /** With its version, like Opus 5.5. */
  name: string
  efforts: string[]
}

export interface AgentModels {
  agent: ProviderName
  /** The value of the model that answers when none is picked. */
  default: string
  /** The effort tigermilk.yaml sets, when none is picked. */
  effort?: string
  models: AgentModel[]
}

export interface UsageReport {
  providers: ProviderUsage[]
  reserveForReview: number
}

// ---------------------------------------------------------------- events (SSE)

export type ServerEvent =
  | { type: 'task'; taskId: number }
  | { type: 'run'; taskId: number; runId: number }
  | { type: 'run_log'; taskId: number; runId: number; event: RunEvent }
  | { type: 'usage' }
  | { type: 'preview'; taskId: number }
  | { type: 'discussion'; discussionId: number }
  /** More of the reply being written: `text` starts at character `at` of reply `block`. */
  | { type: 'discussion_live'; discussionId: number; block: number; at: number; text: string }
  | { type: 'notify'; title: string; body: string; taskId?: number }
