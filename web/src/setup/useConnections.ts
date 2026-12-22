import { ref } from 'vue'
import { getJson, postJson } from '@/shared/http'
import type { Connections, GithubRepo, Repo } from '@shared/types'

const connections = ref<Connections | null>(null)

/** Claude and GitHub, as connected on the server. */
export function useConnections() {
  async function load() {
    connections.value = await getJson<Connections>('/connect')
  }
  const startClaude = async () => (await postJson<{ url: string }>('/connect/claude')).url
  async function finishClaude(code: string) {
    connections.value = await postJson<Connections>('/connect/claude/code', { code })
  }
  async function saveGithub(token: string) {
    connections.value = await postJson<Connections>('/connect/github', { token })
  }
  const githubRepos = () => getJson<GithubRepo[]>('/connect/github/repos')
  const clone = (slug: string) => postJson<Repo>('/repos/clone', { slug })
  return { connections, load, startClaude, finishClaude, saveGithub, githubRepos, clone }
}
