// Populations of derived and semi-derived subtypes and fact types, computed
// by evaluating their derivation rules (src/logic/derivationRule.js,
// src/logic/factDerivation.js) over the sample populations.
//
// An instance is the cell that identifies it, as in the Population tab: a
// string for a reference mode, an array for a composite identifier. Instances
// are compared by projCellKey after canonicalising the data, so value-equal
// spellings (en-GB, en-gb) are the same instance. The candidates for a
// subtype are the instances that all its direct supertypes share, so they keep
// the supertypes' identifiers.
//
// A quantified variable ranges over the population of its type; the
// population of another derived type is itself computed. A derived fact type
// with computed roles adds the objects it computes to the populations of
// their types (and their supertypes, and the value type of their reference
// mode). Rules that depend on each other in a cycle get an error, except a
// semi-derived fact type or subtype that uses itself positively: its rule is
// applied until nothing new follows (the least fixpoint over the stored
// population), and while it is, the rule sees what it has derived so far.
// A transitive closure [TC_{v,w} φ](s, t) holds when a chain of φ-steps
// leads from s to t (or s = t, for TC*).

import { constraintLabel, shortIris } from '../rdf/sourceLabel.js'
import { readingLabel } from './atomReading.js'
import { canonicalizePopulationData, factTupleSource, projCellKey } from '../utils/populationValidation.js'
import { findRefMode, findCompositePI, findInheritedPI, propagateValueToPlayer } from '../utils/refMode.js'
import { VALUE_KINDS, parseLiteral } from '../utils/datatypeValues.js'
import { makeContext } from './constraintFormulas.js'
import { valueAccess } from './values.js'
import { makeTermEvaluator, valueText } from './dataOperators.js'
import { tcParts } from './formula.js'
import { SUBJECT, directSupertypes, checkRule, upgradeRule, typeGraph, atomFact, referenceParts } from './derivationRule.js'
import { checkFactRule, factRuleParts } from './factDerivation.js'
import { isFormulaConstraint, checkFormulaConstraint } from './formulaConstraint.js'
import { withInheritedIdentifiers } from '../mapping/inheritedIdentifiers.js'

// A subtype with a preferred identifier of its own holds its instances as
// cells of that identifier, and subtypeMappings say which supertype instance
// each is; a rule that reads such a subtype's variable at a role of its
// supertype (or the other way round) compares cells of two identifiers. The
// rules are evaluated, as runs and accounting do, on the copy in which the
// subtype inherits its supertype's identifier (mapping/inheritedIdentifiers.js),
// and what they derive is turned back into the own cells. Null when no
// subtype link has an identifier of its own below it.
function ownIdentified(data) {
  if (!(data.subtypes ?? []).some(s => s.inheritsPreferredIdentifier === false)) return null
  return withInheritedIdentifiers(data, [...new Set((data.objectTypes ?? []).map(o => o.schemaId))])
}

// The ids of the variables a transitive closure's body refers to, other than
// its own binders: the parameters its steps depend on.
function paramIds(n) {
  const own = new Set(n.vars.map(v => v.id)), out = new Set()
  const walk = (x) => {
    if (!x || typeof x !== 'object') return
    if (Array.isArray(x)) { x.forEach(walk); return }
    if (x.t === 'fact') (x.args ?? []).forEach(id => id != null && out.add(id))
    if (x.t === 'type' && x.arg != null) out.add(x.arg)
    if (x.t === 'cmp') { out.add(x.left); out.add(x.right) }
    if (x.t === 'var') out.add(x.id)
    if (x.t === 'tc') (x.args ?? []).forEach(id => id != null && out.add(id))
    for (const [k, c] of Object.entries(x)) if (k !== 'v' && k !== 'vars') walk(c)
  }
  walk(n.body)
  return [...out].filter(id => !own.has(id)).sort()
}

// A variable bound already that a conjunct x ≈ y makes equal in value to id.
function eqPartner(conjuncts, id, env) {
  for (const c of conjuncts) {
    if (c.t !== 'vcmp' || c.op !== '≈' || c.left?.t !== 'var' || c.right?.t !== 'var') continue
    const o = c.left.id === id ? c.right.id : c.right.id === id ? c.left.id : null
    if (o != null && env.has(o) && typeof env.get(o).cell === 'string') return env.get(o)
  }
  return undefined
}

const keyOf = (cell) => {
  const k = projCellKey(cell)
  return k === null ? null : JSON.stringify(k)
}

// Evaluator over one (canonicalised) data set. population(typeId) returns
// { instances: [cell], keys: Set } or { error }; factTuples(factId) returns
// { tuples: [[cell]], keys: Set } or { error }.
// The context and type graph depend on the schema arrays only (compared by
// identity: the store never changes them in place), so evaluators over many
// small populations of one schema share them.
const lookupCache = new WeakMap()
const NONE = {}
function schemaLookups(data) {
  let level = lookupCache
  for (const a of [data.objectTypes, data.facts, data.subtypes, data.constraints]) {
    const k = a && typeof a === 'object' ? a : NONE
    if (!level.has(k)) level.set(k, new WeakMap())
    level = level.get(k)
  }
  const lang = data.viewLanguage ?? 'en'
  let byLang = level.get(NONE)
  if (!byLang) { byLang = new Map(); level.set(NONE, byLang) }
  if (!byLang.has(lang)) byLang.set(lang, { ctx: makeContext(data), graph: typeGraph(data) })
  return byLang.get(lang)
}

