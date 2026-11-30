// Constraints over derived elements that the other schema has no view of
// (Rmap's per-element choice, rmap.js `notViews`): each atom of such an
// element is replaced by its rule's formula, its bound variables renamed
// apart, so the constraint speaks of stored elements only and can be
// carried as an assertion (translate.js). FBM logic is closed under this:
//
//   F(ā) of a fully derived fact type without computed roles, rule
//     ∀x̄ (F(x̄) ↔ ∃z̄ φ), is ∃z̄ φ[x̄ := ā];
//   with computed roles ȳ (terms t̄, the rule's F2), F(ā, b̄) is
//     ∃z̄ (φ ∧ ȳ ≈ t̄)[x̄ := ā, ȳ := b̄] (aggregates stay terms), but the
//     values the rule computes are added to their type's population (FBM
//     logic, rules of fact types), where the other schema has no column
//     holding them, so no quantifier may range over them: a quantifier
//     over a b of a computed role is split by where b's value comes from
//     (`splitComputed`): ∀b ψ is ∀b ψ (only when b is also read elsewhere,
//     a column then binding it) ∧ ∀x̄ z̄ (φ → ψ[b := t]), one conjunct per
//     computed role b fills in ψ; ∃b ψ the matching disjunction; a count
//     with bounds 0 and 1 two such bindings with different values;
//   D(a) of a fully derived subtype, ∀x (D(x) ↔ φ), is φ[x := a], and a
//     variable of type D ranges over its supertype guarded by φ (∀x:D ψ is
//     ∀x:E (φ(x) → ψ), ∃x:D ψ is ∃x:E (φ(x) ∧ ψ), and so for counts and
//     aggregates).
//
// Transitive closures in a rule stay closures (WITH RECURSIVE in SQL). A
// semi-derived element without a view is stored whole, so its atoms stay.
// A fully derived entity type without supertypes (identified by reference
// values ā, rule ∀ā (∃e ident(e, ā) ↔ φ(ā))) keeps its variables and type
// atoms: the translation names its instances by their reference values, as
// for any entity type, and guards them by φ over those values (`roots`,
// which translateEntry takes).

import { factRuleFormulas, isComputedRole } from '../logic/factDerivation.js'
import { derivationEntry, referenceParts } from '../logic/derivationRule.js'
import { makeContext } from '../logic/constraintFormulas.js'

class UnfoldError extends Error {}
const fail = (m) => { throw new UnfoldError(m) }
const isVar = (x) => x && typeof x === 'object' && !Array.isArray(x) && !x.t && x.typeId !== undefined
const and = (args) => {
  const flat = args.filter(Boolean).flatMap(a => (a.t === 'and' ? a.args : [a])).filter(a => a.t !== 'true')
  return flat.length === 0 ? { t: 'true' } : flat.length === 1 ? flat[0] : { t: 'and', args: flat }
}

// Whether a formula names one of the ids (fact atoms, type atoms, variable
// types).
export function namesAny(f, ids) {
  if (!ids?.size) return false
  const seen = new Set()
  const go = (n) => {
    if (!n || typeof n !== 'object' || seen.has(n)) return false
    seen.add(n)
    if (Array.isArray(n)) return n.some(go)
    if (isVar(n)) return ids.has(n.typeId) || (n.typeIds ?? []).some(t => ids.has(t))
    if ((n.t === 'fact' && ids.has(n.factId)) || (n.t === 'type' && ids.has(n.typeId))) return true
    return Object.values(n).some(go)
  }
  return go(f)
}

