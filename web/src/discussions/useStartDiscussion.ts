import { ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useBusy } from '@/shared/useBusy'
import { useModels } from './useModels'
import { lastPick, type Pick } from './pick'
import type { useDiscussions } from './useDiscussions'

/** What a prompt box needs to start a discussion: the models, the picked one, and sending. */
export function useStartDiscussion(repoId: () => number | undefined, create: ReturnType<typeof useDiscussions>['create']) {
  const router = useRouter()
  const { busy, error, run } = useBusy()
  const models = useModels(repoId)
  const pick = ref<Pick>(lastPick() ?? { agent: 'claude', model: '', effort: '' })
  // The last pick stays, as long as that agent is signed in and still has the model. Else tigermilk.yaml decides: its agent comes first.
  watch(models, (m) => {
    if (!m.length) return
    const agent = lastPick() && m.find((a) => a.agent === pick.value.agent)
    if (!agent || (pick.value.model && !agent.models.some((x) => x.value === pick.value.model))) pick.value = { agent: (agent ?? m[0]).agent, model: '', effort: '' }
  })

  /** Start it and open it. */
  const start = (text: string, done: () => void, images: string[]) => run(async () => {
    const d = await create({ repoId: repoId()!, text, images, ...pick.value })
    done()
    await router.push(`/discussions/${d.id}`)
  })
  return { models, pick, busy, error, run, start }
}
