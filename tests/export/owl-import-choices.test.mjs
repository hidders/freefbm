// The plain OWL import's choices (rule or constraint per axiom, the import
// dialog) and import notes (src/import/owlPlain.js): node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importOwl } from '../../src/import/owl.js'

const uni = fs.readFileSync(new URL('./fixtures/university-plain.ttl', import.meta.url), 'utf8')
const U = 'http://example.org/uni#'
const rules = importOwl({ ontology: uni })
const keys = rules.choices.map(c => c.key)
const cons = importOwl({ ontology: uni, asConstraints: new Set(keys) })
const ot = (r, n) => r.data.schema.objectTypes.find(o => o.name === n)
const fact = (r, id) => r.data.schema.factTypes.find(f => f.id === id)
const notesOf = (el) => (el?.importNotes ?? []).map(n => `${n.severity}: ${n.text}`)

test('the axioms that may be rules or constraints, rules by default', () => {
  assert.deepEqual(rules.choices.map(c => [c.kind, c.rule]), [['definition', true], ['definition', true], ['transitive', true], ['subProperty', true], ['chain', true]])
  assert.ok(keys.includes(`equiv:${U}Teacher`) && keys.includes(`trans:${U}requires`) && keys.includes(`sub:${U}prerequisite>${U}requires`) && keys.includes(`chain:${U}colleagueOf:0`))
  assert.equal(ot(rules, 'Teacher').derivation, 'derived')
  assert.equal(fact(rules, 'f_requires').derivation, 'semiDerived')
  assert.equal(fact(rules, 'f_colleagueOf').derivation, 'semiDerived')
})

test('read as constraints: stored elements with constraints', () => {
  assert.ok(cons.choices.every(c => !c.rule))
  assert.equal(ot(cons, 'Teacher').derivation, undefined)
  assert.equal(ot(cons, 'Senior').derivation, undefined)
  assert.equal(fact(cons, 'f_requires').derivation, undefined)
  assert.equal(fact(cons, 'f_colleagueOf').derivation, undefined)
  const s = cons.data.schema
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'ring' && c.ringTypes.includes('transitive') && c.sequences[0][0].factId === 'f_requires'))
  // the sub-property: a subset constraint
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'subset' && c.sequences[0].some(r => r.factId === 'f_prerequisite') && c.sequences[1].some(r => r.factId === 'f_requires')))
  // definitions and the chain: formula constraints (or recognised graphical ones)
  assert.ok(s.externalConstraints.length >= rules.data.schema.externalConstraints.length + 4)
  // one at a time
  const one = importOwl({ ontology: uni, asConstraints: new Set([`equiv:${U}Teacher`]) })
  assert.equal(ot(one, 'Teacher').derivation, undefined)
  assert.equal(ot(one, 'Senior').derivation, 'derived')
})

test('import notes say how the ontology was read', () => {
  assert.ok(notesOf(ot(rules, 'Teacher')).some(t => /^rewritten: .*EquivalentClasses.*fully derived subtype/.test(t)))
  assert.ok(notesOf(ot(cons, 'Teacher')).some(t => /^rewritten: .*stored subtype with a constraint/.test(t)))
  assert.ok(notesOf(ot(rules, 'Thing')).some(t => /^changed: Not a class of the ontology/.test(t)))
  assert.ok(notesOf(ot(rules, 'StaffOrStudent')).some(t => /union of Staff, Student/.test(t)))
  assert.ok(notesOf(ot(rules, 'Thing')).some(t => /referred to by their IRI/.test(t)))
  assert.ok(notesOf(ot(rules, 'Thing')).some(t => /supertype of every root type/.test(t)))
  assert.ok(!notesOf(ot(rules, 'Department')).some(t => /left out/.test(t)))
  assert.ok(notesOf(fact(rules, 'f_locatedIn')).some(t => /no domain: the entity type Thing/.test(t)))
  assert.ok(notesOf(fact(rules, 'f_requires')).some(t => /semi-derived fact type/.test(t)))
  assert.ok(notesOf(fact(cons, 'f_requires')).some(t => /transitive ring constraint/.test(t)))
  assert.ok(rules.log.some(e => /import notes? on the elements/.test(e.text)))
})
