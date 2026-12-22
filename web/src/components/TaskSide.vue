<script setup lang="ts">
import { computed } from 'vue'
import type { TaskChange, TaskDetail } from '@shared/types'

/** Next to the thread: the files changed so far (with their class and locks), preview, totals. */
const props = defineProps<{ task: TaskDetail; changes: TaskChange[]; busy?: boolean }>()
const emit = defineEmits<{ unlock: [path: string] }>()

const locks = computed(() => (props.task.spec?.touchMap ?? []).filter((t) => t.locked).map((t) => t.path))
const tokens = computed(() => props.task.runs.reduce((n, r) => n + (r.tokens ?? 0), 0))
const STATUS: Record<TaskChange['status'], string> = { added: 'A', modified: 'M', deleted: 'D' }
</script>

<template>
  <aside class="task-side" aria-label="About this task">
    <section class="task-side-block">
      <h2 class="task-side-title">Changed files <span v-if="changes.length" class="task-side-count">{{ changes.length }}</span></h2>
      <p v-if="task.state === 'done' && !changes.length" class="task-side-empty">Merged into {{ task.base }}.</p>
      <p v-else-if="!changes.length" class="task-side-empty">No changes yet.</p>
      <ul v-else class="task-side-files">
        <li v-for="c in changes" :key="c.path" class="task-side-file" :class="{ 'task-side-file--locked': c.locked }">
          <span class="task-side-status" :title="c.status">{{ STATUS[c.status] }}</span>
          <span class="task-side-dot" :class="`task-side-dot--${c.class}`" :title="c.class" />
          <code class="task-side-path">{{ c.path }}</code>
          <span class="task-side-diff"><span class="task-side-add">+{{ c.additions }}</span> <span class="task-side-del">−{{ c.deletions }}</span></span>
        </li>
      </ul>
    </section>

    <section v-if="locks.length" class="task-side-block">
      <h2 class="task-side-title">Locked</h2>
      <ul class="task-side-files">
        <li v-for="p in locks" :key="p" class="task-side-file task-side-file--locked">
          <code class="task-side-path">🔒 {{ p }}</code>
          <button
            v-if="task.state !== 'done'"
            class="task-side-unlock"
            type="button"
            :disabled="busy"
            @click="emit('unlock', p)"
          >Unlock</button>
        </li>
      </ul>
    </section>

    <section class="task-side-block">
      <h2 class="task-side-title">Try it</h2>
      <RouterLink
        v-if="task.previewable && task.branch && task.state !== 'done'"
        class="task-side-link"
        :to="`/tasks/${task.id}/preview`"
      >Open preview</RouterLink>
      <p v-else-if="!task.previewable" class="task-side-empty">
        Set <code>preview.command</code> in
        <RouterLink :to="`/repos/${task.repo.id}/settings`">settings</RouterLink> to run this branch here.
      </p>
      <p v-else class="task-side-empty">{{ task.state === 'done' ? 'Merged: try it on the base branch.' : 'Available once the build starts.' }}</p>
    </section>

    <section class="task-side-block task-side-facts">
      <span v-if="task.branch">Branch <code class="task-side-path">{{ task.branch }}</code></span>
      <span>Base <code class="task-side-path">{{ task.base }}</code></span>
      <span v-if="tokens">{{ tokens.toLocaleString() }} tokens</span>
      <RouterLink v-if="task.discussionId" :to="`/discussions/${task.discussionId}`">From a discussion</RouterLink>
      <RouterLink v-if="task.parentId" :to="`/tasks/${task.parentId}`">Follow-up to #{{ task.parentId }}</RouterLink>
    </section>
  </aside>
</template>

<style scoped>
.task-side { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
.task-side-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  min-width: 0;
}
.task-side-title { margin: 0; font-size: var(--text-sm); font-weight: 700; display: flex; align-items: center; gap: var(--space-2); }
.task-side-count { padding: 0 5px; background: var(--color-text); color: var(--color-bg); font-size: var(--text-xs); }
.task-side-empty { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.task-side-files { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
.task-side-file { display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-xs); min-width: 0; min-height: 22px; }
.task-side-file--locked { color: var(--color-text); }
.task-side-status { width: 12px; flex: none; font-family: var(--font-code); color: var(--color-text-muted); }
.task-side-dot { width: 7px; height: 7px; flex: none; background: var(--color-boring); }
.task-side-dot--important { background: var(--color-important); }
.task-side-path { flex: 1; font-family: var(--font-name); font-size: var(--text-xs); overflow-wrap: anywhere; min-width: 0; }
.task-side-facts .task-side-path { flex: none; }
.task-side-diff { margin-left: auto; flex: none; font-family: var(--font-code); }
.task-side-add { color: var(--color-ok); }
.task-side-del { color: var(--color-important); }
.task-side-unlock {
  margin-left: auto;
  flex: none;
  min-height: 26px;
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: var(--text-xs);
  cursor: pointer;
  &:hover:not(:disabled) { border-color: var(--color-text); }
}
.task-side-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 34px;
  border: 1px solid var(--color-text);
  color: var(--color-text);
  font-weight: 700;
  text-decoration: none;
  &:hover { background: var(--color-select-soft); }
}
.task-side-facts { gap: var(--space-1); font-size: var(--text-xs); color: var(--color-text-muted); & a { color: var(--color-text); } }

@media (max-width: 760px) {
  .task-side-unlock, .task-side-link { min-height: 36px; }
}
</style>
