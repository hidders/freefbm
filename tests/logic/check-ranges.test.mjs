// CHECKs read as value ranges of one column (ddlImport.js checkToRange): an
// "IS NULL" alternative adds nothing only when it is about that column.
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkToRange } from '../../src/relational/ddlImport.js'

test('a list of values with an IS NULL alternative of its column is a range', () => {
  const r = checkToRange("kind IS NULL OR kind IN ('a', 'b')")
  assert.equal(r.column, 'kind')
  assert.deepEqual(r.specs.map(s => s.value), ['a', 'b'])
})

test('an IS NULL alternative of another column makes it no range', () => {
  assert.equal(checkToRange("salary IS NULL OR kind = 'salaried'"), null)
  assert.equal(checkToRange("rate IS NULL OR kind IN ('hourly', 'casual')"), null)
})
