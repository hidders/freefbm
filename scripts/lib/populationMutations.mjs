// Random changes to a schema's population, for the coverage checks
// (population-coverage-check.mjs, owl-coverage-check.mjs).
//
// createMutator({ seed, computePopulationIssues, valueKindOf, VALUE_KINDS,
// identifyingFactIds, findRefMode }) gives { rand, pick, popsOf, mutate,
// repair, forState }. forState(state) prepares the schema's identifying fact
// types and reference modes; mutate(s, log) makes one random change (tuples
// and instances removed, added, duplicated or changed); repair(s) removes
// what the structural issues name (dangling references, values missing from
// a supertype or reference value type …), until there are none, so that only
// constraints can be broken, and returns false when it gives up.

// Issue kinds that say the population is not a well-formed instance of the
// schema, whatever its constraints: the mutations repair these.
export const STRUCTURAL = new Set(['emptyTupleCell', 'danglingReference', 'typeMismatch', 'missingInPlayerPop',
  'missingInSupertypePop', 'incompleteIdentifier', 'mappingIncomplete', 'mappingNotInjective', 'duplicateIdentifier'])

export const POP_KEYS = ['populations', 'factPopulations', 'nestedEntityMappings', 'subtypeMappings']
const clone = (x) => JSON.parse(JSON.stringify(x ?? {}))
export const popsOf = (s) => Object.fromEntries(POP_KEYS.map(k => [k, clone(s[k])]))

