<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import AppBar from '@/shared/AppBar.vue'
import BaseButton from '@/shared/BaseButton.vue'
import { useConfig } from './useConfig'
import { useConnections } from '@/setup/useConnections'

const route = useRoute()
const id = computed(() => Number(route.params.id))

const {
  repo, branches, doc, loading, loadError,
  github, githubLogin, defaultBranch, repoMessage, repoError, repoSaving, saveGithub, saveGithubLogin, saveDefaultBranch,
  text, dirty, saving, saveProblems, saveMessage, saveConfig, discard,
} = useConfig(id)

const { connections, load: loadConnections } = useConnections()
onMounted(() => loadConnections().catch(() => {}))
/** Only worth a choice when there are several. One that was removed stays visible while it is chosen. */
const logins = computed(() => [...new Set([...(connections.value?.github ?? []).map((a) => a.login), githubLogin.value].filter((l) => !!l))])

const SOURCE: Record<string, string> = {
  worktree: 'Read from the working tree',
  head: 'Read from the last commit',
  default: 'No tigermilk.yaml found; showing defaults',
}
const GIT_STATUS: Record<string, string> = {
  '': 'Committed',
  M: 'Changed, not committed',
  '?': 'New file, not committed',
  missing: 'Not in the repo yet; saving creates it',
}
const sourceText = computed(() => (doc.value ? SOURCE[doc.value.source] ?? doc.value.source : ''))
const gitText = computed(() => {
  const s = doc.value?.gitStatus ?? ''
  return GIT_STATUS[s] ?? `Git status: ${s}`
})
</script>

<template>
  <div class="settings-view">
    <AppBar :settings-to="`/repos/${id}/settings`" />

    <main class="settings-view-main">
      <h1 class="settings-view-title">Repo settings</h1>

      <p v-if="loading && !repo" class="settings-view-note">Loading…</p>
      <p v-else-if="loadError" class="settings-view-error" role="alert">{{ loadError }}</p>

      <template v-if="repo">
        <section class="settings-view-section" aria-labelledby="settings-repo-title">
          <header class="settings-view-section-header">
            <h2 id="settings-repo-title" class="settings-view-section-title">Repo</h2>
          </header>
          <div class="settings-view-section-body">
            <dl class="settings-view-facts">
              <div class="settings-view-fact">
                <dt class="settings-view-fact-label">Name</dt>
                <dd class="settings-view-fact-value settings-view-name">{{ repo.name }}</dd>
              </div>
              <div class="settings-view-fact">
                <dt class="settings-view-fact-label">Path</dt>
                <dd class="settings-view-fact-value settings-view-name">{{ repo.path }}</dd>
              </div>
            </dl>

            <form class="settings-view-inline" @submit.prevent="saveGithub">
              <label class="settings-view-field">
                <span class="settings-view-label">GitHub repo</span>
                <input
                  v-model="github"
                  class="settings-view-input settings-view-name"
                  placeholder="owner/name"
                  spellcheck="false"
                  autocomplete="off"
                />
              </label>
              <BaseButton type="submit" class="settings-view-inline-button" aria-label="Save GitHub repo" :disabled="repoSaving">Save</BaseButton>
            </form>
            <p class="settings-view-help">Leave empty for a local-only repo. <RouterLink to="/welcome">Claude and GitHub accounts</RouterLink></p>

            <form v-if="github && (logins.length > 1 || repo.githubLogin)" class="settings-view-inline" @submit.prevent="saveGithubLogin">
              <label class="settings-view-field">
                <span class="settings-view-label">GitHub account</span>
                <select v-model="githubLogin" class="settings-view-input settings-view-name">
                  <option value="">Automatic: the one with access</option>
                  <option v-for="l in logins" :key="l" :value="l">{{ l }}</option>
                </select>
              </label>
              <BaseButton type="submit" class="settings-view-inline-button" aria-label="Save GitHub account" :disabled="repoSaving">Save</BaseButton>
            </form>

            <form class="settings-view-inline" @submit.prevent="saveDefaultBranch">
              <label class="settings-view-field">
                <span class="settings-view-label">Default branch</span>
                <select v-model="defaultBranch" class="settings-view-input settings-view-name">
                  <option v-for="b in branches" :key="b" :value="b">{{ b }}</option>
                </select>
              </label>
              <BaseButton type="submit" class="settings-view-inline-button" aria-label="Save default branch" :disabled="repoSaving">Save</BaseButton>
            </form>

            <p v-if="repoError" class="settings-view-error" role="alert">{{ repoError }}</p>
            <p v-else-if="repoMessage" class="settings-view-ok" role="status">{{ repoMessage }}</p>
          </div>
        </section>

        <section class="settings-view-section" aria-labelledby="settings-config-title">
          <header class="settings-view-section-header">
            <h2 id="settings-config-title" class="settings-view-section-title settings-view-name">{{ doc?.file ?? 'tigermilk.yaml' }}</h2>
          </header>

          <div class="settings-view-section-body">
            <p class="settings-view-status">
              <span>{{ sourceText }}</span>
              <span class="settings-view-status-sep" aria-hidden="true">·</span>
              <span class="settings-view-git" :class="{ 'settings-view-git--changed': doc?.gitStatus }">{{ gitText }}</span>
            </p>

            <div v-if="doc?.problems.length" class="settings-view-problems settings-view-problems--warn">
              <p class="settings-view-problems-title">Problems in the file (defaults are used for these parts):</p>
              <ul class="settings-view-problems-list">
                <li v-for="p in doc.problems" :key="p" class="settings-view-name">{{ p }}</li>
              </ul>
            </div>

            <label class="settings-view-field">
              <span class="settings-view-label">YAML</span>
              <textarea
                v-model="text"
                class="settings-view-yaml"
                spellcheck="false"
                autocapitalize="off"
                autocomplete="off"
                wrap="off"
              />
            </label>

            <div v-if="saveProblems.length" class="settings-view-problems settings-view-problems--error" role="alert">
              <p class="settings-view-problems-title">Not saved. Fix these first:</p>
              <ul class="settings-view-problems-list">
                <li v-for="(p, i) in saveProblems" :key="i" class="settings-view-name">{{ p }}</li>
              </ul>
            </div>

            <div class="settings-view-actions">
              <BaseButton variant="primary" :disabled="saving" @click="saveConfig(false)">Save</BaseButton>
              <BaseButton :disabled="saving" @click="saveConfig(true)">Save and commit</BaseButton>
              <BaseButton v-if="dirty" variant="ghost" :disabled="saving" @click="discard">Discard changes</BaseButton>
              <span v-if="saveMessage" class="settings-view-ok" role="status">{{ saveMessage }}</span>
            </div>
          </div>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.settings-view { min-height: 100%; background: var(--color-bg); }
