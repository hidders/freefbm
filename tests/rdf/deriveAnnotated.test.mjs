// Derive ORM2 schema from FreeFBM's own files, stage 4b (src/rdf/deriveAnnotated.js):
// an RDF schema imported from an export keeps the files' text, and Derive gives
// back the exported schema (the same ontology and shapes when exported again)
// with a mapping whose rules check.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { importRdf } from '../../src/rdf/encodingG.js'
import { deriveAnnotated, annotatedSourceOf, annotatedPopulation } from '../../src/rdf/deriveAnnotated.js'
import { checkRule } from '../../src/mapping/mapping.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, schemaId: 's', ...extra })
let n = 0
const role = (objectTypeId, extra = {}) => ({ id: `r${n++}`, objectTypeId, ...extra })
const text = { profileId: 'abstract', datatypeId: 'text' }

// Person(.nr) has Name, smokes, works for Company (.name) in Year;
// Student a subtype of Person; Room (Building, RoomNr) with a composite identifier
function model() {
  const objectTypes = [
    ot('P', 'Person'), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: { profileId: 'abstract', datatypeId: 'integer' } }),
    ot('N', 'PersonName', 'value', { datatypeAssignment: text }),
    ot('St', 'Student'),
    ot('C', 'Company'), ot('CN', 'CompanyName', 'value', { datatypeAssignment: text }), ot('Y', 'Year', 'value', { datatypeAssignment: text }),
    ot('B', 'Building'), ot('BC', 'BuildingCode', 'value', { datatypeAssignment: text }),
    ot('R', 'Room'), ot('RN', 'RoomNr', 'value', { datatypeAssignment: text }),
  ]
  const fact = (id, roles, readingParts, uniqueness, extra = {}) => ({ id, schemaId: 's', arity: roles.length, roles, readingParts, uniqueness, ...extra })
  const facts = [
    fact('f_nr', [role('P'), role('Nr')], ['', 'has', ''], [{ id: 'u1', roles: [1] }], { preferredUniqueness: [[1]] }),
    fact('f_name', [role('P', { mandatory: true }), role('N')], ['', 'has', ''], [{ id: 'u2', roles: [0] }]),
    fact('f_smokes', [role('P')], ['', 'smokes'], []),
    fact('f_works', [role('P'), role('C'), role('Y')], ['', 'works for', 'in', ''], [{ id: 'u6', roles: [0, 2] }]),
    fact('f_cname', [role('C'), role('CN')], ['', 'has', ''], [{ id: 'u7', roles: [1] }, { id: 'u8', roles: [0] }], { preferredUniqueness: [[1]] }),
    fact('f_bc', [role('B'), role('BC')], ['', 'has', ''], [{ id: 'u9', roles: [1] }, { id: 'u10', roles: [0] }], { preferredUniqueness: [[1]] }),
    fact('f_in', [role('R', { mandatory: true }), role('B')], ['', 'is in', ''], [{ id: 'u11', roles: [0] }]),
    fact('f_rn', [role('R', { mandatory: true }), role('RN')], ['', 'has', ''], [{ id: 'u12', roles: [0] }]),
  ]
  const subtypes = [{ id: 'st', schemaId: 's', subId: 'St', superId: 'P', inheritsPreferredIdentifier: true }]
  const constraints = [{ id: 'roomId', schemaId: 's', constraintType: 'uniqueness', isPreferredIdentifier: true, targetObjectTypeId: 'R',
    sequences: [[{ kind: 'role', factId: 'f_in', roleIndex: 1 }, { kind: 'role', factId: 'f_rn', roleIndex: 1 }]] }]
  return {
    schemas: [{ id: 's', name: 'Test', profile: 'orm2' }], namespaces: [],
    objectTypes, facts, subtypes, constraints, diagrams: [],
    populations: { P: [1, 2], Nr: [1, 2], N: ['Ann', 'Bob'] },
    factPopulations: { f_name: [[1, 'Ann'], [2, 'Bob']], f_smokes: [[2]] },
  }
}

// the import keeps the order the ontology writes elements in, so the model
// is put in that order first (as scripts/owl-roundtrip-check.mjs does)
function exported() {
  const m = model()
  const draft = exportOwl(m, { schemaId: 's', name: 'Test' }).ttl
  const at = (x) => { const i = draft.indexOf(`ffbm:id ${JSON.stringify(x.id)}`); return i < 0 ? Infinity : i }
  const byAt = (a, b) => at(a) - at(b)
  return exportOwl({ ...m, objectTypes: [...m.objectTypes].sort(byAt), facts: [...m.facts].sort(byAt) }, { schemaId: 's', name: 'Test', data: true })
}
function rdfState(files) {
  const { data } = importRdf({ ontology: files.ttl, shapes: files.shacl, data: files.data })
  const S = data.schema, sid = S.schemas[0].id
  const tag = (x) => ({ ...x, schemaId: sid })
  return { sid, state: { schemas: S.schemas, namespaces: S.namespaces ?? [], objectTypes: S.objectTypes.map(tag), facts: S.factTypes.map(tag),
    subtypes: S.subtypes.map(tag), constraints: S.externalConstraints.map(tag), diagrams: [], mappings: [],
    populations: data.populations ?? {}, factPopulations: data.factPopulations ?? {} } }
}

test('an RDF schema from FreeFBM files keeps their text', () => {
  const files = exported()
  const { sid, state } = rdfState(files)
  const src = annotatedSourceOf(state, sid)
  assert.equal(src.ontology, files.ttl)
  assert.equal(src.shapes, files.shacl)
  assert.equal(src.data, files.data)
})

test('plain ontologies keep no source', () => {
  const ttl = `@prefix : <http://example.org/u#> .\n@prefix owl: <http://www.w3.org/2002/07/owl#> .\n<http://example.org/u> a owl:Ontology .\n:Person a owl:Class .\n`
  const { data } = importRdf({ ontology: ttl })
  assert.equal(data.schema.schemas[0].ffbmSource, undefined)
})

test('Derive gives back the exported schema, ontology and shapes', () => {
  const files = exported()
  const { sid, state } = rdfState(files)
  const built = deriveAnnotated(state, sid, { schemaId: 'd', name: 'Test' })
  assert.ok(built?.stats?.annotated)
  const back = {
    ...state,
    schemas: [...state.schemas, { id: 'd', name: 'Test', profile: 'orm2', ...(built.namespaceId && { namespaceId: built.namespaceId }) }],
    namespaces: [...state.namespaces, ...built.namespaces],
    objectTypes: [...state.objectTypes, ...built.objectTypes], facts: [...state.facts, ...built.facts],
    subtypes: [...state.subtypes, ...built.subtypes], constraints: [...state.constraints, ...built.constraints],
    mappings: [built.mapping],
  }
  // the original ids come back, as none is taken
  assert.ok(built.objectTypes.some(o => o.id === 'P'))
  const pop = annotatedPopulation(back, sid, 'd', 'Test')
  const again = exportOwl({ ...back, ...pop }, { schemaId: 'd', name: 'Test', data: true })
  const body = (t) => t.split('\n').slice(1).join('\n')
  assert.equal(body(again.ttl), body(files.ttl))
  assert.equal(body(again.shacl), body(files.shacl))
  assert.equal(body(again.data), body(files.data))
  // a rule per entity type and per fact type that identifies nothing, all well-formed
  assert.ok(built.mapping.rules.length >= 7)
  for (const r of built.mapping.rules) assert.deepEqual(checkRule(r, built.mapping, back).filter(m => m.level === 'error'), [], r.name)
})
