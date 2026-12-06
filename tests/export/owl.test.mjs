// The OWL and SHACL export (src/export/owl.js): node --test tests/export/*.test.mjs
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
  // roots: disjoint, the reified fact types among them; no closure over owl:Thing (the shapes close the schema)
  assert.match(ttl, /^\[\] a owl:AllDisjointClasses ; owl:members \( :Person :Company :Club :PersonWorksForCompanyInYear :CodeMapsToCode \) \./m)
  assert.doesNotMatch(ttl, /owl:Thing rdfs:subClassOf/)
})

test('report: derived types, value-type mandatory roles, dates', () => {
  const { ttl, report } = exportOwl(model(), { name: 'Test' })
  const lines = report.map(r => r.text).join('\n')
  // a fully derived type is a class like any other, marked as derived; its
  // role and mandatory role are written as for a stored type
  assert.match(ttl, /^:Adult a owl:Class ;[\s\S]*?ffbm:derived "full" \./m)
  assert.match(ttl, /^:isAMemberOfClub a owl:ObjectProperty ;[\s\S]*?rdfs:domain :Adult ;/m)
  assert.match(ttl, /^:Adult rdfs:subClassOf \[ a owl:Restriction ; owl:onProperty :isAMemberOfClub ; owl:someValuesFrom owl:Thing \] \./m)
  // without a rule there is nothing to check it against
  assert.match(lines, /Not checked by the shapes: Derivation rule[^\n]*Adult[^\n]*No formula yet/)
  assert.match(lines, /Mandatory roles of value types are in the shapes only[^\n]*PersonName/)
  // dates: rdfs:Literal in the ontology (OWL 2 DL), xsd:date in the shapes
  assert.match(lines, /outside the OWL 2 datatype map[^\n]*Date \(xsd:date\)/)
  assert.match(ttl, /^:Date a rdfs:Datatype ;[\s\S]*?owl:equivalentClass rdfs:Literal ;\n    ffbm:datatype "abstract\/date"/m)
})

