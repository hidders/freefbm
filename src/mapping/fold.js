// Fold (workbench step 12; workbench doc, Hard parts 8 "derive, then fold").
//
// A schema on one side of a mapping is refined by adding derived types and
// fact types whose rules stay in the mapping fragment: ∃, ∧, fact and type
// atoms, and value constants. Fold composes those rules with the mapping:
//   1. unfold: each atom of a derived element's rule is replaced by the other
//      side of the mapping rule that maps that atom alone (an "atomic" rule:
//      one fact type, or one entity type, between reference values), its
//      frontier variables joined through the reference values of the rule's
//      variables. The result, with the derived element's own pattern on its
//      side, is a new mapping rule;
//   2. promote: the derived elements become ordinary ones, keeping the
//      population their rules gave;
//   3. remove the originals they replace: a fact type the rules used goes only
//      if it can be recovered from the rest. Because the rules are
//      correspondences, that is checked by running the mapping without the
//      original's rules there and back on a generic population of the other
//      side (the frozen other side of those rules, closed under that side's
//      constraints, accounting.js): everything must come back.
//
// planFold(state, mapping) works out what Fold would do (no changes); the
// store's foldMapping applies a plan as one undo step.
//
//   plan: {
//     side: 'source' | 'target',             where the derived elements are
//     items: [{ id, kind: 'type'|'fact', name, rule | null, error | null, issues }],
//     candidates: [{ factId, name, usedBy: [id], recoverable, reason }],
//     mapping,                               the mapping with the new rules
//   }

import { asSide, expandSide, sideContext, sideSchemaId, SIDES, checkRule, readingName, treeToSide } from './mapping.js'
import { schemeOf, prepareRun, executeRun } from './runMapping.js'
import { worldOf, genericPopulation, accountingSteps, relationalLabel, entriesOf } from './accounting.js'
import { asGraphical } from './recognise.js'
import { formulaToRule } from '../logic/formulaToRule.js'
import { formulaToString } from '../logic/renderFormula.js'
import { upgradeRule, directSupertypes, referenceParts, SUBJECT } from '../logic/derivationRule.js'
import { factRuleParts, isDerivedFact } from '../logic/factDerivation.js'
import { makePopulationEvaluator, derivedInOwnCells } from '../logic/derivedPopulation.js'
import { withInheritedIdentifiers } from './inheritedIdentifiers.js'
import { projCellKey } from '../utils/populationValidation.js'
import { uid, mkConstraint } from '../store/storeHelpers.js'
import { valueKindName } from '../utils/datatypeValues.js'
import { withImplicitRules } from './sameModel.js'
import { formulaKey } from '../rdf/keys.js'

const other = (side) => (side === 'source' ? 'target' : 'source')
const keyOf = (cell) => JSON.stringify(projCellKey(cell))
class FoldError extends Error {}

const elsOf = (ctx) => ({ objectTypes: ctx.objectTypes, facts: ctx.facts, subtypes: ctx.subtypes, constraints: ctx.constraints })

// The value types at the leaves of a type's reference scheme, in order: the
// type itself for a value type. Null when it has none we can follow.
export function keyLeaves(typeId, ctx, els, depth = 0) {
  // (An objectified fact type is identified through its implied links.)
  const t = ctx.otById.get(typeId) ?? (ctx.factById.get(typeId)?.objectified ? ctx.factById.get(typeId) : null)
  if (!t || depth > 6) return null
  if (t.kind === 'value') return [typeId]
  const sch = schemeOf(typeId, els)
  if (sch?.kind === 'refMode') return [sch.rm.vtId]
  if (sch?.kind !== 'composite') return null
  const out = []
  for (const p of sch.parts) {
    const player = ctx.factById.get(p.factId)?.roles[p.roleIndex]?.objectTypeId
    const sub = keyLeaves(player, ctx, els, depth + 1)
    if (!sub) return null
    out.push(...sub)
  }
  return out
}

// The parts of a scheme with the range of leaves each covers.
export function schemeParts(typeId, ctx, els) {
  const sch = schemeOf(typeId, els)
  if (sch?.kind === 'refMode') return [{ factId: sch.rm.factId, entityRoleIndex: 1 - sch.rm.vtRoleIndex, roleIndex: sch.rm.vtRoleIndex, player: sch.rm.vtId, from: 0, n: 1 }]
  if (sch?.kind !== 'composite') return null
  let from = 0
  return sch.parts.map(p => {
    const player = ctx.factById.get(p.factId)?.roles[p.roleIndex]?.objectTypeId
    const n = keyLeaves(player, ctx, els)?.length ?? 1
    const out = { ...p, player, from, n }
    from += n
    return out
  })
}

// Keys said as formulas (an RDF schema's HasKey axioms, rdf/keys.js) of a
// type or its supertypes, nearest first, each as scheme parts like
// schemeParts' ({ factId, entityRoleIndex, roleIndex, player, from, n }).
const formulaKeyCache = new WeakMap()
export function formulaKeyParts(typeId, ctx, els) {
  const cons = els.constraints ?? []
  let byType = formulaKeyCache.get(cons)
  if (!byType) {
    byType = new Map()
    for (const c of cons) {
      if (c.constraintType !== 'formula' || c.deontic || !c.rule) continue
      const k = formulaKey(c.rule)
      if (!k) continue
      if (!byType.has(k.typeId)) byType.set(k.typeId, [])
      byType.get(k.typeId).push(k.parts)
    }
    formulaKeyCache.set(cons, byType)
  }
  const out = []
  const order = [typeId, ...supertypesOf(typeId, els)]
  for (const t of order) for (const parts of byType.get(t) ?? []) {
    let from = 0, ok = true
    const ps = parts.map(({ factId, end }) => {
      const f = ctx.factById.get(factId)
      const player = f?.roles[1 - end]?.objectTypeId
      if (!f || f.roles.length !== 2 || !player) ok = false
      const n = ok ? (keyLeaves(player, ctx, els)?.length ?? 1) : 1
      const q = { factId, entityRoleIndex: end, roleIndex: 1 - end, player, from, n }
      from += n
      return q
    })
    if (ok) out.push(ps)
  }
  return out
}

// All supertypes of a type.
function supertypesOf(typeId, els) {
  const out = new Set(), todo = [typeId]
  while (todo.length) {
    const t = todo.pop()
    for (const st of els.subtypes ?? []) if (st.subId === t && !out.has(st.superId)) { out.add(st.superId); todo.push(st.superId) }
  }
  return out
}

// ── Atomic rules ─────────────────────────────────────────────────────────────

// What one side of a rule maps on its own, from its expanded flat form:
//   { kind: 'entity', typeId, key: [leaf] }
//   { kind: 'fact', factId, roles: [[leaf]] }
// with leaf { y } (a frontier variable) or { c } (a constant); null when the
// side is anything else.
function atomicOf(side, ctx, els) {
  const ex = expandSide(asSide(side), ctx)
  const vars = new Map(ex.vars.map(v => [v.id, v]))
  if (ex.atoms.some(a => a.t === 'opt' || a.t === 'not' || a.t === 'tc')) return null
  const binds = new Map(), consts = new Map()
  for (const a of ex.atoms) {
    if (a.t === 'bind') binds.set(a.v, a.y)
    if (a.t === 'const') consts.set(a.v, String(a.text ?? '').trim().replace(/^'(.*)'$/s, '$1'))
  }
  const facts = ex.atoms.filter(a => a.t === 'fact')
  const used = new Set()   // identifying atoms
  const partVars = new Set()  // variables that are reference parts of another
  const alts = new Map()      // variable → [{ typeId, key }]: supertypes' identifiers it names
  const memo = new Map()
  const byKey = new Map()     // variable → the formula key's parts that name it
  const keyOfVar = (id, depth = 0) => {
    if (memo.has(id)) return memo.get(id)
    let out = null
    if (binds.has(id)) out = [{ y: binds.get(id) }]
    else if (consts.has(id)) out = [{ c: consts.get(id) }]
    else if (depth < 6) {
      const v = vars.get(id)
      const by = (parts) => {
        const got = [], atoms = []
        for (const p of parts) {
          const a = facts.find(x => x.factId === p.factId && x.args[p.entityRoleIndex] === id && x.args[p.roleIndex])
          const sub = a && keyOfVar(a.args[p.roleIndex], depth + 1)
          if (!sub) return null
          atoms.push([a, p]); got.push(...sub)
        }
        for (const [a, p] of atoms) { used.add(a); partVars.add(a.args[p.roleIndex]) }
        return got
      }
      const parts = v && schemeParts(v.typeId, ctx, els)
      if (parts) out = by(parts)
      // A node named by a key said as a formula instead of its IRI (Derive's
      // rules for a class identified by a key).
      if (!out && v) for (const kp of formulaKeyParts(v.typeId, ctx, els)) {
        out = by(kp)
        if (out) { byKey.set(id, kp); break }
      }
    }
    memo.set(id, out)
    return out
  }
  for (const v of ex.vars) keyOfVar(v.id)
  // A subtype with an identifier of its own (an objectified fact type too)
  // may also name its supertypes' identifiers (an Rmap row of its table keeps them): those atoms are about
  // the entity's identity too, not content.
  for (const v of ex.vars) {
    if ((ctx.otById.get(v.typeId)?.kind !== 'entity' && !ctx.factById.get(v.typeId)?.objectified) || !memo.get(v.id)) continue
    for (const sup of supertypesOf(v.typeId, els)) {
      const parts = schemeParts(sup, ctx, els) ?? []
      const found = parts.map(p => facts.find(x => x.factId === p.factId && x.args[p.entityRoleIndex] === v.id && x.args[p.roleIndex] && keyOfVar(x.args[p.roleIndex])))
      if (!parts.length || !found.every(Boolean)) continue
      found.forEach((a, i) => { used.add(a); partVars.add(a.args[parts[i].roleIndex]) })
      if (!alts.has(v.id)) alts.set(v.id, [])
      alts.get(v.id).push({ typeId: sup, key: found.flatMap((a, i) => keyOfVar(a.args[parts[i].roleIndex])) })
    }
  }
  let content = facts.filter(a => !used.has(a))
  const types = ex.atoms.filter(a => a.t === 'type' && vars.get(a.arg)?.typeId !== a.typeId)
  // An objectified fact type with an identifier of its own (an Rmap row of
  // its table): its fact, the link facts joining its object x to the
  // players, and x's identifier. It maps the fact type, and the objectified
  // type too.
  let nest = null
  {
    const f0 = content.find(a => ctx.factById.get(a.factId)?.objectified && !ctx.factById.get(a.factId)?._link)
    const links = f0 && f0.args.map((y, i) => content.find(a => a.factId === `${f0.factId}_il_${i}` && a.args[1] === y))
    const x = links?.every(Boolean) && links[0].args[0]
    if (x && links.every(l => l.args[0] === x)) {
      content = content.filter(a => !links.includes(a))
      const key = memo.get(x)
      if (key && !(schemeParts(f0.factId, ctx, els) ?? []).every(p => p.factId.startsWith(`${f0.factId}_il_`))) nest = { kind: 'entity', typeId: f0.factId, key, ...(alts.has(x) ? { alt: alts.get(x) } : {}) }
    }
  }
  if (content.length === 1 && !types.length) {
    const a = content[0]
    const roles = a.args.map(id => (id ? keyOfVar(id) : null))
    if (roles.some(r => !r)) return null
    return { kind: 'fact', factId: a.factId, roles, ...(nest ? { also: nest } : {}) }
  }
  if (!content.length && types.length <= 1) {
    // One entity (or table row) and its identifier.
    const typed = types[0]
    // (A subtype's instance plays its supertype's identifying role.)
    const at = (typeId, playerId) => typeId === playerId || supertypesOf(typeId, els).has(playerId)
    const roots = typed ? [vars.get(typed.arg)] : ex.vars.filter(v => ctx.otById.get(v.typeId)?.kind === 'entity'
      && !partVars.has(v.id)
      && !facts.some(a => used.has(a) && a.args.some((x, i) => x === v.id && !at(v.typeId, ctx.factById.get(a.factId)?.roles[i]?.objectTypeId))))
    if (roots.length !== 1 || !roots[0]) return null
    const key = keyOfVar(roots[0].id)
    return key ? { kind: 'entity', typeId: typed ? typed.typeId : roots[0].typeId, key, ...(alts.has(roots[0].id) ? { alt: alts.get(roots[0].id) } : {}),
      ...(byKey.has(roots[0].id) ? { parts: byKey.get(roots[0].id) } : {}) } : null
  }
  return null
}

