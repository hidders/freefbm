// Node IRIs in runs of a mapping into an RDF schema (stage 6e of
// docs/logic/owl-profile.tex). The rules Generate ontology and Derive write
// from FreeFBM's own files (exportRules in deriveAnnotated.js) mark the node
// an entity type's rule builds (rule.node = { v, typeId, ys }: the RDF
// variable, the ORM2 type, the frontier values of its identifier in the
// order a cell flattens them). A run into the RDF schema then names that
// node as the OWL export names it (nodeIri in export/owlData.js: the root
// type's IRI template, else <data namespace><Class>_<values>), so its
// population holds the IRIs of the data graph instead of invented ⟨…⟩ ones.
import { exportOwl } from '../export/owl.js'
import { nodeIri } from '../export/owlData.js'
import { baseOf } from './deriveAnnotated.js'

const baseCache = new WeakMap()   // ffbmSource → base IRI
const baseOfSource = (src) => {
  if (!src) return null
  if (!baseCache.has(src)) { let b = null; try { b = baseOf(src) } catch { b = null } baseCache.set(src, b) }
  return baseCache.get(src)
}

// (typeId, values) → IRI, or null when nothing names the type's nodes from
// values (a subtype with an identifier of its own). Null when the run does
// not go from an ORM2 schema into an RDF schema, or no rule marks a node.
export function nodeMinter(state, mapping, toSchemaId) {
  if (!(mapping.rules ?? []).some(r => r.node)) return null
  const schemas = state.schemas ?? []
  const to = schemas.find(s => s.id === toSchemaId)
  const fromId = mapping.sourceSchemaId === toSchemaId ? mapping.targetSchemaId : mapping.sourceSchemaId
  const from = schemas.find(s => s.id === fromId)
  if (to?.profile !== 'rdf' || (from?.profile ?? 'orm2') !== 'orm2') return null
  const base = baseOfSource(to.ffbmSource)
  let ns
  try { ns = exportOwl(state, { schemaId: fromId, name: from.name, ...(base && { base }), namesOnly: true }) } catch { return null }
  const links = (state.subtypes ?? []).filter(s => s.schemaId === fromId)
  const memo = new Map()
  const rootOf = (typeId) => {
    if (memo.has(typeId)) return memo.get(typeId)
    let t = typeId, root = null
    for (const seen = new Set(); !seen.has(t); seen.add(t)) {
      const up = links.filter(l => l.subId === t)
      if (!up.length) { root = t; break }
      if (up.some(l => l.inheritsPreferredIdentifier === false)) break
      t = up[0].superId
    }
    memo.set(typeId, root)
    return root
  }
  return (typeId, values) => {
    const root = rootOf(typeId)
    const cls = root && (ns.iriOf.get(root) ?? ns.info.get(root)?.cls)
    // a labelled null (⊥n, constraint accounting's populations) is no value
    // to name a node by: the run invents the node as before
    if (!cls || values.some(v => v == null || typeof v === 'object' || String(v).startsWith('⊥'))) return null
    return nodeIri(ns.templates.get(root) ?? null, ns.dataNs, cls, values)
  }
}
