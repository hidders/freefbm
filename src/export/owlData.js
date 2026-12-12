// A population as an RDF data graph for the OWL and SHACL export
// (docs/logic/owl-export.tex, section "Populations").
//
// writePopulationGraph(ctx, data) is called by exportOwl (option `data`) with
// the export's own decisions (which fact type is a property, a class or a
// reified node, the IRIs of classes and properties) and a population (the
// store's populations, factPopulations, subtypeMappings and
// nestedEntityMappings), and returns { ttl, notes, triples, used }: used
// gives, per value type, the values the graph holds.
//
// The graph is the one a valid graph is read from: every instance states all
// its types (rdf:type of each type whose population holds it), so it conforms
// to the shapes read as it is, with no inference. Instances are IRIs in the
// namespace <base>/data#, one per object: the instances of a type hierarchy
// that inherit their identifier are one node, named after the root type and
// the identifier's values (Person_P1, Room_MAL.151); a subtype with an
// identifier of its own is the node of the supertype instance its
// subtypeMappings row names. Identifying facts are not stored as tuples in
// FreeFBM; they are written from each instance's cell. A fact type written as
// a property gives one triple per fact, a unary a type triple, a reified fact
// type a node per fact (an objectified one the node of its instance) with one
// triple per role. Values are literals of the XML Schema datatype the shapes
// check (yes/no as xsd:boolean).
//
// Values of a value type that no fact uses are not in the graph (values are
// literals, not nodes): the note's condition (F3), value-reduced populations.

import { turtleString, langLiteral } from './owl.js'
import { expandTemplate, defaultDataNs } from './iriTemplates.js'

