// The only module that knows about CodeMirror (FRONTEND.md §4).
// Read-only code view: added lines, removed lines, and change blocks that can be pointed at.
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, lineNumbers, type DecorationSet } from '@codemirror/view'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { rust } from '@codemirror/lang-rust'
import type { Box } from './place'
import type { Block, Language, RemovedBlock } from '@shared/types'

export interface CodeDoc {
  content: string
  language: Language
  addedLines: number[]
  removed: RemovedBlock[]
  blocks: Block[]
}

/** What the mark beside a block says: it has a note, a note that's a guess, a note being written, or none. */
export type BlockMark = 'note' | 'likely' | 'pending' | 'none'

export interface EditorHandlers {
  /** The pointer is over this block (`x`: where), or over none. */
  point: (block: string | null, x: number) => void
  /** A block was tapped, or its mark was pressed. `key`: with the keyboard. */
  open: (block: string, x: number, key: boolean) => void
  scroll: () => void
  /** A line number was clicked (to ask for a fix on that line). */
  line: (line: number) => void
}

/** A change request shown under its line. */
export interface LineNote { line: number; text: string }

export interface CodeEditor {
  setDoc(doc: CodeDoc): void
  revealLine(line: number): void
  /** Blocks to mark in the margin. Blocks left out (obvious edits) can't be opened. */
  setMarks(marks: Map<string, BlockMark>): void
  /** Outline the blocks of the open note. */
  setActiveBlocks(ids: string[]): void
  /** Show these change requests under their lines (replaces the previous ones). */
  setLineNotes(notes: LineNote[]): void
  /** The visible part of a block in viewport pixels, or null when it's scrolled away. */
  blockBox(id: string): Box | null
  /** The visible part of the code, right of the margin. */
  viewBox(): Box
  focusMark(id: string): void
  destroy(): void
}

