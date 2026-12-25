'use strict'

const { test, skip } = require('tap')
const { EventEmitter } = require('events')
const { nodeMajor } = require('../../lib/core/util')

if (nodeMajor < 18) {
  skip('websockets are not supported in node < v18')
  process.exit()
}

const { ByteParser } = require('../../lib/websocket/receiver')
const { kReceivedClose, kResponse } = require('../../lib/websocket/symbols')

// An unmasked, empty PING frame as sent by a server (FIN + opcode 0x9).
const serverPingFrame = Buffer.from([0x89, 0x00])

// A socket stub whose writes report backpressure (write() returns false and
// writableNeedDrain stays set) until drain() is called.
function createBackpressuredSocket () {
  const socket = new EventEmitter()
  socket.pongWrites = 0
  socket.blocked = true
  socket.writableNeedDrain = false
  socket.write = () => {
    socket.pongWrites += 1
    if (socket.blocked) {
      socket.writableNeedDrain = true
      return false
    }
    return true
  }
  socket.drain = () => {
    socket.writableNeedDrain = false
    socket.emit('drain')
  }
  return socket
}

function createPingHandler (socket) {
  return {
    [kReceivedClose]: false,
    [kResponse]: { socket }
  }
}

test('ByteParser stops auto-writing PONGs once the socket applies backpressure', (t) => {
  t.plan(1)

  const socket = createBackpressuredSocket()
  const parser = new ByteParser(createPingHandler(socket))
  const pingFlood = Buffer.concat(Array.from({ length: 50 }, () => serverPingFrame))

  parser.write(pingFlood)

  setImmediate(() => {
    t.equal(socket.pongWrites, 1)
    parser.destroy()
  })
})

test('ByteParser resumes auto-writing PONGs after the socket drains', (t) => {
  t.plan(2)

  const socket = createBackpressuredSocket()
  const parser = new ByteParser(createPingHandler(socket))
  const pingFlood = Buffer.concat(Array.from({ length: 50 }, () => serverPingFrame))

  parser.write(pingFlood)

  setImmediate(() => {
    t.equal(socket.pongWrites, 1)

    socket.blocked = false
    socket.drain()

    setImmediate(() => {
      t.equal(socket.pongWrites, 50)
      parser.destroy()
    })
  })
})

test('ByteParser does not resume PONG writes if destroyed while paused', (t) => {
  t.plan(2)

  const socket = createBackpressuredSocket()
  const parser = new ByteParser(createPingHandler(socket))
  const pingFlood = Buffer.concat(Array.from({ length: 50 }, () => serverPingFrame))

  parser.write(pingFlood)

  setImmediate(() => {
    t.equal(socket.pongWrites, 1)

    parser.destroy()
    socket.blocked = false
    socket.drain()

    setImmediate(() => {
      t.equal(socket.pongWrites, 1)
    })
  })
})
