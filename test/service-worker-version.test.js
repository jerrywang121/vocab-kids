import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'

test('the built service worker reports its own release version', async t => {
  const outDir = await mkdtemp(join(tmpdir(), 'vocab-kids-sw-test-'))
  t.after(() => rm(outDir, { recursive: true, force: true }))
  await build({ build: { outDir, emptyOutDir: true }, logLevel: 'silent' })

  const listeners = []
  const self = { addEventListener: (type, listener) => { if (type === 'message') listeners.push(listener) } }
  const workbox = new Proxy(function () {}, { get: () => function () {} })
  const imports = []
  const context = {
    self,
    define: (_dependencies, factory) => factory(workbox),
    importScripts: (...scripts) => imports.push(...scripts),
  }
  self.define = context.define
  runInNewContext(await readFile(join(outDir, 'sw.js'), 'utf8'), context)
  for (const script of imports) {
    runInNewContext(await readFile(join(outDir, script), 'utf8'), context)
  }

  let version
  for (const listener of listeners) {
    listener({ data: { type: 'GET_VERSION' }, ports: [{ postMessage: value => { version = value } }] })
  }
  const pkg = JSON.parse(await readFile('package.json', 'utf8'))
  assert.equal(version, pkg.version)
})