// The formula f (formula.js syntax) with every atom of the elements in
// `ids` (fully derived fact types and subtypes) unfolded: { formula } or
// { error }.
export function unfoldDerived(state, f, ids, ctx = makeContext(state)) {
  const defs = new Map()
  const supersOf = (id) => (state.subtypes ?? []).filter(l => l.subId === id).map(l => l.superId)
  const isRoot = (id) => ids.has(id) && !supersOf(id).length && !!(state.objectTypes ?? []).find(o => o.id === id)
  const name = (id) => ctx.otById?.get(id)?.name ?? ctx.factById?.get(id)?.readingParts?.join(' ').trim() ?? id
  // { params: [Var], body } of an element's rule: the atom's arguments and
  // what the atom says of them.
  const defOf = (id) => {
    if (defs.has(id)) return defs.get(id)
    const fact = ctx.factById?.get(id) ?? (state.facts ?? []).find(x => x.id === id)
    const ot = !fact ? ctx.otById?.get(id) ?? (state.objectTypes ?? []).find(x => x.id === id) : null
    let g
    if (fact) {
      const fs = factRuleFormulas(fact, state, ctx)
      if (fs.error) fail(`the rule of ${name(id)} has no formula (${fs.error.message})`)
      g = fs.iff ?? fs.f2 ?? fail(`the rule of ${name(id)} does not say which facts hold`)
    } else if (ot) {
      const e = derivationEntry(ot, state, ctx)
      if (!e.formula) fail(`the rule of ${ot.name} has no formula`)
      g = e.formula
      if (!supersOf(id).length) {
        const params = []
        while (g.t === 'forall') { params.push(...g.vars); g = g.body }
        if (g.t !== 'iff' || g.left?.t !== 'exists') fail(`the rule of ${ot.name} has an unexpected form`)
        const d = { params, body: g.right, root: true }
        defs.set(id, d)
        return d
      }
    } else fail(`it names an element that is not in its schema`)
    while (g.t === 'forall') g = g.body
    if ((g.t !== 'iff' && g.t !== 'implies') || !['fact', 'type'].includes(g.left?.t))
      fail(`the rule of ${name(id)} has an unexpected form`)
    const params = g.left.t === 'fact' ? g.left.args : [g.left.arg]
    const d = { params, body: g.right, subjectType: params[0] }
    if (fact) {
      // The equations of computed roles, tagged so that a quantifier over
      // their values can be split; and each role's term and condition.
      const comp = fact.roles.map((r, i) => (isComputedRole(fact, r) ? i : null)).filter(i => i != null)
      if (comp.length) {
        const ys = new Map(comp.map(i => [params[i], i]))
        const parts = []
        const tag = (n) => {
          if (!n || typeof n !== 'object' || isVar(n)) return n
          if (Array.isArray(n)) return n.map(tag)
          if (n.t === 'vcmp' && n.op === '≈' && ys.has(n.left)) { const e = { ...n, _computed: { factId: id, i: ys.get(n.left) } }; parts.push(e); return e }
          return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, tag(v)]))
        }
        d.body = tag(d.body)
        let b = d.body
        const zs = []
        while (b.t === 'exists') { zs.push(...b.vars); b = b.body }
        const cond = and((b.t === 'and' ? b.args : [b]).filter(c => !c._computed))
        d.sources = new Map(parts.map(e => [e._computed.i, { vars: [...params.filter(p => !ys.has(p)), ...zs], cond, term: e.right }]))
      }
    }
    defs.set(id, d)
    return d
  }

  // A copy of def's body with its parameters the given arguments and its
  // other variables fresh.
  const instantiate = (d, args) => instantiateDef(d, args)

  let depth = 0
  const deeper = (fn) => { if (++depth > 40) fail('its derived elements unfold without end'); try { return fn() } finally { depth-- } }

  // Variables of unfolded types become variables of a supertype (the type
  // the rule's subject has), guarded by the rule.
  const retype = (vars, sub) => {
    const guards = []
    const out = vars.map(v => {
      let x = v
      while (ids.has(x.typeId) && !isRoot(x.typeId)) {
        const d = defOf(x.typeId)
        const nv = { ...x, typeId: d.subjectType.typeId, ...(d.subjectType.typeIds ? { typeIds: d.subjectType.typeIds } : {}) }
        if (!d.subjectType.typeIds) delete nv.typeIds
        guards.push({ t: 'type', typeId: x.typeId, arg: nv })
        x = nv
      }
      if (x !== v) sub.set(v, x)
      return x
    })
    return { vars: out, guards }
  }

  const go = (n, sub) => {
    if (!n || typeof n !== 'object') return n
    if (Array.isArray(n)) return n.map(x => go(x, sub))
    if (isVar(n)) return sub.get(n) ?? n
    switch (n.t) {
      case 'fact':
        if (ids.has(n.factId)) return deeper(() => go(instantiate(defOf(n.factId), n.args.map(a => go(a, sub))), sub))
        break
      case 'type':
        if (ids.has(n.typeId) && !isRoot(n.typeId)) return deeper(() => go(instantiate(defOf(n.typeId), [go(n.arg, sub)]), sub))
        break
      case 'forall': case 'exists': case 'count': {
        const s2 = new Map(sub)
        const { vars, guards } = retype(n.vars, s2)
        const gs = guards.map(g => go(g, s2))
        if (n.t === 'forall') {
          if (!gs.length) return { ...n, vars, body: go(n.body, s2) }
          const body = n.body.t === 'implies'
            ? { t: 'implies', left: and([...gs, go(n.body.left, s2)]), right: go(n.body.right, s2) }
            : { t: 'implies', left: and(gs), right: go(n.body, s2) }
          return { ...n, vars, body }
        }
        return { ...n, vars, body: and([...gs, go(n.body, s2)]) }
      }
      case 'agg': {
        const s2 = new Map(sub)
        const { vars, guards } = retype(n.vars, s2)
        return { ...n, vars, cond: and([...guards.map(g => go(g, s2)), go(n.cond, s2)]), term: go(n.term, s2) }
      }
      case 'tc':
        if (n.vars.some(v => ids.has(v.typeId) && !isRoot(v.typeId))) fail('it takes a transitive closure over a derived type without a view')
        break
    }
    return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, go(v, sub)]))
  }
  try {
    const formula = splitComputed(go(f, new Map()), defOf)
    // The root types it still names, with their rules (each unfolded too).
    const roots = new Map()
    const rootIds = new Set([...ids].filter(isRoot))
    for (let more = true; more;) {
      more = false
      for (const r of rootIds) {
        if (roots.has(r) || !namesAny([formula, ...[...roots.values()].map(d => d.body)], new Set([r]))) continue
        const d = defOf(r)
        roots.set(r, { params: d.params, body: go(d.body, new Map()) })
        more = true
      }
    }
    return { formula, roots }
  } catch (e) {
    if (e instanceof UnfoldError) return { error: e.message }
    throw e
  }
}

