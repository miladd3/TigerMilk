// Code intel (SPEC §10): definitions with line ranges and the calls inside each one.
// tree-sitter (WASM) for TS/JS, Python and Rust; the prototype's regex scanner is the fallback.
// Queries were verified in docs/notes/tree-sitter-wasm.md.
import { createRequire } from 'node:module'
import ts from '@vscode/tree-sitter-wasm'
import type { Language } from '../shared/types.ts'

export interface Def {
  name: string
  kind: string
  file: string
  /** 1-based, inclusive */
  startLine: number
  endLine: number
  /** Names called inside this definition. Undefined when only the regex fallback ran. */
  calls?: Set<string>
}

export function languageOf(path: string): Language {
  if (/\.(ts|tsx|mts|cts)$/.test(path)) return 'typescript'
  if (/\.(js|jsx|mjs|cjs)$/.test(path)) return 'javascript'
  if (/\.py$/.test(path)) return 'python'
  if (/\.rs$/.test(path)) return 'rust'
  if (/\.ya?ml$/.test(path)) return 'yaml'
  return 'text'
}

// ---------------------------------------------------------------- tree-sitter

const TS_DEFS = `
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(class_declaration name: (type_identifier) @name) @definition.class
(abstract_class_declaration name: (type_identifier) @name) @definition.class
(method_definition name: [(property_identifier) (private_property_identifier)] @name) @definition.method
(abstract_method_signature name: (property_identifier) @name) @definition.method
(public_field_definition name: (property_identifier) @name value: [(arrow_function) (function_expression)]) @definition.method
(interface_declaration name: (type_identifier) @name) @definition.interface
(type_alias_declaration name: (type_identifier) @name) @definition.type
(enum_declaration name: (identifier) @name) @definition.enum
(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(variable_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(program (lexical_declaration (variable_declarator name: (identifier) @name)) @definition.const)
(program (export_statement (lexical_declaration (variable_declarator name: (identifier) @name)) @definition.const))
`
const JS_DEFS = `
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(class_declaration name: (identifier) @name) @definition.class
(method_definition name: [(property_identifier) (private_property_identifier)] @name) @definition.method
(field_definition property: (property_identifier) @name value: [(arrow_function) (function_expression)]) @definition.method
(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(variable_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(program (lexical_declaration (variable_declarator name: (identifier) @name)) @definition.const)
(program (export_statement (lexical_declaration (variable_declarator name: (identifier) @name)) @definition.const))
`
const JS_CALLS = `
(call_expression function: (identifier) @callee)
(call_expression function: (member_expression property: [(property_identifier) (private_property_identifier)] @callee))
(new_expression constructor: (identifier) @callee)
`
const PY_DEFS = `
(class_definition body: (block (function_definition name: (identifier) @name) @definition.method))
(class_definition body: (block (decorated_definition definition: (function_definition name: (identifier) @name) @definition.method)))
(function_definition name: (identifier) @name) @definition.function
(class_definition name: (identifier) @name) @definition.class
(module (expression_statement (assignment left: (identifier) @name)) @definition.const)
`
const PY_CALLS = `
(call function: (identifier) @callee)
(call function: (attribute attribute: (identifier) @callee))
`
const RS_DEFS = `
(impl_item body: (declaration_list (function_item name: (identifier) @name) @definition.method))
(trait_item body: (declaration_list (function_item name: (identifier) @name) @definition.method))
(trait_item body: (declaration_list (function_signature_item name: (identifier) @name) @definition.method))
(function_item name: (identifier) @name) @definition.function
(struct_item name: (type_identifier) @name) @definition.struct
(enum_item name: (type_identifier) @name) @definition.enum
(union_item name: (type_identifier) @name) @definition.struct
(trait_item name: (type_identifier) @name) @definition.trait
(type_item name: (type_identifier) @name) @definition.type
(const_item name: (identifier) @name) @definition.const
(static_item name: (identifier) @name) @definition.const
(mod_item name: (identifier) @name) @definition.module
(macro_definition name: (identifier) @name) @definition.macro
`
const RS_CALLS = `
(call_expression function: (identifier) @callee)
(call_expression function: (field_expression field: (field_identifier) @callee))
(call_expression function: (scoped_identifier name: (identifier) @callee))
(call_expression function: (generic_function function: [(identifier) @callee (field_expression field: (field_identifier) @callee) (scoped_identifier name: (identifier) @callee)]))
(macro_invocation macro: (identifier) @callee.macro)
`

type Grammar = { parser: any; defs: any; calls: any }
const grammars = new Map<string, Grammar>()
let initDone: Promise<void> | undefined

