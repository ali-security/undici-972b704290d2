'use strict'

const { test, skip } = require('tap')
const { nodeMajor } = require('../../lib/core/util')

if (nodeMajor < 18) {
  skip('websockets are not supported in node < v18')
  process.exit()
}

const { WebSocketServer } = require('ws')
const { WebSocket, Agent } = require('../..')
const diagnosticsChannel = require('diagnostics_channel')

test('Fragmented frame with a ping frame in the middle of it', (t) => {
  t.plan(2)

  const server = new WebSocketServer({ port: 0 })

  server.on('connection', (ws) => {
    const socket = ws._socket

    socket.write(Buffer.from([0x01, 0x03, 0x48, 0x65, 0x6c])) // Text frame "Hel"
    socket.write(Buffer.from([0x89, 0x05, 0x48, 0x65, 0x6c, 0x6c, 0x6f])) // ping "Hello"
    socket.write(Buffer.from([0x80, 0x02, 0x6c, 0x6f])) // Text frame "lo"
  })

  t.teardown(() => {
    for (const client of server.clients) {
      client.close()
    }

    server.close()
  })

  const ws = new WebSocket(`ws://localhost:${server.address().port}`)

  ws.addEventListener('message', ({ data }) => {
    t.same(data, 'Hello')

    ws.close()
  })

  diagnosticsChannel.channel('undici:websocket:ping').subscribe(
    ({ payload }) => t.same(payload, Buffer.from('Hello'))
  )
})

const TEXT = 0x1
const CONTINUATION = 0x0

/**
 * Builds an unmasked server -> client data frame (payload <= 125 bytes).
 * @param {boolean} fin
 * @param {number} opcode
 * @param {Buffer} [payload]
 */
function frame (fin, opcode, payload = Buffer.alloc(0)) {
  return Buffer.concat([
    Buffer.from([(fin ? 0x80 : 0x00) | opcode, payload.length]),
    payload
  ])
}

/**
 * A fragmented message of `count` non-final frames, terminated by a final
 * continuation frame carrying "a". Every non-final frame is a text frame
 * with fin=0: each one adds a fragment to the message being assembled, so a
 * client without a fragment limit buffers all of them and then delivers
 * the message.
 * @param {number} count
 * @param {Buffer} [payload]
 */
function fragmentedMessage (count, payload) {
  const fragment = frame(false, TEXT, payload)
  const frames = new Array(count).fill(fragment)
  frames.push(frame(true, CONTINUATION, Buffer.from('a')))
  return Buffer.concat(frames)
}

// Starts a server that writes `data` to each connection's socket and
// resolves `closed` with the close code and reason it receives.
function startServer (t, data) {
  const server = new WebSocketServer({ port: 0 })
  t.teardown(() => server.close())

  const closed = new Promise((resolve) => {
    server.on('connection', (ws) => {
      ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }))
      ws._socket.write(data)
    })
  })

  return { url: `ws://127.0.0.1:${server.address().port}`, closed }
}

// Resolves with the first message (and closes the connection normally, so a
// message that gets through fails the test on the close code rather than
// hanging), or with the close event if the connection is closed first.
function connect (t, url, dispatcher) {
  const ws = new WebSocket(url, dispatcher ? { dispatcher } : undefined)
  t.teardown(() => ws.close())

  return new Promise((resolve) => {
    let errored = false

    ws.addEventListener('error', () => {
      errored = true
    })

    ws.addEventListener('message', ({ data }) => {
      resolve({ message: data })
      ws.close()
    })

    ws.addEventListener('close', ({ code }) => {
      resolve({ code, errored })
    })
  })
}

test('Too many fragments (uncompressed)', async (t) => {
  const agent = new Agent({
    webSocket: {
      maxFragments: 3
    }
  })
  t.teardown(() => agent.close())

  const server = startServer(t, fragmentedMessage(4, Buffer.from('a')))
  const client = connect(t, server.url, agent)

  t.same(await server.closed, { code: 1008, reason: 'Too many message fragments' })
  t.same(await client, { code: 1006, errored: true })
})

test('Empty first fragment followed by non-empty continuation delivers the message', (t) => {
  // RFC 6455 §5.4 allows zero-byte fragments. A conforming server that opens
  // a fragmented message with an empty frame must be honored: the parser must
  // recognize the in-progress fragmented message when the continuation arrives.
  t.plan(1)

  const server = new WebSocketServer({ port: 0 })

  server.on('connection', (ws) => {
    ws.send('', { fin: false })
    ws.send('hello', { fin: true })
  })

  t.teardown(() => {
    for (const client of server.clients) {
      client.close()
    }

    server.close()
  })

  const ws = new WebSocket(`ws://localhost:${server.address().port}`)

  ws.addEventListener('message', ({ data }) => {
    t.equal(data, 'hello')

    ws.close()
  })
})

test('Too many empty fragments triggers close 1008', async (t) => {
  const agent = new Agent({
    webSocket: {
      maxFragments: 3
    }
  })
  t.teardown(() => agent.close())

  // Text frames with fin=0 and len=0
  const server = startServer(t, fragmentedMessage(4))
  const client = connect(t, server.url, agent)

  t.same(await server.closed, { code: 1008, reason: 'Too many message fragments' })
  t.same(await client, { code: 1006, errored: true })
})

test('Fragments within maxFragments deliver the message', async (t) => {
  const agent = new Agent({
    webSocket: {
      maxFragments: 8
    }
  })
  t.teardown(() => agent.close())

  // 7 fragments plus the final continuation frame: 8 fragments in total.
  const server = startServer(t, Buffer.concat([
    ...new Array(7).fill(frame(false, TEXT, Buffer.from('a'))),
    frame(true, CONTINUATION, Buffer.from('a'))
  ]))
  const client = connect(t, server.url, agent)

  t.same(await client, { message: 'aaaaaaaa' })
  t.equal((await server.closed).code, 1005)
})

test('The global dispatcher applies the default maxFragments', async (t) => {
  // One more than the default of 131072.
  const server = startServer(t, fragmentedMessage(131073))
  const client = connect(t, server.url)

  t.same(await server.closed, { code: 1008, reason: 'Too many message fragments' })
  t.same(await client, { code: 1006, errored: true })
})
