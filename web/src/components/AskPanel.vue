<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import BaseButton from './BaseButton.vue'
import { renderMarkdown } from '@/lib/markdown'
import type { AskTarget, AskThread, ReviewComment } from '@shared/types'
import { targetKey } from '@/composables/useAsk'
import type { FixTarget } from '@/composables/useComments'

const props = defineProps<{
  active: AskTarget | null
  /** The file being read, to offer asking about it. */
  openFile?: string
  thread?: AskThread
  threads: AskThread[]
  sending: boolean
  pendingQuestion: string | null
  /** Set when the pending question couldn't be sent. */
  sendError?: string | null
  /** Increments each time the user asks to focus the input. */
  focusRequest: number
  /** Asking for a fix: where it points. Shown instead of the Ask thread while set. */
  fix?: FixTarget | null
  comments?: ReviewComment[]
  fixSaving?: boolean
  fixError?: string | null
  /** The review belongs to a task, so fixes can go to its agent. */
  canSendFixes?: boolean
}>()
const emit = defineEmits<{
  send: [question: string]; focus: [about: AskTarget]; close: []; dismiss: []
  addFix: [text: string]; removeFix: [id: number]; gotoFix: [c: ReviewComment]; fixFrom: [about: AskTarget]
  closeFix: []; sendFixes: []
}>()

const fixDraft = ref('')
const fixInput = ref<HTMLTextAreaElement>()
const fixKey = computed(() => (props.fix ? `fix|${props.fix.file}|${props.fix.line ?? ''}|${props.fix.symbol ?? ''}` : null))
const openFixes = computed(() => (props.comments ?? []).filter((c) => c.status === 'open'))
const sentFixes = computed(() => (props.comments ?? []).filter((c) => c.status === 'sent'))
/** Fixes already asked for at this place. */
const fixesHere = computed(() => openFixes.value.filter((c) =>
  c.file === props.fix?.file && (props.fix.line ? c.line === props.fix.line : c.symbol === props.fix.symbol)))
function fixWhere(c: { file: string; line?: number; symbol?: string }) {
  return `${c.file}${c.line ? `:${c.line}` : ''}${c.symbol ? ` · ${c.symbol}` : ''}`
}
function submitFix() {
  const text = fixDraft.value.trim()
  if (!text || props.fixSaving) return
  emit('addFix', text)
}
watch(() => props.fixSaving, (now, was) => {
  if (was && !now && !props.fixError) fixDraft.value = ''
})
watch(fixKey, async (k) => {
  fixDraft.value = ''
  if (!k) return
  await nextTick()
  fixInput.value?.focus({ preventScroll: true })
})

const baseName = (path: string) => path.split('/').pop()!
const isFile = computed(() => !!props.active && !props.active.symbol)
const kicker = computed(() => (props.active?.blocks ? 'Ask about this change' : isFile.value ? 'Ask about this file' : 'Ask about'))
const suggestions = computed(() => isFile.value
  ? ['What should I check first?', 'How does it work, step by step?', 'What could break?']
  : ['What could break?', 'Give me an example', 'Is there a simpler way?'])
const draft = ref('')
const input = ref<HTMLTextAreaElement>()
const scroller = ref<HTMLElement>()
/** Changes whenever something else is opened, so the panel replays its entrance. */
const activeKey = computed(() => fixKey.value ?? (props.active ? targetKey(props.active) : 'notes'))

function submit(q = draft.value) {
  const text = q.trim()
  if (!text || props.sending) return
  emit('send', text)
  draft.value = ''
}

watch(activeKey, () => (draft.value = ''))

const flash = ref(false)

/** Focus the input and flash it, so it's obvious where to type. */
function focusInput() {
  if (!input.value) return
  input.value.focus({ preventScroll: true })
  flash.value = false
  requestAnimationFrame(() => (flash.value = true))
}

// Same subject again: no slide-in runs, so focus now. A new one focuses after its slide-in (@after-enter).
watch(() => props.focusRequest, async () => {
  await nextTick()
  if (input.value?.isConnected) focusInput()
})

watch(() => [props.thread?.messages.length, props.pendingQuestion, props.sendError], async () => {
  await nextTick()
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight, behavior: 'smooth' })
})
</script>

