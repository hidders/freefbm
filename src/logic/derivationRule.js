// Derivation rules of derived and semi-derived subtypes, and of entity types
// without supertypes that are created through their reference scheme.
//
// A rule is a formula of the ORM2 logic with exactly one free variable, the
// subject, which ranges over the intersection of the subtype's direct
// supertypes (in subtype-link order) and is named after them: Student&Employee.
// For subtype S with rule φ:
//   derived       ∀x (S(x) ↔ φ(x))
//   semi-derived  ∀x (φ(x) → S(x))
//
// An entity type E with no supertype but a reference mode or a composite
// identifier can be derived too (workbench step 12): its rule's free
// variables are its reference values a1..an, one per part of the scheme, with
// ids ref:0..ref:n-1 (referenceParts), and every answer creates the instance
// those values identify:
//   derived       ∀a1..an (∃e (E has a1 ∧ … ∧ E has an) ↔ φ(a1..an))
//   semi-derived  ∀a1..an (φ(a1..an) → ∃e (E has a1 ∧ … ∧ E has an))
//
// Rules are stored on the object type (derivationRule) as JSON trees that the
// rule editor builds. Variables have ids, and their display names are made at
// render time, as in the Formalisation panel:
//
//   { t: 'hole' }                                   a part not filled in yet
//   { t: 'true' }
//   { t: 'not', arg }
//   { t: 'and' | 'or', args: [R, R, …] }
//   { t: 'implies' | 'iff', left, right }
//   { t: 'forall' | 'exists', v: { id, typeId }, body }
//   { t: 'count', op: '≤' | '≥' | '=', n, v: { id, typeId }, body }
//   { t: 'count', op: '..', n, m, v: { id, typeId }, body }   ∃^{n..m}
//   { t: 'tc', star, vars: [{ id, typeId }, { id, typeId }], body, args: [varId | null, varId | null] }
//                                                   [TC_{v,w} φ](s, t), the transitive
//                                                   closure of φ as a relation of v and w (with
//                                                   star the reflexive-transitive one); binds
//                                                   v and w in body only; over tuples of n
//                                                   positions vars is v₁ … vₙ w₁ … wₙ and args
//                                                   s₁ … sₙ t₁ … tₙ (tcParts in formula.js)
//   { t: 'fact', factId, args: [varId | null] }     args in roles[] order; factId
//                                                   can also be an implied link of a
//                                                   nested fact type, '<factId>_il_<i>'
//                                                   (roles: nested type, player)
//   { t: 'type', typeId, arg: varId | null }
//   { t: 'cmp', op: '=' | '≠', left: varId | null, right: varId | null }
//   { t: 'vcmp', op: '≈' | '≉' | '<' | '≤' | '>' | '≥', left: T, right: T }
//   { t: 'dpred', op, args: [T, …] }                data predicate
// where T is a data term (see src/logic/dataOperators.js): a hole, a
// variable's data value { t: 'var', id }, a constant { t: 'const', text }, an
// operator { t: 'op', op, args }, { t: 'if', cond: R, then: T, else: T }, or
// an aggregate { t: 'agg', fn, distinct, vars: [{ id, typeId }], cond: R, term: T }
// whose variables are in scope in cond and term.
// Older rules stored vcmp as left: varId, right: { var } | { const };
// upgradeRule turns them into terms.
//
// The subject's variable id is SUBJECT.

import {
  mkVar, mkMeetVar, forall, exists, count, countRange, not, truth, implies, iff, and, or,
  factAtom, typeAtom, cmp, vcmp, dpred, fn, ite, agg, tc, tcArity,
} from './formula.js'
import { renderFormula } from './renderFormula.js'
import { valueAccess, withValues, valueConstant } from './values.js'
import { sortOf, typeComparison, typePredicate, termVarIds, FAIL } from './dataOperators.js'
import { findRefMode, findCompositePI } from '../utils/refMode.js'

export const SUBJECT = 'subject'

export const DERIVATION_MODES = [
  { id: 'none',        label: 'Not derived' },
  { id: 'derived',     label: 'Derived' },
  { id: 'semiDerived', label: 'Semi-derived' },
]

export const hole = () => ({ t: 'hole' })

// The fact type a fact atom uses: a fact type of the schema, or an implied
// link of a nested fact type (ctx.linkById, from makeContext).
export const atomFact = (ctx, factId) => ctx.factById.get(factId) ?? ctx.linkById?.get(factId)

// The direct supertypes of a type, in subtype-link order.
export function directSupertypes(typeId, subtypes) {
  const out = []
  for (const st of (subtypes ?? [])) if (st.subId === typeId && !out.includes(st.superId)) out.push(st.superId)
  return out
}