/** Load the grammars once. Failures leave the regex fallback in place. */
export function initCodeIntel(): Promise<void> {
  initDone ??= (async () => {
    const { Parser, Language: TSLanguage, Query } = ts as any
    const require = createRequire(import.meta.url)
    try {
      await Parser.init()
    } catch (e) {
      console.warn('[codeintel] tree-sitter unavailable, using regex fallback:', (e as Error).message)
      return
    }
    const specs: [string, string, string, string][] = [
      ['typescript', 'tree-sitter-typescript.wasm', TS_DEFS, JS_CALLS],
      ['tsx', 'tree-sitter-tsx.wasm', TS_DEFS, JS_CALLS],
      ['javascript', 'tree-sitter-javascript.wasm', JS_DEFS, JS_CALLS],
      ['python', 'tree-sitter-python.wasm', PY_DEFS, PY_CALLS],
      ['rust', 'tree-sitter-rust.wasm', RS_DEFS, RS_CALLS],
    ]
    for (const [key, file, defs, calls] of specs) {
      try {
        const lang = await TSLanguage.load(require.resolve(`@vscode/tree-sitter-wasm/wasm/${file}`))
        const parser = new Parser()
        parser.setLanguage(lang)
        grammars.set(key, { parser, defs: new Query(lang, defs), calls: new Query(lang, calls) })
      } catch (e) {
        console.warn(`[codeintel] ${key} grammar failed, using regex fallback:`, (e as Error).message)
      }
    }
  })()
  return initDone
}

function grammarFor(file: string): Grammar | undefined {
  if (/\.tsx$/.test(file)) return grammars.get('tsx')
  const lang = languageOf(file)
  return grammars.get(lang)
}

function treeSitterFile(g: Grammar, file: string, content: string): Def[] {
  const tree = g.parser.parse(content)
  try {
    // One node can match several patterns (a method is also a function): keep the earliest pattern.
    const byNode = new Map<number, { pattern: number; def: Def; start: number; end: number }>()
    for (const m of g.defs.matches(tree.rootNode)) {
      const nameCap = m.captures.find((c: any) => c.name === 'name')
      const defCap = m.captures.find((c: any) => c.name.startsWith('definition.'))
      if (!nameCap || !defCap) continue
      const node = defCap.node
      const prev = byNode.get(node.id)
      if (prev && prev.pattern <= m.patternIndex) continue
      byNode.set(node.id, {
        pattern: m.patternIndex,
        start: node.startIndex,
        end: node.endIndex,
        def: {
          name: nameCap.node.text,
          kind: defCap.name.slice('definition.'.length),
          file,
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          calls: new Set(),
        },
      })
    }
    const defs = [...byNode.values()].sort((a, b) => a.start - b.start || b.end - a.end)
    // Each call belongs to the innermost definition around it.
    for (const c of g.calls.captures(tree.rootNode)) {
      const at = c.node.startIndex
      const name = c.name === 'callee.macro' ? `${c.node.text}!` : c.node.text
      let inner: (typeof defs)[number] | undefined
      for (const d of defs) if (d.start <= at && at < d.end && (!inner || d.end - d.start < inner.end - inner.start)) inner = d
      inner?.def.calls!.add(name)
    }
    return defs.map((d) => d.def)
  } finally {
    tree.delete()
  }
}

// ---------------------------------------------------------------- regex fallback (from the prototype)

