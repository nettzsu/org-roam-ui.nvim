'use strict'
// FIREFOX=/path/to/firefox node tests/browser-smoke.cjs [loopback-fixture-launch-url]
// Default: real helper + bundled web/out, with only the editor replaced by fixture data.
// External mode: use a disposable fixture with Alpha/Beta nodes; override titles with
// ORUI_TITLES='First,Second' and optional ORUI_MARKER='text common to both notes'.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const readline = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const WS = require('../server/vendor/ws')

async function until(label, probe, ms = 15000) {
  const end = Date.now() + ms
  do {
    const value = await probe()
    if (value) return value
    await delay(100)
  } while (Date.now() < end)
  throw Error('Timed out: ' + label)
}
const nodes = ['Alpha', 'Beta'].map((title, i) => ({
  id: 'smoke-' + i,
  title,
  file: '/fixture/' + title + '.org',
  pos: 1,
  level: 0,
  olp: null,
  tags: [],
  properties: {},
}))
const marker = 'Fixture preview text'
async function fixture(cleanup) {
  const child = spawn(process.execPath, [path.resolve(__dirname, '../server/main.cjs'), '0'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  cleanup.push(() => child.kill())
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n')
  let url
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const e = JSON.parse(line)
    if (e.event === 'ready') url = e.url
    if (e.event === 'connect') {
      for (const [type, data] of [
        ['variables', { roamDir: '/fixture', subDirs: [] }],
        [
          'graphdata',
          { nodes, links: [{ source: nodes[0].id, target: nodes[1].id, type: 'id' }], tags: [] },
        ],
      ])
        send({ type: 'broadcast', message: { type, data } })
    }
    if (e.event === 'request') {
      const node = e.kind === 'node' && nodes.find((n) => n.id === e.value)
      send({
        type: 'response',
        req: e.req,
        status: node ? 200 : 404,
        mime: 'text/plain; charset=utf-8',
        body: node ? `#+title: ${node.title}\n\n${marker}.\n` : 'Not found',
      })
    }
  })
  return until('fixture helper ready', () => {
    if (child.exitCode !== null) throw Error('helper exited: ' + child.exitCode)
    return url
  })
}
async function launch(url, cleanup) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'orui-firefox-'))
  cleanup.push(() => fs.rm(home, { recursive: true, force: true }))
  const profile = path.join(home, 'profile')
  await fs.mkdir(profile)
  const pac = `function FindProxyForURL(url,host){return /^(?:https?|wss?):\\/\\/${url.host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\//.test(url)?'DIRECT':'PROXY 127.0.0.1:9'}`
  const prefs = {
    'network.proxy.type': 2,
    'network.proxy.autoconfig_url':
      'data:application/x-ns-proxy-autoconfig,' + encodeURIComponent(pac),
    'network.proxy.allow_hijacking_localhost': true,
    'network.proxy.no_proxies_on': '',
    'dom.serviceWorkers.enabled': false,
    'datareporting.policy.dataSubmissionEnabled': false,
  }
  await fs.writeFile(
    path.join(profile, 'user.js'),
    Object.entries(prefs)
      .map(([k, v]) => `user_pref(${JSON.stringify(k)},${JSON.stringify(v)});`)
      .join('\n'),
  )
  const firefox = spawn(
    process.env.FIREFOX || 'firefox',
    [
      '--headless',
      '--no-remote',
      '--profile',
      profile,
      '--remote-debugging-port',
      '0',
      'about:blank',
    ],
    {
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: home,
        XDG_CACHE_HOME: home,
        XDG_DATA_HOME: home,
        XDG_STATE_HOME: home,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  )
  let stderr = '',
    failure
  firefox.stderr.on('data', (d) => (stderr = (stderr + d).slice(-6000)))
  firefox.on('error', (e) => (failure = e))
  const closed = new Promise((resolve) => firefox.once('close', resolve))
  cleanup.push(async () => {
    firefox.kill()
    await closed
  })
  const port = await until('Firefox BiDi listener', () => {
    if (failure) throw failure
    if (firefox.exitCode !== null) throw Error(stderr)
    return stderr.match(/WebDriver BiDi listening on ws:\/\/[^:\s]+:(\d+)/)?.[1]
  })
  const socket = new WS(`ws://127.0.0.1:${port}/session`)
  cleanup.push(() => socket.terminate())
  await once(socket, 'open')
  const errors = [],
    pending = new Map()
  let id = 0
  socket.on('message', (raw) => {
    const e = JSON.parse(raw)
    if (e.method === 'log.entryAdded' && e.params.level === 'error') {
      errors.push(e.params.text)
      console.error('[page error]', e.params.text)
    }
    pending.get(e.id)?.(e)
  })
  function call(method, params = {}) {
    return new Promise((ok, fail) => {
      const key = ++id
      const timeout = setTimeout(() => {
        pending.delete(key)
        fail(Error('BiDi timeout: ' + method))
      }, 15000)
      pending.set(key, (e) => {
        clearTimeout(timeout)
        pending.delete(key)
        e.type === 'error' ? fail(Error(method + ': ' + e.message)) : ok(e.result)
      })
      socket.send(JSON.stringify({ id: key, method, params }))
    })
  }
  const session = await call('session.new', { capabilities: {} })
  await call('session.subscribe', { events: ['log.entryAdded'] })
  const { context } = await call('browsingContext.create', { type: 'tab' })
  const evaluate = async (expression) => {
    const r = await call('script.evaluate', { expression, target: { context }, awaitPromise: true })
    if (r.type === 'exception') throw Error(r.exceptionDetails.text)
    return r.result.value
  }
  await call('browsingContext.navigate', { context, url: url.href, wait: 'interactive' })
  const click = async (x, y) =>
    call('input.performActions', {
      context,
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', x, y },
            { type: 'pause', duration: 180 },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    })
  return { evaluate, click, errors, version: session.capabilities.browserVersion }
}
// Find the thickest painted region (node, not its thin edge) without relying on
// force layout coordinates, JS library internals, or changing the rendering path.
function scan() {
  const c =
    document.querySelector('.force-graph-container canvas') || document.querySelector('canvas')
  if (!c || !c.width || !c.height) return null
  const { width: w, height: h } = c,
    box = c.getBoundingClientRect(),
    ctx = c.getContext('2d')
  const data = new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer)
  const bg = data[0],
    row = new Uint16Array(w)
  let size = 0,
    x = 0,
    y = 0,
    pixels = 0
  for (let j = 0; j < h; j++) {
    let diag = 0
    for (let i = 0; i < w; i++) {
      const old = row[i]
      if (data[j * w + i] !== bg) {
        pixels++
        row[i] = 1 + Math.min(old, diag, i ? row[i - 1] : 0)
        if (row[i] > size) {
          size = row[i]
          x = i
          y = j
        }
      } else row[i] = 0
      diag = old
    }
  }
  return JSON.stringify({
    w,
    h,
    pixels,
    size,
    x: Math.round(box.x + ((x - size / 2 + 1) * box.width) / w),
    y: Math.round(box.y + ((y - size / 2 + 1) * box.height) / h),
  })
}
async function main() {
  const cleanup = []
  try {
    const external = process.argv[2]
    const url = new URL(external || (await fixture(cleanup)))
    assert.ok(
      url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
      'use an isolated loopback fixture URL',
    )
    const titles = external
      ? (process.env.ORUI_TITLES || 'Alpha,Beta').split(',')
      : nodes.map((n) => n.title)
    const expected = external ? process.env.ORUI_MARKER : marker
    const b = await launch(url, cleanup)
    const image = async () => JSON.parse((await b.evaluate(`(${scan})()`)) || 'null')
    const graph = await until('painted graph nodes', async () => {
      const v = await image()
      return v?.size >= 3 && v.pixels >= 20 && v
    })
    await delay(1000)
    const hit = await image()
    await b.click(hit.x, hit.y)
    const title = await until('clicked node heading in sidebar', async () => {
      const headings = JSON.parse(
        await b.evaluate(
          `JSON.stringify([...document.querySelectorAll('h1,h2,h3,[role="heading"]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.innerText.trim()))`,
        ),
      )
      return titles.find((s) => headings.includes(s))
    })
    if (expected)
      await until('fixture preview body', () =>
        b.evaluate(`document.body.innerText.includes(${JSON.stringify(expected)})`),
      )
    assert.deepEqual(b.errors, [])
    console.log(
      JSON.stringify({
        browser: 'Firefox ' + b.version,
        canvas: [graph.w, graph.h],
        nonBackgroundPixels: graph.pixels,
        clickedTitle: title,
        previewVerified: Boolean(expected),
        jsErrors: b.errors,
      }),
    )
  } finally {
    for (const fn of cleanup.reverse()) await fn()
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
