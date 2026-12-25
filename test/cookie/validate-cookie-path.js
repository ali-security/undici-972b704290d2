'use strict'

const { test } = require('tap')

const {
  validateCookiePath
} = require('../../lib/cookies/util')

test('validateCookiePath', (t) => {
  t.test('should throw for CTLs', (t) => {
    t.throws(() => validateCookiePath('\x00'))
    t.throws(() => validateCookiePath('\x01'))
    t.throws(() => validateCookiePath('\x09'))
    t.throws(() => validateCookiePath('\x0A'))
    t.throws(() => validateCookiePath('\x0D'))
    t.throws(() => validateCookiePath('\x1F'))
    t.end()
  })

  t.test('should throw for a space', (t) => {
    t.throws(() => validateCookiePath(' '))
    t.throws(() => validateCookiePath('/a b'))
    t.end()
  })

  t.test('should throw for DEL', (t) => {
    t.throws(() => validateCookiePath('\x7F'))
    t.throws(() => validateCookiePath('/a\x7F'))
    t.end()
  })

  t.test('should throw for ; character', (t) => {
    t.throws(() => validateCookiePath(';'))
    t.throws(() => validateCookiePath('/;domain=sub.domain.com'))
    t.end()
  })

  t.test('should throw for non-ascii characters', (t) => {
    t.throws(() => validateCookiePath('/a\xE9')) // é, 0xE9
    t.throws(() => validateCookiePath('/\x80')) // first C1 control
    t.throws(() => validateCookiePath('/\x9F')) // last C1 control
    t.throws(() => validateCookiePath('/\xFF')) // 0xFF
    t.throws(() => validateCookiePath('\u{1F600}'))
    t.end()
  })

  t.test('should pass for a printable character', (t) => {
    t.equal(validateCookiePath('A'), undefined)
    t.equal(validateCookiePath('Z'), undefined)
    t.equal(validateCookiePath('a'), undefined)
    t.equal(validateCookiePath('z'), undefined)
    t.equal(validateCookiePath('!'), undefined)
    t.equal(validateCookiePath('~'), undefined)
    t.equal(validateCookiePath('/'), undefined)
    t.equal(validateCookiePath('/some/path'), undefined)
    t.end()
  })

  t.test('should pass for an empty string', (t) => {
    t.equal(validateCookiePath(''), undefined)
    t.end()
  })

  t.end()
})
