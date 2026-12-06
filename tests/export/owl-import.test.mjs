// The OWL and SHACL import (src/import/owl.js) and the formula text
// (src/logic/formulaText.js): node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { importOwl, parseReadingTemplate } from '../../src/import/owl.js'
import { formulaToText, parseFormulaText } from '../../src/logic/formulaText.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, ...extra })
const role = (objectTypeId, extra = {}) => ({ id: `r_${Math.random().toString(36).slice(2)}`, objectTypeId, ...extra })
const text = { profileId: 'abstract', datatypeId: 'text' }

// Person(.nr), Person has Name (mandatory), Person has Email (1:1),
// Person smokes, Person was born on Date, Person works for Company in Year,
// Room (Building, RoomNr) with a composite identifier, an alternate key,
// Code maps to Code (value–value), Adult a fully derived subtype with a role
function model() {
  const objectTypes = [
    ot('P', 'Person'), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: { profileId: 'abstract', datatypeId: 'integer' } }),
    ot('N', 'PersonName', 'value', { datatypeAssignment: text }), ot('Em', 'Email', 'value', { datatypeAssignment: text }),
    ot('D', 'Date', 'value', { datatypeAssignment: { profileId: 'abstract', datatypeId: 'date' } }),
    ot('C', 'Company'), ot('CN', 'CompanyName', 'value', { datatypeAssignment: text }), ot('Y', 'Year', 'value', { datatypeAssignment: text }),
    ot('Code', 'Code', 'value', { datatypeAssignment: text }),
    ot('A', 'Adult', 'entity', { derivation: 'derived' }), ot('Club', 'Club'), ot('ClubName', 'ClubName', 'value', { datatypeAssignment: text }),
  ]
  const facts = [
    { id: 'f_nr', arity: 2, roles: [role('P'), role('Nr')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u1', roles: [1] }], preferredUniqueness: [[1]] },
    { id: 'f_name', arity: 2, roles: [role('P', { mandatory: true }), role('N', { mandatory: true })], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u2', roles: [0] }] },
    { id: 'f_email', arity: 2, roles: [role('P'), role('Em')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u3', roles: [0] }, { id: 'u4', roles: [1] }] },
    { id: 'f_smokes', arity: 1, roles: [role('P', { mandatory: false })], readingParts: ['', 'smokes'], uniqueness: [] },
    { id: 'f_born', arity: 2, roles: [role('P'), role('D')], readingParts: ['', 'was born on', ''], uniqueness: [{ id: 'u5', roles: [0] }] },
    { id: 'f_works', arity: 3, roles: [role('P'), role('C'), role('Y')], readingParts: ['', 'works for', 'in', ''], uniqueness: [{ id: 'u6', roles: [0, 2] }] },
    { id: 'f_cname', arity: 2, roles: [role('C'), role('CN')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u7', roles: [1] }, { id: 'u8', roles: [0] }], preferredUniqueness: [[1]] },
    { id: 'f_code', arity: 2, roles: [role('Code'), role('Code')], readingParts: ['', 'maps to', ''], uniqueness: [{ id: 'u9', roles: [0] }] },
    { id: 'f_member', arity: 2, roles: [role('A', { mandatory: true }), role('Club')], readingParts: ['', 'is a member of', ''], uniqueness: [{ id: 'u10', roles: [0, 1] }] },
    { id: 'f_club', arity: 2, roles: [role('Club'), role('ClubName')], readingParts: ['', 'has', ''], uniqueness: [{ id: 'u11', roles: [1] }], preferredUniqueness: [[1]] },
    // an alternate key of Person: name and date of birth together
  ]
  const subtypes = [{ id: 'st', subId: 'A', superId: 'P', inheritsPreferredIdentifier: true }]
  const constraints = [{ id: 'xu', constraintType: 'uniqueness', sequences: [[{ kind: 'role', factId: 'f_name', roleIndex: 1 }, { kind: 'role', factId: 'f_born', roleIndex: 1 }]] }]
  return { schemas: [], objectTypes, facts, subtypes, constraints }
}


test('formula text: written and read back', () => {
  const x = { typeId: 'P' }, y = { typeId: 'Nr' }, z = { typeId: 'C' }
  const names = { type: (id) => `:${id}`, fact: (id) => `:${id}` }
  const resolve = (tok, want) => {
    const id = tok.slice(1)
    if (want === 'fact' || id.startsWith('f_')) return { kind: 'fact', id }
    return { kind: 'type', id }
  }
  const formulas = [
    { t: 'forall', vars: [x, y], body: { t: 'implies', left: { t: 'fact', factId: 'f_nr', args: [x, y] },
      right: { t: 'count', op: '≤', n: 1, vars: [z], body: { t: 'fact', factId: 'f_works', args: [x, z, y] } } } },
    { t: 'forall', vars: [x, y], body: { t: 'or', args: [{ t: 'vcmp', op: '≈', left: y, right: { t: 'const', text: 'a', quoted: true } },
      { t: 'and', args: [{ t: 'vcmp', op: '≥', left: y, right: { t: 'const', text: '3' } }, { t: 'not', arg: { t: 'type', typeId: 'A', arg: x } }] }] } },
  ]
  for (const f of formulas) {
    const text = formulaToText(f, names)
    assert.equal(formulaToText(parseFormulaText(text, resolve), names), text)
  }
  assert.match(formulaToText(formulas[0], names), /:f_nr\(x1, x2\) → ∃≤1 x3 ∈ :C \. :f_works\(x1, x3, x2\)/)
})

test('reading templates', () => {
  assert.deepEqual(parseReadingTemplate('{0} works for {1} in {2}', 3), { roleOrder: [0, 1, 2], parts: ['', 'works for', 'in', ''] })
  assert.deepEqual(parseReadingTemplate('{1} is employed by {0}', 2), { roleOrder: [1, 0], parts: ['', 'is employed by', ''] })
})

test('import: the export read back', () => {
  const ex = exportOwl(model(), { name: 'Test' })
  const { data, log } = importOwl({ ontology: ex.ttl, shapes: ex.shacl })
  const s = data.schema
  const byName = (n) => s.objectTypes.find(o => o.name === n)
  // types, with their kinds and datatypes
  assert.equal(byName('Person').kind, 'entity')
  assert.equal(byName('PersonNr').kind, 'value')
  assert.equal(byName('PersonNr').datatypeAssignment.datatypeId, 'integer')
  assert.equal(byName('Date').datatypeAssignment.datatypeId, 'date')
  // fact types with their ids, readings and constraints
  const f = (id) => s.factTypes.find(x => x.id === id)
  assert.deepEqual(f('f_works').readingParts, ['', 'works for', 'in', ''])
  assert.deepEqual(f('f_works').uniqueness.map(u => u.roles), [[0, 2]])
  assert.equal(f('f_name').roles[0].mandatory, true)
  assert.deepEqual(f('f_nr').preferredUniqueness, [[1]])
  assert.deepEqual(f('f_email').uniqueness.map(u => u.roles).sort(), [[0], [1]])
  assert.equal(f('f_smokes').roles.length, 1)
  // the alternate key and the subtype link
  const xu = s.externalConstraints.find(c => c.id === 'xu')
  assert.equal(xu.constraintType, 'uniqueness')
  assert.deepEqual(xu.sequences[0].map(m => [m.factId, m.roleIndex]), [['f_name', 1], ['f_born', 1]])
  assert.equal(s.subtypes.length, 1)
  assert.equal(byName('Adult').derivation, 'derived')
  assert.ok(log.some(e => /closed, finite reading/.test(e.text)))
  // exported again, the import gives the same files (but for the date line)
  const again = exportOwl({ schemas: [], objectTypes: s.objectTypes, facts: s.factTypes, subtypes: s.subtypes, constraints: s.externalConstraints }, { name: 'Test' })
  // the same lines, perhaps in another order (the import orders elements as the ontology does)
  const lines = (t) => t.split('\n').slice(1).sort().join('\n')
  assert.equal(lines(again.ttl), lines(ex.ttl))
  // (the shapes' queries list fact types in that order too)
  assert.equal(again.shacl.split('\n').length, ex.shacl.split('\n').length)
  // and from then on exactly the same files
  const back = importOwl({ ontology: again.ttl, shapes: again.shacl }).data.schema
  const third = exportOwl({ schemas: [], objectTypes: back.objectTypes, facts: back.factTypes, subtypes: back.subtypes, constraints: back.externalConstraints }, { name: 'Test' })
  const body = (t) => t.split('\n').slice(1).join('\n')
  assert.equal(body(third.ttl), body(again.ttl))
  assert.equal(body(third.shacl), body(again.shacl))
})
