// Namespaces (src/utils/namespaces.js): node --test tests/logic/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  prefixFrom, mkNamespace, loadNamespaces, ensureNamespaces, namespaceIdOf, namespaceUsage,
  namespaceClashes, pinDefault, nextColour, NAMESPACE_PALETTE, inkOn,
} from '../../src/utils/namespaces.js'

test('prefixes: made from names, Turtle prefix names, unique', () => {
  assert.equal(prefixFrom('Company A'), 'companya')
  assert.equal(prefixFrom('2026 Schéma'), 'schema')
  assert.equal(prefixFrom(''), 'ns')
  assert.equal(prefixFrom('Schema', new Set(['schema', 'schema2'])), 'schema3')
})

test('a new namespace takes an unused palette colour and a free prefix', () => {
  const a = mkNamespace({ label: 'A' })
  const b = mkNamespace({ label: 'A' }, [a])
  assert.notEqual(a.prefix, b.prefix)
  assert.equal(a.colour, NAMESPACE_PALETTE[0])
  assert.equal(b.colour, NAMESPACE_PALETTE[1])
  assert.equal(nextColour([a, b]), NAMESPACE_PALETTE[2])
  assert.deepEqual(a.source, { kind: 'created' })
})

test('loading: bad entries left out, prefixes kept unique', () => {
  const out = loadNamespaces([{ id: 'n1', prefix: 'a', label: 'A', colour: '#112233' }, { id: 'n2', prefix: 'a' }, { prefix: 'x' }, null])
  assert.equal(out.length, 2)
  assert.equal(out[0].colour, '#112233')
  assert.notEqual(out[1].prefix, 'a')
})

const state = () => {
  const ns = [{ id: 'nA', prefix: 'a', label: 'A', colour: '#000000' }, { id: 'nB', prefix: 'b', label: 'B', colour: '#000000' }]
  return {
    namespaces: ns,
    schemas: [{ id: 's1', name: 'One', namespaceId: 'nA' }, { id: 's2', name: 'Two' }],
    objectTypes: [
      { id: 'o1', schemaId: 's1', name: 'Customer' },
      { id: 'o2', schemaId: 's1', name: 'Customer', namespaceId: 'nB' },
      { id: 'o3', schemaId: 's1', name: 'Order', namespaceId: 'gone' },
    ],
    facts: [],
  }
}

test('every schema gets a default namespace', () => {
  const st = state()
  const patch = ensureNamespaces(st)
  assert.equal(patch.namespaces.length, 3)
  assert.equal(patch.schemas[0].namespaceId, 'nA')
  assert.equal(patch.namespaces[2].label, 'Two')
  assert.equal(ensureNamespaces({ ...st, ...patch }), null)
})

test("an element's namespace: its own, else its schema's default", () => {
  const st = state()
  assert.equal(namespaceIdOf(st, st.objectTypes[0]), 'nA')
  assert.equal(namespaceIdOf(st, st.objectTypes[1]), 'nB')
  assert.equal(namespaceIdOf(st, st.objectTypes[2]), 'nA')
  const u = namespaceUsage(st, 'nA')
  assert.equal(u.elements, 2)
  assert.deepEqual(u.defaultOf, ['s1'])
})

test('clashes: a name may occur once per namespace and schema', () => {
  const st = state()
  assert.deepEqual(namespaceClashes(st, { ids: ['o2'], nsId: 'nA' }), [{ schemaId: 's1', name: 'Customer' }])
  assert.deepEqual(namespaceClashes(st, { ids: ['o3'], nsId: 'nB' }), [])
  assert.deepEqual(namespaceClashes(st, { fromId: 'nB', nsId: 'nA' }), [{ schemaId: 's1', name: 'Customer' }])
})

test("changing a schema's default pins its elements first", () => {
  const st = state()
  const pinned = pinDefault(st.objectTypes, 's1', 'nA', new Set(['nA', 'nB']))
  assert.deepEqual(pinned.map(o => o.namespaceId), ['nA', 'nB', 'nA'])
})

test('ink on a colour', () => {
  assert.equal(inkOn('#F0E442'), '#1a1a1a')
  assert.equal(inkOn('#0072B2'), '#fff')
})