// The atomic rules of a mapping for one side: { facts: Map(factId → [entry]),
// types: Map(typeId → [entry]) } with entry { rule, atomic }.
export function atomicRules(mapping, side, ctx, els) {
  const facts = new Map(), types = new Map()
  for (const rule of mapping.rules) {
    let a
    try { a = atomicOf(rule[side], ctx, els) } catch { a = null }
    if (!a) continue
    const m = a.kind === 'fact' ? facts : types
    const id = a.kind === 'fact' ? a.factId : a.typeId
    if (!m.has(id)) m.set(id, [])
    m.get(id).push({ rule, atomic: a })
    if (a.also) { if (!types.has(a.also.typeId)) types.set(a.also.typeId, []); types.get(a.also.typeId).push({ rule, atomic: a.also }) }
  }
  return { facts, types }
}

// ── Unfolding ────────────────────────────────────────────────────────────────

// Union-find over slots (the values a folded rule joins on).
class Slots {
  constructor() { this.p = new Map(); this.type = new Map(); this.n = 0; this.const = new Map(); this.name = new Map() }
  make(typeId) { const s = `s${++this.n}`; this.type.set(s, typeId); return s }
  find(s) { while (this.p.has(s)) s = this.p.get(s); return s }
  union(a, b) {
    a = this.find(a); b = this.find(b)
    if (a === b) return
    this.p.set(b, a)
    if (this.const.has(b)) this.setConst(a, this.const.get(b))
    if (!this.name.has(a) && this.name.has(b)) this.name.set(a, this.name.get(b))
  }
  setConst(s, c) {
    s = this.find(s)
    if (this.const.has(s) && this.const.get(s) !== c) throw new FoldError(`the rule asks for both '${this.const.get(s)}' and '${c}' in one place`)
    this.const.set(s, c)
  }
}

// The derivation rule of a derived element, as { vars: [{ id, typeId }],
// atoms, roots: [{ id, typeId }] } in the mapping fragment; throws FoldError
// for anything outside it.
function fragmentOf(el, kind, ctx, forView = false) {
  let rule, roots, terms = []
  if (kind === 'fact') {
    const parts = factRuleParts(el)
    if (parts.computed.length && !forView) throw new FoldError('its rule computes values (terms), which a mapping rule can\'t give')
    rule = parts.body
    roots = [...parts.selected, ...parts.extra].map(r => ({ id: r.id, typeId: r.typeIds[0] }))
    // A view computes a role's value by its term (aggregates over parts of
    // their own, as for a negation).
    terms = parts.computed.map(r => ({ id: r.id, typeId: r.typeIds[0], term: el.derivationRule?.terms?.[r.roleId] }))
  } else {
    rule = upgradeRule(el.derivationRule)
    const supers = directSupertypes(el.id, ctx.subtypes)
    roots = supers.length ? [{ id: SUBJECT, typeId: el.id }]
      : (referenceParts(el.id, { ...elsOf(ctx) }) ?? []).map(p => ({ id: p.id, typeId: p.typeId }))
  }
  let vars = [], atoms = []
  // scope: null at the top, else the part being walked ('not', 'agg', 'tc').
  let scope = null, tcN = 0, xN = 0
  const seen = new Set([...roots.map(r => r.id), ...terms.map(t => t.id)])
  const walk = (n) => {
    switch (n?.t) {
      case 'true': return
      case 'and': (n.args ?? []).forEach(walk); return
      case 'exists': {
        // A name bound twice (sibling ∃s, ∃ x inside ∃ x) is renamed apart.
        if (seen.has(n.v.id)) {
          const id = `${n.v.id}~x${++xN}`
          seen.add(id)
          vars.push({ id, typeId: n.v.typeId })
          walk(renameIn(n.body, new Map([[n.v.id, id]])))
          return
        }
        seen.add(n.v.id)
        vars.push({ id: n.v.id, typeId: n.v.typeId }); walk(n.body); return
      }
      case 'fact': atoms.push(n); return
      case 'type': atoms.push(n); return
      case 'not':
        // A view may say NOT EXISTS (one level): the negated part's own
        // variables and atoms, joined to the rest through its slots. A
        // closure's step may hold one too (NOT EXISTS in its query).
        if (forView && (scope == null || scope === 'tc')) {
          const outer = [vars, atoms], was = scope
          vars = []; atoms = []; scope = was === 'tc' ? 'tcnot' : 'not'
          walk(n.arg)
          const neg = { t: 'not', vars, atoms }
          ;[vars, atoms] = outer; scope = was
          atoms.push(neg)
          return
        }
        throw new FoldError(`its rule uses a negation${forView ? ' inside a negation' : ''}; only ∃, ∧, atoms and x ≈ 'c' can be folded`)
      case 'tc':
        // A view may hold a transitive closure [TC_{v,w} φ](s, t) (a
        // recursive query): its step φ a part of its own, as a negation's,
        // its variables renamed apart (TC may reuse outer names). It may sit
        // in a negation or an aggregate's part, not in another closure.
        if (forView && scope !== 'tc' && scope !== 'tcnot') {
          // (Over tuples: vars v̄ then w̄, args s̄ then t̄, n each.)
          if ((n.args ?? []).length !== (n.vars ?? []).length || (n.args ?? []).some(x => !x)) throw new FoldError('its transitive closure has an open end')
          const k = ++tcN
          const ren = new Map((n.vars ?? []).map(v => [v.id, `${v.id}~c${k}`]))
          const body = renameIn(n.body, ren)
          const outer = [vars, atoms], was = scope
          vars = []; atoms = []; scope = 'tc'
          walk(body)
          const own = (n.vars ?? []).map(v => ({ id: ren.get(v.id), typeId: v.typeId }))
          const c = { t: 'tc', star: !!n.star, own, args: n.args, vars: [...own, ...vars], atoms }
          ;[vars, atoms] = outer; scope = was
          atoms.push(c)
          return
        }
        throw new FoldError(`its rule uses a transitive closure${forView ? ' inside another closure' : ''}; only ∃, ∧, atoms and x ≈ 'c' can be folded`)
      case 'vcmp':
        if (n.op === '≈' && n.left?.t === 'var' && n.right?.t === 'const') { atoms.push({ t: 'const', v: n.left.id, text: n.right.text }); return }
        if (n.op === '≈' && n.right?.t === 'var' && n.left?.t === 'const') { atoms.push({ t: 'const', v: n.right.id, text: n.left.text }); return }
        // Two values that are equal (a table rule's join on $y, table rules
        // compile it so when the variables' types differ).
        if (n.op === '≈' && n.left?.t === 'var' && n.right?.t === 'var') { atoms.push({ t: 'veq', a: n.left.id, b: n.right.id }); return }
        throw new FoldError('its rule compares values in a way a mapping rule can\'t (only x ≈ \'c\')')
      case 'hole': case undefined: throw new FoldError('its rule is not complete')
      default: {
        const what = { not: 'a negation', or: 'a disjunction', implies: 'an implication', iff: 'an equivalence', forall: 'a ∀', count: 'a counting quantifier', tc: 'a transitive closure', cmp: 'an (in)equality of objects', dpred: 'a data predicate' }[n.t] ?? n.t
        throw new FoldError(`its rule uses ${what}; only ∃, ∧, atoms and x ≈ 'c' can be folded`)
      }
    }
  }
  walk(rule)
  // The aggregates of the terms: each its variables, condition and term.
  const aggs = []
  const walkTerm = (t, inAgg = false) => {
    switch (t?.t) {
      case 'var': case 'const': return
      case 'op': (t.args ?? []).forEach(a => walkTerm(a, inAgg)); return
      case 'agg': {
        if (inAgg) throw new FoldError('its rule has an aggregate inside an aggregate')
        const outer = [vars, atoms]
        vars = []; atoms = []; scope = 'agg'
        walk(t.cond)
        aggs.push({ node: t, own: (t.vars ?? []).map(v => ({ id: v.id, typeId: v.typeId })), vars: [...(t.vars ?? []).map(v => ({ id: v.id, typeId: v.typeId })), ...vars], atoms })
        ;[vars, atoms] = outer; scope = null
        if (t.term) walkTerm(t.term, true)
        return
      }
      case 'hole': case undefined: throw new FoldError('its rule is not complete')
      default: throw new FoldError(`its rule computes a value with ${t.t === 'if' ? 'a conditional term' : t.t}, which a view can't give yet`)
    }
  }
  for (const x of terms) walkTerm(x.term)
  return { vars, atoms, roots, terms, aggs }
}

// A rule tree with some variables renamed (ren: id → id), where they are
// declared and used.
function renameIn(n, ren) {
  if (Array.isArray(n)) return n.map(x => renameIn(x, ren))
  if (!n || typeof n !== 'object') return n
  const out = {}
  for (const [k, x] of Object.entries(n)) {
    if ((k === 'id' || k === 'arg') && typeof x === 'string' && ren.has(x)) out[k] = ren.get(x)
    else if (k === 'args' && Array.isArray(x) && x.every(y => y == null || typeof y === 'string')) out[k] = x.map(y => (ren.has(y) ? ren.get(y) : y))
    else out[k] = renameIn(x, ren)
  }
  return out
}

// The other side of an atomic rule, renamed for one use: its frontier
// variables become slots (by leaf), its variables fresh ones.
function instantiateSide(side, slotOf, fresh) {
  const flat = asSide(side)
  const ren = new Map()
  const v = (id) => { if (id == null) return id; if (!ren.has(id)) ren.set(id, fresh()); return ren.get(id) }
  const bad = flat.atoms.some(a => a.t === 'opt' || a.t === 'not' || (a.t === 'rel' && Object.values(a.args ?? {}).some(x => x?.k === 'opt' || x?.k === 'absent')))
  if (bad) throw new FoldError('a rule it unfolds through has an optional or negated part')
  const vars = flat.vars.map(x => ({ id: v(x.id), typeId: x.typeId }))
  const atoms = flat.atoms.map(a => {
    switch (a.t) {
      case 'fact': return { t: 'fact', factId: a.factId, args: a.args.map(v) }
      case 'type': return { t: 'type', typeId: a.typeId, arg: v(a.arg) }
      case 'bind': return { t: 'bind', v: v(a.v), y: slotOf(a.y) }
      case 'const': return { t: 'const', v: v(a.v), text: a.text }
      case 'rel': return { t: 'rel', tableId: a.tableId, args: Object.fromEntries(Object.entries(a.args ?? {}).map(([c, x]) => [c,
        x.k === 'fv' ? { k: 'fv', y: slotOf(x.y) } : x.k === 'var' ? { k: 'var', v: v(x.v) } : { ...x }])) }
      default: throw new FoldError(`a rule it unfolds through has a ${a.t} atom`)
    }
  })
  return { vars, atoms }
}

const snake = (s) => String(s ?? 'v').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase() || 'v'

