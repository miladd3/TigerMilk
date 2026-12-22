<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import AppBar from '@/components/AppBar.vue'
import BaseButton from '@/components/BaseButton.vue'
import RepoPicker from '@/components/RepoPicker.vue'
import TaskRow from '@/components/TaskRow.vue'
import { useRepos } from '@/composables/useRepos'
import { useTasks } from '@/composables/useTasks'
import { NEEDS_YOU, WORKING, splitPrompt } from '@/lib/format'

// Home: say what to build, and see what waits for you (SPEC §2: the human steps in only where it matters).
const router = useRouter()
const { repos, current, load: loadRepos, select } = useRepos()
const { tasks, error: loadError, create } = useTasks()

const repoName = (id: number) => repos.value.find((r) => r.id === id)?.name
const needsYou = computed(() => tasks.value.filter((t) => NEEDS_YOU.includes(t.state)))
const working = computed(() => tasks.value.filter((t) => WORKING.includes(t.state)))
const backlog = computed(() => tasks.value.filter((t) => t.state === 'backlog'))
const done = computed(() => tasks.value.filter((t) => t.state === 'done'))
const DONE_SHOWN = 5
const allDone = ref(false)
const doneShown = computed(() => (allDone.value ? done.value : done.value.slice(0, DONE_SHOWN)))
/** Recent prompts in this repo, to start from again. */
const recent = computed(() => tasks.value.filter((t) => t.repoId === current.value?.id).slice(0, 3).map((t) => t.title))

const prompt = ref('')
const input = ref<HTMLTextAreaElement>()
const busy = ref(false)
const error = ref<string | null>(null)

async function submit(start: boolean) {
  if (!prompt.value.trim() || busy.value || !current.value) return
  busy.value = true
  error.value = null
  try {
    const t = await create({ ...splitPrompt(prompt.value), start, repoId: current.value.id })
    prompt.value = ''
    if (start) router.push(`/tasks/${t.id}`)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

function reuse(title: string) {
  prompt.value = title
  input.value?.focus()
}

const addingRepo = ref(false)

function onRepoChange(e: Event) {
  const v = (e.target as HTMLSelectElement).value
  if (v === 'add') {
    addingRepo.value = true
    ;(e.target as HTMLSelectElement).value = String(current.value?.id ?? '')
  } else select(Number(v))
}

onMounted(loadRepos)
</script>

<template>
  <div class="home-view">
    <AppBar :settings-to="current ? `/repos/${current.id}/settings` : undefined" />

    <main class="home-view-main">
      <section v-if="repos.length === 0 || addingRepo" class="home-view-onboard">
        <h1 class="home-view-title">{{ repos.length ? 'Add a repository' : 'Start with a repository' }}</h1>
        <p class="home-view-lead">Agents work in their own copies of it; your checkout is not touched.</p>
        <RepoPicker @added="addingRepo = false" />
        <div class="home-view-onboard-actions">
          <RouterLink to="/welcome" class="home-view-connect">Connect Claude and GitHub</RouterLink>
          <BaseButton v-if="repos.length" @click="addingRepo = false">Cancel</BaseButton>
        </div>
      </section>

      <template v-else-if="current">
        <h1 class="home-view-title">What should we build?</h1>

        <form class="home-view-prompt" @submit.prevent="submit(true)">
          <label class="home-view-prompt-label" for="home-view-prompt">Describe the task</label>
          <textarea
            id="home-view-prompt"
            ref="input"
            v-model="prompt"
            class="home-view-prompt-input"
            rows="4"
            placeholder="Describe a feature, a bug or a change. Paste an error or a link if you have one."
            @keydown.enter.ctrl.prevent="submit(true)"
            @keydown.enter.meta.prevent="submit(true)"
          />
          <div class="home-view-prompt-bar">
            <select class="home-view-repo" aria-label="Repository" :value="current.id" @change="onRepoChange">
              <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.name }}</option>
              <option value="add">+ Add repository…</option>
            </select>
            <span class="home-view-hint">Ctrl+Enter</span>
            <BaseButton class="home-view-later" :disabled="busy || !prompt.trim()" @click="submit(false)">Add to backlog</BaseButton>
            <BaseButton type="submit" variant="primary" class="home-view-start" :disabled="busy || !prompt.trim()">Start</BaseButton>
          </div>
        </form>
        <p v-if="error || loadError" class="home-view-error" role="alert">{{ error ?? loadError }}</p>

        <div v-if="recent.length" class="home-view-recent" aria-label="Recent prompts">
          <button v-for="t in recent" :key="t" class="home-view-recent-item" type="button" @click="reuse(t)">{{ t }}</button>
        </div>

        <section v-if="needsYou.length" class="home-view-section" aria-labelledby="home-view-needs">
          <h2 id="home-view-needs" class="home-view-section-title">Needs you <span>{{ needsYou.length }}</span></h2>
          <TaskRow v-for="t in needsYou" :key="t.id" :task="t" :repo-name="repos.length > 1 ? repoName(t.repoId) : undefined" />
        </section>

        <section v-if="working.length" class="home-view-section" aria-labelledby="home-view-working">
          <h2 id="home-view-working" class="home-view-section-title">
            Working <span>{{ working.length }}</span>
          </h2>
          <TaskRow v-for="t in working" :key="t.id" :task="t" working :repo-name="repos.length > 1 ? repoName(t.repoId) : undefined" />
        </section>

        <section v-if="backlog.length" class="home-view-section" aria-labelledby="home-view-backlog">
          <h2 id="home-view-backlog" class="home-view-section-title">Backlog <span>{{ backlog.length }}</span></h2>
          <TaskRow v-for="t in backlog" :key="t.id" :task="t" :repo-name="repos.length > 1 ? repoName(t.repoId) : undefined" />
        </section>

        <section v-if="done.length" class="home-view-section" aria-labelledby="home-view-done">
          <h2 id="home-view-done" class="home-view-section-title">
            Done <span>{{ done.length }}</span>
          </h2>
          <TaskRow v-for="t in doneShown" :key="t.id" :task="t" :repo-name="repos.length > 1 ? repoName(t.repoId) : undefined" />
          <button v-if="done.length > doneShown.length" class="home-view-more" type="button" @click="allDone = true">Show all {{ done.length }}</button>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.home-view { min-height: 100dvh; display: flex; flex-direction: column; }
