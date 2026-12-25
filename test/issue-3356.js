'use strict'

const { test } = require('tap')
const { createServer } = require('http')
const { once } = require('events')

const { Client, RetryHandler } = require('..')

test('https://github.com/nodejs/undici/issues/3356', t => {
  t.plan(4)

  const chunks = []
  let shouldRetry = true
  const server = createServer()
  server.on('request', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    if (shouldRetry) {
      shouldRetry = false

      res.flushHeaders()
      res.write('h')
      setTimeout(() => { res.end('ello world!') }, 100)
    } else {
      res.end('hello world!')
    }
  })

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      bodyTimeout: 50
    })

    const dispatchOptions = {
      method: 'GET',
      path: '/',
      retryOptions: {
        errorCodes: ['UND_ERR_BODY_TIMEOUT']
      }
    }

    const handler = new RetryHandler(dispatchOptions, {
      dispatch: (...args) => {
        return client.dispatch(...args)
      },
      handler: {
        onConnect () {},
        onBodySent () {},
        onHeaders (status, _rawHeaders, resume, _statusMessage) {
          t.equal(status, 200)
          return true
        },
        onData (chunk) {
          chunks.push(chunk)
          return true
        },
        onComplete () {
          t.fail(`should not complete: ${Buffer.concat(chunks).toString('utf-8')}`)
        },
        onError (err) {
          t.equal(err.name, 'RequestRetryError')
          t.equal(err.code, 'UND_ERR_REQ_RETRY')
          t.equal(err.statusCode, 200)
        }
      }
    })

    t.teardown(async () => {
      await client.destroy()
      server.close()

      await once(server, 'close')
    })

    client.dispatch(
      {
        method: 'GET',
        path: '/'
      },
      handler
    )
  })
})