.settings-view-main {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
  width: min(820px, 100%);
  margin: 0 auto;
  padding: var(--space-6) var(--space-4);
}
.settings-view-title { margin: 0; font-size: 24px; font-weight: 700; }
.settings-view-name { font-family: var(--font-name); overflow-wrap: anywhere; }
.settings-view-note { margin: 0; color: var(--color-text-muted); }

.settings-view-section {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  min-width: 0;
}
.settings-view-section-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-4);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
}
.settings-view-section-title { margin: 0; font-size: var(--text-lg); font-weight: 700; }
.settings-view-section-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  min-width: 0;
}

.settings-view-facts { display: flex; flex-direction: column; gap: var(--space-2); margin: 0; }
.settings-view-fact { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: var(--space-3); }
.settings-view-fact-label { color: var(--color-text-muted); font-size: var(--text-sm); }
.settings-view-fact-value { margin: 0; font-size: var(--text-sm); }

.settings-view-inline { display: flex; align-items: flex-end; gap: var(--space-2); }
.settings-view-inline-button { min-height: 36px; }
.settings-view-field { display: flex; flex-direction: column; gap: var(--space-1); flex: 1; min-width: 0; }
.settings-view-label { font-size: var(--text-sm); font-weight: 500; }
.settings-view-input {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  font-size: var(--text-sm);
}
.settings-view-help { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }

.settings-view-status {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-2);
  margin: 0;
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}
.settings-view-git { color: var(--color-ok); font-weight: 600; }
.settings-view-git--changed { color: var(--color-warn); }

.settings-view-problems {
  padding: var(--space-2) var(--space-3);
  border: 1px solid currentColor;
  font-size: var(--text-sm);
}
.settings-view-problems--warn { color: var(--color-warn); background: var(--color-warn-soft); }
.settings-view-problems--error { color: var(--color-important); background: var(--color-important-soft); }
.settings-view-problems-title { margin: 0 0 var(--space-1); font-weight: 600; }
.settings-view-problems-list { margin: 0; padding-left: var(--space-4); }

.settings-view-yaml {
  width: 100%;
  height: min(60vh, 560px);
  min-height: 240px;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  font-family: var(--font-code);
  font-size: var(--text-sm);
  line-height: 1.5;
  tab-size: 2;
  white-space: pre;
  overflow: auto;
  resize: vertical;
}

.settings-view-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.settings-view-actions :deep(.base-button) { min-height: 36px; }
.settings-view-ok { margin: 0; color: var(--color-ok); font-size: var(--text-sm); font-weight: 600; }
.settings-view-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }

@media (max-width: 560px) {
  .settings-view-main { padding: var(--space-4) var(--space-3); gap: var(--space-4); }
  .settings-view-section-body { padding: var(--space-3); }
  .settings-view-mode { flex: 1 1 100%; }
}
</style>
