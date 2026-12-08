'use strict'
const http = require('node:http')
const { randomBytes } = require('node:crypto')
const readline = require('node:readline')
const { createTransport } = require('./transport.cjs')

const launch = '/launch/' + randomBytes(32).toString('hex')
const secret = randomBytes(32).toString('hex')
let origin, host, cookie
function trusted(req) {
  const h = req.headers
  if (h.host !== host || (h.origin !== undefined && h.origin !== origin)) return false
  if (h.referer !== undefined) {
    try {
      if (new URL(h.referer).origin !== origin) return false
    } catch {
      return false
    }
  }
  return [undefined, 'none', 'same-origin'].includes(h['sec-fetch-site'])
}
function emit(event) {
  process.stdout.write(JSON.stringify(event) + '\n')
}
const transport = createTransport({
  emit,
  authorize(req) {
    return trusted(req) && (req.headers.cookie || '').split(';').some((c) => c.trim() === cookie)
  },
})
const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  if (req.url === launch) {
    const h = req.headers
    if (
      !trusted(req) ||
      req.method !== 'GET' ||
      ![undefined, 'document'].includes(h['sec-fetch-dest']) ||
      ![undefined, 'navigate'].includes(h['sec-fetch-mode'])
    )
      return res.writeHead(403).end()
    return res
      .writeHead(303, {
        Location: '/',
        'Set-Cookie': cookie + '; Path=/; HttpOnly; SameSite=Strict',
      })
      .end()
  }
  transport.http(req, res)
})
server.on('upgrade', transport.upgrade)
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  transport.receive(msg)
})
function stop() {
  transport.close()
  server.close()
  server.closeAllConnections()
}
input.once('close', stop)
server.on('error', (error) => {
  console.error(error.message)
  process.exit(1)
})
server.listen(Number(process.argv[2] || 0), '127.0.0.1', () => {
  host = `127.0.0.1:${server.address().port}`
  origin = `http://${host}`
  cookie = `org_roam_ui_${server.address().port}=${secret}`
  emit({ event: 'ready', url: origin + launch })
})
