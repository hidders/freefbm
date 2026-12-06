// Formulas read back from SHACL-SPARQL queries (src/import/shapeFormulas.js),
// written by hand as another tool might write them: node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sparqlFormula, tidyCounts, canon, Unreadable } from '../../src/import/shapeFormulas.js'

const EX = 'http://example.org/s#'
// Person knows Person, Person has Age, Person smokes; Adult a subtype of Person
const vocab = {
  cls: (i) => ({ [`${EX}Person`]: { typeId: 'P' }, [`${EX}Adult`]: { typeId: 'A' }, [`${EX}Smokes`]: { unary: 'f_smokes' } })[i] ?? null,
  prop: (i) => ({ [`${EX}knows`]: { factId: 'f_knows', subj: 0, obj: 1 }, [`${EX}hasAge`]: { factId: 'f_age', subj: 0, obj: 1 } })[i] ?? null,
  rho: () => null,
  players: (f) => ({ f_knows: ['P', 'P'], f_age: ['P', 'Age'], f_smokes: ['P'] })[f],
  valueTypeOf: (iris) => (iris.includes(`${EX}hasAge`) ? 'Age' : null),
  valuePropsOf: (v) => (v === 'Age' ? [`${EX}hasAge`] : []),
  superOf: (t) => (t === 'A' ? ['P'] : []),
  below: (a, b) => a === b || (a === 'A' && b === 'P'),
}
const read = (q, o = {}) => canon(tidyCounts(sparqlFormula(q, { vocab, ...o })))
const v = (typeId) => ({ typeId })
const knows = (a, b) => ({ t: 'fact', factId: 'f_knows', args: [a, b] })

test('a subset written as a query: ∀x (∃y knows(x, y) → smokes(x))', () => {
  const x = v('P'), y = v('P')
  const want = { t: 'forall', vars: [x], body: { t: 'implies', left: { t: 'exists', vars: [y], body: knows(x, y) }, right: { t: 'fact', factId: 'f_smokes', args: [x] } } }
  assert.equal(read(`SELECT DISTINCT $this WHERE { $this <${EX}knows> ?friend . FILTER (!EXISTS { $this a <${EX}Smokes> . }) }`, { focus: 'P' }), canon(want))
})

test('two copies that differ are a count: ∀x ∃^{≥2} y knows(x, y)', () => {
  const x = v('P'), y = v('P')
  const want = { t: 'forall', vars: [x], body: { t: 'count', op: '≥', n: 2, vars: [y], body: knows(x, y) } }
  assert.equal(read(`SELECT $this WHERE { ?p a <${EX}Person> . FILTER (!EXISTS { ?p <${EX}knows> ?a . ?p <${EX}knows> ?b . FILTER (!sameTerm(?a, ?b)) }) }`), canon(want))
})

test('a match with no condition is a violation: acyclic as a property path', () => {
  const x = v('P'), a = v('P'), b = v('P')
  const want = { t: 'forall', vars: [x], body: { t: 'not', arg: { t: 'tc', star: false, vars: [a, b], body: knows(a, b), args: [x, x] } } }
  assert.equal(read(`SELECT DISTINCT $this WHERE { $this <${EX}knows>+ $this . }`, { focus: 'P' }), canon(want))
})

test('a value comparison on a subtype focus: ∀x ∀a (age(x, a) → a ≥ 18)', () => {
  const x = v('A'), a = v('Age')
  const want = { t: 'forall', vars: [x, a], body: { t: 'implies', left: { t: 'fact', factId: 'f_age', args: [x, a] }, right: { t: 'vcmp', op: '≥', left: a, right: { t: 'const', text: '18', quoted: false } } } }
  assert.equal(read(`SELECT DISTINCT $this WHERE { $this <${EX}hasAge> ?age . FILTER (!(COALESCE(?age >= 18, false))) }`, { focus: 'A' }), canon(want))
})

test('a value range of a value type without values (FILTER (false))', () => {
  const a = v('Age')
  const eq = (n) => ({ t: 'vcmp', op: '≈', left: a, right: { t: 'const', text: n, quoted: false } })
  const want = { t: 'forall', vars: [a], body: { t: 'or', args: [eq('1'), eq('2')] } }
  assert.equal(read('SELECT DISTINCT $this WHERE { FILTER (false) FILTER (!(COALESCE(?v = 1, false) || COALESCE(?v = 2, false))) }', { empty: 'Age' }), canon(want))
})

test('what it cannot read says why', () => {
  assert.throws(() => sparqlFormula(`SELECT $this WHERE { $this <${EX}knows> ?x . OPTIONAL { ?x <${EX}hasAge> ?a } }`, { vocab, focus: 'P' }), Unreadable)
})