// The parts of the reference scheme of an entity type without supertypes,
// which are the free variables of its rule when it is derived:
// [{ id: 'ref:i', typeId (the part's player), factId, roleIndex, entityRoleIndex }],
// or null when it has no reference mode or composite identifier. For a
// reference mode the instance is the value; for a composite identifier it is
// the list of the parts' cells, in this order.
export const refVarId = (i) => `ref:${i}`
export function referenceParts(typeId, state) {
  const facts = state.facts ?? [], objectTypes = state.objectTypes ?? []
  const ot = objectTypes.find(o => o.id === typeId)
  if (!ot || ot.kind !== 'entity') return null
  const rm = findRefMode(ot, facts, objectTypes)
  if (rm) return [{ id: refVarId(0), typeId: rm.vtId, factId: rm.factId, roleIndex: rm.vtRoleIndex, entityRoleIndex: 1 - rm.vtRoleIndex, refMode: true }]
  const cp = findCompositePI(ot, facts, objectTypes, state.constraints)
  if (!cp || (!cp.factIds && cp.entityRoleIndex == null)) return null
  const raw = cp.factIds
    ? cp.factIds.map((fid, i) => ({ factId: fid, entityRoleIndex: cp.entityRoleIndices[i], roleIndex: cp.identifyingRoleIndices[i] }))
    : cp.identifyingRoleIndices.map(ri => ({ factId: cp.factId, entityRoleIndex: cp.entityRoleIndex, roleIndex: ri }))
  const parts = raw.map((p, i) => ({ id: refVarId(i), ...p, typeId: facts.find(f => f.id === p.factId)?.roles[p.roleIndex]?.objectTypeId }))
  return parts.every(p => p.typeId) ? parts : null
}

// The free variables of a type's rule ([{ id, typeIds }]): the subject for a
// subtype, the reference values for an entity type created through its
// reference scheme, or null when the type can't be derived.
export function ruleRoots(typeId, state) {
  const supers = directSupertypes(typeId, state.subtypes)
  if (supers.length) return [{ id: SUBJECT, typeIds: supers }]
  const parts = referenceParts(typeId, state)
  return parts ? parts.map(p => ({ id: p.id, typeIds: [p.typeId] })) : null
}

// Why a type can't be derived, or null when it can.
export function whyNotDerivableType(typeId, state) {
  const ot = (state.objectTypes ?? []).find(o => o.id === typeId)
  if (!ot) return 'The type no longer exists'
  if (directSupertypes(typeId, state.subtypes).length) return null
  if (ot.kind !== 'entity') return 'Only a subtype or an entity type can be derived'
  if (!referenceParts(typeId, state)) return 'An entity type that is not a subtype can be derived only through its reference scheme: give it a reference mode or a preferred composite identifier'
  return null
}

export function isDerived(ot) {
  return ot?.derivation === 'derived' || ot?.derivation === 'semiDerived'
}

// The ORM2 mark after the name of a derived (*) or semi-derived (+) type.
export const derivationMark = (ot) => (ot?.derivation === 'derived' ? '*' : ot?.derivation === 'semiDerived' ? '+' : '')

// ── Upgrading older rules ────────────────────────────────────────────────────

const upgraded = new WeakMap()

// The rule with value comparisons in the older form (variable ids and
// { var } / { const } sides) turned into terms. The same rule object always
// gives the same result, so typing information keyed by its nodes stays valid.
export function upgradeRule(rule) {
  if (!rule || typeof rule !== 'object') return rule
  if (upgraded.has(rule)) return upgraded.get(rule)
  const side = (x) => (x && typeof x === 'object' && 't' in x ? x
    : x && typeof x === 'object' && 'const' in x ? { t: 'const', text: String(x.const ?? '') }
    : x && typeof x === 'object' ? (x.var != null ? { t: 'var', id: x.var } : hole())
    : x != null ? { t: 'var', id: x } : hole())
  const up = (n) => {
    switch (n?.t) {
      case 'not': return { ...n, arg: up(n.arg) }
      case 'and': case 'or': return { ...n, args: n.args.map(up) }
      case 'implies': case 'iff': return { ...n, left: up(n.left), right: up(n.right) }
      case 'forall': case 'exists': case 'count': case 'tc': return { ...n, body: up(n.body) }
      case 'vcmp': {
        if (n.left && typeof n.left === 'object' && 't' in n.left && n.right && 't' in n.right) return n
        return { t: 'vcmp', op: n.op, left: side(n.left), right: side(n.right) }
      }
      default: return n
    }
  }
  const out = JSON.stringify(rule).includes('"vcmp"') ? up(rule) : rule
  upgraded.set(rule, out)
  return out
}

// ── Tree access ──────────────────────────────────────────────────────────────
//
// A path is a list of keys from the root, e.g. ['body', 'args', 1].

export function getAt(node, path) {
  return path.reduce((n, k) => n?.[k], node)
}

export function setAt(node, path, value) {
  if (path.length === 0) return value
  const [k, ...rest] = path
  const copy = Array.isArray(node) ? [...node] : { ...node }
  copy[k] = setAt(node[k], rest, value)
  return copy
}

