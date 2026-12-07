// Pairwise disjointness on plain OWL import (src/import/owlPlain.js): the pairs
// of each supertype are read as few exclusion constraints, saying exactly the
// pairs the ontology says. node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importOwl } from '../../src/import/owl.js'

const ttl = `@prefix : <http://example.org/d#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
<http://example.org/d> a owl:Ontology .
:S a owl:Class .
:A a owl:Class ; rdfs:subClassOf :S . :B a owl:Class ; rdfs:subClassOf :S .
:C a owl:Class ; rdfs:subClassOf :S . :D a owl:Class ; rdfs:subClassOf :S .
:E a owl:Class ; rdfs:subClassOf :S .
:A owl:disjointWith :B , :C , :D . :B owl:disjointWith :C , :D . :C owl:disjointWith :D .
:E owl:disjointWith :A .
[] a owl:AllDisjointClasses ; owl:members ( :A :B :C ) .
`

test('pairwise disjoint siblings: one exclusion over their subtype links per clique, the same pairs', () => {
  const { data, log } = importOwl({ ontology: ttl })
  const s = data.schema
  const name = (id) => s.objectTypes.find(o => o.id === id).name
  const ex = s.externalConstraints.filter(c => c.constraintType === 'exclusion')
  const sets = ex.map(c => c.sequences.map(q => name(s.subtypes.find(st => st.id === q[0].subtypeId).subId)).sort().join(''))
  assert.deepEqual(sets.sort(), ['ABCD', 'AE'])
  assert.ok(s.externalConstraints.every(c => c.constraintType === 'exclusion'))
  assert.ok(log.some(e => /7 pairwise disjointness axioms .* 2 exclusion constraints/.test(e.text)))
})
