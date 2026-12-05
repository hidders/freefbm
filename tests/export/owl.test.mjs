// The OWL export, stage 1 (src/export/owl.js): node --test tests/export/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportOwl, camelName, pascalName, turtleString } from '../../src/export/owl.js'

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

test('names', () => {
  assert.equal(pascalName('staff member'), 'StaffMember')
  assert.equal(camelName('is a prerequisite for Course'), 'isAPrerequisiteForCourse')
  assert.equal(turtleString('a "b"\n'), '"a \\"b\\"\\n"')
})

test('vocabulary: classes, datatypes, properties and reified fact types', () => {
  const { ttl } = exportOwl(model(), { name: 'Test' })
  assert.match(ttl, /@prefix : <http:\/\/example\.org\/freefbm\/test#> \./)
  assert.match(ttl, /^:Person a owl:Class ;/m)
  assert.match(ttl, /^:PersonNr a rdfs:Datatype ;[\s\S]*?owl:equivalentClass xsd:integer/m)
  assert.match(ttl, /^:hasPersonName a owl:DatatypeProperty ;[\s\S]*?rdfs:domain :Person ;\s*rdfs:range :PersonName \./m)
  // unary as a class under its player
  assert.match(ttl, /^:PersonSmokes a owl:Class ;/m)
  assert.match(ttl, /^:PersonSmokes rdfs:subClassOf :Person \./m)
  // ternary reified, with a key over all roles in O_s and the uniqueness in O_c
  assert.match(ttl, /^:PersonWorksForCompanyInYear a owl:Class ;/m)
  assert.match(ttl, /^:PersonWorksForCompanyInYear owl:hasKey _:k\d+ \./m)
  assert.match(ttl, /^:PersonWorksForCompanyInYear owl:hasKey \( :personWorksForCompanyInYearPerson :personWorksForCompanyInYearYear \) \./m)
  // value–value binary reified, the same player twice
  assert.match(ttl, /^:CodeMapsToCode a owl:Class ;/m)
  assert.match(ttl, /:codeMapsToCodeCode1 a owl:DatatypeProperty/)
  assert.match(ttl, /:codeMapsToCodeCode2 a owl:DatatypeProperty/)
})

test('identifiers, uniqueness and mandatory roles', () => {
  const { ttl } = exportOwl(model(), { name: 'Test' })
  // preferred identifier in O_s, with its annotation; implied functional + mandatory in O_c
  assert.match(ttl, /^:Person owl:hasKey (_:k\d+) \.\n\[\] a owl:Axiom ; owl:annotatedSource :Person ; owl:annotatedProperty owl:hasKey ; owl:annotatedTarget \1 ; ffbm:part "O_s" \./m)
  assert.match(ttl, /^:hasPersonNr a owl:FunctionalProperty \./m)
  assert.match(ttl, /^:Person rdfs:subClassOf \[ a owl:Restriction ; owl:onProperty :hasPersonNr ; owl:someValuesFrom rdfs:Literal \] \./m)
  // uniqueness on the value role of a data property: a key in O_c
  assert.match(ttl, /^:Person owl:hasKey \( :hasEmail \) \./m)
  // alternate key (external uniqueness)
  assert.match(ttl, /^:Person owl:hasKey \( :hasPersonName :wasBornOnDate \) \./m)
  // mandatory role
  assert.match(ttl, /^:Person rdfs:subClassOf \[ a owl:Restriction ; owl:onProperty :hasPersonName ; owl:someValuesFrom rdfs:Literal \] \./m)
  // roots: closed and disjoint, the reified fact types among them
  assert.match(ttl, /^owl:Thing rdfs:subClassOf \[ a owl:Class ; owl:unionOf \( :Person :Company :Club :PersonWorksForCompanyInYear :CodeMapsToCode \) \] \./m)
})

test('report: derived types, value-type mandatory roles, provisional dates', () => {
  const { ttl, report } = exportOwl(model(), { name: 'Test' })
  const lines = report.map(r => r.text).join('\n')
  assert.match(lines, /Fully derived, left out[^\n]*Adult/)
  // the role Adult plays goes to Person, and its mandatory role is residual
  assert.match(ttl, /^:isAMemberOfClub a owl:ObjectProperty ;[\s\S]*?rdfs:domain :Person ;/m)
  assert.doesNotMatch(ttl, /onProperty :isAMemberOfClub ; owl:someValuesFrom/)
  assert.match(lines, /Mandatory roles of fully derived types[^\n]*Adult/)
  assert.match(lines, /Mandatory roles of value types[^\n]*PersonName/)
  assert.match(lines, /Provisional: Date/)
  assert.match(ttl, /^:Date a rdfs:Datatype ;[\s\S]*?owl:equivalentClass rdfs:Literal ;\s*ffbm:intendedDatatype xsd:date \./m)
})
