'use strict'

const { test, skip } = require('tap')
const { nodeMajor } = require('../../lib/core/util')

if (nodeMajor < 18) {
  skip('websockets are not supported in node < v18')
  process.exit()
}

const { ByteParser } = require('../../lib/websocket/receiver')
const { kController, kResponse, kReadyState } = require('../../lib/websocket/symbols')
const { opcodes, states } = require('../../lib/websocket/constants')

const invalidFrame = Buffer.from([0x82, 0x7F, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01])

function createWebSocket (calls) {
  const ws = new EventTarget()
  ws[kController] = {
    abort: () => {
      calls.abort += 1
    }
  }
  ws[kResponse] = {
    socket: {
      destroyed: false,
      destroy: () => {
        calls.destroy += 1
      }
    }
  }

  return ws
}

test('ByteParser rejects 64-bit payload lengths with a non-zero upper word', (t) => {
  t.plan(2)

  const calls = {
    abort: 0,
    destroy: 0
  }

  const parser = new ByteParser(createWebSocket(calls))

  parser.write(invalidFrame)

  setImmediate(() => {
    t.equal(calls.abort, 1)
    t.equal(calls.destroy, 1)
    parser.destroy()
  })
})

test('ByteParser does not throw when data follows a 64-bit payload length with a non-zero upper word', (t) => {
  t.plan(3)

  const calls = {
    abort: 0,
    destroy: 0
  }

  const parser = new ByteParser(createWebSocket(calls))

  // (upper << 8) + lower overflows to a negative length; the trailing byte
  // makes the parser try to consume it
  t.doesNotThrow(() => parser.write(Buffer.concat([invalidFrame, Buffer.from([0x00])])))

  setImmediate(() => {
    t.equal(calls.abort, 1)
    t.equal(calls.destroy, 1)
    parser.destroy()
  })
})

test('ByteParser rejects 64-bit payload lengths with a small non-zero upper word', (t) => {
  t.plan(2)

  const calls = {
    abort: 0,
    destroy: 0
  }

  const parser = new ByteParser(createWebSocket(calls))

  // upper = 1, lower = 0: must not be folded into a smaller 32-bit length
  parser.write(Buffer.from([0x82, 0x7F, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]))

  setImmediate(() => {
    t.equal(calls.abort, 1)
    t.equal(calls.destroy, 1)
    parser.destroy()
  })
})

test('ByteParser rejects 64-bit payload lengths > 2^31-1 in the lower word', (t) => {
  t.plan(2)

  const calls = {
    abort: 0,
    destroy: 0
  }

  const parser = new ByteParser(createWebSocket(calls))

  // upper = 0, lower = 2^31
  parser.write(Buffer.from([0x82, 0x7F, 0x00, 0x00, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00]))

  setImmediate(() => {
    t.equal(calls.abort, 1)
    t.equal(calls.destroy, 1)
    parser.destroy()
  })
})

test('ByteParser accepts a valid 64-bit payload length', (t) => {
  t.plan(2)

  const calls = {
    abort: 0,
    destroy: 0
  }

  const parser = new ByteParser(createWebSocket(calls))

  // upper = 0, lower = 1, followed by a single byte of payload
  parser.write(Buffer.from([0x82, 0x7F, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x61]))

  setImmediate(() => {
    t.equal(calls.abort, 0)
    t.equal(calls.destroy, 0)
    parser.destroy()
  })
})

function createWebSocketWithSocket (calls) {
  const ws = createWebSocket(calls)
  ws[kReadyState] = states.OPEN
  ws[kResponse].socket.write = (frame, callback) => {
    calls.frames.push(frame)
    setImmediate(callback)
  }
  ws.addEventListener('error', ({ error }) => {
    calls.errors.push(error.message)
  })

  return ws
}

// Returns the opcode and unmasked payload of a masked client -> server frame
// whose payload is at most 125 bytes.
function parseClientFrame (frame) {
  const payloadLength = frame[1] & 0x7F
  const mask = frame.subarray(2, 6)
  const payload = Buffer.from(frame.subarray(6, 6 + payloadLength))

  for (let i = 0; i < payload.length; i++) {
    payload[i] ^= mask[i % 4]
  }

  return {
    fin: (frame[0] & 0x80) !== 0,
    opcode: frame[0] & 0x0F,
    masked: (frame[1] & 0x80) !== 0,
    payload
  }
}

