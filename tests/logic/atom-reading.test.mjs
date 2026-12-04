import { test } from 'node:test'
import assert from 'node:assert/strict'
import { atomReading, readingLabel } from '../../src/logic/atomReading.js'

const roles = [{ objectTypeId: 'E' }, { objectTypeId: 'V' }]
const name = (i) => roles[i].objectTypeId

test('the primary reading is used when it has text', () => {
  const f = { roles, readingParts: ['', 'has', ''], alternativeReadings: [{ roleOrder: [1, 0], parts: ['', 'is of', ''] }] }
  assert.deepEqual(atomReading(f).order, [0, 1])
  assert.equal(readingLabel(f, name), 'E has V')
})

test('an empty primary reading falls back to one with text, in its role order', () => {
  const f = { roles, readingParts: ['', '', ''], alternativeReadings: [{ roleOrder: [1, 0], parts: ['', 'is what', 'has relation1 with'] }] }
  assert.deepEqual(atomReading(f).order, [1, 0])
  assert.equal(readingLabel(f, name), 'V is what E has relation1 with')
})

test('without any reading text the primary order is kept', () => {
  const f = { roles, readingParts: ['', '', ''], alternativeReadings: [] }
  assert.equal(readingLabel(f, name), 'E V')
})
