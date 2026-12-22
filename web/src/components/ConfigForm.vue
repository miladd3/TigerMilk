<script setup lang="ts">
// factory.yaml as a form (SPEC §7). Emits a new FactoryConfig object on every change.
import { computed, useId, type WritableComputedRef } from 'vue'
import RuleListEditor from './RuleListEditor.vue'
import StringListEditor from './StringListEditor.vue'
import type { FactoryConfig, ProviderName } from '@shared/types'

const config = defineModel<FactoryConfig>({ required: true })

type Section = Exclude<keyof FactoryConfig, 'version'>

/** A v-model-able field that writes a copied section back to the model. */
function field<S extends Section, K extends keyof FactoryConfig[S]>(s: S, k: K): WritableComputedRef<FactoryConfig[S][K]> {
  return computed({
    get: () => config.value[s][k],
    set: (v) => {
      config.value = { ...config.value, [s]: { ...config.value[s], [k]: v } }
    },
  })
}

const agentDefault = field('agents', 'default')
const agentSpec = field('agents', 'spec')
const agentImplement = field('agents', 'implement')
const agentReview = field('agents', 'review')

const specFormat = field('spec', 'format')

const maxParallel = field('limits', 'max_parallel_runs')
const reserve = field('limits', 'reserve_for_review')
const onLimit = field('limits', 'on_limit')
const apiCap = field('limits', 'api_key_monthly_cap')
const maxRetries = field('limits', 'max_retries')

const rules = field('importance', 'rules')
const importanceDefault = field('importance', 'default')
const aiFlags = field('importance', 'ai_flags')

const specApproval = field('gates', 'spec_approval')
const codeReview = field('gates', 'code_review')

const commands = field('verify', 'commands')

const gitHost = field('git', 'host')
const branchPrefix = field('git', 'branch_prefix')

const AGENTS: { id: ProviderName; label: string }[] = [
  { id: 'claude', label: 'claude' },
  { id: 'codex', label: 'codex' },
]

const AGENT_FIELDS = [
  { label: 'Default agent', model: agentDefault },
  { label: 'Spec agent', model: agentSpec },
  { label: 'Implement agent', model: agentImplement },
  { label: 'Review agent', model: agentReview },
]

const ON_LIMIT: Record<FactoryConfig['limits']['on_limit'], { label: string; help: string }> = {
  wait: { label: 'Wait', help: 'Pause the run and resume it when the plan limit resets.' },
  switch_agent: { label: 'Switch agent', help: 'Send waiting stages to the other agent, if it is logged in.' },
  api_key: { label: 'Use API key', help: 'Continue on the API key up to the monthly cap, then wait.' },
}

const CODE_REVIEW: { id: FactoryConfig['gates']['code_review']; label: string }[] = [
  { id: 'all', label: 'Every changed file' },
  { id: 'important_only', label: 'Important files only' },
  { id: 'off', label: 'Off' },
]

const id = useId()
const onLimitHelpId = `${id}-on-limit-help`
</script>