// The name a class gives the data nodes it names (:Room → Room, b:Room →
// b-Room, so classes of two namespaces name their nodes apart).
export function dataLocal(t) {
  if (t.startsWith(':')) return t.slice(1)
  const m = /^([A-Za-z][\w-]*):([^/]*)$/.exec(t)
  if (m) return `${m[1]}-${m[2]}`
  return t.replace(/^.*[#/:]/, '').replace(/>$/, '')
}

export const flatCell = (cell) => Array.isArray(cell) ? cell.flatMap(flatCell) : [cell]
const encLocal = (v) => encodeURIComponent(String(v)).replace(/\./g, '%2E').replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

// The IRI (without < >) of the node of an instance whose identifier has the
// values `values` (the cell flattened), of the type typeIri names: by its
// template (tpl: { pieces } or null), else <dataNs><Class>_<values>, joined
// by full stops. Runs of Generate ontology's mapping mint the same IRIs
// (src/rdf/nodeIris.js).
export function nodeIri(tpl, dataNs, typeIri, values) {
  return tpl ? expandTemplate(tpl.pieces, values, dataNs) : `${dataNs}${dataLocal(typeIri)}_${values.map(encLocal).join('.')}`
}

export function writePopulationGraph(ctx, data) {
  const { base, iriOf, info, isClassId, shDatatype, otById, objectified, allSubtypes, allFacts, allOts, identification, prefixIri = new Map() } = ctx
  // IRI templates of an ontology-bound schema (src/export/iriTemplates.js):
  // typeId → { pieces }; the data namespace its own or <base>/data#
  const templates = ctx.templates ?? new Map()
  const populations = data.populations ?? {}
  const factPopulations = data.factPopulations ?? {}
  const subtypeMappings = data.subtypeMappings ?? {}
  const nested = data.nestedEntityMappings ?? {}
  const dataNs = ctx.dataNs ?? defaultDataNs(base)
  const notes = []
  const triples = new Set()
  const out = []
  const add = (s, p, o) => { const t = `${s} ${p} ${o} .`; if (!triples.has(t)) { triples.add(t); out.push(t) } }

  // ── cells as nodes ────────────────────────────────────────────────────────
  const flat = flatCell
  // the node of an instance of the type that names it: by its IRI template,
  // else <data namespace><Class>_<values>; two instances that a template
  // names alike are noted
  const namedBy = new Map()   // IRI → the instance it names
  let clashes = 0
  const minted = (typeIri, cell, typeId = null) => {
    const tpl = typeId != null ? templates.get(typeId) : null
    const iri = `<${nodeIri(tpl, dataNs, typeIri, flat(cell))}>`
    const who = `${typeId ?? typeIri}|${key(cell)}`
    if (!namedBy.has(iri)) namedBy.set(iri, who)
    else if (namedBy.get(iri) !== who) clashes++
    return iri
  }
  const classOf = (id) => iriOf.get(id) ?? info.get(id)?.cls
  const typeById = (id) => allOts.find(o => o.id === id) ?? allFacts.find(f => f.id === id && f.objectified)
  const key = (c) => JSON.stringify(c)
  // the cell of an objectified fact type's instance for its i-th fact
  const nestedCell = (f, i) => nested[f.id]?.[i] ?? factPopulations[f.id]?.[i]
  // the instance cells of a type, in the order its subtypeMappings rows follow
  const instancesOf = (typeId) => objectified.has(typeId) || (!otById.has(typeId) && factPopulations[typeId])
    ? (factPopulations[typeId] ?? []).map((_, i) => nestedCell({ id: typeId }, i))
    : (populations[typeId] ?? [])
  const memo = new Map()
  // the node of an instance (typeId, cell): up the subtype links to the type
  // that names it
  const nodeOf = (typeId, cell, seen = new Set()) => {
    const k = `${typeId}|${key(cell)}`
    if (memo.has(k)) return memo.get(k)
    let node = null
    if (!seen.has(typeId)) {
      seen.add(typeId)
      for (const st of allSubtypes.filter(e => e.subId === typeId)) {
        if (st.inheritsPreferredIdentifier !== false) { node = nodeOf(st.superId, cell, seen); break }
        const ix = instancesOf(typeId).findIndex(c => key(c) === key(cell))
        const row = ix >= 0 ? subtypeMappings[st.id]?.[ix] : null
        if (Array.isArray(row)) { node = nodeOf(st.superId, row.length === 1 ? row[0] : row, seen); break }
      }
    }
    if (!node) {
      const t = classOf(typeId) ?? `:${typeById(typeId)?.name ?? 'Thing'}`
      node = minted(t, cell, typeId)
    }
    memo.set(k, node)
    return node
  }

  // ── values as literals ────────────────────────────────────────────────────
  const literal = (vtId, v) => {
    const s = String(v).trim()
    const dt = shDatatype.get(vtId)
    if (!dt || dt === 'xsd:string') return turtleString(String(v))
    if (dt === 'rdf:langString') return langLiteral(v)
    if (dt === 'xsd:language') return `${turtleString(s.toLowerCase())}^^xsd:language`
    if (dt === 'xsd:boolean') {
      if (/^(true|yes|1)$/i.test(s)) return '"true"^^xsd:boolean'
      if (/^(false|no|0)$/i.test(s)) return '"false"^^xsd:boolean'
    }
    return `${turtleString(s)}^^${dt}`
  }
  // a role's value: a node for an entity role, a literal for a value role
  const usedValues = new Set()
  const used = new Map()   // value type id → the values (as stored) the graph holds
  const valueAt = (playerId, origPlayerId, cell) => {
    if (isClassId(playerId)) return nodeOf(origPlayerId ?? playerId, cell)
    const l = literal(playerId, cell)
    usedValues.add(l)
    if (!used.has(playerId)) used.set(playerId, new Set())
    used.get(playerId).add(String(cell))
    return l
  }

  // ── one fact ──────────────────────────────────────────────────────────────
  const writeFact = (fi, tuple, nestedIx = null) => {
    const f = fi.f
    if (tuple.length !== f.roles.length || tuple.some(c => c == null)) return
    const at = (i) => valueAt(f.roles[i].objectTypeId, f.roles[i].objectTypeId, tuple[i])
    if (fi.mode === 'unary') add(at(0), 'a', fi.cls)
    else if (fi.mode === 'flag') add(at(0), fi.p, '"true"^^xsd:boolean')
    else if (fi.mode === 'property') add(at(fi.subj), fi.p, at(fi.obj))
    else if (fi.mode === 'reified') {
      const node = fi.objectified
        ? nodeOf(f.id, nestedIx != null ? nestedCell(f, nestedIx) : tuple)
        : minted(fi.cls, tuple, f.id)
      add(node, 'a', fi.cls)
      f.roles.forEach((_, i) => add(node, fi.rho[i], at(i)))
    }
  }

  // ── types: every instance states all its types ───────────────────────────
  for (const [typeId, cells] of Object.entries(populations)) {
    const t = otById.get(typeId)
    if (!t || t.kind !== 'entity') continue
    for (const cell of cells) add(nodeOf(typeId, cell), 'a', iriOf.get(typeId))
  }
  for (const f of objectified.values()) {
    const fi = info.get(f.id)
    if (!fi) continue
    ;(factPopulations[f.id] ?? []).forEach((tuple, i) => writeFact(fi, tuple, i))
  }

  // ── identifying facts, from the cells of the types they identify ─────────
  for (const { typeId, parts } of identification) {
    const cells = instancesOf(typeId)
    for (const cell of cells) {
      if (cell == null) continue
      // parts: [{ factId, entityRole, roles: [identifying role indices] }]
      const values = parts.length === 1 && parts[0].roles.length === 1 ? [cell] : cell
      let k = 0
      for (const p of parts) {
        const fi = info.get(p.factId)
        if (!fi) { k += p.roles.length; continue }
        const tuple = []
        tuple[p.entityRole] = cell
        for (const r of p.roles) tuple[r] = Array.isArray(values) ? values[k++] : values
        writeFact(fi, tuple)
      }
    }
  }

  // ── the other facts ───────────────────────────────────────────────────────
  const identifyingIds = new Set(identification.flatMap(x => x.parts.map(p => p.factId)))
  let unused = 0
  for (const fi of info.values()) {
    if (fi.objectified) continue
    // identifying facts come from the cells of what they identify (above)
    if (identifyingIds.has(fi.f.id)) continue
    for (const tuple of factPopulations[fi.f.id] ?? []) writeFact(fi, tuple)
    // a unary written as a boolean property: false for the player's other instances
    if (fi.mode === 'flag') {
      const player = fi.f.roles[0].objectTypeId
      const members = new Set((factPopulations[fi.f.id] ?? []).map(t => key(t[0])))
      for (const cell of instancesOf(player)) if (cell != null && !members.has(key(cell))) add(nodeOf(player, cell), fi.p, '"false"^^xsd:boolean')
    }
  }
  // values that no fact uses are not in the graph
  for (const [typeId, cells] of Object.entries(populations)) {
    if (otById.get(typeId)?.kind !== 'value') continue
    for (const v of cells) if (!usedValues.has(literal(typeId, v))) unused++
  }
  if (clashes) notes.push(`${clashes} instance${clashes === 1 ? ' gets' : 's get'} the IRI of another instance from an IRI template, so the data graph reads them as one node: put every value of the identifier in the template.`)
  if (unused) notes.push(`${unused} value${unused > 1 ? 's' : ''} of value types that no fact uses ${unused > 1 ? 'are' : 'is'} not in the data graph (values are literals, written only where a fact uses them).`)

  const head = [
    `# Population written by FreeFBM: one node per object, every instance with all its types.`,
    `# Validate with the shapes, read as it is: pyshacl -s <name>.shacl.ttl -i none <name>.data.ttl`,
    '',
    `@prefix : <${base}> .`,
    `@prefix data: <${dataNs}> .`,
    ...[...prefixIri].map(([p, i]) => `@prefix ${p}: <${i}> .`),
    '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
    '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
    '',
  ]
  const short = (t) => t.replace(new RegExp(`<${dataNs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([A-Za-z_][A-Za-z0-9_%.-]*?)>`, 'g'),
    (m, l) => /^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/.test(l) && !l.includes('%') ? `data:${l}` : m)
  return { ttl: [...head, ...out.map(short)].join('\n') + '\n', notes, triples: triples.size, used }
}

// ── reading a data graph back ───────────────────────────────────────────────
// readPopulationGraph(ctx, quads) inverts writePopulationGraph: ctx is the
// export's graphContext for the schema (exportOwl(…).graphContext), quads a
// parsed data graph that names things the same way. It gives the population in the
// store's form ({ populations, factPopulations, subtypeMappings,
// nestedEntityMappings }) and notes. Each instance's cell is read from its
// identifying facts (a value, or the list of its identifier's parts), an
// objectified fact type's instance without an identifier of its own is its
// tuple, and values are their lexical forms. Fully derived elements are left
// out: FreeFBM derives them.
export function readPopulationGraph(ctx, quads) {
  const { base, iriOf, info, isClassId, otById, allSubtypes, identification, prefixIri = new Map() } = ctx
  const full = (t) => {
    if (t == null) return null
    if (t.startsWith(':')) return base + t.slice(1)
    const m = /^([A-Za-z][\w-]*):(.*)$/.exec(t)
    if (m && prefixIri.has(m[1])) return prefixIri.get(m[1]) + m[2]
    return t.replace(/^<|>$/g, '')
  }
  const sp = new Map(), po = new Map(), typed = new Map()
  // a literal with a language is the value text@tag (rdf:langString)
  const litValue = (t) => t.language ? `${t.value}@${t.language.toLowerCase()}` : t.value
  const k = (t) => t.termType === 'Literal' ? `"${litValue(t)}"` : t.value
  const push = (m, key, v) => { if (!m.has(key)) m.set(key, []); m.get(key).push(v) }
  const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
  for (const q of quads) {
    push(sp, `${k(q.subject)} ${q.predicate.value}`, q.object)
    push(po, `${q.predicate.value} ${k(q.object)}`, q.subject)
    if (q.predicate.value === RDF_TYPE) push(typed, q.object.value, q.subject)
  }
  const objects = (s, p) => sp.get(`${k(s)} ${p}`) ?? []
  const subjects = (p, o) => po.get(`${p} ${k(o)}`) ?? []
  const notes = []
  const populations = {}, factPopulations = {}, subtypeMappings = {}, nestedEntityMappings = {}
  const addCell = (typeId, cell) => {
    const list = (populations[typeId] ??= [])
    if (!list.some(c => JSON.stringify(c) === JSON.stringify(cell))) list.push(cell)
  }
  const derived = (x) => x?.derivation === 'derived'
  const idOf = new Map(identification.map(x => [x.typeId, x]))
  const inheritsFrom = (typeId) => allSubtypes.find(e => e.subId === typeId && e.inheritsPreferredIdentifier !== false)?.superId ?? null

  // the value at role r of the fact (of the identifying part p) about node
  const along = (node, p, r) => {
    const fi = info.get(p.factId)
    if (!fi) return null
    if (fi.mode === 'property') {
      if (p.entityRole === fi.subj) return objects(node, full(fi.p))[0] ?? null
      return subjects(full(fi.p), node)[0] ?? null
    }
    if (fi.mode === 'reified') {
      const fact = subjects(full(fi.rho[p.entityRole]), node)[0]
      return fact ? objects(fact, full(fi.rho[r]))[0] ?? null : null
    }
    return null
  }
  const memo = new Map()
  let unreadable = 0
  const cellOf = (t, typeId, seen = new Set()) => {
    if (!t) return null
    if (t.termType === 'Literal') {
      if (typeId && !isClassId(typeId)) addCell(typeId, litValue(t))
      return litValue(t)
    }
    const key = `${typeId}|${t.value}`
    if (memo.has(key)) return memo.get(key)
    let cell = null
    const scheme = idOf.get(typeId)
    if (scheme) {
      const values = []
      for (const p of scheme.parts) {
        const f = info.get(p.factId)?.f
        for (const r of p.roles) values.push(cellOf(along(t, p, r), f?.roles[r]?.objectTypeId))
      }
      cell = scheme.parts.length === 1 && scheme.parts[0].roles.length === 1 ? values[0] : values
      if (values.some(v => v == null)) cell = null
    } else if (info.get(typeId)?.mode === 'reified') {
      const fi = info.get(typeId)
      cell = fi.f.roles.map((r, i) => cellOf(objects(t, full(fi.rho[i]))[0], r.objectTypeId))
      if (cell.some(v => v == null)) cell = null
    } else if (!seen.has(typeId) && inheritsFrom(typeId)) {
      seen.add(typeId)
      cell = cellOf(t, inheritsFrom(typeId), seen)
    }
    if (cell == null) unreadable++
    memo.set(key, cell)
    return cell
  }

  // entity types: every node that states the type
  for (const [typeId, o] of otById) {
    if (o.kind !== 'entity' || derived(o)) continue
    const cls = full(iriOf.get(typeId))
    for (const node of typed.get(cls) ?? []) { const c = cellOf(node, typeId); if (c != null) addCell(typeId, c) }
  }
  // facts
  const factNodes = new Map()   // objectified fact type → the nodes of its facts, in order
  const identifying = new Set(identification.flatMap(x => x.parts.map(p => p.factId)))
  for (const fi of info.values()) {
    const f = fi.f
    if (derived(f)) continue
    const tuples = []
    const player = (i) => f.roles[i].objectTypeId
    if (fi.mode === 'property') {
      if (identifying.has(f.id)) {
        // not stored as tuples, but their values are in the value types
        for (const q of quads) if (q.predicate.value === full(fi.p)) { cellOf(q.subject, player(fi.subj)); cellOf(q.object, player(fi.obj)) }
        continue
      }
      for (const q of quads) {
        if (q.predicate.value !== full(fi.p)) continue
        const tuple = []
        tuple[fi.subj] = cellOf(q.subject, player(fi.subj))
        tuple[fi.obj] = cellOf(q.object, player(fi.obj))
        if (tuple.every(c => c != null)) tuples.push(tuple)
      }
    } else if (fi.mode === 'unary') {
      for (const node of typed.get(full(fi.cls)) ?? []) { const c = cellOf(node, player(0)); if (c != null) tuples.push([c]) }
    } else if (fi.mode === 'flag') {
      for (const q of quads) {
        if (q.predicate.value !== full(fi.p) || q.object.termType !== 'Literal' || !/^(true|1)$/.test(q.object.value)) continue
        const c = cellOf(q.subject, player(0))
        if (c != null) tuples.push([c])
      }
    } else if (fi.mode === 'reified') {
      const nested = []
      for (const node of typed.get(full(fi.cls)) ?? []) {
        const tuple = f.roles.map((_, i) => cellOf(objects(node, full(fi.rho[i]))[0], player(i)))
        if (tuple.some(c => c == null)) continue
        tuples.push(tuple)
        if (fi.objectified) { if (!factNodes.has(f.id)) factNodes.set(f.id, []); factNodes.get(f.id).push(node) }
        if (fi.objectified && idOf.has(f.id)) nested.push(cellOf(node, f.id))
      }
      if (nested.length) nestedEntityMappings[f.id] = nested
    }
    if (identifying.has(f.id)) continue
    factPopulations[f.id] = tuples
  }
  // subtypes with an identifier of their own: the supertype instance of each
  // (in the order of the subtype's instances: its population, or an
  // objectified fact type's facts)
  for (const st of allSubtypes) {
    if (st.inheritsPreferredIdentifier !== false) continue
    let nodes
    if (otById.has(st.subId)) {
      if (!populations[st.subId]) continue
      const cls = full(iriOf.get(st.subId))
      nodes = populations[st.subId].map(cell => (typed.get(cls) ?? []).find(n => JSON.stringify(cellOf(n, st.subId)) === JSON.stringify(cell)))
    } else if (factNodes.has(st.subId)) nodes = factNodes.get(st.subId)
    else continue
    subtypeMappings[st.id] = nodes.map(node => {
      const sup = node ? cellOf(node, st.superId) : null
      return sup == null ? null : Array.isArray(sup) ? sup : [sup]
    })
  }
  if (unreadable) notes.push(`${unreadable} node${unreadable === 1 ? '' : 's'} of the data graph could not be read as instances (no identifying facts).`)
  return { populations, factPopulations, subtypeMappings, nestedEntityMappings, notes }
}