export function createMutator({ seed = 1, computePopulationIssues, valueKindOf, VALUE_KINDS, identifyingFactIds, findRefMode }) {
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const pick = (xs) => xs[Math.floor(rand() * xs.length)]
  let identIds = { entity: new Set(), nested: new Set() }
  let refModes = new Map()

  function forState(state) {
    identIds = identifyingFactIds(state.facts, state.objectTypes, state.constraints)
    refModes = new Map(state.objectTypes.filter(o => o.kind === 'entity').map(o => [o.id, findRefMode(o, state.facts, state.objectTypes)]).filter(([, rm]) => rm))
  }

  // Removes what structural issues name, until there are none (or give up).
  function repair(s) {
    for (let round = 0; round < 12; round++) {
      const issues = computePopulationIssues(s).filter(i => STRUCTURAL.has(i.kind))
      if (!issues.length) return true
      const dropTuples = new Map(), dropInst = new Map()
      const add = (map, id, idx) => { if (!map.has(id)) map.set(id, new Set()); map.get(id).add(idx) }
      for (const i of issues) {
        if ((i.kind === 'danglingReference' || i.kind === 'emptyTupleCell') && i.tupleIndex != null) add(dropTuples, i.factId, i.tupleIndex)
        else if (i.subtypeEdgeId) {
          const edge = s.subtypes.find(e => e.id === i.subtypeEdgeId)
          // an objectified subtype's instances are its facts
          const where = edge && s.facts.some(f => f.id === edge.subId && f.objectified) ? dropTuples : dropInst
          if (edge && i.rowIndex != null) add(where, edge.subId, i.rowIndex)
          else if (edge && i.rowIndices) i.rowIndices.forEach(r => add(where, edge.subId, r))
        } else if (i.kind === 'duplicateIdentifier') {
          const pop = s.populations[i.otId] ?? []
          const idx = pop.findIndex(v => JSON.stringify(v) === JSON.stringify(i.value))
          if (idx >= 0) add(dropInst, i.otId, idx)
        } else if (i.otId && i.instanceIndex != null) add(dropInst, i.otId, i.instanceIndex)
        else return false
      }
      for (const [id, set] of dropTuples) {
        s.factPopulations[id] = (s.factPopulations[id] ?? []).filter((_, ix) => !set.has(ix))
        if (s.nestedEntityMappings?.[id]) s.nestedEntityMappings[id] = s.nestedEntityMappings[id].filter((_, ix) => !set.has(ix))
        for (const e of s.subtypes.filter(e => e.subId === id && e.inheritsPreferredIdentifier === false && s.subtypeMappings?.[e.id]))
          s.subtypeMappings[e.id] = s.subtypeMappings[e.id].filter((_, ix) => !set.has(ix))
      }
      for (const [id, set] of dropInst) {
        s.populations[id] = (s.populations[id] ?? []).filter((_, ix) => !set.has(ix))
        for (const e of s.subtypes.filter(e => e.subId === id && s.subtypeMappings?.[e.id]))
          s.subtypeMappings[e.id] = s.subtypeMappings[e.id].filter((_, ix) => !set.has(ix))
      }
    }
    return false
  }

  // A fresh value for a value type, of its datatype's kind.
  function freshValue(s, vt) {
    const kind = vt ? Object.entries(VALUE_KINDS).find(([, k]) => k === valueKindOf(vt.datatypeAssignment))?.[0] : 'string'
    const n = Math.floor(rand() * 40) - 5
    switch (kind) {
      case 'integer': case 'decimal': case 'float': case 'money': return String(n)
      case 'boolean': return rand() < 0.5 ? 'true' : 'false'
      case 'yesNo': return rand() < 0.5 ? 'yes' : 'no'
      case 'date': return `2026-0${1 + Math.floor(rand() * 9)}-1${Math.floor(rand() * 9)}`
      // a text in one of a few languages, some of them outside a list (de) or below one (en-GB)
      case 'langString': return `t${Math.abs(n) % 4}@${['en', 'nl', 'fr', 'de', 'en-GB'][Math.floor(rand() * 5)]}`
      case 'language': return ['en', 'nl', 'fr', 'de', 'en-gb'][Math.floor(rand() * 5)]
      default: return `v${Math.abs(n)}`
    }
  }

  // The cells a role may hold: the effective population of its player.
  function candidates(s, typeId) {
    const out = new Map()
    const addCell = (c) => { if (c != null) out.set(JSON.stringify(c), c) }
    const subsOf = (id) => s.subtypes.filter(e => e.superId === id && e.inheritsPreferredIdentifier !== false).map(e => e.subId)
    const todo = [typeId], seen = new Set()
    while (todo.length) {
      const id = todo.pop()
      if (seen.has(id)) continue
      seen.add(id)
      for (const c of s.populations[id] ?? []) addCell(c)
      const f = s.facts.find(x => x.id === id && x.objectified)
      if (f) for (const c of (s.nestedEntityMappings[id] ?? s.factPopulations[id] ?? [])) addCell(Array.isArray(c) ? c.slice(0, f.roles.length) : c)
      todo.push(...subsOf(id))
    }
    return [...out.values()]
  }

  const identifying = (f) => identIds.entity.has(f.id) || identIds.nested.has(f.id)
  const storedFacts = (s) => s.facts.filter(f => f.derivation !== 'derived' && f.roles.every(r => r.objectTypeId) && !identifying(f))

  // A fact population is a set: a tuple that is there already is not added
  // (validation reports a duplicate as a uniqueness violation, the formulas
  // read the population as a set).
  const hasTuple = (s, f, t) => (s.factPopulations[f.id] ?? []).some(u => JSON.stringify(u) === JSON.stringify(t))
  // An objectified fact type's nestedEntityMappings row i is the instance of
  // its i-th fact: removing or adding a fact keeps the rows aligned. A new
  // fact gets a row only when the instances are the facts themselves (no
  // identifier of their own); otherwise it is not added.
  const nestedRows = (s, f) => f.objectified ? s.nestedEntityMappings?.[f.id] : null
  // rows of subtypeMappings of links from an objectified fact type (one
  // with an identifier other than its supertype's) follow its facts too
  const linkRows = (s, id) => s.subtypes.filter(e => e.subId === id && e.inheritsPreferredIdentifier === false && s.subtypeMappings?.[e.id]).map(e => s.subtypeMappings[e.id])
  const canAdd = (s, f) => {
    if (f.objectified && linkRows(s, f.id).length) return false
    const rows = nestedRows(s, f)
    return !rows || rows.every((r, i) => JSON.stringify(r) === JSON.stringify(s.factPopulations[f.id]?.[i]))
  }
  const pushFact = (s, f, t) => {
    ;(s.factPopulations[f.id] ??= []).push(t)
    const rows = nestedRows(s, f)
    if (rows) rows.push(t)
  }

  // One random change to the populations.
  function mutate(s, log) {
    const facts = storedFacts(s)
    const types = s.objectTypes.filter(o => o.derivation !== 'derived')
    const r = rand()
    if (r < 0.25 && facts.length) {
      const f = pick(facts)
      const ts = s.factPopulations[f.id] ?? []
      if (!ts.length) return
      const ix = Math.floor(rand() * ts.length)
      log.push(`remove ${f.id}[${ix}]`)
      ts.splice(ix, 1)
      nestedRows(s, f)?.splice(ix, 1)
      if (f.objectified) for (const rows of linkRows(s, f.id)) rows.splice(ix, 1)
    } else if (r < 0.5 && facts.length) {
      const f = pick(facts)
      const t = f.roles.map(ro => pick(candidates(s, ro.objectTypeId)))
      if (t.some(c => c == null) || hasTuple(s, f, t) || !canAdd(s, f)) return
      log.push(`add ${f.id} ${JSON.stringify(t)}`)
      pushFact(s, f, t)
    } else if (r < 0.65 && facts.length) {
      const f = pick(facts)
      const ts = s.factPopulations[f.id] ?? []
      if (!ts.length) return
      const t = [...pick(ts)]
      const ri = Math.floor(rand() * f.roles.length)
      const c = pick(candidates(s, f.roles[ri].objectTypeId))
      if (c == null) return
      t[ri] = c
      if (hasTuple(s, f, t) || !canAdd(s, f)) return
      log.push(`add variant ${f.id} ${JSON.stringify(t)}`)
      pushFact(s, f, t)
    } else if (r < 0.8 && types.length) {
      const ot = pick(types)
      const pop = s.populations[ot.id] ?? []
      if (!pop.length) return
      const ix = Math.floor(rand() * pop.length)
      log.push(`remove ${ot.id}[${ix}]`)
      pop.splice(ix, 1)
    } else if (types.length) {
      // A new instance: a fresh value, or a value for a ref-mode entity type
      // (its value type gets it too), or an entity that a subtype also has.
      const ot = pick(types)
      if (ot.kind === 'value') {
        const v = freshValue(s, ot)
        log.push(`new ${ot.id} ${v}`)
        ;(s.populations[ot.id] ??= []).push(v)
        return
      }
      const sup = s.subtypes.find(e => e.subId === ot.id && e.inheritsPreferredIdentifier !== false)
      if (sup) {
        const c = pick(candidates(s, sup.superId))
        if (c == null) return
        log.push(`new ${ot.id} ${JSON.stringify(c)} (from its supertype)`)
        ;(s.populations[ot.id] ??= []).push(c)
        return
      }
      const rm = refModes.get(ot.id)
      if (rm) {
        const vt = s.objectTypes.find(o => o.id === rm.vtId)
        const v = freshValue(s, vt)
        log.push(`new ${ot.id} ${v}`)
        ;(s.populations[ot.id] ??= []).push(v)
        ;(s.populations[rm.vtId] ??= []).push(v)
      }
    }
  }

  return { rand, pick, popsOf, mutate, repair, forState }
}
