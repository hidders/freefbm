// Transitive closures over tuples, [TC_{(v₁,v₂),(w₁,w₂)} φ]((s₁, s₂), (t₁, t₂)):
// rule checks, the formula they give, and their evaluation.
import test from 'node:test'
import assert from 'node:assert/strict'
import { withDerivedPopulations } from '../../src/logic/derivedPopulation.js'
import { checkFactRule, factRuleFormulas } from '../../src/logic/factDerivation.js'
import { makeContext } from '../../src/logic/constraintFormulas.js'
import { formulaToString } from '../../src/logic/renderFormula.js'
import { tcArity, tcParts } from '../../src/logic/formula.js'

const text = { profileId: 'abstract', datatypeId: 'text', params: {} }
const integer = { profileId: 'abstract', datatypeId: 'integer', params: {} }
const vt = (id, name, datatypeAssignment) => ({ id, kind: 'value', name, x: 0, y: 0, datatypeAssignment })
const role = (id, objectTypeId) => ({ id, objectTypeId, roleName: '', mandatory: false })
const fact = (id, readingParts, roles, extra = {}) => ({
  id, kind: 'fact', x: 0, y: 0, arity: roles.length, roles, readingParts, alternativeReadings: [],
  uniqueness: [{ id: `${id}_u`, roles: roles.map((_, i) => i) }], preferredUniqueness: [], internalFrequency: [], implicitLinks: [], ...extra,
})

// Station at Time connects to Station at Time; Station can reach Station when
// a chain of connections leads from it at some time to the other at some
// time, each connection leaving where and when the one before arrived.
const closure = (star) => ({
  extraVars: [{ id: 't1', typeId: 'Time' }, { id: 't2', typeId: 'Time' }], terms: {},
  body: { t: 'tc', star,
    vars: [{ id: 'a', typeId: 'Station' }, { id: 'u', typeId: 'Time' }, { id: 'b', typeId: 'Station' }, { id: 'w', typeId: 'Time' }],
    body: { t: 'fact', factId: 'connects', args: ['a', 'u', 'b', 'w'] },
    args: ['role:r0', 't1', 'role:r1', 't2'] },
})
const model = (star = false) => ({
  objectTypes: [vt('Station', 'Station', text), vt('Time', 'Time', integer)],
  facts: [
    fact('connects', ['', 'at', 'connects to', 'at', ''], [role('c0', 'Station'), role('c1', 'Time'), role('c2', 'Station'), role('c3', 'Time')]),
    fact('reaches', ['', 'can reach', ''], [role('r0', 'Station'), role('r1', 'Station')], { derivation: 'derived', derivationRule: closure(star) }),
  ],
  subtypes: [], constraints: [],
  populations: { Station: ['A', 'B', 'C', 'D'], Time: ['9', '10', '11', '12'] },
  // A at 9 → B at 10, B at 10 → C at 11; B at 11 → D at 12 is a connection
  // that A's chain misses (it arrives at B at 10, not 11).
  factPopulations: { connects: [['A', '9', 'B', '10'], ['B', '10', 'C', '11'], ['B', '11', 'D', '12']] },
})
const pairs = (data) => (withDerivedPopulations(data).factPopulations.reaches ?? []).map(t => t.join('→')).sort()

test('tcArity and tcParts split binders and ends', () => {
  const n = closure(false).body
  assert.equal(tcArity(n), 2)
  const { v, w, s, t } = tcParts(n)
  assert.deepEqual(v.map(x => x.id), ['a', 'u'])
  assert.deepEqual(w.map(x => x.id), ['b', 'w'])
  assert.deepEqual(s, ['role:r0', 't1'])
  assert.deepEqual(t, ['role:r1', 't2'])
  assert.equal(tcArity({ vars: [{}, {}] }), 1)
})

test('the rule checks without errors', () => {
  const data = model()
  const f = data.facts.find(x => x.id === 'reaches')
  const issues = checkFactRule(f, data, makeContext(data)).filter(i => i.severity === 'error')
  assert.deepEqual(issues, [])
})

test('a closure needs binders and ends of the same length', () => {
  const data = model()
  const f = data.facts.find(x => x.id === 'reaches')
  const bad = { ...f, derivationRule: { ...f.derivationRule, body: { ...f.derivationRule.body, args: ['role:r0', 't1', 'role:r1'] } } }
  assert.ok(checkFactRule(bad, data, makeContext(data)).some(i => /as many start and end variables/.test(i.message)))
})

test('the closure follows chains of pairs, not of single objects', () => {
  // A reaches B and C (through B at 10), never D (B at 11 is another node).
  assert.deepEqual(pairs(model()), ['A→B', 'A→C', 'B→C', 'B→D'])
})

test('TC* also relates each pair to itself', () => {
  const got = pairs(model(true))
  for (const s of ['A', 'B', 'C', 'D']) assert.ok(got.includes(`${s}→${s}`), `${s}→${s}`)
  assert.ok(!got.includes('A→D'))
})

test('the formula groups binders and ends', () => {
  const data = model()
  const ctx = makeContext(data)
  const r = factRuleFormulas(data.facts.find(x => x.id === 'reaches'), data, ctx)
  assert.ok(!r.error, r.error?.message)
  const s = JSON.stringify(Object.values(r).filter(f => f?.t).map(f => formulaToString(f, ctx)))
  assert.match(s, /TC_\{\(Station_?.?,Time.?\),\(Station.?,Time.?\)\}/u)
  assert.match(s, /\]\(\(Station.?, Time.?\), \(Station.?, Time.?\)\)/u)
})