// The child slots of a node, as [key, …] paths relative to the node.
export function childPaths(n) {
  switch (n?.t) {
    case 'not': return [['arg']]
    case 'and': case 'or': return n.args.map((_, i) => ['args', i])
    case 'implies': case 'iff': return [['left'], ['right']]
    case 'forall': case 'exists': case 'count': case 'tc': return [['body']]
    case 'vcmp': return [['left'], ['right']]
    case 'dpred': case 'op': return n.args.map((_, i) => ['args', i])
    case 'if': return [['cond'], ['then'], ['else']]
    case 'agg': return n.fn === 'count' ? [['cond']] : [['cond'], ['term']]
    default: return []
  }
}

// Whether the slot at a path holds a data term (rather than a formula).
export function isTermSlot(rule, path) {
  if (!path.length) return false
  const last = path[path.length - 1]
  const parentPath = path.slice(0, typeof last === 'number' ? -2 : -1)
  const parent = getAt(rule, parentPath)
  switch (parent?.t) {
    case 'vcmp': case 'op': case 'dpred': return true
    case 'if': case 'agg': return last !== 'cond'
    default: return false
  }
}

const QUANT = new Set(['forall', 'exists', 'count'])

// The variables in scope at a path, outermost first: the subject, then the
// variable of every quantifier and aggregate above the path.
export function varsInScope(rule, path, subjectTypeIds) {
  const out = [{ id: SUBJECT, typeIds: subjectTypeIds }]
  let n = rule
  for (let i = 0; i < path.length; i++) {
    if (QUANT.has(n?.t) && path[i] === 'body') out.push({ id: n.v.id, typeIds: [n.v.typeId] })
    if (n?.t === 'tc' && path[i] === 'body') for (const v of n.vars) out.push({ id: v.id, typeIds: [v.typeId] })
    if (n?.t === 'agg' && (path[i] === 'cond' || path[i] === 'term'))
      for (const v of (n.vars ?? [])) out.push({ id: v.id, typeIds: [v.typeId] })
    n = n?.[path[i]]
  }
  return out
}

// ── Types ────────────────────────────────────────────────────────────────────

// Subtype structure of the schema, for the typing checks.
export function typeGraph(state) {
  const subtypes = state.subtypes ?? []
  const memo = new Map()
  // The type and all its (transitive) supertypes.
  const up = (id) => {
    if (memo.has(id)) return memo.get(id)
    const seen = new Set([id]), todo = [id]
    while (todo.length) {
      const t = todo.pop()
      for (const st of subtypes) if (st.subId === t && !seen.has(st.superId)) { seen.add(st.superId); todo.push(st.superId) }
    }
    memo.set(id, seen)
    return seen
  }
  // The subtypes that an exclusion or exclusive-or constraint between subtype
  // links makes mutually exclusive: one list of subtype ids per constraint.
  const subOf = new Map(subtypes.map(st => [st.id, st.subId]))
  const exclusive = (state.constraints ?? [])
    .filter(c => (c.constraintType === 'exclusion' || c.constraintType === 'exclusiveOr') && (c.sequences?.length ?? 0) >= 2
      && c.sequences.every(q => q?.length === 1 && q[0]?.kind === 'subtype' && subOf.has(q[0].subtypeId)))
    .map(c => c.sequences.map(q => subOf.get(q[0].subtypeId)))
  // Whether no instance can be both an a and a b: each lies at or below
  // another of a set of mutually exclusive subtypes.
  const disjoint = (a, b) => {
    const ua = up(a), ub = up(b)
    return exclusive.some(subs => subs.some((x, i) => ua.has(x) && subs.some((y, j) => j !== i && y !== x && ub.has(y))))
  }
  // How well a variable of types typeIds (an intersection) fits a place for
  // instances of placeId: 'ok' when it is the place's type or a subtype of it,
  // 'overlap' when the two share a supertype (only some instances fit),
  // 'disjoint' when they share one but are mutually exclusive, and 'none'
  // when they lie in different hierarchies. With 'disjoint' and 'none' the
  // variable can never be in the place.
  const fit = (typeIds, placeId) => {
    if (!placeId) return 'ok'
    if (typeIds.some(t => up(t).has(placeId))) return 'ok'
    const placeUp = up(placeId)
    if (!typeIds.some(t => [...up(t)].some(a => placeUp.has(a)))) return 'none'
    if (typeIds.some(t => disjoint(t, placeId))) return 'disjoint'
    return 'overlap'
  }
  return { up, fit, disjoint }
}

// Every type a variable can range over: object types and objectified fact types.
export function allTypeOptions(state) {
  const out = [
    ...(state.objectTypes ?? []).map(o => ({ id: o.id, name: o.name || 'Unnamed', kind: o.kind, schemaId: o.schemaId })),
    ...(state.facts ?? []).filter(f => f.objectified)
      .map(f => ({ id: f.id, name: f.objectifiedName || 'Unnamed', kind: 'nested', schemaId: f.schemaId })),
  ]
  return withSchemaNames(out, state.schemas, x => x.name, (x, name) => ({ ...x, name }), state.schemaRoles)
    .sort((a, b) => a.name.localeCompare(b.name))
}