function languageExt(lang: Language): Extension {
  if (lang === 'typescript') return javascript({ typescript: true, jsx: true })
  if (lang === 'javascript') return javascript({ jsx: true })
  if (lang === 'python') return python()
  if (lang === 'rust') return rust()
  return []
}

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syn-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.typeName, t.className, t.namespace], color: 'var(--syn-type)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: 'var(--syn-function)' },
  { tag: t.propertyName, color: 'var(--syn-property)' },
])

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '13px', backgroundColor: 'var(--color-surface)', color: 'var(--color-text)' },
  '.cm-scroller': { fontFamily: 'var(--font-code)', lineHeight: '1.6' },
  '.cm-gutters': { backgroundColor: 'var(--color-surface)', color: 'var(--color-text-muted)', borderRight: '1px solid var(--color-border)' },
  '.cm-lineNumbers .cm-gutterElement': { cursor: 'pointer', padding: '0 12px 0 16px' },
  '.cm-line': { padding: '0 16px' },
  '.cm-line-added': { backgroundColor: 'var(--color-line-added)', boxShadow: 'inset 3px 0 0 var(--color-line-added-gutter)' },
  '.cm-removed-block': {
    backgroundColor: 'var(--color-line-removed)', color: 'var(--color-line-removed-text)',
    fontFamily: 'var(--font-code)', whiteSpace: 'pre', padding: '0 16px 0 calc(16px + 3ch)',
    boxShadow: 'inset 3px 0 0 var(--color-line-removed-text)', textDecoration: 'line-through',
    textDecorationColor: 'color-mix(in srgb, var(--color-line-removed-text) 40%, transparent)',
  },
  '.cm-block-active': { boxShadow: 'inset 3px 0 0 var(--color-select)' },
  // Always there, so marks that arrive later don't move the code.
  '.cm-marks': { width: '20px' },
  '.cm-marks .cm-gutterElement': { display: 'flex', justifyContent: 'center' },
  '.cm-mark': {
    width: '20px', height: '1.6em', padding: '0', border: 'none', background: 'none', cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  '.cm-mark::before': { content: '""', width: '8px', height: '8px', border: '1.5px solid var(--color-select)', boxSizing: 'border-box' },
  '.cm-mark--note::before': { background: 'var(--color-select)' },
  '.cm-mark--likely::before': { background: 'linear-gradient(135deg, var(--color-select) 50%, transparent 50%)' },
  '.cm-mark--pending::before': { animation: 'pulse 1.2s ease-in-out infinite' },
  '.cm-mark--none::before': { borderColor: 'var(--color-boring)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-lineNumbers .cm-gutterElement:hover': { backgroundColor: 'var(--color-select)', color: 'var(--color-select-text)' },
  '.cm-line-noted': { boxShadow: 'inset 3px 0 0 var(--color-select)' },
  '.cm-line-note': {
    margin: '2px 16px 6px calc(16px + 3ch)', padding: '4px 10px', borderLeft: '3px solid var(--color-select)',
    backgroundColor: 'var(--color-select-soft)', color: 'var(--color-text)', fontFamily: 'var(--font-ui)',
    fontSize: '12px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  },
  '.cm-line-note-kicker': { fontWeight: '700', marginRight: '6px', color: 'var(--color-select)' },
  '.cm-flash': { animation: 'cm-flash 1.6s ease-out' },
  '@keyframes cm-flash': { from: { backgroundColor: 'color-mix(in srgb, var(--color-accent) 25%, transparent)' }, to: {} },
})

class RemovedWidget extends WidgetType {
  constructor(readonly lines: string[], readonly block: string | undefined, readonly active: boolean) { super() }
  eq(o: RemovedWidget) { return o.active === this.active && o.block === this.block && o.lines.join('\n') === this.lines.join('\n') }
  toDOM() {
    const el = document.createElement('div')
    el.textContent = this.lines.join('\n')
    if (this.block) el.dataset.block = this.block
    this.updateDOM(el)
    return el
  }
  updateDOM(el: HTMLElement) {
    if (el.textContent !== this.lines.join('\n') || el.dataset.block !== this.block) return false
    el.className = this.active ? 'cm-removed-block cm-block-active' : 'cm-removed-block'
    return true
  }
  ignoreEvent() { return false }
}

const setActive = StateEffect.define<string[]>()
const setMarks = StateEffect.define<Map<string, BlockMark>>()
const marksField = StateField.define<Map<string, BlockMark>>({
  create: () => new Map(),
  update: (v, tr) => tr.effects.reduce((cur, e) => (e.is(setMarks) ? e.value : cur), v),
})

/** Added and removed lines, each tagged with its block. */
function diffDecorations(doc: CodeDoc): Extension {
  const blockOfLine = new Map<number, string>()
  for (const b of doc.blocks) for (let n = b.startLine; n <= b.endLine; n++) blockOfLine.set(n, b.id)
  const removedBlock = (r: RemovedBlock) => doc.blocks.find((b) => b.startLine === r.beforeLine)?.id

  const build = (state: EditorState, active: string[]) => {
    const ranges: { from: number; deco: Decoration }[] = []
    const total = state.doc.lines
    for (const n of doc.addedLines) {
      if (n < 1 || n > total) continue
      const id = blockOfLine.get(n)
      ranges.push({ from: state.doc.line(n).from, deco: Decoration.line({
        class: id && active.includes(id) ? 'cm-line-added cm-block-active' : 'cm-line-added', attributes: id ? { 'data-block': id } : {},
      }) })
    }
    for (const r of doc.removed) {
      const atEnd = r.beforeLine > total
      const pos = atEnd ? state.doc.length : state.doc.line(Math.max(1, r.beforeLine)).from
      const id = removedBlock(r)
      ranges.push({ from: pos, deco: Decoration.widget({
        widget: new RemovedWidget(r.lines, id, !!id && active.includes(id)), block: true, side: atEnd ? 1 : -1,
      }) })
    }
    ranges.sort((a, b) => a.from - b.from || a.deco.startSide - b.deco.startSide)
    const builder = new RangeSetBuilder<Decoration>()
    for (const r of ranges) builder.add(r.from, r.from, r.deco)
    return builder.finish()
  }
  return StateField.define<DecorationSet>({
    create: (state) => build(state, []),
    update: (d, tr) => tr.effects.reduce((cur, e) => (e.is(setActive) ? build(tr.state, e.value) : cur), d),
    provide: (f) => EditorView.decorations.from(f),
  })
}

class NoteWidget extends WidgetType {
  constructor(readonly text: string) { super() }
  eq(o: NoteWidget) { return o.text === this.text }
  toDOM() {
    const el = document.createElement('div')
    el.className = 'cm-line-note'
    const k = document.createElement('span')
    k.className = 'cm-line-note-kicker'
    k.textContent = 'Fix:'
    el.append(k, this.text)
    return el
  }
}

const setNotes = StateEffect.define<LineNote[]>()
const notesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (!e.is(setNotes)) continue
      const total = tr.state.doc.lines
      const ranges: { from: number; deco: Decoration }[] = []
      for (const n of [...e.value].sort((a, b) => a.line - b.line)) {
        if (n.line < 1 || n.line > total) continue
        const l = tr.state.doc.line(n.line)
        ranges.push({ from: l.from, deco: Decoration.line({ class: 'cm-line-noted' }) })
        ranges.push({ from: l.to, deco: Decoration.widget({ widget: new NoteWidget(n.text), block: true, side: 1 }) })
      }
      const b = new RangeSetBuilder<Decoration>()
      for (const r of ranges) b.add(r.from, r.from, r.deco)
      deco = b.finish()
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})

const MARK_TEXT: Record<BlockMark, string> = {
  note: 'Why this changed', likely: 'Why this changed (a guess)', pending: 'Explanation is being written', none: 'Not explained',
}

class BlockMarker extends GutterMarker {
  constructor(readonly id: string, readonly mark: BlockMark) { super() }
  eq(o: BlockMarker) { return o.id === this.id && o.mark === this.mark }
  toDOM() {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = `cm-mark cm-mark--${this.mark}`
    el.dataset.mark = this.id
    el.setAttribute('aria-label', MARK_TEXT[this.mark])
    return el
  }
}

