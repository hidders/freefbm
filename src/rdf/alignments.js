// Checking alignments (stage 6c of docs/logic/owl-profile.tex, sec:ontomode,
// feature 2). An ontology-bound ORM2 schema says that some of its elements
// are aligned with terms of other ontologies (el.owl.align: equivalent to, a
// subclass or sub-property of, the inverse of an IRI; export/vocabularies.js).
// Once such an ontology is in the file as an RDF schema, the alignments are
// views (mapping/views.js) from the RDF schema Generate ontology made of the
// ORM2 schema (its own terms, identified by IRI) into that ontology's RDF
// schema: a class of the ontology holds the nodes of the classes aligned
// with it or with one of its subclasses, a property the pairs of the
// properties aligned with it (reversed for an inverse). Under the closed
// reading this is what the schema's graphs say in the ontology's terms, and
// the contract check of the view (mapping/contract.js) says which of the
// ontology's axioms and shapes the schema's constraints guarantee. An
// equivalence also holds the other way, so the equivalences give a second
// view, from the ontology into the schema.
//
// What views cannot say, since a property's facts take their subjects and
// objects from its players' instances, is checked here: the players of an
// aligned property must reach the players of the term it is aligned with
// (typingIssues).

import { uid } from '../store/storeHelpers.js'
import { SUBJECT, refVarId } from '../logic/derivationRule.js'
import { exportOwl } from '../export/owl.js'
import { alignmentsOf, expandTerm } from '../export/vocabularies.js'

const isRdf = (s) => s?.profile === 'rdf'

