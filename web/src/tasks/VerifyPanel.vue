<script setup lang="ts">
import { ago } from '@/shared/format'
import type { VerifyReport } from '@shared/types'

defineProps<{ report: VerifyReport }>()
</script>

<template>
  <section class="verify-panel" aria-labelledby="verify-panel-title">
    <header class="verify-panel-header">
      <h2 id="verify-panel-title" class="verify-panel-title">Checks</h2>
      <span class="verify-panel-result" :class="report.ok ? 'verify-panel-result--ok' : 'verify-panel-result--fail'">
        {{ report.ok ? 'All passed' : 'Failed' }}
      </span>
      <span class="verify-panel-time">{{ ago(report.at) }}</span>
    </header>

    <ul v-if="report.commands.length" class="verify-panel-commands">
      <li v-for="(c, i) in report.commands" :key="i" class="verify-panel-command">
        <div class="verify-panel-command-line">
          <span
            class="verify-panel-mark"
            :class="c.ok ? 'verify-panel-mark--ok' : 'verify-panel-mark--fail'"
            :aria-label="c.ok ? 'passed' : 'failed'"
          >{{ c.ok ? '✓' : '✗' }}</span>
          <code class="verify-panel-command-text">{{ c.command }}</code>
          <span class="verify-panel-exit">exit {{ c.exitCode }}</span>
        </div>
        <details v-if="c.output" class="verify-panel-details">
          <summary class="verify-panel-summary">Output</summary>
          <pre class="verify-panel-output">{{ c.output }}</pre>
        </details>
      </li>
    </ul>
    <p v-else class="verify-panel-empty">No check commands are set for this repo.</p>

    <div v-if="report.ai" class="verify-panel-ai">
      <h3 class="verify-panel-subtitle">
        AI review
        <span class="verify-panel-provider">{{ report.ai.provider }}</span>
        <span class="verify-panel-result" :class="report.ai.pass ? 'verify-panel-result--ok' : 'verify-panel-result--fail'">
          {{ report.ai.pass ? 'Passed' : 'Failed' }}
        </span>
      </h3>
      <p v-if="report.ai.summary" class="verify-panel-ai-summary">{{ report.ai.summary }}</p>
      <ul v-if="report.ai.issues.length" class="verify-panel-issues">
        <li v-for="(issue, i) in report.ai.issues" :key="i" class="verify-panel-issue">
          <code class="verify-panel-issue-where">{{ issue.file }}{{ issue.line ? `:${issue.line}` : '' }}</code>
          <span
            class="verify-panel-severity"
            :class="`verify-panel-severity--${issue.severity}`"
          >{{ issue.severity === 'blocker' ? 'Blocker' : 'Minor' }}</span>
          <span class="verify-panel-issue-text">{{ issue.text }}</span>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.verify-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  min-width: 0;
}
.verify-panel-header { display: flex; align-items: baseline; gap: var(--space-3); flex-wrap: wrap; }
.verify-panel-title { margin: 0; font-size: var(--text-lg); }
.verify-panel-time { font-size: var(--text-sm); color: var(--color-text-muted); }
.verify-panel-result { font-size: var(--text-sm); font-weight: 700; }
.verify-panel-result--ok { color: var(--color-ok); }
.verify-panel-result--fail { color: var(--color-important); }
.verify-panel-commands {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--color-border);
}
.verify-panel-command {
  display: flex;
  flex-direction: column;
  min-width: 0;
  & + & { border-top: 1px solid var(--color-border); }
}
.verify-panel-command-line {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  min-width: 0;
}
.verify-panel-mark { font-weight: 800; flex: none; }
.verify-panel-mark--ok { color: var(--color-ok); }
.verify-panel-mark--fail { color: var(--color-important); }
.verify-panel-command-text {
  font-family: var(--font-name);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
  min-width: 0;
}
.verify-panel-exit {
  margin-left: auto;
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.verify-panel-details { border-top: 1px solid var(--color-border); min-width: 0; }
.verify-panel-summary {
  display: flex;
  align-items: center;
  min-height: 36px;
  padding: 0 var(--space-3);
  font-size: var(--text-sm);
  cursor: pointer;
  &:hover { background: var(--color-select-soft); }
}
.verify-panel-output {
  margin: 0;
  max-height: 320px;
  overflow: auto;
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-2);
  font-size: var(--text-xs);
  line-height: 1.5;
}
.verify-panel-empty { margin: 0; color: var(--color-text-muted); }
.verify-panel-ai { display: flex; flex-direction: column; gap: var(--space-2); }
.verify-panel-subtitle {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  flex-wrap: wrap;
  font-size: var(--text-md);
}
.verify-panel-provider { font-family: var(--font-name); font-size: var(--text-sm); font-weight: 400; }
.verify-panel-ai-summary { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.verify-panel-issues {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--color-border);
}
.verify-panel-issue {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-1) var(--space-2);
  padding: var(--space-2) var(--space-3);
  & + & { border-top: 1px solid var(--color-border); }
}
.verify-panel-issue-where { font-family: var(--font-name); font-size: var(--text-sm); overflow-wrap: anywhere; }
.verify-panel-severity { font-size: var(--text-xs); font-weight: 700; padding: 0 var(--space-1); border: 1px solid currentColor; }
.verify-panel-severity--blocker { color: var(--color-important); }
.verify-panel-severity--minor { color: var(--color-text-muted); }
.verify-panel-issue-text { flex-basis: 100%; overflow-wrap: anywhere; }

@media (max-width: 760px) {
  .verify-panel { padding: var(--space-3); }
}
</style>
