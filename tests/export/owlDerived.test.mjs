// Derived elements in the OWL and SHACL export (stage 4: written like stored
// ones, checked against their rules both ways, OWL axioms where a rule is
// exact, CONSTRUCT queries): node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { withInferredState } from '../../src/logic/queryInference.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, ...extra })
const role = (id, objectTypeId, extra = {}) => ({ id, objectTypeId, ...extra })
const int = { profileId: 'abstract', datatypeId: 'integer' }
const text = { profileId: 'abstract', datatypeId: 'text' }
const S = 'subject'

// Person(.nr) works on Project, Project is led by Person, Project has Budget;
// derived: Worker (a Person who works on some Project), Rich (semi, a Project
// with a Budget ≥ 100), Idle (no Project); works with (a join), helps (a
// copy), reports to (a closure of is led by … through works on), doubled
// budget (a computed role), and Code, an entity type derived through its
// reference values (the budgets).
function model() {
  const objectTypes = [
    ot('P', 'Person'), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: int }),
    ot('Pr', 'Project'), ot('PN', 'ProjectName', 'value', { datatypeAssignment: text }),
    ot('B', 'Budget', 'value', { datatypeAssignment: int }), ot('B2', 'Amount', 'value', { datatypeAssignment: int }),
    ot('W', 'Worker', 'entity', { derivation: 'derived',
      derivationRule: { t: 'exists', v: { id: 'p', typeId: 'Pr' }, body: { t: 'fact', factId: 'f_works', args: [S, 'p'] } } }),
    ot('R', 'RichProject', 'entity', { derivation: 'semiDerived',
      derivationRule: { t: 'exists', v: { id: 'b', typeId: 'B' }, body: { t: 'and', args: [
        { t: 'fact', factId: 'f_budget', args: [S, 'b'] }, { t: 'vcmp', op: '≥', left: { t: 'var', id: 'b' }, right: { t: 'const', text: '100' } }] } } }),
    ot('I', 'IdlePerson', 'entity', { derivation: 'derived',
      derivationRule: { t: 'not', arg: { t: 'exists', v: { id: 'p', typeId: 'Pr' }, body: { t: 'fact', factId: 'f_works', args: [S, 'p'] } } } }),
  ]
  const facts = [
    { id: 'f_nr', arity: 2, roles: [role('nr0', 'P'), role('nr1', 'Nr')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u1', roles: [1] }], preferredUniqueness: [[1]] },
    { id: 'f_pn', arity: 2, roles: [role('pn0', 'Pr'), role('pn1', 'PN')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u2', roles: [1] }], preferredUniqueness: [[1]] },
    { id: 'f_works', arity: 2, roles: [role('w0', 'P'), role('w1', 'Pr')], readingParts: ['', 'works on', ''], uniqueness: [{ id: 'u3', roles: [0, 1] }] },
    { id: 'f_led', arity: 2, roles: [role('l0', 'Pr'), role('l1', 'P')], readingParts: ['', 'is led by', ''], uniqueness: [{ id: 'u4', roles: [0] }] },
    { id: 'f_budget', arity: 2, roles: [role('b0', 'Pr'), role('b1', 'B')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u5', roles: [0] }] },
    { id: 'f_with', arity: 2, roles: [role('wi0', 'P'), role('wi1', 'P')], readingParts: ['', 'works with', ''], uniqueness: [], derivation: 'derived',
      derivationRule: { extraVars: [], terms: {}, body: { t: 'exists', v: { id: 'p', typeId: 'Pr' }, body: { t: 'and', args: [
        { t: 'fact', factId: 'f_works', args: ['role:wi0', 'p'] }, { t: 'fact', factId: 'f_led', args: ['p', 'role:wi1'] }] } } } },
    { id: 'f_helps', arity: 2, roles: [role('h0', 'Pr'), role('h1', 'P')], readingParts: ['', 'is helped by', ''], uniqueness: [], derivation: 'derived',
      derivationRule: { extraVars: [], terms: {}, body: { t: 'fact', factId: 'f_works', args: ['role:h1', 'role:h0'] } } },
    { id: 'f_under', arity: 2, roles: [role('un0', 'P'), role('un1', 'P')], readingParts: ['', 'reports to', ''], uniqueness: [], derivation: 'derived',
      derivationRule: { extraVars: [], terms: {}, body: { t: 'tc', star: false, vars: [{ id: 'a', typeId: 'P' }, { id: 'c', typeId: 'P' }],
        body: { t: 'fact', factId: 'f_with', args: ['a', 'c'] }, args: ['role:un0', 'role:un1'] } } },
    { id: 'f_double', arity: 2, roles: [role('d0', 'Pr'), role('d1', 'B2')], readingParts: ['', 'may spend', ''], uniqueness: [{ id: 'u6', roles: [0] }], derivation: 'derived',
      derivationRule: { extraVars: [{ id: 'b', typeId: 'B' }], body: { t: 'fact', factId: 'f_budget', args: ['role:d0', 'b'] },
        terms: { d1: { t: 'op', op: 'mul', args: [{ t: 'var', id: 'b' }, { t: 'const', text: '2' }] } } } },
  ]
  const subtypes = [
    { id: 'st_W', subId: 'W', superId: 'P', inheritsPreferredIdentifier: true },
    { id: 'st_R', subId: 'R', superId: 'Pr', inheritsPreferredIdentifier: true },
    { id: 'st_I', subId: 'I', superId: 'P', inheritsPreferredIdentifier: true },
  ]
  return withInferredState({ schemas: [], objectTypes, facts, subtypes, constraints: [] })
}

const population = {
  populations: { P: ['1', '2', '3'], Nr: ['1', '2', '3'], Pr: ['X', 'Y'], PN: ['X', 'Y'], B: ['50', '200'], R: ['Y'] },
  factPopulations: { f_works: [['1', 'X'], ['2', 'Y']], f_led: [['X', '2'], ['Y', '3']], f_budget: [['X', '50'], ['Y', '200']] },
}

test('derived elements are written like stored ones, marked with their rule', () => {
  const { ttl, report } = exportOwl(model(), { name: 'Test' })
  assert.match(ttl, /^:Worker a owl:Class ;[\s\S]*?ffbm:derived "full" ;\s*ffbm:derivation "[^"]*works on/m)
  assert.match(ttl, /^:RichProject a owl:Class ;[\s\S]*?ffbm:derived "semi"/m)
  assert.match(ttl, /^:worksWithPerson a owl:ObjectProperty ;[\s\S]*?ffbm:derived "full"/m)
  assert.match(ttl, /^:Worker rdfs:subClassOf :Person \.$/m)
  assert.match(report.map(r => r.text).join('\n'), /Derived elements are written like stored ones/)
})

test('OWL axioms for rules that OWL says exactly', () => {
  const { ttl } = exportOwl(model(), { name: 'Test' })
  // a subtype defined by playing a role: EquivalentClasses
  assert.match(ttl, /^(_:k\d+) a owl:Class ; owl:intersectionOf \( :Person \[ a owl:Restriction ; owl:onProperty :worksOnProject ; owl:someValuesFrom owl:Thing \] \) \.\n:Worker owl:equivalentClass \1 \./m)
  // a value comparison and a negation are not class expressions here
  assert.doesNotMatch(ttl, /:RichProject owl:equivalentClass|rdfs:subClassOf :RichProject/)
  assert.doesNotMatch(ttl, /:IdlePerson owl:equivalentClass/)
  // a join of two binaries: a property chain
  assert.match(ttl, /^(_:k\d+) rdf:first :worksOnProject ; rdf:rest (_:k\d+) \.\n\2 rdf:first :isLedByPerson ; rdf:rest rdf:nil \.\n:worksWithPerson owl:propertyChainAxiom \1 \./m)
  // a copy, the other way round: the inverse is a subproperty
  assert.match(ttl, /^(_:k\d+) owl:inverseOf :worksOnProject \.\n\1 rdfs:subPropertyOf :isHelpedByPerson \./m)
})

test('shapes check each rule both ways, a semi-derived one only one way', () => {
  const { shacl } = exportOwl(model(), { name: 'Test' })
  const checks = (key) => [...shacl.matchAll(new RegExp(`ffbm:checks "${key}"`, 'g'))].length
  // fully derived: a shape for missing facts and one for facts that are not derived
  assert.equal(checks('W:derivation'), 2)
  assert.match(shacl, /a derived fact is missing/)
  assert.match(shacl, /a fact that is not derived/)
  assert.equal(checks('R:derivation'), 1)
  assert.equal(checks('f_with:derivation'), 2)
  // a closure of one property: a property path
  assert.match(shacl, /<http:\/\/example\.org\/freefbm\/test#worksWithPerson>\)\+/)
  // a computed role: both directions
  assert.equal(checks('f_double:derivation:1') + checks('f_double:derivation:2'), 2)
})

test('the data graph materialises derived elements', () => {
  const m = model()
  const { data } = exportOwl({ ...m, ...population }, { name: 'Test', data: true })
  assert.match(data, /^data:Person_1 a :Worker \.$/m)
  assert.match(data, /^data:Person_3 a :IdlePerson \.$/m)
  assert.match(data, /^data:Person_1 :worksWithPerson data:Person_2 \.$/m)
  assert.match(data, /^data:Person_1 :reportsToPerson data:Person_3 \.$/m)
  assert.match(data, /^data:Project_Y :maySpendAmount "400"\^\^xsd:integer \.$/m)
})

test('CONSTRUCT queries, in the order the rules read each other', () => {
  const { derive } = exportOwl(model(), { name: 'Test' })
  assert.match(derive, /^PREFIX : <http:\/\/example\.org\/freefbm\/test#>$/m)
  const order = [...derive.matchAll(/^# (?:Fully derived|Semi-derived): (.*)$/gm)].map(m => m[1])
  // reports to reads works with, so it comes after it
  assert.ok(order.indexOf('Person reports to Person') > order.indexOf('Person works with Person'))
  assert.match(derive, /CONSTRUCT \{\n {2}\?v1 a <http:\/\/example\.org\/freefbm\/test#Worker> \.\n\} WHERE \{\n {2}\?v1 <http:\/\/example\.org\/freefbm\/test#worksOnProject> \?v2 \.\n\}/)
  // a computed role: BIND, typed as its value type
  assert.match(derive, /BIND \(STRDT\(STR\(\(\?v\d+ \* 2\)\), <http:\/\/www\.w3\.org\/2001\/XMLSchema#integer>\) AS \?v\d+\)/)
})
