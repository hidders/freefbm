// Generate ontology over an ontology-bound schema that reuses FOAF terms and
// aligns its own with other ontologies (stage 6b of owl-profile.tex): the
// rules check and round-trip, the RDF schema marks the alignment axioms, and
// accounting leaves them out (nothing maps the terms aligned with) and loses
// nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateOntology } from '../../src/rdf/generateOntology.js'
import { checkRule } from '../../src/mapping/mapping.js'
import { roundTrip } from '../../src/mapping/runMapping.js'
import { accountMapping } from '../../src/mapping/accounting.js'
import { model } from '../export/fixtures/reuseModel.mjs'

function generated() {
  const m = model()
  m.populations = { P: [1, 2], Nr: [1, 2], N: ['Ann', 'Bob'], S: [1], C: ['DB'], CC: ['DB'] }
  m.factPopulations = { f_name: [[1, 'Ann'], [2, 'Bob']], f_en: [[1, 'DB']] }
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

test('reused terms are the RDF schema\'s classes and properties; the rules hold', () => {
  const { g, st } = generated()
  assert.ok(g.objectTypes.some(o => o.iri === 'http://xmlns.com/foaf/0.1/Person'))
  assert.ok(g.facts.some(f => f.iri === 'http://xmlns.com/foaf/0.1/name'))
  for (const r of g.mapping.rules) assert.deepEqual(checkRule(r, g.mapping, st).filter(m => m.level === 'error'), [], r.name)
  const rt = roundTrip(st, g.mapping, 'forward')
  assert.deepEqual(rt.compare.filter(c => c.lost || c.gained).map(c => c.name), [])
})

test('alignment axioms are marked and left out of accounting', () => {
  const { g, st } = generated()
  const aligned = g.constraints.filter(c => c.owlSource?.alignment)
  assert.equal(aligned.length, 3)   // Course ≡, enrols ⊑, enrols inverse (Student ⊑ schema:Person is a subtype link)
  const r = accountMapping(st, g.mapping)
  const keys = new Set(r.sides.target.map(x => x.key))
  for (const c of aligned) assert.ok(!keys.has(c.id))
  for (const side of ['source', 'target']) assert.deepEqual(r.sides[side].filter(x => x.status === 'lost').map(x => x.key), [], side)
})
