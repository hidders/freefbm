// Named individuals: reference data of ontology-bound schemas (feature 8 of
// docs/logic/owl-profile.tex, sec:ontomode; src/export/individuals.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl } from '../../src/export/owl.js'
import { importOwl } from '../../src/import/owl.js'
import { referenceList } from '../../src/export/individuals.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, schemaId: 's', ...extra })
let n = 0
const role = (objectTypeId, extra = {}) => ({ id: `r${n++}`, objectTypeId, ...extra })
const text = { profileId: 'abstract', datatypeId: 'text' }
const fact = (id, roles, readingParts, uniqueness, extra = {}) => ({ id, schemaId: 's', arity: roles.length, roles, readingParts, uniqueness, ...extra })
const single = (...vs) => vs.map(value => ({ type: 'single', value }))

// Person(.nr) has Sex(.code) {M, F, X}; Sex is reference data
function model({ bound = true, sex = { individuals: true }, codes = single('M', 'F', 'X'), onRole = false, template = null } = {}) {
  const objectTypes = [
    ot('P', 'Person'), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: text }),
    ot('S', 'Sex', 'entity', { owl: { ...sex, ...(template ? { iriTemplate: template } : {}) } }),
    ot('SC', 'SexCode', 'value', { datatypeAssignment: text, ...(onRole ? {} : { valueRange: codes }) }),
  ]
  const facts = [
    fact('f_nr', [role('P'), role('Nr')], ['', 'has', ''], [{ id: 'u1', roles: [1] }], { preferredUniqueness: [[1]] }),
    fact('f_sc', [role('S'), role('SC', onRole ? { valueRange: codes } : {})], ['', 'has', ''], [{ id: 'u2', roles: [1] }], { preferredUniqueness: [[1]] }),
    fact('f_sex', [role('P', { mandatory: true }), role('S')], ['', 'is of', ''], [{ id: 'u3', roles: [0] }]),
  ]
  return {
    schemas: [{ id: 's', name: 'Test', profile: 'orm2', ...(bound && { owl: { bound: true } }) }],
    namespaces: [], objectTypes, facts, subtypes: [], constraints: [], diagrams: [],
    populations: { P: ['p1'], Nr: ['p1'], S: ['M'], SC: ['M'] },
    factPopulations: { f_sex: [['p1', 'M']] },
  }
}

test('the list of values of the reference mode', () => {
  const m = model()
  const ctx = { allFacts: m.facts, allOts: m.objectTypes, allSubtypes: [] }
  assert.deepEqual(referenceList(m.objectTypes[2], ctx).values, ['M', 'F', 'X'])
  assert.equal(referenceList(m.objectTypes[2], ctx).key, 'SC:vr')
  const r = model({ onRole: true })
  assert.equal(referenceList(r.objectTypes[2], { ...ctx, allFacts: r.facts, allOts: r.objectTypes }).key, 'f_sc:vr:1')
  const b = model({ codes: [{ type: 'range', lower: 'A', upper: 'Z' }] })
  assert.match(referenceList(b.objectTypes[2], { ...ctx, allFacts: b.facts, allOts: b.objectTypes }).why, /not a list of values/)
  assert.equal(referenceList(m.objectTypes[0], ctx), null)
})

test('the ontology lists the individuals and the class is their enumeration', () => {
  const ex = exportOwl(model(), { schemaId: 's', data: true })
  const ind = (c) => `<http://example.org/freefbm/test/data#Sex_${c}>`
  for (const c of ['M', 'F', 'X']) assert.ok(ex.ttl.includes(`${ind(c)} a owl:NamedIndividual , :Sex ;\n    :hasSexCode "${c}" ;\n    rdfs:label "${c}" .`), c)
  assert.match(ex.ttl, new RegExp(`owl:oneOf \\( ${[ind('M'), ind('F'), ind('X')].join(' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\)`))
  assert.match(ex.ttl, /\[\] a owl:AllDifferent ; owl:distinctMembers/)
  assert.match(ex.ttl, /owl:annotatedProperty owl:equivalentClass ; owl:annotatedTarget _:k\d+ ; ffbm:namedIndividuals true/)
  assert.match(ex.ttl, /:Sex a owl:Class ;[^.]*ffbm:namedIndividuals true/s)
  assert.match(ex.shacl, /sh:targetClass :Sex ;[\s\S]*?sh:in \( <http:\/\/example\.org\/freefbm\/test\/data#Sex_M>/)
  // the data graph names the population's Sex as the ontology does
  assert.match(ex.data, /@prefix data: <http:\/\/example\.org\/freefbm\/test\/data#>/)
  assert.match(ex.data, /data:Sex_M a :Sex \./)
  assert.match(ex.report.map(r => r.text).join('\n'), /Sex: 3 named individuals \(reference data\); not in the population: F, X/)
})

test('a template names the individuals, and a plain schema or a range writes none', () => {
  const ex = exportOwl(model({ template: 'https://example.org/sex/{1}' }), { schemaId: 's' })
  assert.match(ex.ttl, /<https:\/\/example\.org\/sex\/F> a owl:NamedIndividual , :Sex/)
  assert.doesNotMatch(exportOwl(model({ bound: false }), { schemaId: 's' }).ttl, /NamedIndividual/)
  const ranged = exportOwl(model({ codes: [{ type: 'range', lower: 'A', upper: 'Z' }] }), { schemaId: 's' })
  assert.doesNotMatch(ranged.ttl, /NamedIndividual/)
  assert.match(ranged.report.map(r => r.text).join('\n'), /Sex: its instances are not written as named individuals: the value range/)
})

test('the setting comes back, the enumeration is not read again', () => {
  for (const onRole of [false, true]) {
    const ex = exportOwl(model({ onRole }), { schemaId: 's', data: true })
    const back = importOwl({ ontology: ex.ttl, shapes: ex.shacl, data: ex.data })
    assert.deepEqual(back.log.filter(l => l.level === 'warn'), [])
    const s = back.data.schema
    assert.deepEqual(s.objectTypes.find(o => o.name === 'Sex').owl, { individuals: true })
  }
})
