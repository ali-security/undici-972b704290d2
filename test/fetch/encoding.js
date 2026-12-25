'use strict'

const { test, skip } = require('tap')
const { createServer } = require('http')
const { createServer: createNetServer } = require('net')
const { once } = require('events')
const { fetch, Client } = require('../..')
const { createBrotliCompress, createGzip, createDeflate, gzipSync } = require('zlib')
const { nodeMajor, nodeMinor } = require('../../lib/core/util')

if (nodeMajor < 16 || (nodeMajor === 16 && nodeMinor < 8)) {
  skip('fetch is not supported in node < v16.8.0')
  process.exit()
}

test('content-encoding header is case-iNsENsITIve', async (t) => {
  const contentCodings = 'GZiP, bR'
  const text = 'Hello, World!'

  const server = createServer((req, res) => {
    const gzip = createGzip()
    const brotli = createBrotliCompress()

    res.setHeader('Content-Encoding', contentCodings)
    res.setHeader('Content-Type', 'text/plain')

    brotli.pipe(gzip).pipe(res)

    brotli.write(text)
    brotli.end()
  }).listen(0, '127.0.0.1')

  t.teardown(server.close.bind(server))
  await once(server, 'listening')

  const response = await fetch(`http://127.0.0.1:${server.address().port}`, { keepalive: false })

  t.equal(await response.text(), text)
  t.equal(response.headers.get('content-encoding'), contentCodings)
})

test('response decompression according to content-encoding should be handled in a correct order', async (t) => {
  const contentCodings = 'deflate, gzip'
  const text = 'Hello, World!'

  const server = createServer((req, res) => {
    const gzip = createGzip()
    const deflate = createDeflate()

    res.setHeader('Content-Encoding', contentCodings)
    res.setHeader('Content-Type', 'text/plain')

    gzip.pipe(deflate).pipe(res)

    gzip.write(text)
    gzip.end()
  }).listen(0, '127.0.0.1')

  t.teardown(server.close.bind(server))
  await once(server, 'listening')

  const response = await fetch(`http://127.0.0.1:${server.address().port}`, { keepalive: false })

  t.equal(await response.text(), text)
})

// CVE fix: Limit the number of content-encodings to prevent resource exhaustion
// Similar to urllib3 (GHSA-gm62-xv2j-4w53) and curl (CVE-2022-32206)
const MAX_CONTENT_ENCODINGS = 5

function createEncodingChainServer (t, coding, bodyFor) {
  const server = createServer((req, res) => {
    const encodingCount = parseInt(req.headers['x-encoding-count'] || '1', 10)
    const encodings = Array(encodingCount).fill(coding).join(', ')

    res.writeHead(200, {
      'Content-Encoding': encodings,
      'Content-Type': 'text/plain'
    })
    res.end(bodyFor(encodingCount))
  }).listen(0, '127.0.0.1')

  t.teardown(server.close.bind(server))

  return server
}

function gzipTimes (text, times) {
  let body = Buffer.from(text)
  for (let i = 0; i < times; i++) {
    body = gzipSync(body)
  }
  return body
}

test(`should allow exactly ${MAX_CONTENT_ENCODINGS} content-encodings`, async (t) => {
  t.plan(2)

  const server = createEncodingChainServer(t, 'identity', () => 'test')
  await once(server, 'listening')

  const response = await fetch(`http://127.0.0.1:${server.address().port}`, {
    keepalive: false,
    headers: { 'x-encoding-count': String(MAX_CONTENT_ENCODINGS) }
  })

  t.equal(response.status, 200)
  // identity encoding is a no-op, so the body should be passed through
  t.equal(await response.text(), 'test')
})

test(`should reject more than ${MAX_CONTENT_ENCODINGS} content-encodings`, async (t) => {
  t.plan(1)

  const server = createEncodingChainServer(t, 'identity', () => 'test')
  await once(server, 'listening')

  try {
    await fetch(`http://127.0.0.1:${server.address().port}`, {
      keepalive: false,
      headers: { 'x-encoding-count': String(MAX_CONTENT_ENCODINGS + 1) }
    })
    t.fail('fetch should have rejected')
  } catch (err) {
    t.ok(err.cause && err.cause.message.includes('content-encoding'))
  }
})

test('should reject excessive content-encoding chains', async (t) => {
  t.plan(1)

  const server = createEncodingChainServer(t, 'identity', () => 'test')
  await once(server, 'listening')

  try {
    await fetch(`http://127.0.0.1:${server.address().port}`, {
      keepalive: false,
      headers: { 'x-encoding-count': '100' }
    })
    t.fail('fetch should have rejected')
  } catch (err) {
    t.ok(err.cause && err.cause.message.includes('content-encoding'))
  }
})

test(`should decode exactly ${MAX_CONTENT_ENCODINGS} gzip content-encodings`, async (t) => {
  t.plan(2)

  const server = createEncodingChainServer(t, 'gzip', (count) => gzipTimes('test', count))
  await once(server, 'listening')

  const response = await fetch(`http://127.0.0.1:${server.address().port}`, {
    keepalive: false,
    headers: { 'x-encoding-count': String(MAX_CONTENT_ENCODINGS) }
  })

  t.equal(response.status, 200)
  t.equal(await response.text(), 'test')
})

test('should reject excessive gzip content-encoding chains', async (t) => {
  t.plan(2)

  const server = createEncodingChainServer(t, 'gzip', (count) => gzipTimes('test', count))
  await once(server, 'listening')

  for (const count of [MAX_CONTENT_ENCODINGS + 1, 100]) {
    try {
      await fetch(`http://127.0.0.1:${server.address().port}`, {
        keepalive: false,
        headers: { 'x-encoding-count': String(count) }
      })
      t.fail('fetch should have rejected')
    } catch (err) {
      t.ok(err.cause && err.cause.message.includes(`too many content-encodings in response: ${count}`))
    }
  }
})

test('should handle an early close after rejecting excessive content-encodings', async (t) => {
  t.plan(1)

  const response = Buffer.from(
    'HTTP/1.1 200 OK\r\n' +
    `Content-Encoding: ${Array(MAX_CONTENT_ENCODINGS + 1).fill('gzip').join(', ')}\r\n` +
    'Content-Length: 1\r\n' +
    'Connection: close\r\n\r\n'
  )
  let resolveSocketClosed
  const socketClosed = new Promise((resolve) => {
    resolveSocketClosed = resolve
  })
  const earlyCloseServer = createNetServer((socket) => {
    socket.once('close', resolveSocketClosed)
    socket.once('data', () => socket.end(response))
  })
  t.teardown(earlyCloseServer.close.bind(earlyCloseServer))

  await once(earlyCloseServer.listen(0, '127.0.0.1'), 'listening')

  const client = new Client(`http://127.0.0.1:${earlyCloseServer.address().port}`)
  t.teardown(client.close.bind(client))

  try {
    await fetch(`http://127.0.0.1:${earlyCloseServer.address().port}`, {
      dispatcher: client
    })
    t.fail('fetch should have rejected')
  } catch (err) {
    t.ok(err.cause && err.cause.message.includes('content-encoding'))
  }
  await socketClosed
})
