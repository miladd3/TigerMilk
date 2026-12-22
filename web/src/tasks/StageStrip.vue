<script setup lang="ts">
import type { StageItem } from './useTask'

defineProps<{ stages: StageItem[] }>()

function note(s: StageItem): string {
  if (s.status === 'failed') return 'Failed'
  if (s.status === 'current') return s.needsYou ? 'Needs you' : 'AI working'
  if (s.status === 'done') return 'Done'
  return ''
}
</script>

<template>
  <ol class="stage-strip" aria-label="Pipeline stages">
    <li
      v-for="s in stages"
      :key="s.id"
      class="stage-strip-stage"
      :class="[`stage-strip-stage--${s.status}`, { 'stage-strip-stage--needs-you': s.needsYou }]"
      :aria-current="s.status === 'current' ? 'step' : undefined"
    >
      <span class="stage-strip-label">
        <span v-if="s.status === 'done'" class="stage-strip-mark" aria-hidden="true">✓</span>
        <span v-else-if="s.status === 'failed'" class="stage-strip-mark" aria-hidden="true">✗</span>
        {{ s.label }}
      </span>
      <span class="stage-strip-note">{{ note(s) }}</span>
    </li>
  </ol>
</template>

<style scoped>
.stage-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  padding: 0;
  list-style: none;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}
.stage-strip-stage {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  min-height: 48px;
  padding: var(--space-2) var(--space-3);
  min-width: 0;

  & + & { border-left: 1px solid var(--color-border); }
}
.stage-strip-label {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  font-weight: 600;
  font-size: var(--text-md);
}
.stage-strip-note {
  min-height: 1.2em;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.stage-strip-stage--done .stage-strip-mark { color: var(--color-ok); }
.stage-strip-stage--waiting { color: var(--color-text-muted); }
.stage-strip-stage--current {
  background: var(--color-select);
  color: var(--color-select-text);
  .stage-strip-note { color: var(--color-select-text); }
}
.stage-strip-stage--needs-you .stage-strip-note { font-weight: 700; }
.stage-strip-stage--failed {
  color: var(--color-important);
  background: var(--color-important-soft);
  .stage-strip-note { color: var(--color-important); font-weight: 700; }
}

@media (max-width: 760px) {
  .stage-strip-stage { padding: var(--space-2); }
  .stage-strip-label { font-size: var(--text-sm); }
}
</style>
