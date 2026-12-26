// The recorder and the comparison, on trees like those of a phone and of petasos.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareStep, shown } from '../compare.mjs'
import { traced } from '../trace.ts'

const view = (role, name, rect, more = {}) => ({ role, name, rect: { x: 0, y: 0, width: 100, height: 20, ...rect }, ...more })
const step = (children, viewport = { width: 400, height: 800 }) => ({ viewport, root: { role: 'generic', children } })
const same = (a, b, options) => assert.deepEqual(compareStep(a, b, options), [])

const list = (y, role = 'button') => step([1, 2, 3, 4].map(i => view(role, `Row ${i}`, { y: y + 100 * i })))
same(list(0), list(5))
assert.deepEqual(compareStep(list(0), list(40)).length, 1, 'a list that scrolled further is one difference')
assert.match(compareStep(list(0), list(40))[0], /4 things by about 0, 40/)
assert.match(compareStep(list(0), list(0, 'text'))[0], /role is "button" in A and "text" in B/)
assert.deepEqual(compareStep(step([view('button', 'Save')]), step([])), ['only A   button "Save"'])
same(step([view('button', 'Save')]), step([]), { ignore: [/Save/] })
same(step([view('button', 'Save', {}, { states: { hidden: true } })]), step([]))

// Pixels, views that only hold others, and a text that repeats the name of its button.
const phone = step([{ role: 'group', rect: { x: 0, y: 63, width: 1000, height: 1937 }, children: [
  view('button', 'Save', { x: 100, y: 500 }, { children: [view('text', 'Save', { x: 100, y: 500 })] })] }], { width: 1000, height: 2000 })
same(step([view('button', 'Save', { x: 40, y: 200 })]), phone)
assert.equal(shown(phone).length, 1)

// The recorder waits until the screen is at rest, and leaves out what was typed.
const dir = mkdtempSync(join(tmpdir(), 'traced-'))
let reads = 0
const engine = traced(Object.freeze({
  async startAttempt() {},
  async locate() { return { nodes: [{ ref: { id: '1' }, role: 'textbox', name: 'Password' }] } },
  async perform() {},
  async observe() { return { viewport: { width: 1, height: 1 }, root: { ref: {}, role: 'generic', name: String(Math.min(++reads, 3)), children: [] } } },
}))
await engine.startAttempt({ artifactsDir: dir, signal: new AbortController().signal })
await engine.locate()
await engine.perform({ id: '1' }, { kind: 'fill', value: 'hunter2' })
const saved = readFileSync(join(dir, 'steps.jsonl'), 'utf8')
rmSync(dir, { recursive: true })
const { action, settled, root } = JSON.parse(saved)
assert.deepEqual([action, settled, root.name], ['fill textbox "Password"', true, '3'])
assert.ok(!saved.includes('hunter2'))
console.log('PASS recorder and comparison')
