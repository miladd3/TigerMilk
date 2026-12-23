<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import AppBar from '@/shared/AppBar.vue'
import BaseButton from '@/shared/BaseButton.vue'
import MessageBox from '@/shared/MessageBox.vue'
import QuietSelect from '@/shared/QuietSelect.vue'
import RepoPicker from '@/repos/RepoPicker.vue'
import DiscussionRow from '@/discussions/DiscussionRow.vue'
import ModelPicker from '@/discussions/ModelPicker.vue'
import TaskRow from './TaskRow.vue'
import { useRepos } from '@/repos/useRepos'
import { useDiscussions } from '@/discussions/useDiscussions'
import { useStartDiscussion } from '@/discussions/useStartDiscussion'
import { useTasks } from './useTasks'
import { NEEDS_YOU, WORKING, splitPrompt } from '@/shared/format'
import type { Discussion } from '@shared/types'

// Home: talk first, and see what waits for you (SPEC §2: the human steps in only where it matters).
const router = useRouter()
const { repos, current, load: loadRepos, select } = useRepos()
const { tasks, error: tasksError, create } = useTasks()
const { discussions, error: discussionsError, create: createDiscussion } = useDiscussions()
const { models, pick, busy, error, run, start: startDiscussion } = useStartDiscussion(() => current.value?.id, createDiscussion)

/** Not remembered, so a task never starts by surprise. */
const mode = ref<'discuss' | 'build'>('discuss')
const MODES = [{ value: 'discuss', label: 'Discuss' }, { value: 'build', label: 'Build' }] as const

const createTask = (text: string, done: () => void, start: boolean) => run(async () => {
  const t = await create({ ...splitPrompt(text), start, repoId: current.value!.id })
  done()
  if (start) await router.push(`/tasks/${t.id}`)
})
function send(text: string, done: () => void, images: string[]) {
  if (mode.value === 'discuss') startDiscussion(text, done, images)
  else createTask(text, done, true)
}

const repoName = (id: number) => (repos.value.length > 1 ? repos.value.find((r) => r.id === id)?.name : undefined)
function reasonOf(d: Discussion): string | undefined {
  if (d.status === 'interrupted') return 'Continue'
  if (d.asking && d.status !== 'running') return 'Answer'
  if (d.pr?.state === 'open') return 'Open PR'
}
const needsTasks = computed(() => tasks.value.filter((t) => NEEDS_YOU.includes(t.state)))
const needsTalks = computed(() => discussions.value.flatMap((d) => {
  const reason = reasonOf(d)
  return reason ? [{ discussion: d, reason }] : []
}))
const needs = computed(() => needsTasks.value.length + needsTalks.value.length)
const RECENT_SHOWN = 8
const others = computed(() => discussions.value.filter((d) => !reasonOf(d)))
const recent = computed(() => others.value.slice(0, RECENT_SHOWN))

const summary = computed(() => {
  const building = tasks.value.filter((t) => WORKING.includes(t.state)).length
  const backlog = tasks.value.filter((t) => t.state === 'backlog').length
  return [building && `${building} building`, backlog && `${backlog} in backlog`].filter(Boolean).join(' · ')
})

