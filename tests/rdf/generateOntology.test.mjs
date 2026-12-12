// Generate ontology, stage 5 (src/rdf/generateOntology.js): an ORM2 schema
// written as the RDF schema its export reads as, with a mapping from it whose
// rules check and give the population back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateOntology } from '../../src/rdf/generateOntology.js'
import { checkRule } from '../../src/mapping/mapping.js'
import { roundTrip, runMapping } from '../../src/mapping/runMapping.js'
import { IRI_ID } from '../../src/rdf/encodingG.js'
import { accountMapping } from '../../src/mapping/accounting.js'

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


function generated() {
  const m = { ...model(), mappings: [] }
  const g = generateOntology(m, 's', { schemaId: 'g', name: 'Test (RDF)' })
  const st = {
    ...m,
    schemas: [...m.schemas, g.schemaRecord],
    namespaces: [...m.namespaces, ...g.namespaces],
    objectTypes: [...m.objectTypes, ...g.objectTypes], facts: [...m.facts, ...g.facts],
    subtypes: [...m.subtypes, ...g.subtypes], constraints: [...m.constraints, ...g.constraints],
    populations: { ...m.populations, ...g.populations }, factPopulations: { ...m.factPopulations, ...g.factPopulations },
    mappings: [g.mapping],
  }
  return { g, st }
}

test('the RDF schema keeps the files the export writes', () => {
  const { g } = generated()
  assert.equal(g.schemaRecord.profile, 'rdf')
  assert.equal(g.schemaRecord.ffbmSource.ontology, g.files.ttl)
  assert.ok(g.objectTypes.some(o => o.iri?.endsWith('#Person')))
  assert.ok(g.diagram.occurrences.length >= 6)
})

test('the mapping runs ORM2 to RDF and back without loss', () => {
  const { g, st } = generated()
  assert.equal(g.mapping.sourceSchemaId, 's')
  assert.equal(g.mapping.targetSchemaId, 'g')
  for (const r of g.mapping.rules) assert.deepEqual(checkRule(r, g.mapping, st).filter(m => m.level === 'error'), [], r.name)
  const rt = roundTrip(st, g.mapping, 'forward')
  assert.deepEqual(rt.compare.filter(c => c.lost || c.gained), [])
})

test('accounting decides every constraint of both sides, none lost', () => {
  const { g, st } = generated()
  const r = accountMapping(st, g.mapping)
  for (const side of ['source', 'target']) {
    const open = r.sides[side].filter(x => x.status === 'lost' || x.status === 'unknown').map(x => `${x.key} ${x.status}: ${x.reason}`)
    assert.deepEqual(open, [], side)
  }
})

// Derived elements are written as stored (the export materialises them), so
// the mapping has a rule for each and reads the ORM2 side so too
// (mapping/materialised.js): Smoker, a fully derived subtype of Person (a
// Person who smokes), exclusive with Student.
function withDerived() {
  const m = model()
  m.objectTypes.push(ot('Sm', 'Smoker', 'entity', { derivation: 'derived', derivationRule: { t: 'fact', factId: 'f_smokes', args: ['subject'] } }))
  m.subtypes.push({ id: 'st2', schemaId: 's', subId: 'Sm', superId: 'P', inheritsPreferredIdentifier: true })
  m.constraints.push({ id: 'xSmSt', schemaId: 's', constraintType: 'exclusion', sequences: [[{ kind: 'subtype', subtypeId: 'st2' }], [{ kind: 'subtype', subtypeId: 'st' }]] })
  const g = generateOntology({ ...m, mappings: [] }, 's', { schemaId: 'g', name: 'Test (RDF)' })
  const st = {
    ...m, mappings: [g.mapping],
    schemas: [...m.schemas, g.schemaRecord], namespaces: [...m.namespaces, ...g.namespaces],
    objectTypes: [...m.objectTypes, ...g.objectTypes], facts: [...m.facts, ...g.facts],
    subtypes: [...m.subtypes, ...g.subtypes], constraints: [...m.constraints, ...g.constraints],
    populations: { ...m.populations, ...g.populations }, factPopulations: { ...m.factPopulations, ...g.factPopulations },
  }
  return { g, st }
}

test('derived elements get rules, and the mapping reads them as stored', () => {
  const { g, st } = withDerived()
  assert.deepEqual(g.mapping.materialised, ['s'])
  assert.ok(g.mapping.rules.some(r => r.name === 'Smoker'))
  const rt = roundTrip(st, g.mapping, 'forward')
  assert.deepEqual(rt.compare.filter(c => c.lost || c.gained).map(c => c.name), [])
  // the RDF side holds the derived memberships
  const smoker = st.objectTypes.find(o => o.schemaId === 'g' && o.name === 'Smoker')
  assert.equal(st.populations[smoker.id]?.length, 1)
})

test('accounting over derived elements: the rules are kept, nothing lost', () => {
  const { g, st } = withDerived()
  const r = accountMapping(st, g.mapping)
  const keys = r.sides.source.map(x => x.key)
  assert.ok(keys.some(k => k.startsWith('drule_')), 'the derivation rule is accounted for')
  for (const side of ['source', 'target']) {
    const open = r.sides[side].filter(x => x.status === 'lost' || x.status === 'unknown').map(x => `${x.key} ${x.status}: ${x.reason}`)
    assert.deepEqual(open, [], side)
  }
})

