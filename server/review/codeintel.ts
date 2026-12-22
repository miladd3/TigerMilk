// Code intel (SPEC §10): definitions with line ranges and the calls inside each one.
// tree-sitter (WASM) for TS/JS, Python and Rust. Other files have no definitions.
// Queries were verified in docs/notes/tree-sitter-wasm.md.
import { createRequire } from 'node:module'
import ts from '@vscode/tree-sitter-wasm'
import type { Language } from '../../shared/types.ts'

export interface Def {
  name: string
  kind: string
  file: string
  /** 1-based, inclusive */
  startLine: number
  endLine: number
  /** Names called inside this definition. */
  calls: Set<string>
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

/** Load the grammars once. Without one, Ask works but doesn't get callers and callees. */
export function initCodeIntel(): Promise<void> {
  initDone ??= (async () => {
    const { Parser, Language: TSLanguage, Query } = ts as any
    const require = createRequire(import.meta.url)
    try {
      await Parser.init()
    } catch (e) {
      console.warn('[codeintel] tree-sitter unavailable:', (e as Error).message)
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
        console.warn(`[codeintel] ${key} grammar failed:`, (e as Error).message)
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
      inner?.def.calls.add(name)
    }
    return defs.map((d) => d.def)
  } finally {
    tree.delete()
  }
}

// ---------------------------------------------------------------- public API

export function extractDefs(file: string, content: string): Def[] {
  const g = grammarFor(file)
  if (!g) return []
  try {
    return treeSitterFile(g, file, content)
  } catch (e) {
    console.warn(`[codeintel] parse failed for ${file}:`, (e as Error).message)
    return []
  }
}

export function sliceLines(content: string, start: number, end: number): string {
  return content.split('\n').slice(start - 1, end).join('\n')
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
        if (d.calls.has(name)) out.push(d)
        if (out.length >= limit) return out
      }
    }
    return out
  }

  /** Known definitions called by `d` (approximate callees). */
  callees(d: Def, limit = 12): Def[] {
    const out: Def[] = []
    for (const name of d.calls) {
      const def = this.byName.get(name)?.[0]
      if (def && def !== d) out.push(def)
      if (out.length >= limit) break
    }
    return out
  }
}