export function makePopulationEvaluator(rawData) {
  const data = canonicalizePopulationData(rawData)
  // Types whose instances are not limited to their population (the value
  // types of a view's target, mapping/views.js): a variable of one is bound
  // by ≈ to a value bound already, and not enumerated.
  const { objectTypes = [], facts = [], subtypes = [], constraints = [], populations = {}, factPopulations = {}, nestedEntityMappings = {} } = data
  // So are the value types of the reference values of a fully or
  // semi-derived entity type (a view's key columns, relational/rmap.js):
  // its rule gives their values, which need not be stored ones.
  const openTypes = (() => {
    const out = new Set(rawData?.openTypes ?? [])
    for (const ot of objectTypes) {
      if (!(ot.derivation === 'derived' || (ot.derivation === 'semiDerived' && ot.derivationRule)) || directSupertypes(ot.id, subtypes).length) continue
      for (const p of referenceParts(ot.id, data) ?? []) {
        const t = objectTypes.find(o => o.id === p.typeId)
        if (t?.kind === 'value') out.add(p.typeId)
      }
    }
    return out.size ? out : null
  })()
  const { ctx, graph } = schemaLookups(data)
  const tuplesOf = factTupleSource(data)
  const otById = new Map(objectTypes.map(o => [o.id, o]))
  const factById = new Map(facts.map(f => [f.id, f]))
  const cache = new Map()
  const visiting = new Set()
  const factCache = new Map()
  const fixpoint = new Map()   // fact type id → its tuples so far, while its rule is iterated

  const fromCells = (cells) => {
    const instances = [], keys = new Set()
    for (const c of cells ?? []) {
      const k = keyOf(c)
      if (k === null || keys.has(k)) continue
      keys.add(k)
      instances.push(c)
    }
    return { instances, keys }
  }

  // The stored population of a type that is not derived.
  const storedPopulation = (typeId) => {
    const ot = otById.get(typeId)
    if (ot) return fromCells(populations[typeId])
    const f = factById.get(typeId)
    if (f?.objectified) {
      const hasPI = findRefMode(f, facts, objectTypes) || findCompositePI(f, facts, objectTypes, constraints)
        || findInheritedPI(f, facts, objectTypes, subtypes, constraints)
      if (hasPI) return fromCells(nestedEntityMappings[typeId])
      return fromCells((factPopulations[typeId] ?? []).map(t => (Array.isArray(t) ? t.slice(0, f.roles.length) : t)))
    }
    return { instances: [], keys: new Set() }
  }

  // Stored tuples are worked out once per fact type: the data doesn't change
  // while the evaluator lives, and joins ask for them again and again.
  const storedCache = new Map()
  const storedTuples = (fact) => {
    if (!storedCache.has(fact.id)) storedCache.set(fact.id, readStoredTuples(fact))
    return storedCache.get(fact.id)
  }
  const readStoredTuples = (fact) => {
    const tuples = [], keys = new Set()
    for (const t of (tuplesOf(fact) ?? [])) {
      if (!Array.isArray(t)) continue
      const ks = fact.roles.map((_, i) => keyOf(t[i]))
      if (ks.some(k => k === null)) continue
      const k = JSON.stringify(ks)
      if (keys.has(k)) continue
      keys.add(k)
      tuples.push(t.slice(0, fact.roles.length))
    }
    return { tuples, keys }
  }

  // Tuples of a fact type by the key of their cell at one position, per
  // tuple list (they are cached, so the index lives as long as they do).
  const tupleIndexes = new WeakMap()
  const tupleIndex = (r, pos) => {
    let byPos = tupleIndexes.get(r)
    if (!byPos) { byPos = new Map(); tupleIndexes.set(r, byPos) }
    if (!byPos.has(pos)) {
      const ix = new Map()
      for (const t of r.tuples) {
        const k = keyOf(t[pos])
        if (!ix.has(k)) ix.set(k, [])
        ix.get(k).push(t)
      }
      byPos.set(pos, ix)
    }
    return byPos.get(pos)
  }

  // Instances of a type by their data value (valueKey), per instance list
  // and type list (the value of a cell depends on the variable's types).
  const valueIndexes = new WeakMap()

  // ── Evaluating formulas ──
  //
  // env: varId → { cell, key, typeIds }. failure records the first error met
  // while evaluating (a population that cannot be computed).
  const makeEval = (typing) => {
    const state = { failure: null }
    // Variables a union binds while its parts are solved: each part gives
    // them its own values, whatever value type it reads them at (a column of
    // a view holds values of several column types), so they are bound by ≈
    // and by fact atoms without a test of their own type.
    const unionVars = new Set()
    const fail = (e) => { if (!state.failure) state.failure = e }
    const domain = (typeId) => {
      const p = population(typeId)
      if (p.error) fail(p.error)
      return p.instances ?? []
    }
    const kindOf = (typeIds) => {
      const t = typeIds.find(id => valueAccess(id, ctx))
      return t ? valueAccess(t, ctx).kindName : null
    }
    // The data value of a variable: { value, raw }, value parsed under the
    // datatype of the variable's type (raw when it has none).
    const varValue = (env, id) => {
      const a = env.get(id)
      if (!a || typeof a.cell !== 'string') return undefined
      const raw = a.cell.trim()
      // A labelled null (⊥n, constraint accounting and contract checks): a
      // value nothing is known of but its identity.
      if (raw.startsWith('⊥')) return { raw, labelled: true }
      const kindName = kindOf(a.typeIds)
      if (!kindName) return { raw }
      const p = parseLiteral(raw, VALUE_KINDS[kindName])
      // (A stored value that does not read as its datatype keeps its text,
      // which ≈ compares; it has no value for anything else.)
      return 'value' in p ? { value: p.value, raw } : { raw }
    }
    // A key for the data value of a variable such that two variables are ≈
    // under the comparison's sort exactly when their keys are equal, or
    // undefined (no value, or a sort whose equality is not plain ===).
    const PLAIN = VALUE_KINDS.string.equal
    const valueKey = (env, id, sort) => {
      const v = varValue(env, id)
      if (!v) return undefined
      if (v.labelled) return `l:${v.raw}`
      if (sort == null) {
        const n = Number(v.raw)
        return v.raw !== '' && Number.isFinite(n) ? `n:${n}` : `s:${v.raw}`
      }
      if (!('value' in v) || VALUE_KINDS[sort]?.equal !== PLAIN) return undefined
      return `${typeof v.value}:${String(v.value)}`
    }
    // x ≈ w (variables) in the conjuncts with x bound and a sort whose
    // values have keys: { other: x, sort } or null.
    const eqBound = (conjuncts, id, env) => {
      for (const c of conjuncts) {
        if (c.t !== 'vcmp' || c.op !== '≈' || c.left?.t !== 'var' || c.right?.t !== 'var') continue
        const o = c.left.id === id ? c.right.id : c.right.id === id ? c.left.id : null
        if (o == null || o === id || !env.has(o)) continue
        const sort = typing.sorts.has(c) ? typing.sorts.get(c) : null
        if (sort != null && VALUE_KINDS[sort]?.equal !== PLAIN) continue
        return { other: o, sort }
      }
      return null
    }
    const valueIndex = (typeIds, sort) => {
      const instances = domain(typeIds[0])
      let byMode = valueIndexes.get(instances)
      if (!byMode) { byMode = new Map(); valueIndexes.set(instances, byMode) }
      const mode = `${typeIds.join(',')}|${sort ?? ''}`
      if (!byMode.has(mode)) {
        const ix = new Map()
        for (const cell of instances) {
          const k = valueKey(new Map([['w', { cell, key: keyOf(cell), typeIds }]]), 'w', sort)
          if (k === undefined) continue
          if (!ix.has(k)) ix.set(k, [])
          ix.get(k).push(cell)
        }
        byMode.set(mode, ix)
      }
      return byMode.get(mode)
    }
    const terms = (env) => makeTermEvaluator({
      sorts: typing.sorts, params: typing.params,
      varValue: (id) => varValue(env, id),
      holds: (f) => holds(f, env),
      aggregate: (n) => {
        const bindings = solve(n.cond, n.vars.map(v => ({ id: v.id, typeIds: [v.typeId] })), env)
        if (state.failure) return undefined
        return bindings.map(e => (n.term ? terms(e).value(n.term) : null))
      },
    })
    // A node of a closure's graph: the key of one variable's object, or the
    // list of the keys of a tuple's.
    const tcKey = (ids, e) => (ids.length === 1 ? e.get(ids[0]).key : JSON.stringify(ids.map(id => e.get(id).key)))
    // The steps of a transitive closure under env: start key → [end key].
    const steps = new WeakMap()
    const tcSteps = (n, env) => {
      if (!steps.has(n)) steps.set(n, { params: paramIds(n), byParams: new Map() })
      const s = steps.get(n)
      const pk = JSON.stringify(s.params.map(id => env.get(id)?.key ?? null))
      if (s.byParams.has(pk)) return s.byParams.get(pk)
      // Tuples of positions (one for a closure of single variables): a node
      // of the graph is the key of its object, or the list of its objects'
      // keys (tcKey).
      const { v, w } = tcParts(n)
      const adj = new Map()
      // The step's own ∃ variables solved with v̄ and w̄ (its fact atoms drive
      // the join), one witness per pair.
      let body = n.body
      const inner = []
      while (body?.t === 'exists' && !env.has(body.v.id)) { inner.push({ id: body.v.id, typeIds: [body.v.typeId] }); body = body.body }
      // A step over tuples that falls apart into parts sharing no variable,
      // each about some positions of v̄ and the same positions of w̄ (a closure
      // over pairs whose step is a step of each part at once), is a product of
      // the parts' graphs: kept as those (adj.factors), since the product may
      // have hundreds of thousands of edges where each part has a thousand.
      const factors = v.length > 1 ? tcFactors(body, v, w, inner, env) : null
      if (factors) {
        const out = new Map()
        out.factors = factors.map(f => ({ pos: f.pos, adj: stepGraph(f.body, f.pos.map(i => v[i]), f.pos.map(i => w[i]), f.inner, env) }))
        s.byParams.set(pk, out)
        return out
      }
      const g = stepGraph(body, v, w, inner, env)
      s.byParams.set(pk, g)
      return g
    }
    // The graph of a closure's step: start key → [end key], with the objects
    // of each node (adj.objs, for binding a closure's ends).
    const stepGraph = (body, v, w, inner, env) => {
      const adj = new Map()
      const own = [...v, ...w]
      const objs = new Map()
      for (const e of solve(body, [...own.map(x => ({ id: x.id, typeIds: [x.typeId] })), ...inner], env, 0, own.map(x => x.id))) {
        const from = tcKey(v.map(x => x.id), e), to = tcKey(w.map(x => x.id), e)
        if (!adj.has(from)) adj.set(from, [])
        adj.get(from).push(to)
        if (!objs.has(from)) objs.set(from, v.map(x => e.get(x.id)))
        if (!objs.has(to)) objs.set(to, w.map(x => e.get(x.id)))
      }
      adj.objs = objs
      return adj
    }
    // The parts of a step that falls apart by positions (see tcSteps), or null.
    const tcFactors = (body, v, w, inner, env) => {
      const conjuncts = body.t === 'and' ? body.args : [body]
      const ids = [...v, ...w].map(x => x.id)
      if (new Set(ids).size !== ids.length) return null
      const local = new Set([...ids, ...inner.map(x => x.id)])
      const parent = new Map([...local].map(id => [id, id]))
      const find = (id) => { while (parent.get(id) !== id) id = parent.get(id); return id }
      const varsOf = conjuncts.map(c => [...local].filter(id => JSON.stringify(c).includes(`"${id}"`)))
      if (varsOf.some(vs => !vs.length)) return null
      for (const vs of varsOf) for (const id of vs.slice(1)) parent.set(find(id), find(vs[0]))
      for (let i = 0; i < v.length; i++) parent.set(find(w[i].id), find(v[i].id))
      const groups = new Map()
      v.forEach((x, i) => { const r = find(x.id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i) })
      if (groups.size < 2) return null
      return [...groups].map(([r, pos]) => {
        const cs = conjuncts.filter((c, k) => find(varsOf[k][0]) === r)
        return { pos, body: cs.length === 1 ? cs[0] : { t: 'and', args: cs }, inner: inner.filter(x => find(x.id) === r) }
      })
    }
    // The keys a closure's step graph reaches from the node from (in one step
    // or more; with star also from itself). A product of parts (adj.factors)
    // is followed part by part, n steps in every part at once: the nodes each
    // part reaches in exactly n steps, until those sets repeat.
    const reaches = new WeakMap()
    const tcReach = (adj, from, star) => {
      if (!reaches.has(adj)) reaches.set(adj, new Map())
      const memo = reaches.get(adj), mk = `${star ? 1 : 0}${from}`
      if (!memo.has(mk)) memo.set(mk, reachOf(adj, from, star))
      return memo.get(mk)
    }
    const reachOf = (adj, from, star) => {
      const reach = new Set(star ? [from] : [])
      if (!adj.factors) {
        const todo = [from], visited = new Set([from])
        while (todo.length) for (const k of adj.get(todo.pop()) ?? []) { reach.add(k); if (!visited.has(k)) { visited.add(k); todo.push(k) } }
        return reach
      }
      const keys = JSON.parse(from)
      const partKey = (pos, ks) => (pos.length === 1 ? ks[pos[0]] : JSON.stringify(pos.map(i => ks[i])))
      let cur = adj.factors.map(f => [partKey(f.pos, keys)])
      const seen = new Set()
      for (;;) {
        cur = adj.factors.map((f, j) => [...new Set(cur[j].flatMap(k => f.adj.get(k) ?? []))].sort())
        if (cur.some(c => !c.length)) return reach
        const state = JSON.stringify(cur)
        if (seen.has(state)) return reach
        seen.add(state)
        let tuples = [new Array(keys.length)]
        adj.factors.forEach((f, j) => {
          tuples = tuples.flatMap(t => cur[j].map(k => {
            const u = t.slice()
            const ks = f.pos.length === 1 ? [k] : JSON.parse(k)
            f.pos.forEach((i, m) => { u[i] = ks[m] })
            return u
          }))
        })
        for (const t of tuples) reach.add(JSON.stringify(t))
      }
    }
    // The objects of a node of a closure's step graph (undefined when the
    // node is in none of its steps).
    const tcObjs = (adj, key) => {
      if (!adj.factors) return adj.objs.get(key)
      const keys = JSON.parse(key)
      const out = new Array(keys.length)
      for (const f of adj.factors) {
        const o = f.adj.objs.get(f.pos.length === 1 ? keys[f.pos[0]] : JSON.stringify(f.pos.map(i => keys[i])))
        if (!o) return undefined
        f.pos.forEach((i, m) => { out[i] = o[m] })
      }
      return out
    }
    // The number of nodes of a closure's step graph with a step from them.
    const tcNodes = (adj) => (adj.factors ? adj.factors.reduce((a, f) => a * f.adj.size, 1) : adj.size)
    // The nodes of a closure's step graph with a step from them.
    const tcStarts = (adj) => {
      if (!adj.factors) return [...adj.keys()]
      let tuples = [[]]
      for (const f of adj.factors) {
        tuples = tuples.flatMap(t => [...f.adj.keys()].map(k => [...t, [f.pos, f.pos.length === 1 ? [k] : JSON.parse(k)]]))
      }
      return tuples.map(parts => {
        const u = []
        for (const [pos, ks] of parts) pos.forEach((i, m) => { u[i] = ks[m] })
        return JSON.stringify(u)
      })
    }
    const tupleKeys = (factId) => {
      const r = factTuples(factId)
      if (r.error) { fail(r.error); return new Set() }
      return r.keys
    }
    // Whether a variable of typeIds can never be an instance of placeId: the
    // two lie in different type hierarchies (a warning for the rule), whose
    // identifiers may look alike but never name the same object.
    const otherHierarchy = (typeIds, placeId) => graph.fit(typeIds, placeId) === 'none'
    const holds = (n, env) => {
      switch (n.t) {
        case 'true': return true
        case 'not': return !holds(n.arg, env)
        case 'and': return n.args.every(a => holds(a, env))
        case 'or': return n.args.some(a => holds(a, env))
        case 'implies': return !holds(n.left, env) || holds(n.right, env)
        case 'iff': return holds(n.left, env) === holds(n.right, env)
        case 'forall': case 'exists': case 'count': {
          // ∃x̄ over a conjunction with fact atoms: bind x̄ from the facts'
          // tuples (solve) rather than trying every instance of their types.
          if (n.t === 'exists') {
            const vs = []
            let b = n
            while (b.t === 'exists') { vs.push({ id: b.v.id, typeIds: [b.v.typeId] }); b = b.body }
            // ∃x̄ (φ ∧ ∃ȳ ψ) is ∃x̄ȳ (φ ∧ ψ) (ȳ named nowhere else): the facts
            // inside bind x̄ too.
            b = liftExists(b, vs, env)
            const conjuncts = b.t === 'and' ? b.args : [b]
            // So does a union each part of which names one of x̄.
            const named = (p, id) => JSON.stringify(p).includes(`"${id}"`)
            if (conjuncts.some(c => (c.t === 'fact' && atomFact(ctx, c.factId) && c.args.some(id => vs.some(v => v.id === id)))
              || (c.t === 'or' && vs.some(v => c.args.every(p => named(p, v.id))))))
              return solve(b, vs, env, 1).length > 0
          }
          // ∀x̄ (∃z̄ φ → ψ) with fact atoms in φ: go through the bindings of
          // φ (solve) rather than every combination of x̄'s instances.
          if (n.t === 'forall') {
            const vs = []
            let b = n
            while (b.t === 'forall') { vs.push({ id: b.v.id, typeIds: [b.v.typeId] }); b = b.body }
            if (b.t === 'implies') {
              // ∃ inside the antecedent's conjuncts taken out too:
              // ∀x̄ (∃z̄ φ ∧ ∃w̄ ψ → χ) is read through the bindings of φ ∧ ψ.
              const zs = []
              const flat = (f) => {
                if (f.t === 'exists') { zs.push({ id: f.v.id, typeIds: [f.v.typeId] }); return flat(f.body) }
                if (f.t === 'and') return f.args.flatMap(flat)
                return [f]
              }
              const conjuncts = flat(b.left)
              const l = conjuncts.length === 1 ? conjuncts[0] : { t: 'and', args: conjuncts }
              const right = JSON.stringify(b.right)
              const all = [...vs, ...zs]
              const ids = all.map(v => v.id)
              if (new Set(ids).size === ids.length && all.every(v => !env.has(v.id)) && zs.every(z => !right.includes(`"${z.id}"`))
                && conjuncts.some(c => c.t === 'fact' && atomFact(ctx, c.factId) && c.args.some(id => vs.some(v => v.id === id)))) {
                for (const e of solve(l, all, env)) if (!holds(b.right, e)) return false
                return true
              }
            }
          }
          let count = 0
          for (const cell of domain(n.v.typeId)) {
            const inner = new Map(env).set(n.v.id, { cell, key: keyOf(cell), typeIds: [n.v.typeId] })
            const h = holds(n.body, inner)
            if (n.t === 'forall' && !h) return false
            if (n.t === 'exists' && h) return true
            if (h) count++
          }
          if (n.t === 'forall') return true
          if (n.t === 'exists') return false
          return n.op === '≤' ? count <= n.n : n.op === '≥' ? count >= n.n
            : n.op === '..' ? count >= n.n && count <= n.m : count === n.n
        }
        case 'fact': {
          const roles = atomFact(ctx, n.factId)?.roles ?? []
          if (n.args.some((id, i) => otherHierarchy(env.get(id).typeIds, roles[i]?.objectTypeId))) return false
          return tupleKeys(n.factId).has(JSON.stringify(n.args.map(id => env.get(id).key)))
        }
        case 'tc': {
          const { s: ss, t: ts } = tcParts(n)
          const from = tcKey(ss, env), to = tcKey(ts, env)
          if (n.star && from === to) return true
          const adj = tcSteps(n, env)
          if (adj.factors) return tcReach(adj, from, false).has(to)
          const seen = new Set([from]), todo = [from]
          while (todo.length) {
            for (const k of adj.get(todo.pop()) ?? []) {
              if (k === to) return true
              if (!seen.has(k)) { seen.add(k); todo.push(k) }
            }
          }
          return false
        }
        case 'type': {
          if (otherHierarchy(env.get(n.arg).typeIds, n.typeId)) return false
          const p = population(n.typeId)
          if (p.error) fail(p.error)
          return !!p.keys?.has(env.get(n.arg).key)
        }
        case 'cmp': {
          const a = env.get(n.left), b = env.get(n.right)
          const eq = a.key === b.key && !b.typeIds.some(t => otherHierarchy(a.typeIds, t))
          return n.op === '=' ? eq : !eq
        }
        case 'vcmp': return terms(env).compare(n)
        case 'dpred': return terms(env).predicate(n)
        default: return false
      }
    }

    // Every binding of the variables vs ([{ id, typeIds }]) under which the
    // formula holds. The positive fact atoms of a conjunction bind their
    // variables from the fact type's tuples; other variables range over
    // their type.
    // With limit, it stops after that many.
    // A conjunction with the ∃ of its conjuncts taken out to vs (each
    // conjunct's own bound variables, when no other part names them).
    const liftExists = (b, vs, env) => {
      const conjuncts = b.t === 'and' ? b.args : [b]
      if (!conjuncts.some(c => c.t === 'exists')) return b
      const out = []
      let lifted = false
      conjuncts.forEach((c, k) => {
        let x = c
        const ys = []
        while (x.t === 'exists') { ys.push({ id: x.v.id, typeIds: [x.v.typeId] }); x = x.body }
        if (!ys.length) { out.push(c); return }
        const rest = JSON.stringify(conjuncts.filter((_, j) => j !== k))
        if (ys.some(y => env.has(y.id) || vs.some(v => v.id === y.id) || rest.includes(`"${y.id}"`))) { out.push(c); return }
        vs.push(...ys)
        out.push(...(x.t === 'and' ? x.args : [x]))
        lifted = true
      })
      return lifted ? liftExists({ t: 'and', args: out }, vs, env) : b
    }
    // A conjunction whose atoms fall apart into parts that share no
    // variable, joined only by negations or closures (a rule asking for two
    // rows that are not connected): each part is solved on its own, one
    // binding per combination of the values the projection and those
    // conditions read, and the parts' bindings are then combined, instead
    // of solving one part again for every binding of the other.
    // The parts of a formula for the open variables ids (null when they do
    // not fall apart), cached per formula and set of open variables.
    const plans = new WeakMap()
    const planApart = (formula, ids, project) => {
      if (!plans.has(formula)) plans.set(formula, new Map())
      const cache = plans.get(formula)
      const key = ids.join(',') + '|' + project.join(',')
      if (cache.has(key)) return cache.get(key)
      let plan = null
      const conjuncts = formula.t === 'and' ? formula.args : [formula]
      const mentions = ids.length < 2 ? [] : conjuncts.map(c => {
        const text = JSON.stringify(c)
        return ids.filter(id => text.includes(`"${id}"`))
      })
      const up = new Map(ids.map(id => [id, id]))
      const find = (id) => { while (up.get(id) !== id) id = up.get(id); return id }
      const joins = (c) => c.t !== 'not' && c.t !== 'tc'
      conjuncts.forEach((c, k) => {
        if (!joins(c) || !mentions[k]) return
        for (const id of mentions[k].slice(1)) up.set(find(id), find(mentions[k][0]))
      })
      const roots = ids.length < 2 ? [] : [...new Set(ids.map(find))]
      if (roots.length >= 2) {
        const cross = conjuncts.filter((c, k) => new Set(mentions[k].map(find)).size !== 1)
        const crossText = JSON.stringify(cross)
        plan = {
          cross,
          parts: roots.map(r => {
            const own = conjuncts.filter((c, k) => mentions[k].length && mentions[k].every(id => find(id) === r))
            const pids = ids.filter(id => find(id) === r)
            const iface = pids.filter(id => project.includes(id) || crossText.includes(`"${id}"`))
            return { ids: pids, iface, body: own.length === 1 ? own[0] : { t: 'and', args: own } }
          }),
        }
      }
      cache.set(key, plan)
      return plan
    }
    const solveApart = (formula, vs, env0, project) => {
      const plan = planApart(formula, vs.filter(v => !env0.has(v.id)).map(v => v.id), project)
      if (!plan) return null
      const { cross } = plan
      const parts = []
      for (const part of plan.parts) {
        const pvs = vs.filter(v => part.ids.includes(v.id))
        const { iface } = part
        const envs = solve(part.body, pvs, env0, iface.length ? 0 : 1, iface.length ? iface : null)
        if (state.failure || !envs.length) return []
        parts.push({ ids: part.ids, envs })
      }
      const out = []
      const seen = new Set()
      const combine = (i, env) => {
        if (state.failure) return
        if (i === parts.length) {
          if (!cross.every(c => holds(c, env))) return
          const k = JSON.stringify(project.map(id => env.get(id)?.key))
          if (seen.has(k)) return
          seen.add(k)
          out.push(new Map(env))
          return
        }
        // (One binding, its variables set in turn: a copy is made only of a
        // binding that is an answer.)
        for (const e of parts[i].envs) {
          for (const id of parts[i].ids) env.set(id, e.get(id))
          combine(i + 1, env)
        }
      }
      combine(0, new Map(env0))
      return out
    }
    // A conjunction with a closure whose ends are all open variables, its
    // parameters bound: its ends bound from the closure's graph (each node
    // and what it reaches; for TC* also each tuple of the ends' types with
    // itself), then the rest solved under each such binding, instead of
    // trying every combination of the ends' objects (n² of them for a
    // closure of single variables, n⁴ over pairs).
    const closureBindings = (formula, vs, env0, limit, project) => {
      const conjuncts = formula.t === 'and' ? formula.args : [formula]
      const open = new Map(vs.filter(v => !env0.has(v.id)).map(v => [v.id, v]))
      const n = conjuncts.find(c => c.t === 'tc' && (c.args ?? []).length >= 2 && c.args.every(id => open.has(id))
        && new Set(c.args).size === c.args.length && paramIds(c).every(id => env0.has(id) || !vs.some(v => v.id === id)))
      if (!n) return null
      const { s: ss, t: ts } = tcParts(n)
      const adj = tcSteps(n, env0)
      if (state.failure) return []
      // A large graph whose ends the rule's facts bind anyway (a closure over
      // pairs may have hundreds of thousands of pairs of nodes, the facts a
      // few rows): solved from the facts, the closure tested as a condition.
      const inFacts = new Set(conjuncts.filter(c => c.t === 'fact').flatMap(c => c.args))
      if (n.args.every(id => inFacts.has(id)) && tcNodes(adj) > 1000) return null
      // The objects of a node as values of the variables ids, or null when
      // one is not of its variable's type.
      const asVars = (ids, objs) => {
        const out = []
        for (let i = 0; i < ids.length; i++) {
          const v = open.get(ids[i]), o = objs[i]
          if (!o) return null
          if (o.typeIds?.[0] !== v.typeIds[0] && !population(v.typeIds[0]).keys?.has(o.key)) return null
          out.push({ cell: o.cell, key: o.key, typeIds: v.typeIds })
        }
        return out
      }
      const starts = new Map(tcStarts(adj).map(k => [k, tcObjs(adj, k)]))
      if (n.star) {
        // (Every tuple of the ends' types reaches itself.)
        let tuples = [[]]
        for (const id of ss) tuples = tuples.flatMap(t => domain(open.get(id).typeIds[0]).map(cell => [...t, { cell, key: keyOf(cell), typeIds: open.get(id).typeIds }]))
        for (const t of tuples) { const k = ss.length === 1 ? t[0].key : JSON.stringify(t.map(o => o.key)); if (!starts.has(k)) starts.set(k, t) }
      }
      const rest = vs.filter(v => !ss.includes(v.id) && !ts.includes(v.id))
      const out = []
      const seen = project ? new Set() : null
      for (const [from, objs] of starts) {
        const sv = asVars(ss, objs)
        if (!sv) continue
        const reach = tcReach(adj, from, n.star)
        for (const to of reach) {
          const tobjs = tcObjs(adj, to)
          const tv = asVars(ts, to === from && !tobjs ? objs : tobjs)
          if (!tv) continue
          const env = new Map(env0)
          ss.forEach((id, i) => env.set(id, sv[i]))
          let clash = false
          ts.forEach((id, i) => { if (env.has(id) && env.get(id).key !== tv[i].key) clash = true; env.set(id, tv[i]) })
          if (clash) continue
          const got = rest.length || conjuncts.length > 1 ? solve(formula, rest, env, limit ? limit - out.length : 0, project) : [env]
          if (state.failure) return out
          for (const e of got) {
            if (seen) { const k = JSON.stringify(project.map(id => e.get(id)?.key)); if (seen.has(k)) continue; seen.add(k) }
            out.push(e)
            if (limit && out.length >= limit) return out
          }
        }
      }
      return out
    }
    // With project (variable ids), one binding per combination of their
    // values: once they are bound, the other variables are existential and
    // one witness is enough (a rule with many ∃ variables may have far more
    // bindings than answers).
    const solve = (formula, vs, env0 = new Map(), limit = 0, project = null) => {
      const byClosure = closureBindings(formula, vs, env0, limit, project)
      if (byClosure) return byClosure
      if (project && !limit) {
        const split = solveApart(formula, vs, env0, project)
        if (split) return split
      }
      const conjuncts = formula.t === 'and' ? formula.args : [formula]
      const atoms = conjuncts.filter(c => c.t === 'fact' && atomFact(ctx, c.factId))
      const out = []
      const typeIdsOf = new Map(vs.map(v => [v.id, v.typeIds]))
      const seen = project ? new Set() : null
      // When only some answers count (a projection, or a limit), a partial
      // binding that agrees with one tried before on every variable still
      // needed (by an atom not yet joined, the projection, or a condition
      // other than a fact or type atom) leads to nothing new: a join through
      // shared values then follows each value once rather than every chain
      // of rows to it. Type atoms are checked as their variable is bound.
      const tried = project || limit ? new Set() : null
      const typeAtoms = new Map()
      const sticky = new Set()
      if (tried) {
        for (const c of conjuncts) {
          if (c.t === 'type' && typeIdsOf.has(c.arg)) { if (!typeAtoms.has(c.arg)) typeAtoms.set(c.arg, []); typeAtoms.get(c.arg).push(c); continue }
          if (c.t === 'fact' && atomFact(ctx, c.factId)) continue
          const text = JSON.stringify(c)
          for (const v of vs) if (text.includes(`"${v.id}"`)) sticky.add(v.id)
        }
        for (const id of project ?? []) sticky.add(id)
      }
      const go = (env) => {
        if (state.failure || (limit && out.length >= limit)) return
        const open = vs.filter(v => !env.has(v.id))
        if (tried && open.length) {
          for (const [id, cs] of typeAtoms) if (env.has(id) && !cs.every(c => holds(c, env))) return
          const still = new Set(sticky)
          for (const a of atoms) if (a.args.some(id => typeIdsOf.has(id) && !env.has(id))) for (const id of a.args) still.add(id)
          const live = vs.filter(v => env.has(v.id) && still.has(v.id))
          const k = open.map(v => v.id).join(',') + '|' + JSON.stringify(live.map(v => env.get(v.id).key))
          if (tried.has(k)) return
          tried.add(k)
        }
        // A binding may split what is left into separate parts.
        if (project && !limit && env !== env0 && open.length > 1) {
          const apart = solveApart(formula, open, env, project)
          if (apart) {
            for (const e of apart) {
              const k = JSON.stringify(project.map(id => e.get(id).key))
              if (!seen.has(k)) { seen.add(k); out.push(e) }
            }
            return
          }
        }
        if (project && project.every(id => env.has(id))) {
          const k = JSON.stringify(project.map(id => env.get(id).key))
          if (seen.has(k)) return
          if (!open.length) { if (holds(formula, env)) { seen.add(k); out.push(env) } return }
          const one = solve(formula, open, env, 1)
          if (one.length) { seen.add(k); out.push(one[0]) }
          return
        }
        if (!open.length) { if (holds(formula, env)) out.push(env); return }
        // An atom joined to what is bound first (through an index), so that
        // atoms of separate parts are not scanned one inside the other.
        const pending = atoms.filter(a => a.args.some(id => typeIdsOf.has(id) && !env.has(id)))
        const atom = pending.find(a => a.args.some(id => id != null && env.has(id))) ?? pending[0]
        if (atom) {
          const fact = atomFact(ctx, atom.factId)
          const r = factTuples(atom.factId)
          if (r.error) { fail(r.error); return }
          // A variable the atom shares with what is bound already picks the
          // tuples through an index rather than a scan.
          const at = atom.args.findIndex(id => id != null && env.has(id))
          for (const t of (at < 0 ? r.tuples : tupleIndex(r, at).get(env.get(atom.args[at]).key) ?? [])) {
            const inner = new Map(env)
            let ok = true
            atom.args.forEach((id, i) => {
              if (!ok || id == null) return
              const key = keyOf(t[i])
              const had = inner.get(id)
              if (had) { if (had.key !== key) ok = false; return }
              const typeIds = typeIdsOf.get(id)
              if (!typeIds) return
              // The tuple holds a player of the role; the variable may be of
              // another type in its hierarchy.
              if (typeIds[0] !== fact.roles[i].objectTypeId && !unionVars.has(id) && !population(typeIds[0]).keys?.has(key)) { ok = false; return }
              inner.set(id, { cell: t[i], key, typeIds })
              if (tried && typeAtoms.has(id) && !typeAtoms.get(id).every(c => holds(c, inner))) ok = false
            })
            // Atoms this binding completes are checked now: the memo (tried)
            // forgets variables no pending atom needs, so a binding that
            // breaks one must not get that far.
            if (ok) for (const b of atoms) {
              if (b === atom || !b.args.some(id => id != null && !env.has(id) && inner.has(id))) continue
              if (b.args.every(id => id == null || !typeIdsOf.has(id) || inner.has(id)) && !holds(b, inner)) { ok = false; break }
            }
            if (ok) go(inner)
          }
          return
        }
        // A union every part of which binds an open variable: the values
        // its parts give it (each part solved on its own), together with
        // the other open variables every part names (the key values of an
        // object with a composite identifier: bound in one go, since a
        // part reads them together).
        for (const w of open) {
          const names = (p, id) => JSON.stringify(p).includes(`"${id}"`)
          const u = conjuncts.find(c => c.t === 'or' && c.args.every(p => names(p, w.id)))
          if (!u) continue
          const ws = open.filter(x => u.args.every(p => names(p, x.id)))
          const answers = new Map()
          const added = ws.filter(x => !unionVars.has(x.id))
          added.forEach(x => unionVars.add(x.id))
          for (const p of u.args) {
            let body = p
            const pvs = [...ws]
            while (body.t === 'exists') { pvs.push({ id: body.v.id, typeIds: [body.v.typeId] }); body = body.body }
            for (const e of solve(body, pvs, env, 0, ws.map(x => x.id))) {
              if (!ws.every(x => e.has(x.id))) continue
              answers.set(JSON.stringify(ws.map(x => e.get(x.id).key)), ws.map(x => e.get(x.id).cell))
            }
            if (state.failure) break
          }
          added.forEach(x => unionVars.delete(x.id))
          if (state.failure) return
          for (const cells of answers.values()) {
            const next = new Map(env)
            ws.forEach((x, i) => next.set(x.id, { cell: cells[i], key: keyOf(cells[i]), typeIds: x.typeIds }))
            go(next)
          }
          return
        }
        if (openTypes || unionVars.size) {
          for (const w of open) {
            if (!openTypes?.has(w.typeIds[0]) && !unionVars.has(w.id)) continue
            const other = eqPartner(conjuncts, w.id, env)
            if (other === undefined) continue
            go(new Map(env).set(w.id, { cell: other.cell, key: keyOf(other.cell), typeIds: w.typeIds }))
            return
          }
        }
        // A variable that x ≈ w makes equal to a bound one: only the
        // instances with that value, through an index.
        for (const w of open) {
          const hit = eqBound(conjuncts, w.id, env)
          if (!hit) continue
          const want = valueKey(env, hit.other, hit.sort)
          if (want === undefined) continue
          for (const cell of valueIndex(w.typeIds, hit.sort).get(want) ?? []) go(new Map(env).set(w.id, { cell, key: keyOf(cell), typeIds: w.typeIds }))
          return
        }
        // Open variables last: another variable may bind them.
        const v = (openTypes && open.find(w => !openTypes.has(w.typeIds[0]))) || open[0]
        for (const cell of domain(v.typeIds[0])) go(new Map(env).set(v.id, { cell, key: keyOf(cell), typeIds: v.typeIds }))
      }
      go(env0)
      return out
    }
    return { holds, solve, terms, varValue, state }
  }

  // ── Derived subtypes ──

  // The instances a derivation rule yields for derived type typeId.
  const derive = (ot) => {
    const typing = { sorts: new Map(), params: new Map() }
    const errors = checkRule(ot.derivationRule, ot.id, data, ctx, typing).filter(i => i.severity === 'error')
    if (errors.length) return { error: `${errors[0].message}.` }
    const rule = upgradeRule(ot.derivationRule)
    const supers = directSupertypes(ot.id, subtypes)
    if (!supers.length) return deriveByReference(ot, rule, typing)
    const superPops = supers.map(population)
    const bad = superPops.find(p => p.error)
    if (bad) return { error: bad.error }
    // Candidates: instances in every direct supertype, in the first one's order.
    const candidates = superPops[0].instances.filter(c => superPops.every(p => p.keys.has(keyOf(c))))
    const once = () => {
      const ev = makeEval(typing)
      const instances = [], keys = new Set()
      for (const cell of candidates) {
        const key = keyOf(cell)
        if (ev.holds(rule, new Map([[SUBJECT, { cell, key, typeIds: supers }]]))) {
          instances.push(cell)
          keys.add(key)
        }
        if (ev.state.failure) return { error: ev.state.failure }
      }
      return { instances, keys }
    }
    // A semi-derived subtype that uses itself: iterate from the stored
    // population, which the rule sees through population().
    if (ot.derivation !== 'semiDerived' || !JSON.stringify(rule).includes(JSON.stringify(ot.id))) return once()
    const had = cache.has(ot.id), before = cache.get(ot.id)
    const stored = had ? before : storedPopulation(ot.id)
    if (stored.error) return stored
    let current = stored, r
    for (;;) {
      cache.set(ot.id, current)
      r = once()
      if (r.error) break
      const next = fromCells([...current.instances, ...r.instances])
      if (next.keys.size === current.keys.size) break
      current = next
    }
    if (had) cache.set(ot.id, before)
    else cache.delete(ot.id)
    return r
  }

  // An entity type created through its reference scheme: every answer of the
  // rule (its free variables are the reference values) is an instance, the
  // value itself for a reference mode, the list of the parts' cells for a
  // composite identifier. A semi-derived one adds them to its stored
  // population; when its rule uses itself, until nothing new follows.
  const deriveByReference = (ot, rule, typing) => {
    const parts = referenceParts(ot.id, data)
    let body = rule
    const bound = []
    while (body?.t === 'exists') { bound.push({ id: body.v.id, typeIds: [body.v.typeId] }); body = body.body }
    const once = () => {
      const ev = makeEval(typing)
      const envs = ev.solve(body, [...parts.map(p => ({ id: p.id, typeIds: [p.typeId] })), ...bound], new Map(), 0, parts.map(p => p.id))
      if (ev.state.failure) return { error: ev.state.failure }
      return fromCells(envs.map(env => {
        const cells = parts.map(p => env.get(p.id)?.cell)
        return parts.length === 1 && parts[0].refMode ? cells[0] : cells
      }))
    }
    if (ot.derivation !== 'semiDerived' || !JSON.stringify(rule).includes(JSON.stringify(ot.id))) return once()
    const had = cache.has(ot.id), before = cache.get(ot.id)
    let current = had ? before : storedPopulation(ot.id), r
    for (;;) {
      cache.set(ot.id, current)
      r = once()
      if (r.error) break
      const next = fromCells([...current.instances, ...r.instances])
      if (next.keys.size === current.keys.size) break
      current = next
    }
    if (had) cache.set(ot.id, before)
    else cache.delete(ot.id)
    return r
  }

  // The tuples of an identifying fact type of a fully derived entity type
  // created through its reference scheme, from the derived population.
  const derivedIdentifier = new Map()   // fact id → [{ ot, parts }]
  for (const ot of objectTypes) {
    if (ot.derivation !== 'derived' || directSupertypes(ot.id, subtypes).length) continue
    const parts = referenceParts(ot.id, data)
    for (const fid of new Set((parts ?? []).map(p => p.factId)))
      derivedIdentifier.set(fid, [...(derivedIdentifier.get(fid) ?? []), { ot, parts }])
  }
  const identTuplesCache = new Map()
  const identTuples = (fact) => {
    if (identTuplesCache.has(fact.id)) return identTuplesCache.get(fact.id)
    const tuples = [], keys = new Set()
    for (const { ot, parts } of derivedIdentifier.get(fact.id)) {
      const p = population(ot.id)
      if (p.error) return p
      for (const cell of p.instances) {
        const t = Array(fact.roles.length).fill(null)
        parts.forEach((part, i) => {
          if (part.factId !== fact.id) return
          t[part.entityRoleIndex] = cell
          t[part.roleIndex] = part.refMode ? cell : cell[i]
        })
        const ks = t.map(keyOf)
        if (ks.some(k => k === null)) continue
        const k = JSON.stringify(ks)
        if (keys.has(k)) continue
        keys.add(k)
        tuples.push(t)
      }
    }
    const r = { tuples, keys }
    identTuplesCache.set(fact.id, r)
    return r
  }

  // ── Derived fact types ──

  // What the rule of a derived or semi-derived fact type yields:
  //   { tuples, keys, computed: Map(typeId → [cell]), failures: [{ tuple, message }] }
  // computed: the objects of computed roles that are not in the stored
  // population of their type; failures: bindings whose term has no value.
  const deriveFact = (fact) => {
    const typing = { sorts: new Map(), params: new Map() }
    const errors = checkFactRule(fact, data, ctx, typing).filter(i => i.severity === 'error')
    if (errors.length) return { error: `${errors[0].message}.` }
    const parts = factRuleParts(fact)
    // A semi-derived fact type that uses itself: iterate from the stored
    // tuples, which the rule sees through factTuples().
    if (fact.derivation === 'semiDerived' && !fixpoint.has(fact.id) && JSON.stringify(parts.body).includes(JSON.stringify(fact.id))) {
      const stored = storedTuples(fact)
      let current = stored, r
      for (;;) {
        fixpoint.set(fact.id, current)
        r = deriveFact(fact)
        if (r.error) break
        const tuples = [...current.tuples], keys = new Set(current.keys)
        for (const t of r.tuples) {
          const k = JSON.stringify(t.map(keyOf))
          if (!keys.has(k)) { keys.add(k); tuples.push(t) }
        }
        if (keys.size === current.keys.size) break
        current = { tuples, keys }
      }
      fixpoint.delete(fact.id)
      return r
    }
    const ev = makeEval(typing)
    const bindings = ev.solve(parts.body, [...parts.selected, ...parts.extra], new Map(), 0, parts.eqs.length ? null : parts.selected.map(v => v.id))
    if (ev.state.failure) return { error: ev.state.failure }

    // The cell of a computed value in the stored population of a type, or a
    // new one.
    const known = new Map()
    const cellFor = (typeId, kindName, text) => {
      if (!known.has(typeId)) known.set(typeId, storedPopulation(typeId).instances.filter(c => typeof c === 'string'))
      const kind = kindName ? VALUE_KINDS[kindName] : null
      const p = kind ? parseLiteral(text, kind) : null
      const found = known.get(typeId).find(c => {
        if (!kind || !('value' in p)) return c.trim() === text
        const q = parseLiteral(c, kind)
        return 'value' in q && kind.equal(q.value, p.value)
      })
      return { cell: found ?? text, isNew: found === undefined }
    }

    const tuples = [], keys = new Set(), computed = new Map(), failures = []
    for (const env of bindings) {
      const cells = new Map(parts.selected.map(v => [v.id, env.get(v.id).cell]))
      let ok = true
      for (const { varId, eq } of parts.eqs) {
        const role = parts.roles.find(r => r.id === varId)
        const typeId = role.typeIds[0]
        const kindName = valueAccess(typeId, ctx)?.kindName ?? null
        const ys = typing.sorts.get(eq.left), ts = typing.sorts.get(eq.right)
        const t = ev.terms(env)
        let text
        // A labelled null (accounting) read as it is: its value is itself.
        const lv = eq.right.t === 'var' ? ev.varValue(env, eq.right.id) : null
        if (lv?.labelled) text = lv.raw
        else if (ys == null || ts == null) text = eq.right.t === 'var' ? ev.varValue(env, eq.right.id)?.raw : undefined
        else {
          const v = t.value(eq.right)
          text = v === undefined ? undefined : valueText(v, ys)
        }
        if (text === undefined) {
          failures.push({ cells: parts.selected.map(v => env.get(v.id).cell), roleId: role.roleId,
            message: `the term of ${ctx.typeName(typeId)} has no value` })
          ok = false
          break
        }
        const { cell, isNew } = cellFor(typeId, kindName, text)
        cells.set(varId, cell)
        if (isNew) {
          if (!computed.has(typeId)) computed.set(typeId, [])
          if (!computed.get(typeId).includes(cell)) computed.get(typeId).push(cell)
        }
      }
      if (ev.state.failure) return { error: ev.state.failure }
      if (!ok) continue
      const tuple = parts.roles.map(r => cells.get(r.id))
      const k = JSON.stringify(tuple.map(keyOf))
      if (keys.has(k)) continue
      keys.add(k)
      tuples.push(tuple)
    }
    return { tuples, keys, computed, failures }
  }

  // The rule's result for a derived or semi-derived fact type, cached.
  const derivedFact = (factId) => {
    if (factCache.has(factId)) return factCache.get(factId)
    const fact = factById.get(factId)
    if (!fact) return { error: 'Unknown fact type.' }
    const mark = `fact:${factId}`
    if (visiting.has(mark))
      return { error: `The derivation rules of ${factLabel(fact)} and the types it depends on refer to each other` }
    visiting.add(mark)
    const r = deriveFact(fact)
    visiting.delete(mark)
    factCache.set(factId, r)
    return r
  }

  // The tuples of an implied link '<factId>_il_<i>' of a nested fact type:
  // (nesting instance, player of role i) for every fact of the nested fact type.
  const linkTuples = (link) => {
    const [factId, i] = link.id.split('_il_')
    const fact = factById.get(factId)
    const tuples = [], keys = new Set()
    ;(tuplesOf(fact) ?? []).forEach((row, rowIndex) => {
      if (!Array.isArray(row)) return
      const pair = [tuplesOf.nestingInstance(fact, row, rowIndex), row[Number(i)]]
      const ks = pair.map(c => (c == null ? null : keyOf(c)))
      if (ks.some(k => k === null)) return
      const k = JSON.stringify(ks)
      if (keys.has(k)) return
      keys.add(k)
      tuples.push(pair)
    })
    return { tuples, keys }
  }

  // The tuples of any fact type: computed for a (fully) derived one, stored
  // otherwise.
  function factTuples(factId) {
    if (fixpoint.has(factId)) return fixpoint.get(factId)
    const fact = factById.get(factId)
    if (!fact) {
      const link = ctx.linkById.get(factId)
      return link ? linkTuples(link) : { tuples: [], keys: new Set() }
    }
    if (fact.derivation === 'derived') return derivedFact(factId)
    if (derivedIdentifier.has(factId)) return identTuples(fact)
    return storedTuples(fact)
  }

  // The (fully) derived fact types that compute objects for typeId: the type
  // of a computed role is typeId, a subtype of it, or an entity type
  // identified by values of typeId.
  const computingFacts = (typeId) => facts.filter(f => f.derivation === 'derived' && f.derivationRule?.terms
    && f.roles.some(r => Object.prototype.hasOwnProperty.call(f.derivationRule.terms, r.id) && r.objectTypeId
      && (graph.up(r.objectTypeId).has(typeId) || valueAccess(r.objectTypeId, ctx)?.via?.valueTypeId === typeId)))

  // The objects derived fact types add to the population of typeId.
  const computedObjects = (typeId) => {
    const cells = []
    for (const f of computingFacts(typeId)) {
      const r = derivedFact(f.id)
      if (r.error) return { error: r.error }
      for (const [t, cs] of r.computed) {
        if (graph.up(t).has(typeId) || valueAccess(t, ctx)?.via?.valueTypeId === typeId) cells.push(...cs)
      }
    }
    return { cells }
  }

  const factLabel = (fact) => readingLabel(fact, (i) => ctx.typeName(fact.roles[i].objectTypeId))

  // Population of any type: computed for a (fully) derived type, stored
  // otherwise, plus the objects derived fact types compute for it. A
  // semi-derived type's population is the stored one.
  function population(typeId) {
    if (cache.has(typeId)) return cache.get(typeId)
    const mark = `type:${typeId}`
    if (visiting.has(mark))
      return { error: `The derivation rules of ${ctx.typeName(typeId)} and the types it depends on refer to each other` }
    visiting.add(mark)
    const ot = otById.get(typeId)
    let p = ot?.derivation === 'derived' ? derive(ot) : storedPopulation(typeId)
    if (!p.error) {
      const extra = computedObjects(typeId)
      if (extra.error) p = { error: extra.error }
      else if (extra.cells.length) p = fromCells([...p.instances, ...extra.cells])
    }
    visiting.delete(mark)
    cache.set(typeId, p)
    return p
  }

  // What the rule of a derived or semi-derived type yields.
  const derived = (typeId) => {
    const ot = otById.get(typeId)
    if (!ot) return { error: 'Unknown type.' }
    if (ot.derivation === 'derived') return population(typeId)
    const mark = `type:${typeId}`
    if (visiting.has(mark)) return { error: 'cycle' }
    visiting.add(mark)
    const p = derive(ot)
    visiting.delete(mark)
    return p
  }

  // ── Queries of external constraints ──

  // The tuples of a query in rule form (query.js): { keys, values, counts,
  // bindings } or { error }. values holds one cell per tuple of the free
  // variables (the cell itself for a single position), keys their projCellKey
  // strings, counts the number of bindings of all variables per tuple, and
  // bindings every binding (varId → cell). The ∃ block at the top is solved
  // together with the free variables, so its fact atoms drive the join.
  const queryResult = (rule, typing = { sorts: new Map(), params: new Map() }) => {
    let body = rule.body
    const bound = []
    while (body?.t === 'exists') { bound.push(body.v); body = body.body }
    const ev = makeEval(typing)
    const heads = [...rule.free, ...(rule.target ? [rule.target] : [])]
    const envs = ev.solve(body, [...heads, ...bound].map(v => ({ id: v.id, typeIds: [v.typeId] })))
    if (ev.state.failure) return { error: ev.state.failure }
    const keys = new Set(), values = [], counts = new Map(), bindings = []
    for (const env of envs) {
      const cells = rule.free.map(f => env.get(f.id).cell)
      const norms = cells.map(c => projCellKey(c))
      if (norms.some(n => n === null)) continue
      const key = JSON.stringify(norms.length === 1 ? norms[0] : norms)
      counts.set(key, (counts.get(key) ?? 0) + 1)
      if (!keys.has(key)) { keys.add(key); values.push(cells.length === 1 ? cells[0] : cells) }
      bindings.push(new Map([...env].map(([id, a]) => [id, a.cell])))
    }
    return { keys, values, counts, bindings }
  }

  // A closed formula (a formula constraint): { holds, counterexamples } or
  // { error }. Its leading ∀ variables are solved for where the rest fails,
  // which gives the counterexamples ([Map varId → cell], at most limit).
  // The bindings of vs under which body is false. For φ → ψ with fact atoms
  // in φ (under ∃z̄), the bindings of φ without ψ, rather than every
  // combination of vs's instances.
  const counterexamplesOf = (ev, body, vs) => {
    if (body.t === 'implies') {
      // ∃ in the antecedent, also inside its conjuncts, taken out:
      // ∀x̄ (∃z̄ φ ∧ ∃w̄ ψ → χ) is read through the bindings of φ ∧ ψ.
      const zs = []
      const flat = (f) => {
        if (f.t === 'exists') { zs.push({ id: f.v.id, typeIds: [f.v.typeId] }); return flat(f.body) }
        if (f.t === 'and') return f.args.flatMap(flat)
        return [f]
      }
      const conjuncts = flat(body.left)
      const l = conjuncts.length === 1 ? conjuncts[0] : { t: 'and', args: conjuncts }
      const ids = zs.map(z => z.id)
      const right = JSON.stringify(body.right)
      if (new Set(ids).size === ids.length && zs.every(z => !right.includes(`"${z.id}"`) && !vs.some(v => v.id === z.id))
        && conjuncts.some(c => c.t === 'fact' && atomFact(ctx, c.factId) && c.args.some(id => vs.some(v => v.id === id)))) {
        const out = [], seen = new Set()
        for (const env of ev.solve(l, [...vs, ...zs])) {
          const k = JSON.stringify(vs.map(v => env.get(v.id)?.key))
          if (seen.has(k)) continue
          seen.add(k)
          if (!ev.holds(body.right, env)) out.push(env)
          if (ev.state.failure) break
        }
        return out
      }
    }
    return ev.solve({ t: 'not', arg: body }, vs)
  }
  const closedFormula = (rule, typing = { sorts: new Map(), params: new Map() }, limit = 5) => {
    const ev = makeEval(typing)
    let body = rule
    const vs = []
    while (body?.t === 'forall') { vs.push(body.v); body = body.body }
    if (!vs.length) {
      const h = ev.holds(body, new Map())
      return ev.state.failure ? { error: ev.state.failure } : { holds: h, counterexamples: [] }
    }
    const envs = counterexamplesOf(ev, body, vs.map(v => ({ id: v.id, typeIds: [v.typeId] })))
    if (ev.state.failure) return { error: ev.state.failure }
    return { holds: envs.length === 0, total: envs.length, vars: vs,
      counterexamples: envs.slice(0, limit).map(env => new Map(vs.map(v => [v.id, env.get(v.id)?.cell]))) }
  }

  return { data, population, derived, derivedFact, factTuples, storedTuples, keyOf, ctx, queryResult, closedFormula }
}