// ── Quantifiers over computed values ─────────────────────────────────────────

const FALSE = { t: 'not', arg: { t: 'true' } }
const or = (args) => (args.length === 1 ? args[0] : { t: 'or', args })
const forallOf = (vars, body) => (vars.length ? { t: 'forall', vars, body } : body)
const existsOf = (vars, body) => (vars.length ? { t: 'exists', vars, body } : body)
const tagOf = (n) => (n && typeof n === 'object' && n.t === 'vcmp' && n._computed) || null

// How y occurs in n: { tags: Map("factId:i" → { factId, i }), plain }.
function occurrences(n, y, acc = { tags: new Map(), plain: false }) {
  if (!n || typeof n !== 'object') return acc
  if (n === y) { acc.plain = true; return acc }
  if (isVar(n)) return acc
  if (Array.isArray(n)) { n.forEach(x => occurrences(x, y, acc)); return acc }
  const t = tagOf(n)
  if (t && n.left === y) { acc.tags.set(`${t.factId}:${t.i}`, t); occurrences(n.right, y, acc); return acc }
  for (const v of Object.values(n)) occurrences(v, y, acc)
  return acc
}

// The variables a formula binds.
function boundIn(n, out = new Set()) {
  if (!n || typeof n !== 'object' || isVar(n)) return out
  if (Array.isArray(n)) { n.forEach(x => boundIn(x, out)); return out }
  if (['forall', 'exists', 'count', 'agg', 'tc'].includes(n.t)) for (const v of n.vars ?? []) out.add(v)
  for (const v of Object.values(n)) boundIn(v, out)
  return out
}

// ψ[y := t], its bound variables fresh. A fact atom with y as an argument
// becomes ∃u (F(…u…) ∧ u ≈ t), u bound by the atom.
function substTerm(psi, y, t) {
  const fresh = new Map([...boundIn(psi)].map(v => [v, { ...v }]))
  const go = (n) => {
    if (!n || typeof n !== 'object') return n
    if (n === y) return t
    if (isVar(n)) return fresh.get(n) ?? n
    if (Array.isArray(n)) return n.map(go)
    if (tagOf(n) && n.left === y) return { t: 'vcmp', op: '≈', left: t, right: go(n.right) }
    switch (n.t) {
      case 'fact': {
        if (!n.args.includes(y)) break
        const us = []
        const args = n.args.map(a => { if (a !== y) return go(a); const u = { ...y }; delete u.typeIds; us.push(u); return u })
        return existsOf(us, and([{ t: 'fact', factId: n.factId, args }, ...us.map(u => ({ t: 'vcmp', op: '≈', left: u, right: t }))]))
      }
      case 'type': if (n.arg === y) return { t: 'true' }; break
      case 'cmp': case 'tc': if (JSON.stringify(n, (k, v) => (v === y ? '__y__' : v)).includes('__y__')) fail('it compares a computed value as an entity'); break
    }
    return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, go(v)]))
  }
  return go(psi)
}