<template>
  <aside class="ask-panel">
    <Transition name="ask-panel-swap" mode="out-in" @after-enter="fix ? fixInput?.focus({ preventScroll: true }) : focusInput()">
      <div v-if="fix" :key="activeKey" class="ask-panel-view">
        <header class="ask-panel-header">
          <div class="ask-panel-title">
            <span class="ask-panel-kicker">Ask for a fix</span>
            <span class="ask-panel-symbol">{{ fix.symbol || (fix.line ? `Line ${fix.line}` : baseName(fix.file)) }}</span>
            <span class="ask-panel-file">{{ fix.file }}{{ fix.line ? `:${fix.line}` : '' }}</span>
          </div>
          <button class="ask-panel-close" type="button" aria-label="Back to notes" @click="emit('closeFix')">✕</button>
        </header>
        <div class="ask-panel-messages">
          <p class="ask-panel-hint">
            Say what should change. It is saved as a change request; {{ canSendFixes ? 'the agent gets all of them when you press Request changes.' : 'they go out with Request changes.' }}
          </p>
          <ul v-if="fixesHere.length" class="ask-panel-fixes">
            <li v-for="c in fixesHere" :key="c.id" class="ask-panel-fix">
              <span class="ask-panel-fix-text">{{ c.text }}</span>
              <button class="ask-panel-fix-remove" type="button" :aria-label="`Remove fix: ${c.text}`" @click="emit('removeFix', c.id)">✕</button>
            </li>
          </ul>
          <p v-if="fixError" class="ask-panel-error">{{ fixError }}</p>
        </div>
        <form class="ask-panel-form" @submit.prevent="submitFix">
          <textarea
            ref="fixInput"
            v-model="fixDraft"
            class="ask-panel-input"
            rows="3"
            :placeholder="fix.symbol || !fix.line ? 'What should change about it?' : `What should change on line ${fix.line}?`"
            aria-label="What should change"
            @keydown.enter.exact.prevent="submitFix"
            @keydown.esc="emit('closeFix')"
          />
          <BaseButton type="submit" variant="primary" :disabled="fixSaving || !fixDraft.trim()">Add fix</BaseButton>
        </form>
      </div>

      <div v-else-if="active" :key="activeKey" class="ask-panel-view">
        <header class="ask-panel-header">
          <div class="ask-panel-title">
            <span class="ask-panel-kicker">{{ kicker }}</span>
            <span class="ask-panel-symbol">{{ active.symbol || baseName(active.file) }}</span>
            <span class="ask-panel-file">{{ active.file }}</span>
          </div>
          <button class="ask-panel-close" type="button" aria-label="Back to notes" @click="emit('close')">✕</button>
        </header>

        <div ref="scroller" class="ask-panel-messages">
          <div
            v-for="(m, i) in thread?.messages ?? []"
            :key="i"
            class="ask-panel-message"
            :class="`ask-panel-message--${m.role}`"
          >
            <p v-if="m.role === 'user'" class="ask-panel-question">{{ m.text }}</p>
            <div v-else class="ask-panel-answer" v-html="renderMarkdown(m.text)" />
          </div>
          <p
            v-if="pendingQuestion && !thread?.messages.some((m) => m.text === pendingQuestion)"
            class="ask-panel-question"
          >{{ pendingQuestion }}</p>
          <p v-if="sendError" class="ask-panel-error">Could not ask: {{ sendError }}</p>
          <p v-if="sending" class="ask-panel-thinking">Reading the code…</p>
          <div v-if="!thread && !sending" class="ask-panel-suggestions">
            <button v-for="s in suggestions" :key="s" class="ask-panel-suggestion" type="button" @click="submit(s)">{{ s }}</button>
          </div>
        </div>

        <form class="ask-panel-form" @submit.prevent="submit()">
          <textarea
            ref="input"
            v-model="draft"
            class="ask-panel-input"
            :class="{ 'ask-panel-input--flash': flash }"
            @animationend="flash = false"
            rows="2"
            :placeholder="thread ? 'Ask a follow-up' : `Ask anything about this ${active.blocks ? 'change' : isFile ? 'file' : 'name'}`"
            @keydown.enter.exact.prevent="submit()"
            @keydown.esc="emit('close')"
          />
          <BaseButton type="submit" variant="primary" :disabled="sending || !draft.trim()">Ask</BaseButton>
        </form>
        <button class="ask-panel-tofix" type="button" @click="emit('fixFrom', active)">
          Ask for a fix instead
        </button>
      </div>

      <div v-else key="notes" class="ask-panel-view">
        <header class="ask-panel-header ask-panel-header--plain">
          <h2 class="ask-panel-heading">Review notes <span>{{ threads.length + openFixes.length }}</span></h2>
          <button class="ask-panel-dismiss" type="button" aria-label="Close notes" @click="emit('dismiss')">✕</button>
        </header>
        <div class="ask-panel-messages ask-panel-messages--notes">
          <section v-if="openFixes.length || sentFixes.length" class="ask-panel-requests" aria-label="Change requests">
            <h3 class="ask-panel-subheading">Change requests <span>{{ openFixes.length }} open</span></h3>
            <ul class="ask-panel-fixes">
              <li v-for="c in openFixes" :key="c.id" class="ask-panel-fix">
                <button class="ask-panel-fix-go" type="button" @click="emit('gotoFix', c)">
                  <span class="ask-panel-fix-where">{{ fixWhere(c) }}</span>
                  <span class="ask-panel-fix-text">{{ c.text }}</span>
                </button>
                <button class="ask-panel-fix-remove" type="button" :aria-label="`Remove fix: ${c.text}`" @click="emit('removeFix', c.id)">✕</button>
              </li>
              <li v-for="c in sentFixes" :key="c.id" class="ask-panel-fix ask-panel-fix--sent">
                <button class="ask-panel-fix-go" type="button" @click="emit('gotoFix', c)">
                  <span class="ask-panel-fix-where">{{ fixWhere(c) }} · sent</span>
                  <span class="ask-panel-fix-text">{{ c.text }}</span>
                </button>
              </li>
            </ul>
            <BaseButton v-if="openFixes.length" variant="danger" class="ask-panel-send-fixes" @click="emit('sendFixes')">
              {{ canSendFixes ? `Send ${openFixes.length} fix${openFixes.length === 1 ? '' : 'es'} to the agent` : `Request changes (${openFixes.length})` }}
            </BaseButton>
            <h3 v-if="threads.length" class="ask-panel-subheading">Questions</h3>
          </section>
          <button v-if="openFile" class="ask-panel-suggestion" type="button" @click="emit('focus', { file: openFile, symbol: '' })">
            Ask about <strong>{{ baseName(openFile) }}</strong>
          </button>
          <p v-if="threads.length === 0 && !openFixes.length && !sentFixes.length" class="ask-panel-hint">
            Ask about a change from its card, or about the whole file here. Answers are saved as notes.
            Press a line number to ask for a fix on that line.
          </p>
          <button
            v-for="t in threads"
            :key="t.id"
            class="ask-panel-note"
            type="button"
            @click="emit('focus', t)"
          >
            <span class="ask-panel-note-symbol">{{ t.symbol || baseName(t.file) }}</span>
            <span class="ask-panel-note-q">{{ t.messages[0]?.text }}</span>
            <span class="ask-panel-note-meta">{{ t.file }}, {{ Math.ceil(t.messages.length / 2) }} {{ t.messages.length > 2 ? 'answers' : 'answer' }}</span>
          </button>
        </div>
      </div>
    </Transition>
  </aside>
