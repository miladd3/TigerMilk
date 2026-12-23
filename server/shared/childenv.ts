// Environments for child processes. Agents and the code they write (verify commands) never see
// Tigermilk's own secrets: the GitHub token, the password, or the API key (SPEC §8.1).
const SECRET = /^(TIGERMILK_|FACTORY_|GITHUB_TOKEN$|GH_TOKEN$|GH_ENTERPRISE_TOKEN$|ANTHROPIC_API_KEY$|ANTHROPIC_AUTH_TOKEN$|CLAUDE_CODE_OAUTH_TOKEN$|OPENAI_API_KEY$|CODEX_API_KEY$|AWS_SECRET|AWS_SESSION_TOKEN$|NPM_TOKEN$)/

export function safeEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!SECRET.test(k) && k !== 'CLAUDECODE') out[k] = v
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) out[k] = v
  return out
}
