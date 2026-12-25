'use strict'

// WebSocket reads its receive limit (maxFragments) from the dispatcher's
// `webSocketOptions`. Wrappers such as MockAgent must report the wrapped
// agent's limit, and a dispatcher that doesn't provide any must get the
// default limit, not none.
//
// Each test waits for the close code the server observes, so nothing depends
// on timing. If a message gets through instead, the client closes normally
// and the test fails on the close code rather than hanging.

const { test, skip } = require('tap')
const { nodeMajor } = require('../../lib/core/util')

if (nodeMajor < 18) {
  skip('websockets are not supported in node < v18')
  process.exit()
}

const { WebSocketServer } = require('ws')
const {
  Agent,
  MockAgent,
  WebSocket
} = require('../..')

const webSocket = { maxFragments: 8 }

const wrappers = {
  MockAgent: (opts) => {
    const agent = new MockAgent(opts)
    agent.enableNetConnect()
    return agent
  },
  'MockAgent({ agent })': (opts) => {
    const agent = new MockAgent({ agent: new Agent(opts) })
    agent.enableNetConnect()
    return agent
  }
}

// A dispatcher that only implements `dispatch`, so it has no webSocketOptions.
function customDispatcher (t) {
  const agent = new Agent()
  t.teardown(() => agent.close())
  return { dispatch: (opts, handler) => agent.dispatch(opts, handler) }
}

// Starts a server that runs `send(ws)` for each connection and resolves
// `closed` with the close code and reason it receives.
function startServer (t, send) {
  const server = new WebSocketServer({ port: 0 })
  t.teardown(() => server.close())

  const closed = new Promise((resolve) => {
    server.on('connection', (ws) => {
      ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }))
      send(ws)
    })
  })

  return { url: `ws://127.0.0.1:${server.address().port}`, closed }
}

// Resolves with the size of the first message, closing the connection.
function connect (t, url, dispatcher) {
  const ws = new WebSocket(url, { dispatcher })
  t.teardown(() => ws.close())
  return new Promise((resolve) => {
    ws.onmessage = (event) => {
      resolve(event.data.size)
      ws.close()
    }
  })
}

// Writes a binary message of `count` one-byte fragments: `count - 1` binary
// frames with fin=0, then a final continuation frame. Every frame adds a
// fragment to the message being assembled.
function sendFragments (count) {
  return (ws) => {
    const fragment = Buffer.from([0x02, 0x01, 0x61]) // binary, fin=0, "a"
    const frames = new Array(count - 1).fill(fragment)
    frames.push(Buffer.from([0x80, 0x01, 0x61])) // continuation, fin=1, "a"
    ws._socket.write(Buffer.concat(frames))
  }
}

for (const [name, wrap] of Object.entries(wrappers)) {
  test(`${name} applies the wrapped agent's maxFragments`, async (t) => {
    const dispatcher = wrap({ webSocket })
    t.teardown(() => dispatcher.close())
    const server = startServer(t, sendFragments(20))

    connect(t, server.url, dispatcher)
    t.same(await server.closed, { code: 1008, reason: 'Too many message fragments' })
  })

  test(`${name} delivers messages within the wrapped agent's limits`, async (t) => {
    const dispatcher = wrap({ webSocket })
    t.teardown(() => dispatcher.close())
    const server = startServer(t, sendFragments(8))

    t.equal(await connect(t, server.url, dispatcher), 8)
    t.equal((await server.closed).code, 1005)
  })
}

test('a dispatcher without webSocketOptions gets the default maxFragments', async (t) => {
  // One more than the default of 131072.
  const server = startServer(t, sendFragments(131073))

  connect(t, server.url, customDispatcher(t))
  t.same(await server.closed, { code: 1008, reason: 'Too many message fragments' })
})

test('an explicit 0 still disables the limit through a wrapper', async (t) => {
  const dispatcher = wrappers.MockAgent({ webSocket: { maxFragments: 0 } })
  t.teardown(() => dispatcher.close())
  // More fragments than the default limit, so a 0 replaced by the default
  // would fail this.
  const server = startServer(t, sendFragments(131073))

  t.equal(await connect(t, server.url, dispatcher), 131073)
  t.equal((await server.closed).code, 1005)
})