const textFragment = Buffer.from([0x01, 0x01, 0x61]) // text frame, fin=0, "a"
const emptyTextFragment = Buffer.from([0x01, 0x00]) // text frame, fin=0, len=0

function assertClosedWithTooManyFragments (t, ws, calls) {
  t.equal(calls.frames.length, 1)

  const { fin, opcode, masked, payload } = parseClientFrame(calls.frames[0])

  t.ok(fin)
  t.equal(opcode, opcodes.CLOSE)
  t.ok(masked)
  t.equal(payload.readUInt16BE(0), 1008)
  t.equal(payload.subarray(2).toString('utf-8'), 'Too many message fragments')
  t.equal(ws[kReadyState], states.CLOSING)
  t.equal(calls.abort, 1)
  t.equal(calls.destroy, 1)
  t.same(calls.errors, ['Too many message fragments'])
}

function assertNotClosed (t, calls) {
  t.equal(calls.frames.length, 0)
  t.equal(calls.abort, 0)
  t.equal(calls.destroy, 0)
}

test('ByteParser fails the connection with 1008 when a message has more than maxFragments fragments', (t) => {
  t.plan(10)

  const calls = { abort: 0, destroy: 0, frames: [], errors: [] }
  const ws = createWebSocketWithSocket(calls)
  const parser = new ByteParser(ws, { maxFragments: 2 })

  parser.write(Buffer.concat([textFragment, textFragment, textFragment]))

  setImmediate(() => setImmediate(() => {
    assertClosedWithTooManyFragments(t, ws, calls)
    parser.destroy()
  }))
})

test('ByteParser counts empty fragments towards maxFragments', (t) => {
  t.plan(10)

  const calls = { abort: 0, destroy: 0, frames: [], errors: [] }
  const ws = createWebSocketWithSocket(calls)
  const parser = new ByteParser(ws, { maxFragments: 2 })

  // The parser reads an empty frame's (lack of) payload once more bytes have
  // arrived, so a frame follows the third empty fragment.
  parser.write(Buffer.concat([emptyTextFragment, emptyTextFragment, emptyTextFragment, textFragment]))

  setImmediate(() => setImmediate(() => {
    assertClosedWithTooManyFragments(t, ws, calls)
    parser.destroy()
  }))
})

test('ByteParser accepts a message with exactly maxFragments fragments', (t) => {
  t.plan(3)

  const calls = { abort: 0, destroy: 0, frames: [], errors: [] }
  const ws = createWebSocketWithSocket(calls)
  const parser = new ByteParser(ws, { maxFragments: 2 })

  parser.write(Buffer.concat([textFragment, textFragment]))

  setImmediate(() => setImmediate(() => {
    assertNotClosed(t, calls)
    parser.destroy()
  }))
})

test('ByteParser applies the default maxFragments when no limit is given', (t) => {
  t.plan(13)

  const calls = { abort: 0, destroy: 0, frames: [], errors: [] }
  const ws = createWebSocketWithSocket(calls)
  const parser = new ByteParser(ws)

  // The default limit is 131072 fragments.
  parser.write(Buffer.concat(new Array(131072).fill(textFragment)))

  setImmediate(() => setImmediate(() => {
    assertNotClosed(t, calls)

    parser.write(textFragment)

    setImmediate(() => setImmediate(() => {
      assertClosedWithTooManyFragments(t, ws, calls)
      parser.destroy()
    }))
  }))
})

test('ByteParser does not limit fragments when maxFragments is 0', (t) => {
  t.plan(3)

  const calls = { abort: 0, destroy: 0, frames: [], errors: [] }
  const ws = createWebSocketWithSocket(calls)
  const parser = new ByteParser(ws, { maxFragments: 0 })

  parser.write(Buffer.concat(new Array(131073).fill(textFragment)))

  setImmediate(() => setImmediate(() => {
    assertNotClosed(t, calls)
    parser.destroy()
  }))
})
