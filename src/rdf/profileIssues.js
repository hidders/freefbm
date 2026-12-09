// The RDF Profile validation category: what breaks encoding G
// (docs/logic/owl-profile.tex, Definition def:encG) in a schema of profile
// 'rdf'. An RDF schema has one root entity type, Resource, identified by its
// IRI; every other entity type is a class below it, inheriting the
// identifier; every other fact type is a property, a binary from an entity
// type to an entity type (object property) or a value type (data property),
// with the spanning uniqueness constraint only; and everything else an axiom
// or shape says is a constraint (a formula constraint keeping its source,
// owlSource). Derivation is not part of it: whether an axiom is a rule is
// the choice of an ORM2 schema derived from it.

import { findRefMode } from '../utils/refMode.js'

export function rdfProfileIssues(state) {
  const rdf = new Set((state.schemas ?? []).filter(s => s.profile === 'rdf').map(s => s.id))
  if (!rdf.size) return []
  const out = []
  const push = (key, el, elementKind, message, severity = 'error') => out.push({ id: `rdf-${key}-${el.id}`, category: 'rdfProfile', elementId: el.id, elementKind, message, severity })
  const ots = (state.objectTypes ?? []).filter(o => rdf.has(o.schemaId))
  const facts = (state.facts ?? []).filter(f => rdf.has(f.schemaId) && !f._implicit)
  const subtypes = (state.subtypes ?? []).filter(st => rdf.has(st.schemaId))
  const otById = new Map((state.objectTypes ?? []).map(o => [o.id, o]))
  const isEntity = (id) => otById.get(id)?.kind === 'entity'
  for (const sid of rdf) {
    const roots = ots.filter(o => o.schemaId === sid && o.kind === 'entity' && !subtypes.some(st => st.subId === o.id))
    if (roots.length !== 1) {
      for (const r of roots) push('roots', r, 'entity', `${r.name} is a root entity type; an RDF schema has one root, Resource, which every class is below`)
      continue
    }
    const root = roots[0]
    const rm = findRefMode(root, state.facts, state.objectTypes)
    const vt = rm && otById.get(rm.vtId)
    if (!rm || vt?.datatypeAssignment?.datatypeId !== 'xs:anyURI') push('iri', root, 'entity', `${root.name}, the root of an RDF schema, is identified by its IRI: a reference mode to a value type of sort anyURI`)
  }
  for (const st of subtypes) if (st.inheritsPreferredIdentifier === false) push('ownid', st, 'subtype', `The subtype link of ${otById.get(st.subId)?.name} does not inherit the identifier; in an RDF schema every class is identified by IRI, as Resource is`)
  const refFacts = new Set(ots.filter(o => o.kind === 'entity').map(o => findRefMode(o, state.facts, state.objectTypes)?.factId).filter(Boolean))
  for (const o of ots) if (o.derivation && o.derivation !== 'none') push('derivedType', o, o.kind, `${o.name} is derived; in an RDF schema an axiom defining a class is a constraint (a derived ORM2 schema may read it as a rule)`)
  for (const f of facts) {
    if (refFacts.has(f.id)) continue
    const nm = f.iri ? f.iri.replace(/^.*[#/]/, '') : (f.readingParts?.[1] || f.id)
    if (f.objectified) { push('objectified', f, 'fact', `${nm} is objectified; in an RDF schema a property is a binary fact type`); continue }
    if (f.roles.length !== 2) { push('arity', f, 'fact', `${nm} has ${f.roles.length} roles; in an RDF schema a property is a binary fact type`); continue }
    if (!isEntity(f.roles[0].objectTypeId)) push('subject', f, 'fact', `The first role of ${nm} is played by a value type; a property's subject is a node (an entity type)`)
    const spanning = (f.uniqueness ?? []).filter(u => u.roles.length === 2)
    const other = (f.uniqueness ?? []).filter(u => u.roles.length !== 2)
    if (!spanning.length) push('spanning', f, 'fact', `${nm} has no spanning uniqueness constraint; a property is a set of pairs`)
    if (other.length || f.roles.some(r => r.mandatory) || (f.internalFrequency ?? []).length || (f.preferredUniqueness ?? []).length)
      push('internal', f, 'fact', `${nm} has mandatory roles, uniqueness or frequency constraints of its own; in an RDF schema these are formula constraints that keep the axiom or shape they come from`, 'warning')
    if (f.derivation && f.derivation !== 'none') push('derivedFact', f, 'fact', `${nm} is derived; in an RDF schema an axiom that gives facts is a constraint (the population is closed under it)`)
  }
  for (const c of (state.constraints ?? []).filter(c => rdf.has(c.schemaId))) {
    if (!c.owlSource && !c.carriedFrom) push('source', c, 'constraint', `${c.name ? `The constraint ${c.name}` : 'A constraint'} comes from no axiom or shape of the RDF schema's files`, 'warning')
  }
  return out
}
