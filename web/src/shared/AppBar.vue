<script setup lang="ts">
import { ref } from 'vue'
import UsageMeter from './UsageMeter.vue'
import UpdateButton from '@/update/UpdateButton.vue'
import { useUsage } from './useUsage'
import { enableNotifications, notificationsEnabled, notificationsSupported } from './notify'

defineProps<{ settingsTo?: string }>()

const { usage } = useUsage()
const notifyOn = ref(notificationsEnabled())
async function toggleNotify() {
  notifyOn.value = await enableNotifications()
}
</script>

<template>
  <header class="app-bar">
    <RouterLink to="/" class="app-bar-logo" aria-label="TigerMilk home">T</RouterLink>
    <nav class="app-bar-nav">
      <RouterLink to="/" class="app-bar-link" exact-active-class="app-bar-link--active">Home</RouterLink>
      <RouterLink to="/board" class="app-bar-link" active-class="app-bar-link--active">Board</RouterLink>
      <RouterLink to="/discussions" class="app-bar-link" active-class="app-bar-link--active">Discussions</RouterLink>
      <RouterLink to="/review/new" class="app-bar-link" active-class="app-bar-link--active">Review</RouterLink>
      <RouterLink v-if="settingsTo" :to="settingsTo" class="app-bar-link" active-class="app-bar-link--active">Settings</RouterLink>
    </nav>
    <div class="app-bar-side">
      <UsageMeter v-if="usage" class="app-bar-usage" :usage="usage" />
      <UpdateButton />
      <button
        v-if="notificationsSupported() && !notifyOn"
        class="app-bar-notify"
        type="button"
        @click="toggleNotify"
      >Notify me</button>
    </div>
  </header>
</template>

<style scoped>
.app-bar {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}
.app-bar-logo {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  background: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 800;
  text-decoration: none;
  flex: none;
}
.app-bar-nav { display: flex; gap: 2px; }
.app-bar-link {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 var(--space-3);
  color: var(--color-text);
  font-family: var(--font-name);
  font-size: var(--text-sm);
  text-decoration: none;
  &:hover { background: var(--color-select-soft); }
}
.app-bar-link--active, .app-bar-link--active:hover { background: var(--color-select); color: var(--color-select-text); }
.app-bar-side { margin-left: auto; display: flex; align-items: center; gap: var(--space-3); min-width: 0; }
.app-bar-notify {
  min-height: 32px;
  white-space: nowrap;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border);
  background: none;
  font-size: var(--text-sm);
  cursor: pointer;
  &:hover { border-color: var(--color-text); }
}

@media (max-width: 760px) {
  .app-bar { flex-wrap: wrap; gap: var(--space-2) var(--space-3); padding: var(--space-2) var(--space-3); }
  .app-bar-side { margin-left: 0; flex-basis: 100%; justify-content: space-between; }
  .app-bar-usage { overflow-x: auto; }
}
/* Five links fill a phone's width: Home does what the logo does. */
@media (max-width: 480px) {
  .app-bar-logo { display: none; }
  .app-bar-nav { flex: 1; justify-content: space-between; }
  .app-bar-link { padding: 0 6px; }
}
@media (max-width: 760px), (pointer: coarse) {
  .app-bar-logo { width: 36px; height: 36px; }
  .app-bar-link { min-height: 36px; }
  .app-bar-notify { min-height: 36px; }
}
</style>
