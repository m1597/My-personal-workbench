import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { color, radius, font } from '../src/theme.ts'

test('FitBay mobile follows desktop Fluent color, radius and type tokens', () => {
  const css = readFileSync(
    new URL('../../src/renderer/src/styles/tokens.css', import.meta.url),
    'utf8',
  )
  for (const [key, value] of Object.entries(color)) {
    assert.ok(css.includes('--' + key + ': ' + value + ';'), key)
  }
  for (const value of Object.values(radius)) {
    assert.ok(css.includes('--radius-' + value + ': ' + value + 'px;'))
  }
  for (const [key, value] of Object.entries(font)) {
    assert.ok(css.includes('--font-size-' + key + ': calc(' + value + 'px'))
  }
})
