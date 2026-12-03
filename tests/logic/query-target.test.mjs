// The target of an external constraint's query graph (query.js graphToRule):
// a target object type atom linked to a seeded role is that position, and an
// external uniqueness constraint over it always holds (joinIssues warns).
import test from 'node:test'
import assert from 'node:assert/strict'
import { graphToRule, joinIssues, targetPositions } from '../../src/logic/query.js'

// Entity1 has relation1 with Value1; Entity1 has relation2 with Value2.
const facts = [
  { id: 'r1', roles: [{ objectTypeId: 'E' }, { objectTypeId: 'V1' }] },
  { id: 'r2', roles: [{ objectTypeId: 'E' }, { objectTypeId: 'V2' }] },
]
const ctx = { factById: new Map(facts.map(f => [f.id, f])), subtypeById: new Map() }

const graph = (seeded0) => ({
  atoms: [
    { id: 'e', kind: 'objectType', originalId: 'E', isOutput: true },
    { id: 'a1', kind: 'fact', originalId: 'r1', seededRoles: [{ roleIndex: seeded0, seqPosition: 0 }] },
    { id: 'a2', kind: 'fact', originalId: 'r2', seededRoles: [{ roleIndex: 1, seqPosition: 1 }] },
  ],
  links: [{ atomId: 'a1', roleIndex: 0, variableId: 'e' }, { atomId: 'a2', roleIndex: 0, variableId: 'e' }],
})

test('a target linked to a seeded role is that position, not missing', () => {
  const seq = [{ kind: 'role', factId: 'r1', roleIndex: 0 }, { kind: 'role', factId: 'r2', roleIndex: 1 }]
  const rule = graphToRule(graph(0), seq, ctx)
  assert.deepEqual(rule.target, { id: 't', typeId: 'E' })
  assert.deepEqual(targetPositions(rule), [0])
  const issues = joinIssues(rule, 'uniqueness')
  assert.ok(!issues.some(i => /needs a target/.test(i.message)))
  assert.ok(issues.some(i => i.severity === 'warning' && /always holds/.test(i.message)))
})

test('a target joined to the positions only through atoms is no position', () => {
  const seq = [{ kind: 'role', factId: 'r1', roleIndex: 1 }, { kind: 'role', factId: 'r2', roleIndex: 1 }]
  const rule = graphToRule(graph(1), seq, ctx)
  assert.deepEqual(targetPositions(rule), [])
  assert.deepEqual(joinIssues(rule, 'uniqueness'), [])
})

test('a query without a target object type still needs one', () => {
  const g = graph(1)
  g.atoms[0].isOutput = false
  const seq = [{ kind: 'role', factId: 'r1', roleIndex: 1 }, { kind: 'role', factId: 'r2', roleIndex: 1 }]
  const rule = graphToRule(g, seq, ctx)
  assert.equal(rule.target, null)
  assert.ok(joinIssues(rule, 'uniqueness').some(i => /needs a target/.test(i.message)))
})

test('a target reached from a seeded role through a subtype link is that position', () => {
  // Employee (S) is a subtype of Entity1 (E); Employee works on Value2.
  const f3 = { id: 'r3', roles: [{ objectTypeId: 'S' }, { objectTypeId: 'V2' }] }
  const c = { factById: new Map([...ctx.factById, ['r3', f3]]), subtypeById: new Map([['st', { id: 'st', subId: 'S', superId: 'E' }]]) }
  const g = {
    atoms: [
      { id: 'e', kind: 'objectType', originalId: 'E', isOutput: true },
      { id: 's', kind: 'objectType', originalId: 'S' },
      { id: 'sub', kind: 'subtype', originalId: 'st' },
      { id: 'a1', kind: 'fact', originalId: 'r1', seededRoles: [{ roleIndex: 1, seqPosition: 0 }] },
      { id: 'a3', kind: 'fact', originalId: 'r3', seededRoles: [{ roleIndex: 0, seqPosition: 1 }] },
    ],
    links: [
      { atomId: 'a1', roleIndex: 0, variableId: 'e' },
      { atomId: 'sub', roleIndex: 1, variableId: 'e' },
      { atomId: 'sub', roleIndex: 0, variableId: 's' },
      { atomId: 'a3', roleIndex: 0, variableId: 's' },
    ],
  }
  const seq = [{ kind: 'role', factId: 'r1', roleIndex: 1 }, { kind: 'role', factId: 'r3', roleIndex: 0 }]
  const rule = graphToRule(g, seq, c)
  assert.deepEqual(targetPositions(rule), [1])
  assert.ok(joinIssues(rule, 'uniqueness').some(i => i.severity === 'warning' && /always holds/.test(i.message)))
})