// Items of several schemas (a view's rule reads two), with the schema's name
// after the label of each whose label occurs in another schema too; for a
// view (roles: schema id → 'source' | 'target') that word in brackets.
export function withSchemaNames(items, schemas, labelOf, withLabel, roles = null) {
  if (!schemas?.length || new Set(items.map(x => x.schemaId)).size < 2) return items
  const where = new Map()
  for (const x of items) where.set(labelOf(x), (where.get(labelOf(x)) ?? new Set()).add(x.schemaId))
  const sname = (id) => schemas.find(s => s.id === id)?.name ?? '?'
  return items.map(x => (where.get(labelOf(x)).size <= 1 ? x
    : withLabel(x, roles?.[x.schemaId] ? `${labelOf(x)} (${roles[x.schemaId]})` : `${labelOf(x)} · ${sname(x.schemaId)}`)))
}

// ── Display names ────────────────────────────────────────────────────────────

// Builds formula variables for the subject and every quantifier, and their
// display names, by rendering just the binding structure of the rule.
export function ruleVariables(rule, subjectTypeIds, ctx) {
  return formulaVariables(rule, [{ id: SUBJECT, typeIds: subjectTypeIds }], ctx)
}

// The same for a formula with free variables roots ([{ id, typeIds }]).
export function formulaVariables(rule, roots, ctx) {
  const vars = new Map(roots.map(r => [r.id, mkMeetVar(r.typeIds)]))
  const skeleton = (n) => {
    switch (n?.t) {
      case 'not': return not(skeleton(n.arg))
      case 'and': case 'or': return { t: n.t, args: n.args.map(skeleton) }
      case 'implies': case 'iff': return { t: n.t, left: skeleton(n.left), right: skeleton(n.right) }
      case 'forall': case 'exists': case 'count': {
        const v = mkVar(n.v.typeId)
        vars.set(n.v.id, v)
        return { t: n.t === 'count' ? 'exists' : n.t, vars: [v], body: skeleton(n.body) }
      }
      case 'tc': {
        const vs = n.vars.map(w => { const fv = mkVar(w.typeId); vars.set(w.id, fv); return fv })
        return { t: 'exists', vars: vs, body: skeleton(n.body) }
      }
      case 'vcmp': case 'dpred': {
        const parts = childPaths(n).flatMap(p => termSkeleton(getAt(n, p)))
        return parts.length ? { t: 'and', args: [truth(), ...parts] } : truth()
      }
      default: return truth()
    }
  }
  // The binding structure inside a term: if-conditions and aggregates.
  const termSkeleton = (x) => {
    switch (x?.t) {
      case 'if': return [skeleton(x.cond), ...termSkeleton(x.then), ...termSkeleton(x.else)]
      case 'op': return (x.args ?? []).flatMap(termSkeleton)
      case 'agg': {
        const vs = (x.vars ?? []).map(w => { const fv = mkVar(w.typeId); vars.set(w.id, fv); return fv })
        return [{ t: 'exists', vars: vs, body: { t: 'and', args: [skeleton(x.cond), ...termSkeleton(x.term)] } }]
      }
      default: return []
    }
  }
  const names = new Map()
  renderFormula(forall(roots.map(r => vars.get(r.id)), skeleton(rule)), ctx, names)
  const nameOf = new Map([...vars].map(([id, v]) => [id, names.get(v) ?? '?']))
  return { vars, nameOf }
}

// ── Checking ─────────────────────────────────────────────────────────────────

