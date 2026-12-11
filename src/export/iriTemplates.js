// IRI templates and the data namespace of ontology-bound schemas (feature 3
// of docs/logic/owl-profile.tex, sec:ontomode). The data graph names each
// object by a node: by default <data namespace><Class>_<values>, the values
// of its identifier percent-encoded and joined by full stops. A type that
// names nodes (a root entity type or objectified fact type, or a reified
// fact type) may give a template of its own, el.owl.iriTemplate, such as
// "https://example.org/room/{Building}/{RoomNr}" or "room/{1}-{2}": {i} is
// the i-th value of the identifier (numbered from 1, in the order the
// identifier's parts give them, a composite part's values in its own
// order), {Name} the value of the value type Name when only one value has
// it. A template that is not an absolute IRI is read below the data
// namespace (schema.owl.dataNs, else <base>/data#). Values are encoded as
// SPARQL's ENCODE_FOR_URI does, so the .derive.rq queries mint the same
// IRIs. Reading a graph back does not look at IRIs (instances are read from
// their identifying facts), so a template changes the names only.

// percent-encoding as SPARQL's ENCODE_FOR_URI (all but A–Z a–z 0–9 - . _ ~)
export const encodeForUri = (v) => encodeURIComponent(String(v))
  .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

export const isAbsoluteIri = (t) => /^[A-Za-z][A-Za-z0-9+.-]*:/.test(t)

export const defaultDataNs = (base) => `${String(base).replace(/[#/]$/, '')}/data#`

// The names of a type's identifier values, in the order the data graph's
// cells flatten them: [{ name, typeId }]. ctx: { identification, allFacts,
// otById, objectified }. Null when the type is not identified by values.
export function identifierLeaves(typeId, ctx, seen = new Set()) {
  if (seen.has(typeId)) return null
  seen.add(typeId)
  const { identification, allFacts, otById } = ctx
  const factById = (id) => allFacts.find(f => f.id === id)
  const leavesOfPlayer = (pid) => {
    const vt = otById.get(pid)
    if (vt?.kind === 'value') return [{ name: vt.name, typeId: pid }]
    return identifierLeaves(pid, ctx, new Set(seen))
  }
  const scheme = identification.find(x => x.typeId === typeId)
  const out = []
  if (scheme) {
    for (const p of scheme.parts) {
      const f = factById(p.factId)
      for (const r of p.roles) {
        const l = f ? leavesOfPlayer(f.roles[r].objectTypeId) : null
        if (!l) return null
        out.push(...l)
      }
    }
    return out
  }
  // an objectified fact type without an identifier of its own, or a reified
  // fact type: its tuple
  const f = factById(typeId)
  if (!f) return null
  for (const r of f.roles) {
    const l = leavesOfPlayer(r.objectTypeId)
    if (!l) return null
    out.push(...l)
  }
  return out
}

