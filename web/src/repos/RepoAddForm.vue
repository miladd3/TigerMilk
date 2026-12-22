<script setup lang="ts">
import { ref } from 'vue'
import BaseButton from '@/shared/BaseButton.vue'

defineProps<{ cancellable?: boolean }>()
const emit = defineEmits<{ add: [path: string]; cancel: [] }>()
const path = ref('')
defineExpose({ reset: () => (path.value = '') })
</script>

<template>
  <form class="repo-add-form" @submit.prevent="path.trim() && emit('add', path.trim())">
    <label class="repo-add-form-field">
      <span>Repository path</span>
      <input v-model="path" class="repo-add-form-input" placeholder="/home/you/code/project" required />
    </label>
    <div class="repo-add-form-actions">
      <BaseButton v-if="cancellable" @click="emit('cancel')">Cancel</BaseButton>
      <BaseButton type="submit" variant="primary">Add repository</BaseButton>
    </div>
  </form>
</template>

<style scoped>
.repo-add-form { display: flex; flex-direction: column; gap: var(--space-3); }
.repo-add-form-field { display: flex; flex-direction: column; gap: 4px; font-size: var(--text-sm); font-weight: 500; }
.repo-add-form-input {
  min-height: 36px;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  font-family: var(--font-name);
  &:focus { outline: none; border-color: var(--color-select); box-shadow: inset 0 0 0 1px var(--color-select); }
}
.repo-add-form-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
</style>