// Checks a formula whose free variables are `roots` ([{ id, typeIds }]), the
// part shared by the rules of derived subtypes and derived fact types.
// opts: nameOf (display names of the variables), selfAndBelow (types whose use
// makes the rule circular, with selfName), selfFactId (the fact type a rule
// derives), positiveSelf (the rule may use selfFactId where it occurs
// positively: a semi-derived fact type, read as its least fixpoint),
// unavailable (Map varId → message for variables that may not be
// used here), and extra ([{ node, path, scope }]: atoms checked on their own,
// with their own scope). Returns { issues, used }, used = the ids of the
// variables the formula and the extra atoms use.
export function checkFormula(rule, roots, opts, state, ctx, typing = { sorts: new Map(), params: new Map() }) {
  const issues = []
  const nameOf = opts.nameOf
  const graph = typeGraph(state)
  const name = (id) => nameOf.get(id) ?? '?'
  const typeLabel = (typeIds) => typeIds.map(ctx.typeName).join('&')
  const err = (path, message) => issues.push({ path, severity: 'error', message })
  const warn = (path, message) => issues.push({ path, severity: 'warning', message })
  const used = new Set()
  const selfAndBelow = opts.selfAndBelow ?? new Set()
  const selfName = opts.selfName ?? ''

  // The variable a reference names, or null with an error when it is missing
  // or no longer in scope.
  const use = (path, id, scope, what) => {
    if (id == null) { err(path, `${what} is not chosen yet`); return null }
    const v = scope.find(s => s.id === id)
    if (!v) {
      err(path, opts.unavailable?.get(id) ?? `${what} refers to a variable that is no longer in scope`)
      return null
    }
    used.add(id)
    return v
  }
  // Why a variable of typeIds can never be an instance of placeId (fit
  // 'none' or 'disjoint'), or null when it can. Such an atom is always false,
  // which is allowed but likely a mistake.
  const never = (typeIds, placeId) => {
    const f = graph.fit(typeIds, placeId)
    if (f === 'none') return `${typeLabel(typeIds)} and ${ctx.typeName(placeId)} have no common supertype`
    if (f === 'disjoint') return `${typeLabel(typeIds)} and ${ctx.typeName(placeId)} are mutually exclusive`
    return null
  }
  const alwaysFalse = 'so this is always false and the formula can be simplified'
  // A variable sharing a supertype with the place is fine: whether it is in
  // the place depends on the population.
  const place = (path, v, placeId, where) => {
    const why = never(v.typeIds, placeId)
    if (why) warn(path, `${name(v.id)} can never be ${where}: ${why}, ${alwaysFalse}`)
  }
  const valueOf = (path, v) => {
    const t = v.typeIds.find(id => valueAccess(id, ctx))
    if (!t) { err(path, `${name(v.id)} has no data value: ${typeLabel(v.typeIds)} is not a value type and has no reference mode`); return null }
    return valueAccess(t, ctx)
  }

  // The typing context of the data terms of an atom (dataOperators.js).
  const termTyping = (scope) => ({
    sorts: typing.sorts, params: typing.params, err,
    varSort(id, p) {
      const v = use(p, id, scope, 'The variable')
      const a = v && valueOf(p, v)
      return a ? sortOf(a.kindName) : FAIL
    },
    formula: (cond, p) => walk(cond, p, scope, 0),
    bind(vars, p) {
      vars.forEach((w, i) => {
        if (!w?.typeId || !(ctx.otById.has(w.typeId) || ctx.factById.get(w.typeId)?.objectified))
          err([...p, 'vars', i], 'The variable has no type')
      })
      return termTyping([...scope, ...vars.map(w => ({ id: w.id, typeIds: [w.typeId] }))])
    },
  })

  // pol: 1 where the part occurs positively (under an even number of
  // negations, outside the left of → and outside ↔), -1 negatively, 0 both or
  // under a counting quantifier that is not monotone.
  const walk = (n, path, scope, pol = 1) => {
    switch (n?.t) {
      case undefined: case 'hole':
        err(path, 'This part of the formula is not filled in yet')
        return
      case 'true': return
      case 'not': walk(n.arg, [...path, 'arg'], scope, -pol); return
      case 'and': case 'or':
        n.args.forEach((a, i) => walk(a, [...path, 'args', i], scope, pol))
        return
      case 'implies': case 'iff':
        walk(n.left, [...path, 'left'], scope, n.t === 'iff' ? 0 : -pol)
        walk(n.right, [...path, 'right'], scope, n.t === 'iff' ? 0 : pol)
        return
      case 'tc': {
        // Over tuples of k positions: vars v₁ … v_k w₁ … w_k, args s₁ … s_k
        // t₁ … t_k; position i of each tuple ranges over one type.
        const vs = n.vars ?? []
        const k = tcArity(n)
        if (vs.length !== 2 * k || (n.args ?? []).length !== 2 * k)
          err(path, 'The transitive closure needs as many start and end variables as binders, the same number for each tuple')
        const at = (i) => (k === 1 ? '' : ` at position ${(i % k) + 1}`)
        vs.forEach((w, i) => {
          if (!w?.typeId || !(ctx.otById.has(w.typeId) || ctx.factById.get(w.typeId)?.objectified))
            err(path, `The ${i < k ? 'first' : 'second'} variable of the transitive closure${at(i)} has no type`)
        })
        for (let i = 0; i < k; i++) {
          const a = vs[i], b = vs[k + i]
          if (k > 1 && a?.typeId && b?.typeId && graph.fit([a.typeId], b.typeId) === 'none')
            err(path, `The variables of the transitive closure${at(i)} are of types in different type hierarchies, ${ctx.typeName(a.typeId)} and ${ctx.typeName(b.typeId)}`)
        }
        ;(n.args ?? []).forEach((id, i) => {
          const end = i >= k
          const a = use(path, id, scope, `The ${end ? 'end' : 'start'} of the transitive closure${at(i)}`)
          const w = vs[i]
          if (a && w?.typeId && graph.fit(a.typeIds, w.typeId) === 'none')
            err(path, `${name(a.id)} cannot be the ${end ? 'end' : 'start'} of this transitive closure${at(i)}: ${typeLabel(a.typeIds)} and ${ctx.typeName(w.typeId)} are in different type hierarchies`)
        })
        walk(n.body, [...path, 'body'], [...scope, ...vs.map(w => ({ id: w.id, typeIds: [w.typeId] }))], pol)
        return
      }
      case 'forall': case 'exists': case 'count':
        if (!n.v?.typeId || !(ctx.otById.has(n.v.typeId) || ctx.factById.get(n.v.typeId)?.objectified))
          err(path, 'The quantified variable has no type')
        if (n.t === 'count' && !(Number.isInteger(n.n) && n.n >= 0))
          err(path, 'The bound of a counting quantifier must be a whole number of 0 or more')
        if (n.t === 'count' && n.op === '..' && Number.isInteger(n.n)) {
          if (!(Number.isInteger(n.m) && n.m >= 0))
            err(path, 'The upper bound of a counting quantifier must be a whole number of 0 or more')
          else if (n.m < n.n)
            err(path, 'The upper bound of a counting quantifier is below its lower bound')
        }
        walk(n.body, [...path, 'body'], [...scope, { id: n.v.id, typeIds: [n.v.typeId] }],
          n.t !== 'count' || n.op === '≥' ? pol : 0)
        return
      case 'fact': {
        const fact = atomFact(ctx, n.factId)
        if (!fact) { err(path, 'The fact type no longer exists'); return }
        if (fact.id === opts.selfFactId && !(opts.positiveSelf && pol === 1))
          err(path, opts.positiveSelf
            ? 'The rule uses the fact type it derives under a negation (or in a part that is not monotone), so it has no least fixpoint'
            : 'The rule uses the fact type it derives, so it defines it in terms of itself')
        fact.roles.forEach((r, i) => {
          const v = use(path, n.args?.[i], scope, `Argument ${i + 1}`)
          if (selfAndBelow.has(r.objectTypeId) && !(opts.positiveSelf && pol === 1))
            (opts.positiveSelf ? err : warn)(path, `The rule uses a role of ${ctx.typeName(r.objectTypeId)}${opts.positiveSelf ? ' where it is not positive' : ''}, so it defines ${selfName} in terms of itself${opts.positiveSelf ? ' without a least fixpoint' : ''}`)
          else if (v) place(path, v, r.objectTypeId, `in a ${ctx.typeName(r.objectTypeId)} role`)
        })
        return
      }
      case 'type': {
        if (!ctx.otById.has(n.typeId) && !ctx.factById.get(n.typeId)?.objectified) { err(path, 'The type no longer exists'); return }
        const v = use(path, n.arg, scope, 'The argument')
        if (!v) return
        const why = never(v.typeIds, n.typeId)
        if (why) warn(path, `${name(v.id)} can never be a ${ctx.typeName(n.typeId)}: ${why}, ${alwaysFalse}`)
        if (selfAndBelow.has(n.typeId) && !(opts.positiveSelf && pol === 1))
          (opts.positiveSelf ? err : warn)(path, `The rule refers to ${ctx.typeName(n.typeId)}${opts.positiveSelf ? ' under a negation (or in a part that is not monotone)' : ''}, so it defines ${selfName} in terms of itself${opts.positiveSelf ? ' without a least fixpoint' : ''}`)
        return
      }
      case 'cmp': {
        const a = use(path, n.left, scope, 'The left side')
        const b = use(path, n.right, scope, 'The right side')
        const why = a && b && b.typeIds.map(t => never(a.typeIds, t)).find(Boolean)
        if (why) warn(path, `${name(a.id)} and ${name(b.id)} can never be the same object: ${why}, ${alwaysFalse}`)
        return
      }
      case 'vcmp': case 'dpred': {
        const tc = termTyping(scope)
        if (n.t === 'vcmp') typeComparison(n, path, tc)
        else typePredicate(n, path, tc)
        return
      }
      default:
        err(path, 'Unknown kind of formula')
    }
  }
  if (rule !== undefined) walk(rule, [], roots)
  for (const x of (opts.extra ?? [])) walk(x.node, x.path, x.scope, 0)
  return { issues, used }
}

