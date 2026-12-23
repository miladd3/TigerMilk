<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import RepoAddForm from './RepoAddForm.vue'
import TextField from '@/shared/TextField.vue'
import { useBusy } from '@/shared/useBusy'
import { useConnections } from '@/setup/useConnections'
import { useRepos } from './useRepos'
import type { GithubRepo } from '@shared/types'

// Pick a GitHub repository (TigerMilk clones it), or a folder already on the server.
const emit = defineEmits<{ added: [] }>()
const { connections, load, githubRepos, clone } = useConnections()
const { add, load: loadRepos, select } = useRepos()
const { busy, error, run } = useBusy()

const list = ref<GithubRepo[]>([])
const listError = ref<string | null>(null)
const search = ref('')
const picking = ref('')
const matches = computed(() => list.value.filter((r) => r.slug.toLowerCase().includes(search.value.trim().toLowerCase())).slice(0, 8))
/** Something typed that is not in the list: a public repository. */
const typed = computed(() => {
  const s = search.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '')
  return /^[\w.-]+\/[\w.-]+$/.test(s) && !list.value.some((r) => r.slug.toLowerCase() === s.toLowerCase()) ? s : null
})

const pick = (slug: string) => run(async () => {
  picking.value = slug
  try {
    const repo = await clone(slug)
    await loadRepos()
    select(repo.id)
    emit('added')
  } finally {
    picking.value = ''
  }
})
const addPath = (path: string) => run(async () => {
  await add(path)
  emit('added')
})

onMounted(() => load().catch(() => {}))
watch(() => connections.value?.github.map((a) => a.id).join(), async (accounts) => {
  list.value = []
  if (!accounts) return
  listError.value = null
  try {
    list.value = await githubRepos()
  } catch (e) {
    listError.value = (e as Error).message
  }
}, { immediate: true })
</script>

<template>
  <div class="repo-picker">
    <TextField v-model="search" label="GitHub repository" placeholder="owner/name" autocomplete="off" autocapitalize="off" spellcheck="false" />
    <ul v-if="matches.length || typed" class="repo-picker-list">
      <li v-for="r in matches" :key="r.slug">
        <button type="button" class="repo-picker-item" :disabled="busy" @click="pick(r.slug)">
          <span class="repo-picker-name">{{ r.slug }}</span>
          <span class="repo-picker-note">{{ picking === r.slug ? 'Cloning…' : r.private ? 'Private' : '' }}</span>
        </button>
      </li>
      <li v-if="typed">
        <button type="button" class="repo-picker-item" :disabled="busy" @click="pick(typed)">
          <span class="repo-picker-name">{{ typed }}</span>
          <span class="repo-picker-note">{{ picking === typed ? 'Cloning…' : 'Clone' }}</span>
        </button>
      </li>
    </ul>
    <p v-if="error ?? listError" class="repo-picker-error" role="alert">{{ error ?? listError }}</p>
    <details class="repo-picker-local">
      <summary class="repo-picker-summary">Use a folder on the server instead</summary>
      <RepoAddForm @add="addPath" />
    </details>
  </div>
</template>

<style scoped>
.repo-picker { display: flex; flex-direction: column; gap: var(--space-3); }
.repo-picker-list { margin: 0; padding: 0; list-style: none; border: 1px solid var(--color-border); }
.repo-picker-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 44px;
  padding: 0 var(--space-3);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  &:hover:not(:disabled) { background: var(--color-select-soft); }
  &:disabled { cursor: wait; }
}
.repo-picker-name { min-width: 0; font-family: var(--font-name); overflow: hidden; text-overflow: ellipsis; }
.repo-picker-note { flex: none; color: var(--color-text-muted); font-size: var(--text-sm); }
.repo-picker-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); overflow-wrap: anywhere; }
.repo-picker-summary { min-height: 36px; padding: 8px 0; color: var(--color-text-muted); font-size: var(--text-sm); cursor: pointer; }
</style>