// Unfolds one derived element into a new mapping rule (pattern trees for both
// sides, oriented as the mapping's): { rule } or throws FoldError.
function unfold(el, kind, X, Y, ctxs, atomics, { forView = false } = {}) {
  const ctxX = ctxs[X], ctxY = ctxs[Y]
  const els = elsOf(ctxX)
  const frag = fragmentOf(el, kind, ctxX, forView)
  const S = new Slots()
  const negs = frag.atoms.filter(a => a.t === 'not')
  const aggs = frag.aggs ?? []
  // The closures: at the top, in a negation (its number) or in an
  // aggregate's part (a<i>); parent is where the closure's condition goes.
  const tcs = [
    ...frag.atoms.filter(a => a.t === 'tc').map(c => ({ ...c, parent: null })),
    ...negs.flatMap((n, i) => n.atoms.filter(a => a.t === 'tc').map(c => ({ ...c, parent: i }))),
    ...aggs.flatMap((g, i) => g.atoms.filter(a => a.t === 'tc').map(c => ({ ...c, parent: `a${i}` }))),
  ]
  // (A closure's step may hold negations of its own: groups c<i>n<j>.)
  const stepNegs = (c) => c.atoms.filter(a => a.t === 'not')
  const innerVars = new Set([...negs, ...tcs, ...aggs, ...tcs.flatMap(stepNegs)].flatMap(a => a.vars.map(v => v.id)))
  const varType = new Map([...frag.roots, ...(frag.terms ?? []), ...frag.vars, ...negs.flatMap(a => a.vars), ...tcs.flatMap(a => a.vars), ...tcs.flatMap(stepNegs).flatMap(a => a.vars), ...aggs.flatMap(a => a.vars)].map(v => [v.id, v.typeId]))
  const innerSlots = new Set()
  const slotsMemo = new Map()
  const slotsOf = (id) => {
    if (slotsMemo.has(id)) return slotsMemo.get(id)
    const typeId = varType.get(id)
    const leaves = keyLeaves(typeId, ctxX, els)
    if (!leaves) throw new FoldError(`${ctxX.otById.get(typeId)?.name ?? 'a type'} has no reference scheme to join on`)
    const out = leaves.map(vt => S.make(vt))
    if (innerVars.has(id)) out.forEach(x => innerSlots.add(x))
    slotsMemo.set(id, out)
    return out
  }
  const nameOfType = (id) => ctxX.otById.get(id)?.name ?? (ctxX.factById.get(id) ? readingName(ctxX.factById.get(id), ctxX) : '?')
  let n = 0
  const fresh = () => `f${++n}`
  const parts = []   // instantiated other sides
  const asserted = new Set()
  // Inside a negation (grp), slots of the rest may be joined to its own but
  // not to each other, and a constant is a condition of the negated part.
  let grp = null
  const isInner = (x) => innerSlots.has(x) || innerSlots.has(S.find(x))
  const join = (a, b) => {
    if (grp != null && !isInner(a) && !isInner(b) && S.find(a) !== S.find(b)) throw new FoldError('its negation equates values of the rest of the rule')
    S.union(a, b)
  }
  const constant = (slot, text) => {
    if (grp == null) { S.setConst(slot, text); return }
    const v = fresh()
    parts.push({ vars: [{ id: v, typeId: null }], atoms: [{ t: 'bind', v, y: slot }, { t: 'const', v, text }], grp })
  }
  const use = (entry, leavesFor) => {
    const map = new Map()   // frontier name → slot
    leavesFor.forEach(([leaves, slots]) => leaves.forEach((leaf, i) => {
      if (leaf.y != null) {
        if (map.has(leaf.y)) join(map.get(leaf.y), slots[i]); else map.set(leaf.y, slots[i])
        const s = S.find(slots[i])
        if (!S.name.has(s)) S.name.set(s, leaf.y)
      } else constant(slots[i], leaf.c)
    }))
    const part = instantiateSide(entry.rule[Y], (y) => {
      if (!map.has(y)) { const s = S.make(null); map.set(y, s); S.name.set(s, y); if (grp != null) innerSlots.add(s) }
      return map.get(y)
    }, fresh)
    if (grp != null) part.grp = grp
    parts.push(part)
  }
  const ident = (factId, ri) => {
    // Whether role ri of the fact type identifies its player at the other role.
    const f = ctxX.factById.get(factId)
    if (!f) return null
    for (let e = 0; e < f.roles.length; e++) {
      if (e === ri) continue
      const ps = schemeParts(f.roles[e].objectTypeId, ctxX, els)
      const p = ps?.find(q => q.factId === factId && q.entityRoleIndex === e && q.roleIndex === ri)
      if (p) return { e, p }
    }
    return null
  }
  // The slots of variable id's instance in the identifier of typeId, a
  // supertype or subtype of its own type: its own slots when both have one
  // identifier; else (a subtype with an identifier of its own) fresh slots,
  // joined to its own through a rule of the subtype that names both (an
  // Rmap row of its table keeps its supertypes' key), which also says that
  // the instance is one of the subtype.
  const sameKey = (a, b) => a === b || JSON.stringify(schemeParts(a, ctxX, els)) === JSON.stringify(schemeParts(b, ctxX, els))
  const convMemo = new Map()
  const slotsAs = (id, typeId) => {
    const V = varType.get(id)
    if (!typeId || !V || sameKey(V, typeId)) return slotsOf(id)
    const sub = supertypesOf(V, els).has(typeId) ? V : supertypesOf(typeId, els).has(V) ? typeId : null
    if (!sub) return slotsOf(id)
    const k = `${grp}|${id}|${typeId}`
    if (convMemo.has(k)) return convMemo.get(k)
    // A chain of type rules from V's identifier to typeId's: each names two
    // identifiers of the hierarchy (a subtype's own key and its supertypes'
    // root key, a supertype's own key and that root key, …).
    const steps = []
    for (const t of [sub, ...supertypesOf(sub, els)]) for (const e of atomics.types.get(t) ?? []) {
      const keys = [{ typeId: e.atomic.typeId, key: e.atomic.key }, ...(e.atomic.alt ?? [])]
      for (const a of keys) for (const b of keys) if (a !== b && !sameKey(a.typeId, b.typeId)) steps.push({ e, from: a, to: b })
    }
    const seen = [V], queue = [{ at: V, path: [] }]
    let path = null
    while (queue.length && !path) {
      const { at, path: p } = queue.shift()
      for (const st of steps) {
        if (!sameKey(st.from.typeId, at) || seen.some(x => sameKey(x, st.to.typeId))) continue
        if (sameKey(st.to.typeId, typeId)) { path = [...p, st]; break }
        seen.push(st.to.typeId); queue.push({ at: st.to.typeId, path: [...p, st] })
      }
    }
    if (!path) throw new FoldError(`no mapping rule names both the identifier of ${nameOfType(V)} and that of ${nameOfType(typeId)}`)
    const fresh = (t) => {
      const leaves = keyLeaves(t, ctxX, els)
      if (!leaves) throw new FoldError(`${nameOfType(t)} has no reference scheme to join on`)
      const xs = leaves.map(vt => S.make(vt))
      if (grp != null) xs.forEach(x => innerSlots.add(x))
      return xs
    }
    let cur = slotsOf(id), out = null
    for (const st of path) {
      const next = fresh(st.to.typeId)
      use(st.e, [[st.from.key, cur], [st.to.key, next]])
      cur = out = next
    }
    convMemo.set(k, out)
    if (grp == null && sub === V) asserted.add(id)
    return out
  }
  const doAtom = (a) => {
    if (a.t === 'const') { slotsOf(a.v).forEach(s => constant(s, String(a.text ?? '').trim().replace(/^'(.*)'$/s, '$1'))); return }
    if (a.t === 'veq') {
      const sa = slotsOf(a.a), sb = slotsOf(a.b)
      if (sa.length !== sb.length) throw new FoldError('its rule equates values with different identifiers')
      sa.forEach((x, i) => join(x, sb[i]))
      return
    }
    if (a.t === 'type') {
      const t = ctxX.otById.get(a.typeId)
      if (!t || t.kind === 'value') return
      const e = atomics.types.get(a.typeId)?.[0]
      if (!e) throw new FoldError(`no mapping rule maps ${t.name} on its own`)
      use(e, [[e.atomic.key, slotsOf(a.arg)]])
      asserted.add(a.arg)
      return
    }
    const f = ctxX.factById.get(a.factId)
    if (!f) throw new FoldError('its rule names a fact type that is not in the schema (an implied link?)')
    if (a.args.some(x => x == null)) throw new FoldError('its rule has an atom with a missing variable')
    // An identifying fact: the reference values are the same.
    const idParts = f.roles.map((_, i) => ident(f.id, i)).filter(Boolean)
    if (f.roles.length === 2 && idParts.length) {
      const { e, p } = idParts[0]
      const es = slotsOf(a.args[e]), vs = slotsOf(a.args[p.roleIndex])
      vs.forEach((s, i) => join(es[p.from + i], s))
      return
    }
    const entry = atomics.facts.get(f.id)?.[0]
    if (!entry) throw new FoldError(`no mapping rule maps ${readingName(f, ctxX)} on its own`)
    use(entry, a.args.map((id, i) => {
      const leaves = entry.atomic.roles[i], slots = slotsAs(id, f.roles[i].objectTypeId)
      if (leaves.length !== slots.length) throw new FoldError(`the rule for ${readingName(f, ctxX)} gives role ${i + 1} another identifier`)
      return [leaves, slots]
    }))
    // An instance at a role of its type's supertype is not yet one of its
    // type: its type's own rule says so (named), unless slotsAs did (a
    // derived subtype's subject is what its rule defines).
    a.args.forEach((id, i) => {
      const V = varType.get(id), P = f.roles[i].objectTypeId
      if (!V || V === P || supertypesOf(P, els).has(V) || !supertypesOf(V, els).has(P) || (kind === 'type' && id === SUBJECT)) asserted.add(id)
    })
  }
  // Entities the rule only names by their identifier exist through their
  // type's own rule.
  const named = (vs) => {
    for (const v of vs) {
      const t = ctxX.otById.get(v.typeId)
      if (!t || t.kind !== 'entity' || asserted.has(v.id)) continue
      if (kind === 'type' && v.id === SUBJECT) continue
      const e = atomics.types.get(v.typeId)?.[0]
      if (!e) throw new FoldError(`no mapping rule maps ${t.name} on its own`)
      use(e, [[e.atomic.key, slotsOf(v.id)]])
    }
  }
  // An end of a closure whose type has no table of its own is bound by a
  // step out of it (or into it), which the closure implies: ∃w' step(s, w'),
  // ∃v' step(v', t). TC* holds for every instance as well: an end the rule
  // binds elsewhere needs nothing more, else it is bound by the roles the
  // type's instances play (it has no table, so it is not independent and
  // each instance plays one of its roles besides its identification): a
  // mandatory role, else the only one, else one of them, a union (an or of
  // one part per role, in the part of the rule that holds the closure).
  let endN = 0
  const ends = []   // { atom, grp }
  const unions = []   // { parent, alts: [atoms per role] }, each binding an end
  const boundBy = (g) => (g == null ? frag.atoms : typeof g === 'number' ? negs[g]?.atoms : String(g).startsWith('a') ? aggs[Number(String(g).slice(1))]?.atoms : null) ?? []
  const boundElsewhere = (arg, g) => [...boundBy(null), ...(g == null ? [] : boundBy(g))]
    .some(a => a.t === 'fact' && a.args.includes(arg) && atomics.facts.get(a.factId)?.length)
  // The roles an instance of a type without a table may play: those of
  // stored fact types, besides its own identification (a fully derived fact
  // type's rows come from the stored ones), each with a rule of its own or
  // in the identifier of a type with one (a part of its key).
  const instanceRoles = (t) => {
    const own = new Set((schemeParts(t.id, ctxX, els) ?? []).map(p => `${p.factId}#${p.entityRoleIndex}`))
    const roles = []
    for (const f of ctxX.factById.values()) f.roles.forEach((r, i) => {
      if (r.objectTypeId === t.id && !own.has(`${f.id}#${i}`) && !f._link && f.derivation !== 'derived') roles.push({ f, i, r })
    })
    const partOf = (x) => { const d = x.f.roles.length === 2 && ident(x.f.id, x.i); return d && atomics.types.get(x.f.roles[d.e].objectTypeId)?.length ? d : null }
    for (const x of roles) if (!atomics.facts.get(x.f.id)?.length && !partOf(x)) throw new FoldError(`its reflexive closure (TC*) is over ${t.name}, which has no table of its own, and no mapping rule maps ${readingName(x.f, ctxX)} on its own`)
    if (!roles.length) throw new FoldError(`its reflexive closure (TC*) is over ${t.name}, which has no table of its own and plays no role`)
    for (const x of roles) x.part = atomics.facts.get(x.f.id)?.length ? null : partOf(x)
    const m = roles.find(x => x.r.mandatory)
    return m ? [m] : roles
  }
  // The atoms saying that arg plays the role (a part of a key: the row of
  // the type it identifies).
  const playing = (arg, { f, i, part }) => {
    const args = f.roles.map((r, k) => {
      if (k === i) return arg
      const id = `${arg}~p${++endN}`
      varType.set(id, r.objectTypeId)
      innerVars.add(id)
      return id
    })
    return [{ t: 'fact', factId: f.id, args }, ...(part ? [{ t: 'type', typeId: f.roles[part.e].objectTypeId, arg: args[part.e] }] : [])]
  }
  for (const c of tcs) c.args.forEach((arg, k) => {
    const t = ctxX.otById.get(varType.get(arg))
    if (t?.kind !== 'entity' || atomics.types.get(t.id)?.length) return
    if (c.star) {
      if (boundElsewhere(arg, c.parent)) return
      const roles = instanceRoles(t)
      if (roles.length === 1) { for (const atom of playing(arg, roles[0])) ends.push({ atom, grp: c.parent }); return }
      unions.push({ parent: c.parent, alts: roles.map(x => playing(arg, x)) })
      return
    }
    const ren = new Map(c.vars.map(v => [v.id, `${v.id}~e${++endN}`]))
    ren.set(c.own[k].id, arg)
    for (const v of c.vars) if (ren.get(v.id) !== arg) varType.set(ren.get(v.id), v.typeId)
    const r = (id) => (ren.has(id) ? ren.get(id) : id)
    for (const a of c.atoms) {
      const end = (atom) => ends.push({ atom, grp: c.parent })
      if (a.t === 'fact') end({ ...a, args: a.args.map(r) })
      else if (a.t === 'type') end({ ...a, arg: r(a.arg) })
      else if (a.t === 'const') end({ ...a, v: r(a.v) })
      else if (a.t === 'veq') end({ ...a, a: r(a.a), b: r(a.b) })
      else if (a.t === 'not') throw new FoldError(`its transitive closure's step has a negation and an end over ${t.name}, which has no table of its own`)
      else throw new FoldError('its transitive closure\'s step can\'t be written over the tables')
    }
  })
  const endsOf = (g) => ends.filter(e => e.grp === g).map(e => e.atom)
  for (const a of [...frag.atoms, ...endsOf(null)]) if (a.t !== 'not' && a.t !== 'tc') doAtom(a)
  // The unions of a part of the rule (the top, a negation or an aggregate's
  // part): each alternative a group u<k>:<j> of its own, nested in that
  // part by finishOther; the end it binds is then not named by its type's
  // own rule.
  const doUnions = (parent) => {
    unions.forEach((u, k) => {
      if (u.parent !== parent) return
      u.alts.forEach((atoms, j) => { grp = `u${k}:${j}`; atoms.forEach(doAtom) })
    })
    grp = parent
  }
  doUnions(null)
  named([...frag.roots, ...frag.vars])
  negs.forEach((n, i) => {
    grp = i
    for (const a of [...n.atoms, ...endsOf(i)]) if (a.t !== 'tc') doAtom(a)
    doUnions(i)
    named(n.vars)
    grp = null
  })
  aggs.forEach((g, i) => {
    grp = `a${i}`
    for (const a of [...g.atoms, ...endsOf(`a${i}`)]) if (a.t !== 'tc') doAtom(a)
    doUnions(`a${i}`)
    named(g.vars)
    grp = null
  })
  // A closure's step (group c<i>): over the values that identify its two
  // variables. Over objects with a composite identifier the step also names
  // the rows of their type's table, which the closure in T ranges over.
  tcs.forEach((c, i) => {
    // (The closure is over the values: over tuples, or over objects with a
    // composite identifier, one value per part of each key.)
    grp = `c${i}`
    c.atoms.filter(a => a.t !== 'not').forEach(doAtom)
    named(c.vars.filter(v => !c.own.some(o => o.id === v.id)))
    stepNegs(c).forEach((ng, j) => {
      grp = `c${i}n${j}`
      ng.atoms.forEach(doAtom)
      named(ng.vars)
    })
    grp = null
  })
  if (kind === 'type' && frag.roots[0]?.id === SUBJECT && !asserted.has(SUBJECT)) {
    // A subtype's candidates are its supertypes' instances.
    for (const sup of directSupertypes(el.id, ctxX.subtypes)) {
      const e = atomics.types.get(sup)?.[0]
      if (!e) throw new FoldError(`no mapping rule maps ${ctxX.otById.get(sup)?.name ?? 'its supertype'} on its own`)
      use(e, [[e.atomic.key, slotsOf(SUBJECT)]])
    }
  }

  // The frontier: the slots of the derived element's own variables.
  const rootSlots = kind === 'fact'
    ? factRuleParts(el).roles.map(r => slotsOf(r.id))
    : frag.roots.map(r => slotsOf(r.id))
  const frontier = new Map()   // slot root → name
  const taken = new Set()
  const addFrontier = (s) => {
    if (frontier.has(s)) return
    let base = S.name.get(s) ?? snake(ctxX.otById.get(S.type.get(s))?.name)
    let name = base
    for (let i = 2; taken.has(name); i++) name = `${base}_${i}`
    taken.add(name)
    frontier.set(s, name)
  }
  for (const s of rootSlots.flat().map(x => S.find(x))) addFrontier(s)
  // The values a computed role's term reads, and the variables of its
  // aggregates (what each counts), are named too: in an aggregate's part
  // they are its own.
  const valueSlot = (id) => {
    const ss = slotsOf(id)
    if (ss.length !== 1) throw new FoldError('its term reads an object with a composite identifier as a value')
    return S.find(ss[0])
  }
  const termVars = (t, out = []) => {
    if (t?.t === 'var') out.push(t.id)
    else if (t?.t === 'op') (t.args ?? []).forEach(a => termVars(a, out))
    else if (t?.t === 'agg') { if (t.term) termVars(t.term, out) }
    return out
  }
  for (const x of frag.terms ?? []) termVars(x.term).forEach(id => addFrontier(valueSlot(id)))
  for (const g of aggs) for (const v of g.own) slotsOf(v.id).forEach(s => addFrontier(S.find(s)))
  // A closure's ends, and its own two values (in its step), are named too.
  for (const c of tcs) for (const id of [...c.args, ...c.own.map(v => v.id)]) slotsOf(id).forEach(x => addFrontier(S.find(x)))
  if (!forView) for (const s of frontier.keys()) if (S.const.has(s)) throw new FoldError('its own values are fixed by a constant')

  // The other side: joined through the slots.
  const ySide = finishOther(parts, S, frontier, ctxY, forView, tcs.map(c => c.parent).filter(g => typeof g === 'number'), new Map(unions.map((u, k) => [`u${k}`, u.parent])))
  // Each closure as an atom of the pattern: { t: 'tc', star, from, to, self:
  // [$v, $w], vars, atoms }, its step binding $v and $w.
  if (tcs.length) {
    // (Over tuples, or over objects with a composite identifier, each end
    // and value is the list of the names of its parts, position by
    // position.)
    const nms = (id) => slotsOf(id).map(x => frontier.get(S.find(x)))
    tcs.forEach((c, i) => {
      const part = ySide.tcs?.[`c${i}`] ?? { vars: [], atoms: [] }
      const k = c.own.length / 2
      const ids = [...c.args, ...c.own.map(v => v.id)]
      const list = k > 1 || ids.some(id => slotsOf(id).length !== 1)
      const nm = (xs) => (list ? xs.flatMap(nms) : nms(xs[0])[0])
      const own = c.own.map(v => v.id)
      const atom = { t: 'tc', star: c.star, from: nm(c.args.slice(0, k)), to: nm(c.args.slice(k)), self: [nm(own.slice(0, k)), nm(own.slice(k))], vars: part.vars, atoms: part.atoms }
      if (c.parent == null) ySide.atoms.push(atom)
      else if (typeof c.parent === 'number') ySide.atoms.find(a => a.t === 'not' && a._g === c.parent).atoms.push(atom)
      else {
        ySide.aggs ??= {}
        ;(ySide.aggs[c.parent] ??= { vars: [], atoms: [] }).atoms.push(atom)
      }
    })
    delete ySide.tcs
  }
  for (const a of ySide.atoms) if (a.t === 'not') delete a._g
  // The computed roles' terms over the frontier names, each aggregate with
  // its part: { t: 'agg', fn, distinct, keys: [name], body, term }.
  const nameOf = (id) => frontier.get(valueSlot(id))
  const mapTerm = (t) => {
    switch (t.t) {
      case 'var': return { t: 'var', y: nameOf(t.id) }
      case 'const': return { t: 'const', text: t.text }
      case 'op': return { t: 'op', op: t.op, args: (t.args ?? []).map(mapTerm) }
      case 'agg': {
        const i = aggs.findIndex(g => g.node === t)
        const part = ySide.aggs?.[`a${i}`] ?? { vars: [], atoms: [] }
        const keys = aggs[i].own.flatMap(v => slotsOf(v.id).map(s => frontier.get(S.find(s))))
        return { t: 'agg', fn: t.fn, distinct: !!t.distinct, keys, body: sideToTree(part), term: t.term ? mapTerm(t.term) : null }
      }
      default: throw new FoldError('its term can\'t be written over the tables')
    }
  }
  const terms = Object.fromEntries((frag.terms ?? []).map(x => [frontier.get(valueSlot(x.id)), mapTerm(x.term)]))
  // The derived element's side: its pattern over the frontier.
  const xSide = ownPattern(el, kind, ctxX, els, rootSlots.map(ss => ss.map(s => frontier.get(S.find(s)))))
  const rule = { id: uid(), name: kind === 'fact' ? readingName(el, ctxX) : el.name, [X]: sideToTree(xSide), [Y]: sideToTree(ySide) }
  // The frontier names of the element's own variables, per role (a fact
  // type) or reference part (a type), one per leaf of its key.
  const rootNames = rootSlots.map(ss => ss.map(s => frontier.get(S.find(s))))
  return { rule, rootNames, ...(Object.keys(terms).length ? { terms } : {}) }
}

