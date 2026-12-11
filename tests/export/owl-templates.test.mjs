// IRI templates, the data namespace and the ontology header of
// ontology-bound schemas (features 3 and 7 of docs/logic/owl-profile.tex,
// sec:ontomode; src/export/iriTemplates.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { importOwl } from '../../src/import/owl.js'
import { parseTemplate, identifierLeaves, expandTemplate, encodeForUri } from '../../src/export/iriTemplates.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, schemaId: 's', ...extra })
let n = 0
const role = (objectTypeId, extra = {}) => ({ id: `r${n++}`, objectTypeId, ...extra })
const text = { profileId: 'abstract', datatypeId: 'text' }
const fact = (id, roles, readingParts, uniqueness, extra = {}) => ({ id, schemaId: 's', arity: roles.length, roles, readingParts, uniqueness, ...extra })

// Person(.nr); Building(.code); Room (Building, RoomNr); Person works in Room on Day
function model({ bound = true, room = 'room/{BuildingCode}/{RoomNr}', person = 'https://example.org/people/{1}', owl = {} } = {}) {
  const objectTypes = [
    ot('P', 'Person', 'entity', { owl: { iriTemplate: person } }), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: { profileId: 'abstract', datatypeId: 'integer' } }),
    ot('B', 'Building'), ot('BC', 'BuildingCode', 'value', { datatypeAssignment: text }),
    ot('R', 'Room', 'entity', { owl: { iriTemplate: room } }), ot('RN', 'RoomNr', 'value', { datatypeAssignment: text }),
    ot('D', 'Day', 'value', { datatypeAssignment: text }),
  ]
  const facts = [
    fact('f_nr', [role('P'), role('Nr')], ['', 'has', ''], [{ id: 'u1', roles: [1] }], { preferredUniqueness: [[1]] }),
    fact('f_bc', [role('B'), role('BC')], ['', 'has', ''], [{ id: 'u9', roles: [1] }, { id: 'u10', roles: [0] }], { preferredUniqueness: [[1]] }),
    fact('f_in', [role('R', { mandatory: true }), role('B')], ['', 'is in', ''], [{ id: 'u11', roles: [0] }]),
    fact('f_rn', [role('R', { mandatory: true }), role('RN')], ['', 'has', ''], [{ id: 'u12', roles: [0] }]),
    fact('f_works', [role('P'), role('R'), role('D')], ['', 'works in', 'on', ''], [{ id: 'u13', roles: [0, 2] }],
      { owl: { iriTemplate: 'work/{1}-{Day}' } }),
  ]
  const constraints = [{ id: 'roomId', schemaId: 's', constraintType: 'uniqueness', isPreferredIdentifier: true, targetObjectTypeId: 'R',
    sequences: [[{ kind: 'role', factId: 'f_in', roleIndex: 1 }, { kind: 'role', factId: 'f_rn', roleIndex: 1 }]] }]
  return {
    schemas: [{ id: 's', name: 'Test', profile: 'orm2', ...(bound && { owl: { bound: true, ...owl } }) }],
    namespaces: [], objectTypes, facts, subtypes: [], constraints, diagrams: [],
    populations: { P: [1], Nr: [1], B: ['MAL'], BC: ['MAL'], R: [['MAL', '1.51 A']], RN: ['1.51 A'], D: ['Mon'] },
    factPopulations: { f_in: [], f_rn: [], f_works: [[1, ['MAL', '1.51 A'], 'Mon']] },
  }
}

test('templates read against the identifier', () => {
  const leaves = [{ name: 'BuildingCode' }, { name: 'RoomNr' }]
  assert.deepEqual(parseTemplate('room/{BuildingCode}/{2}', leaves).pieces, [{ lit: 'room/' }, { slot: 0 }, { lit: '/' }, { slot: 1 }])
  assert.match(parseTemplate('room/{3}', leaves).error, /has 2 values/)
  assert.match(parseTemplate('room/{Floor}', leaves).error, /no value of the identifier is a Floor/)
  assert.match(parseTemplate('room', leaves).error, /names no value/)
  assert.match(parseTemplate('room/{RoomNr}', leaves).warning, /\{1\} \(BuildingCode\)/)
  assert.match(parseTemplate('a/{1}/{1}', [{ name: 'X' }, { name: 'X' }]).warning, /\{2\}/)
  assert.match(parseTemplate('{X}', [{ name: 'X' }, { name: 'X' }]).error, /say which by number/)
  assert.equal(expandTemplate(parseTemplate('r/{1}', [{ name: 'X' }]).pieces, ["1.51 A/b's"], 'http://d/'), "http://d/r/1.51%20A%2Fb%27s")
  assert.equal(encodeForUri("a~b!c"), 'a~b%21c')
})