// The population a derived type's or fact type's rule gives (as ev.derived
// and ev.derivedFact do), in the cells of the data: evaluated on the copy
// when a subtype with an identifier of its own is about (ownIdentified),
// and turned back into its own cells.
export function derivedInOwnCells(data, id) {
  const T = ownIdentified(data)
  const ev = makePopulationEvaluator(T ? T.state : data)
  const fact = (data.facts ?? []).find(f => f.id === id)
  const r = fact ? ev.derivedFact(id) : ev.derived(id)
  if (!T || r.error) return r
  const { backOf } = T.cellsBack(T.state)
  if (!fact) {
    const instances = r.instances.flatMap(c => backOf(id, c))
    return { ...r, instances, keys: new Set(instances.map(keyOf)) }
  }
  const tuples = r.tuples.flatMap(t => t.reduce((acc, c, i) => acc.flatMap(a => backOf(fact.roles[i].objectTypeId, c).map(x => [...a, x])), [[]]))
  return { ...r, tuples, keys: new Set(tuples.map(t => JSON.stringify(t.map(keyOf)))) }
}

// The data with the populations of derived types and fact types replaced by
// their computed ones (left as stored when a rule can't be evaluated), and the
// objects that derived fact types compute added to the populations of their
// types, for population validation.
// report, if given, collects what could not be computed: report.errors
// (element id → message) and report.failures (fact id → [{ tuple, message }]).
// With only (a set of ids), just those derived elements (what they read is
// still derived as far as needed).
export function withDerivedPopulations(data, report = null, { only = null } = {}) {
  const derivedTypes = (data.objectTypes ?? []).filter(o => o.derivation === 'derived' && (!only || only.has(o.id)))
  const derivedFacts = (data.facts ?? []).filter(f => f.derivation === 'derived' && (!only || only.has(f.id)))
  if (!derivedTypes.length && !derivedFacts.length) return data
  const T = ownIdentified(data)
  if (T) {
    // On the copy, then back: the derived elements' populations (and the
    // value types computed values join) in the own cells.
    const r = withDerivedPopulations(T.state, report, { only })
    const b = T.back(r)
    const base = canonicalizePopulationData(data)
    const values = new Set((data.objectTypes ?? []).filter(o => o.kind === 'value').map(o => o.id))
    const populations = { ...(base.populations ?? {}) }, factPopulations = { ...(base.factPopulations ?? {}) }
    for (const o of derivedTypes) { if (b.populations[o.id]?.length) populations[o.id] = b.populations[o.id]; else delete populations[o.id] }
    for (const id of values) if (b.populations[id]) populations[id] = b.populations[id]
    for (const f of derivedFacts) { if (b.factPopulations[f.id]?.length) factPopulations[f.id] = b.factPopulations[f.id]; else delete factPopulations[f.id] }
    const subtypeMappings = { ...(base.subtypeMappings ?? {}) }
    for (const st of data.subtypes ?? []) if (derivedTypes.some(o => o.id === st.subId) && b.subtypeMappings[st.id]) subtypeMappings[st.id] = b.subtypeMappings[st.id]
    return { ...base, populations, factPopulations, subtypeMappings }
  }
  const ev = makePopulationEvaluator(data)
  const populations = { ...(ev.data.populations ?? {}) }
  const factPopulations = { ...(ev.data.factPopulations ?? {}) }
  const pctx = { facts: data.facts ?? [], objectTypes: data.objectTypes ?? [], subtypes: data.subtypes ?? [], constraints: data.constraints ?? [] }
  for (const ot of derivedTypes) {
    const p = ev.population(ot.id)
    if (p.error) { report?.errors?.set(ot.id, String(p.error?.message ?? p.error)); continue }
    if (p.instances.length) populations[ot.id] = p.instances
    else delete populations[ot.id]
    // Its reference values join their value types, as an entered
    // instance's would.
    if (!directSupertypes(ot.id, data.subtypes ?? []).length)
      for (const c of p.instances) propagateValueToPlayer(populations, factPopulations, ot.id, c, pctx, true)
  }
  for (const f of derivedFacts) {
    const r = ev.derivedFact(f.id)
    if (r.error) { report?.errors?.set(f.id, String(r.error?.message ?? r.error)); continue }
    if (r.failures?.length) report?.failures?.set(f.id, r.failures)
    if (r.tuples.length) factPopulations[f.id] = r.tuples
    else delete factPopulations[f.id]
    // A computed object joins its type, as an entered one would (with its
    // supertypes and the value type of its reference mode).
    for (const [typeId, cells] of r.computed)
      for (const c of cells) propagateValueToPlayer(populations, factPopulations, typeId, c, pctx, true)
  }
  return { ...ev.data, populations, factPopulations }
}