// The subtype and the types below it, whose use makes its rule circular.
function selfAndBelowOf(typeId, subtypes) {
  const out = new Set([typeId])
  for (let grew = true; grew;) {
    grew = false
    for (const st of (subtypes ?? [])) if (out.has(st.superId) && !out.has(st.subId)) { out.add(st.subId); grew = true }
  }
  return out
}

// Issues with a rule for subtype `typeId`: [{ path, severity, message }],
// severity 'error' (the rule is not a valid derivation rule) or 'warning'.
// With `typing`, the sorts of the data terms are recorded in typing.sorts and
// typing.params (see typeComparison in dataOperators.js); they are keyed by
// the nodes of upgradeRule(rule).
export function checkRule(rule, typeId, state, ctx, typing = { sorts: new Map(), params: new Map() }) {
  rule = upgradeRule(rule)
  const supers = directSupertypes(typeId, state.subtypes)
  if (!supers.length) {
    const why = whyNotDerivableType(typeId, state)
    if (why) return [{ path: [], severity: 'error', message: why }]
    if (!rule) return [{ path: [], severity: 'error', message: 'There is no derivation rule yet' }]
    // Created through its reference scheme: the rule gives the reference values.
    const parts = referenceParts(typeId, state)
    const roots = parts.map(p => ({ id: p.id, typeIds: [p.typeId] }))
    const { nameOf } = formulaVariables(rule, roots, ctx)
    const { issues, used } = checkFormula(rule, roots, {
      nameOf, selfAndBelow: selfAndBelowOf(typeId, state.subtypes), selfName: ctx.typeName(typeId),
      positiveSelf: ctx.otById.get(typeId)?.derivation === 'semiDerived',
    }, state, ctx, typing)
    for (const p of parts) {
      if (!used.has(p.id) && !issues.some(i => i.severity === 'error'))
        issues.push({ path: [], severity: 'error',
          message: `The rule does not mention ${nameOf.get(p.id) ?? ctx.typeName(p.typeId)}, so it does not say which ${ctx.typeName(typeId)} objects there are` })
      const f = ctx.factById.get(p.factId)
      if (f?.derivation === 'derived' || f?.derivation === 'semiDerived')
        issues.push({ path: [], severity: 'error', message: `The reference scheme of ${ctx.typeName(typeId)} uses a derived fact type` })
    }
    return issues
  }
  if (!rule) return [{ path: [], severity: 'error', message: 'There is no derivation rule yet' }]
  const { nameOf } = ruleVariables(rule, supers, ctx)
  const { issues, used } = checkFormula(rule, [{ id: SUBJECT, typeIds: supers }], {
    nameOf, selfAndBelow: selfAndBelowOf(typeId, state.subtypes), selfName: ctx.typeName(typeId),
    positiveSelf: ctx.otById.get(typeId)?.derivation === 'semiDerived',
  }, state, ctx, typing)
  if (!used.has(SUBJECT) && !issues.some(i => i.severity === 'error'))
    issues.push({ path: [], severity: 'warning',
      message: `The rule does not mention ${supers.map(ctx.typeName).join('&')}, so it holds for all of them or for none` })
  return issues
}

