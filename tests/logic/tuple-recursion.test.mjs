// NORMA recursion over tuples: a closure over tuples is written as a fully
// derived fact type that uses itself with several roles carried together
// (openRecursion), and read back as a closure over tuples
// (closeLinearRecursion).
import test from 'node:test'
import assert from 'node:assert/strict'
import { withDerivedPopulations } from '../../src/logic/derivedPopulation.js'
import { openRecursion } from '../../src/export/normaPathsOut.js'
import { closeLinearRecursion } from '../../src/import/normaPaths.js'
import { tcParts } from '../../src/logic/formula.js'

const text = { profileId: 'abstract', datatypeId: 'text', params: {} }
const integer = { profileId: 'abstract', datatypeId: 'integer', params: {} }
const vt = (id, name, datatypeAssignment) => ({ id, kind: 'value', name, x: 0, y: 0, datatypeAssignment })
const role = (id, objectTypeId) => ({ id, objectTypeId, roleName: '', mandatory: false })
const fact = (id, readingParts, roles, extra = {}) => ({
  id, kind: 'fact', x: 0, y: 0, arity: roles.length, roles, readingParts, alternativeReadings: [],
  uniqueness: [{ id: `${id}_u`, roles: roles.map((_, i) => i) }], preferredUniqueness: [], internalFrequency: [], implicitLinks: [], ...extra,
})

// Station at Time gets to Station at Time: a chain of connections, each
// leaving where and when the one before arrived.
const closure = (star, backward = false) => {
  const s = ['role:g0', 'role:g1'], t = ['y1', 'y2']
  return {
    extraVars: [{ id: 'y1', typeId: 'Station' }, { id: 'y2', typeId: 'Time' }], terms: {},
    body: { t: 'and', args: [
      { t: 'tc', star,
        vars: [{ id: 'a', typeId: 'Station' }, { id: 'u', typeId: 'Time' }, { id: 'b', typeId: 'Station' }, { id: 'w', typeId: 'Time' }],
        body: { t: 'fact', factId: 'connects', args: backward ? ['b', 'w', 'a', 'u'] : ['a', 'u', 'b', 'w'] },
        args: backward ? [...t, ...s] : [...s, ...t] },
      { t: 'cmp', op: '=', left: 'y1', right: 'role:g2' },
      { t: 'cmp', op: '=', left: 'y2', right: 'role:g3' },
    ] },
  }
}
const model = (rule) => ({
  objectTypes: [vt('Station', 'Station', text), vt('Time', 'Time', integer)],
  facts: [
    fact('connects', ['', 'at', 'connects to', 'at', ''], [role('c0', 'Station'), role('c1', 'Time'), role('c2', 'Station'), role('c3', 'Time')]),
    fact('getsTo', ['', 'at', 'gets to', 'at', ''], [role('g0', 'Station'), role('g1', 'Time'), role('g2', 'Station'), role('g3', 'Time')],
      { derivation: 'derived', derivationRule: rule }),
  ],
  subtypes: [], constraints: [],
  populations: { Station: ['A', 'B', 'C', 'D'], Time: ['9', '10', '11', '12'] },
  factPopulations: { connects: [['A', '9', 'B', '10'], ['B', '10', 'C', '11'], ['B', '11', 'D', '12']] },
})
const tuples = (rule) => (withDerivedPopulations(model(rule)).factPopulations.getsTo ?? []).map(t => t.join(' ')).sort()
const getsTo = (rule) => model(rule).facts.find(f => f.id === 'getsTo')
const factById = (rule) => new Map(model(rule).facts.map(f => [f.id, f]))
const selfArgs = (n, out = []) => {
  if (Array.isArray(n)) n.forEach(x => selfArgs(x, out))
  else if (n && typeof n === 'object') {
    if (n.t === 'fact' && n.factId === 'getsTo') out.push(n.args)
    Object.values(n).forEach(x => selfArgs(x, out))
  }
  return out
}

for (const star of [true, false]) {
  test(`TC${star ? '*' : ''} over pairs opens into recursion carrying both roles`, () => {
    const rule = closure(star)
    const opened = openRecursion(getsTo(rule), rule)
    assert.ok(opened, 'opened')
    const calls = selfArgs(opened.body)
    assert.ok(calls.length >= 1)
    for (const args of calls) {
      assert.notEqual(args[0], 'role:g0'); assert.notEqual(args[1], 'role:g1')
      assert.equal(args[2], 'role:g2'); assert.equal(args[3], 'role:g3')
    }
  })
}

