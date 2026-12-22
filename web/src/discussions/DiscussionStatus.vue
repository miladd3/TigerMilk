<script setup lang="ts">
import ModelPicker from './ModelPicker.vue'
import { count } from '@/shared/format'
import type { DiscussionDetail } from '@shared/types'

/** The line under the message box: which model answers next, and what the discussion used so far. */
defineProps<{ discussion: DiscussionDetail }>()
const emit = defineEmits<{ pick: [model: string, effort: string] }>()
</script>

<template>
  <div class="discussion-status">
    <ModelPicker
      v-if="discussion.agent === 'claude'"
      :model="discussion.model ?? ''"
      :effort="discussion.effort ?? ''"
      @update:model="emit('pick', $event, discussion.effort ?? '')"
      @update:effort="emit('pick', discussion.model ?? '', $event)"
    />
    <span v-if="discussion.used" class="discussion-status-used">
      <span v-if="discussion.used.context !== undefined">{{ Math.round(discussion.used.context) }}% context</span>
      <span>{{ count(discussion.used.tokens) }} tokens</span>
      <span v-if="discussion.used.costUsd" title="Claude's own estimate at API prices. A plan is not charged per message.">≈ ${{ discussion.used.costUsd.toFixed(2) }}</span>
    </span>
  </div>
</template>

<style scoped>
.discussion-status { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-1) var(--space-3); }
.discussion-status-used { display: flex; gap: var(--space-3); color: var(--color-text-muted); font-family: var(--font-code); font-size: var(--text-xs); }
</style>