// ── Formalisation ────────────────────────────────────────────────────────────

// The formula of a rule that checkRule accepts, for the given variables (from
// ruleVariables) and the typing that checkRule recorded.
export function ruleFormula(rule, vars, ctx, typing) {
  rule = upgradeRule(rule)
  const v = (id) => vars.get(id)
  const value = (x) => {
    const t = (x.typeIds ?? [x.typeId]).find(id => valueAccess(id, ctx))
    return valueAccess(t, ctx)
  }
  const tr = (n) => {
    switch (n.t) {
      case 'true': return truth()
      case 'not': return not(tr(n.arg))
      case 'and': return and(n.args.map(tr))
      case 'or': return or(n.args.map(tr))
      case 'implies': return implies(tr(n.left), tr(n.right))
      case 'iff': return iff(tr(n.left), tr(n.right))
      case 'forall': return forall([v(n.v.id)], tr(n.body))
      case 'exists': return exists([v(n.v.id)], tr(n.body))
      case 'count': return n.op === '..' ? countRange(n.n, n.m, [v(n.v.id)], tr(n.body)) : count(n.op, n.n, [v(n.v.id)], tr(n.body))
      case 'tc': return tc(n.vars.map(w => v(w.id)), tr(n.body), n.args.map(v), !!n.star)
      case 'fact': return factAtom(n.factId, n.args.map(v))
      case 'type': return typeAtom(n.typeId, v(n.arg))
      case 'cmp': return cmp(n.op, v(n.left), v(n.right))
      case 'vcmp': case 'dpred': {
        // The data values of the variables the terms use, through their
        // reference modes where needed.
        const ids = termVarIds(n)
        return withValues(ids.map(id => ({ x: v(id), access: value(v(id)) })), (...vs) => {
          const term = termIn(new Map(ids.map((id, i) => [id, vs[i]])))
          return n.t === 'vcmp' ? vcmp(n.op, term(n.left), term(n.right)) : dpred(n.op, n.args.map(term))
        })
      }
      default: return truth()
    }
  }
  // Data terms, with valueOf mapping the ids of the variables they use to the
  // variables that hold their data values.
  const termIn = (valueOf) => (x) => {
    const term = termIn(valueOf)
    switch (x.t) {
      case 'var': return valueOf.get(x.id)
      case 'const': return valueConstant(x.text, typing.sorts.get(x))
      case 'op': return fn(x.op, x.args.map(term))
      case 'if': return ite(tr(x.cond), term(x.then), term(x.else))
      case 'agg': {
        // The aggregate's own variables whose data values the term uses
        // through a reference mode get a value variable of the aggregate, as
        // in Sum{CourseCode | Course, CourseCode : … ∧ Course has CourseCode}.
        // A reference mode is one-to-one, so the bag stays the same.
        const own = x.vars.map(w => v(w.id))
        const extra = [], atoms = [], inner = new Map(valueOf)
        if (x.fn !== 'count') {
          const ownIds = new Set(x.vars.map(w => w.id))
          for (const id of termVarIds(x.term)) {
            if (!ownIds.has(id)) continue
            const access = value(v(id))
            if (!access.via) { inner.set(id, v(id)); continue }
            const w = mkVar(access.via.valueTypeId)
            extra.push(w)
            atoms.push(factAtom(access.via.factId, access.via.valueIndex === 0 ? [w, v(id)] : [v(id), w]))
            inner.set(id, w)
          }
        }
        return agg(x.fn, !!x.distinct, [...own, ...extra], and(...atoms, tr(x.cond)),
          x.fn === 'count' ? null : termIn(inner)(x.term))
      }
      default: return null
    }
  }
  return tr(rule)
}

