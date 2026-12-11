// Reuse of existing vocabularies and alignments (stage 6b of
// docs/logic/owl-profile.tex, sec:ontomode, feature 2): the export declares
// a reused term by its type only and keeps what would change it out of OWL;
// alignments are OWL axioms marked ffbm:alignment; the import reads both back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { importOwl } from '../../src/import/owl.js'
import { elementNames } from '../../src/export/owlSettings.js'
import { expandTerm, compactTerm } from '../../src/export/vocabularies.js'
import { model } from './fixtures/reuseModel.mjs'

test('a reused term is declared by its type only', () => {
  const ex = exportOwl(model(), { schemaId: 's' })
  assert.match(ex.ttl, /^foaf:Person a owl:Class ;\s+ffbm:label "Person"@en ;\s+ffbm:id "P" ;\s+ffbm:reused true \./m)
  assert.match(ex.ttl, /^foaf:name a owl:DatatypeProperty ;[^.]*ffbm:domain foaf:Person ;\s+ffbm:range :Name/ms)
  assert.doesNotMatch(ex.ttl, /^foaf:name[^.]*rdfs:(domain|range|label)/ms)
  // axioms with a reused term on the left are not asserted
  assert.doesNotMatch(ex.ttl, /^foaf:(Person|name) (rdfs:subClassOf|owl:hasKey|a owl:FunctionalProperty)/m)
  assert.match(ex.ttl, /^foaf:name ffbm:unasserted "foaf:name a owl:FunctionalProperty \." \./m)
  assert.match(ex.ttl, /^foaf:Person ffbm:unasserted ".*foaf:Person owl:hasKey/m)
  // an axiom about the schema's own class that names a reused one stays
  assert.match(ex.ttl, /^:Student rdfs:subClassOf foaf:Person \./m)
  assert.match(ex.ttl, /^:hasPersonNr a owl:DatatypeProperty ;[^.]*rdfs:domain foaf:Person/ms)
  // the shapes check them as for any element
  assert.match(ex.shacl, /sh:path foaf:name ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1/)
  // without the setting the namespace is an ordinary one
  const plain = exportOwl(model(false), { schemaId: 's' })
  assert.match(plain.ttl, /^foaf:Person a owl:Class ;\s+rdfs:label/m)
  assert.doesNotMatch(plain.ttl, /ffbm:reused|ffbm:unasserted|ffbm:alignment/)
})

test('alignments are OWL axioms marked ffbm:alignment', () => {
  const ex = exportOwl(model(), { schemaId: 's' })
  assert.match(ex.ttl, /^:Course owl:equivalentClass <https:\/\/schema\.org\/Course> \./m)
  assert.match(ex.ttl, /^:Student rdfs:subClassOf <https:\/\/schema\.org\/Person> \./m)
  assert.match(ex.ttl, /^:enrolsInCourse rdfs:subPropertyOf <http:\/\/example\.org\/other#attends> \./m)
  assert.match(ex.ttl, /^:enrolsInCourse owl:inverseOf <https:\/\/schema\.org\/attendee> \./m)
  assert.match(ex.ttl, /owl:annotatedTarget <https:\/\/schema\.org\/Course> ; ffbm:alignment "schema:Course"/)
  assert.match(ex.ttl, /^<https:\/\/schema\.org\/attendee> a owl:ObjectProperty \./m)
  // no shape checks them
  assert.doesNotMatch(ex.shacl, /schema\.org/)
  // a target that is no IRI is reported
  const m = model()
  m.objectTypes.find(o => o.id === 'C').owl.align.push({ rel: 'sub', iri: 'nope:Thing' })
  assert.ok(exportOwl(m, { schemaId: 's' }).report.some(r => r.level === 'warn' && /nope:Thing is no IRI/.test(r.text)))
})

test('the import gives reuse and alignments back', () => {
  const ex = exportOwl(model(), { schemaId: 's' })
  const { data } = importOwl({ ontology: ex.ttl, shapes: ex.shacl })
  const s = data.schema
  assert.equal(s.namespaces.find(n => n.prefix === 'foaf').vocabulary, true)
  const P = s.objectTypes.find(o => o.id === 'P')
  assert.equal(P.name, 'Person')
  assert.equal(P.namespaceId, 'foaf')
  assert.deepEqual(s.objectTypes.find(o => o.id === 'C').owl, { align: [{ rel: 'equivalent', iri: 'schema:Course' }] })
  assert.deepEqual(s.factTypes.find(f => f.id === 'f_en').owl.align.map(a => a.rel), ['sub', 'inverse'])
  // the reused property's players, uniqueness and mandatory role
  const fn = s.factTypes.find(f => f.id === 'f_name')
  assert.deepEqual(fn.roles.map(r => r.objectTypeId), ['P', 'N'])
  assert.equal(fn.roles[0].mandatory, true)
  // Student stays a subtype of Person, not of schema:Person
  assert.deepEqual(s.subtypes.map(x => [x.subId, x.superId]), [['S', 'P']])
  // and the export of what it gives is the same
  const st = { ...s, facts: s.factTypes, constraints: s.externalConstraints }
  const again = exportOwl(st, { schemaId: s.schemas[0].id, name: 'Test' })
  const strip = (t) => t.split('\n').filter(l => !/^#|ffbm:id|Participation\d|shape:Participation/.test(l)).sort().join('\n')
  assert.equal(strip(again.ttl), strip(ex.ttl))
  assert.equal(strip(again.shacl), strip(ex.shacl))
})

test('terms and the Inspector', () => {
  assert.equal(expandTerm('foaf:Person'), 'http://xmlns.com/foaf/0.1/Person')
  assert.equal(expandTerm('<http://x.org/a#B>'), 'http://x.org/a#B')
  assert.equal(expandTerm('ex:A', [{ prefix: 'ex', iri: 'http://e.org/#' }]), 'http://e.org/#A')
  assert.equal(expandTerm('nope:A'), null)
  assert.equal(compactTerm('https://schema.org/Person'), 'schema:Person')
  const st = model()
  assert.equal(elementNames(st, 's', st.objectTypes.find(o => o.id === 'P')).reused, true)
  assert.equal(elementNames(st, 's', st.objectTypes.find(o => o.id === 'S')).reused, false)
})
