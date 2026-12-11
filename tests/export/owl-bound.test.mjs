// Ontology-bound schemas (stage 6a of docs/logic/owl-profile.tex,
// sec:ontomode): own names, property direction, inverse properties and
// constraint placement in the OWL export, read back by the import.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { importOwl } from '../../src/import/owl.js'
import { elementNames, owlNames } from '../../src/export/owlSettings.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, schemaId: 's', ...extra })
let n = 0
const role = (objectTypeId, extra = {}) => ({ id: `r${n++}`, objectTypeId, ...extra })
const text = { profileId: 'abstract', datatypeId: 'text' }
const fact = (id, roles, readingParts, uniqueness, extra = {}) => ({ id, schemaId: 's', arity: roles.length, roles, readingParts, uniqueness, ...extra })

// Person(.nr) has Name; Room (.nr) is in Building (.code)
function model(bound = true) {
  const objectTypes = [
    ot('P', 'Person', 'entity', { owl: { local: 'Human' } }), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: { profileId: 'abstract', datatypeId: 'integer' } }),
    ot('N', 'PersonName', 'value', { datatypeAssignment: text }),
    ot('B', 'Building'), ot('BC', 'BuildingCode', 'value', { datatypeAssignment: text }),
    ot('R', 'Room'), ot('RN', 'RoomNr', 'value', { datatypeAssignment: text }),
  ]
  const facts = [
    fact('f_nr', [role('P'), role('Nr')], ['', 'has', ''], [{ id: 'u1', roles: [1] }], { preferredUniqueness: [[1]] }),
    fact('f_name', [role('P', { mandatory: true }), role('N')], ['', 'has', ''], [{ id: 'u2', roles: [0] }], { owl: { property: 'fullName' } }),
    fact('f_bc', [role('B'), role('BC')], ['', 'has', ''], [{ id: 'u9', roles: [1] }], { preferredUniqueness: [[1]] }),
    fact('f_rn', [role('R'), role('RN')], ['', 'has', ''], [{ id: 'u12', roles: [1] }], { preferredUniqueness: [[1]] }),
    fact('f_in', [role('R', { mandatory: true }), role('B')], ['', 'is in', ''], [{ id: 'u11', roles: [0] }],
      { readings: [{ roleOrder: [1, 0], parts: ['', 'contains', ''] }], owl: { property: 'containsRoom', subject: 1, inverse: 'inBuilding' } }),
  ]
  return {
    schemas: [{ id: 's', name: 'Test', profile: 'orm2', ...(bound && { owl: { bound: true, placement: { 'f_name:mand:0': 'shacl', 'f_name:uc:0': 'owl' } } }) }],
    namespaces: [], objectTypes, facts, subtypes: [], constraints: [], diagrams: [],
  }
}

test('own names, property direction and the inverse property', () => {
  const ex = exportOwl(model(), { schemaId: 's' })
  assert.match(ex.ttl, /^:Human a owl:Class/m)
  assert.match(ex.ttl, /^:fullName a owl:DatatypeProperty/m)
  assert.match(ex.ttl, /^:containsRoom a owl:ObjectProperty[^.]*rdfs:domain :Building ;\s+rdfs:range :Room/ms)
  assert.match(ex.ttl, /^:inBuilding a owl:ObjectProperty[^.]*owl:inverseOf :containsRoom/ms)
  assert.match(ex.ttl, /ffbm:ontologyBound true/)
  // a plain schema keeps its settings but does not use them
  const plain = exportOwl(model(false), { schemaId: 's' })
  assert.match(plain.ttl, /^:Person a owl:Class/m)
  assert.doesNotMatch(plain.ttl, /inBuilding|ffbm:ontologyBound/)
})

test('OWL only and SHACL only', () => {
  const ex = exportOwl(model(), { schemaId: 's' })
  // the mandatory role of Person in f_name: a shape, no axiom
  assert.doesNotMatch(ex.ttl, /owl:onProperty :fullName ; owl:someValuesFrom/)
  assert.match(ex.shacl, /sh:path :fullName ; sh:datatype xsd:string ; sh:minCount 1 ; ffbm:checks "f_name:mand:0"/)
  // its uniqueness: the axiom, and a deactivated shape
  assert.match(ex.ttl, /:fullName a owl:FunctionalProperty/)
  assert.match(ex.shacl, /sh:path :fullName ; sh:maxCount 1 ; sh:deactivated true ; ffbm:checks "f_name:uc:0"/)
  // without the setting both are written
  const plain = exportOwl(model(false), { schemaId: 's' })
  assert.match(plain.ttl, /owl:onProperty :hasPersonName ; owl:someValuesFrom/)
  assert.doesNotMatch(plain.shacl, /sh:deactivated true ; ffbm:checks/)
})

test('the import gives the settings back', () => {
  const ex = exportOwl(model(), { schemaId: 's' })
  const { data } = importOwl({ ontology: ex.ttl, shapes: ex.shacl })
  const s = data.schema
  assert.deepEqual(s.schemas[0].owl, model().schemas[0].owl)
  assert.deepEqual(s.objectTypes.find(o => o.id === 'P').owl, { local: 'Human' })
  assert.deepEqual(s.factTypes.find(f => f.id === 'f_name').owl, { property: 'fullName' })
  assert.deepEqual(s.factTypes.find(f => f.id === 'f_in').owl, { property: 'containsRoom', inverse: 'inBuilding', subject: 1 })
  assert.ok(!s.factTypes.some(f => f.id.includes('inBuilding')))
  // and the export of what it gives is the same
  const st = { ...s, facts: s.factTypes, constraints: s.externalConstraints }
  const again = exportOwl(st, { schemaId: s.schemas[0].id, name: 'Test' })
  // the same lines (the import keeps the file's order of elements, not the model's)
  const strip = (t) => t.split('\n').filter(l => !/^#|ffbm:id|Participation\d|shape:Participation/.test(l)).sort().join('\n')
  assert.equal(strip(again.ttl), strip(ex.ttl))
  assert.equal(strip(again.shacl), strip(ex.shacl))
})

test('the names the Inspector shows', () => {
  const st = model()
  assert.equal(owlNames(st, 's').iriOf.get('P'), ':Human')
  const p = elementNames(st, 's', st.facts.find(f => f.id === 'f_in'))
  assert.deepEqual([p.kind, p.iri, p.subj, p.inverse], ['property', ':containsRoom', 1, ':inBuilding'])
})
