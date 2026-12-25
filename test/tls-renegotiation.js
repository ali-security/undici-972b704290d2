'use strict'

const { test } = require('tap')
const { constants } = require('crypto')
const { once } = require('events')
const { readFileSync } = require('fs')
const { join } = require('path')
const { createServer, TLSSocket } = require('tls')

const { Client } = require('..')

const fixtures = join(__dirname, 'fixtures', 'tls-renegotiation')
const matching = {
  key: readFileSync(join(fixtures, 'matching-key.pem')),
  cert: readFileSync(join(fixtures, 'matching-cert.pem'))
}
const wrongHost = {
  key: readFileSync(join(fixtures, 'wrong-key.pem')),
  cert: readFileSync(join(fixtures, 'wrong-cert.pem'))
}
const ca = readFileSync(join(fixtures, 'ca.pem'))
const skip = typeof TLSSocket.prototype.setKeyCert !== 'function'

// @see https://github.com/nodejs/undici/security/advisories/GHSA-qrxm-fqhp-jwvm
for (const protocol of ['http/1.1', 'h2']) {
  test(`TLS certificate errors after ${protocol} connection establishment reject the request`, { skip }, async (t) => {
    let startRenegotiation
    const renegotiationStarted = new Promise((resolve) => {
      startRenegotiation = resolve
    })
    const sockets = new Set()
    const server = createServer({
      ...matching,
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2',
      secureOptions: constants.SSL_OP_NO_SESSION_RESUMPTION_ON_RENEGOTIATION,
      ALPNProtocols: [protocol]
    }, (socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => {})
      socket.once('data', () => {
        setTimeout(() => {
          socket.setKeyCert(wrongHost)
          startRenegotiation(socket.renegotiate({
            requestCert: false,
            rejectUnauthorized: false
          }, () => {}))
        }, 50)
      })
    })

    server.listen(0, '127.0.0.1')
    await once(server, 'listening')

    const client = new Client(`https://localhost:${server.address().port}`, {
      allowH2: protocol === 'h2',
      connect: {
        ca,
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
        lookup (hostname, options, callback) {
          if (options.all === true) {
            callback(null, [{ address: '127.0.0.1', family: 4 }])
          } else {
            callback(null, '127.0.0.1', 4)
          }
        }
      }
    })

    t.teardown(async () => {
      await client.destroy()
      for (const socket of sockets) {
        socket.destroy()
      }
      await new Promise((resolve) => server.close(resolve))
    })

    const disconnected = once(client, 'disconnect')
    const request = client.request({ path: '/', method: 'GET' })
    let rejected
    if (protocol === 'http/1.1') {
      rejected = t.rejects(request, { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
    } else {
      // The experimental HTTP/2 client removes a request from its queue once its
      // stream is opened and does not forward session errors to it, so the
      // request never settles. The certificate error must instead be handled by
      // the client and tear the connection down without crashing the process.
      request.catch(() => {})
      rejected = new Promise((resolve) => {
        client.on('disconnect', (origin, targets, err) => {
          if (err && err.code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
            resolve()
          }
        })
      })
    }

    t.equal(await renegotiationStarted, true)
    await rejected
    if (protocol === 'h2') {
      t.pass('certificate error disconnected the HTTP/2 client')
    }
    // Wait for disconnect before issuing the follow-up.
    await disconnected

    // The errored HTTP/1.1 connection must not be reused to serve a later
    // request. The experimental HTTP/2 client cannot redispatch after this
    // transport failure, so its regression assertion ends at disconnect.
    if (protocol === 'http/1.1') {
      await t.rejects(
        client.request({ path: '/', method: 'GET' }),
        { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }
      )
    }
  })
}