// A derived element's rule unfolded through the mapping's atomic rules of
// side X: { rule, rootNames } (rule as Fold makes it, rootNames the frontier
// names of its own variables, per role or reference part and leaf), or
// { error } when it can't be. Rmap uses it to write the element's view.
export function unfoldDerived(state, mapping, el, kind, X = 'source', options = { forView: true }) {
  const Y = other(X)
  const ctxs = { source: sideContext(state, mapping.sourceSchemaId), target: sideContext(state, mapping.targetSchemaId) }
  try {
    return unfold(el, kind, X, Y, ctxs, atomicRules(mapping, X, ctxs[X], elsOf(ctxs[X])), options)
  } catch (err) {
    if (!(err instanceof FoldError)) throw err
    return { error: err.message }
  }
}

// The instantiated other sides as one pattern: slots in the frontier become
// frontier variables, the others variables joined between the parts;
// repeated rows and entities are merged.
// For a view (forView), a frontier slot may be fixed by a constant: a variable
// then holds it, equal to the constant and bound to the frontier name; and a
// slot read at columns of different value types gets a variable per type,
// each bound to one more frontier name ($eq1, …).
function finishOther(parts, S, frontier, ctx, forView = false, wanted = [], unionParents = new Map()) {
  let vars = parts.flatMap(p => p.vars)
  // Atoms of a negated part keep its number (grp) until they are nested.
  let atoms = parts.flatMap(p => (p.grp != null ? p.atoms.map(a => ({ ...a, grp: p.grp })) : p.atoms))
  const varType = new Map(vars.map(v => [v.id, v.typeId]))
  // Slot variables: one per internal slot.
  const slotVar = new Map()
  const typedVar = new Map(), equal = []   // forView: `${slot}|${type}` → variable, and the ≈ pairs
  const declare = (s, typeId) => {
    if (!slotVar.has(s)) { slotVar.set(s, { id: `j${slotVar.size + typedVar.size + 1}`, typeId }); return slotVar.get(s) }
    const v = slotVar.get(s)
    if (typeId && v.typeId && typeId !== v.typeId && forView) {
      const k = `${s}|${typeId}`
      if (!typedVar.has(k)) { typedVar.set(k, { id: `j${slotVar.size + typedVar.size + 1}`, typeId }); equal.push([v.id, typedVar.get(k).id]) }
      return typedVar.get(k)
    }
    if (typeId && v.typeId && typeId !== v.typeId) {
      const a = ctx.otById.get(typeId)?.name ?? '?', b = ctx.otById.get(v.typeId)?.name ?? '?'
      throw new FoldError(`the folded rule would join values of ${b} and ${a}`)
    }
    if (!v.typeId) v.typeId = typeId
    return v
  }
  const ren = new Map()   // variable → variable
  const r = (id) => { while (ren.has(id)) id = ren.get(id); return id }
  const out = []
  const fixed = (s) => forView && frontier.has(s) && S.const.has(s)
  for (const a of atoms) {
    if (a.t === 'bind') {
      const s = S.find(a.y)
      if (fixed(s)) ren.set(a.v, declare(s, varType.get(a.v)).id)
      else if (frontier.has(s)) out.push({ t: 'bind', v: a.v, y: frontier.get(s), ...(a.grp != null ? { grp: a.grp } : {}) })
      else ren.set(a.v, declare(s, varType.get(a.v)).id)
    } else if (a.t === 'rel') {
      const tb = ctx.tableById.get(a.tableId)
      const args = {}
      for (const [c, x] of Object.entries(a.args)) {
        if (x.k !== 'fv') { args[c] = x; continue }
        const s = S.find(x.y)
        if (fixed(s)) args[c] = { k: 'var', v: declare(s, tb?.columns.find(col => col.fact.id === c)?.vt.id).id }
        else if (frontier.has(s)) args[c] = { k: 'fv', y: frontier.get(s) }
        else args[c] = { k: 'var', v: declare(s, tb?.columns.find(col => col.fact.id === c)?.vt.id).id }
      }
      out.push({ ...a, args })
    } else out.push(a)
  }
  for (const [s, v] of slotVar) if (S.const.has(s)) out.push({ t: 'const', v: v.id, text: S.const.get(s) })
  for (const [s, v] of slotVar) if (fixed(s)) out.push({ t: 'bind', v: v.id, y: frontier.get(s) })
  // (Patterns compare a variable only with $y or a constant: both are bound to a $y of their own.)
  equal.forEach(([a, b], i) => out.push({ t: 'bind', v: a, y: `eq${i + 1}` }, { t: 'bind', v: b, y: `eq${i + 1}` }))
  vars = [...vars, ...slotVar.values(), ...typedVar.values()]
  const typeOfVar = (id) => varType.get(id) ?? vars.find(v => v.id === id)?.typeId
  const fix = (a) => {
    if (a.t === 'fact') return { ...a, args: a.args.map(r) }
    if (a.t === 'type') return { ...a, arg: r(a.arg) }
    if (a.t === 'bind' || a.t === 'const') return { ...a, v: r(a.v) }
    if (a.t === 'vcmp') return { ...a, left: a.left.t === 'var' ? { ...a.left, id: r(a.left.id) } : a.left, right: a.right.t === 'var' ? { ...a.right, id: r(a.right.id) } : a.right }
    if (a.t === 'rel') return { ...a, args: Object.fromEntries(Object.entries(a.args).map(([c, x]) => [c, x.k === 'var' ? { k: 'var', v: r(x.v) } : x])) }
    return a
  }
  atoms = out.map(fix)
  // Merge entities with the same identifying value, and rows with the same key.
  const els = elsOf(ctx)
  for (let changed = true; changed;) {
    changed = false
    const byKey = new Map()
    for (const a of atoms) {
      if (a.t !== 'fact') continue
      const f = ctx.factById.get(a.factId)
      if (f?.roles.length !== 2) continue
      for (let e = 0; e < 2; e++) {
        const sch = schemeOf(f.roles[e].objectTypeId, els)
        if (sch?.kind !== 'refMode' || sch.rm.factId !== f.id || sch.rm.vtRoleIndex !== 1 - e) continue
        const k = `${f.id}:${a.args[1 - e]}`
        const had = byKey.get(k)
        if (had && had !== a.args[e]) { ren.set(a.args[e], had); changed = true } else byKey.set(k, a.args[e])
      }
    }
    // Two values bound to one frontier variable are the same value.
    const byY = new Map()
    for (const a of atoms) {
      if (a.t !== 'bind') continue
      const had = byY.get(a.y)
      if (had && had !== a.v && typeOfVar(had) === typeOfVar(a.v)) { ren.set(a.v, had); changed = true } else if (!had) byY.set(a.y, a.v)
    }
    atoms = atoms.map(fix)
    // Rows of one table with the same primary key.
    const rows = []
    for (const a of atoms) {
      if (a.t !== 'rel') { rows.push(a); continue }
      const tb = ctx.tableById.get(a.tableId)
      const pk = tb?.pk?.map(c => c.fact.id)
      const same = pk?.length && rows.find(b => b.t === 'rel' && b.tableId === a.tableId && b.grp === a.grp
        && pk.every(c => a.args[c] && JSON.stringify(a.args[c]) === JSON.stringify(b.args[c]))
        && Object.entries(a.args).every(([c, x]) => !b.args[c] || JSON.stringify(b.args[c]) === JSON.stringify(x)))
      if (same) { Object.assign(same.args, a.args); changed = true } else rows.push({ ...a, args: { ...a.args } })
    }
    atoms = rows
    const seen = new Set()
    atoms = atoms.filter(a => { const k = JSON.stringify(a); if (seen.has(k)) return false; seen.add(k); return true })
  }
  atoms = dropRedundantRows(atoms)
  atoms = dropBareIdentifiers(atoms, ctx)
  // A constant for a column: written in the row.
  for (const c of atoms.filter(a => a.t === 'const')) {
    const refs = atoms.filter(a => a !== c && JSON.stringify(a).includes(JSON.stringify(c.v)))
    const row = refs.length === 1 && refs[0].t === 'rel' && refs[0].grp === c.grp ? refs[0] : null
    const col = row && Object.keys(row.args).find(k => row.args[k].k === 'var' && row.args[k].v === c.v)
    if (!col) continue
    row.args[col] = { k: 'const', text: c.text }
    atoms = atoms.filter(a => a !== c)
  }
  const usedVars = new Set()
  for (const a of atoms) {
    if (a.t === 'fact') a.args.forEach(x => usedVars.add(x))
    if (a.t === 'type') usedVars.add(a.arg)
    if (a.t === 'bind' || a.t === 'const') usedVars.add(a.v)
    if (a.t === 'vcmp') for (const x of [a.left, a.right]) if (x.t === 'var') usedVars.add(x.id)
    if (a.t === 'rel') Object.values(a.args).forEach(x => x.k === 'var' && usedVars.add(x.v))
  }
  const seenVar = new Set()
  vars = vars.map(v => ({ ...v, id: r(v.id) })).filter(v => usedVars.has(v.id) && !seenVar.has(v.id) && seenVar.add(v.id))
  // The unions (groups u<k>:<j>): an or atom in the part that holds them
  // (unionParents: the top, a negation's number or an aggregate's a<i>),
  // each alternative with the variables only it uses.
  const varsIn = (a) => {
    if (a.t === 'fact') return a.args
    if (a.t === 'type') return [a.arg]
    if (a.t === 'bind' || a.t === 'const') return [a.v]
    if (a.t === 'vcmp') return [a.left, a.right].filter(x => x.t === 'var').map(x => x.id)
    if (a.t === 'rel') return Object.values(a.args).filter(x => x.k === 'var').map(x => x.v)
    if (a.t === 'or') return a.parts.flatMap(p => p.atoms.flatMap(varsIn).filter(x => !p.vars.some(v => v.id === x)))
    return []
  }
  const unionGroupsOf = (u) => [...new Set(atoms.map(a => a.grp).filter(g => typeof g === 'string' && g.startsWith(`${u}:`)))]
  for (const u of [...new Set(atoms.map(a => a.grp).filter(g => typeof g === 'string' && /^u\d+:\d+$/.test(g)).map(g => g.split(':')[0]))]) {
    const gs = unionGroupsOf(u)
    const usedIn = (pred) => new Set(atoms.filter(pred).flatMap(varsIn))
    const outside = usedIn(a => !gs.includes(a.grp))
    const inGroup = new Map(gs.map(g => [g, usedIn(a => a.grp === g)]))
    const own = (g) => vars.filter(v => inGroup.get(g).has(v.id) && !outside.has(v.id) && gs.every(h => h === g || !inGroup.get(h).has(v.id)))
    const parent = unionParents.get(u) ?? null
    const or = { t: 'or', parts: gs.map(g => ({ vars: own(g), atoms: atoms.filter(a => a.grp === g).map(({ grp, ...a }) => a) })), ...(parent != null ? { grp: parent } : {}) }
    const inner = new Set(or.parts.flatMap(p => p.vars.map(v => v.id)))
    atoms = [...atoms.filter(a => !gs.includes(a.grp)), or]
    vars = vars.filter(v => !inner.has(v.id))
  }
  if (!atoms.some(a => a.grp != null) && !wanted.length) return { vars, atoms }
  // The negated parts: NOT EXISTS of their atoms, with the variables only
  // they use.
  const where = new Map()   // variable → the groups (or 'o') using it
  const note = (v, g) => { if (!where.has(v)) where.set(v, new Set()); where.get(v).add(g) }
  for (const a of atoms) {
    const g = a.grp ?? 'o'
    if (a.t === 'fact') a.args.forEach(x => note(x, g))
    if (a.t === 'type') note(a.arg, g)
    if (a.t === 'bind' || a.t === 'const') note(a.v, g)
    if (a.t === 'vcmp') for (const x of [a.left, a.right]) if (x.t === 'var') note(x.id, g)
    if (a.t === 'rel') Object.values(a.args).forEach(x => x.k === 'var' && note(x.v, g))
    if (a.t === 'or') varsIn(a).forEach(x => note(x, g))
  }
  const local = (v, g) => where.get(v.id)?.size === 1 && where.get(v.id).has(g)
  const all = [...new Set(atoms.map(a => a.grp).filter(g => g != null))]
  // (A negation may hold only a closure: wanted.)
  const groups = [...new Set([...all.filter(g => typeof g === 'number'), ...wanted])]
  // An aggregate's part (group a<i>) is not in the pattern: its term reads
  // it; a closure's step (c<i>) is its atom's.
  const aggGroups = all.filter(g => typeof g === 'string' && g.startsWith('a'))
  const tcGroups = all.filter(g => typeof g === 'string' && /^c\d+$/.test(g))
  const strip = ({ grp, ...a }) => a
  // A closure's step with the negations in it (c<i>n<j>): a variable is
  // the step's when only the step and its negations use it, and not one
  // negation alone.
  const nestedOf = (g) => all.filter(h => typeof h === 'string' && h.startsWith(`${g}n`))
  const inFamily = (v, g) => { const w = where.get(v.id); return !!w && [...w].every(x => x === g || nestedOf(g).includes(x)) }
  const stepOf = (g) => ({
    vars: vars.filter(v => inFamily(v, g) && !nestedOf(g).some(h => local(v, h))),
    atoms: [...atoms.filter(a => a.grp === g).map(strip), ...nestedOf(g).map(h => ({ t: 'not', vars: vars.filter(v => local(v, h)), atoms: atoms.filter(a => a.grp === h).map(strip) }))],
  })
  return {
    vars: vars.filter(v => !all.some(g => local(v, g)) && !tcGroups.some(g => inFamily(v, g))),
    atoms: [...atoms.filter(a => a.grp == null), ...groups.map(g => ({ t: 'not', _g: g, vars: vars.filter(v => local(v, g)), atoms: atoms.filter(a => a.grp === g).map(strip) }))],
    ...(aggGroups.length ? { aggs: Object.fromEntries(aggGroups.map(g => [g, { vars: vars.filter(v => local(v, g)), atoms: atoms.filter(a => a.grp === g).map(strip) }])) } : {}),
    ...(tcGroups.length ? { tcs: Object.fromEntries(tcGroups.map(g => [g, stepOf(g)])) } : {}),
  }
}