import { diagramNamespaceMarks, paleOf } from '../../src/utils/namespaces.js'
import { makeContext } from '../../src/logic/constraintFormulas.js'
import { formulaToString } from '../../src/logic/renderFormula.js'
import { mkVar } from '../../src/logic/formula.js'

test('diagram marks: tabs by default with two namespaces, own namespace unmarked, ambiguous names', () => {
  const s = state()
  const d = { id: 'd1', schemaId: 's1' }
  const els = s.objectTypes.filter(o => o.schemaId === 's1')
  const m = diagramNamespaceMarks(s, d, els)
  assert.equal(m.style, 'tab')
  assert.equal(m.marks.get('o1').marked, false)
  assert.equal(m.marks.get('o2').marked, true)
  assert.equal(m.marks.get('o1').ambiguous, true)
  assert.equal(m.legend.length, 2)
  // one namespace on the diagram: nothing, as before
  assert.equal(diagramNamespaceMarks(s, d, [els[0]]).style, 'off')
  // a mapping diagram starts with none
  assert.equal(diagramNamespaceMarks(s, { ...d, mappingId: 'm' }, els).style, 'off')
  // the diagram's own setting wins
  const f = diagramNamespaceMarks(s, { ...d, namespaceColours: { style: 'fill', markDefault: true } }, els)
  assert.equal(f.style, 'fill')
  assert.equal(f.marks.get('o1').marked, true)
  assert.equal(paleOf('#000000', 0.5), '#808080')
})

test('qualified names: prefix in formulas, label in sentences, only where ambiguous', () => {
  const s = { ...state(), facts: [] }
  const ctx = makeContext(s)
  assert.equal(ctx.typeName('o1'), 'a:Customer')
  assert.equal(ctx.typeName('o2'), 'b:Customer')
  assert.equal(ctx.sentenceName('o2'), 'Customer (B)')
  const x = mkVar('o1'), y = mkVar('o2')
  const text = formulaToString({ t: 'forall', vars: [x, y], body: { t: 'and', args: [{ t: 'type', typeId: 'o1', arg: x }, { t: 'type', typeId: 'o2', arg: y }] } }, ctx)
  assert.match(text, /a:Customer\(Customer₁\)/)
  assert.match(text, /b:Customer\(Customer₂\)/)
})

import { underlineNamespaceOf } from '../../src/utils/namespaces.js'
import { verbalise } from '../../src/verbalisation/engine.js'
import fs from 'fs'
import { englishLibrary } from '../../src/verbalisation/languages/english.js'
import { compileLanguage } from '../../src/verbalisation/rules.js'
const english = compileLanguage(fs.readFileSync(new URL('../../src/verbalisation/languages/english.vr', import.meta.url), 'utf8'), englishLibrary)
import { renderFormula } from '../../src/logic/renderFormula.js'

test('underlines: names outside the schema default, none when colours are off', () => {
  const s = state()
  const [o1, o2] = s.objectTypes
  assert.equal(underlineNamespaceOf(s, o1, null), null)
  assert.equal(underlineNamespaceOf(s, o2, null).prefix, 'b')
  assert.equal(underlineNamespaceOf(s, o2, { namespaceColours: { style: 'off' } }), null)
  assert.equal(underlineNamespaceOf(s, o1, { namespaceColours: { style: 'tab', markDefault: true } }).prefix, 'a')
  assert.equal(underlineNamespaceOf({ ...s, namespaces: s.namespaces.slice(0, 1) }, o2, null), null)
})

test('name tokens carry their type id, in formulas and sentences', () => {
  const s = { ...state(), facts: [] }
  const ctx = makeContext(s)
  const x = mkVar('o2')
  const f = { t: 'forall', vars: [x], body: { t: 'type', typeId: 'o2', arg: x } }
  assert.equal(renderFormula(f, ctx).find(t => t.cls === 'type').typeId, 'o2')
  const { tokens } = verbalise({ t: 'exists', vars: [x], body: { t: 'type', typeId: 'o2', arg: x } }, ctx, english)
  const named = tokens.filter(t => t.cls === 'type')
  assert.ok(named.length && named.every(t => t.typeId === 'o2'), JSON.stringify(tokens))
})
