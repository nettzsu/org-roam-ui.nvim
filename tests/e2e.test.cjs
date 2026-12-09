'use strict'
// Run from the project root. Only test-generated notes and XDG state are used.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os')
const { spawn, execFile } = require('node:child_process')
const execAsync = require('node:util').promisify(execFile)
const { once } = require('node:events')
const wsClient = require('../server/vendor/ws')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const A = '79995cb0-bc9f-4200-a536-a022a3f230df',
  B = '6d234898-0454-4ec1-9c2c-2d833c21ffef'
async function until(fn, ms = 12000) {
  const limit = Date.now() + ms
  while (Date.now() < limit) {
    const val = await fn()
    if (val) return val
    await delay(50)
  }
  throw Error('timed out: ' + fn.toString())
}
test(
  'real Neovim ↔ browser protocol: notes, edge, preview, open, follow, live save, stop',
  { timeout: 60000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orui-integration-'))
    const notes = path.join(dir, 'notes')
    await fs.mkdir(notes)
    const sourceConfig = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
    // Prefer the installed plugin pair when using the installed Org parser.
    const pack = path.join(
      process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'),
      'nvim/site/pack/hm/start',
    )
    const deps = {}
    for (const [key, name] of [
      ['ORGMODE_PATH', 'orgmode'],
      ['ORG_ROAM_PATH', 'org-roam.nvim'],
    ]) {
      const installed = path.join(pack, name)
      deps[key] =
        process.env[key] ||
        (require('node:fs').existsSync(installed) ? installed : path.resolve('..', name))
    }
    const config = path.join(dir, 'config/nvim')
    await fs.mkdir(config, { recursive: true })
    const parser = process.env.ORG_PARSER_PATH || path.join(sourceConfig, 'nvim/parser/org.so')
    await fs.mkdir(path.join(config, 'parser'))
    await fs.symlink(await fs.realpath(parser), path.join(config, 'parser/org.so'))
    for (const [name, id, text] of [
      ['Alpha', A, `links to [[id:${B}][Beta]]`],
      ['Beta', B, 'preview marker'],
    ]) {
      await fs.writeFile(
        path.join(notes, name + '.org'),
        `:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${name}\n\n${text}\n`,
      )
    }
    const addr = path.join(dir, 'editor.sock')
    const env = {
      ...process.env,
      ...deps,
      ORUI_E2E_TMP: dir,
      XDG_CONFIG_HOME: path.dirname(config),
      XDG_CACHE_HOME: dir + '/cache',
      XDG_DATA_HOME: dir + '/data',
      XDG_STATE_HOME: dir + '/state',
    }
    const exe = process.env.NVIM || 'nvim'
    const proc = spawn(
      exe,
      ['--headless', '-i', 'NONE', '--listen', addr, '-u', path.resolve('tests/e2e-init.lua')],
      { env },
    )
    let err = ''
    proc.stderr.on('data', (d) => (err += d))
    proc.stdout.resume()
    const exited = once(proc, 'exit')
    t.after(async () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill()
      await exited
      await fs.rm(dir, { recursive: true, force: true })
    })
    async function rpc(expr) {
      try {
        const { stdout } = await execAsync(exe, ['--server', addr, '--remote-expr', expr], {
          encoding: 'utf8',
          timeout: 5000,
        })
        return stdout.trim()
      } catch (e) {
        throw Error(`Neovim RPC failed: ${e.message}\nEditor: ${err}`)
      }
    }
    const entry = await until(async () => {
      try {
        return (await fs.readFile(dir + '/url', 'utf8')).trim()
      } catch {
        if (err.includes('Error')) throw Error(err)
        return false
      }
    })
    // Opening the launch URL is a top-level navigation, not a CORS fetch.
    const [login] = await once(
      require('node:http').get(entry, {
        headers: {
          'sec-fetch-mode': 'navigate',
          'sec-fetch-site': 'none',
          'sec-fetch-dest': 'document',
        },
      }),
      'response',
    )
    login.resume()
    assert.equal(login.statusCode, 303)
    const cookie = login.headers['set-cookie'][0].split(';')[0]
    const origin = new URL(entry).origin
    const http = (p) => fetch(origin + p, { headers: { cookie } })
    const page = await http('/')
    assert.equal(page.status, 200)
    assert.match(await page.text(), /<html/i)
    const ws = new wsClient(origin.replace('http:', 'ws:') + '/ws', { origin, headers: { cookie } })
    t.after(() => ws.terminate())
    const inbox = []
    ws.on('message', (m) => inbox.push(JSON.parse(m)))
    await once(ws, 'open')
    const graph = await until(() => inbox.find((m) => m.type === 'graphdata'))
    assert.deepEqual(graph.data.nodes.map((n) => n.title).sort(), ['Alpha', 'Beta'])
    assert.ok(graph.data.links.some((l) => l.source === A && l.target === B))
    const preview = await http('/node/' + B)
    assert.equal(preview.status, 200)
    assert.match(await preview.text(), /preview marker/)
    ws.send(JSON.stringify({ command: 'open', data: { id: B } }))
    await until(async () => (await rpc("expand('%:t')")) === 'Beta.org')
    assert.equal(await rpc('&filetype'), 'org')
    assert.equal(await rpc(`luaeval('require("org-roam-ui.model").current()')`), B)
    await until(() =>
      inbox.find((m) => m.type === 'command' && m.data.commandName === 'follow' && m.data.id === B),
    ).catch(async (e) => {
      throw Error(
        `${e.message}; messages=${JSON.stringify(inbox.map((m) => (m.type === 'command' ? m : m.type)))}; editor=${err}; ${await rpc("execute('messages')")}`,
      )
    })
    await rpc(`execute('silent %s/^#+title: Beta/#+title: Edited/e')`)
    await rpc("execute('silent write')")
    await until(() =>
      inbox.find((m) => m.type === 'graphdata' && m.data.nodes.some((n) => n.title === 'Edited')),
    )
    assert.equal(
      inbox.some((m) => m.type === 'theme'),
      false,
      'opening or saving must not override the browser palette by default',
    )
    await rpc("execute('RoamUITheme')")
    await until(() => inbox.find((m) => m.type === 'theme'))
    const closed = once(ws, 'close')
    await rpc("execute('RoamUIStop')")
    await closed
    assert.equal(await rpc('luaeval(\'require("org-roam-ui").url() == nil\')'), 'true')
  },
)
