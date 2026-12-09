// The RDF profile (encoding G, src/rdf/encodingG.js) and the closure of a
// graph (src/rdf/closure.js): node --test tests/rdf/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importRdf, RESOURCE_ID, IRI_ID, IRI_FACT_ID } from '../../src/rdf/encodingG.js'
import { rlClosure } from '../../src/rdf/closure.js'
import { Graph, parseTurtle } from '../../src/import/owl.js'
import { makePopulationEvaluator } from '../../src/logic/derivedPopulation.js'
import { rdfProfileIssues } from '../../src/rdf/profileIssues.js'

const fixture = fs.readFileSync(new URL('../export/fixtures/university-plain.ttl', import.meta.url), 'utf8')
const shapes = fs.readFileSync(new URL('../export/fixtures/library-shapes.ttl', import.meta.url), 'utf8')
const U = 'http://example.org/uni#'
const { data } = importRdf({ ontology: fixture })
const s = data.schema
const ot = (iri) => s.objectTypes.find(o => o.iri === U + iri)
const fact = (iri) => s.factTypes.find(f => f.iri === U + iri)
const withSource = (re) => s.externalConstraints.filter(c => re.test(c.owlSource?.text ?? ''))
// a state for the evaluator: the model's collections under the store's names
const state = (m) => ({ schemas: m.schema.schemas.map(x => ({ ...x })), objectTypes: m.schema.objectTypes.map(o => ({ ...o, schemaId: 'schema_rdf' })), facts: m.schema.factTypes.map(f => ({ ...f, schemaId: 'schema_rdf' })),
  subtypes: m.schema.subtypes.map(x => ({ ...x, schemaId: 'schema_rdf' })), constraints: m.schema.externalConstraints.map(c => ({ ...c, schemaId: 'schema_rdf' })), populations: m.populations, factPopulations: m.factPopulations })

test('one root Resource identified by IRI; classes below it, overlapping', () => {
  assert.equal(s.schemas[0].profile, 'rdf')
  const roots = s.objectTypes.filter(o => o.kind === 'entity' && !s.subtypes.some(st => st.subId === o.id))
  assert.deepEqual(roots.map(o => o.id), [RESOURCE_ID])
  const iri = s.factTypes.find(f => f.id === IRI_FACT_ID)
  assert.deepEqual(iri.roles.map(r => r.objectTypeId), [RESOURCE_ID, IRI_ID])
  assert.deepEqual(iri.preferredUniqueness, [[1]])
  assert.ok(s.subtypes.every(st => st.inheritsPreferredIdentifier))
  // Professor ⊑ Staff, Staff ⊑ Person, Person ⊑ Resource
  const sup = (t) => s.subtypes.filter(st => st.subId === t.id).map(st => st.superId)
  assert.deepEqual(sup(ot('Professor')), [ot('Staff').id])
  assert.deepEqual(sup(ot('Person')), [RESOURCE_ID])
  // no exclusion is made up: Student and Staff are disjoint only by their axiom
  assert.equal(withSource(/AllDisjointClasses/).length, 1)
  assert.deepEqual(rdfProfileIssues(state(data)), [])
})

test('properties are binary fact types with the spanning uniqueness only, played by the stated domain and range', () => {
  const t = fact('teaches')
  assert.deepEqual(t.roles.map(r => r.objectTypeId), [ot('Staff').id, ot('Course').id])
  assert.deepEqual(t.uniqueness.map(u => u.roles), [[0, 1]])
  assert.ok(t.roles.every(r => !r.mandatory))
  // a union domain: Resource plays the role, the constraint says the rest
  assert.equal(fact('mentors').roles[0].objectTypeId, RESOURCE_ID)
  assert.equal(withSource(/mentors rdfs:domain/).length, 1)
})

test('every axiom is a constraint keeping its source text', () => {
  assert.ok(s.externalConstraints.every(c => c.constraintType === 'formula' && c.owlSource?.text))
  const key = withSource(/:Course owl:hasKey \( :code \)/)
  assert.equal(key.length, 1)
  const chain = withSource(/propertyChainAxiom \( :worksIn \[ owl:inverseOf :worksIn \] \)/)
  assert.equal(chain.length, 1)
  assert.equal(withSource(/:teaches rdfs:domain :Staff/).length, 1)
})

