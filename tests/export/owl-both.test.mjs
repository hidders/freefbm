// Reading a plain OWL ontology and its plain SHACL shapes together, and
// reading RDF/XML (stage 5d; importPlainBoth in src/import/shaclPlain.js,
// parseRdf in src/import/owl.js): node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importOwl, parseRdf, parseTurtle, isRdfXml } from '../../src/import/owl.js'
import { toRdfXml } from '../../scripts/lib/rdfxmlWrite.mjs'

const read = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8')
const ontology = read('library.ttl'), shapes = read('library-shapes.ttl')
const both = importOwl({ ontology, shapes })
const shapesOnly = importOwl({ ontology: shapes })
const schemaOf = (r) => r.data.schema
const ot = (s, n) => s.objectTypes.find(o => o.name === n)
const factOf = (s, id) => s.factTypes.find(f => f.id === id)
const summary = (r) => {
  const s = schemaOf(r)
  return {
    types: s.objectTypes.map(o => [o.name, o.kind, o.datatypeAssignment?.datatypeId ?? null, JSON.stringify(o.valueRange ?? null)]).sort(),
    facts: s.factTypes.map(f => [f.id, f.roles.map(r => [s.objectTypes.find(o => o.id === r.objectTypeId)?.name, !!r.mandatory]), f.uniqueness.map(u => u.roles), (f.internalFrequency ?? []).map(x => x.range)]).sort(),
    constraints: s.externalConstraints.map(c => c.constraintType).sort(),
  }
}

test('the ontology names the vocabulary, the shapes add constraints', () => {
  const s = schemaOf(both)
  assert.equal(both.name, 'Library')
  // labels come from the ontology
  assert.ok(ot(s, 'Library member'))
  assert.ok(ot(s, 'Staff member'))
  assert.equal(factOf(s, 'f_worksAt').readingParts[1], 'works at')
  // the shapes' constraints: mandatory roles, the deontic frequency, value ranges
  assert.ok(factOf(s, 'f_worksAt').roles[1].mandatory)
  assert.ok(factOf(s, 'f_borrower').internalFrequency.some(x => x.deontic && x.range[0].upper === '5'))
  assert.deepEqual(ot(s, 'Stars').valueRange, [{ type: 'range', lower: '1', upper: '5' }])
  assert.deepEqual(ot(s, 'Pages').valueRange, [{ type: 'range', lower: '1', upper: '5000' }])
  assert.equal(ot(s, 'Genre').valueRange.length, 3)
  // and what only the ontology says: a book has at most one genre
  assert.deepEqual(factOf(s, 'f_genre').uniqueness.map(u => u.roles), [[0]])
  assert.ok(both.log.some(e => /read together with its shapes/.test(e.text)))
})

test('a datatype the ontology leaves as any literal takes the shapes\' datatype', () => {
  const s = schemaOf(both)
  assert.equal(ot(s, 'LoanDay').datatypeAssignment.datatypeId, 'xs:date')
  assert.equal(ot(s, 'DueDate').datatypeAssignment.datatypeId, 'xs:date')
  assert.equal(ot(s, 'Pages').datatypeAssignment.datatypeId, 'xs:integer')
})

test('what both say is one constraint', () => {
  const s = schemaOf(both)
  // a functional property, a key and sh:maxCount 1: one uniqueness constraint, one identifier
  assert.equal(factOf(s, 'f_memberId').uniqueness.length, 1)
  const ext = (r) => schemaOf(r).externalConstraints.map(c => c.constraintType).sort()
  assert.deepEqual(ext(both), ext(shapesOnly))
  // the shapes on their own read the same facts, constraints and value ranges
  const a = summary(both), b = summary(shapesOnly)
  assert.deepEqual(a.facts.map(f => f[0]), b.facts.map(f => f[0]))
  assert.deepEqual(a.facts.map(f => f[1].map(r => r[1])), b.facts.map(f => f[1].map(r => r[1])))
})

test('one file holding the ontology and the shapes', () => {
  const one = importOwl({ ontology: `${ontology}\n${shapes}` })
  assert.deepEqual(summary(one), summary(both))
})

test('RDF/XML: written from Turtle, read back as the same graphs', () => {
  const xml = toRdfXml(parseTurtle(ontology).quads), xmlShapes = toRdfXml(parseTurtle(shapes).quads)
  assert.ok(isRdfXml(xml))
  assert.ok(!isRdfXml(ontology))
  assert.ok(!isRdfXml('<http://example.org/a> <http://example.org/b> <http://example.org/c> .'))
  assert.equal(parseRdf(xml).quads.length, parseTurtle(ontology).quads.length)
  assert.deepEqual(summary(importOwl({ ontology: xml, shapes: xmlShapes })), summary(both))
})

test('RDF/XML as Protégé writes it', () => {
  const r = importOwl({ ontology: read('shop.owl') })
  const s = schemaOf(r)
  assert.equal(r.name, 'Shop')
  for (const n of ['Customer', 'Order', 'Business', 'Private']) assert.equal(ot(s, n)?.kind, 'entity', n)
  assert.equal(s.subtypes.length, 2)
  const placed = s.factTypes.find(f => f.readingParts?.[1] === 'is placed by')
  assert.ok(placed.roles[0].mandatory)
  assert.deepEqual(placed.uniqueness.map(u => u.roles), [[0]])
  // keys of functional, mandatory data properties: reference modes
  assert.deepEqual(s.factTypes.find(f => f.id === 'f_customerNr').preferredUniqueness, [[1]])
  assert.deepEqual(s.factTypes.find(f => f.id === 'f_orderNr').preferredUniqueness, [[1]])
  assert.equal(ot(s, 'OrderNr').datatypeAssignment.datatypeId, 'xs:integer')
  // the individuals are in the graph
  const q = parseRdf(read('shop.owl')).quads
  assert.ok(q.some(x => x.subject.value === 'http://example.org/shop#o1' && x.predicate.value === 'http://example.org/shop#placedBy'))
})

test('a file that is not RDF/XML says so', () => {
  assert.throws(() => parseRdf('<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description'), /RDF\/XML/)
})
