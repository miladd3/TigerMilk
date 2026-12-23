import { computed, ref, watch, type Ref } from 'vue'
import { getJson, HttpError, patchJson, putJson } from '@/shared/http'
import type { ConfigDoc, Repo } from '@shared/types'

function messageLines(e: unknown): string[] {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.split('\n').map((l) => l.trim()).filter(Boolean)
}

/** One repo's details and its tigermilk.yaml, edited as YAML (SPEC §7). */
export function useConfig(repoId: Ref<number>) {
  const repo = ref<Repo | null>(null)
  const branches = ref<string[]>([])
  const doc = ref<ConfigDoc | null>(null)
  const loading = ref(true)
  const loadError = ref<string | null>(null)

  // Repo details drafts.
  const github = ref('')
  /** Empty: TigerMilk picks the account that has access. */
  const githubLogin = ref('')
  const defaultBranch = ref('')
  const repoMessage = ref<string | null>(null)
  const repoError = ref<string | null>(null)
  const repoSaving = ref(false)

  const text = ref('')
  const saving = ref(false)
  const saveProblems = ref<string[]>([])
  const saveMessage = ref<string | null>(null)

  const dirty = computed(() => !!doc.value && text.value !== doc.value.text)

  function applyDoc(d: ConfigDoc) {
    doc.value = d
    text.value = d.text
  }

  async function load() {
    loading.value = true
    loadError.value = null
    try {
      const id = repoId.value
      const [all, br, cfg] = await Promise.all([
        getJson<Repo[]>('/repos'),
        getJson<{ branches: string[]; default: string }>(`/repos/${id}/branches`).catch(() => ({ branches: [] as string[], default: '' })),
        getJson<ConfigDoc>(`/repos/${id}/config`),
      ])
      const r = all.find((x) => x.id === id) ?? null
      if (!r) throw new Error(`No repo with id ${id}`)
      repo.value = r
      github.value = r.github ?? ''
      githubLogin.value = r.githubLogin ?? ''
      defaultBranch.value = r.defaultBranch
      branches.value = br.branches.includes(r.defaultBranch) ? br.branches : [r.defaultBranch, ...br.branches]
      applyDoc(cfg)
    } catch (e) {
      loadError.value = messageLines(e).join(' ')
    } finally {
      loading.value = false
    }
  }

  async function patchRepo(body: { github?: string | null; githubLogin?: string | null; defaultBranch?: string }, done: string) {
    repoSaving.value = true
    repoMessage.value = null
    repoError.value = null
    try {
      const r = await patchJson<Repo>(`/repos/${repoId.value}`, body)
      repo.value = r
      github.value = r.github ?? ''
      githubLogin.value = r.githubLogin ?? ''
      defaultBranch.value = r.defaultBranch
      repoMessage.value = done
    } catch (e) {
      repoError.value = messageLines(e).join(' ')
    } finally {
      repoSaving.value = false
    }
  }

  const saveGithub = () => patchRepo({ github: github.value.trim() || null }, 'GitHub repo saved')
  const saveGithubLogin = () => patchRepo({ githubLogin: githubLogin.value || null }, 'GitHub account saved')
  const saveDefaultBranch = () => patchRepo({ defaultBranch: defaultBranch.value }, 'Default branch saved')

  async function saveConfig(commit: boolean) {
    saving.value = true
    saveProblems.value = []
    saveMessage.value = null
    try {
      const d = await putJson<ConfigDoc>(`/repos/${repoId.value}/config`, { text: text.value, commit })
      applyDoc(d)
      saveMessage.value = commit ? 'Saved and committed' : 'Saved'
    } catch (e) {
      saveProblems.value = e instanceof HttpError || e instanceof Error ? messageLines(e) : ['Could not save']
    } finally {
      saving.value = false
    }
  }

  /** Throw away the edits. */
  function discard() {
    if (doc.value) applyDoc(doc.value)
    saveProblems.value = []
    saveMessage.value = null
  }

  // A new edit hides the last "Saved" line.
  watch(text, () => { if (dirty.value) saveMessage.value = null })
  watch(repoId, load, { immediate: true })

  return {
    repo, branches, doc, loading, loadError,
    github, githubLogin, defaultBranch, repoMessage, repoError, repoSaving, saveGithub, saveGithubLogin, saveDefaultBranch,
    text, dirty, saving, saveProblems, saveMessage, saveConfig, discard,
  }
}
