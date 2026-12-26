import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import type { EngineSnapshot, SemanticNode } from '@e2e-dev/core/engine'

type Call = (...args: any[]) => Promise<any>
type AnyEngine = Record<string, any>

const POLL_MS = 300, MAX_POLLS = 10

const plain = ({ ref, children = [], ...node }: SemanticNode): object => ({ ...node, children: children.map(plain) })

/**
 * Wraps any e2e engine so that it saves what is on screen after each action, once the screen has come to rest.
 * Run the same tests on two traced targets and compare the results with `compare.mjs`.
 */
export function traced<T extends object>(engine: T): T {
  const from = engine as AnyEngine
  let file: string | undefined
  let attempt: { signal: AbortSignal }
  const located = new Map<string, SemanticNode>()

  async function save(action: string) {
    if (!file) return
    const context = () => ({ signal: attempt.signal, timeoutMs: 20_000 })
    let last = '', settled = false, snapshot: EngineSnapshot | undefined
    try {
      for (let i = 0; i < MAX_POLLS && !settled; i++) {
        if (i) await setTimeout(POLL_MS)
        snapshot = await from.observe(context()) as EngineSnapshot
        const now = JSON.stringify(plain(snapshot.root))
        settled = now === last
        last = now
      }
      const { viewport, keyboardVisible } = snapshot!
      appendFileSync(file, `{"action":${JSON.stringify(action)},"settled":${settled},"keyboard":${!!keyboardVisible},"viewport":${JSON.stringify(viewport)},"root":${last}}\n`)
    } catch (error) {
      appendFileSync(file, JSON.stringify({ action, error: String(error) }) + '\n')
    }
  }
  const after = (call: Call, label: (...args: any[]) => string): Call => async (...args) => {
    const result = await call(...args)
    await save(label(...args))
    return result
  }
  const each = (group: Record<string, Call>, names: string[]) =>
    group && { ...group, ...Object.fromEntries(names.filter(n => group[n]).map(n => [n, after(group[n]!, () => n)])) }
  const title = (id: string) => { const n = located.get(id); return n ? `${n.role ?? 'view'} "${n.name ?? n.text ?? n.testId ?? ''}"` : 'a view' }

  return Object.freeze({
    ...from,
    async startAttempt(context: { artifactsDir: string, signal: AbortSignal }) {
      attempt = context
      mkdirSync(context.artifactsDir, { recursive: true })
      file = join(context.artifactsDir, 'steps.jsonl')
      await from.startAttempt?.(context)
    },
    async locate(...args: any[]) {
      const found = await from.locate(...args)
      for (const node of found?.nodes ?? found ?? []) if (node?.ref) located.set(node.ref.id, node)
      return found
    },
    // What was typed is left out: it can be a secret.
    perform: after(from.perform, ({ id }, action) => `${action.kind} ${title(id)}`),
    ...(from.performAt && { performAt: after(from.performAt, (_, action) => `${action.kind} at a point`) }),
    keyboard: each(from.keyboard, ['type', 'press', 'dismiss']),
    session: each(from.session, ['back', 'restart', 'reset', 'openLink']),
  }) as T
}
