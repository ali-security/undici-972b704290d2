'use strict'

const { test, skip } = require('tap')
const { nodeMajor } = require('../../lib/core/util')

if (nodeMajor < 16) {
  skip('cookies are not supported in node < v16')
  process.exit()
}

const { setCookie, Headers } = require('../..')

function set (domain) {
  setCookie(new Headers(), { name: 'Space', value: 'Cat', domain })
}

const invalidDomain = new Error('Invalid cookie domain')

test('cookie domain validation', (t) => {
  t.test('does not throw for the root domain " "', (t) => {
    t.doesNotThrow(() => set(' '))
    t.end()
  })

  t.test('throws when the name is longer than 255 octets', (t) => {
    t.throws(() => set('a'.repeat(256)), invalidDomain)
    t.end()
  })

  t.test('throws for an empty label', (t) => {
    t.throws(() => set('.example.com'), invalidDomain)
    t.throws(() => set('example..com'), invalidDomain)
    t.end()
  })

  t.test('throws when a label ends with a hyphen before a separator', (t) => {
    t.throws(() => set('example-.com'), invalidDomain)
    t.end()
  })

  t.test('throws when a label starts with a non-letter/digit', (t) => {
    t.throws(() => set('-example.com'), invalidDomain)
    t.throws(() => set('example.-com'), invalidDomain)
    t.end()
  })

  t.test('throws for an interior character that is not a letter, digit, or hyphen', (t) => {
    t.throws(() => set('exa_mple.com'), invalidDomain)
    t.throws(() => set('example.c*m'), invalidDomain)
    t.end()
  })

  t.test('throws when a label is longer than 63 octets', (t) => {
    t.throws(() => set('a'.repeat(64)), invalidDomain)
    t.throws(() => set('a'.repeat(64) + '.com'), invalidDomain)
    t.end()
  })

  t.test('throws for a trailing dot', (t) => {
    t.throws(() => set('example.com.'), invalidDomain)
    t.end()
  })

  t.test('throws for a trailing hyphen', (t) => {
    t.throws(() => set('example-'), invalidDomain)
    t.throws(() => set('example.com-'), invalidDomain)
    t.end()
  })

  t.test('throws when the domain injects an attribute via ";"', (t) => {
    t.throws(() => set('example.com; SameSite=None'), invalidDomain)
    t.end()
  })

  t.end()
})
