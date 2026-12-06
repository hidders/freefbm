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

import { turtleString } from './owl.js'

export function writePopulationGraph(ctx, data) {
  const { base, iriOf, info, isClassId, shDatatype, otById, objectified, allSubtypes, allFacts, allOts, identification } = ctx
  const populations = data.populations ?? {}
  const factPopulations = data.factPopulations ?? {}
  const subtypeMappings = data.subtypeMappings ?? {}
  const nested = data.nestedEntityMappings ?? {}
  const dataNs = `${base.replace(/#$/, '')}/data#`
  const notes = []
  const triples = new Set()
  const out = []
  const add = (s, p, o) => { const t = `${s} ${p} ${o} .`; if (!triples.has(t)) { triples.add(t); out.push(t) } }

  // ── cells as nodes ────────────────────────────────────────────────────────
  const flat = (cell) => Array.isArray(cell) ? cell.flatMap(flat) : [cell]
  const enc = (v) => encodeURIComponent(String(v)).replace(/\./g, '%2E').replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  const local = (t) => t.startsWith(':') ? t.slice(1) : t.replace(/^.*[#/:]/, '')
  const minted = (typeIri, cell) => `<${dataNs}${local(typeIri)}_${flat(cell).map(enc).join('.')}>`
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
      node = minted(t, cell)
    }
    memo.set(k, node)
    return node
  }

  // ── values as literals ────────────────────────────────────────────────────
  const literal = (vtId, v) => {
    const s = String(v).trim()
    const dt = shDatatype.get(vtId)
    if (!dt || dt === 'xsd:string') return turtleString(String(v))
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
    const at = (i) => valueAt(f.roles[i].objectTypeId, f.roles[i].liftedFrom ?? (f.orig ?? f).roles[i].objectTypeId, tuple[i])
    if (fi.mode === 'unary') add(at(0), 'a', fi.cls)
    else if (fi.mode === 'property') add(at(fi.subj), fi.p, at(fi.obj))
    else if (fi.mode === 'reified') {
      const node = fi.objectified
        ? nodeOf(f.id, nestedIx != null ? nestedCell(f, nestedIx) : tuple)
        : minted(fi.cls, tuple)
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
  }
  // values that no fact uses are not in the graph
  for (const [typeId, cells] of Object.entries(populations)) {
    if (otById.get(typeId)?.kind !== 'value') continue
    for (const v of cells) if (!usedValues.has(literal(typeId, v))) unused++
  }
  if (unused) notes.push(`${unused} value${unused > 1 ? 's' : ''} of value types that no fact uses ${unused > 1 ? 'are' : 'is'} not in the data graph (values are literals, written only where a fact uses them).`)

  const head = [
    `# Population written by FreeFBM: one node per object, every instance with all its types.`,
    `# Validate with the shapes, read as it is: pyshacl -s <name>.shacl.ttl -i none <name>.data.ttl`,
    '',
    `@prefix : <${base}> .`,
    `@prefix data: <${dataNs}> .`,
    '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
    '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
    '',
  ]
  const short = (t) => t.replace(new RegExp(`<${dataNs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([A-Za-z_][A-Za-z0-9_%.-]*?)>`, 'g'),
    (m, l) => /^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/.test(l) && !l.includes('%') ? `data:${l}` : m)
  return { ttl: [...head, ...out.map(short)].join('\n') + '\n', notes, triples: triples.size, used }
}
