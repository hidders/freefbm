// The RDF side of a mapping diagram drawn as class boxes (stage 3b of
// docs/logic/owl-profile.tex): which sides, which boxes, where a property is.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importRdf } from '../../src/rdf/encodingG.js'
import { deriveOrmSchema } from '../../src/rdf/deriveOrm.js'
import { classSchemasOfDiagram, boxSchemasOfDiagram, erdSchemasOfDiagram } from '../../src/relational/face.js'
import { classDiagramParts, mappingClassParts, mappingClassBounds, propertyPlace } from '../../src/rdf/classLayout.js'

const read = (f) => fs.readFileSync(new URL(`../export/fixtures/${f}`, import.meta.url), 'utf8')

function setUp() {
  const { data } = importRdf({ ontology: read('library.ttl'), shapes: read('library-shapes.ttl') })
  const S = data.schema, sid = S.schemas[0].id
  const tag = (x) => ({ ...x, schemaId: sid })
  const state = { schemas: S.schemas, namespaces: S.namespaces, objectTypes: S.objectTypes.map(tag), facts: S.factTypes.map(tag),
    subtypes: S.subtypes.map(tag), constraints: S.externalConstraints.map(tag) }
  const b = deriveOrmSchema(state, sid, { schemaId: 'orm' })
  const classes = state.objectTypes.filter(o => ['Member', 'Loan', 'Book'].includes(o.name))
  const occ = (id, x, y) => ({ id: `o_${id}`, schemaElementId: id, x, y })
  const diagram = {
    id: 'd_map', schemaId: sid, mappingId: b.mapping.id,
    occurrences: [...classes.map((c, i) => occ(c.id, 300 + 40 * i, 500)), occ(b.objectTypes[0].id, 900, 100)],
  }
  const s2 = {
    ...state,
    schemas: [...state.schemas, { id: 'orm', name: 'ORM', profile: 'orm2' }],
    objectTypes: [...state.objectTypes, ...b.objectTypes], facts: [...state.facts, ...b.facts],
    subtypes: [...state.subtypes, ...b.subtypes], constraints: [...state.constraints, ...b.constraints],
    mappings: [b.mapping], views: [], diagrams: [diagram],
  }
  return { sid, s2, diagram, classes }
}

test('the RDF side of a mapping diagram is drawn as class boxes, not as ERD tables', () => {
  const { sid, s2, diagram } = setUp()
  assert.deepEqual(classSchemasOfDiagram(s2, diagram), [sid])
  assert.deepEqual(erdSchemasOfDiagram(s2, diagram), [])
  assert.deepEqual(boxSchemasOfDiagram(s2, diagram), [sid])
  // its logical view (Advanced mode) draws it in ORM2
  assert.deepEqual(classSchemasOfDiagram({ ...s2, advancedMode: true, logicalViews: { [sid]: true } }, diagram), [])
  // a plain diagram has none
  assert.deepEqual(classSchemasOfDiagram(s2, { ...diagram, mappingId: undefined }), [])
})

test('only the classes the diagram shows get boxes, laid out where that side is', () => {
  const { sid, s2, diagram, classes } = setUp()
  const parts = classDiagramParts(s2, diagram, sid)
  assert.deepEqual([...parts.boxes.keys()].sort(), classes.map(c => c.id).sort())
  // Resource only when shown
  assert.ok(!parts.boxes.has('ot_Resource'))
  // the boxes start at the side's occurrences (their top-left, less a margin)
  const xs = [...parts.boxes.values()].map(b => b.x), ys = [...parts.boxes.values()].map(b => b.y)
  assert.equal(Math.min(...xs), 240)
  assert.equal(Math.min(...ys), 480)
  // stored positions win
  const moved = classDiagramParts(s2, { ...diagram, erdPositions: { [classes[0].id]: { x: 7, y: 9 } } }, sid)
  assert.deepEqual([moved.boxes.get(classes[0].id).x, moved.boxes.get(classes[0].id).y], [7, 9])
  assert.equal(mappingClassParts(s2, diagram).length, 1)
  const bounds = mappingClassBounds(s2, diagram)
  assert.ok(bounds && bounds.minX === 240 && bounds.maxX > bounds.minX)
})

test('a property is found at its row, or at the class its line leaves', () => {
  const { sid, s2, diagram } = setUp()
  const parts = classDiagramParts(s2, diagram, sid)
  const member = s2.objectTypes.find(o => o.name === 'Member' && o.schemaId === sid)
  const memberId = s2.facts.find(f => f.schemaId === sid && f.name === 'memberId') ?? s2.facts.find(f => f.schemaId === sid && /memberId/.test(f.id))
  const at = propertyPlace(parts, memberId.id)
  assert.equal(at.box, member.id)
  assert.ok(at.row >= 0)
  const line = parts.both.lines.find(l => parts.boxes.has(l.from) && parts.boxes.has(l.to))
  assert.ok(line, 'an object property between two shown classes')
  assert.deepEqual(propertyPlace(parts, line.factId), { box: line.from, row: -1 })
  assert.equal(propertyPlace(parts, 'no such fact'), null)
})
