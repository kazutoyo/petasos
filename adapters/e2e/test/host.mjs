#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.env.PETASOS_FILES_DIR
appendFileSync(process.env.RECORD, JSON.stringify([process.pid, dir]) + '\n')
const file = join(dir, 'input')
const rect = { x: 0, y: 0, width: 320, height: 640 }
const node = (id, props = {}) => ({ id, name: id, role: 'button', states: {}, rect, children: [], ...props })
let virtualMs = 0
let timer = Infinity
let permissions, alert
function run(command, arg) {
  switch (command) {
    case 'launch':
      if (arg.appKey === 'broken') throw Error('launch failed')
      permissions = arg.permissions
      console.log('host ready')
      console.log('{"event":"started"}')
      return {}
    case 'observe':
      virtualMs += arg.advance
      return { viewport: { width: 320, height: 640 }, keyboardVisible: false,
        root: node('root', { role: 'window', children: [
          node('Start', { testId: 'start' }),
          node('Email', { role: 'textbox', value: existsSync(file) ? readFileSync(file, 'utf8') : '' }),
          ...existsSync(file) ? [node('Password', { role: 'textbox', states: { secure: true }, text: 'private', value: 'private' })] : [],
          node('Disabled', { states: { disabled: true } }), node('Crash'), node('Hang'), node('Lacking'),
          node('permissions', { role: 'text', text: 'permissions ' + JSON.stringify(permissions) }), node('alert', { role: 'text', text: 'alert ' + alert }),
          node('toast', { role: 'text', text: 'Ready', states: { hidden: virtualMs < timer || virtualMs >= timer + 3000 } }),
        ] }) }
    case 'fill':
      if (arg.id !== 'Email') throw Error('wrong input')
      writeFileSync(file, arg.text)
      return {}
    case 'alert':
      alert = arg.action
      return {}
    case 'swipe':
      if (arg.from.y <= arg.to.y || !arg.ms) throw Error('expected finger to move up')
      return {}
    case 'press':
      if (arg.key !== 'Enter') throw Error('wrong key')
      return {}
    case 'perform':
      if (arg.kind === 'focus' && arg.id === 'Email') return {}
      if (arg.kind !== 'tap') throw Error('unexpected action')
      if (arg.id === 'Crash') process.exit(37)
      if (arg.id === 'Hang') {
        console.log('stuck in tap')
        setInterval(() => {}, 1000)
        return
      }
      if (arg.id === 'Lacking') throw Object.assign(Error('no mock\nNot in petasos: Pay.now'), { code: 'UNSUPPORTED_NATIVE' })
      if (arg.id === 'Disabled') throw Object.assign(Error('button is disabled'), { code: 'NOT_ACTIONABLE' })
      timer = virtualMs + 3000
      return {}
    case 'screenshot':
      writeFileSync(arg, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
      return {}
    case 'report':
      return { unsupported: [] }
    default: throw Object.assign(Error(command), { code: 'UNSUPPORTED' })
  }
}

let buffer = Buffer.alloc(0)
for await (const chunk of process.stdin) {
  buffer = Buffer.concat([buffer, chunk])
  const end = buffer.indexOf(10)
  if (end < 0 || buffer.length < end + 1 + Number(buffer.subarray(0, end))) continue
  const [, command, raw] = /^\$\$petasos\("([^"]+)", (.*)\)$/.exec(buffer.subarray(end + 1).toString())
  buffer = Buffer.alloc(0)
  try {
    const value = run(command, raw === 'undefined' ? undefined : JSON.parse(raw))
    if (!value) continue
    console.log(JSON.stringify({ type: 'lc', ok: true, value, virtualMs }))
  } catch (error) {
    console.log(JSON.stringify({ type: 'lc', ok: false, code: error.code, error: error.message }))
  }
  console.log('{"type":"repl-eval-complete"}')
}
