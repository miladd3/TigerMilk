<script setup lang="ts">
import { ref } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import TextField from '@/shared/TextField.vue'
import { useBusy } from '@/shared/useBusy'
import { useConnections } from './useConnections'

const { saveGithub } = useConnections()
const { busy, error, run } = useBusy()
const emit = defineEmits<{ saved: [] }>()
const token = ref('')
const save = () => run(async () => {
  await saveGithub(token.value.trim())
  emit('saved')
})
</script>

<template>
  <form class="github-connect" @submit.prevent="save">
    <p class="github-connect-help">
      <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer" class="github-connect-link">Create a token on GitHub ↗</a>
      Choose only the repositories TigerMilk should work on, and give it read and write access to <b>Contents</b> and <b>Pull requests</b>.
    </p>
    <TextField v-model="token" label="GitHub token" type="password" placeholder="github_pat_…" autocomplete="off" required />
    <BaseButton type="submit" variant="primary" class="github-connect-save" :disabled="busy || !token.trim()">{{ busy ? 'Checking…' : 'Connect' }}</BaseButton>
    <p v-if="error" class="github-connect-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.github-connect { display: flex; flex-direction: column; gap: var(--space-3); }
.github-connect-help { margin: 0; color: var(--color-text-muted); }
.github-connect-link { display: flex; align-items: center; min-height: 36px; width: fit-content; color: var(--color-text); font-weight: 600; }
.github-connect-save { align-self: flex-end; min-height: 44px; }
.github-connect-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