// A template read against the identifier's values: { pieces, error, warning }.
// pieces: [{ lit } | { slot }], slot an index into the leaves.
export function parseTemplate(text, leaves) {
  const t = String(text ?? '').trim()
  if (!t) return { pieces: null, error: null }
  if (/[\s<>"]/.test(t)) return { pieces: null, error: 'An IRI has no spaces, <, > or ".' }
  const pieces = []
  const used = new Set()
  let at = 0
  const re = /\{([^{}]*)\}/g
  let m
  while ((m = re.exec(t))) {
    if (m.index > at) pieces.push({ lit: t.slice(at, m.index) })
    at = m.index + m[0].length
    const name = m[1].trim()
    let slot = -1
    if (/^\d+$/.test(name)) {
      slot = Number(name) - 1
      if (slot < 0 || slot >= leaves.length) return { pieces: null, error: `{${name}}: the identifier has ${leaves.length} value${leaves.length === 1 ? '' : 's'}.` }
    } else {
      const ix = leaves.map((l, i) => l.name === name ? i : -1).filter(i => i >= 0)
      if (!ix.length) return { pieces: null, error: `{${name}}: no value of the identifier is a ${name}; use ${leaves.map((l, i) => `{${i + 1}}`).join(', ')} or ${[...new Set(leaves.map(l => `{${l.name}}`))].join(', ')}.` }
      if (ix.length > 1) return { pieces: null, error: `{${name}}: ${ix.length} values of the identifier are a ${name}; say which by number (${ix.map(i => `{${i + 1}}`).join(', ')}).` }
      slot = ix[0]
    }
    used.add(slot)
    pieces.push({ slot })
  }
  if (at < t.length) pieces.push({ lit: t.slice(at) })
  if (/[{}]/.test(pieces.filter(p => p.lit != null).map(p => p.lit).join(''))) return { pieces: null, error: 'A { without its } (or the other way round).' }
  if (!used.size) return { pieces: null, error: 'The template names no value of the identifier, so every instance would get the same IRI.' }
  const missing = leaves.map((l, i) => used.has(i) ? null : `{${i + 1}} (${l.name})`).filter(Boolean)
  return { pieces, error: null, warning: missing.length ? `Not every value of the identifier is in the template (${missing.join(', ')}): two instances may get the same IRI.` : null }
}

// The IRI a template gives (values in the leaves' order), absolute.
export function expandTemplate(pieces, values, dataNs) {
  const s = pieces.map(p => p.lit != null ? p.lit : encodeForUri(values[p.slot])).join('')
  return isAbsoluteIri(s) ? s : dataNs + s
}

// The template's SPARQL: CONCAT of its literal parts and ENCODE_FOR_URI of
// the variables (vars[i] the SPARQL term of the i-th value).
export function templateSparql(pieces, vars, dataNs) {
  const lit = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  const absolute = pieces[0]?.lit != null && isAbsoluteIri(pieces[0].lit)
  const args = [...(absolute ? [] : [lit(dataNs)]), ...pieces.map(p => p.lit != null ? lit(p.lit) : `ENCODE_FOR_URI(STR(${vars[p.slot]}))`)]
  return `IRI(CONCAT(${args.join(', ')}))`
}

// The types of a schema that name data nodes and may have a template: root
// entity types and objectified fact types (subtypes are named by their root's
// node), and fact types written as reified classes.
export function namesNodes(el, { allSubtypes, info }) {
  if (allSubtypes.some(s => s.subId === el.id)) return false
  if (el.kind === 'entity') return true
  const fi = info?.get(el.id)
  return !!el.roles && (el.objectified || fi?.mode === 'reified')
}

// The templates an ontology-bound schema gives: typeId → { text, pieces,
// leaves }, and problems [{ id, text }].
export function templatesOf(ctx, elements) {
  const out = new Map(), problems = []
  for (const el of elements) {
    const text = el.owl?.iriTemplate
    if (!text) continue
    if (!namesNodes(el, ctx)) { problems.push({ id: el.id, text: 'Only a type without supertypes names data nodes; its subtypes are named by its nodes.' }); continue }
    const leaves = identifierLeaves(el.id, ctx)
    if (!leaves) { problems.push({ id: el.id, text: 'The type is not identified by values, so a template cannot name its nodes.' }); continue }
    const r = parseTemplate(text, leaves)
    if (r.error) { problems.push({ id: el.id, text: r.error }); continue }
    out.set(el.id, { text: String(text).trim(), pieces: r.pieces, leaves })
  }
  return { templates: out, problems }
}

// The ontology header of an ontology-bound schema (feature 7):
// schema.owl.header = { versionIri, versionInfo, title, description,
// creators: [], licence, imports: [] }, written on the ontology node as
// owl:versionIRI, owl:versionInfo, dcterms:title, dcterms:description,
// dcterms:creator, dcterms:license and owl:imports.
export const HEADER_FIELDS = [
  ['title', 'Title', 'dcterms:title', 'text'],
  ['description', 'Description', 'dcterms:description', 'text'],
  ['versionIri', 'Version IRI', 'owl:versionIRI', 'iri'],
  ['versionInfo', 'Version', 'owl:versionInfo', 'text'],
  ['creators', 'Creators', 'dcterms:creator', 'list'],
  ['licence', 'Licence', 'dcterms:license', 'iriOrText'],
  ['imports', 'Imports', 'owl:imports', 'iris'],
]

export function headerProblems(header) {
  const out = []
  if (!header) return out
  if (header.versionIri && !isAbsoluteIri(header.versionIri)) out.push('The version IRI is not an absolute IRI.')
  for (const i of header.imports ?? []) if (!isAbsoluteIri(i)) out.push(`The import ${i} is not an absolute IRI.`)
  return out
}