const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a')
const listAnd = (xs) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`

// "Student who is an Employee is a TeachingAssistant if and only if …", or for
// an entity type created through its reference scheme "There is an Address
// with Street, City if and only if …".
export function derivationHeading(ot, supers, ctx, state = null) {
  if (!supers.length) {
    const parts = state ? referenceParts(ot.id, state) : null
    const conn = ot.derivation === 'semiDerived' ? 'if' : 'if and only if'
    const name = ctx.typeName(ot.id)
    return `There is ${article(name)} ${name}${parts ? ` with ${listAnd(parts.map(p => ctx.typeName(p.typeId)))}` : ''} ${conn} …`
  }
  const names = supers.map(ctx.typeName)
  const sub = ctx.typeName(ot.id)
  const who = names.length > 1 ? ` who is ${listAnd(names.slice(1).map(n => `${article(n)} ${n}`))}` : ''
  const conn = ot.derivation === 'semiDerived' ? 'if' : 'if and only if'
  return `${names[0]}${who} is ${article(sub)} ${sub} ${conn} …`
}

// The Formalisation panel entry for a derived or semi-derived subtype.
export function derivationEntry(ot, state, ctx) {
  const supers = directSupertypes(ot.id, state.subtypes)
  const semi = ot.derivation === 'semiDerived'
  const parts = supers.length ? null : referenceParts(ot.id, state)
  const base = { key: `${ot.id}:derivation`, elementId: ot.id,
    kind: semi ? 'Semi-derivation rule' : 'Derivation rule',
    subject: supers.length || parts ? derivationHeading(ot, supers, ctx, state) : ctx.typeName(ot.id) }
  const typing = { sorts: new Map(), params: new Map() }
  const errors = checkRule(ot.derivationRule, ot.id, state, ctx, typing).filter(i => i.severity === 'error')
  if (errors.length) return { ...base, note: `No formula yet. ${errors[0].message}.` }
  const rule = upgradeRule(ot.derivationRule)
  if (parts) {
    // ∀a1..an (∃e (E has a1 ∧ … ∧ E has an) ↔ φ)
    const { vars } = formulaVariables(rule, parts.map(p => ({ id: p.id, typeIds: [p.typeId] })), ctx)
    const as = parts.map(p => vars.get(p.id))
    const e = mkVar(ot.id)
    const byFact = new Map()
    for (const p of parts) {
      const f = ctx.factById.get(p.factId)
      if (!byFact.has(p.factId)) byFact.set(p.factId, Array(f?.roles.length ?? 2).fill(null))
      const args = byFact.get(p.factId)
      args[p.entityRoleIndex] = e
      args[p.roleIndex] = vars.get(p.id)
    }
    const ident = exists([e], and([...byFact].map(([fid, args]) => factAtom(fid, args))))
    const phi = ruleFormula(rule, vars, ctx, typing)
    return { ...base, formula: forall(as, semi ? implies(phi, ident) : iff(ident, phi)) }
  }
  const { vars } = ruleVariables(rule, supers, ctx)
  const x = vars.get(SUBJECT)
  const phi = ruleFormula(rule, vars, ctx, typing)
  const s = typeAtom(ot.id, x)
  return { ...base, formula: forall([x], semi ? implies(phi, s) : iff(s, phi)) }
}

// Validation messages for every derived or semi-derived type.
export function derivationIssues(state, ctx) {
  const out = []
  for (const ot of (state.objectTypes ?? [])) {
    if (!isDerived(ot)) continue
    for (const i of checkRule(ot.derivationRule, ot.id, state, ctx))
      out.push({ ot, ...i })
  }
  return out
}
