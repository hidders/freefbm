// Ontology-bound schemas (stage 6a of docs/logic/owl-profile.tex,
// sec:ontomode). An ORM2 schema with schema.owl.bound is designed as an
// ontology: its elements may say their own names (el.owl = { local } for
// types, unaries and reified fact types; { property, subject, inverse } for
// a binary written as a property), and its constraints where they go
// (schema.owl.placement = { entry key: 'owl' | 'shacl' }, both when absent).
// The OWL export (export/owl.js) and Generate ontology follow them; a plain
// schema keeps them but they are not used.
import { exportOwl } from './owl.js'

export const PLACEMENTS = [
  ['both', 'Both', 'An OWL axiom where OWL says it exactly, and a shape that checks it'],
  ['owl', 'OWL', 'The OWL axiom only: the shapes that check it are deactivated'],
  ['shacl', 'SHACL', 'The shape only: no OWL axiom'],
]

export const schemaOf = (state, schemaId) => (state.schemas ?? []).find(s => s.id === schemaId) ?? null

export function isOntologyBound(state, schemaId) {
  const s = schemaOf(state, schemaId)
  return !!s && (s.profile ?? 'orm2') === 'orm2' && !!s.owl?.bound
}

export function placementOf(state, schemaId, key) {
  const p = schemaOf(state, schemaId)?.owl?.placement ?? {}
  return p[key] ?? 'both'
}

// a name an IRI may end in
export const validLocalName = (v) => /^[A-Za-z_][\w.-]*$/.test(v) && !/\.$/.test(v)

// (stage 6b) an element whose namespace is an existing vocabulary is that
// vocabulary's term (elementNames' reused); others may be aligned with terms
// of other ontologies, el.owl.align (src/export/vocabularies.js)

// The names the export gives each element (its defaults when the element
// says none): { iriOf: id → prefixed IRI, info: fact id → how it is written }.
// Cached per state's elements and namespaces.
const cache = new WeakMap()
export function owlNames(state, schemaId) {
  const k = state.facts ?? []
  const hit = cache.get(k)
  const sig = [schemaId, state.objectTypes, state.namespaces, state.schemas, state.viewLanguage, state.baseLanguage]
  if (hit && hit.sig.every((x, i) => x === sig[i])) return hit.out
  let out
  try { out = exportOwl(state, { schemaId, namesOnly: true }) } catch { out = { iriOf: new Map(), info: new Map(), base: '' } }
  cache.set(k, { sig, out })
  return out
}

// The local name of a prefixed IRI (":Person" → "Person", "ex:Person" → "Person")
export const localOf = (iri) => (iri ?? '').replace(/^[^:]*:/, '')

// What the Inspector shows of an element: its kind of IRI, its name and the
// default, or null when the export writes it as nothing of its own.
export function elementNames(state, schemaId, el) {
  const { iriOf, info, reusedIris } = owlNames(state, schemaId)
  const out = (x) => ({ ...x, reused: !!reusedIris?.has(x.iri) })
  if (iriOf.has(el.id) && !info.get(el.id)) return out({ kind: 'class', iri: iriOf.get(el.id) })
  const fi = info.get(el.id)
  if (!fi) return iriOf.has(el.id) ? out({ kind: 'class', iri: iriOf.get(el.id) }) : null
  if (fi.mode === 'property') return out({ kind: 'property', iri: fi.p, subj: fi.subj, data: fi.data, inverse: fi.inverse ?? null })
  // a unary written as a boolean property (feature 5)
  if (fi.mode === 'flag') return out({ kind: 'property', iri: fi.p, data: true, flag: true })
  return out({ kind: fi.mode === 'unary' ? 'unaryClass' : 'factClass', iri: fi.cls, ...(fi.rho && { rho: fi.rho }) })
}
