// Derive ORM2 schema from FreeFBM's own files (stage 4b of
// docs/logic/owl-profile.tex, sec:derive): an RDF schema imported from an
// ontology and shapes that FreeFBM wrote keeps their text (ffbmSource on the
// schema record, encodingG.js), and Derive's defaults are then what the
// ffbm: annotations say. The ORM2 schema is the one the annotations
// describe, read by the OWL import's own reader (import/owl.js, exact on
// FreeFBM's files: names, readings, identifiers, unaries, reified and
// objectified fact types, derivation rules, graphical constraints), and the
// mapping from the RDF schema to it follows the export's naming read
// backwards (exportOwl's graphContext: which class, property or role
// properties each element is written as): per entity type and per fact type
// that identifies nothing, the element's own pattern on the ORM2 side (as a
// same-model mapping writes it, fold.js ownPattern) and its encoding on the
// RDF side.
//
// deriveAnnotated(state, rdfSchemaId, { schemaId, name, mappingName }) gives
// { objectTypes, facts, subtypes, constraints, namespaces, groups,
// propertyDefinitions, diagram, mapping, log, stats }, or null when the RDF
// schema keeps no FreeFBM source.

import { importOwl, parseRdf } from '../import/owl.js'
import { exportOwl } from '../export/owl.js'
import { readPopulationGraph } from '../export/owlData.js'
import { normaliseFacts, normaliseConstraints } from '../store/normalise.js'
import { cloneSchema } from '../mapping/refactor.js'
import { sideContext, mkMapping, readingName } from '../mapping/mapping.js'
import { ownPattern, elsOf, sideToTree, keyLeaves, schemeParts, snake } from '../mapping/fold.js'
import { uid, mkDiagram, mkOcc } from '../store/storeHelpers.js'

const TMP = '__ffbm_derive__'
const fully = (x) => x.derivation === 'derived'

// The FreeFBM source an RDF schema keeps, or null.
export const annotatedSourceOf = (state, rdfSchemaId) => state.schemas?.find(s => s.id === rdfSchemaId)?.ffbmSource ?? null

// The base IRI the files were written with: their default prefix, else the
// ontology's IRI with #.
export function baseOf(src) {
  const ont = parseRdf(src.ontology)
  const ontIri = ont.quads.find(q => q.predicate.value.endsWith('#type') && q.object.value === 'http://www.w3.org/2002/07/owl#Ontology')?.subject.value
  return ont.prefixes[''] ?? (ontIri ? `${ontIri}#` : null)
}

// The sample population of the derived schema, read from the data graph the
// files came with as the OWL import reads it (owlData.js): exactly the
// population exported, where running the mapping would give the RDF schema's
// population, closed under the Horn part of the axioms. Null without a data
// graph. { populations, factPopulations, subtypeMappings, nestedEntityMappings }
export function annotatedPopulation(state, rdfSchemaId, schemaId, name) {
  const src = annotatedSourceOf(state, rdfSchemaId)
  if (!src?.data) return null
  const base = baseOf(src)
  const { graphContext } = exportOwl(state, { schemaId, name, ...(base && { base }) })
  return readPopulationGraph(graphContext, parseRdf(src.data).quads)
}