// A class's or property's name: its own, else the local part of its IRI
export function termName(state, id) {
  const x = (state.objectTypes ?? []).find(o => o.id === id) ?? (state.facts ?? []).find(f => f.id === id)
  if (!x) return id
  if (x.name) return x.name
  const m = /[^#/]*$/.exec(x.iri ?? '')
  return m?.[0] || x.id
}

// The RDF schema Generate ontology made of an ORM2 schema: the target of a
// mapping from it that reads it materialised, the latest one.
export function generatedRdfOf(state, ormSchemaId) {
  const maps = (state.mappings ?? []).filter(m => m.sourceSchemaId === ormSchemaId && (m.materialised ?? []).includes(ormSchemaId)
    && isRdf((state.schemas ?? []).find(s => s.id === m.targetSchemaId)))
  return maps.at(-1)?.targetSchemaId ?? null
}

// The alignments of an ORM2 schema's elements, with the IRI of each element
// as the export writes it and the full IRI of the term aligned with:
// [{ el, kind: 'class'|'object'|'data', iri, rel, term, full }]
export function alignmentsOfSchema(state, ormSchemaId) {
  const names = exportOwl(state, { schemaId: ormSchemaId, namesOnly: true })
  const full = (i) => i?.startsWith(':') ? names.base + i.slice(1) : expandIriWith(i, names.prefixIri)
  const out = []
  const inSchema = (x) => x.schemaId === ormSchemaId
  for (const el of [...(state.objectTypes ?? []).filter(inSchema), ...(state.facts ?? []).filter(inSchema)]) {
    const list = alignmentsOf(el)
    if (!list.length) continue
    const fi = names.info.get(el.id)
    const kind = fi?.mode === 'property' ? (fi.data ? 'data' : 'object') : 'class'
    const iri = full(fi?.mode === 'property' ? fi.p : fi?.cls ?? names.iriOf.get(el.id))
    for (const a of list) out.push({ el, kind, iri, rel: a.rel, term: a.iri, full: expandTerm(a.iri, state.namespaces ?? []) })
  }
  return out
}
function expandIriWith(i, prefixIri) {
  const m = /^([A-Za-z][\w-]*):(.*)$/.exec(i ?? '')
  return m && prefixIri?.has(m[1]) ? prefixIri.get(m[1]) + m[2] : i
}

// An element of an RDF schema by its IRI
const byIri = (state, schemaId, iri, kind) => (kind === 'class' ? state.objectTypes ?? [] : state.facts ?? [])
  .find(x => x.schemaId === schemaId && x.iri === iri && (kind !== 'class' || x.kind === 'entity')) ?? null

// The root of an RDF schema (Resource) and its supertypes map
function hierarchy(state, schemaId) {
  const sup = new Map()
  for (const s of state.subtypes ?? []) if (s.schemaId === schemaId) sup.set(s.subId, [...(sup.get(s.subId) ?? []), s.superId])
  const root = (state.objectTypes ?? []).find(o => o.schemaId === schemaId && o.kind === 'entity' && !sup.has(o.id))
  const above = (id) => { const seen = new Set([id]); const todo = [id]; while (todo.length) for (const x of sup.get(todo.pop()) ?? []) if (!seen.has(x)) { seen.add(x); todo.push(x) } return seen }
  return { sup, root: root?.id ?? null, above }
}

// The view from schema `from` into schema `to` that classPairs ([fromClass,
// toClass]) and propPairs ([fromFact, toFact, inverse]) give.
export function buildAlignmentView(state, { from, to, name, classPairs, propPairs, alignment }) {
  const H = hierarchy(state, to), F = hierarchy(state, from)
  let n = 0
  const v = (typeId) => ({ id: `al${++n}`, typeId })
  const ex = (x, body) => ({ t: 'exists', v: x, body })
  const and = (...args) => ({ t: 'and', args })
  const or = (args) => args.length === 1 ? args[0] : { t: 'or', args }
  const eq = (a, b) => ({ t: 'vcmp', op: '≈', left: { t: 'var', id: a }, right: { t: 'var', id: b } })
  const factOf = (id) => (state.facts ?? []).find(f => f.id === id)
  const fact = (f, a, b) => ({ t: 'fact', factId: f.id, args: [a, b] })

  // the source classes each target class holds: those aligned with it or
  // with a subclass of it
  const sources = new Map()
  for (const [c, d] of classPairs) for (const e of H.above(d)) { if (!sources.has(e)) sources.set(e, new Set()); sources.get(e).add(c) }
  // the nodes a property alignment brings: its subjects, and objects of an
  // object property
  const ends = []
  for (const [p, q, inverse] of propPairs) {
    const fp = factOf(p), fq = factOf(q)
    if (!fp || !fq) continue
    const dataP = (state.objectTypes ?? []).find(o => o.id === fp.roles[1].objectTypeId)?.kind === 'value'
    ends.push({ fp, side: 0 })
    if (!dataP) ends.push({ fp, side: 1 })
    void inverse
  }
  const rules = []
  const ruleName = (id) => termName(state, id)
  // the root: every node the classes and properties bring
  if (H.root && (sources.size || ends.length)) {
    const parts = []
    for (const c of sources.get(H.root) ?? new Set()) { const a = v(c); parts.push(ex(a, eq(a.id, refVarId(0)))) }
    for (const { fp, side } of ends) {
      const a = v(fp.roles[side].objectTypeId), b = v(fp.roles[1 - side].objectTypeId)
      parts.push(ex(a, ex(b, and(side ? fact(fp, b.id, a.id) : fact(fp, a.id, b.id), eq(a.id, refVarId(0))))))
    }
    if (parts.length) rules.push({ id: uid(), name: ruleName(H.root), head: { typeId: H.root }, rule: or(parts) })
  }
  // each class with sources (below the root): its nodes
  for (const [d, cs] of sources) {
    if (d === H.root) continue
    const parts = [...cs].map(c => { const a = v(c); return ex(a, eq(a.id, SUBJECT)) })
    rules.push({ id: uid(), name: ruleName(d), head: { typeId: d }, rule: or(parts) })
  }
  // each property: the pairs of those aligned with it
  const byTarget = new Map()
  for (const [p, q, inverse] of propPairs) { if (!byTarget.has(q)) byTarget.set(q, []); byTarget.get(q).push([p, inverse]) }
  for (const [q, ps] of byTarget) {
    const fq = factOf(q)
    if (!fq) continue
    const s = `role:${fq.roles[0].id}`, o = `role:${fq.roles[1].id}`
    const parts = ps.map(([p, inverse]) => {
      const fp = factOf(p)
      const x = v(fp.roles[0].objectTypeId), y = v(fp.roles[1].objectTypeId)
      return ex(x, ex(y, and(fact(fp, x.id, y.id), ...(inverse ? [eq(y.id, s), eq(x.id, o)] : [eq(x.id, s), eq(y.id, o)]))))
    })
    rules.push({ id: uid(), name: ruleName(q), head: { factId: q }, rule: { body: or(parts), extraVars: [], terms: {} } })
  }
  return {
    id: uid(), name, sourceSchemaId: from, targetSchemaId: to, rules,
    alignment: { ...alignment, issues: typingIssues(state, { from, to, classPairs, propPairs, H, F, direction: alignment?.direction }) },
  }
}

// The players of each aligned property must reach those of the term it is
// aligned with: a subject (object) player P of p is fine for a player Q of q
// when P or a class above it is aligned with Q or a class below Q.
function typingIssues(state, { from, to, classPairs, propPairs, H, F, direction }) {
  const out = []
  const nameOf = (id) => termName(state, id)
  const factOf = (id) => (state.facts ?? []).find(f => f.id === id)
  const kind = (id) => (state.objectTypes ?? []).find(o => o.id === id)?.kind
  // the target classes each source class is in, through the alignments
  const inTarget = (c) => {
    const out = new Set([H.root])
    for (const up of F.above(c)) for (const [a, d] of classPairs) if (a === up) for (const e of H.above(d)) out.add(e)
    return out
  }
  for (const [p, q, inverse] of propPairs) {
    const fp = factOf(p), fq = factOf(q)
    if (!fp || !fq) continue
    for (const side of [0, 1]) {
      const P = fp.roles[inverse ? 1 - side : side].objectTypeId, Q = fq.roles[side].objectTypeId
      if (kind(Q) !== 'entity' || Q === H.root) continue
      if (kind(P) !== 'entity') continue
      if (inTarget(P).has(Q)) continue
      const pRole = (inverse ? 1 - side : side) ? 'objects' : 'subjects', qRole = side ? 'objects' : 'subjects'
      out.push(`${nameOf(p)} ${inverse ? 'is the inverse of' : 'is in'} ${nameOf(q)}: the ${pRole} of ${nameOf(p)} are in ${nameOf(P)} and the ${qRole} of ${nameOf(q)} in ${nameOf(Q)}, but no alignment puts ${nameOf(P)} below ${nameOf(Q)}${direction === 'back' ? '.' : ` (align ${nameOf(P)} with ${nameOf(Q)} or a subclass of it).`}`)
    }
  }
  void from; void to
  return out
}

// The views that check an ORM2 schema's alignments: per RDF schema in the
// file that holds terms aligned with, one from the schema's generated RDF
// schema into it, and one back for the equivalences. Returns { views,
// unknown: [alignment] (terms no RDF schema of the file has), notes }.
export function alignmentViews(state, ormSchemaId, rdfSchemaId = generatedRdfOf(state, ormSchemaId)) {
  const all = alignmentsOfSchema(state, ormSchemaId)
  const notes = [], unknown = []
  if (!rdfSchemaId) return { views: [], unknown: [], notes: ['The schema has no generated RDF schema: Schema › Generate ontology makes one.'], alignments: all }
  const others = (state.schemas ?? []).filter(s => isRdf(s) && s.id !== rdfSchemaId)
  const groups = new Map()   // target schema id → { classPairs, propPairs, back }
  const ormName = (state.schemas ?? []).find(s => s.id === ormSchemaId)?.name ?? 'Schema'
  for (const a of all) {
    const own = byIri(state, rdfSchemaId, a.iri, a.kind === 'class' ? 'class' : 'property')
    if (!own) { notes.push(`${a.el.name ?? a.el.id}: not in the generated RDF schema (generate the ontology again).`); continue }
    const at = others.map(s => [s, byIri(state, s.id, a.full, a.kind === 'class' ? 'class' : 'property')]).find(([, x]) => x)
    if (!a.full || !at) { unknown.push(a); continue }
    const [s, term] = at
    if (!groups.has(s.id)) groups.set(s.id, { classPairs: [], propPairs: [], backClasses: [], backProps: [], schema: s })
    const g = groups.get(s.id)
    if (a.kind === 'class') {
      g.classPairs.push([own.id, term.id])
      if (a.rel === 'equivalent') g.backClasses.push([term.id, own.id])
    } else {
      g.propPairs.push([own.id, term.id, a.rel === 'inverse'])
      if (a.rel !== 'sub') g.backProps.push([term.id, own.id, a.rel === 'inverse'])
    }
  }
  const views = []
  for (const [sid, g] of groups) {
    const rdfName = (state.schemas ?? []).find(s => s.id === rdfSchemaId)?.name ?? 'RDF'
    views.push(buildAlignmentView(state, { from: rdfSchemaId, to: sid, name: `Alignments of ${ormName} with ${g.schema.name}`,
      classPairs: g.classPairs, propPairs: g.propPairs, alignment: { ormSchemaId, direction: 'to' } }))
    if (g.backClasses.length || g.backProps.length) views.push(buildAlignmentView(state, { from: sid, to: rdfSchemaId,
      name: `Equivalences of ${g.schema.name} with ${rdfName}`, classPairs: g.backClasses, propPairs: g.backProps, alignment: { ormSchemaId, direction: 'back' } }))
  }
  return { views, unknown, notes, alignments: all }
}
