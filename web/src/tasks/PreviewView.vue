<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppBar from '@/shared/AppBar.vue'
import { getJson } from '@/shared/http'
import { usePreview, previewUrl } from './usePreview'
import type { PreviewState, PreviewTarget, TaskDetail } from '@shared/types'

/** Try the change: the task's branch running, next to the base branch if asked. */
const route = useRoute()
const taskId = computed(() => Number(route.params.id))
const task = ref<TaskDetail | null>(null)
const loadError = ref<string | null>(null)
const { states, error, busy, start, stop, load } = usePreview(() => taskId.value)

const device = ref<'desktop' | 'phone'>('desktop')
const compare = ref(false)
/** Bumped to reload a frame without restarting the server. */
const reloads = ref<Record<PreviewTarget, number>>({ task: 0, base: 0 })

async function loadTask() {
  try {
    task.value = await getJson<TaskDetail>(`/tasks/${taskId.value}`)
    loadError.value = null
  } catch (e) {
    loadError.value = (e as Error).message
  }
}

const stateOf = (t: PreviewTarget): PreviewState | undefined => states.value.find((s) => s.target === t)
const shown = computed<PreviewTarget[]>(() => (compare.value ? ['base', 'task'] : ['task']))

/** Start what is shown and not running yet (once per page view per target, so a failure stays visible). */
const tried = new Set<PreviewTarget>()
function ensure() {
  if (!task.value?.previewable || !states.value.length) return
  for (const t of shown.value) {
    const s = stateOf(t)
    if (s?.status === 'stopped' && !tried.has(t)) {
      tried.add(t)
      void start(t)
    }
  }
}
watch([states, compare, task], ensure)
onMounted(async () => {
  await Promise.all([loadTask(), load()])
  ensure()
})

function restart(t: PreviewTarget) {
  void start(t)
}
const STATUS: Record<PreviewState['status'], string> = { starting: 'Starting…', running: 'Running', failed: 'Failed', stopped: 'Stopped' }
const LABEL: Record<PreviewTarget, string> = { task: 'This task', base: 'Base branch' }
</script>

<template>
  <div class="preview-view">
    <AppBar :settings-to="task ? `/repos/${task.repo.id}/settings` : undefined" />
    <main class="preview-view-main">
      <header class="preview-view-head">
        <RouterLink class="preview-view-back" :to="`/tasks/${taskId}`">← #{{ taskId }}</RouterLink>
        <h1 class="preview-view-title">Preview<span v-if="task" class="preview-view-task">{{ task.title }}</span></h1>
      </header>

      <p v-if="loadError" class="preview-view-error" role="alert">Could not load task #{{ taskId }}: {{ loadError }}</p>
      <section v-else-if="task && !task.previewable" class="preview-view-empty">
        <h2 class="preview-view-empty-title">No preview command for {{ task.repo.name }}</h2>
        <p class="preview-view-empty-text">
          Tell Tigermilk how to run the app: set <code>preview.command</code> (for example <code>npm run dev -- --port $PORT</code>)
          in <RouterLink :to="`/repos/${task.repo.id}/settings`">the repo settings</RouterLink>. The command must listen on <code>$PORT</code>.
        </p>
      </section>

      <template v-else-if="task">
        <div class="preview-view-tools" role="toolbar" aria-label="Preview options">
          <div class="preview-view-seg" role="radiogroup" aria-label="Screen size">
            <button
              v-for="d in (['desktop', 'phone'] as const)"
              :key="d"
              type="button"
              role="radio"
              class="preview-view-seg-button"
              :class="{ 'preview-view-seg-button--on': device === d }"
              :aria-checked="device === d"
              @click="device = d"
            >{{ d === 'desktop' ? 'Desktop' : 'Phone' }}</button>
          </div>
          <label class="preview-view-compare">
            <input v-model="compare" type="checkbox"> Compare with {{ task.base }}
          </label>
        </div>
        <p v-if="error" class="preview-view-error" role="alert">{{ error }}</p>

        <div class="preview-view-frames" :class="{ 'preview-view-frames--two': compare }">
          <section v-for="t in shown" :key="t" class="preview-view-pane" :aria-label="LABEL[t]">
            <div class="preview-view-bar">
              <span class="preview-view-label">{{ LABEL[t] }}<code v-if="t === 'base' && stateOf(t)?.sha" class="preview-view-sha">{{ stateOf(t)!.sha!.slice(0, 7) }}</code></span>
              <span class="preview-view-status" :class="`preview-view-status--${stateOf(t)?.status ?? 'stopped'}`">{{ STATUS[stateOf(t)?.status ?? 'stopped'] }}</span>
              <span class="preview-view-actions">
                <button v-if="stateOf(t)?.status === 'running'" class="preview-view-action" type="button" @click="reloads[t]++">Reload</button>
                <button class="preview-view-action" type="button" :disabled="busy === t" @click="restart(t)">{{ stateOf(t)?.status === 'stopped' ? 'Start' : 'Restart' }}</button>
                <button v-if="stateOf(t)?.status === 'running' || stateOf(t)?.status === 'starting'" class="preview-view-action" type="button" :disabled="busy === t" @click="stop(t)">Stop</button>
                <a v-if="stateOf(t) && previewUrl(stateOf(t)!)" class="preview-view-action" :href="previewUrl(stateOf(t)!)!" target="_blank" rel="noopener">Open ↗</a>
              </span>
            </div>
            <div class="preview-view-stage" :class="`preview-view-stage--${device}`">
              <iframe
                v-if="stateOf(t) && previewUrl(stateOf(t)!)"
                :key="reloads[t]"
                class="preview-view-frame"
                :src="previewUrl(stateOf(t)!)!"
                :title="`${LABEL[t]} preview`"
              />
              <div v-else class="preview-view-wait">
                <template v-if="stateOf(t)?.status === 'failed'">
                  <p class="preview-view-error">{{ stateOf(t)!.error }}</p>
                  <pre v-if="stateOf(t)!.output" class="preview-view-output">{{ stateOf(t)!.output }}</pre>
                </template>
                <template v-else-if="stateOf(t)?.status === 'starting'">
                  <p class="preview-view-wait-text">Starting the app…</p>
                  <pre v-if="stateOf(t)!.output" class="preview-view-output">{{ stateOf(t)!.output }}</pre>
                </template>
                <p v-else class="preview-view-wait-text">Not running.</p>
              </div>
            </div>
          </section>
        </div>
      </template>
    </main>
  </div>
