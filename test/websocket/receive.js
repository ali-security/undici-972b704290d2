'use strict'

const { test, skip } = require('tap')
const { nodeMajor } = require('../../lib/core/util')

if (nodeMajor < 18) {
  skip('websockets are not supported in node < v18')
  process.exit()
}

const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')

test('Receiving a frame with a payload length > 2^31-1 bytes', (t) => {
  t.plan(1)

  const server = new WebSocketServer({ port: 0 })

  server.on('connection', (ws) => {
    const socket = ws._socket

    socket.write(Buffer.from([0x81, 0x7F, 0xCA, 0xE5, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00]))
  })

  const ws = new WebSocket(`ws://localhost:${server.address().port}`)

  t.teardown(() => {
    ws.close()
    server.close()
  })

  ws.onmessage = t.fail

  ws.addEventListener('error', (event) => {
    t.type(event.error, Error) // error event is emitted
  })
})

test('Receiving a 64-bit payload length with a non-zero upper word', (t) => {
  t.plan(1)

  const server = new WebSocketServer({ port: 0 })

  server.on('connection', (ws) => {
    const socket = ws._socket

    socket.write(Buffer.from([0x82, 0x7F, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01]))
  })

  const ws = new WebSocket(`ws://localhost:${server.address().port}`)

  t.teardown(() => {
    ws.close()
    server.close()
  })

  ws.onmessage = t.fail

  ws.addEventListener('error', (event) => {
    t.type(event.error, Error) // error event is emitted
  })
})

test('Receiving an ArrayBuffer', (t) => {
  t.plan(3)

  const server = new WebSocketServer({ port: 0 })

  server.on('connection', (ws) => {
    ws.on('message', (data, isBinary) => {
      ws.send(data, { binary: true })

      ws.close(1000)
    })
  })

  t.teardown(server.close.bind(server))
  const ws = new WebSocket(`ws://localhost:${server.address().port}`)

  ws.addEventListener('open', () => {
    ws.binaryType = 'what'
    t.equal(ws.binaryType, 'blob')

    ws.binaryType = 'arraybuffer' // <--
    ws.send('Hello')
  })

  ws.addEventListener('message', ({ data }) => {
    t.type(data, ArrayBuffer)
    t.same(Buffer.from(data), Buffer.from('Hello'))
  })
})
