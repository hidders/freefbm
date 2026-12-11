// Derive ORM2 schema, stage 4a (src/rdf/deriveOrm.js, src/rdf/deriveRules.js):
// inverse pairs, union supertypes, definitions as derived subtypes,
// sub-properties as semi-derived fact types, unaries and reified classes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importRdf } from '../../src/rdf/encodingG.js'
import { analyseRdf, deriveOrmSchema } from '../../src/rdf/deriveOrm.js'
import { checkRule } from '../../src/mapping/mapping.js'

const TTL = `
@prefix : <http://example.org/u#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
<http://example.org/u> a owl:Ontology .
:Person a owl:Class .
:Student a owl:Class ; rdfs:subClassOf :Person .
:Staff a owl:Class ; rdfs:subClassOf :Person .
:Tutor a owl:Class ; rdfs:subClassOf :Staff .
:Room a owl:Class .
:Building a owl:Class .
:Course a owl:Class .
:Teacher a owl:Class ; owl:equivalentClass [ a owl:Restriction ; owl:onProperty :teaches ; owl:someValuesFrom :Course ] ; rdfs:subClassOf :Person .
:teaches a owl:ObjectProperty ; rdfs:domain :Person ; rdfs:range :Course .
:taughtBy a owl:ObjectProperty ; owl:inverseOf :teaches .
:leads a owl:ObjectProperty ; rdfs:subPropertyOf :teaches ; rdfs:domain :Person ; rdfs:range :Course .
:locatedIn a owl:ObjectProperty ; rdfs:domain [ owl:unionOf (:Room :Building) ] ; rdfs:range :Building .
:Booking a owl:Class ; owl:hasKey (:bookedRoom :bookedCourse) .
:bookedRoom a owl:ObjectProperty, owl:FunctionalProperty ; rdfs:domain :Booking ; rdfs:range :Room .
:bookedCourse a owl:ObjectProperty, owl:FunctionalProperty ; rdfs:domain :Booking ; rdfs:range :Course .
:Booking rdfs:subClassOf [ a owl:Restriction ; owl:onProperty :bookedRoom ; owl:minCardinality 1 ] ,
  [ a owl:Restriction ; owl:onProperty :bookedCourse ; owl:minCardinality 1 ] .
`
const load = () => {
  const { data } = importRdf({ ontology: TTL })
  const S = data.schema, sid = S.schemas[0].id
  const tag = (x) => ({ ...x, schemaId: sid })
  return { sid, state: { schemas: S.schemas, namespaces: S.namespaces, objectTypes: S.objectTypes.map(tag), facts: S.factTypes.map(tag),
    subtypes: S.subtypes.map(tag), constraints: S.externalConstraints.map(tag), populations: {}, factPopulations: {} } }
}
const derive = (opts = {}) => {
  const { sid, state } = load()
  const b = deriveOrmSchema(state, sid, { schemaId: 'orm', ...opts })
  const s2 = { ...state, schemas: [...state.schemas, { id: 'orm', name: 'ORM', profile: 'orm2' }], objectTypes: [...state.objectTypes, ...b.objectTypes],
    facts: [...state.facts, ...b.facts], subtypes: [...state.subtypes, ...b.subtypes], constraints: [...state.constraints, ...b.constraints], mappings: [b.mapping] }
  return { b, s2, sid, state }
}
const named = (b, n) => b.objectTypes.find(o => o.name === n)
const rulesCheck = ({ b, s2 }) => b.mapping.rules.flatMap(r => checkRule(r, b.mapping, s2).filter(m => m.level === 'error').map(m => `${r.name}: ${m.text ?? m.message}`))

test('the analysis offers pairs, rules, reified classes and unaries', () => {
  const { sid, state } = load()
  const an = analyseRdf(state, sid)
  assert.ok(an.pairs.some(p => p.inverse && p.merge))
  assert.ok(an.rules.some(r => r.kind === 'definition' && r.ok && r.rule))
  assert.ok(an.rules.some(r => r.kind === 'sub' && r.rule))
  assert.ok(an.reifiable.some(r => r.name === 'Booking' && r.on))
  assert.ok(an.unaries.some(u => u.name === 'Tutor' && !u.on))
})

test('an inverse pair is one fact type with a reading each way', () => {
  const d = derive()
  const teaches = d.b.facts.filter(f => f.roles.map(r => r.objectTypeId).join() === [named(d.b, 'Person').id, named(d.b, 'Course').id].join())
  assert.ok(teaches.some(f => f.alternativeReadings?.some(r => r.roleOrder.join() === '1,0')))
  assert.deepEqual(rulesCheck(d), [])
  const two = derive({ merge: Object.fromEntries(analyseRdf(d.state, d.sid).pairs.map(p => [p.key, false])) })
  const taught = (b) => b.facts.filter(f => /taught/i.test(f.readingParts.join(' '))).length
  assert.equal(taught(d.b), 0)
  assert.equal(taught(two.b), 1)
})

test('a union domain is a supertype of its members', () => {
  const { b } = derive()
  const u = named(b, 'RoomOrBuilding')
  assert.ok(u)
  assert.ok(b.subtypes.some(l => l.superId === u.id && l.subId === named(b, 'Room').id))
})

test('a definition is a derived subtype, or a stored one with a constraint', () => {
  const d = derive()
  const t = named(d.b, 'Teacher')
  assert.equal(t.derivation, 'derived')
  assert.ok(t.derivationRule)
  const key = analyseRdf(d.state, d.sid).rules.find(r => r.kind === 'definition').key
  const c = derive({ asConstraints: { [key]: true } })
  assert.notEqual(named(c.b, 'Teacher').derivation, 'derived')
})

test('a sub-property makes its super-property semi-derived', () => {
  const { b } = derive()
  assert.ok(b.facts.some(f => f.derivation === 'semiDerived' && f.derivationRule?.body))
})

test('a reified class is a fact type of its key; a unary when asked', () => {
  const d = derive()
  assert.ok(!named(d.b, 'Booking'))
  assert.ok(d.b.facts.some(f => f.roles.length === 2 && f.readingParts.join(' ').includes('booking')))
  const tutor = analyseRdf(d.state, d.sid).unaries.find(u => u.name === 'Tutor')
  const u = derive({ unaries: { [tutor.id]: true } })
  assert.ok(!named(u.b, 'Tutor'))
  assert.ok(u.b.facts.some(f => f.roles.length === 1 && f.readingParts[1] === 'is tutor'))
  assert.deepEqual(rulesCheck(u), [])
})