export function deriveAnnotated(state, rdfSchemaId, { schemaId, name = 'Schema', mappingName = null } = {}) {
  const src = annotatedSourceOf(state, rdfSchemaId)
  if (!src?.ontology) return null
  const log = []
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })

  // ── the ORM2 schema the annotations describe ─────────────────────────────
  const { data } = importOwl({ ontology: src.ontology, shapes: src.shapes ?? null })
  const S = data?.schema
  if (!S?.objectTypes) return null
  const base = baseOf(src)

  // namespaces: the ones the annotations describe, as they were (prefix,
  // label, colour, IRI, description), apart from the RDF schema's own
  const takenNs = new Set((state.namespaces ?? []).map(n => n.id))
  const nsMap = new Map(), newNamespaces = []
  for (const n of S.namespaces ?? []) {
    const id = takenNs.has(n.id) ? `ns_${uid()}` : n.id
    nsMap.set(n.id, id)
    newNamespaces.push({ ...n, id })
  }
  const ownDefault = S.schemas?.[0]?.namespaceId
  const rdfSchema = state.schemas.find(s => s.id === rdfSchemaId)
  // no default of its own: the schema gets a fresh one, as a new schema does
  // (the RDF schema's carries the base IRI, which the export would then write)
  const defaultNs = (ownDefault && nsMap.get(ownDefault)) ?? null
  const withNs = (x) => {
    if (!x.namespaceId) return x
    const id = nsMap.get(x.namespaceId)
    if (!id || id === defaultNs) { const { namespaceId: _n, ...rest } = x; return rest }
    return { ...x, namespaceId: id }
  }
  const tag = (x) => withNs({ ...x, schemaId: TMP })
  // an ontology-bound schema's settings (stage 6a): the entry keys of its
  // placement start with the id of their fact type or constraint
  const owlOf = (idMap) => {
    const o = S.schemas?.[0]?.owl
    if (!o) return null
    if (!o.placement) return { ...o }
    const placement = {}
    for (const [k, v] of Object.entries(o.placement)) {
      const [head, ...rest] = k.split(':')
      placement[[idMap.get(head) ?? head, ...rest].join(':')] = v
    }
    return { ...o, placement }
  }
  const tmpSchema = { id: TMP, name, profile: 'orm2', ...(defaultNs && { namespaceId: defaultNs }), ...(S.schemas?.[0]?.owl && { owl: owlOf(new Map()) }) }
  const tmp = {
    ...state,
    schemas: [...state.schemas, tmpSchema],
    objectTypes: [...state.objectTypes, ...S.objectTypes.map(tag)],
    facts: [...state.facts, ...normaliseFacts(S.factTypes).map(tag)],
    subtypes: [...state.subtypes, ...(S.subtypes ?? []).map(tag)],
    constraints: [...state.constraints, ...normaliseConstraints(S.externalConstraints).map(tag)],
    diagrams: state.diagrams ?? [],
  }
  // the file's own ids when none is taken (a file opened again), else fresh ones
  const taken = new Set()
  for (const x of [...state.objectTypes, ...state.facts, ...state.subtypes, ...state.constraints]) {
    taken.add(x.id)
    for (const r of x.roles ?? []) taken.add(r.id)
    for (const u of x.uniqueness ?? []) if (u?.id) taken.add(u.id)
  }
  const own = [...tmp.objectTypes, ...tmp.facts, ...tmp.subtypes, ...tmp.constraints].filter(x => x.schemaId === TMP)
  const clashing = own.filter(x => taken.has(x.id) || (x.roles ?? []).some(r => taken.has(r.id)) || (x.uniqueness ?? []).some(u => u?.id && taken.has(u.id)))
  const clash = own.some(x => taken.has(x.id) || (x.roles ?? []).some(r => taken.has(r.id)) || (x.uniqueness ?? []).some(u => u?.id && taken.has(u.id)))
  const clone = clash
    ? cloneSchema(tmp, TMP, name)
    : { schema: { id: TMP }, idMap: new Map(), objectTypes: tmp.objectTypes.filter(x => x.schemaId === TMP), facts: tmp.facts.filter(x => x.schemaId === TMP),
      subtypes: tmp.subtypes.filter(x => x.schemaId === TMP), constraints: tmp.constraints.filter(x => x.schemaId === TMP) }
  const into = (x) => (x.schemaId === clone.schema.id ? { ...x, schemaId } : x)
  const objectTypes = clone.objectTypes.map(into), facts = clone.facts.map(into)
  const subtypes = clone.subtypes.map(into), constraints = clone.constraints.map(into)
  const remapIds = (list, f) => (list ?? []).map(f)
  const groups = remapIds(S.groups, g => ({ ...g, id: `group_${uid()}`, schemaId, members: (g.members ?? []).map(m => clone.idMap.get(m) ?? m) }))
  const propertyDefinitions = remapIds(S.propertyDefinitions, p => ({ ...p, schemaId }))
  const schemaRecord = { id: schemaId, name, profile: 'orm2', ...(defaultNs && { namespaceId: defaultNs }), ...(S.schemas?.[0]?.owl && { owl: owlOf(clone.idMap) }) }
  const st = {
    ...state,
    schemas: [...state.schemas, schemaRecord],
    namespaces: [...(state.namespaces ?? []), ...newNamespaces],
    objectTypes: [...state.objectTypes, ...objectTypes], facts: [...state.facts, ...facts],
    subtypes: [...state.subtypes, ...subtypes], constraints: [...state.constraints, ...constraints],
  }

  const { rules, skipped } = exportRules(st, schemaId, rdfSchemaId, { name, base })
  // derived elements are written as stored: the mapping reads them so
  const mapping = { ...mkMapping(mappingName ?? 'Mapping', rdfSchemaId, schemaId), rules, materialised: [schemaId] }

  // ── one diagram of everything (the store lays it out) ────────────────────
  const diagram = mkDiagram('Main', schemaId)
  let i = 0
  const occOf = new Map()
  for (const el of [...objectTypes, ...facts.filter(f => !f._implicit)]) {
    const o = mkOcc(el.id, 120 + (i % 8) * 220, 100 + Math.floor(i / 8) * 140)
    i++
    diagram.occurrences.push(o)
    occOf.set(el.id, o)
  }
  const drawn = subtypes.filter(s => occOf.has(s.subId) && occOf.has(s.superId))
  diagram.subtypeOccurrences = drawn.map(s => s.id)
  diagram.subtypeEndpointOccs = Object.fromEntries(drawn.map(s => [s.id, [{ subOccId: occOf.get(s.subId).id, superOccId: occOf.get(s.superId).id }]]))
  diagram.constraintOccurrences = constraints.map(c => ({ id: `cocc_${uid()}`, schemaConstraintId: c.id, x: 0, y: 0, roleOccurrenceRefs: {}, queryOccurrenceRefs: {} }))

  note(`Read as FreeFBM wrote it: ${rdfSchema?.name ?? 'the RDF schema'} came from FreeFBM's own files, so the ORM2 schema is the one their ffbm: annotations describe.`)
  if (skipped.length) warn(`No mapping rule for ${skipped.length} element${skipped.length === 1 ? '' : 's'}: ${skipped.slice(0, 8).join('; ')}${skipped.length > 8 ? '; …' : ''}`)
  const stats = {
    entityTypes: objectTypes.filter(o => o.kind === 'entity').length, valueTypes: objectTypes.filter(o => o.kind === 'value').length,
    factTypes: facts.filter(f => !f._implicit).length, subtypes: subtypes.length, constraints: constraints.length,
    rules: rules.length, keys: 0, annotated: true,
    derived: [...objectTypes, ...facts].filter(fully).length,
    semiDerived: [...objectTypes, ...facts].filter(x => x.derivation === 'semiDerived').length,
  }
  return { namespaceId: defaultNs, ...(schemaRecord.owl && { schemaOwl: schemaRecord.owl }), objectTypes, facts, subtypes, constraints, namespaces: newNamespaces, groups, propertyDefinitions, diagram, mapping, log, stats }
}

