'use strict'

const { test } = require('tap')
const {
  Agent,
  BalancedPool,
  Client,
  MockAgent,
  MockClient,
  MockPool,
  Pool,
  ProxyAgent
} = require('../..')

const webSocket = { maxFragments: 8 }

const dispatchers = {
  Agent: (opts) => new Agent(opts),
  Client: (opts) => new Client('http://localhost', opts),
  Pool: (opts) => new Pool('http://localhost', opts),
  BalancedPool: (opts) => new BalancedPool('http://localhost', opts),
  ProxyAgent: (opts) => new ProxyAgent({ uri: 'http://localhost', ...opts }),
  // Wrappers report the options of the dispatcher they wrap.
  MockAgent: (opts) => new MockAgent(opts),
  'MockAgent({ agent })': (opts) => new MockAgent({ agent: new Agent(opts) }),
  MockPool: (opts) => new MockPool('http://localhost', { agent: new MockAgent(), ...opts }),
  MockClient: (opts) => new MockClient('http://localhost', { agent: new MockAgent({ connections: 1 }), ...opts })
}

for (const [name, createDispatcher] of Object.entries(dispatchers)) {
  test(`${name} reports the configured webSocketOptions`, async (t) => {
    const dispatcher = createDispatcher({ webSocket })
    t.teardown(() => dispatcher.close())

    t.same(dispatcher.webSocketOptions, webSocket)
  })

  test(`${name} reports the default webSocketOptions`, async (t) => {
    const dispatcher = createDispatcher()
    t.teardown(() => dispatcher.close())

    t.same(dispatcher.webSocketOptions, { maxFragments: 131072 })
  })

  test(`${name} keeps an explicit maxFragments of 0`, async (t) => {
    const dispatcher = createDispatcher({ webSocket: { maxFragments: 0 } })
    t.teardown(() => dispatcher.close())

    t.same(dispatcher.webSocketOptions, { maxFragments: 0 })
  })
}
