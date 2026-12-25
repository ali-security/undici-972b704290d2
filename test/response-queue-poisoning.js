'use strict'

const { test } = require('tap')
const { once } = require('events')
const { createServer } = require('net')
const { Client } = require('..')

function readBody (body) {
  return new Promise((resolve, reject) => {
    let data = ''
    body.setEncoding('latin1')
    body.on('data', chunk => { data += chunk })
    body.on('end', () => resolve(data))
    body.on('error', reject)
  })
}

const unsolicitedResponse =
  'HTTP/1.1 200 OK\r\n' +
  'Poison-Free-Socket: true\r\n' +
  'Connection: keep-alive\r\n' +
  'Keep-Alive: timeout=300\r\n' +
  'Content-Length: 0\r\n' +
  '\r\n'

function keepAliveResponse (path) {
  return (
    'HTTP/1.1 200 OK\r\n' +
    'Connection: keep-alive\r\n' +
    'Keep-Alive: timeout=300\r\n' +
    `Content-Length: ${path.length}\r\n` +
    '\r\n' +
    path
  )
}

function requestPath (chunk) {
  return chunk.toString('latin1').split(' ')[1]
}

test('should not reuse an idle socket with buffered unsolicited response bytes', async (t) => {
  let responses = 0

  const server = createServer((socket) => {
    socket.on('data', () => {
      if (responses++ === 0) {
        socket.write(
          'HTTP/1.1 200 OK\r\n' +
          'Connection: keep-alive\r\n' +
          'Keep-Alive: timeout=300\r\n' +
          'Content-Length: 9\r\n' +
          '\r\n' +
          '/request1' +
          'HTTP/1.1 200 OK\r\n' +
          'Poison-Free-Socket: true\r\n' +
          'Connection: keep-alive\r\n' +
          'Keep-Alive: timeout=300\r\n' +
          'Content-Length: 0\r\n' +
          '\r\n'
        )
      } else {
        socket.end(
          'HTTP/1.1 200 OK\r\n' +
          'Connection: close\r\n' +
          'Content-Length: 9\r\n' +
          '\r\n' +
          '/request2'
        )
      }
    })
  })
  t.teardown(server.close.bind(server))

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const client = new Client(`http://127.0.0.1:${server.address().port}`, {
    keepAliveTimeout: 300e3
  })
  t.teardown(client.close.bind(client))

  // The poisoned socket must be torn down before the next request is sent.
  const disconnected = once(client, 'disconnect')

  const response1 = await client.request({ path: '/request1', method: 'GET' })
  t.equal(await readBody(response1.body), '/request1')
  await disconnected

  const response2 = await client.request({ path: '/request2', method: 'GET' })
  t.equal(response2.headers['poison-free-socket'], undefined)
  t.equal(await readBody(response2.body), '/request2')
})

test('should not match unsolicited response bytes with a request queued behind the in-flight one', async (t) => {
  let connections = 0

  const server = createServer((socket) => {
    const connection = connections++
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      const path = requestPath(chunk)
      if (connection === 0 && path === '/request1') {
        // Answer request 1 and append an unsolicited response in the same
        // write while request 2 is still queued on the client.
        socket.write(keepAliveResponse(path) + unsolicitedResponse)
      } else {
        socket.write(keepAliveResponse(path))
      }
    })
  })
  t.teardown(server.close.bind(server))

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const client = new Client(`http://127.0.0.1:${server.address().port}`, {
    keepAliveTimeout: 300e3,
    pipelining: 1
  })
  t.teardown(client.destroy.bind(client))

  const request1 = client.request({ path: '/request1', method: 'GET' })
  const request2 = client.request({ path: '/request2', method: 'GET' })

  const response1 = await request1
  t.equal(await readBody(response1.body), '/request1')

  const response2 = await request2
  t.equal(response2.headers['poison-free-socket'], undefined)
  t.equal(await readBody(response2.body), '/request2')
  t.equal(connections, 2, 'the poisoned socket is not reused')
})

test('should not write a request on an idle socket that just received an unsolicited response', async (t) => {
  let connections = 0
  let evilSocket = null

  const server = createServer((socket) => {
    if (connections++ === 0) {
      evilSocket = socket
    }
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      socket.write(keepAliveResponse(requestPath(chunk)))
    })
  })
  t.teardown(server.close.bind(server))

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const client = new Client(`http://127.0.0.1:${server.address().port}`, {
    keepAliveTimeout: 300e3
  })
  t.teardown(client.destroy.bind(client))

  const response1 = await client.request({ path: '/request1', method: 'GET' })
  t.equal(await readBody(response1.body), '/request1')

  // Send the unsolicited response and dispatch the next request from the
  // same timer callback: the bytes are already queued on the client socket,
  // but they are only read in the poll phase that follows.
  await new Promise((resolve) => setTimeout(resolve, 10))
  evilSocket.write(unsolicitedResponse)
  const response2 = await client.request({ path: '/request2', method: 'GET' })

  t.equal(response2.headers['poison-free-socket'], undefined)
  t.equal(await readBody(response2.body), '/request2')
  t.equal(connections, 2, 'the poisoned socket is not reused')
})