// An ontology-bound schema (stage 6a): own names, Room in Building written
// from Building (containsRoom) with an inverse property, Person's name in
// the shapes only and its uniqueness in OWL only. The rules and accounting
// read what the export writes.
function bound(extra = (m) => m) {
  const m = extra(model())
  m.schemas[0].owl = { bound: true, ...m.schemas[0].owl, placement: { 'f_name:mand:0': 'shacl', 'f_name:uc:0': 'owl' } }
  m.objectTypes.find(o => o.id === 'P').owl = { ...m.objectTypes.find(o => o.id === 'P').owl, local: 'Human' }
  const fin = m.facts.find(f => f.id === 'f_in')
  fin.owl = { property: 'containsRoom', subject: 1, inverse: 'inBuilding' }
  m.populations = { ...m.populations, B: ['MAL'], BC: ['MAL'], R: [['MAL', '151']], RN: ['151'] }
  m.factPopulations = { ...m.factPopulations, f_bc: [['MAL', 'MAL']], f_in: [[['MAL', '151'], 'MAL']], f_rn: [[['MAL', '151'], '151']] }
  const g = generateOntology({ ...m, mappings: [] }, 's', { schemaId: 'g', name: 'Test (RDF)' })
  const st = {
    ...m, mappings: [g.mapping],
    schemas: [...m.schemas, g.schemaRecord], namespaces: [...m.namespaces, ...g.namespaces],
    objectTypes: [...m.objectTypes, ...g.objectTypes], facts: [...m.facts, ...g.facts],
    subtypes: [...m.subtypes, ...g.subtypes], constraints: [...m.constraints, ...g.constraints],
    populations: { ...m.populations, ...g.populations }, factPopulations: { ...m.factPopulations, ...g.factPopulations },
  }
  return { g, st }
}

test('ontology-bound: own names and the inverse property have rules', () => {
  const { g, st } = bound()
  assert.ok(g.objectTypes.some(o => o.iri?.endsWith('#Human')))
  const inv = g.facts.find(f => f.iri?.endsWith('#inBuilding'))
  assert.ok(inv, 'the inverse property is a fact type of the RDF schema')
  assert.ok(g.mapping.rules.some(r => /\(inverse\)$/.test(r.name)))
  for (const r of g.mapping.rules) assert.deepEqual(checkRule(r, g.mapping, st).filter(m => m.level === 'error'), [], r.name)
  const rt = roundTrip(st, g.mapping, 'forward')
  assert.deepEqual(rt.compare.filter(c => c.lost || c.gained).map(c => c.name), [])
  assert.equal(st.factPopulations[inv.id]?.length, 1)
})

test('ontology-bound: accounting, nothing lost', () => {
  const { g, st } = bound()
  const r = accountMapping(st, g.mapping)
  for (const side of ['source', 'target']) {
    const open = r.sides[side].filter(x => x.status === 'lost' || x.status === 'unknown').map(x => `${x.key} ${x.status}: ${x.reason}`)
    assert.deepEqual(open, [], side)
  }
})

// Runs into the RDF schema name nodes as the data graph does (rule.node,
// src/rdf/nodeIris.js): by IRI templates, else <data#><Class>_<values>,
// also nodes with a composite identifier; nothing invented.
test('runs into the RDF schema name nodes as the data graph does', () => {
  for (const tpl of [false, true]) {
    // the population's values as text, as files hold them
    const text = (m) => { m.populations = { ...m.populations, P: ['1', '2'], Nr: ['1', '2'] }; m.factPopulations = { ...m.factPopulations, f_name: [['1', 'Ann'], ['2', 'Bob']], f_smokes: [['2']] }; return m }
    const { g, st } = bound(tpl ? (m) => {
      text(m)
      m.schemas[0].owl = { dataNs: 'https://example.org/id/' }
      m.objectTypes.find(o => o.id === 'P').owl = { iriTemplate: 'person/{PersonNr}' }
      m.objectTypes.find(o => o.id === 'R').owl = { iriTemplate: 'https://example.org/room/{1}-{2}' }
      return m
    } : text)
    assert.ok(g.mapping.rules.filter(r => r.node).length >= 4)
    const run = runMapping(st, g.mapping, 'forward')
    assert.deepEqual(run.invented, [])
    const made = [...new Set(run.populations[IRI_ID])].sort()
    assert.deepEqual(made, [...new Set(st.populations[IRI_ID])].sort())
    if (tpl) assert.deepEqual(made, ['https://example.org/id/Building_MAL', 'https://example.org/id/person/1', 'https://example.org/id/person/2', 'https://example.org/room/MAL-151'])
  }
})

// Encoding choices (feature 5): a unary written as a boolean property has a
// rule for true and one for false, and the mapping loses nothing.
test('a unary as a boolean property: rules for true and false, nothing lost', () => {
  const { g, st } = bound((m) => { m.facts.find(f => f.id === 'f_smokes').owl = { encoding: 'property' }; return m })
  const names = g.mapping.rules.map(r => r.name)
  assert.ok(names.some(n => /smokes: false$/.test(n)), names.join(', '))
  for (const r of g.mapping.rules) assert.deepEqual(checkRule(r, g.mapping, st).filter(m => m.level === 'error'), [], r.name)
  const rt = roundTrip(st, g.mapping, 'forward')
  assert.deepEqual(rt.compare.filter(c => c.lost || c.gained).map(c => c.name), [])
  const r = accountMapping(st, g.mapping)
  assert.deepEqual(r.sides.source.filter(x => x.status === 'lost' || x.status === 'unknown').map(x => x.key), [])
  assert.deepEqual(r.sides.target.filter(x => x.status === 'lost').map(x => x.key), [])
  // E ⊑ ∃p.xsd:boolean: the rule for false gives every other instance a value
  // (the round trip's node is compared with its root type's instances too).
  assert.deepEqual(r.sides.target.filter(x => x.status === 'unknown').map(x => [x.key, x.reason]), [])
})
