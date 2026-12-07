// Import of plain SHACL shapes graphs (src/import/shaclPlain.js): node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { importOwl } from '../../src/import/owl.js'
import { isShapesGraph, declaresVocabulary } from '../../src/import/shaclPlain.js'
import { parseTurtle } from '../../src/import/owl.js'

const fixture = fs.readFileSync(new URL('./fixtures/library-shapes.ttl', import.meta.url), 'utf8')
const dataGraph = fs.readFileSync(new URL('./fixtures/library-shapes.data.ttl', import.meta.url), 'utf8')
const { data, log, plain, name } = importOwl({ ontology: fixture, data: dataGraph })
const s = data.schema
const ot = (n) => s.objectTypes.find(o => o.name === n)
const fact = (reading, player) => s.factTypes.find(f => f.readingParts?.[1] === reading && (!player || f.roles[0].objectTypeId === ot(player)?.id))
const factTo = (player, value) => s.factTypes.find(f => f.roles[0].objectTypeId === ot(player)?.id && f.roles[1].objectTypeId === ot(value)?.id)
const logged = (re) => log.some(e => re.test(e.text))
const formulas = s.externalConstraints.filter(c => c.constraintType === 'formula')

test('a shapes graph on its own is read as one', () => {
  const q = parseTurtle(fixture).quads
  assert.ok(isShapesGraph(q))
  assert.ok(!declaresVocabulary(q))
  assert.ok(plain)
  assert.equal(name, 'Library')
  assert.ok(logged(/read as the ontology it describes/))
})

test('target classes are entity types, sh:class on a class shape a subtype link', () => {
  for (const n of ['Member', 'Staff', 'Branch', 'Book', 'Loan', 'Review']) assert.equal(ot(n)?.kind, 'entity', n)
  assert.deepEqual(s.subtypes.map(st => [s.objectTypes.find(o => o.id === st.subId).name, s.objectTypes.find(o => o.id === st.superId).name]), [['Staff', 'Member']])
  assert.equal(ot('Member').definition, 'Someone who may borrow books.')
})

test('property shapes are fact types; counts are mandatory roles, uniqueness and frequencies', () => {
  const worksAt = fact('works at', 'Staff')
  assert.ok(worksAt.roles[0].mandatory)
  assert.ok(worksAt.uniqueness.some(u => u.roles.join() === '0'))
  assert.ok(worksAt.roles[1].mandatory, 'an inverse path: the Branch role is mandatory')
  const title = factTo('Book', 'Title')
  assert.ok(title.roles[0].mandatory)
  assert.ok(!title.uniqueness.some(u => u.roles.join() === '0'))
})

test('value constraints are value ranges', () => {
  assert.deepEqual(ot('Genre').valueRange.map(v => v.value), ['fiction', 'non-fiction', 'poetry'])
  assert.deepEqual([ot('Pages').valueRange[0].lower, ot('Pages').valueRange[0].upper], ['1', '5000'])
  assert.equal(ot('LoanDate').datatypeAssignment.datatypeId, 'xs:date')
})

test('SPARQL keys identify: a reference mode, a composite identifier', () => {
  const id = factTo('Member', 'MemberId')
  assert.deepEqual(id.preferredUniqueness, [[1]])
  const key = s.externalConstraints.find(c => c.isPreferredIdentifier && c.targetObjectTypeId === ot('Loan').id)
  assert.equal(key.sequences[0].length, 2)
  assert.equal(ot('Review').refModeName, 'IRI')
})

test('logic, equals/disjoint/lessThan and SPARQL constraints become constraints', () => {
  // sh:or of two property shapes: an inclusive-or
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'inclusiveOr' || (c.constraintType === 'formula' && JSON.stringify(c.rule).includes('or'))))
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'exclusion' || c.constraintType === 'formula'))   // sh:disjoint
  assert.ok(s.externalConstraints.some(c => c.constraintType === 'valueComparison'))   // sh:lessThan
  assert.ok(formulas.length >= 1)   // the review rule
})

test('severity Warning is deontic; deactivated shapes and string facets are left out', () => {
  const borrower = fact('has borrower', 'Loan')
  const fr = borrower.internalFrequency.find(f => f.roles.join() === '1')
  assert.equal(fr.range[0].upper, '5')
  assert.ok(fr.deontic)
  assert.ok(!factTo('Book', 'Pages').roles[0].mandatory, 'the deactivated shape asks for pages')
  assert.ok(logged(/1 deactivated shape is left out/))
  assert.ok(logged(/Left out: the string constraint sh:pattern/))
})

test('SPARQL constraints use the prefixes sh:prefixes declares (also through owl:imports)', () => {
  const ttl = `
@prefix sh: <http://www.w3.org/ns/shacl#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> . @prefix ex: <http://example.org/p#> .
ex: sh:declare [ sh:prefix "ex" ; sh:namespace "http://example.org/p#"^^xsd:anyURI ] .
ex:Prefixes owl:imports ex: .
ex:PersonShape a sh:NodeShape ; sh:targetClass ex:Person ;
  sh:property [ sh:path ex:email ; sh:datatype xsd:string ; sh:minCount 1 ; sh:maxCount 1 ] ;
  sh:property [ sh:path ex:nick ; sh:datatype xsd:string ; sh:maxCount 1 ] ;
  sh:sparql [ sh:prefixes ex:Prefixes ;
    sh:select "SELECT $this ?other WHERE { $this ex:email ?e . ?other ex:email ?e . FILTER (!sameTerm($this, ?other)) }" ] ;
  sh:sparql [ sh:prefixes ex: ;
    sh:select "SELECT $this WHERE { FILTER NOT EXISTS { $this ex:nick ?n } }" ] .`
  const { data, log } = importOwl({ ontology: ttl })
  assert.ok(!log.some(e => /could not be read|sh:prefixes/.test(e.text)), log.map(e => e.text).join('\n'))
  const sc = data.schema
  const person = sc.objectTypes.find(o => o.name === 'Person')
  const email = sc.factTypes.find(f => f.roles[0].objectTypeId === person.id && sc.objectTypes.find(o => o.id === f.roles[1].objectTypeId)?.name === 'Email')
  assert.deepEqual(email.preferredUniqueness, [[1]], 'the key query names the reference mode')
  const nick = sc.factTypes.find(f => f.roles[0].objectTypeId === person.id && sc.objectTypes.find(o => o.id === f.roles[1].objectTypeId)?.name === 'Nick')
  assert.ok(nick.roles[0].mandatory || sc.externalConstraints.some(c => c.constraintType === 'formula'), 'the other query is read')
})