const ID = '([A-Za-z_$][\\w$]*)'
const NOT_METHODS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'constructor', 'super', 'new', 'await', 'typeof'])
const TS_PATTERNS: [RegExp, string][] = [
  [new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\*?\\s+${ID}`), 'function'],
  [new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+${ID}`), 'class'],
  [new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?interface\\s+${ID}`), 'interface'],
  [new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?type\\s+${ID}\\s*[=<]`), 'type'],
  [new RegExp(`^\\s*(?:export\\s+)?(?:const\\s+)?enum\\s+${ID}`), 'enum'],
  [new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${ID}\\s*(?::[^=]+)?=`), 'const'],
]
const TS_METHOD = new RegExp(`^\\s+(?:(?:public|private|protected|static|async|readonly|override|get|set)\\s+)*${ID}\\s*(?:<[^>]*>)?\\s*\\(`)
const PY_PATTERNS: [RegExp, string][] = [
  [new RegExp(`^\\s*(?:async\\s+)?def\\s+${ID}`), 'function'],
  [new RegExp(`^\\s*class\\s+${ID}`), 'class'],
]
const RS_PATTERNS: [RegExp, string][] = [
  [new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern\\s+"\\w+"\\s+)?fn\\s+${ID}`), 'function'],
  [new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?struct\\s+${ID}`), 'struct'],
  [new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?enum\\s+${ID}`), 'enum'],
  [new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?trait\\s+${ID}`), 'trait'],
  [new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:const|static)\\s+${ID}\\s*:`), 'const'],
  [new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?type\\s+${ID}`), 'type'],
]

function stripNoise(line: string): string {
  return line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, '')
}

function braceEnd(lines: string[], start: number): number {
  let depth = 0
  let sawBlock = false
  for (let i = start; i < lines.length; i++) {
    const l = stripNoise(lines[i])
    for (const ch of l) {
      if (ch === '{' || ch === '(' || ch === '[') {
        depth++
        if (ch === '{') sawBlock = true
      } else if (ch === '}' || ch === ')' || ch === ']') depth--
    }
    const t = l.trimEnd()
    const continues = /[,=(:|&]$|=>$/.test(t) || t === ''
    if (depth <= 0 && (sawBlock || !continues)) return i + 1
  }
  return lines.length
}

const indentOf = (line: string) => line.match(/^\s*/)![0].length

function indentEnd(lines: string[], start: number): number {
  const base = indentOf(lines[start])
  let last = start
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() === '') continue
    if (indentOf(lines[i]) <= base) break
    last = i
  }
  return last + 1
}

export function regexDefs(file: string, content: string, lang = languageOf(file)): Def[] {
  if (lang === 'text' || lang === 'yaml') return []
  const lines = content.split('\n')
  const defs: Def[] = []
  const patterns = lang === 'python' ? PY_PATTERNS : lang === 'rust' ? RS_PATTERNS : TS_PATTERNS
  const classRanges: [number, number][] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    let matched = false
    for (const [re, kind] of patterns) {
      const m = line.match(re)
      if (!m) continue
      let k = kind
      if (k === 'const' && /=>|function\b/.test(line)) k = 'function'
      const end = lang === 'python' ? indentEnd(lines, i) : braceEnd(lines, i)
      defs.push({ name: m[1], kind: k, file, startLine: i + 1, endLine: end })
      if (k === 'class') classRanges.push([i + 1, end])
      matched = true
      break
    }
    if (!matched && (lang === 'typescript' || lang === 'javascript')) {
      const inClass = classRanges.some(([s, e]) => i + 1 > s && i + 1 < e)
      const m = inClass && line.match(TS_METHOD)
      if (m && !NOT_METHODS.has(m[1]) && /\{\s*$|\)\s*:\s*[^=]+\{\s*$/.test(stripNoise(line))) {
        defs.push({ name: m[1], kind: 'method', file, startLine: i + 1, endLine: braceEnd(lines, i) })
      }
    }
  }
  return defs
}

// ---------------------------------------------------------------- public API

export function extractDefs(file: string, content: string): Def[] {
  const g = grammarFor(file)
  if (g) {
    try {
      return treeSitterFile(g, file, content)
    } catch (e) {
      console.warn(`[codeintel] parse failed for ${file}, using regex:`, (e as Error).message)
    }
  }
  return regexDefs(file, content)
}

export function sliceLines(content: string, start: number, end: number): string {
  return content.split('\n').slice(start - 1, end).join('\n')
}

export function mentions(body: string, name: string): boolean {
  const esc = name.replace(/[$]/g, '\\$')
  return new RegExp(`(^|[^\\w$])${esc}($|[^\\w$])`).test(body)
}

/** Repo-wide definition index at one commit. */
export class SymbolIndex {
  byName = new Map<string, Def[]>()
  files = new Map<string, string>()

  add(file: string, content: string) {
    this.files.set(file, content)
    for (const d of extractDefs(file, content)) {
      const list = this.byName.get(d.name) ?? []
      list.push(d)
      this.byName.set(d.name, list)
    }
  }

  find(name: string, file?: string): Def | undefined {
    const list = this.byName.get(name)
    if (!list) return undefined
    return (file && list.find((d) => d.file === file)) || list[0]
  }

  body(d: Def): string {
    return sliceLines(this.files.get(d.file) ?? '', d.startLine, d.endLine)
  }

  /** Definitions that call `name` (approximate callers). */
  callers(name: string, limit = 8): Def[] {
    const out: Def[] = []
    for (const defs of this.byName.values()) {
      for (const d of defs) {
        if (d.name === name || d.kind === 'class' || d.kind === 'impl') continue
        if (d.calls ? d.calls.has(name) : mentions(this.body(d), name)) out.push(d)
        if (out.length >= limit) return out
      }
    }
    return out
  }

  /** Known definitions called by `d` (approximate callees). */
  callees(d: Def, limit = 12): Def[] {
    const out: Def[] = []
    const names = d.calls ? [...d.calls] : [...this.byName.keys()].filter((n) => n !== d.name && n.length >= 3 && mentions(this.body(d), n))
    for (const name of names) {
      const def = this.byName.get(name)?.[0]
      if (def && def !== d) out.push(def)
      if (out.length >= limit) break
    }
    return out
  }
}