const addingRepo = ref(false)
function onRepoChange(v: string | number) {
  if (v === 'add') addingRepo.value = true
  else select(Number(v))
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

      <!-- Only hidden while adding a repository, so what you typed stays. -->
      <div v-if="current" v-show="!addingRepo" class="home-view-content">
        <h1 class="home-view-title">What do you want to talk about, or build?</h1>

        <MessageBox
          class="home-view-prompt"
          :class="`home-view-prompt--${mode}`"
          :label="mode === 'discuss' ? 'Start a discussion' : 'Describe the task'"
          :placeholder="mode === 'discuss' ? 'Ask about the code, think out loud, or try an idea.' : 'Describe a feature, a bug or a change. Paste an error or a link if you have one.'"
          :send-label="mode === 'discuss' ? 'Send' : 'Start'"
          :no-images="mode === 'build' ? 'Tasks can\'t take images. Remove them, or switch to Discuss.' : undefined"
          :rows="3"
          attach
          :busy="busy"
          :error="error"
          @send="send"
        >
          <div class="home-view-mode" role="group" aria-label="Mode">
            <button v-for="m in MODES" :key="m.value" class="home-view-mode-option" type="button" :aria-pressed="mode === m.value" @click="mode = m.value">{{ m.label }}</button>
          </div>
          <!-- The key puts the choice back after "Add repository". -->
          <QuietSelect :key="String(addingRepo)" :model-value="current.id" label="Repository" @update:model-value="onRepoChange">
            <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.name }}</option>
            <option value="add">+ Add repository…</option>
          </QuietSelect>
          <ModelPicker v-if="mode === 'discuss'" v-model="pick" :agents="models" />
          <template v-if="mode === 'build'" #actions="{ text, done, disabled }">
            <BaseButton class="home-view-later" :disabled="disabled" @click="createTask(text, done, false)">Add to backlog</BaseButton>
          </template>
          <template v-if="mode === 'build'" #send>Start</template>
        </MessageBox>
        <p v-if="tasksError || discussionsError" class="home-view-error" role="alert">{{ tasksError ?? discussionsError }}</p>

        <section v-if="needs" class="home-view-section" aria-labelledby="home-view-needs">
          <h2 id="home-view-needs" class="home-view-section-title">Needs you <span>{{ needs }}</span></h2>
          <TaskRow v-for="t in needsTasks" :key="t.id" :task="t" :repo-name="repoName(t.repoId)" />
          <DiscussionRow v-for="n in needsTalks" :key="n.discussion.id" class="home-view-talk" :discussion="n.discussion" :reason="n.reason" :repo-name="repoName(n.discussion.repoId)" />
        </section>

        <section v-if="recent.length" class="home-view-section" aria-labelledby="home-view-recent">
          <h2 id="home-view-recent" class="home-view-section-title">Recent discussions</h2>
          <DiscussionRow v-for="d in recent" :key="d.id" class="home-view-talk" :discussion="d" :repo-name="repoName(d.repoId)" />
        </section>
        <RouterLink v-if="others.length > recent.length" to="/discussions" class="home-view-more">Show all</RouterLink>

        <RouterLink v-if="summary" to="/board" class="home-view-summary">{{ summary }}</RouterLink>
      </div>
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
.home-view-content { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
.home-view-title { margin: 0 0 var(--space-2); font-family: var(--font-name); font-size: 26px; letter-spacing: -0.01em; }
.home-view-lead { margin: 0; color: var(--color-text-muted); }
.home-view-onboard { display: flex; flex-direction: column; gap: var(--space-3); }
.home-view-onboard-actions { display: flex; justify-content: space-between; align-items: center; }
.home-view-connect { display: inline-flex; align-items: center; min-height: 36px; color: var(--color-text); }
.home-view-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }

.home-view-prompt { border: 2px solid var(--color-text); &:focus-within { border-color: var(--color-select); } }
.home-view-prompt :deep(.message-box-bar) { flex-wrap: wrap; gap: var(--space-2); }
.home-view-prompt--build :deep(.message-box-send) { width: auto; margin-left: 0; padding: 0 20px; font-size: var(--text-sm); font-weight: 500; }
.home-view-mode { display: inline-flex; order: -1; border: 1px solid var(--color-border); }
.home-view-mode-option {
  min-height: 32px;
  padding: 0 var(--space-3);
  border: none;
  background: none;
  color: var(--color-text);
  font-family: var(--font-name);
  font-size: var(--text-sm);
  cursor: pointer;
  &[aria-pressed='true'] { background: var(--color-select); color: var(--color-select-text); }
}
.home-view-later { margin-left: auto; }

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

.home-view-talk { padding-inline: 0; border-bottom: 1px solid var(--color-border); }
.home-view-more, .home-view-summary { align-self: flex-start; display: inline-flex; align-items: center; min-height: 36px; color: var(--color-text); font-size: var(--text-sm); font-weight: 600; text-underline-offset: 3px; }
.home-view-summary { margin-top: var(--space-4); }

@media (max-width: 760px), (pointer: coarse) {
  .home-view-mode-option { min-height: 36px; }
  .home-view-prompt :deep(.message-box-send) { min-height: 36px; }
}
@media (max-width: 760px) {
  .home-view-main { padding: var(--space-6) var(--space-3); }
  .home-view-title { font-size: 21px; }
  .home-view-mode { flex-basis: 100%; }
  .home-view-mode-option { flex: 1; }
}
</style>
