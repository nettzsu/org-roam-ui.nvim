'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const readline = require('node:readline')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const http = require('node:http')

const main = path.resolve(__dirname, '../server/main.cjs')

test('ships a standalone ws client/server and its upstream license', () => {
  const vendor = path.resolve(__dirname, '../server/vendor/ws')
  assert.ok(fs.existsSync(path.join(vendor, 'LICENSE')), 'missing vendored ws license')
  assert.match(
    fs.readFileSync(path.join(vendor, 'LICENSE'), 'utf8'),
    /Permission is hereby granted/,
  )
  const ws = require(vendor)
  assert.equal(typeof ws.WebSocket, 'function')
  assert.equal(typeof ws.WebSocketServer, 'function')
})

async function start(t, script = main) {
  const child = spawn(process.execPath, [script, '0'], { cwd: os.tmpdir() })
  t.after(() => child.kill('SIGKILL'))
  const exit = once(child, 'close')
  let errors = ''
  child.stderr.on('data', (b) => {
    errors += b
  })
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function next() {
    const line = await lines.next()
    assert.equal(line.done, false, `helper ended before event: ${errors}`)
    return JSON.parse(line.value)
  }
  const { event, url } = await next()
  assert.equal(event, 'ready')
  return {
    child,
    next,
    exit,
    url: new URL(url),
    send(m) {
      child.stdin.write(JSON.stringify(m) + '\n')
    },
  }
}

test(
  'reports its actual loopback launch URL from an unrelated cwd and exits on stdin EOF',
  { timeout: 5000 },
  async (t) => {
    const s = await start(t)
    assert.equal(s.url.protocol, 'http:')
    assert.equal(s.url.hostname, '127.0.0.1')
    assert.ok(Number(s.url.port) > 0)
    s.child.stdin.end()
    assert.deepEqual(await s.exit, [0, null])
  },
)

function get(s, target, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: s.url.hostname, port: s.url.port, path: target, method, headers, agent: false },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
        )
      },
    )
    req.on('error', reject).end()
  })
}
async function login(s) {
  const r = await get(s, s.url.pathname, {
    'sec-fetch-site': 'none',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
  })
  assert.equal(r.status, 303)
  assert.equal(r.headers.location, '/')
  assert.equal(r.headers['referrer-policy'], 'no-referrer')
  const [cookie] = r.headers['set-cookie']
  assert.match(cookie, /; HttpOnly/i)
  assert.match(cookie, /; SameSite=Strict/i)
  return cookie.split(';')[0]
}
test(
  'only the random launch URL in a trusted document navigation establishes a session',
  { timeout: 5000 },
  async (t) => {
    const s = await start(t)
    assert.match(s.url.pathname, /^\/launch\/[0-9a-f]{64}$/)
    for (const headers of [
      { host: 'other.test' },
      { origin: 'http://other.test' },
      { referer: 'http://other.test/' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-dest': 'iframe' },
      { 'sec-fetch-mode': 'cors' },
    ]) {
      const r = await get(s, s.url.pathname, headers)
      assert.equal(r.status, 403)
      assert.equal(r.headers['set-cookie'], undefined)
    }
    await login(s)
    assert.equal((await get(s, '/')).status, 403)
    assert.equal((await get(s, '/launch/wrong')).status, 403)
  },
)

test(
  'authenticated browser reads the export, exchanges actions and previews with the editor',
  { timeout: 6000 },
  async (t) => {
    const s = await start(t),
      cookie = await login(s)
    const page = await get(s, '/', { cookie })
    assert.equal(page.status, 200)
    assert.deepEqual(page.body, fs.readFileSync(path.resolve(__dirname, '../web/out/index.html')))
    assert.equal((await get(s, '/server/main.cjs', { cookie })).status, 404)
    assert.equal((await get(s, '/', { cookie, origin: 'http://elsewhere.test' })).status, 403)
    const WS = require('../server/vendor/ws')
    const socketUrl = s.url.origin.replace('http:', 'ws:') + '/ws'
    for (const opts of [
      { headers: { cookie } },
      { headers: { cookie }, origin: 'http://other.test' },
      { origin: s.url.origin },
    ]) {
      const [error] = await once(new WS(socketUrl, opts), 'error')
      assert.match(error.message, /403/)
    }
    const ws = new WS(socketUrl, { headers: { cookie }, origin: s.url.origin })
    t.after(() => ws.terminate())
    await once(ws, 'open')
    assert.deepEqual(await s.next(), { event: 'connect' })
    ws.send(JSON.stringify({ command: 'open', data: { id: 'xyz' } }))
    assert.deepEqual(await s.next(), { event: 'action', command: 'open', data: { id: 'xyz' } })
    const message = { type: 'graphdata', data: { nodes: [], links: [] } },
      received = once(ws, 'message')
    s.send({ type: 'broadcast', message })
    assert.deepEqual(JSON.parse((await received)[0]), message)
    for (const [kind, value, body, mime, encoding, status] of [
      ['node', 'a /%#?', '* Héllo\n', 'text/plain; charset=utf-8', undefined, 200],
      ['img', '/notes/a%20b.png', 'AAEC/w==', 'image/png', 'base64', 200],
      ['node', 'missing', 'Not found', 'text/plain; charset=utf-8', undefined, 404],
    ]) {
      const response = get(s, `/${kind}/${encodeURIComponent(value)}`, { cookie })
      const event = await s.next()
      assert.deepEqual(event, { event: 'request', req: event.req, kind, value })
      s.send({ type: 'response', req: event.req, status, body, mime, encoding })
      const r = await response
      assert.equal(r.status, status)
      assert.equal(r.headers['content-type'], mime)
      assert.deepEqual(r.body, Buffer.from(body, encoding))
    }
    s.child.stdin.end()
    assert.deepEqual(await s.exit, [0, null])
  },
)
