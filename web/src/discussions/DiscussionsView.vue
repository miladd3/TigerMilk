<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import AppBar from '@/shared/AppBar.vue'
import MessageBox from '@/shared/MessageBox.vue'
import ModelPicker from './ModelPicker.vue'
import QuietSelect from '@/shared/QuietSelect.vue'
import { useBusy } from '@/shared/useBusy'
import { useDiscussions } from './useDiscussions'
import { useRepos } from '@/repos/useRepos'
import { useModels } from './useModels'
import { lastPick, type Pick } from './pick'
import { ago, clock } from '@/shared/format'
import type { Discussion } from '@shared/types'

// Start a discussion, or go back to one.
const router = useRouter()
const { repos, current, load, select } = useRepos()
const { discussions, error: listError, loaded, create } = useDiscussions()
const { busy, error, run } = useBusy()
const reposLoaded = ref(false)

const models = useModels(() => current.value?.id)
const pick = ref<Pick>(lastPick() ?? { agent: 'claude', model: '', effort: '' })
// The last pick stays, as long as that agent is signed in and still has the model. Else tigermilk.yaml decides: its agent comes first.
watch(models, (m) => {
  if (!m.length) return
  const agent = lastPick() && m.find((a) => a.agent === pick.value.agent)
  if (!agent || (pick.value.model && !agent.models.some((x) => x.value === pick.value.model))) pick.value = { agent: (agent ?? m[0]).agent, model: '', effort: '' }
})

const start = (text: string, done: () => void, images: string[]) => run(async () => {
  const d = await create({ repoId: current.value!.id, text, images, ...pick.value })
  done()
  await router.push(`/discussions/${d.id}`)
})
const repoName = (id: number) => repos.value.find((r) => r.id === id)?.name
function status(d: Discussion): string {
  if (d.status === 'running') return 'Answering…'
  if (d.status === 'waiting_limit') return `Paused until ${clock(d.limitUntil ?? 0)}`
  if (d.status === 'interrupted') return 'Interrupted'
  return ago(d.updatedAt)
}
onMounted(() => load().finally(() => (reposLoaded.value = true)))
</script>

<template>
  <div class="discussions-view">
    <AppBar :settings-to="current ? `/repos/${current.id}/settings` : undefined" />
    <main class="discussions-view-main">
      <h1 class="discussions-view-title">What do you want to talk about?</h1>
      <MessageBox v-if="current" label="Start a discussion" placeholder="Ask about the code, think out loud, or try an idea." send-label="Start" :rows="3" attach :busy="busy" :error="error" @send="start">
        <QuietSelect :model-value="current.id" label="Repository" @update:model-value="select(Number($event))">
          <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.name }}</option>
        </QuietSelect>
        <ModelPicker v-model="pick" :agents="models" />
      </MessageBox>
      <p v-else-if="reposLoaded" class="discussions-view-empty"><RouterLink to="/">Add a repository</RouterLink> first.</p>

      <p v-if="listError" class="discussions-view-error" role="alert">{{ listError }}</p>
      <p v-else-if="loaded && !discussions.length && current" class="discussions-view-empty">Nothing here yet. A discussion can end in a pull request, a task, or just an answer.</p>
      <ul v-else class="discussions-view-list" aria-label="Discussions">
        <li v-for="d in discussions" :key="d.id">
          <RouterLink class="discussions-view-row" :to="`/discussions/${d.id}`">
            <span class="discussions-view-dot" :class="`discussions-view-dot--${d.status}`" aria-hidden="true" />
            <span class="discussions-view-row-title">{{ d.title }}</span>
            <span v-if="d.pr" class="discussions-view-row-pr" :class="`discussions-view-row-pr--${d.pr.state}`">PR #{{ d.pr.number }} {{ d.pr.state }}</span>
            <span class="discussions-view-row-sub"><template v-if="repos.length > 1">{{ repoName(d.repoId) }} · </template>{{ status(d) }}</span>
          </RouterLink>
        </li>
      </ul>
    </main>
  </div>
</template>

<style scoped>
.discussions-view { min-height: 100dvh; }
.discussions-view-main { display: flex; flex-direction: column; gap: var(--space-4); width: min(752px, 100%); margin: 0 auto; padding: 12vh var(--space-4) var(--space-6); }
.discussions-view-title { margin: 0 0 var(--space-2); font-size: 26px; font-weight: 600; letter-spacing: -0.01em; text-align: center; }
.discussions-view-empty { margin: 0; color: var(--color-text-muted); text-align: center; & a { color: var(--color-text); } }
.discussions-view-error { margin: 0; color: var(--color-important); }
.discussions-view-list { margin: var(--space-4) 0 0; padding: 0; list-style: none; }
.discussions-view-row { display: flex; align-items: center; gap: var(--space-3); min-height: 44px; padding: 0 var(--space-4); color: var(--color-text); text-decoration: none; &:hover { background: var(--color-surface-2); } }
.discussions-view-row-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.discussions-view-row-sub { flex: none; font-size: var(--text-sm); color: var(--color-text-muted); }
.discussions-view-row-pr { flex: none; font-size: var(--text-sm); color: var(--color-select); }
.discussions-view-row-pr--merged { color: var(--color-ok); }
.discussions-view-row-pr--closed { color: var(--color-text-muted); }
.discussions-view-dot { flex: none; width: 7px; height: 7px; background: var(--color-border); }
.discussions-view-dot--running { background: var(--color-select); animation: discussions-view-pulse 1.4s ease-in-out infinite; }
.discussions-view-dot--waiting_limit { background: var(--color-warn); }
.discussions-view-dot--interrupted { background: var(--color-important); }
@keyframes discussions-view-pulse { 50% { opacity: 0.25; } }
@media (max-width: 760px) {
  .discussions-view-main { padding: 40px var(--space-3) var(--space-6); }
  .discussions-view-title { font-size: 22px; }
  /* Two lines: the title, then where and when. */
  .discussions-view-row { flex-wrap: wrap; align-content: center; gap: 0 var(--space-3); min-height: 56px; padding: var(--space-1) var(--space-2); }
  .discussions-view-row-title { flex-basis: 60%; }
  .discussions-view-row-sub { flex-basis: 100%; padding-left: 19px; }
}
</style>
