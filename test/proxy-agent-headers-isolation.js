'use strict'

const { test } = require('tap')
const { once } = require('events')
const { createServer } = require('http')
const { ProxyAgent, request } = require('..')

// A proxy that records the headers of every request it receives, then
// refuses it. Forwarded (absolute-form) requests and CONNECT tunnels are both
// recorded.
async function startProxy (t) {
  const seen = []
  const server = createServer((req, res) => {
    seen.push(req.headers)
    res.writeHead(407).end()
  })
  server.on('connect', (req, socket) => {
    seen.push(req.headers)
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.teardown(() => server.close())
  return { seen, url: `http://127.0.0.1:${server.address().port}` }
}

function withCredentials (url, user, pass) {
  const u = new URL(url)
  u.username = user
  u.password = pass
  return u.href
}

async function send (url, dispatcher) {
  const { statusCode, body } = await request(url, { dispatcher }).catch(err => ({ err }))
  if (body) {
    await body.dump()
  }
  return statusCode
}

test('ProxyAgent does not write proxy credentials into the caller headers', async (t) => {
  const proxy = await startProxy(t)

  for (const opts of [
    { uri: withCredentials(proxy.url, 'user', 'pass') },
    { uri: proxy.url, token: 'Bearer secret' },
    { uri: proxy.url, auth: Buffer.from('user:pass').toString('base64') }
  ]) {
    const headers = { 'x-tenant': 't1' }
    const agent = new ProxyAgent({ ...opts, headers })
    t.teardown(() => agent.close())
    t.strictSame(headers, { 'x-tenant': 't1' })
  }
})

test('ProxyAgents sharing a headers object send only their own credentials', async (t) => {
  const a = await startProxy(t)
  const b = await startProxy(t)

  const headers = { 'x-tenant': 't1' }
  const agentA = new ProxyAgent({ uri: a.url, token: 'Bearer secret-for-a', headers })
  const agentB = new ProxyAgent({ uri: b.url, headers })
  t.teardown(() => agentA.close())
  t.teardown(() => agentB.close())

  await send('https://target.example/', agentB)
  await send('https://target.example/', agentA)

  t.equal(b.seen.length, 1)
  t.equal(b.seen[0]['x-tenant'], 't1')
  t.equal(b.seen[0]['proxy-authorization'], undefined)

  t.equal(a.seen.length, 1)
  t.equal(a.seen[0]['x-tenant'], 't1')
  t.equal(a.seen[0]['proxy-authorization'], 'Bearer secret-for-a')

  t.strictSame(headers, { 'x-tenant': 't1' })
})
