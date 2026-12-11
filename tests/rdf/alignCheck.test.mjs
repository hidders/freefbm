// Checking alignments (stage 6c of owl-profile.tex): an ontology imported
// into the file beside an ontology-bound schema's generated RDF schema, the
// alignments as views into it (and back for the equivalences), and the
// contract check of those views says which of the ontology's axioms the
// schema's constraints guarantee.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { generateOntology, importRdfInto } from '../../src/rdf/generateOntology.js'
import { alignmentViews } from '../../src/rdf/alignments.js'
import { checkContract } from '../../src/mapping/contract.js'
import { loadViews, checkViewRule } from '../../src/mapping/views.js'
import { model } from '../export/fixtures/reuseModel.mjs'

const mini = fs.readFileSync(new URL('./fixtures/schema-mini.ttl', import.meta.url), 'utf8')
const add = (st, g) => ({ ...st, schemas: [...st.schemas, g.schemaRecord], namespaces: [...st.namespaces, ...g.namespaces],
  objectTypes: [...st.objectTypes, ...g.objectTypes], facts: [...st.facts, ...g.facts], subtypes: [...st.subtypes, ...g.subtypes],
  constraints: [...st.constraints, ...g.constraints], populations: { ...st.populations, ...g.populations }, factPopulations: { ...st.factPopulations, ...g.factPopulations } })

function setUp() {
  const m = model()
  m.populations = { P: [1, 2], Nr: [1, 2], N: ['Ann', 'Bob'], S: [1], C: ['DB'], CC: ['DB'] }
  m.factPopulations = { f_name: [[1, 'Ann'], [2, 'Bob']], f_en: [[1, 'DB']] }
  let st = { ...m, mappings: [], views: [] }
  const g = generateOntology(st, 's', { schemaId: 'g', name: 'Test (RDF)' })
  st = { ...add(st, g), mappings: [g.mapping] }
  const o = importRdfInto(st, { ontology: mini }, { schemaId: 'o' })
  return { st: add(st, o), o }
}
const iriOf = (st, id) => st.objectTypes.find(x => x.id === id)?.iri ?? st.facts.find(x => x.id === id)?.iri
const dl = (st, r) => st.constraints.find(c => c.id === r.key)?.owlSource?.dl ?? ''

test('an ontology imported into the file keeps its terms beside the generated ones', () => {
  const { st, o } = setUp()
  assert.equal(o.name, 'schema.org (part)')
  const ids = new Set([...st.objectTypes, ...st.facts].map(x => x.id))
  assert.equal(ids.size, st.objectTypes.length + st.facts.length)   // no id twice
  for (const c of ['Thing', 'Person', 'Event', 'CreativeWork', 'Course'])
    assert.ok(o.objectTypes.some(x => x.iri === `https://schema.org/${c}`), c)
  assert.ok(o.facts.some(f => f.iri === 'https://schema.org/attendee'))
  assert.equal(new Set(st.namespaces.map(n => n.id)).size, st.namespaces.length)
})

test('alignments become views; terms in no schema and players that do not fit are reported', () => {
  const { st } = setUp()
  const r = alignmentViews(st, 's')
  assert.deepEqual(r.unknown.map(a => a.term), ['http://example.org/other#attends'])
  assert.equal(r.views.length, 2)
  const [to, back] = r.views
  assert.equal(to.sourceSchemaId, 'g'); assert.equal(to.targetSchemaId, 'o')
  assert.equal(back.sourceSchemaId, 'o'); assert.equal(back.targetSchemaId, 'g')
  const heads = (v) => v.rules.map(x => iriOf(st, x.head.typeId ?? x.head.factId) ?? 'Resource').sort()
  assert.deepEqual(heads(to), ['Resource', 'https://schema.org/Course', 'https://schema.org/CreativeWork', 'https://schema.org/Person', 'https://schema.org/Thing', 'https://schema.org/attendee'])
  for (const v of r.views) for (const x of v.rules) assert.deepEqual(checkViewRule(st, v, x).filter(i => i.severity === 'error'), [], x.name)
  assert.equal(to.alignment.issues.length, 1)
  assert.match(to.alignment.issues[0], /no alignment puts Course below Event/)
  // saved and read back with the alignment
  const [again] = loadViews(JSON.parse(JSON.stringify([to])), new Set(st.schemas.map(x => x.id)))
  assert.deepEqual(again.alignment, to.alignment)
})

test('the contract check says which axioms of the ontology the schema guarantees', () => {
  const { st } = setUp()
  const [to, back] = alignmentViews(st, 's').views
  const c = checkContract({ ...st, views: [to, back] }, to)
  const by = (re) => c.results.find(r => re.test(dl(st, r)))
  // every Person has a name: Students are schema:Persons, but nothing gives them a schema:name
  assert.equal(by(/Person> ⊑ ∃<https:\/\/schema.org\/name>/).status, 'mustGuarantee')
  assert.equal(by(/⊤ ⊑ ∀<https:\/\/schema.org\/attendee>/).status, 'guaranteed')
  // the other way: schema.org's Courses need not have a course code
  const b = checkContract({ ...st, views: [to, back] }, back)
  assert.equal(b.results.find(r => /uni#Course> ⊑ ∃<[^>]*hasCourseCode>/.test(dl(st, r)))?.status, 'mustGuarantee')
  // the alignment axioms themselves are what the views say, not checked
  assert.ok(!b.results.some(r => st.constraints.find(x => x.id === r.key)?.owlSource?.alignment))
})
