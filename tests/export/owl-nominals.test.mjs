// Nominals on plain OWL import (src/import/owlPlain.js): an individual in a
// class expression is named by its reference value, its IRI for a type
// referred to by IRI, else the value of its type's one-property key.
// node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importOwl, parseTurtle } from '../../src/import/owl.js'
import { plainDataPopulation } from '../../src/import/owlPlain.js'
import { formulaConstraintPopulationIssues } from '../../src/logic/derivedPopulation.js'

const E = 'http://example.org/pz#'
const ttl = `
@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix : <${E}> .
:Pizza a owl:Class .
:Country a owl:Class ; owl:equivalentClass [ a owl:Class ; owl:oneOf ( :Italy :France :America ) ] .
:Size a owl:Class .
:sizeCode a owl:DatatypeProperty, owl:FunctionalProperty ; rdfs:domain :Size ; rdfs:range xsd:string .
:Size rdfs:subClassOf [ a owl:Restriction ; owl:onProperty :sizeCode ; owl:cardinality "1"^^xsd:nonNegativeInteger ] .
:Size owl:hasKey ( :sizeCode ) .
:hasCountryOfOrigin a owl:ObjectProperty ; rdfs:domain :Pizza ; rdfs:range :Country .
:hasSize a owl:ObjectProperty ; rdfs:domain :Pizza ; rdfs:range :Size .
:Veneziana a owl:Class ; rdfs:subClassOf :Pizza , [ a owl:Restriction ; owl:onProperty :hasCountryOfOrigin ; owl:hasValue :Italy ] .
:Small a owl:Class ; rdfs:subClassOf :Pizza , [ a owl:Restriction ; owl:onProperty :hasSize ; owl:allValuesFrom [ a owl:Class ; owl:oneOf ( :S :XS ) ] ] .
:RealItalianPizza a owl:Class ; owl:equivalentClass [ owl:intersectionOf ( :Pizza [ a owl:Restriction ; owl:onProperty :hasCountryOfOrigin ; owl:hasValue :Italy ] ) ] .
:Italy a :Country . :France a :Country . :America a :Country .
:S a :Size ; :sizeCode "s" . :XS a :Size ; :sizeCode "xs" . :L a :Size ; :sizeCode "l" .
:v1 a :Veneziana ; :hasCountryOfOrigin :Italy .
:v2 a :Veneziana ; :hasCountryOfOrigin :France .
:p1 a :Small ; :hasSize :S .
:p2 a :Small ; :hasSize :L .
`
const { data, log } = importOwl({ ontology: ttl })
const sc = data.schema
const ot = (n) => sc.objectTypes.find(o => o.name === n)
const state = { objectTypes: sc.objectTypes, facts: sc.factTypes, subtypes: sc.subtypes, constraints: sc.externalConstraints }
const formulas = sc.externalConstraints.filter(c => c.constraintType === 'formula')
const about = (typeName) => formulas.filter(c => JSON.stringify(c.rule).includes(`"${ot(typeName).id}"`)).map(c => JSON.stringify(c.rule))

test('nothing is left out for naming individuals', () => {
  assert.ok(!log.some(e => /nominal/.test(e.text) && /Left out/.test(e.text)), log.map(e => e.text).join('\n'))
  assert.ok(![...sc.objectTypes, ...sc.factTypes].some(x => (x.importNotes ?? []).some(n => /left out/.test(n.text))))
})

test('an enumeration of a root type referred to by IRI: a value range on its IRIs', () => {
  const vt = ot('CountryIRI')
  assert.deepEqual(vt.valueRange.map(r => r.value), ['Italy', 'France', 'America'].map(n => E + n))
  assert.ok(ot('Country').importNotes.some(n => n.severity === 'rewritten' && /value range/.test(n.text)))
})

test('hasValue and allValuesFrom over individuals: formula constraints naming them by reference value', () => {
  // ∀x:Veneziana ∃y (x has country of origin y ∧ ∃v (y has IRI v ∧ v ≈ '…#Italy'))
  const ven = about('Veneziana')
  assert.equal(ven.length, 1)
  assert.ok(ven[0].includes(`"${E}Italy"`) && ven[0].includes('f_Country_IRI'), ven[0])
  // the key of Size is sizeCode: S and XS are named by their codes
  const small = about('Small')
  assert.equal(small.length, 1)
  assert.ok(small[0].includes('"s"') && small[0].includes('"xs"') && !small[0].includes(`${E}S`), small[0])
  // a definition naming an individual: a fully derived subtype
  assert.equal(ot('RealItalianPizza').derivation, 'derived')
  assert.ok(ot('RealItalianPizza').derivationRule)
})

test('the individuals break exactly the constraints they should', () => {
  const pop = plainDataPopulation(state, 'schema_owl', parseTurtle(ttl).quads, importOwl({ ontology: ttl }).plain, 'pz')
  const withPop = { ...state, populations: pop.populations, factPopulations: pop.factPopulations }
  const issues = formulaConstraintPopulationIssues(withPop)
  const text = issues.map(i => i.message).join('\n')
  assert.ok(/v2/.test(text) && !/v1/.test(text), text)
  assert.ok(/p2/.test(text) && !/p1/.test(text), text)
})

test('SHACL: sh:hasValue and sh:in over individuals are read the same way', () => {
  const shapes = `
@prefix sh: <http://www.w3.org/ns/shacl#> . @prefix : <${E}> .
:PizzaShape a sh:NodeShape ; sh:targetClass :Pizza ; sh:property [ sh:path :hasCountryOfOrigin ; sh:class :Country ] .
:CountryShape a sh:NodeShape ; sh:targetClass :Country .
:VenezianaShape a sh:NodeShape ; sh:targetClass :Veneziana ; sh:class :Pizza ;
  sh:property [ sh:path :hasCountryOfOrigin ; sh:hasValue :Italy ] ;
  sh:property [ sh:path :hasCountryOfOrigin ; sh:in ( :Italy :France ) ] .
`
  const r = importOwl({ shapes })
  const s2 = r.data.schema
  const ven = s2.objectTypes.find(o => o.name === 'Veneziana')
  const fs = s2.externalConstraints.filter(c => c.constraintType === 'formula' && JSON.stringify(c.rule).includes(`"${ven.id}"`)).map(c => JSON.stringify(c.rule))
  assert.equal(fs.length, 2, r.log.map(e => e.text).join('\n'))
  assert.ok(fs.every(f => f.includes(`"${E}Italy"`)) && fs.some(f => f.includes(`"${E}France"`)))
  assert.ok(!r.log.some(e => /nominal/.test(e.text)))
})