// The rules between an ORM2 schema and the RDF schema its export reads as
// (the export's naming read backwards: exportOwl's graphContext), per entity
// type and per fact type that identifies nothing: source the element's
// encoding over the RDF schema's classes and properties, target its own
// pattern (as a same-model mapping writes it). Derive uses them as they are
// (RDF → ORM2), Generate ontology the other way round (generateOntology.js).
// { rules, skipped }
export function exportRules(st, schemaId, rdfSchemaId, { name, base = null } = {}) {
  // ── how the export writes each element ───────────────────────────────────
  const gc = exportOwl(st, { schemaId, name, ...(base && { base }) }).graphContext
  const full = (t) => (t ? gc.expandIri(t) ?? t : null)
  const rdfOts = st.objectTypes.filter(o => o.schemaId === rdfSchemaId)
  const rdfFacts = st.facts.filter(f => f.schemaId === rdfSchemaId)
  const classByIri = new Map(rdfOts.filter(o => o.iri).map(o => [o.iri, o]))
  const propByIri = new Map(rdfFacts.filter(f => f.iri).map(f => [f.iri, f]))
  class Missing extends Error {}
  const cls = (t) => { const c = classByIri.get(full(t)); if (!c) throw new Missing(`no class ${full(t)}`); return c.id }
  const prop = (t) => { const p = propByIri.get(full(t)); if (!p) throw new Missing(`no property ${full(t)}`); return p }
  const classOfType = (typeId) => cls(gc.iriOf.get(typeId))

  // a pattern of the ORM2 schema written over the RDF schema
  // (inverse: a fact type whose atoms are written with its inverse property)
  const encode = (side, ormCtx, inverse = null) => {
    let n = 0
    const vmap = new Map(), types = new Map(), vars = [], atoms = []
    const reified = []   // the nodes of reified fact types: { v, factId }
    const rv = (id) => { if (!vmap.has(id)) vmap.set(id, `r${++n}`); return vmap.get(id) }
    const setType = (v, t) => { if (t && !types.has(v)) types.set(v, t) }
    for (const v of side.vars) {
      const t = ormCtx.otById.get(v.typeId)
      if (t?.kind !== 'value') setType(rv(v.id), classOfType(v.typeId))
      else rv(v.id)
    }
    const fresh = (typeId) => { const v = `r${++n}`; types.set(v, typeId); return v }
    const factAtom = (f, args) => {
      atoms.push({ t: 'fact', factId: f.id, args })
      args.forEach((a, i) => setType(a, f.roles[i].objectTypeId))
    }
    for (const a of side.atoms) {
      if (a.t === 'fact') {
        const link = /^(.+)_il_(\d+)$/.exec(a.factId)
        if (link) {
          const fi = gc.info.get(link[1])
          if (fi?.mode !== 'reified') throw new Missing(`no role property for ${a.factId}`)
          factAtom(prop(fi.rho[Number(link[2])]), [rv(a.args[0]), rv(a.args[1])])
          continue
        }
        const fi = gc.info.get(a.factId)
        if (!fi) throw new Missing(`fact type ${a.factId} is not written`)
        if (fi.mode === 'property' && inverse === a.factId && fi.inverse) factAtom(prop(fi.inverse), [rv(a.args[fi.obj]), rv(a.args[fi.subj])])
        else if (fi.mode === 'property') factAtom(prop(fi.p), [rv(a.args[fi.subj]), rv(a.args[fi.obj])])
        else if (fi.mode === 'unary') atoms.push({ t: 'type', typeId: cls(fi.cls), arg: rv(a.args[0]) })
        else if (fi.mode === 'flag') {
          // a unary written as a boolean property (feature 5): x p true
          const pp = prop(fi.p), b = fresh(pp.roles[1].objectTypeId)
          factAtom(pp, [rv(a.args[0]), b])
          atoms.push({ t: 'const', v: b, text: 'true' })
        }
        else {
          const r = fresh(cls(fi.cls))
          reified.push({ v: r, factId: a.factId })
          fi.rho.forEach((p, i) => factAtom(prop(p), [r, rv(a.args[i])]))
        }
      } else if (a.t === 'type') atoms.push({ t: 'type', typeId: classOfType(a.typeId), arg: rv(a.arg) })
      else if (a.t === 'bind' || a.t === 'const') atoms.push({ ...a, v: rv(a.v) })
      else throw new Missing(`a ${a.t} part`)
    }
    for (const v of [...vmap.values(), ...types.keys()]) {
      if (vars.some(x => x.id === v)) continue
      if (!types.has(v)) throw new Missing(`no type for a variable`)
      vars.push({ id: v, typeId: types.get(v) })
    }
    return { vars, atoms, vmap, reified }
  }
  const tree = ({ vars, atoms }) => sideToTree({ vars, atoms })

  // ── the mapping ──────────────────────────────────────────────────────────
  const ctx = sideContext(st, schemaId), els = elsOf(ctx)
  const ident = new Set()
  for (const o of ctx.objectTypes) for (const p of schemeParts(o.id, ctx, els) ?? []) ident.add(p.factId)
  const items = [
    ...ctx.objectTypes.filter(o => o.kind === 'entity').map(o => ({ el: o, kind: 'type', label: o.name })),
    ...ctx.facts.filter(f => !f._implicit && !ident.has(f.id)).map(f => ({ el: f, kind: 'fact', label: readingName(f, ctx) })),
  ]
  const rules = [], skipped = []
  for (const it of items) {
    const typeIds = it.kind === 'fact' ? it.el.roles.map(r => r.objectTypeId) : [it.el.id]
    if (typeIds.some(t => !keyLeaves(t, ctx, els))) { skipped.push(`${it.label} (no identifier)`); continue }
    const taken = new Set()
    const names = typeIds.map(tid => (keyLeaves(tid, ctx, els) ?? []).map(vt => {
      const b = snake(ctx.otById.get(vt)?.name) || 'v'
      let nm = b
      for (let i = 2; taken.has(nm); i++) nm = `${b}_${i}`
      taken.add(nm)
      return nm
    }))
    const rootNames = it.kind === 'fact' ? names : [names.flat()]
    try {
      const side = ownPattern(it.el, it.kind, ctx, els, rootNames)
      const enc = encode(side, ctx)
      // the node an entity type's rule builds: a run into the RDF schema
      // names it as the export does, from the identifier's values
      // (src/rdf/nodeIris.js), instead of inventing an IRI
      // (an objectified or reified fact type's node from its tuple, unless
      // it has an identifier of its own)
      const own = it.kind === 'type' ? side.vars.find(v => v.typeId === it.el.id) : null
      const tuple = it.kind === 'fact' && !gc.identification.some(x => x.typeId === it.el.id) ? enc.reified.find(x => x.factId === it.el.id) : null
      const node = own && enc.vmap.has(own.id) ? { v: enc.vmap.get(own.id), typeId: it.el.id, ys: rootNames[0] }
        : tuple ? { v: tuple.v, typeId: it.el.id, ys: rootNames.flat() } : null
      rules.push({ id: uid(), name: it.label, source: tree(enc), target: sideToTree(side), ...(node ? { node } : {}) })
    } catch (err) {
      skipped.push(`${it.label} (${err instanceof Missing ? err.message : err?.message ?? err})`)
    }
  }
  // a unary written as a boolean property (feature 5): the instances of its
  // player that do not play it say false
  for (const f of ctx.facts) {
    const fi = gc.info.get(f.id)
    if (fi?.mode !== 'flag') continue
    const player = f.roles[0].objectTypeId, label = `${readingName(f, ctx)}: false`
    try {
      const names = [(keyLeaves(player, ctx, els) ?? []).map(vt => snake(ctx.otById.get(vt)?.name) || 'v')]
      const side = ownPattern(ctx.otById.get(player), 'type', ctx, els, names)
      const x = side.vars.find(v => v.typeId === player)
      const enc = encode(side, ctx)
      const pp = prop(fi.p)
      const b = `rb${enc.vars.length + 1}`
      enc.vars.push({ id: b, typeId: pp.roles[1].objectTypeId })
      enc.atoms.push({ t: 'fact', factId: pp.id, args: [enc.vmap.get(x.id), b] }, { t: 'const', v: b, text: 'false' })
      const target = { vars: side.vars, atoms: [...side.atoms, { t: 'not', vars: [], atoms: [{ t: 'fact', factId: f.id, args: [x.id] }] }] }
      rules.push({ id: uid(), name: label, source: tree(enc), target: sideToTree(target) })
    } catch (err) {
      skipped.push(`${label} (${err instanceof Missing ? err.message : err?.message ?? err})`)
    }
  }
  // the inverse property an ontology-bound schema names: the same facts the
  // other way round, a rule of its own for every such fact type (identifying
  // ones too, whose facts the other rules write with the property itself)
  for (const f of ctx.facts) {
    if (f._implicit || !gc.info.get(f.id)?.inverse) continue
    const label = `${readingName(f, ctx)} (inverse)`
    try {
      const names = f.roles.map((r, i) => (keyLeaves(r.objectTypeId, ctx, els) ?? []).map((vt, j) => `${snake(ctx.otById.get(vt)?.name) || 'v'}_${i + 1}${j ? `_${j + 1}` : ''}`))
      const side = ownPattern(f, 'fact', ctx, els, names)
      rules.push({ id: uid(), name: label, source: tree(encode(side, ctx, f.id)), target: sideToTree(side) })
    } catch (err) {
      skipped.push(`${label} (${err instanceof Missing ? err.message : err?.message ?? err})`)
    }
  }
  return { rules, skipped }
}
