// Objectified fact types that are subtypes, for constraint accounting.
//
// Constraint accounting (and the equivalence summary) take an instance of an
// objectified fact type to be its fact, or a value of an identifier of its
// own beside its fact (inheritedIdentifiers.js turns that one into its
// fact): violations are built and chased with an instance as the tuple of
// its role players. An objectified fact type f that is a subtype (f ⊑ A)
// breaks this when it inherits A's identifier (its instances are A's cells,
// nestedEntityMappings beside its facts), and runs read one that does not
// inherit through a copy in which it does.
//
// withExplicitSupertypes(state, mapping) gives a copy in which each such
// link f ⊑ A is a binary fact type "f is A" instead (`_isa`: f's role
// mandatory, both roles unique), f's instances (and those of subtypes that
// inherit f's identifier) are its facts (or its own
// identifier's values), the cells at roles f plays follow, and the rules of
// the mapping and of the schema that use a variable of f at a role of A (or
// of a supertype of A) reach A through the new fact type. Its constraints are
// the copy's own, not the schema's: accounting leaves them out
// (`isExplicitSupertypeKey`). Null when nothing needs it.

import { findRefMode, findCompositePI } from '../utils/refMode.js'
import { projCellKey } from '../utils/populationValidation.js'

const keyOf = (cell) => JSON.stringify(projCellKey(cell))
export const ISA = '__isa_'
export const isExplicitSupertypeKey = (key) => typeof key === 'string' && key.includes(ISA)