test('the population is the graph closed under the Horn part (no sameAs)', () => {
  const g = new Graph(parseTurtle(`
    @prefix : <http://x/> . @prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
    :A rdfs:subClassOf :B . :p rdfs:domain :A . :q rdfs:subPropertyOf :p . :r a owl:TransitiveProperty .
    :t owl:inverseOf :p . :f a owl:FunctionalProperty .
    :C owl:equivalentClass [ a owl:Restriction ; owl:onProperty :p ; owl:someValuesFrom :B ] .
  `).quads)
  const facts = parseTurtle(`@prefix : <http://x/> . :a :q :b . :b a :B . :x :r :y . :y :r :z . :m :f :n1 . :m :f :n2 .`).quads
  const c = rlClosure(g, facts)
  const has = (n, cls) => c.types.get(`http://x/${n}`)?.has(`http://x/${cls}`) ?? false
  const holds = (p, a, b) => c.props.get(`http://x/${p}`)?.get(`http://x/${a}`)?.has(`http://x/${b}`) ?? false
  assert.ok(holds('p', 'a', 'b'))        // prp-spo1
  assert.ok(has('a', 'A') && has('a', 'B'))   // prp-dom, cax-sco
  assert.ok(has('a', 'C'))               // cls-svf1 through the equivalence
  assert.ok(holds('t', 'b', 'a'))        // prp-inv
  assert.ok(holds('r', 'x', 'z'))        // prp-trp
  // a functional property infers no sameAs: n1 and n2 stay two nodes
  assert.ok(holds('f', 'm', 'n1') && holds('f', 'm', 'n2'))
})

test('duplicate keys are violations, not identities', () => {
  const { data: m } = importRdf({ ontology: fixture, data: `@prefix : <${U}> . :c1 a :Course ; :code "DB" . :c2 a :Course ; :code "DB" .` })
  const st = state(m)
  const keyC = st.constraints.find(c => /:Course owl:hasKey/.test(c.owlSource.text))
  const ev = makePopulationEvaluator(st)
  assert.equal(ev.closedFormula(keyC.rule).holds, false)
  const titleC = st.constraints.find(c => /owl:onProperty :title ; owl:maxCardinality 1/.test(c.owlSource.text))
  assert.equal(ev.closedFormula(titleC.rule).holds, true)
})

test('a shapes graph: constraints from its shapes, with the shapes as source', () => {
  const { data: m } = importRdf({ ontology: shapes })
  const sc = m.schema
  assert.equal(sc.schemas[0].profile, 'rdf')
  assert.ok(sc.externalConstraints.length > 0)
  assert.ok(sc.externalConstraints.every(c => c.owlSource.kind === 'shape' || c.owlSource.kind === 'both'))
  assert.ok(sc.externalConstraints.some(c => /sh:property|sh:path/.test(c.owlSource.text)))
  assert.deepEqual(rdfProfileIssues(state(m)), [])
})

test('a data sub-property with another datatype meets its super-property by value', () => {
  const ttl = `@prefix : <http://example.org/f#> . @prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
:year a owl:DatatypeProperty ; rdfs:range rdfs:Literal .
:birthYear a owl:DatatypeProperty ; rdfs:range xsd:integer ; rdfs:subPropertyOf :year .
:p :birthYear 1965 .`
  const m = importRdf({ ontology: ttl }).data
  const sub = m.schema.externalConstraints.find(c => /subPropertyOf/.test(c.owlSource.text))
  assert.ok(sub)
  assert.equal(makePopulationEvaluator(state(m)).closedFormula(sub.rule).holds, true)
})

test('problem messages name the axiom in DL notation, IRIs short', async () => {
  const { constraintLabel } = await import('../../src/rdf/sourceLabel.js')
  const ttl = `@prefix : <http://example.org/f#> . @prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
:Man owl:equivalentClass [ owl:intersectionOf ( :Person [ a owl:Restriction ; owl:onProperty :hasSex ; owl:someValuesFrom :Male ] ) ] .
:hasSex a owl:ObjectProperty . :Person a owl:Class . :Male a owl:Class .`
  const m = importRdf({ ontology: ttl }).data
  const c = m.schema.externalConstraints.find(c => /equivalentClass/.test(c.owlSource.text))
  assert.equal(c.owlSource.dl, '<http://example.org/f#Man> ≡ <http://example.org/f#Person> ⊓ ∃<http://example.org/f#hasSex>.<http://example.org/f#Male>')
  const nss = m.schema.namespaces
  assert.equal(constraintLabel(c, nss, m.schema.schemas[0].namespaceId), 'The axiom Man ≡ Person ⊓ ∃hasSex.Male')
})
