<script setup lang="ts">
import { computed, ref } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import TextField from '@/shared/TextField.vue'
import { useBusy } from '@/shared/useBusy'
import { useConnections } from './useConnections'

// The connected GitHub accounts, and a form for another one.
const { connections, addGithub, removeGithub } = useConnections()
const { busy, error, run } = useBusy()
const accounts = computed(() => connections.value?.github ?? [])
const adding = ref(false)
const token = ref('')
const add = () => run(async () => {
  await addGithub(token.value.trim())
  token.value = ''
  adding.value = false
})
const remove = (id: string) => run(() => removeGithub(id))
</script>

<template>
  <div class="github-connect">
    <ul v-if="accounts.length" class="github-connect-list">
      <li v-for="a in accounts" :key="a.id" class="github-connect-item">
        <span class="github-connect-account">
          <span class="github-connect-login">{{ a.login ?? 'Unknown account' }}</span>
          <span v-if="a.error" class="github-connect-error">{{ a.error }}</span>
          <span v-if="a.fromEnv" class="github-connect-note">From GITHUB_TOKEN</span>
        </span>
        <BaseButton v-if="!a.fromEnv" variant="ghost" :disabled="busy" :aria-label="`Remove ${a.login ?? 'unknown account'}`" @click="remove(a.id)">Remove</BaseButton>
      </li>
    </ul>
    <BaseButton v-if="accounts.length && !adding" class="github-connect-more" @click="adding = true">Add another account</BaseButton>
    <form v-else class="github-connect-form" @submit.prevent="add">
      <p class="github-connect-help">
        <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer" class="github-connect-link">Create a token on GitHub ↗</a>
        <template v-if="accounts.length">Sign in there with the other account first. For an organization, choose it as the resource owner. </template>
        Choose only the repositories TigerMilk should work on, and give it read and write access to <b>Contents</b> and <b>Pull requests</b>.
      </p>
      <TextField v-model="token" label="GitHub token" type="password" placeholder="github_pat_…" autocomplete="off" required />
      <div class="github-connect-actions">
        <BaseButton v-if="accounts.length" variant="ghost" :disabled="busy" @click="adding = false">Cancel</BaseButton>
        <BaseButton type="submit" variant="primary" class="github-connect-save" :disabled="busy || !token.trim()">{{ busy ? 'Checking…' : 'Connect' }}</BaseButton>
      </div>
    </form>
    <p v-if="error" class="github-connect-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.github-connect, .github-connect-form { display: flex; flex-direction: column; gap: var(--space-3); }
.github-connect-list { margin: 0; padding: 0; list-style: none; border: 1px solid var(--color-border); }
.github-connect-item { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); min-height: 44px; padding: var(--space-1) var(--space-1) var(--space-1) var(--space-3); }
.github-connect-item + .github-connect-item { border-top: 1px solid var(--color-border); }
.github-connect-account { display: flex; flex-direction: column; min-width: 0; }
.github-connect-login { font-family: var(--font-name); overflow-wrap: anywhere; }
.github-connect-note { color: var(--color-text-muted); font-size: var(--text-sm); }
.github-connect-more { align-self: flex-start; min-height: 44px; }
.github-connect-help { margin: 0; color: var(--color-text-muted); }
.github-connect-link { display: flex; align-items: center; min-height: 36px; width: fit-content; color: var(--color-text); font-weight: 600; }
.github-connect-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
.github-connect-save { min-height: 44px; }
.github-connect-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