export function withExplicitSupertypes(state, mapping) {
  const schemaIds = new Set([mapping.sourceSchemaId, mapping.targetSchemaId])
  const facts = state.facts ?? []
  const objectTypes = state.objectTypes ?? []
  const factById = new Map(facts.map(f => [f.id, f]))
  const links = (state.subtypes ?? []).filter(l => schemaIds.has(l.schemaId) && factById.get(l.subId)?.objectified && factById.get(l.subId).objectifiedKind !== 'value')
  if (!links.length) return null
  // The objectified fact type a type's instances are instances of, through
  // links that inherit the identifier (f itself, or a subtype of f that
  // inherits f's identifier: its cells are f's, and change as f's do).
  const fMemo = new Map()
  const fOf = (id, seen = new Set()) => {
    if (fMemo.has(id)) return fMemo.get(id)
    let out = null
    if (links.some(l => l.subId === id)) out = id
    else if (!seen.has(id)) {
      seen.add(id)
      for (const s of state.subtypes ?? []) if (s.subId === id && s.inheritsPreferredIdentifier !== false) { out = fOf(s.superId, seen); if (out) break }
    }
    fMemo.set(id, out)
    return out
  }
  const nonValue = (f) => !!(findRefMode(f, facts, objectTypes) || findCompositePI(f, facts, objectTypes, state.constraints ?? []))

  // ── Cells ──
  // An objectified fact type that inherits: its cells become its facts.
  const toFact = new Map()   // fact id → Map(key of inherited cell → its fact)
  for (const l of links) {
    if (l.inheritsPreferredIdentifier === false || toFact.has(l.subId)) continue
    const m = new Map()
    const tuples = state.factPopulations?.[l.subId] ?? []
    ;(state.nestedEntityMappings?.[l.subId] ?? []).forEach((c, i) => { if (tuples[i] && projCellKey(c) !== null) m.set(keyOf(c), tuples[i]) })
    toFact.set(l.subId, m)
  }
  const conv = (typeId) => toFact.get(fOf(typeId))
  const convert = (typeId, cell) => (conv(typeId) ? conv(typeId).get(keyOf(cell)) : cell)
  const populations = { ...(state.populations ?? {}) }
  for (const [id, cells] of Object.entries(populations)) if (conv(id) && !factById.has(id)) populations[id] = cells.map(c => convert(id, c)).filter(c => c !== undefined)
  const factPopulations = { ...(state.factPopulations ?? {}) }
  for (const [id, ts] of Object.entries(factPopulations)) {
    const f = factById.get(id)
    if (!f || !f.roles.some(r => conv(r.objectTypeId))) continue
    factPopulations[id] = ts.map(t => t.map((c, i) => convert(f.roles[i].objectTypeId, c))).filter(t => t.every(c => c !== undefined))
  }
  const nestedEntityMappings = Object.fromEntries(Object.entries(state.nestedEntityMappings ?? {}).filter(([id]) => !toFact.has(id)))

  // ── The links as fact types ──
  const isaOf = new Map()   // link id → fact type id
  const newFacts = []
  for (const l of links) {
    const id = `${l.subId}${ISA}${l.id}`
    isaOf.set(l.id, id)
    const f = factById.get(l.subId)
    newFacts.push({
      id, kind: 'fact', _isa: true, schemaId: l.schemaId, arity: 2, x: 0, y: 0,
      roles: [
        { id: `${id}_r0`, objectTypeId: l.subId, roleName: '', mandatory: true, mandatoryId: `${id}_m0` },
        { id: `${id}_r1`, objectTypeId: l.superId, roleName: '', mandatory: false },
      ],
      readingParts: ['', 'is', ''], uniqueness: [{ id: `${id}_u0`, roles: [0] }, { id: `${id}_u1`, roles: [1] }],
    })
    // Its facts: each instance with its supertype instance.
    const tuples = state.factPopulations?.[l.subId] ?? []
    const nem = state.nestedEntityMappings?.[l.subId] ?? []
    const own = nonValue(f)
    factPopulations[id] = tuples.map((t, i) => {
      if (l.inheritsPreferredIdentifier !== false) return nem[i] === undefined ? null : [t, nem[i]]
      const row = state.subtypeMappings?.[l.id]?.[i]
      if (!Array.isArray(row)) return null
      const inst = own ? nem[i] : t
      return inst === undefined ? null : [inst, row.length === 1 ? row[0] : row]
    }).filter(Boolean)
  }
  const removed = new Set(links.map(l => l.id))
  const subtypeMappings = Object.fromEntries(Object.entries(state.subtypeMappings ?? {}).filter(([id]) => !removed.has(id)))

  // ── Rules ──
  // The supertypes reached from f through the removed links: A, and A's own
  // supertypes (a variable of f at a role of those reaches A first).
  const supers = new Map()   // fact id → [{ link, ancestors: Set }]
  const ancestorsOf = (id, seen = new Set()) => {
    for (const s of state.subtypes ?? []) if (s.subId === id && !seen.has(s.superId)) { seen.add(s.superId); ancestorsOf(s.superId, seen) }
    return seen
  }
  for (const l of links) {
    if (!supers.has(l.subId)) supers.set(l.subId, [])
    supers.get(l.subId).push({ link: l, ancestors: new Set([l.superId, ...ancestorsOf(l.superId)]) })
  }
  let n = 0
  const rewrite = (tree) => {
    if (!tree || typeof tree !== 'object') return tree
    const types = new Map()
    const collect = (x) => {
      if (!x || typeof x !== 'object') return
      if (Array.isArray(x)) { x.forEach(collect); return }
      if (x.v?.id && x.v.typeId) types.set(x.v.id, x.v.typeId)
      for (const v of Array.isArray(x.vars) ? x.vars : []) if (v?.id && v.typeId) types.set(v.id, v.typeId)
      Object.values(x).forEach(collect)
    }
    collect(tree)
    let changed = false
    // An atom with variables of f at roles of A: ∃w (f is A (v, w) ∧ atom[v:=w]).
    const via = (atom, at) => {
      let out = atom
      for (const { v, player } of at) {
        const hit = supers.get(fOf(types.get(v)))?.find(s => s.ancestors.has(player))
        if (!hit) continue
        const w = `isa${++n}`
        const args = out.t === 'type' ? null : out.args.map(a => (a === v ? w : a))
        const inner = out.t === 'type' ? { ...out, arg: w } : { ...out, args }
        out = { t: 'exists', v: { id: w, typeId: hit.link.superId }, body: { t: 'and', args: [{ t: 'fact', factId: isaOf.get(hit.link.id), args: [v, w] }, inner] } }
        changed = true
      }
      return out
    }
    const walk = (x) => {
      if (!x || typeof x !== 'object') return x
      if (Array.isArray(x)) return x.map(walk)
      if (x.t === 'fact' && Array.isArray(x.args)) {
        const f = factById.get(x.factId)
        if (!f) return x
        return via(x, x.args.map((v, i) => ({ v, player: f.roles[i]?.objectTypeId })).filter(a => supers.has(fOf(types.get(a.v))) && a.player !== types.get(a.v)))
      }
      if (x.t === 'type' && x.arg && supers.has(fOf(types.get(x.arg))) && x.typeId !== types.get(x.arg)) return via(x, [{ v: x.arg, player: x.typeId }])
      return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]))
    }
    const out = walk(tree)
    return changed ? out : tree
  }
  const ofSchema = (sid) => (sid === mapping.sourceSchemaId ? 'source' : sid === mapping.targetSchemaId ? 'target' : null)
  const sides = new Set(links.map(l => ofSchema(l.schemaId)).filter(Boolean))
  const newMapping = { ...mapping, rules: mapping.rules.map(r => {
    let out = r
    for (const side of sides) { const x = rewrite(r[side]); if (x !== r[side]) out = { ...out, [side]: x } }
    return out
  }) }
  const inScope = (x) => links.some(l => l.schemaId === x.schemaId)
  const newState = {
    ...state,
    facts: [...facts.map(f => (inScope(f) && f.derivationRule ? { ...f, derivationRule: rewrite(f.derivationRule) } : f)), ...newFacts],
    objectTypes: objectTypes.map(o => (inScope(o) && o.derivationRule ? { ...o, derivationRule: rewrite(o.derivationRule) } : o)),
    constraints: (state.constraints ?? []).map(c => (inScope(c) && c.constraintType === 'formula' && c.rule ? { ...c, rule: rewrite(c.rule) } : c)),
    subtypes: (state.subtypes ?? []).filter(l => !removed.has(l.id)),
    populations, factPopulations, nestedEntityMappings, subtypeMappings,
  }
  return { state: newState, mapping: newMapping }
}