// Rows that another row of the same table already gives: every column the
// same, or a variable used nowhere else (∃v R(…, v, …) holds when R(…, w, …)
// does). Such a row comes from unfolding an entity whose existence the rest
// of the rule already implies.
function dropRedundantRows(atoms) {
  const uses = new Map()
  const count = (v) => uses.set(v, (uses.get(v) ?? 0) + 1)
  for (const a of atoms) {
    if (a.t === 'fact') a.args.forEach(count)
    if (a.t === 'type') count(a.arg)
    if (a.t === 'bind' || a.t === 'const') count(a.v)
    if (a.t === 'vcmp') for (const x of [a.left, a.right]) if (x.t === 'var') count(x.id)
    if (a.t === 'rel') Object.values(a.args).forEach(x => x.k === 'var' && count(x.v))
  }
  const out = [...atoms]
  for (let i = out.length - 1; i >= 0; i--) {
    const a = out[i]
    if (a.t !== 'rel') continue
    const covered = out.some((b, j) => j !== i && b.t === 'rel' && b.tableId === a.tableId && b.grp === a.grp && Object.entries(a.args).every(([c, x]) => {
      const y = b.args[c]
      if (!y) return false
      if (x.k === 'var' && uses.get(x.v) === 1) return true
      return JSON.stringify(x) === JSON.stringify(y)
    }))
    if (covered) out.splice(i, 1)
  }
  return out
}