.home-view-main {
  width: min(760px, 100%);
  margin: 0 auto;
  padding: 64px var(--space-4) var(--space-6);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.home-view-title { margin: 0 0 var(--space-2); font-family: var(--font-name); font-size: 26px; letter-spacing: -0.01em; }
.home-view-lead { margin: 0; color: var(--color-text-muted); }
.home-view-onboard { display: flex; flex-direction: column; gap: var(--space-3); }
.home-view-onboard-actions { display: flex; justify-content: space-between; align-items: center; }
.home-view-connect { display: inline-flex; align-items: center; min-height: 36px; color: var(--color-text); }
.home-view-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }

.home-view-prompt { border: 2px solid var(--color-text); background: var(--color-surface); &:focus-within { border-color: var(--color-select); } }
.home-view-prompt-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.home-view-prompt-input {
  display: block;
  width: 100%;
  min-height: 104px;
  padding: var(--space-4) var(--space-4) var(--space-2);
  border: none;
  background: transparent;
  font-size: 16px;
  resize: vertical;
  &:focus { outline: none; }
}
.home-view-prompt-bar { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3) var(--space-3); flex-wrap: wrap; }
.home-view-repo {
  min-height: 32px;
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-surface-2);
  font-family: var(--font-name);
  font-size: var(--text-sm);
}
.home-view-hint { margin-left: auto; font-family: var(--font-code); font-size: var(--text-xs); color: var(--color-text-muted); }
.home-view-start { padding: 6px 20px; }

.home-view-recent { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.home-view-recent-item {
  max-width: 100%;
  padding: 4px 10px;
  border: 1px dashed var(--color-border);
  background: none;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  &:hover { border-style: solid; color: var(--color-text); }
}

.home-view-section { margin-top: var(--space-6); }
.home-view-section-title {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  margin: 0;
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--color-text);
  font-family: var(--font-name);
  font-size: var(--text-sm);
  & span { font-weight: 400; color: var(--color-text-muted); }
}

.home-view-more { min-height: 36px; padding: 0; border: none; background: none; color: var(--color-text); font-size: var(--text-sm); font-weight: 600; text-decoration: underline; cursor: pointer; }

@media (max-width: 760px) {
  .home-view-main { padding: var(--space-6) var(--space-3); }
  .home-view-title { font-size: 21px; }
  .home-view-hint { display: none; }
  .home-view-repo { min-height: 36px; flex: 1 1 100%; }
  .home-view-later, .home-view-start { flex: 1; justify-content: center; }
  .home-view-recent-item { min-height: 36px; }
}
</style>
