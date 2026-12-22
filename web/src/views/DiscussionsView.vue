<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import AppBar from '@/components/AppBar.vue'
import DiscussionComposer from '@/components/DiscussionComposer.vue'
import ModelPicker from '@/components/ModelPicker.vue'
import { useBusy } from '@/composables/useBusy'
import { useDiscussions } from '@/composables/useDiscussions'
import { useRepos } from '@/composables/useRepos'
import { useUsage } from '@/composables/useUsage'
import { ago, clock } from '@/lib/format'
import type { Discussion, ProviderName } from '@shared/types'

// Start a discussion, or go back to one.
const router = useRouter()
const { repos, current, load, select } = useRepos()
const { discussions, error: listError, loaded, create } = useDiscussions()
const { usage } = useUsage()
const { busy, error, run } = useBusy()
const reposLoaded = ref(false)

const agent = ref<ProviderName>('claude')
const model = ref('')
const effort = ref('')
// Start with an agent that is signed in.
watch(usage, (u) => {
  const ready = u?.providers.filter((p) => p.available).map((p) => p.provider) ?? []
  if (ready.length && !ready.includes(agent.value)) agent.value = ready[0]
}, { immediate: true })

const start = (text: string, done: () => void, images: string[]) => run(async () => {
  const d = await create({ repoId: current.value!.id, text, images, agent: agent.value, ...(agent.value === 'claude' ? { model: model.value, effort: effort.value } : { model: '', effort: '' }) })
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
      <DiscussionComposer v-if="current" label="Start a discussion" placeholder="Ask about the code, think out loud, or try an idea." send-label="Start" :rows="3" attach :busy="busy" :error="error" @send="start">
        <select class="discussions-view-select" aria-label="Repository" :value="current.id" @change="select(Number(($event.target as HTMLSelectElement).value))">
          <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.name }}</option>
        </select>
        <select v-model="agent" class="discussions-view-select" aria-label="Agent">
          <option value="claude">claude</option>
          <option value="codex">codex</option>
        </select>
        <ModelPicker v-if="agent === 'claude'" v-model:model="model" v-model:effort="effort" />
      </DiscussionComposer>
      <p v-else-if="reposLoaded" class="discussions-view-empty"><RouterLink to="/">Add a repository</RouterLink> first.</p>

      <p v-if="listError" class="discussions-view-error" role="alert">{{ listError }}</p>
      <p v-else-if="loaded && !discussions.length && current" class="discussions-view-empty">Nothing here yet. A discussion can end in a pull request, a task, or just an answer.</p>
      <ul v-else class="discussions-view-list" aria-label="Discussions">
        <li v-for="d in discussions" :key="d.id">
          <RouterLink class="discussions-view-row" :to="`/discussions/${d.id}`">
            <span class="discussions-view-row-title">{{ d.title }}</span>
            <span class="discussions-view-row-sub">
              <span class="discussions-view-dot" :class="`discussions-view-dot--${d.status}`" aria-hidden="true" />
              {{ status(d) }}<template v-if="repos.length > 1"> · {{ repoName(d.repoId) }}</template>
            </span>
            <span v-if="d.pr" class="discussions-view-row-pr" :class="`discussions-view-row-pr--${d.pr.state}`">PR #{{ d.pr.number }} {{ d.pr.state }}</span>
          </RouterLink>
        </li>
      </ul>
    </main>
  </div>
</template>

<style scoped>
.discussions-view { min-height: 100dvh; }
.discussions-view-main { display: flex; flex-direction: column; gap: var(--space-4); width: min(760px, 100%); margin: 0 auto; padding: 64px var(--space-4) var(--space-6); }
.discussions-view-title { margin: 0; font-family: var(--font-name); font-size: 26px; letter-spacing: -0.01em; }
.discussions-view-select { min-width: 0; max-width: 45%; min-height: 36px; padding: 0 var(--space-2); border: 1px solid var(--color-border); background: var(--color-surface-2); font-family: var(--font-name); font-size: var(--text-sm); }
.discussions-view-empty { margin: 0; color: var(--color-text-muted); & a { color: var(--color-text); } }
.discussions-view-error { margin: 0; color: var(--color-important); }
.discussions-view-list { margin: var(--space-4) 0 0; padding: 0; border-top: 1px solid var(--color-text); list-style: none; }
.discussions-view-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 0 var(--space-3);
  min-height: 52px;
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--color-border);
  color: var(--color-text);
  text-decoration: none;
  &:hover .discussions-view-row-title { text-decoration: underline; text-underline-offset: 3px; }
}
.discussions-view-row-title { font-family: var(--font-name); font-size: var(--text-sm); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.discussions-view-row-sub { grid-row: 2; display: flex; align-items: center; gap: 4px; font-size: var(--text-xs); color: var(--color-text-muted); }
.discussions-view-row-pr { grid-row: 1 / 3; grid-column: 2; padding: 1px var(--space-2); border: 1px solid currentColor; font-size: var(--text-xs); font-weight: 700; }
.discussions-view-row-pr--merged { color: var(--color-ok); }
.discussions-view-row-pr--closed { color: var(--color-text-muted); }
.discussions-view-dot { width: 7px; height: 7px; background: var(--color-border); }
.discussions-view-dot--running { background: var(--color-select); animation: discussions-view-pulse 1s steps(2) infinite; }
.discussions-view-dot--waiting_limit { background: var(--color-warn); }
.discussions-view-dot--interrupted { background: var(--color-important); }
@keyframes discussions-view-pulse { 50% { opacity: 0.2; } }
@media (max-width: 760px) {
  .discussions-view-main { padding: var(--space-6) var(--space-3); }
  .discussions-view-title { font-size: 21px; }
}
</style>
