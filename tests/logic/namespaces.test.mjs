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
