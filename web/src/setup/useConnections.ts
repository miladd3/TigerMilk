import { ref } from 'vue'
import { deleteJson, getJson, postJson } from '@/shared/http'
import type { Connections, GithubRepo, Repo } from '@shared/types'

const connections = ref<Connections | null>(null)

/** Claude and GitHub, as connected on the server. */
export function useConnections() {
  async function load() {
    connections.value = await getJson<Connections>('/connect')
  }
  async function addGithub(token: string) {
    connections.value = await postJson<Connections>('/connect/github', { token })
  }
  async function removeGithub(id: string) {
    connections.value = await deleteJson<Connections>(`/connect/github/${id}`)
  }
  const githubRepos = () => getJson<GithubRepo[]>('/connect/github/repos')
  const clone = (slug: string) => postJson<Repo>('/repos/clone', { slug })
  return { connections, load, addGithub, removeGithub, githubRepos, clone }
}