// Identifying facts whose value is used nowhere else: every entity has its
// identifier, so ∃v (E has v) adds nothing when E is otherwise in the rule.
function dropBareIdentifiers(atoms, ctx) {
  const els = elsOf(ctx)
  const uses = new Map()
  const count = (v) => uses.set(v, (uses.get(v) ?? 0) + 1)
  for (const a of atoms) {
    if (a.t === 'fact') a.args.forEach(count)
    if (a.t === 'type') count(a.arg)
    if (a.t === 'bind' || a.t === 'const') count(a.v)
    if (a.t === 'vcmp') for (const x of [a.left, a.right]) if (x.t === 'var') count(x.id)
    if (a.t === 'rel') Object.values(a.args).forEach(x => x.k === 'var' && count(x.v))
  }
  return atoms.filter(a => {
    if (a.t !== 'fact') return true
    const f = ctx.factById.get(a.factId)
    if (f?.roles.length !== 2) return true
    for (let e = 0; e < 2; e++) {
      const parts = schemeParts(f.roles[e].objectTypeId, ctx, els)
      if (!parts?.some(p => p.factId === f.id && p.entityRoleIndex === e)) continue
      // The entity must be in the rule some other way, its value nowhere else.
      if (uses.get(a.args[1 - e]) === 1 && (uses.get(a.args[e]) ?? 0) > 1) return false
    }
    return true
  })
}

// The pattern of a derived element over the frontier names of its variables'
// reference values, the way generated rules write it.
function ownPattern(el, kind, ctx, els, rootNames) {
  const row = ctx.relational ? ownRow(el, kind, ctx, rootNames) : null
  if (row) return row
  let n = 0
  const vars = [], atoms = []
  const mk = (typeId) => { const v = { id: `d${++n}`, typeId }; vars.push(v); return v.id }
  const identify = (id, typeId, names) => {
    const t = ctx.otById.get(typeId)
    if (t?.kind === 'value') { atoms.push({ t: 'bind', v: id, y: names[0] }); return }
    for (const p of schemeParts(typeId, ctx, els) ?? []) {
      const w = mk(p.player)
      const f = ctx.factById.get(p.factId)
      const args = f.roles.map(() => null)
      args[p.entityRoleIndex] = id
      args[p.roleIndex] = w
      atoms.push({ t: 'fact', factId: p.factId, args })
      identify(w, p.player, names.slice(p.from, p.from + p.n))
    }
  }
  if (kind === 'fact') {
    const args = el.roles.map((r, i) => {
      const id = mk(r.objectTypeId)
      identify(id, r.objectTypeId, rootNames[i])
      return id
    })
    atoms.push({ t: 'fact', factId: el.id, args })
  } else {
    const e = mk(el.id)
    identify(e, el.id, rootNames.flat())
    if (directSupertypes(el.id, ctx.subtypes).length) atoms.push({ t: 'type', typeId: el.id, arg: e })
  }
  return { vars, atoms }
}

// On a relational side: a table, or a column, as a row of its table keyed by
// its primary key, the way generated rules write it; null when it isn't one.
function ownRow(el, kind, ctx, rootNames) {
  const tb = kind === 'type' ? ctx.tableById.get(el.id)
    : ctx.tables.find(t => t.columns.some(c => c.fact.id === el.id))
  const pk = tb?.pk
  if (!pk?.length) return null
  const args = {}
  if (kind === 'type') {
    const names = rootNames.flat()
    const parts = referenceParts(tb.id, elsOf(ctx)) ?? []
    if (parts.length !== pk.length || names.length !== pk.length) return null
    parts.forEach((p, i) => { args[p.factId] = { k: 'fv', y: names[i] } })
  } else {
    const col = tb.columns.find(c => c.fact.id === el.id)
    const keyNames = rootNames[col.t], valName = rootNames[col.v]?.[0]
    const parts = referenceParts(tb.id, elsOf(ctx)) ?? []
    if (!valName || parts.length !== pk.length || keyNames?.length !== pk.length) return null
    parts.forEach((p, i) => { args[p.factId] = { k: 'fv', y: keyNames[i] } })
    args[el.id] = { k: 'fv', y: valName }
  }
  return { vars: [], atoms: [{ t: 'rel', tableId: tb.id, args }] }
}

// A flat side as a pattern tree.
export function sideToTree(side) {
  const node = (a) => {
    if (a.t === 'bind') return { t: 'vcmp', op: '≈', left: { t: 'var', id: a.v }, right: { t: 'fv', y: a.y } }
    if (a.t === 'const') return { t: 'vcmp', op: '≈', left: { t: 'var', id: a.v }, right: { t: 'const', text: a.text } }
    if (a.t === 'not') return { t: 'not', arg: sideToTree(a) }
    if (a.t === 'tc') return { t: 'tc', star: !!a.star, from: a.from, to: a.to, self: a.self, body: sideToTree(a) }
    if (a.t === 'or') return { t: 'or', args: a.parts.map(sideToTree) }
    return a
  }
  const body = side.atoms.length === 1 ? node(side.atoms[0]) : { t: 'and', args: side.atoms.map(node) }
  return side.vars.reduceRight((b, v) => ({ t: 'exists', v: { id: v.id, typeId: v.typeId }, body: b }), body)
}

// ── Planning ─────────────────────────────────────────────────────────────────

// The derived and semi-derived elements of one schema, in an order in which
// each comes after the derived elements its rule uses.
function derivedElements(ctx) {
  const isD = (x) => x.derivation === 'derived' || x.derivation === 'semiDerived'
  const items = [
    ...ctx.objectTypes.filter(isD).map(o => ({ el: o, kind: 'type', semi: o.derivation === 'semiDerived' })),
    ...ctx.facts.filter(isD).map(f => ({ el: f, kind: 'fact', semi: f.derivation === 'semiDerived' })),
  ]
  const ids = new Set(items.map(i => i.el.id))
  const usesOf = (it) => {
    const s = JSON.stringify(it.kind === 'fact' ? it.el.derivationRule ?? null : it.el.derivationRule ?? null)
    return [...ids].filter(id => id !== it.el.id && s.includes(JSON.stringify(id)))
  }
  // Identifying fact types of a derived entity type stand for it.
  const owner = new Map()
  for (const it of items) if (it.kind === 'type') for (const p of referenceParts(it.el.id, elsOf(ctx)) ?? []) owner.set(p.factId, it.el.id)
  const deps = new Map(items.map(it => {
    const s = JSON.stringify(it.el.derivationRule ?? null)
    const via = [...owner].filter(([fid, o]) => o !== it.el.id && s.includes(JSON.stringify(fid))).map(([, o]) => o)
    return [it.el.id, new Set([...usesOf(it), ...via])]
  }))
  const out = [], done = new Set()
  for (let progress = true; progress && out.length < items.length;) {
    progress = false
    for (const it of items) {
      if (done.has(it.el.id) || [...deps.get(it.el.id)].some(d => !done.has(d))) continue
      out.push(it); done.add(it.el.id); progress = true
    }
  }
  for (const it of items) if (!done.has(it.el.id)) out.push({ ...it, cyclic: true })
  return out
}

// Which side of the mapping holds the derived elements: the one with more.
function foldSide(state, mapping) {
  const counts = SIDES.map(side => derivedElements(sideContext(state, sideSchemaId(mapping, side))).length)
  return counts[0] > counts[1] ? 'source' : 'target'
}

// An item Fold can apply: a rule for a derived element, a constraint for a
// semi-derived one.
const foldable = (i) => !!(i.rule || i.constraint)

const nameOf = (it, ctx) => (it.kind === 'fact' ? readingName(it.el, ctx) : it.el.name)

export function planFold(state, mapping, { side = null, check = true } = {}) {
  mapping = withImplicitRules(state, mapping)
  const X = side ?? foldSide(state, mapping), Y = other(X)
  const ctxs = { source: sideContext(state, mapping.sourceSchemaId), target: sideContext(state, mapping.targetSchemaId) }
  const ctxX = ctxs[X]
  const els = elsOf(ctxX)
  const items = []
  let working = mapping
  let entries = null
  for (const it of derivedElements(ctxX)) {
    const item = { id: it.el.id, kind: it.kind, name: nameOf(it, ctxX), rule: null, error: null, issues: [] }
    items.push(item)
    if (it.semi) {
      // A semi-derived element becomes stored, holding its stored and its
      // derived rows; its rule stays as a constraint (rule ⊆ element). The
      // mapping must already carry it.
      item.semi = true
      if (!JSON.stringify(working.rules.map(r => r[X])).includes(JSON.stringify(it.el.id))) {
        item.error = 'no mapping rule carries its stored part: map it first, or make it fully derived'
        continue
      }
      entries ??= entriesOf(state, sideSchemaId(mapping, X))
      const e = entries.find(x => x.elementId === it.el.id && (x.key === `${it.el.id}:derivation` || x.key === `${it.el.id}:derivation:1`))
      if (!e?.formula) { item.error = e?.note ? e.note.replace(/^No formula yet\. /, '').replace(/\.$/, '').toLowerCase() : 'its rule has no formula'; continue }
      try {
        const rule = formulaToRule(e.formula)
        const g = asGraphical(rule)
        item.constraint = { rule, graphical: g?.constraintType === 'subset' ? g : null, text: formulaToString(e.formula, entries.ctx) }
      } catch (err) {
        item.error = `its rule can't be kept as a constraint (${err?.message ?? err})`
      }
      continue
    }
    if (it.cyclic) { item.error = 'its rule depends on itself'; continue }
    try {
      const atomics = atomicRules(working, X, ctxX, els)
      const { rule } = unfold(it.el, it.kind, X, Y, ctxs, atomics)
      item.rule = rule
      working = { ...working, rules: [...working.rules, rule] }
    } catch (err) {
      if (!(err instanceof FoldError)) throw err
      item.error = err.message
    }
  }
  // The new rules' checks, against the schemas as they will be (the derived
  // elements ordinary ones).
  const after = promoted(state, items.filter(foldable).map(i => i.id))
  for (const i of items) if (i.rule) i.issues = checkRule(i.rule, working, after)
  const plan = { side: X, items, candidates: [], mapping: working }
  if (check) plan.candidates = removalCandidates(after, state, working, X, items)
  return plan
}

