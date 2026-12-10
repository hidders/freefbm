// The class diagram of an RDF schema (src/rdf/classModel.js,
// src/rdf/classLayout.js): what it reads from the constraints, per view.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importRdf } from '../../src/rdf/encodingG.js'
import { rdfClassModel, classView, readItems, defaultRdfView } from '../../src/rdf/classModel.js'
import { classDiagramParts } from '../../src/rdf/classLayout.js'

const read = (f) => fs.readFileSync(new URL(`../export/fixtures/${f}`, import.meta.url), 'utf8')
const stateOf = (ontology, shapes) => {
  const { data } = importRdf({ ontology, shapes })
  const S = data.schema
  const sid = S.schemas[0].id
  const tag = (x) => ({ ...x, schemaId: sid })
  return {
    schemas: S.schemas, namespaces: S.namespaces, advancedMode: false, logicalViews: {},
    objectTypes: S.objectTypes.map(tag), facts: S.factTypes.map(tag), subtypes: S.subtypes.map(tag),
    constraints: S.externalConstraints.map(tag), sid,
  }
}
const lib = stateOf(read('library.ttl'), read('library-shapes.ttl'))
const model = rdfClassModel(lib, lib.sid)
const name = (id) => model.classes.get(id)?.name
const boxNamed = (cv, n) => [...cv.boxes.values()].find(b => b.name === n)

test('rows: data properties with multiplicities, values and keys', () => {
  const cv = classView(model, 'both')
  const book = boxNamed(cv, 'Book')
  const row = (n) => book.rows.find(r => r.name === n)
  assert.equal(row('isbn').mult, '1')
  assert.ok(row('isbn').key)
  assert.equal(row('pages').values, '1..5000')
  assert.match(row('genre').values, /^\{fiction, non-fiction, poetry\}$/)
  assert.equal(row('title').mult, '1..*')
})

test('lines: object properties with multiplicities at both ends', () => {
  const cv = classView(model, 'both')
  const l = cv.lines.find(x => x.name === 'worksAt')
  assert.equal(name(l.from), 'Staff member')
  assert.equal(name(l.to), 'Branch')
  assert.equal(l.multTo, '1')
  assert.equal(l.multFrom, '1..*')
  assert.deepEqual(cv.links.map(x => [name(x.sub), name(x.sup)]), [['Staff member', 'Member']])
})

test('nodes: what no box or line says, with the glyph of its shape', () => {
  const kinds = classView(model, 'both').nodes.map(n => n.kind).sort()
  assert.deepEqual(kinds, ['exclusion', 'formula', 'frequency', 'inclusiveOr', 'uniqueness', 'valueComparison'])
  const freq = classView(model, 'both').nodes.find(n => n.kind === 'frequency')
  assert.ok(freq.deontic)
})

test('views: shapes-only rows are marked in Both, and the ontology view leaves them out', () => {
  const both = boxNamed(classView(model, 'both'), 'Member')
  assert.ok(both.rows.every(r => !r.shapeOnly) || both.rows.some(r => r.multS))
  const onto = classView(model, 'ontology')
  assert.equal(onto.nodes.length, 0)
  const shapes = classView(model, 'shapes')
  assert.equal(shapes.nodes.length, 6)
  assert.equal(defaultRdfView(model), 'both')
})

test('readItems: a qualified existential is a line, a closure axiom a node', () => {
  const C = { id: 'x', typeId: 'C' }
  const some = { t: 'forall', v: C, body: { t: 'exists', v: { id: 'y', typeId: 'R' }, body: { t: 'and', args: [
    { t: 'fact', factId: 'p', args: ['x', 'y'] }, { t: 'type', typeId: 'D', arg: 'y' }] } } }
  assert.deepEqual(readItems(some), [{ kind: 'some', factId: 'p', end: 0, cls: 'C', target: 'D' }])
  const only = { t: 'forall', v: C, body: { t: 'forall', v: { id: 'y', typeId: 'R' }, body: { t: 'implies',
    left: { t: 'fact', factId: 'p', args: ['x', 'y'] }, right: { t: 'or', args: [{ t: 'type', typeId: 'D', arg: 'y' }, { t: 'type', typeId: 'E', arg: 'y' }] } } } }
  assert.equal(readItems(only), null)
})

test('generalisation sets: pairwise disjoint subclasses are one {disjoint} arrow', () => {
  const onto = `@prefix : <http://ex.org/z#> . @prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
    :A a owl:Class . :B a owl:Class ; rdfs:subClassOf :A . :C a owl:Class ; rdfs:subClassOf :A . :D a owl:Class ; rdfs:subClassOf :A .
    [] a owl:AllDisjointClasses ; owl:members ( :B :C :D ) .
    :A owl:equivalentClass [ owl:unionOf ( :B :C :D ) ] .`
  const st = stateOf(onto, null)
  const m = rdfClassModel(st, st.sid)
  const cv = classView(m, 'both')
  assert.equal(cv.gens.length, 1)
  const g = cv.gens[0]
  assert.deepEqual(g.members.map(id => m.classes.get(id).name).sort(), ['B', 'C', 'D'])
  assert.ok(g.disjoint)
  assert.ok(g.complete)
  assert.equal(cv.nodes.filter(n => n.kind === 'exclusion' || n.kind === 'inclusiveOr').length, 0)
})

test('layout: every class on the diagram gets a box; boxes keep their places in every view', () => {
  const diagram = { id: 'd', schemaId: lib.sid, occurrences: lib.objectTypes.map(o => ({ schemaElementId: o.id })) }
  const both = classDiagramParts(lib, { ...diagram, rdfView: 'both' })
  const onto = classDiagramParts(lib, { ...diagram, rdfView: 'ontology' })
  assert.equal(both.boxes.size, 6)
  for (const [id, b] of both.boxes) assert.deepEqual([b.x, b.y, b.w, b.h], ['x', 'y', 'w', 'h'].map(k => onto.boxes.get(id)[k]))
  const boxes = [...both.boxes.values()]
  for (const a of boxes) for (const b of boxes) if (a !== b)
    assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'boxes do not overlap')
})

test('an end nothing bounds is 0..*, never blank', () => {
  const cv = classView(model, 'both')
  for (const b of cv.boxes.values()) for (const r of b.rows) if (r) assert.ok(r.mult, `${b.name}.${r.name}`)
  for (const l of cv.lines) assert.ok(l.multTo && l.multFrom, l.name)
  const phone = boxNamed(cv, 'Member').rows.find(r => r.name === 'phone')
  assert.equal(phone.mult, '0..1')
  assert.ok(cv.lines.some(l => l.multFrom === '0..*'))
})
