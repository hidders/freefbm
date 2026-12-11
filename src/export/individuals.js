// Named individuals (feature 8 of docs/logic/owl-profile.tex, sec:ontomode).
// An entity type of an ontology-bound schema with el.owl.individuals is
// reference data: a type without supertypes, identified by a reference mode
// whose values are a list (an alethic value range on the reference role,
// else on its value type). Each listed value is a named individual of the
// ontology, and the class is their enumeration (owl:oneOf), which in FBM
// terms is that value range. Used by the OWL export (owl.js) and the
// Inspector (OntologyInspector.jsx).
import { findRefMode } from '../utils/refMode.js'

// { values, key, vtId, factId, vtRoleIndex, on: 'role'|'type' } when the
// type can be written so, { why } when not, null when it does not ask.
export function referenceList(el, { allFacts, allOts, allSubtypes }) {
  if (el?.kind !== 'entity' || !el.owl?.individuals) return null
  if (allSubtypes.some(st => st.subId === el.id)) return { why: "it has supertypes (its nodes are its root type's)" }
  const rm = findRefMode(el, allFacts, allOts)
  if (!rm) return { why: 'it is not identified by a reference mode' }
  const f = allFacts.find(x => x.id === rm.factId)
  const r = f?.roles[rm.vtRoleIndex]
  const vt = allOts.find(o => o.id === r?.objectTypeId)
  if (!vt) return { why: 'its reference mode has no value type' }
  const onRole = r.valueRange?.length && !r.valueRangeDeontic
  const onType = vt.valueRange?.length && !vt.valueRangeDeontic
  const range = onRole ? r.valueRange : onType ? vt.valueRange : null
  if (!range) return { why: `its reference values (${vt.name}) have no list of values` }
  if (range.some(x => x.type !== 'single')) return { why: `the value range of its reference values (${vt.name}) is not a list of values` }
  return {
    values: [...new Set(range.map(x => String(x.value)))],
    key: onRole ? `${f.id}:vr:${rm.vtRoleIndex}` : `${vt.id}:vr`,
    vtId: vt.id, vtName: vt.name, factId: f.id, vtRoleIndex: rm.vtRoleIndex, on: onRole ? 'role' : 'type',
  }
}