// The state with derived elements turned into ordinary ones (their rules
// gone), keeping the populations the rules gave.
function promoted(state, ids) {
  const set = new Set(ids)
  if (!set.size) return state
  const populations = { ...(state.populations ?? {}) }, factPopulations = { ...(state.factPopulations ?? {}) }
  for (const o of state.objectTypes ?? []) {
    if (!set.has(o.id)) continue
    if (o.derivation !== 'derived') continue
    const p = derivedInOwnCells(state, o.id)
    if (!p.error) populations[o.id] = p.instances
  }
  for (const f of state.facts ?? []) {
    if (!set.has(f.id)) continue
    if (f.derivation !== 'derived') continue
    const r = derivedInOwnCells(state, f.id)
    if (!r.error) factPopulations[f.id] = r.tuples
  }
  return {
    ...state,
    objectTypes: (state.objectTypes ?? []).map(o => (set.has(o.id) ? strip(o) : o)),
    facts: (state.facts ?? []).map(f => (set.has(f.id) ? strip(f) : f)),
    populations, factPopulations,
  }
}

// The fact types the folded rules used (rules read from `before`, the state
// before promotion), and whether each can go.
function removalCandidates(state, before, mapping, X, items) {
  const ctxX = sideContext(state, sideSchemaId(mapping, X))
  const els = elsOf(ctxX)
  const ident = new Set()
  for (const o of ctxX.objectTypes) for (const p of schemeParts(o.id, ctxX, els) ?? []) ident.add(p.factId)
  const folded = new Set(items.filter(foldable).map(i => i.id))
  const usedBy = new Map()
  for (const i of items) {
    if (!foldable(i)) continue
    const el = (i.kind === 'fact' ? before.facts : before.objectTypes).find(x => x.id === i.id)
    const s = JSON.stringify(el?.derivationRule ?? null)
    for (const f of ctxX.facts) {
      if (ident.has(f.id) || folded.has(f.id) || isDerivedFact(f) || !s.includes(JSON.stringify(f.id))) continue
      if (!usedBy.has(f.id)) usedBy.set(f.id, [])
      usedBy.get(f.id).push(i.id)
    }
  }
  return [...usedBy].map(([factId, by]) => {
    const f = ctxX.factById.get(factId)
    const { dropped, ...r } = recoverable(state, mapping, X, [factId])
    return { factId, name: readingName(f, ctxX), usedBy: by, ...r }
  })
}

// Whether fact types of side X can be dropped with the rules that name them:
// run the rest of the mapping there and back on a generic population of the
// other side built from those rules. { recoverable, reason }.
export function recoverable(state, mapping, X, factIds) {
  mapping = withImplicitRules(state, mapping)
  // Subtypes with an identifier of their own are run as inheriting their
  // supertype's, as runs and accounting do (inheritedIdentifiers.js).
  state = withInheritedIdentifiers(state, [mapping.sourceSchemaId, mapping.targetSchemaId])?.state ?? state
  const Y = other(X)
  const ctxX = sideContext(state, sideSchemaId(mapping, X))
  const ids = new Set(factIds)
  const names = (rule) => {
    const s = expandSide(asSide(rule[X]), ctxX)
    const out = new Set()
    const walk = (atoms) => { for (const a of atoms ?? []) { if (a.t === 'fact') out.add(a.factId); if (a.t === 'opt' || a.t === 'not' || a.t === 'tc') walk(a.atoms) } }
    walk(s.atoms)
    return out
  }
  const dropped = mapping.rules.filter(r => [...names(r)].some(id => ids.has(id)))
  const kept = mapping.rules.filter(r => !dropped.includes(r))
  if (!dropped.length) return { recoverable: true, reason: 'no rule maps it', dropped: [] }
  const wY = worldOf(state, sideSchemaId(mapping, Y))
  const g = genericPopulation(wY, dropped.map(r => r[Y]))
  if (g.error) return { recoverable: false, reason: `could not be checked: ${g.error}`, dropped: dropped.map(r => r.id) }
  const rest = { ...mapping, rules: kept }
  const dirThere = Y === 'source' ? 'forward' : 'backward', dirBack = Y === 'source' ? 'backward' : 'forward'
  const prepThere = prepareRun(state, rest, dirThere, { check: false }), prepBack = prepareRun(state, rest, dirBack, { check: false })
  // Every fact of the other side that the dropped rules name must come back.
  const named = new Set()
  for (const r of dropped) {
    const s = expandSide(asSide(r[Y]), wY.ctx)
    for (const a of s.atoms) if (a.t === 'fact') named.add(a.factId)
  }
  const data = (p) => ({ ...wY.els, ...p, nestedEntityMappings: {}, subtypeMappings: {} })
  // A value of a type with few values (a boolean, an enumeration) is tried
  // with each of them, as the rules may treat each differently.
  for (const pops of finiteCases(wY, g.pops)) {
    let n = 0
    const fresh = () => `⊥r${++n}`
    const lost = lostFact(wY, named, data, pops, executeRun(prepBack, executeRun(prepThere, pops, { fresh }), { fresh }))
    if (lost) return { ...lost, dropped: dropped.map(r => r.id) }
  }
  return { recoverable: true, reason: 'the other rules give back everything it carried', dropped: dropped.map(r => r.id) }
}

// The first fact of the generic population that does not come back, as
// { recoverable: false, reason }, or null.
function lostFact(wY, named, data, gPops, back) {
  const evG = makePopulationEvaluator(data(gPops)), evB = makePopulationEvaluator(data(back))
  for (const fid of named) {
    const have = new Set((evB.factTuples(fid).tuples ?? []).map(t => JSON.stringify(t.map(keyOf))))
    const lost = (evG.factTuples(fid).tuples ?? []).find(t => !have.has(JSON.stringify(t.map(keyOf))))
    if (lost) {
      const show = (c) => (typeof c === 'string' ? c : JSON.stringify(c))
      const col = wY.relational?.tables.flatMap(t => t.columns.map(c => ({ t, c }))).find(x => x.c.fact.id === fid)
      const what = col ? `${col.t.name}.${col.c.name} would lose values such as ${show(lost[col.c.v])} (row ${show(lost[col.c.t])})`
        : `${wY.ctx.factById.get(fid) ? readingName(wY.ctx.factById.get(fid), wY.ctx) : 'a fact type'} would lose facts such as (${lost.map(show).join(', ')})`
      return { recoverable: false, reason: `without it, ${what}` }
    }
  }
  return null
}

// The values of a value type when there are only a few: a boolean's, or a
// value range of single values. Null otherwise.
export function finiteValues(vt, role = null) {
  if (!vt) return null
  if (valueKindName(vt.datatypeAssignment) === 'boolean' || /^bool/i.test(vt.datatypeAssignment?.datatypeId ?? '')) return ['true', 'false']
  const r = role?.valueRange?.length ? role.valueRange : vt.valueRange ?? []
  return r.length && r.length <= 8 && r.every(x => x.type === 'single') ? r.map(x => String(x.value)) : null
}

// The population with each labelled null of a value type with few values
// replaced by each of them (at most 16 cases); the population itself when
// there is none.
export function finiteCases(w, pops) {
  const nulls = new Map()
  for (const f of w.ctx.facts) for (const t of pops.factPopulations?.[f.id] ?? []) t.forEach((c, i) => {
    if (typeof c !== 'string' || !c.startsWith('⊥') || nulls.has(c)) return
    const vals = finiteValues(w.ctx.otById.get(f.roles[i]?.objectTypeId), f.roles[i])
    if (vals) nulls.set(c, vals)
  })
  // Instances of an entity type: the values of its reference scheme (a
  // reference mode's value role, or a composite identifier's leaves).
  for (const [tid, cells] of Object.entries(pops.populations ?? {})) {
    if (w.ctx.otById.get(tid)?.kind !== 'entity' || !w.els) continue
    const leaves = keyLeaves(tid, w.ctx, w.els)
    if (!leaves) continue
    const sch = schemeOf(tid, w.els)
    const rmRole = sch?.kind === 'refMode' ? w.ctx.factById.get(sch.rm.factId)?.roles[sch.rm.vtRoleIndex] : null
    const flat = (c) => Array.isArray(c) ? c.flatMap(flat) : [c]
    for (const cell of cells) {
      const vs = flat(cell)
      if (vs.length !== leaves.length) continue
      vs.forEach((c, i) => {
        if (typeof c !== 'string' || !c.startsWith('⊥') || nulls.has(c)) return
        const vals = finiteValues(w.ctx.otById.get(leaves[i]), leaves.length === 1 ? rmRole : null)
        if (vals) nulls.set(c, vals)
      })
    }
  }
  // Rows of a table keyed by several columns: the key's values.
  for (const [tid, rows] of Object.entries(pops.populations ?? {})) {
    const pk = w.ctx.tableById?.get(tid)?.pk
    if (!pk || pk.length < 2) continue
    for (const row of rows) if (Array.isArray(row)) row.forEach((c, i) => {
      if (typeof c !== 'string' || !c.startsWith('⊥') || nulls.has(c) || !pk[i]) return
      const vals = finiteValues(pk[i].vt, pk[i].fact.roles[pk[i].v])
      if (vals) nulls.set(c, vals)
    })
  }
  if (!nulls.size) return [pops]
  // A null at a role with a uniqueness constraint of its own (a key) names
  // one object: two such nulls of one role get different values, or (more
  // of them than values) are left as they are.
  const byRole = new Map()
  const at = (n, r) => { const ns = byRole.get(r) ?? []; if (!ns.includes(n)) byRole.set(r, [...ns, n]) }
  for (const f of w.ctx.facts) {
    const unique = new Set((f.uniqueness ?? []).filter(u => u.roles?.length === 1).map(u => u.roles[0]))
    for (const t of pops.factPopulations?.[f.id] ?? []) t.forEach((c, i) => { if (unique.has(i) && nulls.has(c)) at(c, `${f.id}:${i}`) })
  }
  // The instances of an entity type (a table's rows by a one-column key).
  for (const [tid, cells] of Object.entries(pops.populations ?? {}))
    if (w.ctx.otById.get(tid)?.kind === 'entity') for (const c of cells) if (typeof c === 'string' && nulls.has(c)) at(c, `type:${tid}`)
  for (let changed = true; changed;) {
    changed = false
    for (const ns of byRole.values()) if (ns.some(n => nulls.has(n)) && (ns.some(n => !nulls.has(n)) || ns.length > nulls.get(ns[0]).length)) { ns.forEach(n => nulls.delete(n)); changed = true }
  }
  if (!nulls.size) return [pops]
  const apart = (cs) => [...byRole.values()].every(ns => {
    const vs = cs.filter(([n]) => ns.includes(n)).map(([, v]) => v)
    return new Set(vs).size === vs.length
  })
  let cases = [[]]
  for (const [n, vals] of nulls) cases = cases.flatMap(cs => vals.map(v => [...cs, [n, v]])).filter(apart).slice(0, 16)
  const text = JSON.stringify(pops)
  return cases.map(cs => JSON.parse(cs.reduce((s, [n, v]) => s.split(JSON.stringify(n)).join(JSON.stringify(v)), text)))
}

