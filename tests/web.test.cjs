const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const web = path.resolve(__dirname, '../web')
const out = path.join(web, 'out')
const read = (p) => fs.readFileSync(p, 'utf8')
function files(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((f) => (f.isDirectory() ? files(path.join(dir, f.name)) : path.join(dir, f.name)))
}

test('export is self-contained and does not ship the old note-caching worker or fixed ports', () => {
  const all = files(out)
  assert.ok(
    !all.some((p) => /\/(sw\.js|workbox-[^/]+\.js)$/.test(p)),
    'removed upstream Workbox note caching',
  )
  const html = read(path.join(out, 'index.html'))
  for (const [_, url] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    assert.ok(!/^\w+:|^\/\//.test(url), `external resource ${url}`)
    assert.ok(fs.existsSync(path.join(out, url)), url)
  }
  const bundle = all
    .filter((p) => p.endsWith('.js'))
    .map(read)
    .join('\n')
  assert.ok(!/localhost:3590[13]|cdn\.aframe\.io|fonts\.googleapis\.com|Open in Emacs/.test(bundle))
  for (const label of [
    'Open in Neovim',
    'Graph coloring',
    'Exit local mode',
    'Create node',
    'Delete node',
  ])
    assert.ok(bundle.includes(label), label)
})

test('export ships the frontend notices unchanged', () => {
  const name = 'THIRD-PARTY-NOTICES.txt'
  const notices = read(path.join(web, 'public', name))
  assert.equal(read(path.join(out, name)), notices)
  for (const required of ['Facebook, Inc.', 'katex@0.13.24', 'SIL OPEN FONT LICENSE', 'Reserved Font Name KaTeX_AMS']) {
    assert.ok(notices.includes(required), required)
  }
})

test('client uses the current HTTP(S) origin and encodes each path component exactly once', () => {
  assert.ok(fs.existsSync(path.join(web, 'util/bridge.js')), 'shared client transport exists')
  const { socketUrl, noteUrl, imageUrl } = require('../web/util/bridge')
  assert.equal(socketUrl({ protocol: 'http:', host: '127.0.0.1:41234' }), 'ws://127.0.0.1:41234/ws')
  assert.equal(socketUrl({ protocol: 'https:', host: '[::1]:8000' }), 'wss://[::1]:8000/ws')
  assert.equal(noteUrl('a /%#?'), '/node/a%20%2F%25%23%3F')
  assert.equal(imageUrl('./my pic#1.png', '/notes/a.org'), '/img/%2Fnotes%2Fmy%20pic%231.png')
  assert.equal(imageUrl('file:/notes/a%20b.png', '/notes/a.org'), '/img/%2Fnotes%2Fa%2520b.png')
  for (const src of [
    'https://elsewhere.test/img',
    '//outside.test/image',
    'data:image/png,123',
    'file://outside.test/a.png',
    'blob:abc',
  ])
    assert.equal(imageUrl(src, '/notes/a.org'), null, src)
})

test('all generated assets are served byte-for-byte by the authenticated helper', async (t) => {
  const { spawn } = require('node:child_process')
  const { once } = require('node:events')
  const server = spawn(process.execPath, [path.join(web, '../server/main.cjs'), '0'])
  t.after(() => server.stdin.end())
  const events = require('node:readline').createInterface({ input: server.stdout })
  const { url } = JSON.parse((await once(events, 'line'))[0])
  const [login] = await once(
    require('node:http').get(url, {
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
  const headers = { cookie: login.headers['set-cookie'][0].split(';')[0] }
  for (const p of files(out)) {
    const asset = '/' + path.relative(out, p).split(path.sep).join('/')
    const res = await fetch(new URL(asset, url), { headers })
    assert.equal(res.status, 200, asset)
    assert.ok(fs.readFileSync(p).equals(Buffer.from(await res.arrayBuffer())), asset)
    if (p.endsWith('.css')) {
      for (const [, ref] of read(p).matchAll(/url\(["']?([^)'"\s]+)["']?\)/g)) {
        if (ref.startsWith('data:')) continue
        const target = new URL(ref, new URL(asset, url))
        assert.equal(target.origin, new URL(url).origin)
        assert.ok(fs.existsSync(path.join(out, target.pathname)), ref)
      }
    }
  }
})
