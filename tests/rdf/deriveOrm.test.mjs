// Derive ORM2 schema (src/rdf/deriveOrm.js, stage 3 of docs/logic/owl-profile.tex).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importRdf } from '../../src/rdf/encodingG.js'
import { analyseRdf, deriveOrmSchema } from '../../src/rdf/deriveOrm.js'
import { formulaKey } from '../../src/rdf/keys.js'
import { translateEntry } from '../../src/mapping/translate.js'
import { entriesOf } from '../../src/mapping/accounting.js'
import { checkRule } from '../../src/mapping/mapping.js'
import { runMapping, withRunApplied } from '../../src/mapping/runMapping.js'

const read = (f) => fs.readFileSync(new URL(`../export/fixtures/${f}`, import.meta.url), 'utf8')
const load = (files) => {
  const { data } = importRdf(files)
  const S = data.schema, sid = S.schemas[0].id
  const tag = (x) => ({ ...x, schemaId: sid })
  return { sid, state: { schemas: S.schemas, namespaces: S.namespaces, objectTypes: S.objectTypes.map(tag), facts: S.factTypes.map(tag),
    subtypes: S.subtypes.map(tag), constraints: S.externalConstraints.map(tag), populations: data.populations ?? {}, factPopulations: data.factPopulations ?? {} } }
}
const library = () => load({ ontology: read('library.ttl'), shapes: read('library-shapes.ttl'), data: read('library-shapes.data.ttl') })
const derive = ({ sid, state }, ident = {}) => {
  const b = deriveOrmSchema(state, sid, { schemaId: 'orm', ident })
  const s2 = { ...state, schemas: [...state.schemas, { id: 'orm', name: 'ORM', profile: 'orm2' }], objectTypes: [...state.objectTypes, ...b.objectTypes],
    facts: [...state.facts, ...b.facts], subtypes: [...state.subtypes, ...b.subtypes], constraints: [...state.constraints, ...b.constraints], mappings: [b.mapping] }
  return { b, s2 }
}
const named = (b, n) => b.objectTypes.find(o => o.name === n)

test('keys are read from HasKey formulas', () => {
  const { state } = library()
  const keys = state.constraints.map(c => formulaKey(c.rule)).filter(Boolean)
  assert.ok(keys.some(k => k.typeId === 'rdf_c_Loan' && k.parts.length === 2))
  assert.ok(keys.some(k => k.typeId === 'rdf_c_Member' && k.parts[0].factId === 'rdf_p_memberId'))
})

test('the analysis offers the keys that qualify; a key is the default', () => {
  const { sid, state } = library()
  const an = analyseRdf(state, sid)
  const member = an.classes.find(c => c.name === 'Member')
  assert.ok(member.keys[0].ok && member.bestKey)
  assert.equal(member.ident, member.bestKey)
  assert.ok(an.classes.find(c => c.name === 'Staff member').forcedIri)
  assert.equal(an.thing.needed, false)
})

const iris = (lib) => Object.fromEntries(analyseRdf(lib.state, lib.sid).classes.map(c => [c.id, 'iri']))

test('classes, properties and their structure; every rule checks', () => {
  const lib = library()
  const { b, s2 } = derive(lib, iris(lib))
  assert.deepEqual(b.objectTypes.filter(o => o.kind === 'entity').map(o => o.name).sort(), ['Book', 'Branch', 'Loan', 'Member', 'Review', 'Staff member'])
  assert.equal(b.subtypes.length, 1)
  assert.ok(named(b, 'Member').refModeName === 'IRI')
  // name is functional and mandatory at Member; email only functional
  const fOf = (vt) => b.facts.find(f => f.roles[1].objectTypeId === named(b, vt).id)
  assert.ok(fOf('Name').roles[0].mandatory && fOf('Name').uniqueness.some(u => u.roles.join() === '0'))
  assert.ok(!fOf('Email').roles[0].mandatory)
  // memberId: an alternate key (unique both ways)
  assert.ok(fOf('MemberId').uniqueness.some(u => u.roles.join() === '1'))
  assert.equal(fOf('Name').readingParts[1], 'has')
  for (const r of b.mapping.rules) assert.deepEqual(checkRule(r, b.mapping, s2), [], r.name)
})

test('the population is carried by running the mapping', () => {
  const { b, s2 } = derive(library())
  const st = { ...s2, ...withRunApplied(s2, runMapping(s2, b.mapping, 'forward')) }
  assert.equal(st.populations[named(b, 'Member').id].length, 3)
  assert.equal(st.populations[named(b, 'Staff member').id].length, 2)
  const worksAt = b.facts.find(f => f.readingParts?.[1] === 'works at')
  assert.equal(st.factPopulations[worksAt.id].length, 2)
})

test('a key identifies its class and drops the IRI', () => {
  const lib = library()
  const an = analyseRdf(lib.state, lib.sid)
  const ident = Object.fromEntries(an.classes.filter(c => c.bestKey).map(c => [c.id, c.bestKey]))
  const { b, s2 } = derive(lib, ident)
  assert.notEqual(named(b, 'Member').refModeName, 'IRI')
  assert.ok(b.constraints.some(c => c.isPreferredIdentifier && c.targetObjectTypeId === named(b, 'Loan').id))
  for (const r of b.mapping.rules) assert.deepEqual(checkRule(r, b.mapping, s2), [], r.name)
  const st = { ...s2, ...withRunApplied(s2, runMapping(s2, b.mapping, 'forward')) }
  assert.deepEqual([...st.populations[named(b, 'Member').id]].sort(), ['M1', 'M2', 'M3'])
  assert.equal(st.populations[named(b, 'Loan').id].length, 2)
  // and back: nodes get invented IRIs from the key
  const back = runMapping(st, b.mapping, 'backward')
  assert.ok((back.populations.rdf_c_Member ?? []).length === 3)
})

test('Thing when a property has no domain', () => {
  const ttl = `@prefix : <http://ex.org/#> . @prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
:A a owl:Class . :B a owl:Class . :p a owl:ObjectProperty ; rdfs:range :B . :q a owl:DatatypeProperty ; rdfs:domain :A .`
  const lib = load({ ontology: ttl })
  const an = analyseRdf(lib.state, lib.sid)
  assert.ok(an.thing.needed)
  const { b, s2 } = derive(lib)
  const thing = named(b, 'Thing')
  assert.ok(thing && thing.refModeName === 'IRI' && thing.spreadOccurrences)
  assert.equal(b.subtypes.filter(s => s.superId === thing.id).length, 2)
  for (const r of b.mapping.rules) assert.deepEqual(checkRule(r, b.mapping, s2), [], r.name)
})

test('axioms about a class identified by a key are carried, the key naming its nodes', () => {
  const lib = library()
  const { b, s2 } = derive(lib)   // keys by default
  assert.ok(named(b, 'Member').refModeName !== 'IRI')
  const entries = entriesOf(s2, lib.sid)
  // ⊤ ⊑ ∀pages… and the Member shapes: each translates
  const ok = entries.filter(e => e.formula && !translateEntry(s2, b.mapping, e, 'source').error).map(e => e.key)
  for (const k of ['c_31', 'c_40', 'c_71', 'c_72', 'c_73']) assert.ok(ok.includes(k), k)
})
