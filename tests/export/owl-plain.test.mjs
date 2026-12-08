// Import of plain OWL ontologies (src/import/owlPlain.js): node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importOwl } from '../../src/import/owl.js'

const fixture = fs.readFileSync(new URL('./fixtures/university-plain.ttl', import.meta.url), 'utf8')
const { data, log, plain } = importOwl({ ontology: fixture })
const s = data.schema
const ot = (name) => s.objectTypes.find(o => o.name === name)
const fact = (reading, player) => s.factTypes.find(f => f.readingParts?.[1] === reading && (!player || f.roles[0].objectTypeId === ot(player)?.id))
const sup = (sub) => s.subtypes.filter(st => st.subId === ot(sub).id).map(st => s.objectTypes.find(o => o.id === st.superId).name)
const logged = (re) => log.some(e => re.test(e.text))

test('plain ontology: read at face value, with a note saying so', () => {
  assert.ok(plain)
  assert.ok(logged(/closed, finite reading/))
})

test('classes and hierarchy: subtype links, transitively reduced; a union below the common superclass', () => {
  assert.deepEqual(sup('Professor'), ['Staff member'])
  assert.deepEqual(sup('Student'), ['StaffOrStudent'])
  assert.deepEqual(sup('StaffOrStudent'), ['Person'])
  assert.equal(ot('Person').definition, 'Someone the university knows.')
  assert.equal(ot('Person').lexicon.nl.name, 'Persoon')
})

test('properties: readings, value types named after data properties, inverses as one fact type', () => {
  const teaches = fact('teaches')
  assert.ok(teaches)
  assert.deepEqual(teaches.alternativeReadings, [{ roleOrder: [1, 0], parts: ['', 'is taught by', ''] }])
  assert.ok(ot('Name') && ot('Name').kind === 'value')
  assert.equal(ot('Name').datatypeAssignment.datatypeId, 'xs:string')
  assert.ok(fact('works in'))
  assert.deepEqual(ot('Grade').valueRange.map(v => v.value), ['A', 'B', 'C', 'F'])
})

test('identification: keys of functional mandatory properties, else the IRI', () => {
  const nr = s.factTypes.find(f => f.roles[1].objectTypeId === ot('PersonNr').id)
  assert.deepEqual(nr.preferredUniqueness, [[1]])
  // locatedIn has no domain or range: every root type goes below Thing, which
  // is referred to by IRI; a root with a key keeps it as its own identifier
  assert.equal(ot('Thing').refModeName, 'IRI')
  const up = (t) => s.subtypes.filter(st => st.subId === ot(t).id)
  assert.equal(up('Department')[0].superId, ot('Thing').id)
  assert.notEqual(up('Department')[0].inheritsPreferredIdentifier, false)
  assert.equal(up('Person')[0].superId, ot('Thing').id)
  assert.equal(up('Person')[0].inheritsPreferredIdentifier, false)
  assert.deepEqual(s.objectTypes.filter(o => o.kind === 'entity' && !s.subtypes.some(st => st.subId === o.id)).map(o => o.name), ['Thing'])
  const enrolKey = s.externalConstraints.find(c => c.isPreferredIdentifier && c.targetObjectTypeId === ot('Enrolment').id)
  assert.equal(enrolKey.sequences[0].length, 2)
})

test('constraints: mandatory, uniqueness, frequency, rings, exclusion', () => {
  const worksIn = fact('works in')
  assert.ok(worksIn.roles[0].mandatory)
  assert.ok(worksIn.uniqueness.some(u => u.roles.join() === '0'))
  assert.deepEqual(fact('teaches').internalFrequency.map(f => [f.roles, f.range[0].upper]), [[[1], '3']])
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'ring' && c.ringTypes.includes('irreflexive')))
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'exclusion'))
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'formula'))   // headedBy only Professors
  // Department ⊑ ∃locatedIn.{Bloomsbury}: the individual named by its IRI
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'formula' && JSON.stringify(c.rule).includes('"http://example.org/uni#Bloomsbury"')))
  assert.ok(!logged(/Left out: a value restriction to an individual/))
})

test('rules: defined classes are derived subtypes; chains, sub-properties and transitivity semi-derived', () => {
  assert.equal(ot('Teacher').derivation, 'derived')
  assert.equal(ot('Senior').derivation, 'derived')
  assert.equal(fact('requires').derivation, 'semiDerived')
  assert.equal(fact('is colleague of').derivation, 'semiDerived')
})

test('a class below unrelated root classes: the roots get the common supertype Thing', () => {
  const ttl = `
@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix ex: <http://example.org/r#> .
ex:Agent a owl:Class . ex:SpatialThing a owl:Class . ex:Document a owl:Class .
ex:Person a owl:Class ; rdfs:subClassOf ex:Agent, ex:SpatialThing .
ex:Thing a owl:Class .`
  const { data, log } = importOwl({ ontology: ttl })
  const sc = data.schema
  const name = (id) => sc.objectTypes.find(o => o.id === id)?.name
  const supers = (n) => sc.subtypes.filter(st => name(st.subId) === n).map(st => name(st.superId)).sort()
  assert.deepEqual(supers('Person'), ['Agent', 'SpatialThing'])
  const top = supers('Agent')
  assert.equal(top.length, 1)
  assert.deepEqual(supers('SpatialThing'), top)
  assert.notEqual(top[0], 'Thing', 'a fresh name next to the ontology\'s own Thing')
  assert.deepEqual(supers('Document'), [], 'roots without shared subclasses stay apart')
  assert.ok(log.some(e => /common supertype Thing/.test(e.text)))
})

