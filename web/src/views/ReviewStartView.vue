<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { getJson, query } from '@/lib/http'
import AppBar from '@/components/AppBar.vue'
import BaseButton from '@/components/BaseButton.vue'
import TabBar from '@/components/TabBar.vue'
import { useRepos } from '@/composables/useRepos'

interface Recent { repo: string; base: string; head: string; at: string; task_id: number | null; pr_number: number | null }

const router = useRouter()
const { current, load: loadRepos } = useRepos()
const mode = ref<'branch' | 'pr'>('branch')
const modeModel = computed({ get: () => mode.value, set: (v: string) => (mode.value = v as 'branch' | 'pr') })
const repo = ref('')
const base = ref('')
const head = ref('')
const pr = ref('')
const branches = ref<string[]>([])
const branchError = ref<string | null>(null)
const recent = ref<Recent[]>([])

async function loadBranches() {
  branchError.value = null
  if (!repo.value.trim()) return
  try {
    const r = await getJson<{ branches: string[]; default: string }>(`/branches?${query({ repo: repo.value })}`)
    branches.value = r.branches
    if (!base.value) base.value = r.default
    if (!head.value) head.value = r.branches.find((b) => b !== r.default && !b.startsWith('origin/')) ?? ''
  } catch (e) {
    branches.value = []
    branchError.value = (e as Error).message
  }
}

function submit() {
  if (mode.value === 'pr') router.push({ name: 'review', query: { repo: repo.value, pr: pr.value } })
  else router.push({ name: 'review', query: { repo: repo.value, base: base.value, head: head.value } })
}

function openRecent(r: Recent) {
  if (r.pr_number) router.push({ name: 'review', query: { repo: r.repo, pr: r.pr_number } })
  else router.push({ name: 'review', query: { repo: r.repo, base: r.base, head: r.head } })
}

onMounted(async () => {
  await loadRepos()
  recent.value = await getJson<Recent[]>('/reviews').catch(() => [])
  // Don't write over what was typed while this loaded.
  repo.value ||= recent.value[0]?.repo ?? current.value?.path ?? ''
  if (repo.value) loadBranches()
})
</script>

<template>
  <div class="review-start-view">
    <AppBar :settings-to="current ? `/repos/${current.id}/settings` : undefined" />
    <main class="review-start-view-main">
      <h1 class="review-start-view-title">Review a change</h1>
      <p class="review-start-view-lead">Any branch or GitHub pull request, written by anyone. Important code in full, boring code summarized, every name explained.</p>

      <form class="review-start-view-form" @submit.prevent="submit">
        <TabBar
          v-model="modeModel"
          class="review-start-view-mode"
          :tabs="[{ id: 'branch', label: 'Branch' }, { id: 'pr', label: 'Pull request' }]"
        />
        <label class="review-start-view-field">
          <span>Repository path</span>
          <input v-model="repo" placeholder="/home/you/code/project" required @change="loadBranches" />
        </label>
        <p v-if="branchError" class="review-start-view-error">{{ branchError }}</p>
        <div v-if="mode === 'branch'" class="review-start-view-row">
          <label class="review-start-view-field">
            <span>Base</span>
            <input v-model="base" list="review-start-view-branches" placeholder="main" />
          </label>
          <label class="review-start-view-field">
            <span>Branch to review</span>
            <input v-model="head" list="review-start-view-branches" placeholder="feature-branch" required />
          </label>
        </div>
        <label v-else class="review-start-view-field">
          <span>Pull request number</span>
          <input v-model="pr" inputmode="numeric" pattern="[0-9]+" placeholder="42" required />
          <small class="review-start-view-hint">The repo's origin must be on GitHub (or its GitHub name set in Settings), and GitHub connected for private repos.</small>
        </label>
        <datalist id="review-start-view-branches">
          <option v-for="b in branches" :key="b" :value="b" />
        </datalist>
        <BaseButton type="submit" variant="primary" class="review-start-view-submit">Open review</BaseButton>
      </form>

      <section v-if="recent.length" class="review-start-view-recent">
        <h2 class="review-start-view-recent-title">Recent</h2>
        <button v-for="(r, i) in recent" :key="`${r.repo}|${r.head}|${r.pr_number ?? ''}|${r.at}|${i}`" class="review-start-view-recent-item" type="button" @click="openRecent(r)">
          <code>{{ r.pr_number ? `PR #${r.pr_number}` : r.head }}</code>
          <span>{{ r.task_id ? `task #${r.task_id}, ` : '' }}{{ r.repo }}</span>
        </button>
      </section>
    </main>
  </div>
</template>

<style scoped>
.review-start-view { min-height: 100dvh; display: flex; flex-direction: column; }
.review-start-view-main { width: min(600px, 100%); margin: 0 auto; padding: var(--space-6) var(--space-4); display: flex; flex-direction: column; gap: var(--space-4); }
.review-start-view-title { margin: 0; font-family: var(--font-name); font-size: 30px; font-weight: 600; letter-spacing: -0.02em; }
.review-start-view-lead { margin: 0; color: var(--color-text-muted); }
.review-start-view-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}
.review-start-view-mode { align-self: flex-start; min-width: 240px; }
.review-start-view-mode :deep(.tab-bar-tab) { min-height: 36px; }
.review-start-view-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--space-3); }
.review-start-view-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--text-sm);
  font-weight: 500;
  & input {
    min-height: 36px;
    padding: 8px 10px;
    border: 1px solid var(--color-border);
    background: var(--color-bg);
    font-family: var(--font-code);
    font-size: var(--text-sm);
    &:focus { outline: none; border-color: var(--color-select); box-shadow: inset 0 0 0 1px var(--color-select); }
  }
}
.review-start-view-hint { font-weight: 400; color: var(--color-text-muted); }
.review-start-view-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }
.review-start-view-submit { align-self: flex-end; min-height: 36px; }
.review-start-view-recent { display: flex; flex-direction: column; gap: 2px; }
.review-start-view-recent-title { margin: 0 0 4px; font-size: var(--text-sm); font-weight: 700; }
.review-start-view-recent-item {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 36px;
  align-items: center;
  padding: 0 var(--space-2);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  font-size: var(--text-sm);
  &:hover { background: var(--color-select-soft); }
  & code { font-family: var(--font-code); flex: none; }
  & span { color: var(--color-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
}
</style>
