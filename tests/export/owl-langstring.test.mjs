// Text with its language (rdf:langString; feature 6 of docs/logic/owl-profile.tex,
// sec:ontomode): the value kind, the data operators, the two language forms
// (src/logic/languageForms.js), written as SHACL Core by the OWL export and
// read back by the imports.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { exportOwl } from '../../src/export/owl.js'
import { importOwl } from '../../src/import/owl.js'
import { importPlainShacl } from '../../src/import/shaclPlain.js'
import { importRdf } from '../../src/rdf/encodingG.js'
import { splitLangString, VALUE_KINDS, parseLiteral } from '../../src/utils/datatypeValues.js'
import { OPS, PREDS } from '../../src/logic/dataOperators.js'
import { languageForm } from '../../src/logic/languageForms.js'
import { parseTurtle } from '../../src/import/owl.js'

const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, schemaId: 's', ...extra })
let n = 0
const role = (objectTypeId, extra = {}) => ({ id: `r${n++}`, objectTypeId, ...extra })
const text = { profileId: 'abstract', datatypeId: 'text' }
const fact = (id, roles, readingParts, uniqueness, extra = {}) => ({ id, schemaId: 's', arity: roles.length, roles, readingParts, uniqueness, ...extra })
const lang = (id) => ({ t: 'op', op: 'lang', args: [{ t: 'var', id }] })
const atom = (factId, args) => ({ t: 'fact', factId, args })

// Course(.code) is labelled Label (rdf:langString), at most one label per
// language, labels in English or Dutch
function model() {
  const objectTypes = [
    ot('C', 'Course'), ot('CC', 'CourseCode', 'value', { datatypeAssignment: text }),
    ot('L', 'Label', 'value', { datatypeAssignment: { profileId: 'xmlschema', datatypeId: 'rdf:langString', params: {} } }),
  ]
  const facts = [
    fact('f_cc', [role('C'), role('CC')], ['', 'has', ''], [{ id: 'u1', roles: [1] }, { id: 'u2', roles: [0] }], { preferredUniqueness: [[1]] }),
    fact('f_lab', [role('C'), role('L')], ['', 'is labelled', ''], [{ id: 'u3', roles: [0, 1] }]),
  ]
  const constraints = [
    { id: 'c_unique', schemaId: 's', constraintType: 'formula', name: 'one label per language', roleSequences: [], subtypeIds: [],
      rule: { t: 'forall', v: { id: 'c', typeId: 'C' }, body: { t: 'forall', v: { id: 'a', typeId: 'L' }, body: { t: 'forall', v: { id: 'b', typeId: 'L' },
        body: { t: 'implies', left: { t: 'and', args: [atom('f_lab', ['c', 'a']), atom('f_lab', ['c', 'b']), { t: 'vcmp', op: '≈', left: lang('a'), right: lang('b') }] },
          right: { t: 'vcmp', op: '≈', left: { t: 'var', id: 'a' }, right: { t: 'var', id: 'b' } } } } } } },
    { id: 'c_in', schemaId: 's', constraintType: 'formula', name: 'labels in English or Dutch', roleSequences: [], subtypeIds: [],
      rule: { t: 'forall', v: { id: 'c', typeId: 'C' }, body: { t: 'forall', v: { id: 'l', typeId: 'L' },
        body: { t: 'implies', left: atom('f_lab', ['c', 'l']),
          right: { t: 'or', args: ['en', 'nl'].map(x => ({ t: 'dpred', op: 'langMatches', args: [lang('l'), { t: 'const', text: x }] })) } } } } },
  ]
  return {
    schemas: [{ id: 's', name: 'Test', profile: 'orm2' }],
    namespaces: [], objectTypes, facts, subtypes: [], constraints, diagrams: [],
    populations: { C: ['DB'], CC: ['DB'], L: ['Databases@en', 'Databanken@nl'] },
    factPopulations: { f_lab: [['DB', 'Databases@en'], ['DB', 'Databanken@nl']] },
  }
}

test('a text with a language tag', () => {
  assert.deepEqual(splitLangString('Bases de données@FR'), { text: 'Bases de données', lang: 'fr' })
  assert.deepEqual(splitLangString('a@b.c@en-GB'), { text: 'a@b.c', lang: 'en-gb' })
  assert.equal(splitLangString('no tag'), null)
  assert.ok(VALUE_KINDS.langString)
  assert.deepEqual(parseLiteral('Logic@en', VALUE_KINDS.langString), { value: { text: 'Logic', lang: 'en' } })
  assert.ok(parseLiteral('Logic', VALUE_KINDS.langString).invalid)
  assert.ok(VALUE_KINDS.langString.equal({ text: 'a', lang: 'en' }, { text: 'a', lang: 'en' }))
  assert.ok(!VALUE_KINDS.langString.equal({ text: 'a', lang: 'en' }, { text: 'a', lang: 'nl' }))
})

