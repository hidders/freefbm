// The vocabulary of an RDF schema (src/rdf/vocabulary.js): what the RDF
// Browser, Inspector and record grid read.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importRdf } from '../../src/rdf/encodingG.js'
import { rdfVocabulary, vocabularyItem, classRecords } from '../../src/rdf/vocabulary.js'

const read = (f) => fs.readFileSync(new URL(`../export/fixtures/${f}`, import.meta.url), 'utf8')
const { data } = importRdf({ ontology: read('library.ttl'), shapes: read('library-shapes.ttl'), data: read('library-shapes.data.ttl') })
const S = data.schema
const sid = S.schemas[0].id
const tag = (x) => ({ ...x, schemaId: sid })
const state = {
  schemas: S.schemas, namespaces: S.namespaces, advancedMode: false, logicalViews: {},
  objectTypes: S.objectTypes.map(tag), facts: S.factTypes.map(tag), subtypes: S.subtypes.map(tag),
  constraints: S.externalConstraints.map(tag), populations: data.populations, factPopulations: data.factPopulations,
}
const vocab = rdfVocabulary(state, sid)
const cls = (n) => [...vocab.classes.values()].find(c => c.name === n)
const prop = (n) => [...vocab.props.values()].find(p => p.name === n)

test('classes, properties, axioms and shapes', () => {
  assert.equal(vocab.classes.size, 6)
  assert.deepEqual(cls('Staff member').supers, [cls('Member').id])
  assert.deepEqual(cls('Member').rows.map(r => r.name).sort(), ['email', 'memberId', 'name', 'phone'])
  assert.ok(prop('worksAt') && !prop('worksAt').data)
  assert.equal(prop('worksAt').places[0].mult, '1')
  assert.ok(prop('isbn').data && prop('isbn').places[0].key)
  assert.ok(vocab.axioms.length > 0 && vocab.shapes.length > 0)
})

test('a class and a property list the axioms and shapes they come from', () => {
  const m = cls('Member')
  const labels = m.sources.map(id => (vocab.axioms.find(a => a.id === id) ?? vocab.shapes.find(a => a.id === id)).label)
  assert.ok(labels.includes('Member ⊑ ≥1 memberId'), labels.join(' | '))
  assert.ok(labels.includes('HasKey(Member; memberId)'))
  assert.ok(prop('worksAt').sources.length > 0)
})

test('shapes are labelled by the description logic axiom they say', () => {
  const sh = vocab.shapes.filter(s => s.kind === 'shape')
  assert.ok(sh.filter(s => s.c.owlSource.dl).length >= sh.length - 3)
  assert.equal(vocabularyItem(vocab, sh[0].id).kind, 'shape')
  assert.equal(vocabularyItem(vocab, cls('Book').id).kind, 'class')
  assert.equal(vocabularyItem(vocab, prop('isbn').id).kind, 'dataProperty')
})

test('records of a class: its individuals with every value of each property', () => {
  const r = classRecords(state, vocab, cls('Member').id)
  assert.equal(r.rows.length, 3)
  const col = (n) => r.columns.findIndex(c => c.name === n)
  assert.ok(r.columns[col('memberId')].placed)
  assert.ok(!r.columns[col('worksAt')].placed)   // a Staff property these individuals have
  const bob = r.rows.find(x => String(x.node).endsWith('#bob'))
  assert.deepEqual(bob.values[col('memberId')], ['M2'])
})