test('the opened rule closes again into a closure over pairs with the same population', () => {
  const rule = closure(true)
  const opened = openRecursion(getsTo(rule), rule)
  const closed = closeLinearRecursion(getsTo(opened), opened, factById(opened))
  assert.ok(closed, 'closed')
  const tcs = []
  const find = (n) => { if (Array.isArray(n)) n.forEach(find); else if (n && typeof n === 'object') { if (n.t === 'tc') tcs.push(n); Object.values(n).forEach(find) } }
  find(closed.body)
  assert.equal(tcs.length, 1)
  assert.equal(tcParts(tcs[0]).k, 2)
  assert.deepEqual(tcParts(tcs[0]).s, ['role:g0', 'role:g1'])
  assert.deepEqual(tuples(closed), tuples(rule))
  assert.ok(tuples(rule).includes('A 9 C 11'))
  assert.ok(!tuples(rule).includes('A 9 D 12'))
})

test('a backward closure over pairs opens and closes with the same population', () => {
  const rule = closure(true, true)
  const opened = openRecursion(getsTo(rule), rule)
  assert.ok(opened, 'opened')
  const closed = closeLinearRecursion(getsTo(opened), opened, factById(opened))
  assert.ok(closed, 'closed')
  assert.deepEqual(tuples(closed), tuples(rule))
})

test('TC (not TC*) over pairs keeps its population through NORMA recursion', () => {
  const rule = closure(false)
  const opened = openRecursion(getsTo(rule), rule)
  const closed = closeLinearRecursion(getsTo(opened), opened, factById(opened))
  assert.ok(closed, 'closed')
  assert.deepEqual(tuples(closed), tuples(rule))
  assert.ok(!tuples(rule).includes('A 9 A 9'))
})

test('recursion that carries different roles in different cases is not closed', () => {
  const rule = { extraVars: [], terms: {}, body: { t: 'or', args: [
    { t: 'fact', factId: 'connects', args: ['role:g0', 'role:g1', 'role:g2', 'role:g3'] },
    { t: 'exists', v: { id: 'p', typeId: 'Station' }, body: { t: 'exists', v: { id: 'q', typeId: 'Time' }, body: { t: 'and', args: [
      { t: 'fact', factId: 'connects', args: ['role:g0', 'role:g1', 'p', 'q'] },
      { t: 'fact', factId: 'getsTo', args: ['p', 'q', 'role:g2', 'role:g3'] }] } } },
    { t: 'exists', v: { id: 'p2', typeId: 'Station' }, body: { t: 'and', args: [
      { t: 'fact', factId: 'connects', args: ['role:g0', 'role:g1', 'p2', 'role:g1'] },
      { t: 'fact', factId: 'getsTo', args: ['p2', 'role:g1', 'role:g2', 'role:g3'] }] } },
  ] } }
  assert.equal(closeLinearRecursion(getsTo(rule), rule, factById(rule)), null)
})

test('a closure over single objects still opens and closes as before', () => {
  const rule = { extraVars: [{ id: 'y', typeId: 'Station' }], terms: {}, body: { t: 'and', args: [
    { t: 'tc', star: true, vars: [{ id: 'a', typeId: 'Station' }, { id: 'b', typeId: 'Station' }],
      body: { t: 'exists', v: { id: 'u', typeId: 'Time' }, body: { t: 'exists', v: { id: 'w', typeId: 'Time' },
        body: { t: 'fact', factId: 'connects', args: ['a', 'u', 'b', 'w'] } } },
      args: ['role:g0', 'y'] },
    { t: 'fact', factId: 'connects', args: ['y', 'role:g1', 'role:g2', 'role:g3'] },
  ] } }
  const opened = openRecursion(getsTo(rule), rule)
  assert.ok(opened, 'opened')
  for (const args of selfArgs(opened.body)) assert.deepEqual(args.slice(1), ['role:g1', 'role:g2', 'role:g3'])
  const closed = closeLinearRecursion(getsTo(opened), opened, factById(opened))
  assert.ok(closed, 'closed')
  assert.deepEqual(tuples(closed), tuples(rule))
  assert.ok(tuples(rule).includes('A 11 D 12'))
})
