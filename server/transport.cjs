'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { pipeline } = require('node:stream')
const { WebSocketServer, WebSocket } = require('./vendor/ws')
const root = path.resolve(__dirname, '../web/out')
const plain = 'text/plain; charset=utf-8'
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
}

function createTransport({ emit, authorize }) {
  const ws = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false })
  const pending = new Map()
  let serial = 0
  function http(req, res) {
    if (!authorize(req)) return res.writeHead(403).end()
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return res.writeHead(405, { Allow: 'GET, HEAD' }).end()
    const raw = req.url.split('?')[0]
    const api = /^\/(node|img)\/([^/]+)$/.exec(raw)
    if (api) {
      let value
      try {
        value = decodeURIComponent(api[2])
      } catch {
        return res.writeHead(400).end()
      }
      if (value.includes('\0')) return res.writeHead(400).end()
      if (pending.size >= 128) return res.writeHead(503).end()
      const id = ++serial
      const timer = setTimeout(() => {
        pending.delete(id)
        res.writeHead(504).end()
      }, 15000)
      res.once('close', () => {
        clearTimeout(timer)
        pending.delete(id)
      })
      pending.set(id, { res, kind: api[1] })
      emit({ event: 'request', req: id, kind: api[1], value })
      return
    }
    let name
    try {
      name = decodeURIComponent(raw)
    } catch {
      return res.writeHead(400).end()
    }
    if (name === '/') name = '/index.html'
    if (
      !name.startsWith('/') ||
      name.includes('\\') ||
      name.includes('\0') ||
      name
        .slice(1)
        .split('/')
        .some((s) => !s || s.startsWith('.'))
    )
      return res.writeHead(404).end()
    // Reject links out of the trusted, packaged export; no fallback to cwd.
    const file = path.join(root, name)
    fs.realpath(file, (err, target) => {
      if (err || target !== file) return res.writeHead(404).end()
      fs.stat(target, (err, stat) => {
        if (err || !stat.isFile()) return res.writeHead(404).end()
        res.writeHead(200, {
          'Content-Type': mime[path.extname(target)] || 'application/octet-stream',
          'Content-Length': stat.size,
        })
        if (req.method === 'HEAD') return res.end()
        pipeline(fs.createReadStream(target), res, () => {})
      })
    })
  }
  function upgrade(req, socket, head) {
    if (req.url !== '/ws' || req.headers.origin !== `http://${req.headers.host}` || !authorize(req))
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    ws.handleUpgrade(req, socket, head, (client) => {
      client.on('error', () => client.terminate())
      client.on('message', (bytes, binary) => {
        if (binary) return client.close(1003)
        let msg
        try {
          msg = JSON.parse(bytes)
        } catch {
          return
        }
        if (
          !msg ||
          !['open', 'create', 'delete'].includes(msg.command) ||
          !msg.data ||
          typeof msg.data.id !== 'string' ||
          !msg.data.id
        )
          return
        const data = { id: msg.data.id }
        if (msg.command === 'create')
          for (const k of ['title', 'ref'])
            if (typeof msg.data[k] === 'string') data[k] = msg.data[k]
        emit({ event: 'action', command: msg.command, data })
      })
      emit({ event: 'connect' })
    })
  }
  function receive(msg) {
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'broadcast') {
      if (!msg.message || typeof msg.message !== 'object') return
      const text = JSON.stringify(msg.message)
      for (const client of ws.clients)
        if (client.readyState === WebSocket.OPEN) {
          if (client.bufferedAmount > 16 * 1024 * 1024) client.terminate()
          else client.send(text)
        }
    } else if (msg.type === 'response') {
      const p = pending.get(msg.req)
      if (!p) return
      pending.delete(msg.req)
      const status = [200, 404, 500].includes(msg.status) ? msg.status : 500
      const image = p.kind === 'img' && status === 200
      const type =
        image && /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/i.test(msg.mime)
          ? msg.mime
          : image
            ? 'application/octet-stream'
            : plain
      p.res.writeHead(status, {
        'Content-Type': type,
        'Content-Security-Policy': "sandbox; default-src 'none'",
      })
      const body = typeof msg.body === 'string' ? msg.body : ''
      p.res.end(image && msg.encoding === 'base64' ? Buffer.from(body, 'base64') : body)
    }
  }
  function close() {
    for (const { res } of pending.values()) res.destroy()
    pending.clear()
    for (const client of ws.clients) client.terminate()
    ws.close()
  }
  return { http, upgrade, receive, close }
}
module.exports = { createTransport }
