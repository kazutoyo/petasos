import { copyFileSync, readdirSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const build = new URL('.package-build/', root)
for (const file of readdirSync(new URL('src/', build))) {
  if (file.endsWith('.mjs')) {
    copyFileSync(new URL('src/' + file, build), new URL('src/' + file, root))
  }
}
for (const file of ['index.js', 'host.js', 'screenshot.js', 'trace.js']) {
  const path = 'adapters/e2e/' + file
  copyFileSync(new URL(path, build), new URL(path, root))
}
