import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { tmp } from '../helpers.ts'

process.env.FACTORY_DATA_DIR = tmp('factory-unit-')
const { initCodeIntel, extractDefs, regexDefs, SymbolIndex } = await import('../../server/codeintel.ts')

before(() => initCodeIntel())

const TS = `import { x } from './x'
export class Circle {
  constructor(private r: number) {}
  area(): number {
    return square(this.r) * Math.PI
  }
}
export const double = (n: number) => helper(n) * 2
export function square(n: number) {
  return n * n
}
function helper(n: number) { return n }
export interface Shape { area(): number }
export const LIMIT = 3
`

test('TypeScript: definitions with ranges and calls', () => {
  const defs = extractDefs('src/geo.ts', TS)
  const by = (n: string) => defs.find((d) => d.name === n)!
  assert.equal(by('Circle').kind, 'class')
  assert.equal(by('area').kind, 'method')
  assert.deepEqual([by('area').startLine, by('area').endLine], [4, 6])
  assert.equal(by('double').kind, 'function')
  assert.ok(by('double').calls!.has('helper'))
  assert.ok(by('area').calls!.has('square'))
  assert.equal(by('Shape').kind, 'interface')
  assert.equal(by('LIMIT').kind, 'const')
})

test('Python: methods and calls', () => {
  const defs = extractDefs('app/repo.py', `class Repo:
    def save(self, item):
        return inner(item)

def inner(x):
    return x
`)
  const save = defs.find((d) => d.name === 'save')!
  assert.equal(save.kind, 'method')
  assert.ok(save.calls!.has('inner'))
  assert.equal(defs.find((d) => d.name === 'inner')!.kind, 'function')
})

test('Rust: impl methods, structs and calls', () => {
  const defs = extractDefs('src/lib.rs', `pub struct Point { x: i32 }
impl Point {
    pub fn new(x: i32) -> Self {
        validate(x);
        Point { x }
    }
}
fn validate(x: i32) {}
`)
  assert.equal(defs.find((d) => d.name === 'Point' && d.kind === 'struct')?.kind, 'struct')
  const n = defs.find((d) => d.name === 'new')!
  assert.equal(n.kind, 'method')
  assert.ok(n.calls!.has('validate'))
})

test('regex fallback still finds definitions', () => {
  const defs = regexDefs('src/geo.ts', TS)
  assert.ok(defs.some((d) => d.name === 'square' && d.kind === 'function'))
  assert.ok(defs.every((d) => d.calls === undefined))
})

test('the index finds who calls a function, and what it calls', () => {
  const index = new SymbolIndex()
  index.add('src/checkout.ts', "import { charge } from './charge'\nexport function submit() {\n  return charge(1)\n}\n")
  index.add('src/charge.ts', 'export function charge(n: number) {\n  return gateway(n)\n}\nexport function gateway(n: number) { return n }\n')
  assert.deepEqual(index.callers('charge').map((d) => d.name), ['submit'])
  assert.deepEqual(index.callees(index.find('charge')!).map((d) => d.name), ['gateway'])
})
