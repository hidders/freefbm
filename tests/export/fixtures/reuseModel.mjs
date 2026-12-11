// An ontology-bound schema that reuses FOAF's Person and name and aligns
// Student, Course and enrols in with schema.org and another ontology
// (stage 6b of docs/logic/owl-profile.tex); used by owl-reuse.test.mjs and
// tests/rdf/reuseAlign.test.mjs.
const ot = (id, name, kind = 'entity', extra = {}) => ({ id, name, kind, schemaId: 's', ...extra })
let n = 0
const role = (objectTypeId, extra = {}) => ({ id: `r${n++}`, objectTypeId, ...extra })
const text = { profileId: 'abstract', datatypeId: 'text' }
const fact = (id, roles, readingParts, uniqueness, extra = {}) => ({ id, schemaId: 's', arity: roles.length, roles, readingParts, uniqueness, ...extra })
export function model(bound = true) {
  const objectTypes = [
    ot('P', 'Person', 'entity', { namespaceId: 'foaf' }), ot('Nr', 'PersonNr', 'value', { datatypeAssignment: { profileId: 'abstract', datatypeId: 'integer' } }),
    ot('N', 'Name', 'value', { datatypeAssignment: text }),
    ot('S', 'Student', 'entity', { owl: { align: [{ rel: 'sub', iri: 'schema:Person' }] } }),
    ot('C', 'Course', 'entity', { owl: { align: [{ rel: 'equivalent', iri: 'schema:Course' }] } }), ot('CC', 'CourseCode', 'value', { datatypeAssignment: text }),
  ]
  const facts = [
    fact('f_nr', [role('P'), role('Nr')], ['', 'has', ''], [{ id: 'u1', roles: [1] }, { id: 'u1b', roles: [0] }], { preferredUniqueness: [[1]] }),
    fact('f_name', [role('P', { mandatory: true }), role('N')], ['', 'has', ''], [{ id: 'u2', roles: [0] }], { namespaceId: 'foaf', owl: { property: 'name' } }),
    fact('f_cc', [role('C'), role('CC')], ['', 'has', ''], [{ id: 'u9', roles: [1] }, { id: 'u9b', roles: [0] }], { preferredUniqueness: [[1]] }),
    fact('f_en', [role('S', { mandatory: true }), role('C')], ['', 'enrols in', ''], [{ id: 'u11', roles: [0, 1] }],
      { owl: { align: [{ rel: 'sub', iri: 'http://example.org/other#attends' }, { rel: 'inverse', iri: 'schema:attendee' }] } }),
  ]
  for (const f of facts) for (const r of f.roles) if (r.mandatory) r.mandatoryId = `m_${r.id}`
  return {
    schemas: [{ id: 's', name: 'Test', profile: 'orm2', namespaceId: 'ex', ...(bound && { owl: { bound: true } }) }],
    namespaces: [{ id: 'ex', prefix: 'ex', label: 'ex', colour: '#0072B2', iri: 'http://example.org/uni#' },
      { id: 'foaf', prefix: 'foaf', label: 'FOAF', colour: '#009E73', iri: 'http://xmlns.com/foaf/0.1/', vocabulary: true }],
    objectTypes, facts, subtypes: [{ id: 'st1', subId: 'S', superId: 'P', inheritsPreferredIdentifier: true, schemaId: 's' }], constraints: [], diagrams: [],
  }
}
