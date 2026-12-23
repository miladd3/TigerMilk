<script setup lang="ts">
import { computed } from 'vue'
import QuietSelect from '@/shared/QuietSelect.vue'
import { keepPick, type Pick } from './pick'
import type { AgentModels, ProviderName } from '@shared/types'

/** Which model answers, with its version, and how hard it thinks. An empty model or effort is the default. */
const props = defineProps<{ agents: AgentModels[] }>()
const pick = defineModel<Pick>({ required: true })

const current = computed(() => props.agents.find((a) => a.agent === pick.value.agent))
const modelOf = (a: AgentModels) => (a.agent === pick.value.agent && pick.value.model) || a.default
const model = computed(() => current.value?.models.find((m) => m.value === modelOf(current.value!)))
function set(p: Pick) {
  pick.value = p
  keepPick(p)
}
const chosen = computed({
  get: () => `${pick.value.agent} ${current.value ? modelOf(current.value) : ''}`,
  set: (v) => {
    const [agent, value] = v.split(' ') as [ProviderName, string]
    const efforts = props.agents.find((a) => a.agent === agent)?.models.find((m) => m.value === value)?.efforts
    set({ agent, model: value, effort: efforts?.includes(pick.value.effort) ? pick.value.effort : '' })
  },
})
const effort = computed({ get: () => pick.value.effort, set: (v) => set({ ...pick.value, effort: v }) })
</script>

<template>
  <span v-if="agents.length" class="model-picker">
    <QuietSelect v-model="chosen" label="Model">
      <optgroup v-for="a in agents" :key="a.agent" :label="a.agent">
        <option v-for="m in a.models" :key="m.value" :value="`${a.agent} ${m.value}`">{{ m.name }}</option>
      </optgroup>
    </QuietSelect>
    <QuietSelect v-if="model?.efforts.length" v-model="effort" label="Effort">
      <option value="">{{ model.value === current?.default && current.effort ? `${current.effort} (default)` : 'auto effort' }}</option>
      <option v-for="e in model.efforts" :key="e" :value="e">{{ e }}</option>
    </QuietSelect>
  </span>
</template>

<style scoped>
.model-picker { display: inline-flex; min-width: 0; }
</style>