/** A mark at the top of each block: beside its removed lines if it has some, else beside its first added line. */
function blockMarks(doc: CodeDoc): Extension {
  const removed = new Set(doc.removed.map((r) => r.beforeLine))
  const byLine = new Map(doc.blocks.filter((b) => !removed.has(b.startLine)).map((b) => [b.startLine, b.id]))
  const marker = (view: EditorView, id: string | undefined) => {
    const mark = id && view.state.field(marksField).get(id)
    return id && mark ? new BlockMarker(id, mark) : null
  }
  return [marksField, gutter({
    class: 'cm-marks',
    lineMarker: (view, line) => marker(view, byLine.get(view.state.doc.lineAt(line.from).number)),
    widgetMarker: (view, w) => (w instanceof RemovedWidget ? marker(view, w.block) : null),
    lineMarkerChange: (u) => u.startState.field(marksField) !== u.state.field(marksField),
  })]
}

/** True for a mouse: touch screens open a block with a tap instead of hovering it. */
const canHover = () => window.matchMedia('(hover: hover)').matches

export function createEditor(parent: HTMLElement, handlers: EditorHandlers): CodeEditor {
  const view = new EditorView({ parent })
  const blockAt = (e: Event) => (e.target as Element | null)?.closest?.<HTMLElement>('[data-block]')?.dataset.block ?? null
  const onScroll = () => handlers.scroll()
  // Phones scroll the page, wide screens scroll the code. Capturing catches both.
  window.addEventListener('scroll', onScroll, { capture: true, passive: true })

  // Every move, not only entering a line: after scrolling, the pointer is already on one.
  view.dom.addEventListener('mousemove', (e) => {
    // A pressed button means text is being selected.
    if (canHover() && e.buttons === 0) handlers.point(blockAt(e), e.clientX)
  })
  view.dom.addEventListener('mouseleave', () => canHover() && handlers.point(null, 0))
  view.dom.addEventListener('click', (e) => {
    const mark = (e.target as Element).closest<HTMLElement>('[data-mark]')
    if (mark) return handlers.open(mark.dataset.mark!, mark.getBoundingClientRect().right, e.detail === 0)
    const id = blockAt(e)
    if (id && !canHover()) handlers.open(id, e.clientX, false)
  })

  const viewBox = (): Box => {
    const r = parent.getBoundingClientRect()
    const gutters = view.dom.querySelector('.cm-gutters')?.getBoundingClientRect().width ?? 0
    return { left: Math.max(0, r.left + gutters), top: Math.max(0, r.top), right: Math.min(window.innerWidth, r.right), bottom: Math.min(window.innerHeight, r.bottom) }
  }

  return {
    setDoc(doc) {
      view.setState(EditorState.create({
        doc: doc.content,
        extensions: [
          lineNumbers({
            domEventHandlers: {
              click: (v, line) => {
                handlers.line(v.state.doc.lineAt(line.from).number)
                return true
              },
            },
          }),
          notesField,
          blockMarks(doc),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          languageExt(doc.language),
          syntaxHighlighting(highlight),
          theme,
          diffDecorations(doc),
        ],
      }))
      // The margin holds buttons now, so only the line numbers stay hidden from screen readers.
      view.dom.querySelector('.cm-gutters')?.removeAttribute('aria-hidden')
      view.dom.querySelector('.cm-lineNumbers')?.setAttribute('aria-hidden', 'true')
    },
    revealLine(line) {
      const n = Math.min(Math.max(1, line), view.state.doc.lines)
      const l = view.state.doc.line(n)
      view.dispatch({ effects: EditorView.scrollIntoView(l.from, { y: 'center' }) })
      requestAnimationFrame(() => {
        const dom = view.domAtPos(l.from).node
        const el = (dom instanceof HTMLElement ? dom : dom.parentElement)?.closest('.cm-line')
        el?.classList.remove('cm-flash')
        void (el as HTMLElement | undefined)?.offsetWidth
        el?.classList.add('cm-flash')
      })
    },
    setMarks: (marks) => view.dispatch({ effects: setMarks.of(marks) }),
    setActiveBlocks: (ids) => view.dispatch({ effects: setActive.of(ids) }),
    setLineNotes: (notes) => view.dispatch({ effects: setNotes.of(notes) }),
    blockBox(id) {
      const v = viewBox()
      const boxes = [...view.dom.querySelectorAll(`[data-block="${id}"]`)].map((el) => el.getBoundingClientRect())
      const top = Math.max(v.top, Math.min(...boxes.map((b) => b.top)))
      const bottom = Math.min(v.bottom, Math.max(...boxes.map((b) => b.bottom)))
      return boxes.length && bottom > top ? { left: v.left, right: v.right, top, bottom } : null
    },
    viewBox,
    focusMark: (id) => view.dom.querySelector<HTMLElement>(`[data-mark="${id}"]`)?.focus({ preventScroll: true }),
    destroy() {
      window.removeEventListener('scroll', onScroll, { capture: true })
      view.destroy()
    },
  }
}
