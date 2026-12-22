<script setup lang="ts">
import { ref } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import TextField from '@/shared/TextField.vue'
import { useBusy } from '@/shared/useBusy'
import { useConnections } from './useConnections'

// Sign the server's claude CLI in: open Claude's page, paste back the code it shows.
const { startClaude, finishClaude } = useConnections()
const { busy, error, run } = useBusy()
const url = ref<string | null>(null)
const code = ref('')
const start = () => run(async () => {
  code.value = ''
  url.value = await startClaude()
})
const finish = () => run(() => finishClaude(code.value))
</script>

<template>
  <div class="claude-connect">
    <BaseButton v-if="!url" variant="primary" class="claude-connect-start" :disabled="busy" @click="start">{{ busy ? 'Preparing…' : 'Sign in to Claude' }}</BaseButton>
    <form v-else class="claude-connect-form" @submit.prevent="finish">
      <a :href="url" target="_blank" rel="noopener noreferrer" class="claude-connect-link">Open Claude sign-in ↗</a>
      <TextField v-model="code" label="Code from Claude" placeholder="Paste it here" autocomplete="off" autocapitalize="off" spellcheck="false" required />
      <div class="claude-connect-actions">
        <BaseButton variant="ghost" :disabled="busy" @click="start">Start again</BaseButton>
        <BaseButton type="submit" variant="primary" :disabled="busy || !code.trim()">{{ busy ? 'Checking…' : 'Connect' }}</BaseButton>
      </div>
    </form>
    <p v-if="error" class="claude-connect-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.claude-connect, .claude-connect-form { display: flex; flex-direction: column; gap: var(--space-3); }
.claude-connect-start { align-self: flex-start; min-height: 44px; }
.claude-connect-link { display: inline-flex; align-items: center; min-height: 44px; color: var(--color-text); font-weight: 600; }
.claude-connect-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
.claude-connect-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
