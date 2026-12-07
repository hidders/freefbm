// A property without a domain or range on plain OWL import
// (src/import/owlPlain.js): every root type goes below Thing, and a class
// defined as the union of named classes is covered by its subtypes, not
// derived from them (Wine: WineDescriptor ≡ WineTaste ⊔ WineColor).
// node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importOwl } from '../../src/import/owl.js'

const E = 'http://example.org/w#'
const ttl = `
@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix : <${E}> .
:Wine a owl:Class . :Region a owl:Class . :Winery a owl:Class .
:WineDescriptor a owl:Class ; owl:equivalentClass [ a owl:Class ; owl:unionOf ( :WineTaste :WineColor ) ] .
:WineTaste a owl:Class . :WineColor a owl:Class ; owl:equivalentClass [ a owl:Class ; owl:oneOf ( :Red :White ) ] .
:locatedIn a owl:ObjectProperty ; rdfs:range :Region .
:hasColor a owl:ObjectProperty ; rdfs:domain :Wine ; rdfs:range :WineColor .
:name a owl:DatatypeProperty, owl:FunctionalProperty ; rdfs:domain :Winery ; rdfs:range xsd:string .
:Winery rdfs:subClassOf [ a owl:Restriction ; owl:onProperty :name ; owl:cardinality "1"^^xsd:nonNegativeInteger ] .
:Winery owl:hasKey ( :name ) .
`
const { data, log } = importOwl({ ontology: ttl })
const s = data.schema
const ot = (n) => s.objectTypes.find(o => o.name === n)
const up = (n) => s.subtypes.filter(st => st.subId === ot(n).id)

test('a property without a domain puts every root type below Thing', () => {
  const roots = s.objectTypes.filter(o => o.kind === 'entity' && !s.subtypes.some(st => st.subId === o.id)).map(o => o.name)
  assert.deepEqual(roots, ['Thing'])
  for (const n of ['Wine', 'Region', 'WineDescriptor']) assert.equal(s.objectTypes.find(o => o.id === up(n)[0].superId).name, 'Thing')
  assert.equal(ot('Thing').refModeName, 'IRI')
  assert.ok(log.some(e => /root types? put below Thing/.test(e.text)))
})

test('a root type with a key keeps it as an identifier of its own', () => {
  assert.equal(up('Winery')[0].inheritsPreferredIdentifier, false)
  const nameFact = s.factTypes.find(f => f.roles[0].objectTypeId === ot('Winery').id)
  assert.deepEqual(nameFact.preferredUniqueness, [[1]])
  assert.notEqual(up('Wine')[0].inheritsPreferredIdentifier, false)
})

test('a union of named classes is covered by its subtypes, not derived from them', () => {
  assert.equal(ot('WineDescriptor').derivation, undefined)
  assert.equal(ot('WineColor').derivation, 'derived')
  for (const n of ['WineTaste', 'WineColor']) assert.equal(up(n)[0].superId, ot('WineDescriptor').id)
  const cover = s.externalConstraints.find(c => JSON.stringify(c).includes(ot('WineTaste').id) && JSON.stringify(c).includes(ot('WineColor').id))
  assert.ok(cover, 'a constraint that each WineDescriptor is a WineTaste or a WineColor')
  assert.ok((ot('WineDescriptor').importNotes ?? []).some(n => /union of WineTaste and WineColor/.test(n.text)))
})