// Population issues of semi-derived types: instances the rule derives that
// the stored population lacks.
export function semiDerivedPopulationIssues(data) {
  const T = ownIdentified(data)
  if (T) data = T.state
  const semi = (data.objectTypes ?? []).filter(o => o.derivation === 'semiDerived' && o.derivationRule)
  if (!semi.length) return []
  const ev = makePopulationEvaluator(data)
  const issues = []
  for (const ot of semi) {
    const p = ev.derived(ot.id)
    if (p.error) continue
    const stored = ev.population(ot.id)
    for (const cell of p.instances) {
      if (stored.keys.has(ev.keyOf(cell))) continue
      issues.push({
        kind: 'semiDerivedMissing', elementId: ot.id, otId: ot.id,
        message: `${formatCell(cell)} satisfies the derivation rule, so it must be a ${ot.name || 'instance'}`,
      })
    }
  }
  return issues
}

// Population issues of derived and semi-derived fact types: bindings for
// which a term has no value, and, for semi-derived ones, derived facts that
// the stored population lacks.
export function derivedFactPopulationIssues(data) {
  const T = ownIdentified(data)
  if (T) data = T.state
  const ruled = (data.facts ?? []).filter(f => (f.derivation === 'derived' || f.derivation === 'semiDerived') && f.derivationRule)
  if (!ruled.length) return []
  const ev = makePopulationEvaluator(data)
  const issues = []
  for (const f of ruled) {
    const r = ev.derivedFact(f.id)
    if (r.error) continue
    for (const x of r.failures) {
      issues.push({
        kind: 'derivedFactUndefined', elementId: f.id, factId: f.id,
        message: `For ${x.cells.map(formatCell).join(', ')} the condition of the derivation rule holds, but ${x.message}`,
      })
    }
    if (f.derivation !== 'semiDerived') continue
    const stored = ev.storedTuples(f)
    for (const t of r.tuples) {
      if (stored.keys.has(JSON.stringify(t.map(ev.keyOf)))) continue
      issues.push({
        kind: 'semiDerivedMissing', elementId: f.id, factId: f.id, tuple: t,
        message: `${formatCell(t)} is derived by the rule, so it must be in the population`,
      })
    }
  }
  return issues
}

