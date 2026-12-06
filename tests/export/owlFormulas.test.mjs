// Constraints written as SHACL-SPARQL from their formulas (src/export/formulaSparql.js,
// via exportOwl): node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { withInferredState } from '../../src/logic/queryInference.js'
import { formulaShapes, Unsupported, MAX_COUNT } from '../../src/export/formulaSparql.js'
import { mkVar, forall, exists, implies, factAtom, vcmp, constant, agg, count, truth } from '../../src/logic/formula.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, ...extra })
const role = (objectTypeId, extra = {}) => ({ id: `r_${Math.random().toString(36).slice(2)}`, objectTypeId, ...extra })
const int = { profileId: 'abstract', datatypeId: 'integer' }
const text = { profileId: 'abstract', datatypeId: 'text' }

// Person(.nr) has Email, has Phone (inclusive-or), has Age (0..150), mentors
// Person (acyclic), attends Course (each Person at most 3, deontic at least 1)
function model() {
  const objectTypes = [
    ot('P', 'Person'), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: int }),
    ot('Em', 'Email', 'value', { datatypeAssignment: text }), ot('Ph', 'Phone', 'value', { datatypeAssignment: text }),
    ot('Age', 'Age', 'value', { datatypeAssignment: int, valueRange: [{ type: 'range', lower: '0', upper: '150' }] }),
    ot('C', 'Course'), ot('CC', 'CourseCode', 'value', { datatypeAssignment: text }),
  ]
  const facts = [
    { id: 'f_nr', arity: 2, roles: [role('P'), role('Nr')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u1', roles: [1] }], preferredUniqueness: [[1]] },
    { id: 'f_em', arity: 2, roles: [role('P'), role('Em')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u2', roles: [0] }] },
    { id: 'f_ph', arity: 2, roles: [role('P'), role('Ph')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u3', roles: [0] }] },
    { id: 'f_age', arity: 2, roles: [role('P'), role('Age')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u4', roles: [0] }] },
    { id: 'f_mentors', arity: 2, roles: [role('P'), role('P')], readingParts: ['', 'mentors', ''], uniqueness: [{ id: 'u5', roles: [0, 1] }] },
    { id: 'f_cc', arity: 2, roles: [role('C'), role('CC')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u6', roles: [1] }], preferredUniqueness: [[1]] },
    { id: 'f_att', arity: 2, roles: [role('P', { mandatory: true, mandatoryDeontic: true }), role('C')], readingParts: ['', 'attends', ''],
      uniqueness: [{ id: 'u7', roles: [0, 1] }], internalFrequency: [{ id: 'if1', roles: [0], range: [{ type: 'upper', upper: '3' }], deontic: true }] },
  ]
  const constraints = [
    { id: 'c_or', constraintType: 'inclusiveOr', sequences: [[{ kind: 'role', factId: 'f_em', roleIndex: 0 }], [{ kind: 'role', factId: 'f_ph', roleIndex: 0 }]] },
    { id: 'c_ring', constraintType: 'ring', ringTypes: ['acyclic'], sequences: [[{ kind: 'role', factId: 'f_mentors', roleIndex: 0 }, { kind: 'role', factId: 'f_mentors', roleIndex: 1 }]] },
  ]
  return withInferredState({ schemas: [], objectTypes, facts, subtypes: [], constraints })
}

const shapeOf = (shacl, key) => {
  const i = shacl.indexOf(`ffbm:checks "${key}"`)
  assert.ok(i >= 0, `a shape checks ${key}`)
  const start = shacl.lastIndexOf('\nshape:', i)
  return shacl.slice(start, shacl.indexOf('\n\n', i))
}

test('constraints without a Core shape get a SPARQL shape from their formula', () => {
  const { shacl, report } = exportOwl(model(), { name: 'Test' })
  // inclusive-or and a value range: SHACL Core (below); here SPARQL
  // acyclic ring: a property path
  assert.match(shapeOf(shacl, 'c_ring:acyclic'), /\$this \(<http:\/\/example\.org\/freefbm\/test#mentorsPerson>\)\+ \$this/)
  // a deontic frequency: counted per person with GROUP BY, a warning
  const fr = shapeOf(shacl, 'f_att:freq:if1')
  assert.match(fr, /sh:severity sh:Warning/)
  assert.match(fr, /COUNT\(DISTINCT \?k\d+\)/)
  assert.match(fr, /GROUP BY \$this \?v\d+/)
  assert.match(fr, /FILTER \(!\(\?c\d+ <= 3\)\)/)
  // a deontic mandatory role: a warning
  const dm = shapeOf(shacl, 'f_att:mand:0')
  assert.match(dm, /sh:severity sh:Warning/)
  assert.ok(report.some(r => /Deontic constraints are SHACL warnings/.test(r.text)))
  assert.ok(!report.some(r => /later stage/.test(r.text)), 'nothing is left for a later stage')
})

test('constraints that OWL and SHACL Core say exactly', () => {
  const m = model()
  // more: Person has Age (role range 18..), an exclusion and a subset between
  // single roles, an equality of the role pairs of two binaries in opposite
  // orders, a frequency 2..4, rings
  m.objectTypes.push(ot('S', 'Student'), ot('T', 'Teacher'))
  m.subtypes = [{ id: 'st1', subId: 'S', superId: 'P' }, { id: 'st2', subId: 'T', superId: 'P' }]
  m.facts.push(
    { id: 'f_teaches', arity: 2, roles: [role('P'), role('C')], readingParts: ['', 'teaches', ''], uniqueness: [{ id: 'u8', roles: [0, 1] }],
      internalFrequency: [{ id: 'if2', roles: [0], range: [{ type: 'range', lower: '2', upper: '4' }] }] },
    { id: 'f_taughtBy', arity: 2, roles: [role('C'), role('P')], readingParts: ['', 'is taught by', ''], uniqueness: [{ id: 'u9', roles: [0, 1] }] },
    { id: 'f_knows', arity: 2, roles: [role('P'), role('P')], readingParts: ['', 'knows', ''], uniqueness: [{ id: 'u10', roles: [0, 1] }] },
  )
  m.facts.find(f => f.id === 'f_age').roles[1].valueRange = [{ type: 'lower', lower: '18' }]
  const r = (factId, roleIndex) => ({ kind: 'role', factId, roleIndex })
  m.constraints.push(
    { id: 'c_excl', constraintType: 'exclusion', sequences: [[r('f_teaches', 0)], [r('f_att', 0)]] },
    { id: 'c_sub', constraintType: 'subset', sequences: [[r('f_teaches', 0)], [r('f_em', 0)]] },
    { id: 'c_eq', constraintType: 'equality', sequences: [[r('f_teaches', 0), r('f_teaches', 1)], [r('f_taughtBy', 1), r('f_taughtBy', 0)]] },
    { id: 'c_xor', constraintType: 'exclusiveOr', sequences: [[{ kind: 'subtype', subtypeId: 'st1' }], [{ kind: 'subtype', subtypeId: 'st2' }]] },
    { id: 'c_knows', constraintType: 'ring', ringTypes: ['irreflexive', 'symmetric', 'transitive'], sequences: [[r('f_knows', 0), r('f_knows', 1)]] },
  )
  const { ttl, shacl, report } = exportOwl(withInferredState(m), { name: 'Test' })
  // OWL (O_c)
  assert.match(ttl, /:Age a rdfs:Datatype ;[^.]*owl:equivalentClass \[ a rdfs:Datatype ; owl:onDatatype xsd:integer ; owl:withRestrictions \( \[ xsd:minInclusive "0"\^\^xsd:integer \] \[ xsd:maxInclusive "150"\^\^xsd:integer \] \) \]/)
  assert.match(ttl, /:Person rdfs:subClassOf \[ a owl:Restriction ; owl:onProperty :hasAge ; owl:allValuesFrom \[ a rdfs:Datatype ; owl:onDatatype xsd:integer ; owl:withRestrictions \( \[ xsd:minInclusive "18"\^\^xsd:integer \] \) \] \]/)
  assert.match(ttl, /:Person rdfs:subClassOf \[ a owl:Class ; owl:unionOf \( \[ a owl:Restriction ; owl:onProperty :hasEmail ; owl:someValuesFrom rdfs:Literal \] \[ a owl:Restriction ; owl:onProperty :hasPhone/)
  assert.match(ttl, /\[ a owl:Restriction ; owl:onProperty :teachesCourse ; owl:someValuesFrom owl:Thing \] owl:disjointWith \[ a owl:Restriction ; owl:onProperty :attendsCourse/)
  assert.match(ttl, /\[ a owl:Restriction ; owl:onProperty :teachesCourse ; owl:someValuesFrom owl:Thing \] rdfs:subClassOf \[ a owl:Restriction ; owl:onProperty :hasEmail/)
  assert.match(ttl, /:teachesCourse owl:equivalentProperty \[ owl:inverseOf :isTaughtByPerson \] \./)
  assert.match(ttl, /:Person rdfs:subClassOf \[ a owl:Class ; owl:unionOf \( :Student :Teacher \) \] \./)
  assert.match(ttl, /:Student owl:disjointWith :Teacher \./)
  assert.match(ttl, /owl:minCardinality "2"\^\^xsd:nonNegativeInteger/)
  assert.match(ttl, /:Person rdfs:subClassOf \[ a owl:Restriction ; owl:onProperty :teachesCourse ; owl:maxCardinality "4"/)
  assert.match(ttl, /:knowsPerson a owl:IrreflexiveProperty \./)
  assert.match(ttl, /:knowsPerson a owl:SymmetricProperty \./)
  // transitive with irreflexive: not simple, so the shapes only
  assert.doesNotMatch(ttl, /owl:TransitiveProperty/)
  assert.ok(report.some(x => /Transitive ring constraints/.test(x.text)))
  // SHACL Core in place of SPARQL
  assert.match(shapeOf(shacl, 'c_or'), /sh:or \( \[ sh:property \[ sh:path :hasEmail ; sh:minCount 1/)
  assert.match(shapeOf(shacl, 'Age:vr'), /sh:targetObjectsOf :hasAge ;\n  sh:minInclusive "0"\^\^xsd:integer ; sh:maxInclusive "150"\^\^xsd:integer/)
  assert.match(shapeOf(shacl, 'f_age:vr:1'), /sh:minInclusive "18"\^\^xsd:integer/)
  assert.match(shapeOf(shacl, 'c_excl'), /sh:targetSubjectsOf :teachesCourse ;\n  sh:property \[ sh:path :attendsCourse ; sh:maxCount 0/)
  assert.match(shapeOf(shacl, 'c_sub'), /sh:property \[ sh:path :hasEmail ; sh:minCount 1/)
  assert.match(shapeOf(shacl, 'c_eq'), /sh:path \[ sh:inversePath :isTaughtByPerson \] ; sh:equals :teachesCourse/)
  assert.match(shapeOf(shacl, 'c_xor'), /sh:xone \( \[ sh:class :Student \] \[ sh:class :Teacher \] \)/)
  assert.match(shapeOf(shacl, 'f_teaches:freq:if2'), /sh:or \( \[ sh:property \[ sh:path :teachesCourse ; sh:maxCount 0 \] \] \[ sh:property \[ sh:path :teachesCourse ; sh:minCount 2 ; sh:maxCount 4 \] \] \)/)
  // rings stay SPARQL
  assert.match(shapeOf(shacl, 'c_knows:irreflexive'), /sh:select/)
  for (const k of ['c_or', 'Age:vr', 'c_excl', 'c_eq']) assert.doesNotMatch(shapeOf(shacl, k), /sh:select/)
})

test('the message is the sentence when the caller verbalises', () => {
  const { shacl } = exportOwl(model(), { name: 'Test', sentence: (f) => f.t === 'forall' ? 'Each Person has some Email or has some Phone.' : null })
  assert.match(shapeOf(shacl, 'c_or'), /sh:message "Each Person has some Email or has some Phone\."/)
})

// a small context for formulaShapes: Person (class), Age (integer values at :hasAge), Person has Age
const ctx = {
  full: (t) => t.startsWith(':') ? `<urn:x:${t.slice(1)}>` : t.startsWith('xsd:') ? `<http://www.w3.org/2001/XMLSchema#${t.slice(4)}>` : t,
  classOf: (id) => id === 'P' ? ':Person' : null,
  valueProps: (id) => id === 'Age' ? [':hasAge'] : null,
  datatype: (id) => id === 'Age' ? 'xsd:integer' : null,
  fact: (id) => id === 'f_age' ? { mode: 'property', subj: 0, obj: 1, p: ':hasAge', players: ['P', 'Age'] } : null,
  below: (a, b) => a === b,
}

test('formulaShapes: focus, binding by atoms, counts', () => {
  const x = mkVar('P'), a = mkVar('Age')
  // ∀x (∃a (x has a ∧ a ≥ 18))
  const [q] = formulaShapes(forall([x], exists([a], factAtom('f_age', [x, a]))), ctx)
  assert.equal(q.focus, ':Person')
  assert.match(q.select, /\$this a <urn:x:Person> \./)
  assert.match(q.select, /FILTER \(!EXISTS \{ \$this <urn:x:hasAge> \?v\d+ \. \}\)/)
  // a value variable bound by its fact atom gets no type pattern of its own
  const [r] = formulaShapes(forall([a], implies(exists([x], factAtom('f_age', [x, a])), vcmp('≥', a, constant('18', false)))), ctx)
  assert.equal(r.focus, null)
  assert.doesNotMatch(r.select, /\[\] <urn:x:hasAge>/)
  assert.match(r.select, /COALESCE\(\?v\d+ >= 18, false\)/)
  // a count inside a formula is unfolded into copies, up to MAX_COUNT
  const y = mkVar('P')
  const nested = forall([x], implies(truth(), exists([y], count('≥', 2, [a], factAtom('f_age', [y, a])))))
  assert.match(formulaShapes(nested, ctx)[0].select, /!sameTerm\(\?v\d+, \?v\d+\)/)
  const tooMany = forall([x], exists([y], count('≥', MAX_COUNT + 1, [a], factAtom('f_age', [y, a]))))
  assert.throws(() => formulaShapes(tooMany, ctx), Unsupported)
})

test('formulaShapes: what SPARQL cannot say here is refused with a reason', () => {
  const x = mkVar('P'), a = mkVar('Age')
  const withAgg = forall([x], vcmp('≤', agg('sum', false, [a], factAtom('f_age', [x, a]), a), constant('100', false)))
  assert.throws(() => formulaShapes(withAgg, ctx), (e) => e instanceof Unsupported && /aggregate/.test(e.message))
  const derived = forall([x], factAtom('f_derived', [x]))
  assert.throws(() => formulaShapes(derived, ctx), (e) => e instanceof Unsupported && /not exported/.test(e.message))
})
