<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import AppBar from '@/shared/AppBar.vue'
import QuietSelect from '@/shared/QuietSelect.vue'
import BoardCard from './BoardCard.vue'
import TaskRow from './TaskRow.vue'
import { useRepos } from '@/repos/useRepos'
import { useTasks } from './useTasks'
import { columnOf, type BoardColumn } from './board'
import { NEEDS_YOU, WORKING } from '@/shared/format'

// Every task by stage. Agents move the cards; the human only opens the ones that wait.
const STAGES: { id: BoardColumn; label: string }[] = [
  { id: 'spec', label: 'Spec' },
  { id: 'build', label: 'Build' },
  { id: 'review', label: 'Review' },
]

const { repos, current, load: loadRepos } = useRepos()
const { tasks, error: loadError, start } = useTasks()

/** 0 = every repository. */
const repoId = ref(0)
const shown = computed(() => tasks.value.filter((t) => !repoId.value || t.repoId === repoId.value))
const inColumn = (id: BoardColumn) => shown.value.filter((t) => columnOf(t) === id)
const waits = (state: (typeof NEEDS_YOU)[number]) => NEEDS_YOU.includes(state)
/** The ones that wait for the human first; the server's order (latest change first) within each half. */
const stages = computed(() => STAGES.map((s) => ({
  ...s, tasks: inColumn(s.id).sort((a, b) => Number(waits(b.state)) - Number(waits(a.state))),
})))
const backlog = computed(() => inColumn('backlog'))
const done = computed(() => inColumn('done'))
const waiting = computed(() => shown.value.filter((t) => waits(t.state)).length)
const working = computed(() => shown.value.filter((t) => WORKING.includes(t.state)).length)

const repoName = (id: number) => (repos.value.length > 1 && !repoId.value ? repos.value.find((r) => r.id === id)?.name : undefined)

const starting = ref<number | null>(null)
const startError = ref<string | null>(null)
async function startTask(id: number) {
  if (starting.value) return
  starting.value = id
  startError.value = null
  try {
    await start(id)
  } catch (e) {
    startError.value = (e as Error).message
  } finally {
    starting.value = null
  }
}

onMounted(loadRepos)
</script>

<template>
  <div class="board-view">
    <AppBar :settings-to="current ? `/repos/${current.id}/settings` : undefined" />

    <main class="board-view-main">
      <header class="board-view-top">
        <h1 class="board-view-title">Board</h1>
        <p class="board-view-summary">{{ waiting }} waiting for you · {{ working }} in progress</p>
        <QuietSelect v-if="repos.length > 1" v-model="repoId" class="board-view-repo" label="Repository">
          <option :value="0">All repositories</option>
          <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.name }}</option>
        </QuietSelect>
      </header>
      <p v-if="startError || loadError" class="board-view-error" role="alert">{{ startError ?? loadError }}</p>

      <div class="board-view-stages">
        <section
          v-for="s in stages"
          :key="s.id"
          class="board-view-stage"
          :class="`board-view-stage--${s.id}`"
          :aria-labelledby="`board-view-${s.id}`"
        >
          <h2 :id="`board-view-${s.id}`" class="board-view-stage-title">
            {{ s.label }} <span class="board-view-count">{{ s.tasks.length }}</span>
          </h2>
          <BoardCard v-for="t in s.tasks" :key="t.id" :task="t" :repo-name="repoName(t.repoId)" />
          <p v-if="!s.tasks.length" class="board-view-empty">No tasks here</p>
        </section>
      </div>

      <details v-if="backlog.length" class="board-view-fold" open>
        <summary class="board-view-fold-title">Backlog <span class="board-view-count">{{ backlog.length }}</span></summary>
        <div v-for="t in backlog" :key="t.id" class="board-view-backlog-item">
          <TaskRow :task="t" :repo-name="repoName(t.repoId)" />
          <button
            class="board-view-start"
            type="button"
            :aria-label="`Start ${t.title}`"
            :disabled="starting !== null"
            @click="startTask(t.id)"
          >{{ starting === t.id ? 'Starting…' : 'Start' }}</button>
        </div>
      </details>

      <details v-if="done.length" class="board-view-fold">
        <summary class="board-view-fold-title">Done <span class="board-view-count">{{ done.length }}</span></summary>
        <TaskRow v-for="t in done" :key="t.id" :task="t" :repo-name="repoName(t.repoId)" />
      </details>
    </main>
  </div>
</template>

<style scoped>
.board-view { min-height: 100dvh; display: flex; flex-direction: column; }
.board-view-main {
  width: min(1280px, 100%);
  margin: 0 auto;
  padding: var(--space-6) var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}
.board-view-top { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--space-1) var(--space-4); }
.board-view-title { margin: 0; font-family: var(--font-name); font-size: 22px; letter-spacing: -0.01em; }
.board-view-summary { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }
.board-view-repo { margin-left: auto; }
.board-view-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }

.board-view-stages { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: start; gap: var(--space-6); }
.board-view-stage { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
.board-view-stage--spec { --board-stage: var(--color-stage-spec); --board-stage-soft: var(--color-stage-spec-soft); }
.board-view-stage--build { --board-stage: var(--color-stage-build); --board-stage-soft: var(--color-stage-build-soft); }
.board-view-stage--review { --board-stage: var(--color-stage-review); --board-stage-soft: var(--color-stage-review-soft); }
.board-view-stage-title {
  margin: 0 0 var(--space-1);
  padding-bottom: var(--space-2);
  border-bottom: 2px solid var(--board-stage);
  color: var(--board-stage);
  font-family: var(--font-name);
  font-size: var(--text-md);
}
.board-view-count { margin-left: var(--space-1); color: var(--color-text-muted); font-weight: 400; }
.board-view-empty { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }

.board-view-fold-title {
  min-height: 36px;
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--color-border);
  font-family: var(--font-name);
  font-size: var(--text-sm);
  font-weight: 700;
  cursor: pointer;
}
.board-view-backlog-item { display: grid; grid-template-columns: minmax(0, 1fr) auto; border-bottom: 1px solid var(--color-border); }
.board-view-backlog-item .task-row { border-bottom: none; }
.board-view-start {
  min-height: 36px;
  padding: 0 var(--space-2);
  border: none;
  background: none;
  color: var(--color-focus);
  font-size: var(--text-sm);
  font-weight: 700;
  cursor: pointer;
  &:hover { text-decoration: underline; text-underline-offset: 3px; }
  &:disabled { color: var(--color-text-muted); cursor: default; }
}

@media (max-width: 760px) {
  .board-view-main { padding: var(--space-4) var(--space-3); }
  .board-view-stages { grid-template-columns: minmax(0, 1fr); }
}
</style>