test('the language operators', () => {
  assert.equal(OPS.lang.ev([{ text: 'Logic', lang: 'en' }]), 'en')
  assert.deepEqual(OPS.withLang.ev(['Logica', 'nl']), { text: 'Logica', lang: 'nl' })
  assert.equal(PREDS.langMatches.ev(['en-gb', 'en']), true)
  assert.equal(PREDS.langMatches.ev(['en', 'en']), true)
  assert.equal(PREDS.langMatches.ev(['eng', 'en']), false)
})

test('the two language forms', () => {
  const v = (id) => ({ id, typeId: 'L' })
  const c = { id: 'c', typeId: 'C' }, a = v('a'), b = v('b')
  const fn = (x) => ({ t: 'fn', op: 'lang', args: [x] })
  const uniq = { t: 'forall', vars: [c, a, b], body: { t: 'implies', left: { t: 'and', args: [atom('f_lab', [c, a]), atom('f_lab', [c, b]), { t: 'vcmp', op: '≈', left: fn(a), right: fn(b) }] },
    right: { t: 'vcmp', op: '≈', left: a, right: b } } }
  assert.deepEqual(languageForm(uniq), { kind: 'uniqueLang', factId: 'f_lab', x: 0 })
  const inForm = { t: 'forall', vars: [c, a], body: { t: 'implies', left: atom('f_lab', [c, a]),
    right: { t: 'or', args: ['en', 'nl'].map(x => ({ t: 'dpred', op: 'langMatches', args: [fn(a), { t: 'const', text: x }] })) } } }
  assert.deepEqual(languageForm(inForm), { kind: 'languageIn', factId: 'f_lab', x: 0, tags: ['en', 'nl'] })
  assert.equal(languageForm({ t: 'forall', vars: [c, a], body: { t: 'implies', left: atom('f_lab', [c, a]), right: atom('f_lab', [c, a]) } }), null)
})

test('the export writes SHACL Core and language-tagged literals, and the import reads them back', () => {
  const ex = exportOwl(model(), { schemaId: 's', data: true })
  assert.match(ex.ttl, /:Label a rdfs:Datatype ;[^.]*owl:equivalentClass rdf:langString/)
  assert.match(ex.shacl, /sh:uniqueLang true/)
  assert.match(ex.shacl, /sh:languageIn \( "en" "nl" \)/)
  assert.match(ex.data, /"Databases"@en/)
  assert.match(ex.data, /"Databanken"@nl/)
  const back = importOwl({ ontology: ex.ttl, shapes: ex.shacl })
  const forms = back.data.schema.externalConstraints.filter(c => c.constraintType === 'formula')
  assert.deepEqual(forms.map(c => c.name).sort(), ['labels in English or Dutch', 'one label per language'])
  assert.equal(back.data.schema.objectTypes.find(o => o.name === 'Label').datatypeAssignment.datatypeId, 'rdf:langString')
})

test('a plain shapes graph: sh:uniqueLang and sh:languageIn become formula constraints', () => {
  const shapes = fs.readFileSync(new URL('./fixtures/labels.shacl.ttl', import.meta.url), 'utf8')
  const { quads } = parseTurtle(shapes)
  const res = importPlainShacl({ quads })
  const forms = res.data.schema.externalConstraints.filter(c => c.constraintType === 'formula')
  assert.equal(forms.length, 2)
  const ots = res.data.schema.objectTypes
  assert.ok(ots.some(o => o.datatypeAssignment?.datatypeId === 'rdf:langString'))
})

test('the RDF profile reads the language components and checks the data', () => {
  const shapes = fs.readFileSync(new URL('./fixtures/labels.shacl.ttl', import.meta.url), 'utf8')
  const data = '@prefix ex: <http://example.org/lib#> .\nex:b1 a ex:Book ; ex:isbn "1" ; ex:title "Dune"@en , "Duin"@nl .\nex:b2 a ex:Book ; ex:isbn "2" ; ex:title "Emma"@en , "Emma"@fr .\n'
  const res = importRdf({ ontology: shapes, data })
  const st = res.data.schema
  assert.ok(!res.log.some(e => /langString/.test(e.text) && /Left out/.test(e.text)), res.log.map(e => e.text).join('\n'))
  assert.ok(st.objectTypes.some(o => o.datatypeAssignment?.datatypeId === 'rdf:langString'))
  const titles = Object.entries(res.data.factPopulations).find(([id]) => /title/.test(id))?.[1] ?? []
  assert.ok(titles.some(t => t[1] === 'Emma@fr'))
  for (const k of ['uniqueLang', 'languageIn']) assert.ok(st.externalConstraints.some(c => c.constraintType === 'formula' && c.owlSource?.text?.includes(`sh:${k}`)), k)
})