test('shapes: closed roots, counts, keys, datatypes, value-type mandatory roles', () => {
  const { shacl } = exportOwl(model(), { name: 'Test' })
  assert.match(shacl, /^@prefix shape: <http:\/\/example\.org\/freefbm\/test\/shapes#> \./m)
  assert.match(shacl, /owl:imports <http:\/\/example\.org\/freefbm\/test> \./)
  // the root Person is closed over the properties of its hierarchy
  const person = shacl.match(/^shape:Person a sh:NodeShape ;[\s\S]*?\n\n/m)?.[0] ?? ''
  assert.match(person, /sh:targetClass :Person/)
  assert.match(person, /sh:closed true ;\n  sh:ignoredProperties \( rdf:type rdfs:label rdfs:comment \)/)
  // preferred identifier: exactly one value, datatype, and a key query
  assert.match(person, /sh:property \[ sh:path :hasPersonNr ; sh:datatype xsd:integer ; sh:minCount 1 ; sh:maxCount 1 ; ffbm:checks "f_nr:pi:1" \]/)
  assert.match(person, /\?other a <http:\/\/example\.org\/freefbm\/test#Person> \.[\s\S]*?hasPersonNr/)
  // date checked as xsd:date
  assert.match(person, /sh:path :wasBornOnDate ; sh:datatype xsd:date/)
  // the domain of a property
  assert.match(shacl, /^shape:hasPersonNrSubjects a sh:NodeShape ; sh:targetSubjectsOf :hasPersonNr ; sh:class :Person \./m)
  // a unary is an instance of its player
  assert.match(shacl, /^shape:PersonSmokes a sh:NodeShape ;\n  sh:targetClass :PersonSmokes ;\n  sh:class :Person/m)
  // reified roles: exactly one value each
  assert.match(shacl, /sh:path :personWorksForCompanyInYearPerson ; sh:class :Person ; sh:minCount 1 ; sh:maxCount 1/)
  // the mandatory role of a value type
  assert.match(shacl, /^shape:PersonNameMandatory\d+ a sh:NodeShape ;\n  sh:targetObjectsOf [^\n]*\n  sh:property \[ sh:path \[ sh:inversePath :hasPersonName \] ; sh:minCount 1 ; ffbm:checks "f_name:mand:1" \] \./m)
  // the roots are disjoint
  assert.match(shacl, /^shape:DisjointRoots a sh:NodeShape ;\n  sh:targetClass :Person, :Company/m)
})

test('shapes: the closed-graph option', () => {
  // off by default
  assert.doesNotMatch(exportOwl(model(), { name: 'Test' }).shacl, /ClosedGraph/)
  const { shacl, report } = exportOwl(model(), { name: 'Test', closedGraph: true })
  const shape = shacl.match(/^shape:ClosedGraph a sh:NodeShape ;[\s\S]*?(\n\n|$(?![\s\S]))/m)?.[0] ?? ''
  assert.match(shape, /sh:targetNode shape:Graph/)
  const T = 'http://example.org/freefbm/test#'
  // every property of the ontology and rdf:type are allowed
  for (const p of ['hasPersonNr', 'personWorksForCompanyInYearPerson', 'codeMapsToCodeCode1']) assert.ok(shape.includes(`<${T}${p}>`), p)
  assert.match(shape, /FILTER \(!\(\?p IN \(<http:\/\/www\.w3\.org\/1999\/02\/22-rdf-syntax-ns#type>, <http:\/\/www\.w3\.org\/2000\/01\/rdf-schema#label>, <http:\/\/www\.w3\.org\/2000\/01\/rdf-schema#comment>/)
  // types: the classes of the ontology, unaries and reified fact types included
  for (const c of ['Person', 'Company', 'PersonSmokes', 'PersonWorksForCompanyInYear', 'CodeMapsToCode']) assert.ok(shape.includes(`<${T}${c}>`), c)
  // a fully derived type is in the vocabulary too
  assert.ok(shape.includes(`<${T}Adult>`))
  assert.ok(report.some(e => /^Closed graph/.test(e.text)))
})

test('metadata: definitions, notes, custom properties, groups, constraint names', () => {
  const m = model()
  const P = m.objectTypes[0]
  P.definition = 'A human being.'
  P.properties = { pd1: 'Customer data', pd2: '3.5', pd3: 'true', pd4: '2026-01-02' }
  const cname = m.facts.find(f => f.id === 'f_cname')
  Object.assign(cname.uniqueness[0], { name: 'UC_CompanyName', definition: 'Names are unique.' })
  const works = m.facts.find(f => f.id === 'f_works')
  Object.assign(works.roles[1], { note: 'The employer.', mandatory: true, mandatoryId: 'mc1', mandatoryName: 'MC_Employer' })
  Object.assign(m.constraints[0], { name: 'AlternateKey', note: 'Name and birth date.', properties: { pd1: 'Key' } })
  m.propertyDefinitions = [
    { id: 'pd1', name: 'Domain area', category: 'Docs', description: 'Where it belongs', type: 'string', options: [], default: 'General' },
    { id: 'pd2', name: 'Weight', type: 'number', options: [], default: '' },
    { id: 'pd3', name: 'Reviewed', type: 'boolean', options: [], default: 'false' },
    { id: 'pd4', name: 'Since', type: 'date', options: [], default: '' },
  ]
  m.groups = [{ id: 'g1', name: 'People stuff', definition: 'All about people', note: '', colors: { fill: '#fff' }, members: ['P', 'f_name', 'xu', 'mc1'] }]
  const { ttl, shacl } = exportOwl(m, { name: 'Test' })
  // custom properties: annotation properties with their type, default and description
  assert.match(ttl, /^:domainArea a owl:AnnotationProperty ;\n    rdfs:label "Domain area" ;\n    ffbm:id "[^"]+" ;\n    rdfs:comment "Where it belongs" ;\n    ffbm:category "Docs" ;\n    ffbm:valueType "string" ;\n    ffbm:default "General" \./m)
  assert.match(ttl, /^:reviewed a owl:AnnotationProperty ;[\s\S]*?rdfs:range xsd:boolean \./m)
  // values on an element, typed; dates as plain text (xsd:date is outside the OWL 2 datatype map)
  const person = ttl.match(/^:Person a owl:Class ;[\s\S]*?\.\n/m)?.[0] ?? ''
  assert.match(person, /rdfs:comment "A human being\." ;/)
  assert.match(person, /:domainArea "Customer data" ;\n    :weight "3\.5"\^\^xsd:decimal ;\n    :reviewed "true"\^\^xsd:boolean ;\n    :since "2026-01-02" ;\n    ffbm:inGroup :groupPeopleStuff \./)
  // a group: name and definition; colours left out
  assert.match(ttl, /^:groupPeopleStuff rdfs:label "People stuff" ;\n    ffbm:id "[^"]+" ;\n    rdfs:comment "All about people" \./m)
  assert.doesNotMatch(ttl, /#fff/)
  // a role of a reified fact type: its property carries the note
  assert.match(ttl, /skos:note "The employer\." \./)
  // constraints: annotations of their axioms (O_s and O_c)
  assert.match(ttl, /owl:annotatedSource :Company ; owl:annotatedProperty owl:hasKey ; owl:annotatedTarget _:k\d+ ; ffbm:part "O_s" ; ffbm:id "[^"]+" ; rdfs:label "UC_CompanyName" ; rdfs:comment "Names are unique\." \./)
  assert.match(ttl, /owl:annotatedSource :Company ; owl:annotatedProperty rdfs:subClassOf ; owl:annotatedTarget (_:k\d+) ; ffbm:id "[^"]+" ; rdfs:label "MC_Employer" ; ffbm:inGroup :groupPeopleStuff \./)
  assert.match(ttl, /owl:annotatedSource :Person ; owl:annotatedProperty owl:hasKey ; owl:annotatedTarget _:k\d+ ; ffbm:id "[^"]+" ; rdfs:label "AlternateKey" ; skos:note "Name and birth date\." ; :domainArea "Key" ; ffbm:inGroup :groupPeopleStuff \./)
  // the labelled restriction the annotation names
  const target = ttl.match(/rdfs:subClassOf ; owl:annotatedTarget (_:k\d+) ; ffbm:id "mc1" ; rdfs:label "MC_Employer"/)[1]
  assert.match(ttl, new RegExp(`^${target} a owl:Restriction ; owl:onProperty \\[ owl:inverseOf :personWorksForCompanyInYearCompany \\] ; owl:someValuesFrom :PersonWorksForCompanyInYear \\.\\n:Company rdfs:subClassOf ${target} \\.`, 'm'))
  // shapes: names and descriptions
  assert.match(shacl, /sh:inversePath :personWorksForCompanyInYearCompany \] ; sh:minCount 1 ; sh:name "MC_Employer" ; ffbm:checks "[^"]+:mand:\d" \]/)
  assert.match(shacl, /a sh:SPARQLConstraint ;\n    rdfs:label "AlternateKey" ;/)
})

test('metadata: roles of binaries written as one property', () => {
  const m = model()
  m.facts.find(f => f.id === 'f_email').roles[1].note = 'At most one owner.'
  const { ttl } = exportOwl(m, { name: 'Test' })
  assert.match(ttl, /ffbm:role \[ ffbm:roleNumber 2 ; ffbm:player :Email ; skos:note "At most one owner\." \]/)
})

test('population: one node per object, all its types, identifying facts from cells', () => {
  const m = model()
  const pop = {
    populations: { P: ['1', '2'], A: ['2'], Nr: ['1', '2'], N: ['Ann', 'Bob'], C: ['Acme'], CN: ['Acme'], Y: ['2026'], D: ['2000-01-31'], Club: ['Chess'], ClubName: ['Chess'], Code: ['a', 'b', 'c'] },
    factPopulations: {
      f_name: [['1', 'Ann'], ['2', 'Bob']], f_smokes: [['2']], f_born: [['1', '2000-01-31']],
      f_works: [['1', 'Acme', '2026']], f_code: [['a', 'b']], f_member: [['2', 'Chess']],
    },
  }
  const { data, report } = exportOwl(m, { name: 'Test', data: pop })
  assert.match(data, /^@prefix data: <http:\/\/example\.org\/freefbm\/test\/data#> \./m)
  // a subtype instance is the supertype's node, stating both types
  assert.match(data, /^data:Person_2 a :Person \.$/m)
  assert.match(data, /^data:Person_2 a :Adult \.$/m)
  // identifying facts come from the cells
  assert.match(data, /^data:Person_1 :hasPersonNr "1"\^\^xsd:integer \.$/m)
  assert.match(data, /^data:Company_Acme :hasCompanyName "Acme" \.$/m)
  // properties, unaries, typed literals
  assert.match(data, /^data:Person_2 :hasPersonName "Bob" \.$/m)
  assert.match(data, /^data:Person_2 a :PersonSmokes \.$/m)
  assert.match(data, /^data:Person_1 :wasBornOnDate "2000-01-31"\^\^xsd:date \.$/m)
  // a role of a fully derived type
  assert.match(data, /^data:Person_2 :isAMemberOfClub data:Club_Chess \.$/m)
  // reified facts: one node per fact
  assert.match(data, /^data:PersonWorksForCompanyInYear_1\.Acme\.2026 a :PersonWorksForCompanyInYear \.$/m)
  assert.match(data, /^data:PersonWorksForCompanyInYear_1\.Acme\.2026 :personWorksForCompanyInYearCompany data:Company_Acme \.$/m)
  assert.match(data, /^data:CodeMapsToCode_a\.b :codeMapsToCodeCode1 "a" \.$/m)
  // the unused value is reported
  assert.match(report.map(r => r.text).join('\n'), /1 value of value types that no fact uses is not in the data graph/)
})

test('population: IRIs are percent-encoded, full stops included, so minting is injective', () => {
  const m = model()
  const { data } = exportOwl(m, { name: 'Test', data: { populations: { P: ['a.b', 'a b'], Nr: [] }, factPopulations: {} } })
  assert.match(data, /<http:\/\/example\.org\/freefbm\/test\/data#Person_a%2Eb> a :Person \./)
  assert.match(data, /<http:\/\/example\.org\/freefbm\/test\/data#Person_a%20b> a :Person \./)
})