test('a union of classes under different roots: below Thing, not narrowed', () => {
  const ttl = `
@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix ex: <http://example.org/u#> .
ex:Resource a owl:Class . ex:Asset a owl:Class .
ex:Catalog a owl:Class ; rdfs:subClassOf ex:Resource . ex:Dataset a owl:Class ; rdfs:subClassOf ex:Asset .
ex:title a owl:DatatypeProperty ; rdfs:domain [ a owl:Class ; owl:unionOf (ex:Catalog ex:Dataset) ] .`
  const { data, log } = importOwl({ ontology: ttl })
  const sc = data.schema
  assert.ok(!log.some(e => /spans several root types/.test(e.text)))
  const u = sc.objectTypes.find(o => o.name === 'CatalogOrDataset')
  assert.ok(u, 'the union is a type')
  const title = sc.factTypes.find(f => f.roles[0].objectTypeId === u.id)
  assert.ok(title, 'the property keeps the union as its domain')
  const name = (id) => sc.objectTypes.find(o => o.id === id)?.name
  const supers = (n) => sc.subtypes.filter(st => name(st.subId) === n).map(st => name(st.superId)).sort()
  assert.deepEqual(supers('Catalog'), ['CatalogOrDataset', 'Resource'])
  assert.deepEqual(supers('Resource'), ['Thing'])
  assert.deepEqual(supers('Asset'), ['Thing'])
  assert.deepEqual(supers('CatalogOrDataset'), ['Thing'])
})

test('a complex range said by a property, its inverse and its sub-properties is one constraint', () => {
  const ttl = `
@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix ex: <http://example.org/b#> .
ex:A a owl:Class . ex:B a owl:Class . ex:C a owl:Class ; rdfs:subClassOf ex:B . ex:D a owl:Class ; rdfs:subClassOf ex:B .
ex:dependsOn a owl:ObjectProperty ; rdfs:domain ex:A ;
  rdfs:range [ a owl:Class ; owl:intersectionOf ( ex:B [ a owl:Class ; owl:complementOf ex:C ] ) ] .
ex:hasDependent a owl:ObjectProperty ; owl:inverseOf ex:dependsOn ; rdfs:range ex:A ;
  rdfs:domain [ a owl:Class ; owl:intersectionOf ( ex:B [ a owl:Class ; owl:complementOf ex:C ] ) ] .
ex:p1 a owl:ObjectProperty ; rdfs:subPropertyOf ex:dependsOn .
ex:p2 a owl:ObjectProperty ; rdfs:subPropertyOf ex:dependsOn .`
  const { data, log } = importOwl({ ontology: ttl })
  const keys = data.schema.externalConstraints.map(({ id, ...c }) => JSON.stringify(c))
  assert.equal(keys.length, new Set(keys).size, 'no constraint twice')
  const dep = data.schema.factTypes.find(f => f.readingParts?.[1]?.includes('depends on'))
  assert.equal(data.schema.externalConstraints.filter(c => c.rule && JSON.stringify(c.rule).includes(dep.id)).length, 1)
  assert.ok(log.some(e => /said more than once/.test(e.text)))
})

test('at most one value for the members of a subclass: a uniqueness constraint that keeps the subclass', () => {
  const ttl = `
@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix ex: <http://example.org/w#> .
ex:Wine a owl:Class . ex:Grape a owl:Class . ex:Gamay a owl:Class ; rdfs:subClassOf ex:Wine . ex:Merlot a owl:Class ; rdfs:subClassOf ex:Wine .
ex:madeFrom a owl:ObjectProperty ; rdfs:domain ex:Wine ; rdfs:range ex:Grape .
ex:Gamay rdfs:subClassOf [ a owl:Restriction ; owl:onProperty ex:madeFrom ; owl:maxCardinality "1"^^xsd:nonNegativeInteger ] .
ex:Merlot rdfs:subClassOf [ a owl:Restriction ; owl:onProperty ex:madeFrom ; owl:maxCardinality "1"^^xsd:nonNegativeInteger ] .`
  const { data } = importOwl({ ontology: ttl })
  const sc = data.schema
  const id = (n) => sc.objectTypes.find(o => o.name === n).id
  const made = sc.factTypes.find(f => f.roles[0].objectTypeId === id('Wine'))
  assert.ok(!made.uniqueness.some(u => u.roles.length === 1 && u.roles[0] === 0), 'not every Wine')
  const ucs = sc.externalConstraints.filter(c => c.constraintType === 'uniqueness')
  assert.deepEqual(ucs.map(c => c.queries?.[0]?.free?.[0]?.typeId).sort(), [id('Gamay'), id('Merlot')].sort())
})