</template>

<style scoped>
.preview-view { min-height: 100%; display: flex; flex-direction: column; background: var(--color-bg); }
.preview-view-main { flex: 1; display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-4); min-width: 0; }
.preview-view-head { display: flex; align-items: baseline; gap: var(--space-3); flex-wrap: wrap; min-width: 0; }
.preview-view-back { color: var(--color-text-muted); font-family: var(--font-name); text-decoration: none; &:hover { color: var(--color-text); } }
.preview-view-title { margin: 0; font-size: var(--text-lg); display: flex; gap: var(--space-2); align-items: baseline; flex-wrap: wrap; min-width: 0; }
.preview-view-task { font-weight: 400; color: var(--color-text-muted); font-size: var(--text-md); overflow-wrap: anywhere; }
.preview-view-tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-4); }
.preview-view-seg { display: flex; }
.preview-view-seg-button {
  min-height: 32px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-weight: 600;
  cursor: pointer;
  & + & { border-left: none; }
}
.preview-view-seg-button--on { background: var(--color-select); border-color: var(--color-select); color: var(--color-select-text); }
.preview-view-compare { display: inline-flex; align-items: center; gap: var(--space-2); min-height: 32px; font-size: var(--text-sm); }
.preview-view-error { margin: 0; color: var(--color-important); white-space: pre-wrap; overflow-wrap: anywhere; }
.preview-view-empty { padding: var(--space-4); border: 1px solid var(--color-border); background: var(--color-surface); }
.preview-view-empty-title { margin: 0 0 var(--space-2); font-size: var(--text-lg); }
.preview-view-empty-text { margin: 0; & code { font-family: var(--font-code); } }

.preview-view-frames { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); min-height: 0; }
.preview-view-frames--two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.preview-view-pane { display: flex; flex-direction: column; border: 1px solid var(--color-text); background: var(--color-surface); min-width: 0; min-height: 70vh; }
.preview-view-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-3);
  padding: var(--space-1) var(--space-2);
  border-bottom: 1px solid var(--color-border);
  font-size: var(--text-sm);
}
.preview-view-label { font-weight: 700; display: inline-flex; gap: var(--space-2); align-items: baseline; }
.preview-view-sha { font-family: var(--font-code); font-weight: 400; color: var(--color-text-muted); font-size: var(--text-xs); }
.preview-view-status { font-size: var(--text-xs); color: var(--color-text-muted); }
.preview-view-status--running { color: var(--color-ok); font-weight: 700; }
.preview-view-status--starting { color: var(--color-select); font-weight: 700; }
.preview-view-status--failed { color: var(--color-important); font-weight: 700; }
.preview-view-actions { margin-left: auto; display: flex; gap: var(--space-1); }
.preview-view-action {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-xs);
  text-decoration: none;
  cursor: pointer;
  &:hover:not(:disabled) { border-color: var(--color-text); }
}
.preview-view-stage { flex: 1; display: flex; justify-content: center; background: var(--color-surface-2); min-height: 0; }
.preview-view-frame { flex: 1; width: 100%; border: none; background: var(--color-surface); }
.preview-view-stage--phone { padding: var(--space-3) 0; }
.preview-view-stage--phone .preview-view-frame { flex: none; width: 390px; max-width: 100%; height: 844px; max-height: 100%; border: 1px solid var(--color-text); }
.preview-view-wait { flex: 1; display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-4); min-width: 0; }
.preview-view-wait-text { margin: 0; color: var(--color-text-muted); }
.preview-view-output {
  margin: 0;
  padding: var(--space-2);
  max-height: 50vh;
  overflow: auto;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  font-family: var(--font-code);
  font-size: var(--text-xs);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@media (max-width: 760px) {
  .preview-view-main { padding: var(--space-3); }
  .preview-view-frames--two { grid-template-columns: minmax(0, 1fr); }
  .preview-view-seg-button, .preview-view-compare, .preview-view-action { min-height: 36px; }
  .preview-view-pane { min-height: 60vh; }
  .preview-view-tools .preview-view-seg { display: none; }
}
</style>
