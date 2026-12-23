<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BaseButton from '@/shared/BaseButton.vue'
import TextField from '@/shared/TextField.vue'
import { useAuth } from './useAuth'
import { useBusy } from '@/shared/useBusy'

const { login } = useAuth()
const { busy, error, run } = useBusy()
const route = useRoute()
const router = useRouter()
const password = ref('')

const submit = () => run(async () => {
  await login(password.value)
  const next = String(route.query.next ?? '/')
  await router.replace(/^\/(?!\/)/.test(next) ? next : '/')
})
</script>

<template>
  <main class="login-view">
    <form class="login-view-form" @submit.prevent="submit">
      <span class="login-view-logo" aria-hidden="true">T</span>
      <h1 class="login-view-title">Tigermilk</h1>
      <TextField v-model="password" label="Password" type="password" autocomplete="current-password" required autofocus />
      <p v-if="error" class="login-view-error" role="alert">{{ error }}</p>
      <BaseButton type="submit" variant="primary" class="login-view-submit" :disabled="busy || !password">Sign in</BaseButton>
    </form>
  </main>
</template>

<style scoped>
.login-view { min-height: 100dvh; display: grid; place-items: center; padding: var(--space-4); }
.login-view-form { width: min(320px, 100%); display: flex; flex-direction: column; gap: var(--space-4); }
.login-view-logo { display: grid; place-items: center; width: 48px; height: 48px; background: var(--color-accent); color: var(--color-accent-text); font-size: 24px; font-weight: 800; }
.login-view-title { margin: 0; font-family: var(--font-name); font-size: 26px; }
.login-view-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }
.login-view-submit { min-height: 44px; justify-content: center; }
</style>