</template>

<style scoped>
.ask-panel {
  min-height: 0;
  height: 100%;
  overflow: hidden;
  background: var(--color-surface);
}
.ask-panel-view { display: flex; flex-direction: column; height: 100%; min-height: 0; }

/* Entrance: slides in from the code side so the eye follows the click. */
.ask-panel-swap-enter-active { transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.22s ease-out; }
.ask-panel-swap-leave-active { transition: opacity 0.08s linear; }
.ask-panel-swap-enter-from { transform: translateX(-28px); opacity: 0; }
.ask-panel-swap-leave-to { opacity: 0; }
.ask-panel-swap-enter-active .ask-panel-header:not(.ask-panel-header--plain) { animation: ask-panel-arrive 0.9s ease-out; }
@keyframes ask-panel-arrive {
  0% { box-shadow: inset 0 -3px 0 var(--color-select-text); }
  100% { box-shadow: inset 0 0 0 transparent; }
}

.ask-panel-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding: var(--space-3) var(--space-4);
  background: var(--color-select);
  color: var(--color-select-text);
}
.ask-panel-header--plain {
  background: none;
  color: var(--color-text);
  border-bottom: 1px solid var(--color-border);
}
.ask-panel-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ask-panel-kicker { font-size: var(--text-sm); opacity: 0.8; }
.ask-panel-symbol { font-size: var(--text-lg); font-weight: 700; line-height: 1.3; overflow-wrap: anywhere; }
.ask-panel-file { font-family: var(--font-name); font-size: var(--text-xs); opacity: 0.75; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ask-panel-dismiss,
.ask-panel-close {
  padding: 2px 4px;
  border: none;
  background: none;
  color: inherit;
  cursor: pointer;
}
@media (max-width: 760px), (pointer: coarse) {
  .ask-panel-dismiss,
  .ask-panel-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 36px;
    min-height: 36px;
    margin: -6px -8px -6px 0;
  }
}
.ask-panel-heading {
  margin: 0;
  font-family: var(--font-name);
  font-size: var(--text-sm);
  font-weight: 700;

  & span { font-weight: 400; color: var(--color-text-muted); margin-left: 4px; }
}
.ask-panel-messages {
  flex: 1;
  overflow-y: auto;
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.ask-panel-messages--notes { gap: 2px; padding: var(--space-2); }
.ask-panel-question {
  margin: 0;
  padding-left: var(--space-2);
  border-left: 2px solid var(--color-text);
  font-weight: 600;
}
.ask-panel-answer {
  font-size: var(--text-sm);
  line-height: 1.55;

  & :deep(p) { margin: 0 0 var(--space-2); }
  & :deep(ul) { margin: 0 0 var(--space-2); padding-left: 18px; }
  & :deep(code) { font-family: var(--font-code); font-size: 0.92em; padding: 0 3px; background: var(--color-surface-2); }
  & :deep(pre) { margin: 0 0 var(--space-2); padding: var(--space-2); background: var(--color-surface-2); overflow-x: auto; }
  & :deep(pre code) { padding: 0; background: none; }
}
.ask-panel-error { margin: 0; color: var(--color-important); font-size: var(--text-sm); }
.ask-panel-thinking { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); animation: pulse 1.2s ease-in-out infinite; }
.ask-panel-suggestions { display: flex; flex-direction: column; gap: var(--space-2); }
.ask-panel-suggestion {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  background: none;
  text-align: left;
  font-size: var(--text-sm);
  cursor: pointer;
  &:hover { border-color: var(--color-select); background: var(--color-select-soft); }
}
.ask-panel-form {
  display: flex;
  gap: var(--space-2);
  align-items: flex-end;
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--color-border);
}
.ask-panel-input {
  flex: 1;
  padding: var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  font-size: var(--text-sm);
  resize: none;

  &:focus { outline: none; border-color: var(--color-select); box-shadow: inset 0 0 0 1px var(--color-select); background: var(--color-surface); }
}
.ask-panel-input--flash { animation: ask-panel-input-flash 0.7s ease-out; }
@keyframes ask-panel-input-flash {
  0% { background: var(--color-select); }
  100% { background: var(--color-surface); }
}
.ask-panel-requests { display: flex; flex-direction: column; gap: var(--space-2); padding-bottom: var(--space-2); }
.ask-panel-subheading {
  margin: var(--space-2) var(--space-2) 0;
  font-size: var(--text-xs);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  & span { font-weight: 400; color: var(--color-text-muted); text-transform: none; letter-spacing: 0; margin-left: 4px; }
}
.ask-panel-fixes { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
.ask-panel-fix {
  display: flex;
  align-items: flex-start;
  gap: var(--space-1);
  border-left: 3px solid var(--color-select);
  background: var(--color-select-soft);
}
.ask-panel-fix--sent { border-left-color: var(--color-border); background: none; opacity: 0.75; }
.ask-panel-fix-go {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: var(--space-2);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  &:hover { background: var(--color-select-soft); }
}
.ask-panel-fix > .ask-panel-fix-text { flex: 1; padding: var(--space-2); }
.ask-panel-fix-where { font-family: var(--font-name); font-size: var(--text-xs); color: var(--color-text-muted); overflow-wrap: anywhere; }
.ask-panel-fix-text { font-size: var(--text-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
.ask-panel-fix-remove {
  flex: none;
  min-width: 32px;
  min-height: 32px;
  border: none;
  background: none;
  color: var(--color-text-muted);
  cursor: pointer;
  &:hover { color: var(--color-important); }
}
.ask-panel-send-fixes { align-self: flex-start; margin: 0 var(--space-2); }
.ask-panel-tofix {
  margin: 0 var(--space-4) var(--space-3);
  padding: 0;
  border: none;
  background: none;
  align-self: flex-start;
  font-size: var(--text-sm);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
@media (max-width: 760px), (pointer: coarse) {
  .ask-panel-fix-remove { min-width: 36px; min-height: 36px; }
  .ask-panel-tofix,
  .ask-panel-suggestion { min-height: 36px; }
}
.ask-panel-hint { margin: 0; padding: var(--space-2); color: var(--color-text-muted); font-size: var(--text-sm); }
.ask-panel-note {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--space-2);
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  &:hover { background: var(--color-select-soft); }
}
.ask-panel-note-symbol { font-weight: 700; }
.ask-panel-note-q { font-size: var(--text-sm); }
.ask-panel-note-meta { font-size: var(--text-xs); color: var(--color-text-muted); }
</style>
