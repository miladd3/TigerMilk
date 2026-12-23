<script setup lang="ts">
import { onMounted, ref } from 'vue'
import AppBar from '@/shared/AppBar.vue'
import MessageBox from '@/shared/MessageBox.vue'
import ModelPicker from './ModelPicker.vue'
import QuietSelect from '@/shared/QuietSelect.vue'
import DiscussionRow from './DiscussionRow.vue'
import { useDiscussions } from './useDiscussions'
import { useRepos } from '@/repos/useRepos'
import { useStartDiscussion } from './useStartDiscussion'

// Start a discussion, or go back to one.
const { repos, current, load, select } = useRepos()
const reposLoaded = ref(false)
const { discussions, error: listError, loaded, create } = useDiscussions()
const { models, pick, busy, error, start } = useStartDiscussion(() => current.value?.id, create)
const repoName = (id: number) => repos.value.find((r) => r.id === id)?.name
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
          <DiscussionRow class="discussions-view-row" :discussion="d" :repo-name="repos.length > 1 ? repoName(d.repoId) : undefined" />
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
@media (max-width: 760px) {
  .discussions-view-main { padding: 40px var(--space-3) var(--space-6); }
  .discussions-view-title { font-size: 22px; }
}
</style>