// Population issues of formula constraints: the formula is false, with the
// values of its leading ∀ variables for which it fails. With only (a list of
// constraints), only those are checked; data.constraints still serves the
// evaluator (preferred identifiers give the tuples of identifying facts).
export function formulaConstraintPopulationIssues(data, only) {
  const T = ownIdentified(data)
  if (T) { only = only?.map(c => T.state.constraints.find(x => x.id === c.id) ?? c); data = T.state }
  const fcs = (only ?? data.constraints ?? []).filter(c => isFormulaConstraint(c) && c.rule)
  if (!fcs.length) return []
  const ev = makePopulationEvaluator(data)
  const ctx = makeContext(data)
  const issues = []
  for (const c of fcs) {
    const typing = { sorts: new Map(), params: new Map() }
    if (checkFormulaConstraint(c, data, ctx, typing).some(i => i.severity === 'error')) continue
    const rule = upgradeRule(c.rule)
    const r = ev.closedFormula(rule, typing)
    if (r.error || r.holds) continue
    const nss = c.owlSource ? (data.namespaces ?? []) : null
    const dflt = nss && (data.schemas ?? []).find(sc => sc.id === c.schemaId)?.namespaceId
    const name = (nss && constraintLabel(c, nss, dflt)) || (c.name ? `Formula constraint ${c.name}` : 'The formula constraint')
    if (!r.counterexamples.length) {
      issues.push({ kind: 'formulaViolated', elementId: c.id, constraintId: c.id, message: `${name} does not hold for this population` })
      continue
    }
    for (const ce of r.counterexamples) {
      let vals = r.vars.map(v => `${ctx.typeName(v.typeId)} ${formatCell(ce.get(v.id))}`).join(', ')
      if (nss) vals = shortIris(vals, nss, dflt)
      issues.push({ kind: 'formulaViolated', elementId: c.id, constraintId: c.id, message: `${name} fails for ${vals}` })
    }
    if (r.total > r.counterexamples.length)
      issues.push({ kind: 'formulaViolated', elementId: c.id, constraintId: c.id, message: `${name} fails ${r.total - r.counterexamples.length} more times` })
  }
  return issues
}

export function formatCell(v) {
  return Array.isArray(v) ? `(${v.map(formatCell).join(', ')})` : `"${v}"`
}