// What ψ says of a value no derived atom of it computes (its equations for
// y false): 'true', 'false' or null (not a constant).
function constantFor(psi, y) {
  const cst = (n) => {
    if (!n || typeof n !== 'object') return null
    if (tagOf(n) && n.left === y) return 'false'
    switch (n.t) {
      case 'true': return 'true'
      case 'not': { const c = cst(n.arg); return c === 'true' ? 'false' : c === 'false' ? 'true' : null }
      case 'and': { const cs = n.args.map(cst); return cs.includes('false') ? 'false' : cs.every(c => c === 'true') ? 'true' : null }
      case 'or': { const cs = n.args.map(cst); return cs.includes('true') ? 'true' : cs.every(c => c === 'false') ? 'false' : null }
      case 'implies': { const l = cst(n.left), r = cst(n.right); return l === 'false' || r === 'true' ? 'true' : l === 'true' && r === 'false' ? 'false' : null }
      case 'exists': return cst(n.body) === 'false' ? 'false' : null
      case 'forall': return cst(n.body) === 'true' ? 'true' : null
      case 'count': {
        if (cst(n.body) !== 'false') return null
        const { op, n: k } = n
        return (op === '≤' || op === '<' || (op === '=' && k === 0) || (op === '..' && n.n === 0)) ? 'true' : 'false'
      }
    }
    return null
  }
  return cst(psi)
}

// Every quantifier over a variable that fills a computed role of an
// unfolded fact type, split by where its values come from (see the top).
function splitComputed(f, defOf) {
  const done = new Set()
  const sourcesOf = (tags) => [...tags.values()].map(({ factId, i }) => {
    const d = defOf(factId)
    const s = d.sources?.get(i) ?? fail('a computed role has no term')
    // A fresh copy of the role's condition and term.
    const all = new Map([...s.vars, ...boundIn(s.cond), ...boundIn(s.term)].map(v => [v, { ...v }]))
    const copy = (n) => (!n || typeof n !== 'object' ? n : isVar(n) ? all.get(n) ?? n : Array.isArray(n) ? n.map(copy) : Object.fromEntries(Object.entries(n).map(([k, v]) => [k, copy(v)])))
    return { vars: s.vars.map(v => all.get(v)), cond: copy(s.cond), term: copy(s.term) }
  })
  const go = (n) => {
    if (!n || typeof n !== 'object' || isVar(n)) return n
    if (Array.isArray(n)) return n.map(go)
    if (['forall', 'exists', 'count'].includes(n.t)) {
      const y = n.vars.find(v => !done.has(v) && occurrences(n.body, v).tags.size)
      if (y) {
        const psi = n.body
        const { tags, plain } = occurrences(psi, y)
        const rest = n.vars.filter(v => v !== y)
        // y ≈ t as a conjunct of the body (∃, a count) or of the antecedent
        // (∀), with the rule's condition beside it: y's one value is t (a
        // value its type has, as the rule computes it), so t takes y's place.
        const conj = (x) => (!x ? [] : x.t === 'and' ? x.args.flatMap(conj) : [x])
        const top = n.t === 'forall' ? (psi.t === 'implies' ? conj(psi.left) : []) : conj(psi)
        const eq = top.find(c => tagOf(c) && c.left === y)
        if (eq) {
          const t = eq.right
          const guard = and([{ t: 'vcmp', op: '≈', left: t, right: t }, ...top.filter(c => c !== eq)])   // (t defined)
          if (n.t === 'exists') return go(existsOf(rest, substTerm(guard, y, t)))
          if (n.t === 'forall') return go(forallOf(rest, { t: 'implies', left: substTerm(guard, y, t), right: substTerm(psi.right, y, t) }))
          if (n.vars.length === 1) {
            // As many y as the guard holds: 0 or 1.
            const ok = (k) => ({ '≤': k <= n.n, '<': k < n.n, '≥': k >= n.n, '>': k > n.n, '=': k === n.n, '..': k >= n.n && k <= n.m })[n.op]
            const c = substTerm(guard, y, t)
            return go(ok(0) && ok(1) ? { t: 'true' } : ok(1) ? c : ok(0) ? { t: 'not', arg: c } : FALSE)
          }
        }
        const c = constantFor(psi, y)
        if (n.t === 'count') {
          if (n.vars.length !== 1) fail('it counts tuples with a computed value')
          if (plain || c !== 'false') fail('it counts values that may also be stored')
          const one = () => sourcesOf(tags).map(s => ({ ...s, body: substTerm(psi, y, s.term) }))
          const atLeast = () => or(one().map(s => existsOf(s.vars, and([s.cond, s.body]))))
          const atMost = () => {
            const a = one(), b = one()
            return { t: 'not', arg: or(a.flatMap(s => b.map(r => existsOf([...s.vars, ...r.vars],
              and([s.cond, r.cond, s.body, r.body, { t: 'vcmp', op: '≉', left: s.term, right: r.term }]))))) }
          }
          const { op, n: k } = n
          let out
          if ((op === '≥' && k === 1) || (op === '>' && k === 0)) out = atLeast()
          else if ((op === '≤' && k === 0) || (op === '<' && k === 1) || (op === '=' && k === 0)) out = { t: 'not', arg: atLeast() }
          else if ((op === '≤' && k === 1) || (op === '<' && k === 2)) out = atMost()
          else if (op === '=' && k === 1) out = and([atLeast(), atMost()])
          else fail('it counts computed values with bounds other than 0 and 1')
          return go(out)
        }
        // The values of y that no derived atom of ψ computes: kept where a
        // column reads y, else ψ must say nothing of them.
        const want = n.t === 'forall' ? 'true' : 'false'
        if (!plain && c !== want) fail(n.t === 'forall' ? 'it asks something of every value of a type, computed or not' : 'it asks for a value that may be computed or not')
        const parts = sourcesOf(tags).map(s => n.t === 'forall'
          ? forallOf([...rest, ...s.vars], { t: 'implies', left: s.cond, right: substTerm(psi, y, s.term) })
          : existsOf([...rest, ...s.vars], and([s.cond, substTerm(psi, y, s.term)])))
        if (plain) { done.add(y); parts.unshift(n) }
        return go(n.t === 'forall' ? and(parts) : or(parts))
      }
    }
    if (n.t === 'agg' && n.vars.some(v => occurrences(n.cond, v).tags.size || occurrences(n.term, v).tags.size)) fail('it aggregates computed values')
    return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, go(v)]))
  }
  const out = go(f)
  // (The tags are bookkeeping.)
  const strip = (n) => (!n || typeof n !== 'object' || isVar(n) ? n : Array.isArray(n) ? n.map(strip)
    : Object.fromEntries(Object.entries(n).filter(([k]) => k !== '_computed').map(([k, v]) => [k, strip(v)])))
  return strip(out)
}

