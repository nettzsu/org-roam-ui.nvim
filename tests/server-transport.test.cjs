'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')
const WebSocket = require('../server/vendor/ws')

// Exercise the transport independently of the launcher. Access is explicitly
// granted to this test client only, after the listener's origin is known.
async function app(t, options = {}) {
  const file = path.resolve(__dirname, '../server/transport.cjs')
  assert.ok(fs.existsSync(file), 'transport is missing')
  const { createTransport } = require(file)
  let origin
  const items = [],
    waiters = []
  const transport = createTransport({
    ...options,
    emit(value) {
      const take = waiters.shift()
      if (take) take(value)
      else items.push(value)
    },
    authorize(req) {
      return req.headers['x-test-client'] === 'yes'
    },
  })
  const server = http.createServer(transport.http)
  server.on('upgrade', transport.upgrade)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
  t.after(() => {
    transport.close()
    server.closeAllConnections()
    server.close()
  })
  function client(name = '/ws', headers = { 'x-test-client': 'yes' }) {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + name, { headers, origin })
    ws.on('error', () => {})
    t.after(() => ws.terminate())
    return ws
  }
  return {
    origin,
    client,
    transport,
    next: () =>
      items.length ? Promise.resolve(items.shift()) : new Promise((r) => waiters.push(r)),
  }
}

test('only an authorized upgrade on /ws emits connect', { timeout: 3000 }, async (t) => {
  const s = await app(t)
  for (const [name, headers] of [
    ['/ws', {}],
    ['/other', { 'x-test-client': 'yes' }],
  ]) {
    const err = once(s.client(name, headers), 'error')
    assert.match((await err)[0].message, /Unexpected server response: (403|404)/)
  }
  const ws = s.client()
  await once(ws, 'open')
  assert.deepEqual(await s.next(), { event: 'connect' })
})
