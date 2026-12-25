'use strict'

const { test, skip } = require('tap')
const { nodeMajor } = require('../../lib/core/util')

if (nodeMajor < 18) {
  skip('websockets are not supported in node < v18')
  process.exit()
}

const { ByteParser } = require('../../lib/websocket/receiver')
const { kController, kResponse } = require('../../lib/websocket/symbols')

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