// What applying a plan changes, for the store: the new mapping (rules of the
// removed fact types dropped), the promoted elements, and the fact types to
// delete. Removals are checked together; one that is not recoverable with the
// others is kept. { mapping, promote: [id], remove: [factId], report: [text] }.
export function foldChanges(state, plan, { fold = null, remove = null } = {}) {
  const chosen = plan.items.filter(i => foldable(i) && (!fold || fold.includes(i.id)))
  const report = []
  const base = withImplicitRules(state, state.mappings.find(m => m.id === plan.mapping.id))
  let mapping = { ...base, rules: [...base.rules, ...chosen.filter(i => i.rule).map(i => i.rule)] }
  for (const i of chosen) {
    report.push(i.rule ? `Folded ${i.name} into the mapping as rule "${i.rule.name}"`
      : `Made ${i.name} stored, with its stored and its derived ${i.kind === 'fact' ? 'facts' : 'instances'}`)
  }
  for (const i of plan.items.filter(x => !foldable(x))) report.push(`Not folded: ${i.name} (${i.error})`)
  const after = promoted(state, chosen.map(i => i.id))
  const wanted = (remove ?? plan.candidates.filter(c => c.recoverable).map(c => c.factId))
  const removeIds = []
  for (const fid of wanted) {
    const r = recoverable(after, mapping, plan.side, [...removeIds, fid])
    const name = plan.candidates.find(c => c.factId === fid)?.name ?? 'a fact type'
    if (r.recoverable) removeIds.push(fid)
    else report.push(`Kept ${name}: ${r.reason}`)
  }
  if (removeIds.length) {
    const r = recoverable(after, mapping, plan.side, removeIds)
    mapping = { ...mapping, rules: mapping.rules.filter(x => !r.dropped.includes(x.id)) }
    for (const fid of removeIds) report.push(`Removed ${plan.candidates.find(c => c.factId === fid)?.name ?? 'a fact type'} and its rules`)
  }
  const changes = { mapping, promote: chosen.map(i => i.id), remove: removeIds,
    constraints: [], populations: after.populations, factPopulations: after.factPopulations, add: [], report }
  // Constraints the folded fact types get from the other side: a mandatory
  // role or a single-role uniqueness constraint that the mapping keeps
  // (accounting.js), e.g. a NOT NULL column that a removed fact type carried.
  const folded = chosen.filter(i => i.kind === 'fact').map(i => i.id)
  if (folded.length) {
    const sug = suggestedConstraints(foldedState(state, changes), mapping, plan.side, folded)
    changes.add = sug
    for (const c of sug) report.push(`Added ${c.label} (${c.status}: ${c.reason})`)
  }
  // Foreign keys of folded tables, to and from the tables with the same key.
  const tables = chosen.filter(i => i.kind === 'type').map(i => i.id)
  if (tables.length) {
    const fks = suggestedForeignKeys(foldedState(state, changes), mapping, plan.side, tables)
    changes.add = [...changes.add, ...fks]
    for (const c of fks) report.push(`Added ${c.label} (${c.status}: ${c.reason})`)
  }
  // The rules of semi-derived elements, as constraints, unless they read a
  // removed fact type (the mapping then carries what they said).
  for (const i of chosen.filter(x => x.constraint)) {
    const text = JSON.stringify(i.constraint.rule)
    const gone = removeIds.filter(fid => text.includes(JSON.stringify(fid)))
    const fk = i.constraint.graphical && changes.add.find(x => x.kind === 'fk' && JSON.stringify(x.constraint.sequences) === JSON.stringify(i.constraint.graphical.sequences))
    if (fk) report.push(`Kept the rule of ${i.name} as ${fk.label}`)
    else if (gone.length) report.push(`Dropped the rule of ${i.name}: it reads ${gone.map(fid => plan.candidates.find(c => c.factId === fid)?.name ?? 'a removed fact type').join(', ')}, which went`)
    else {
      changes.constraints.push({ id: i.id, ...i.constraint })
      report.push(`Kept the rule of ${i.name} as ${i.constraint.graphical ? 'a subset constraint' : 'a formula constraint'}`)
    }
  }
  return changes
}

// The state after a fold, without the store's diagram bookkeeping (for
// checks; the store applies the same changes with its own actions).
export function foldedState(state, changes) {
  const promote = new Set(changes.promote), remove = new Set(changes.remove)
  let facts = (state.facts ?? []).filter(f => !remove.has(f.id)).map(f => (promote.has(f.id) ? strip(f) : f))
  for (const a of changes.add ?? []) if (a.kind !== 'fk') facts = facts.map(f => (f.id !== a.factId ? f : addConstraint(f, a)))
  const fks = (changes.add ?? []).filter(a => a.kind === 'fk').map(a => a.constraint)
  const factPopulations = Object.fromEntries(Object.entries(changes.factPopulations ?? state.factPopulations ?? {}).filter(([id]) => !remove.has(id)))
  return {
    ...state,
    mappings: (state.mappings ?? []).map(m => (m.id === changes.mapping.id ? changes.mapping : m)),
    objectTypes: (state.objectTypes ?? []).map(o => (promote.has(o.id) ? strip(o) : o)),
    facts, populations: changes.populations ?? state.populations, factPopulations,
    constraints: [...(state.constraints ?? []).map(c => (c.sequences ? { ...c, sequences: c.sequences.map(q => (q ?? []).filter(m => !remove.has(m?.factId))) } : c)), ...fks],
  }
}

// Foreign keys a folded table of a relational side X can have, that the
// mapping keeps: from its primary key to another table's primary key of the
// same value types, and back (a vertical split gives both).
// [{ kind: 'fk', constraint, key, label, status, reason }].
export function suggestedForeignKeys(state, mapping, X, tableIds) {
  mapping = withImplicitRules(state, mapping)
  const ctx = sideContext(state, sideSchemaId(mapping, X))
  if (!ctx.relational) return []
  const keyOfTable = (t) => {
    const parts = referenceParts(t.id, elsOf(ctx))
    const cols = parts?.map(p => t.columns.find(c => c.fact.id === p.factId))
    return cols?.length && cols.every(Boolean) ? cols : null
  }
  const props = []
  const seq = (cols) => cols.map(c => ({ kind: 'role', factId: c.fact.id, roleIndex: c.v }))
  const has = (from, to) => ctx.constraints.some(c => c.constraintType === 'subset'
    && JSON.stringify(c.sequences?.[0]?.map(m => m.factId)) === JSON.stringify(from.map(x => x.fact.id))
    && JSON.stringify(c.sequences?.[1]?.map(m => m.factId)) === JSON.stringify(to.map(x => x.fact.id)))
  for (const id of tableIds) {
    const t = ctx.tableById.get(id)
    const k = t && keyOfTable(t)
    if (!k) continue
    for (const u of ctx.tables) {
      if (u.id === id) continue
      const ku = keyOfTable(u)
      if (!ku || ku.length !== k.length || ku.some((c, i) => c.vt.id !== k[i].vt.id)) continue
      for (const [a, b, A, B] of [[k, ku, t, u], [ku, k, u, t]]) {
        if (has(a, b)) continue
        const c = { ...mkSubset(ctx.schemaId), sequences: [seq(a), seq(b)], queries: [null, null] }
        props.push({ kind: 'fk', constraint: c, key: c.id,
          label: `FOREIGN KEY ${A.name}(${a.map(x => x.name).join(', ')}) → ${B.name}(${b.map(x => x.name).join(', ')})` })
      }
    }
  }
  if (!props.length) return []
  const st = { ...state, constraints: [...state.constraints, ...props.map(p => p.constraint)] }
  const steps = accountingSteps(st, mapping, { onlyKeys: new Set(props.map(p => p.key)) })
  let r
  for (;;) { const x = steps.next(); if (x.done) { r = x.value; break } }
  const byKey = new Map(r.sides[X].map(e => [e.key, e]))
  return props.filter(p => ['native', 'implied'].includes(byKey.get(p.key)?.status)).map(p => {
    const e = byKey.get(p.key)
    const wY = worldOf(state, sideSchemaId(mapping, other(X)))
    const by = [...new Set(e.by.map(b => relationalLabel(wY, b.key) ?? (b.entry ? `${b.entry.kind}: ${b.entry.subject}` : null)).filter(Boolean))]
    return { ...p, status: e.status, reason: by.length ? `kept by ${by.join('; ')}` : e.reason }
  })
}
const mkSubset = (schemaId) => ({ ...mkConstraint('subset', 0, 0), schemaId })

// An element made ordinary: no derivation rule, nor a table rule it came from.
export const strip = (x) => { const { derivation, derivationRule, tableRuleId, ...rest } = x; return rest }

export function addConstraint(f, a) {
  if (a.kind === 'mand') return { ...f, roles: f.roles.map((r, i) => (i === a.roleIndex ? { ...r, mandatory: true } : r)) }
  return { ...f, uniqueness: [...(f.uniqueness ?? []), { id: uid(), roles: [a.roleIndex] }] }
}

// Mandatory roles and single-role uniqueness constraints a fact type of side
// X lacks, that the mapping keeps: [{ factId, kind: 'mand'|'uc', roleIndex,
// key, label, status, reason }].
export function suggestedConstraints(state, mapping, X, factIds) {
  mapping = withImplicitRules(state, mapping)
  const ctx = sideContext(state, sideSchemaId(mapping, X))
  const props = []
  for (const fid of factIds) {
    const f = ctx.factById.get(fid)
    if (!f) continue
    const name = readingName(f, ctx)
    f.roles.forEach((r, i) => {
      const player = ctx.otById.get(r.objectTypeId)?.name ?? '?'
      if (!r.mandatory) props.push({ factId: fid, kind: 'mand', roleIndex: i, key: `${fid}:mand:${i}`, label: `a mandatory role for ${player} in ${name}` })
      const hasUc = (f.uniqueness ?? []).some(u => (u.roles ?? []).every(x => x === i))
      if (f.roles.length === 2 && !hasUc) props.push({ factId: fid, kind: 'uc', roleIndex: i, key: `${fid}:uc:${i}`, label: `uniqueness on the ${player} role of ${name}` })
    })
  }
  if (!props.length) return []
  let st = state
  for (const p of props) st = { ...st, facts: st.facts.map(f => (f.id === p.factId ? addConstraint(f, p) : f)) }
  // The keys of the added uniqueness constraints are by role list.
  const steps = accountingSteps(st, mapping, { onlyKeys: new Set(props.map(p => p.key)) })
  let r
  for (;;) { const x = steps.next(); if (x.done) { r = x.value; break } }
  const byKey = new Map(r.sides[X].map(e => [e.key, e]))
  return props.filter(p => ['native', 'implied'].includes(byKey.get(p.key)?.status)).map(p => {
    const e = byKey.get(p.key)
    const wY = worldOf(state, sideSchemaId(mapping, other(X)))
    const by = [...new Set(e.by.map(b => relationalLabel(wY, b.key) ?? (b.entry ? `${b.entry.kind}: ${b.entry.subject}` : null)).filter(Boolean))]
    return { ...p, status: e.status, reason: by.length ? `kept by ${by.join('; ')}` : e.reason }
  })
}

export { atomicOf, treeToSide, ownPattern, elsOf, snake }