<template>
  <div class="config-form">
    <fieldset class="config-form-group">
      <legend class="config-form-legend">Agents</legend>
      <div class="config-form-grid">
        <label v-for="a in AGENT_FIELDS" :key="a.label" class="config-form-field">
          <span class="config-form-label">{{ a.label }}</span>
          <select v-model="a.model.value" class="config-form-input config-form-input--name">
            <option v-for="p in AGENTS" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
        </label>
      </div>
    </fieldset>

    <fieldset class="config-form-group">
      <legend class="config-form-legend">Spec</legend>
      <div class="config-form-grid">
        <label class="config-form-field">
          <span class="config-form-label">Spec page format</span>
          <select v-model="specFormat" class="config-form-input">
            <option value="html">HTML</option>
            <option value="md">Markdown</option>
          </select>
        </label>
      </div>
      <p class="config-form-help">HTML pages can hold drawn diagrams. Markdown is plainer and uses less of your plan. The goal, checklist and files are the same in both.</p>
    </fieldset>

    <fieldset class="config-form-group">
      <legend class="config-form-legend">Limits</legend>
      <div class="config-form-grid">
        <label class="config-form-field">
          <span class="config-form-label">Max parallel runs</span>
          <input v-model.number="maxParallel" class="config-form-input" type="number" min="1" max="16" step="1" inputmode="numeric" />
        </label>
        <label class="config-form-field">
          <span class="config-form-label">Reserve for review</span>
          <span class="config-form-suffixed">
            <input v-model.number="reserve" class="config-form-input" type="number" min="0" max="100" step="1" inputmode="numeric" />
            <span class="config-form-suffix">%</span>
          </span>
        </label>
        <label class="config-form-field">
          <span class="config-form-label">Max retries</span>
          <input v-model.number="maxRetries" class="config-form-input" type="number" min="0" max="20" step="1" inputmode="numeric" />
        </label>
      </div>
      <p class="config-form-help">Background runs stop at the reserve, so Ask and explanations still work. Limit pauses don't count as retries.</p>
      <div class="config-form-grid">
        <label class="config-form-field">
          <span class="config-form-label">On limit</span>
          <select v-model="onLimit" class="config-form-input" :aria-describedby="onLimitHelpId">
            <option v-for="(o, key) in ON_LIMIT" :key="key" :value="key">{{ o.label }}</option>
          </select>
        </label>
        <label class="config-form-field">
          <span class="config-form-label">API key monthly cap</span>
          <span class="config-form-suffixed">
            <span class="config-form-suffix">$</span>
            <input v-model.number="apiCap" class="config-form-input" type="number" min="0" step="1" inputmode="decimal" />
            <span class="config-form-suffix">USD</span>
          </span>
        </label>
      </div>
      <p :id="onLimitHelpId" class="config-form-help">{{ ON_LIMIT[onLimit]?.help }}</p>
    </fieldset>

    <fieldset class="config-form-group">
      <legend class="config-form-legend">Importance</legend>
      <p class="config-form-help">Rules are checked from the top. The first rule whose path matches a file decides its class.</p>
      <RuleListEditor v-model="rules" />
      <div class="config-form-grid">
        <label class="config-form-field">
          <span class="config-form-label">Everything else</span>
          <select v-model="importanceDefault" class="config-form-input">
            <option value="important">Important</option>
            <option value="boring">Boring</option>
          </select>
        </label>
      </div>
      <label class="config-form-check">
        <input v-model="aiFlags" class="config-form-checkbox" type="checkbox" />
        <span>Let AI flag boring files as important</span>
      </label>
    </fieldset>

    <fieldset class="config-form-group">
      <legend class="config-form-legend">Gates</legend>
      <label class="config-form-check">
        <input v-model="specApproval" class="config-form-checkbox" type="checkbox" />
        <span>Spec approval</span>
      </label>
      <p class="config-form-help">A human approves the spec before any code is written.</p>
      <div class="config-form-grid">
        <label class="config-form-field">
          <span class="config-form-label">Code review</span>
          <select v-model="codeReview" class="config-form-input">
            <option v-for="c in CODE_REVIEW" :key="c.id" :value="c.id">{{ c.label }}</option>
          </select>
        </label>
        <div class="config-form-field">
          <span class="config-form-label">Merge</span>
          <span class="config-form-fixed">Human</span>
        </div>
      </div>
    </fieldset>

    <fieldset class="config-form-group">
      <legend class="config-form-legend">Verify commands</legend>
      <p class="config-form-help">Run in the task's worktree after the agent finishes. All must pass.</p>
      <StringListEditor v-model="commands" item-label="Command" add-label="Add command" placeholder="pnpm test" />
    </fieldset>

    <fieldset class="config-form-group">
      <legend class="config-form-legend">Git</legend>
      <div class="config-form-grid">
        <label class="config-form-field">
          <span class="config-form-label">Git host</span>
          <select v-model="gitHost" class="config-form-input">
            <option value="github">GitHub</option>
            <option value="none">None (local only)</option>
          </select>
        </label>
        <label class="config-form-field">
          <span class="config-form-label">Branch prefix</span>
          <input v-model="branchPrefix" class="config-form-input config-form-input--name" spellcheck="false" autocomplete="off" />
        </label>
      </div>
    </fieldset>
  </div>
</template>

<style scoped>
.config-form { display: flex; flex-direction: column; gap: var(--space-4); }
.config-form-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  margin: 0;
  padding: var(--space-3) var(--space-4) var(--space-4);
  border: 1px solid var(--color-border);
}
.config-form-legend { padding: 0 var(--space-1); font-weight: 700; font-size: var(--text-md); }
.config-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(180px, 100%), 1fr));
  gap: var(--space-3);
}
.config-form-field { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
.config-form-label { font-size: var(--text-sm); font-weight: 500; }
.config-form-input {
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  font-size: var(--text-sm);
}
.config-form-input--name { font-family: var(--font-name); }
.config-form-suffixed { display: flex; align-items: center; gap: var(--space-2); }
.config-form-suffix { color: var(--color-text-muted); font-size: var(--text-sm); }
.config-form-fixed {
  display: flex;
  align-items: center;
  min-height: 36px;
  font-size: var(--text-sm);
}
.config-form-help { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }
.config-form-check {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 36px;
  font-size: var(--text-sm);
  cursor: pointer;
}
.config-form-checkbox { width: 18px; height: 18px; margin: 0; accent-color: var(--color-select); }
</style>
