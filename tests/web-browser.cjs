// Optional real-browser integration test: electron tests/web-browser.cjs
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roam-browser-'))
app.setPath('userData', tmp)
app.commandLine.appendSwitch('enable-unsafe-swiftshader')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let server
async function run() {
  await app.whenReady()
  server = spawn('node', [path.resolve(__dirname, '../server/main.cjs'), '0'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
  const next = async () => {
    const m = JSON.parse((await lines.next()).value)
    console.log('helper:', m.event, m.kind || '')
    return m
  }
  const send = (msg) => server.stdin.write(JSON.stringify(msg) + '\n')
  const { url } = await next()
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 750,
    webPreferences: { backgroundThrottling: false, sandbox: true },
  })
  const wc = win.webContents,
    js = (expr) => wc.executeJavaScript(expr)
  const errors = [],
    remote = []
  wc.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message)
  })
  wc.session.webRequest.onBeforeRequest((d, cb) => {
    const external = /^https?:/.test(d.url) && new URL(d.url).origin !== new URL(url).origin
    if (external) remote.push(d.url)
    cb({ cancel: external })
  })
  async function wait(expr) {
    for (let i = 0; i < 150; i++) {
      if (await js(`Boolean(${expr})`)) return
      await sleep(100)
    }
    throw Error(
      `Missing ${expr}; browser errors: ${errors.join('; ')}; page: ${(await js('document.body.innerText')).slice(0, 400)}`,
    )
  }
  await win.loadURL(url)
  assert.equal((await next()).event, 'connect')
  const node = {
    id: 'a /%#?',
    file: '/notes/a.org',
    title: 'Browser fixture',
    level: 0,
    pos: 1,
    properties: {},
    tags: [],
    olp: null,
  }
  send({
    type: 'broadcast',
    message: { type: 'graphdata', data: { nodes: [node], links: [], tags: [] } },
  })
  await wait(`document.querySelector('.force-graph-container canvas')`)
  // The graph centres this single node; render actual mouse events, not React internals.
  await sleep(1500)
  const [x, y] = await js(
    `(() => {const r=document.querySelector('.force-graph-container canvas').getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()`,
  )
  console.log(
    'graph target:',
    x,
    y,
    await js(`document.elementFromPoint(${x},${y})?.tagName`),
    'errors:',
    errors,
  )
  wc.sendInputEvent({ type: 'mouseMove', x, y })
  await sleep(150)
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  const note = await next()
  assert.equal(note.kind, 'node')
  assert.equal(note.value, node.id)
  send({
    type: 'response',
    req: note.req,
    status: 200,
    mime: 'text/plain',
    body: '* Preview fixture\n[[file:my pic.png]]',
  })
  await wait(`document.body.innerText.includes('Preview fixture')`)
  const image = await next()
  assert.equal(image.kind, 'img')
  assert.equal(image.value, '/notes/my pic.png')
  send({
    type: 'response',
    req: image.req,
    status: 200,
    mime: 'image/png',
    encoding: 'base64',
    body: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  })
  await wait(`document.querySelector('img[src^="/img/"]')?.naturalWidth === 1`)
  await js(`document.querySelector('[aria-label="Settings"]')?.click()`)
  const toggle = (label) =>
    `Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(label)})`
  await wait(toggle('2D'))
  await js(toggle('2D') + '.click()')
  await wait(`document.querySelector('.scene-container canvas') && ${toggle('3D')}`)
  await js(toggle('3D') + '.click()')
  await wait(`document.querySelector('.force-graph-container canvas')`)
  assert.deepEqual(remote, [])
  assert.deepEqual(errors, [])
  assert.equal(await js('navigator.serviceWorker.getRegistrations().then(rs=>rs.length)'), 0)
  console.log(
    'PASS real browser: authenticated WS, 2D node click, sidebar preview and image, 3D and back, no external requests or service workers',
  )
}
const timer = setTimeout(() => finish(new Error('Browser integration timed out')), 35000)
function finish(err) {
  clearTimeout(timer)
  if (server) server.stdin.end()
  if (err) console.error(err)
  app.exit(err ? 1 : 0)
}
app.on('quit', () => fs.rmSync(tmp, { recursive: true, force: true }))
run().then(() => finish(), finish)
