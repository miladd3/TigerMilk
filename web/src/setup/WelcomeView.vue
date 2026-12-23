<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import BaseButton from '@/shared/BaseButton.vue'
import ClaudeConnect from './ClaudeConnect.vue'
import GithubConnect from './GithubConnect.vue'
import RepoPicker from '@/repos/RepoPicker.vue'
import TextField from '@/shared/TextField.vue'
import { useAuth } from './useAuth'
import { useBusy } from '@/shared/useBusy'
import { useConnections } from './useConnections'
import { useRepos } from '@/repos/useRepos'

// First run: password, Claude, GitHub, a repository. Also the place to reconnect something later.
const router = useRouter()
const { auth, setup, logout } = useAuth()
const { connections, load: loadConnections } = useConnections()
const { repos, load: loadRepos } = useRepos()
const { busy, error, run } = useBusy()

const code = ref('')
const password = ref('')
const locked = computed(() => auth.value?.state === 'setup')
const replacingToken = ref(false)

const load = () => run(async () => { await Promise.all([loadConnections(), loadRepos()]) })
const claim = async () => {
  await run(() => setup(code.value, password.value))
  if (!error.value) await load()
}
onMounted(() => { if (!locked.value) void load() })
</script>

<template>
  <main class="welcome-view">
    <header class="welcome-view-header">
      <span class="welcome-view-logo" aria-hidden="true">T</span>
      <h1 class="welcome-view-title">{{ locked ? 'Welcome to Tigermilk' : 'Set up Tigermilk' }}</h1>
    </header>

    <form v-if="locked" class="welcome-view-form" @submit.prevent="claim">
      <p class="welcome-view-lead">Enter the code the installer printed, and choose the password you will sign in with.</p>
      <TextField v-model="code" label="Setup code" placeholder="XXXX-XXXX" autocomplete="off" autocapitalize="characters" spellcheck="false" required autofocus />
      <TextField v-model="password" label="New password" type="password" autocomplete="new-password" minlength="8" hint="At least 8 characters." required />
      <BaseButton type="submit" variant="primary" class="welcome-view-next" :disabled="busy">Continue</BaseButton>
    </form>

    <template v-else-if="connections">
      <section class="welcome-view-step" aria-labelledby="welcome-claude">
        <h2 id="welcome-claude" class="welcome-view-step-title">
          Claude <span v-if="connections.claude" class="welcome-view-ok">✓ Connected</span>
        </h2>
        <ClaudeConnect v-if="!connections.claude" />
        <p v-if="!connections.claude" class="welcome-view-lead">Tigermilk's agents work on your own Claude plan.</p>
      </section>

      <section class="welcome-view-step" aria-labelledby="welcome-github">
        <h2 id="welcome-github" class="welcome-view-step-title">
          GitHub <span v-if="connections.github" class="welcome-view-ok">✓ Connected</span>
          <span v-else class="welcome-view-note">Optional</span>
        </h2>
        <GithubConnect v-if="!connections.github || replacingToken" @saved="replacingToken = false" />
        <BaseButton v-else-if="!connections.githubFromEnv" variant="ghost" class="welcome-view-replace" @click="replacingToken = true">Replace token</BaseButton>
      </section>

      <section class="welcome-view-step" aria-labelledby="welcome-repo">
        <h2 id="welcome-repo" class="welcome-view-step-title">
          Repository <span v-if="repos.length" class="welcome-view-ok">✓ {{ repos.map((r) => r.name).join(', ') }}</span>
        </h2>
        <RepoPicker @added="loadRepos" />
      </section>

      <div class="welcome-view-actions">
        <BaseButton v-if="auth?.password" variant="ghost" @click="logout">Sign out</BaseButton>
        <BaseButton variant="primary" class="welcome-view-next" :disabled="!repos.length" @click="router.push('/')">Open Tigermilk</BaseButton>
      </div>
    </template>

    <p v-if="error" class="welcome-view-error" role="alert">{{ error }}</p>
  </main>
</template>

<style scoped>
.welcome-view { width: min(520px, 100%); margin: 0 auto; padding: 64px var(--space-4) var(--space-6); display: flex; flex-direction: column; gap: var(--space-6); }
.welcome-view-header { display: flex; align-items: center; gap: var(--space-3); }
.welcome-view-logo { flex: none; display: grid; place-items: center; width: 40px; height: 40px; background: var(--color-accent); color: var(--color-accent-text); font-size: 20px; font-weight: 800; }
.welcome-view-title { margin: 0; font-family: var(--font-name); font-size: 24px; }
.welcome-view-lead { margin: 0; color: var(--color-text-muted); }
.welcome-view-form, .welcome-view-step { display: flex; flex-direction: column; gap: var(--space-3); }
.welcome-view-step-title {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  margin: 0;
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--color-text);
  font-family: var(--font-name);
  font-size: var(--text-md);
}
.welcome-view-ok { min-width: 0; color: var(--color-ok); overflow-wrap: anywhere; }
.welcome-view-note { color: var(--color-text-muted); font-weight: 400; }
.welcome-view-replace { align-self: flex-start; }
.welcome-view-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
.welcome-view-next { min-height: 44px; align-self: flex-end; }
.welcome-view-error { margin: 0; color: var(--color-important); }
@media (max-width: 760px) { .welcome-view { padding-top: var(--space-6); } }
</style>