test('the data graph names nodes by their templates', () => {
  const ex = exportOwl(model(), { schemaId: 's', data: true })
  assert.match(ex.data, /<https:\/\/example\.org\/people\/1> a :Person/)
  assert.match(ex.data, /<http:\/\/example\.org\/freefbm\/test\/data#room\/MAL\/1\.51%20A> a :Room/)
  assert.match(ex.data, /<http:\/\/example\.org\/freefbm\/test\/data#work\/1-Mon> a :PersonWorksInRoomOnDay/)
  assert.match(ex.ttl, /:Room a owl:Class[^.]*ffbm:iriTemplate "room\/\{BuildingCode\}\/\{RoomNr\}"/s)
  // the leaves of a composite identifier
  const gc = ex.graphContext
  assert.deepEqual(identifierLeaves('R', gc).map(l => l.name), ['BuildingCode', 'RoomNr'])
  assert.deepEqual(identifierLeaves('f_works', gc).map(l => l.name), ['PersonNr', 'BuildingCode', 'RoomNr', 'Day'])
  // a plain schema keeps its templates but does not use them
  const plain = exportOwl(model({ bound: false }), { schemaId: 's', data: true })
  assert.match(plain.data, /data:Room_MAL\.1%2E51%20A|<[^>]*data#Room_MAL\.1%2E51%20A>/)
  assert.doesNotMatch(plain.ttl, /iriTemplate/)
})

test('the data namespace and clashes', () => {
  const ex = exportOwl(model({ room: 'room/{RoomNr}', owl: { dataNs: 'https://data.example.org/' } }), { schemaId: 's', data: true })
  assert.match(ex.data, /@prefix data: <https:\/\/data\.example\.org\/> \./)
  assert.match(ex.data, /<https:\/\/data\.example\.org\/room\/1\.51%20A> a :Room/)
  assert.match(ex.ttl, /ffbm:dataNamespace <https:\/\/data\.example\.org\/>/)
  // two instances named alike are noted
  const m = model({ room: 'room/{RoomNr}' })
  m.populations.B = ['MAL', 'KIN']; m.populations.BC = ['MAL', 'KIN']; m.populations.R = [['MAL', '1'], ['KIN', '1']]; m.populations.RN = ['1']
  const clash = exportOwl(m, { schemaId: 's', data: true })
  assert.ok(clash.report.some(r => /IRI of another instance/.test(r.text)), clash.report.map(r => r.text).join('\n'))
  // a bad template is reported and not used
  const bad = exportOwl(model({ room: 'room/{Floor}' }), { schemaId: 's', data: true })
  assert.ok(bad.report.some(r => /IRI template of Room is not used: \{Floor\}/.test(r.text)))
  assert.match(bad.data, /Room_MAL/)
})

test('the ontology header', () => {
  const header = { title: 'Rooms', description: 'Who works where', versionIri: 'https://example.org/rooms/1.0', versionInfo: '1.0',
    creators: ['Ann', 'Bob'], licence: 'https://creativecommons.org/licenses/by/4.0/', imports: ['http://xmlns.com/foaf/0.1/'] }
  const ex = exportOwl(model({ owl: { header } }), { schemaId: 's' })
  assert.match(ex.ttl, /@prefix dcterms: <http:\/\/purl\.org\/dc\/terms\/> \./)
  assert.match(ex.ttl, /dcterms:title "Rooms" ;/)
  assert.match(ex.ttl, /owl:versionIRI <https:\/\/example\.org\/rooms\/1\.0> ;/)
  assert.match(ex.ttl, /dcterms:creator "Ann", "Bob" ;/)
  assert.match(ex.ttl, /dcterms:license <https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/> ;/)
  assert.match(ex.ttl, /owl:imports <http:\/\/xmlns\.com\/foaf\/0\.1\/> ;/)
  // read back
  const back = importOwl({ ontology: ex.ttl, shapes: ex.shacl })
  const s = back.data.schema.schemas[0]
  assert.deepEqual(s.owl.header, header)
  const room = back.data.schema.objectTypes.find(o => o.name === 'Room')
  assert.equal(room.owl.iriTemplate, 'room/{BuildingCode}/{RoomNr}')
  const works = back.data.schema.factTypes.find(f => f.roles.length === 3)
  assert.equal(works.owl?.iriTemplate, 'work/{1}-{Day}')
})

test('the data namespace comes back', () => {
  const ex = exportOwl(model({ owl: { dataNs: 'https://data.example.org/' } }), { schemaId: 's', data: true })
  const back = importOwl({ ontology: ex.ttl, shapes: ex.shacl, data: ex.data })
  assert.equal(back.data.schema.schemas[0].owl.dataNs, 'https://data.example.org/')
  const again = exportOwl({ ...model(), schemas: back.data.schema.schemas.map(s => ({ ...s, id: 's' })) }, { schemaId: 's', data: true })
  assert.match(again.data, /<https:\/\/data\.example\.org\/room\/MAL\/1\.51%20A>/)
})

test('Generate ontology: the RDF schema names its nodes by the templates, and the mapping runs there and back', async () => {
  const { generateOntology } = await import('../../src/rdf/generateOntology.js')
  const { roundTrip } = await import('../../src/mapping/runMapping.js')
  const header = { title: 'Rooms', versionIri: 'https://example.org/rooms/1.0', imports: ['http://xmlns.com/foaf/0.1/'] }
  const m = { ...model({ owl: { header } }), mappings: [] }
  const g = generateOntology(m, 's', { schemaId: 'g', name: 'Test (RDF)' })
  assert.ok((g.populations.rdf_iri ?? Object.values(g.populations).flat()).some(v => v === 'https://example.org/people/1'),
    JSON.stringify(g.populations).slice(0, 400))
  const st = {
    ...m, schemas: [...m.schemas, g.schemaRecord], namespaces: [...m.namespaces, ...g.namespaces],
    objectTypes: [...m.objectTypes, ...g.objectTypes], facts: [...m.facts, ...g.facts],
    subtypes: [...m.subtypes, ...g.subtypes], constraints: [...m.constraints, ...g.constraints],
    populations: { ...m.populations, ...g.populations }, factPopulations: { ...m.factPopulations, ...g.factPopulations },
    mappings: [g.mapping],
  }
  // the header says nothing the RDF schema reads as a class, property or constraint
  assert.ok(!g.objectTypes.some(o => /foaf|rooms/.test(o.iri ?? '')))
  assert.ok(!g.constraints.some(c => /versionIRI|imports|dcterms/.test(c.owlSource?.text ?? '')))
  const rt = roundTrip(st, g.mapping, 'forward')
  assert.deepEqual(rt.compare.filter(c => c.lost || c.gained), [])
})
