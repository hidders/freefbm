// Encoding choices per element (feature 5 of docs/logic/owl-profile.tex,
// sec:ontomode): a unary as a boolean property, a reified fact type's role
// properties with names of their own, a value type as a plain XML Schema type.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { importOwl, owlDataPopulation } from '../../src/import/owl.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, schemaId: 's', ...extra })
let n = 0
const role = (objectTypeId, extra = {}) => ({ id: `r${n++}`, objectTypeId, roleName: '', ...extra })
const text = { profileId: 'abstract', datatypeId: 'text' }
const int = { profileId: 'abstract', datatypeId: 'integer' }
const fact = (id, roles, readingParts, uniqueness, extra = {}) => ({ id, schemaId: 's', arity: roles.length, roles, readingParts, uniqueness, preferredUniqueness: [], internalFrequency: [], alternativeReadings: [], ...extra })

// Person(.nr) is active; Person scores Score (0..10) in Course(.code) on Date
function model({ bound = true, flag = true, mandatory = false, plain = true, roles = ['scorer', null, 'scoreValue', null] } = {}) {
  const objectTypes = [
    ot('P', 'Person'), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: text }),
    ot('C', 'Course'), ot('Code', 'CourseCode', 'value', { datatypeAssignment: text }),
    ot('Sc', 'Score', 'value', { datatypeAssignment: int, valueRange: [{ type: 'range', lower: '0', upper: '10' }], ...(plain && { owl: { datatype: 'plain' } }) }),
    ot('D', 'Day', 'value', { datatypeAssignment: text }),
  ]
  const facts = [
    fact('f_nr', [role('P'), role('Nr')], ['', 'has', ''], [{ id: 'u1', roles: [1] }, { id: 'u1b', roles: [0] }], { preferredUniqueness: [[1]] }),
    fact('f_code', [role('C'), role('Code')], ['', 'has', ''], [{ id: 'u2', roles: [1] }, { id: 'u2b', roles: [0] }], { preferredUniqueness: [[1]] }),
    fact('f_active', [role('P', { mandatory })], ['', 'is active'], [], flag ? { owl: { encoding: 'property' } } : {}),
    fact('f_scores', [role('P'), role('C'), role('Sc'), role('D')], ['', 'scores in', 'with', 'on', ''], [{ id: 'u3', roles: [0, 1, 3] }], roles ? { owl: { roles } } : {}),
  ]
  return {
    schemas: [{ id: 's', name: 'Test', profile: 'orm2', ...(bound && { owl: { bound: true } }) }],
    namespaces: [], objectTypes, facts, subtypes: [], constraints: [], diagrams: [],
    populations: { P: ['p1', 'p2'], Nr: ['p1', 'p2'], C: ['DB'], Code: ['DB'], Sc: ['7'], D: ['mon'] },
    factPopulations: { f_active: [['p1']], f_scores: [['p1', 'DB', '7', 'mon']] },
  }
}
const exp = (m) => exportOwl(m, { schemaId: 's', data: true })

test('a unary as a boolean property: true for its players, false for the others', () => {
  const ex = exp(model())
  assert.match(ex.ttl, /:isActive a owl:DatatypeProperty ;\s+a owl:FunctionalProperty ;[\s\S]*?ffbm:encoding "boolean"[\s\S]*?rdfs:range xsd:boolean/)
  assert.doesNotMatch(ex.ttl, /PersonIsActive a owl:Class/)
  assert.match(ex.ttl, /:Person rdfs:subClassOf \[ a owl:Restriction ; owl:onProperty :isActive ; owl:someValuesFrom xsd:boolean \]/)
  assert.match(ex.data, /data:Person_p1 :isActive "true"\^\^xsd:boolean/)
  assert.match(ex.data, /data:Person_p2 :isActive "false"\^\^xsd:boolean/)
  assert.match(ex.shacl, /sh:path :isActive ; sh:datatype xsd:boolean ; sh:minCount 1 ; sh:maxCount 1/)
  // not bound: the setting is not used
  assert.match(exp(model({ bound: false })).ttl, /:PersonIsActive a owl:Class/)
})

test('a mandatory flag is hasValue true, checked by a shape of its own', () => {
  const ex = exp(model({ mandatory: true }))
  assert.match(ex.ttl, /owl:onProperty :isActive ; owl:hasValue true/)
  assert.match(ex.shacl, /sh:property \[ sh:path :isActive ; sh:hasValue true \][\s\S]*?ffbm:checks "f_active:mand:0"/)
  const back = importOwl({ ontology: ex.ttl, shapes: ex.shacl, data: ex.data }).data
  assert.equal(back.schema.factTypes.find(f => f.id === 'f_active').roles[0].mandatory, true)
})

test('role properties with names of their own', () => {
  const ex = exp(model())
  assert.match(ex.ttl, /:scorer a owl:ObjectProperty ;[\s\S]*?ffbm:roleNumber 1 ;[\s\S]*?ffbm:ownName true/)
  assert.match(ex.ttl, /:scoreValue a owl:DatatypeProperty/)
  assert.doesNotMatch(ex.ttl, /:scorer2\b/)
})

test('a plain value type: the XML Schema type, restricted, on the properties into it', () => {
  const ex = exp(model())
  assert.doesNotMatch(ex.ttl, /:Score a rdfs:Datatype/)
  assert.match(ex.ttl, /:Score rdfs:label "Score"[\s\S]*?ffbm:plainDatatype xsd:integer/)
  assert.match(ex.ttl, /:scoreValue a owl:DatatypeProperty ;[\s\S]*?rdfs:range \[ a rdfs:Datatype ; owl:onDatatype xsd:integer ; owl:withRestrictions[\s\S]*?ffbm:rangeType :Score/)
  assert.match(exp(model({ plain: false })).ttl, /:Score a rdfs:Datatype/)
})

test('the import gives the choices back, and a second export is the same', () => {
  const ex = exp(model({ mandatory: true }))
  const back = importOwl({ ontology: ex.ttl, shapes: ex.shacl, data: ex.data }).data
  const st = back.schema
  const f = (id) => st.factTypes.find(x => x.id === id)
  assert.deepEqual(f('f_active').owl, { encoding: 'property' })
  assert.equal(f('f_active').roles.length, 1)
  assert.deepEqual(f('f_scores').owl.roles, ['scorer', null, 'scoreValue', null])
  const sc = st.objectTypes.find(o => o.name === 'Score')
  assert.deepEqual(sc.owl, { datatype: 'plain' })
  assert.deepEqual(sc.valueRange, [{ type: 'range', lower: '0', upper: '10' }])
  const pop = owlDataPopulation(model({ mandatory: true }), 's', ex.data, 'Test')
  assert.deepEqual(pop.factPopulations.f_active, [['p1']])
  const order = model().facts.map(f => f.id)
  const inS = (xs) => xs.map(x => ({ ...x, schemaId: 's' })).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  const m2 = { ...model({ mandatory: true }), objectTypes: inS(st.objectTypes), facts: inS(st.factTypes), constraints: inS(st.externalConstraints ?? []) }
  const again = exportOwl(m2, { schemaId: 's', data: true })
  // the same lines (the order of elements may differ)
  const lines = (t) => t.split('\n').sort()
  assert.deepEqual(lines(again.ttl), lines(ex.ttl))
  assert.deepEqual(lines(again.shacl), lines(ex.shacl))
  assert.deepEqual(lines(again.data), lines(ex.data))
})
