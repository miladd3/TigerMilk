import { ref, watch } from 'vue'
import { getJson } from '@/shared/http'
import type { AgentModels } from '@shared/types'

/** The models each signed-in agent offers in a repository. */
export function useModels(repoId: () => number | undefined) {
  const agents = ref<AgentModels[]>([])
  watch(repoId, async (id) => {
    if (id) agents.value = await getJson<AgentModels[]>(`/repos/${id}/models`).catch(() => [])
  }, { immediate: true })
  return agents
}