// A copy of a rule's body (d: { params, body }) with its parameters the
// given arguments and its other variables fresh.
export function instantiateDef(d, args) {
  const map = new Map(d.params.map((p, i) => [p, args[i]]))
  const copy = (n) => {
    if (!n || typeof n !== 'object') return n
    if (Array.isArray(n)) return n.map(copy)
    if (isVar(n)) { if (!map.has(n)) map.set(n, { ...n }); return map.get(n) }
    return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, copy(v)]))
  }
  return copy(d.body)
}

// The membership of the roles a fully derived subtype without a view plays
// in fact types the other schema keeps: in S each player of such a role is
// a D by its type, in the tables only an instance of D's supertype, so the
// rule must hold of it. One pseudo-entry per role, ∀x:E ∀ȳ (F(…x…) → D(x)),
// to be unfolded and carried like the constraints over D.
export function membershipEntries(state, schemaId, ids, ctx = makeContext(state)) {
  const out = []
  for (const id of ids) {
    const D = (state.objectTypes ?? []).find(o => o.id === id)
    // (A type without supertypes: the players of its roles must have
    // reference values that meet its rule.)
    const sup = D && ((state.subtypes ?? []).find(l => l.subId === id)?.superId ?? id)
    if (!D) continue
    const ident = new Set(sup === id ? (referenceParts(id, state) ?? []).map(p => p.factId) : [])
    for (const f of state.facts ?? []) {
      if (f.schemaId !== schemaId || ids.has(f.id) || ident.has(f.id)) continue
      f.roles.forEach((r, i) => {
        if (r.objectTypeId !== id) return
        const args = f.roles.map((q, k) => ({ typeId: k === i ? sup : q.objectTypeId }))
        out.push({ key: `${id}:member:${f.id}:${i}`, elementId: id, kind: 'Membership',
          subject: `each ${ctx.typeName?.(sup) ?? sup} that plays a role of ${ctx.typeName?.(id) ?? D.name} is ${D.name}`,
          formula: { t: 'forall', vars: args, body: { t: 'implies', left: { t: 'fact', factId: f.id, args }, right: { t: 'type', typeId: id, arg: args[i] } } } })
      })
    }
  }
  return out
}
