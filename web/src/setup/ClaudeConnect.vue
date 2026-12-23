<script setup lang="ts">
import { ref } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'
import { useBusy } from '@/shared/useBusy'
import { useConnections } from './useConnections'

// Signing in happens in Claude Code itself, in a terminal on the server. This page only says how, and checks.
const { connections, load } = useConnections()
const { busy, error, run } = useBusy()
const missing = ref(false)
const check = () => run(async () => {
  missing.value = false
  await load()
  missing.value = !connections.value?.claude
})
</script>

<template>
  <div class="claude-connect">
    <p class="claude-connect-text">TigerMilk runs Claude Code with your own account. Sign in to it once, in a terminal on the server:</p>
    <code class="claude-connect-command">{{ connections?.claudeLogin }}</code>
    <p class="claude-connect-text">To pay per use instead of using a Claude plan, add <code class="claude-connect-option">--console</code>.</p>
    <BaseButton variant="primary" class="claude-connect-check" :disabled="busy" @click="check">{{ busy ? 'Checking…' : 'I have signed in' }}</BaseButton>
    <p v-if="error || missing" class="claude-connect-error" role="alert">{{ error || 'Claude Code is not signed in yet. Finish the sign-in in the terminal, then try again.' }}</p>
  </div>
</template>

<style scoped>
.claude-connect { display: flex; flex-direction: column; gap: var(--space-3); }
.claude-connect-text { margin: 0; color: var(--color-text-muted); }
.claude-connect-command { padding: var(--space-3); background: var(--color-surface-2); font-family: var(--font-code); font-size: var(--text-sm); overflow-wrap: anywhere; user-select: all; }
.claude-connect-option { white-space: nowrap; }
.claude-connect-check { align-self: flex-start; min-height: 44px; }
.claude-connect-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }
</style>
