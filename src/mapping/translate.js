// Carrying a constraint through a mapping (formula plan, step 3).
//
// A constraint χ of one schema that the other schema loses (accounting.js)
// can be added to that other schema as a formula constraint: χ with every
// atom replaced by what the mapping says it is there. As in Fold (fold.js)
// this goes through the mapping's atomic rules, those that map one fact type,
// or one entity type, between reference values:
//
//   - a variable x of an entity type E becomes the variables ȳ of E's
//     reference values; ∀x φ becomes ∀ȳ (E'(ȳ) → φ'), ∃x φ becomes
//     ∃ȳ (E'(ȳ) ∧ φ'), where E'(ȳ) is the other side of E's rule;
//   - a fact atom F(x̄) becomes the other side of F's rule, its frontier
//     variables the reference values of x̄, its other variables ∃-bound;
//   - an identifying fact (x has its reference value v) equates the values;
//   - value comparisons and data terms keep their form.
//
// translateEntry(state, mapping, entry, side) → { rule, deontic } (a rule
// tree over the other side's schema, derivationRule.js format) or { error }.
// asValueComparison(rule, ctx) recognises ∀x̄ (φ → x op y) as a value
// comparison constraint with φ as its join path.

import { expandSide, asSide, sideContext, SIDES } from './mapping.js'
import { keyLeaves, schemeParts, atomicRules } from './fold.js'
import { accountingSteps } from './accounting.js'
import { makeContext } from '../logic/constraintFormulas.js'
import { checkFormulaConstraint, formulaConstraintEntry } from '../logic/formulaConstraint.js'
import { asGraphical, graphicalFields } from './recognise.js'
import { mkConstraint } from '../store/storeHelpers.js'
import { withImplicitRules } from './sameModel.js'
import { isIndependentType } from '../utils/independence.js'
import { instantiateDef, unfoldDerived, namesAny } from './unfoldDerived.js'
import { tcParts } from '../logic/formula.js'

const other = (side) => (side === 'source' ? 'target' : 'source')
class TranslateError extends Error {}
const fail = (m) => { throw new TranslateError(m) }

const andOf = (args) => {
  const flat = args.filter(Boolean).flatMap(a => (a.t === 'and' ? a.args : [a])).filter(a => a.t !== 'true')
  return flat.length === 0 ? { t: 'true' } : flat.length === 1 ? flat[0] : { t: 'and', args: flat }
}
const orOf = (args) => (args.length === 1 ? args[0] : { t: 'or', args })
const existsAll = (vars, body) => vars.reduceRight((b, v) => ({ t: 'exists', v, body: b }), body)
const forallAll = (vars, body) => vars.reduceRight((b, v) => ({ t: 'forall', v, body: b }), body)

// `roots`: fully derived entity types without supertypes the other schema
// has no view of (unfoldDerived.js), type id → { params, body }: an
// instance of one is there when its reference values meet its rule.
export function translateEntry(state, mapping, entry, side, { roots = null } = {}) {
  mapping = withImplicitRules(state, mapping)
  const X = side, Y = other(side)
  const ctxs = { source: sideContext(state, mapping.sourceSchemaId), target: sideContext(state, mapping.targetSchemaId) }
  const ctxX = ctxs[X], ctxY = ctxs[Y]
  const els = { objectTypes: ctxX.objectTypes, facts: ctxX.facts, subtypes: ctxX.subtypes, constraints: ctxX.constraints }
  try {
    let f = entry.formula
    if (!f) fail('it has no formula')
    const deontic = f.t === 'obligatory'
    if (deontic) f = f.arg
    const atomics = atomicRules(mapping, X, ctxX, els)
    // A type whose rule names its instances by a key said as a formula (an
    // RDF class Derive identified by a key: fold.js formulaKeyParts) is named
    // by that key here too, not by its reference scheme (the IRI).
    const keyedMemo = new Map()
    const keyedParts = (typeId) => {
      if (keyedMemo.has(typeId)) return keyedMemo.get(typeId)
      keyedMemo.set(typeId, null)
      let out = null
      const seen = new Set(), todo = [typeId]
      while (todo.length && !out) {
        const t = todo.shift()
        if (seen.has(t)) continue
        seen.add(t)
        out = (atomics.types.get(t) ?? []).find(e => e.atomic.parts)?.atomic.parts ?? null
        for (const st of ctxX.subtypes) if (st.subId === t) todo.push(st.superId)
      }
      keyedMemo.set(typeId, out)
      return out
    }
    const partsFor = (typeId) => keyedParts(typeId) ?? schemeParts(typeId, ctxX, els)
    const leavesFor = (typeId, depth = 0) => {
      const kp = keyedParts(typeId)
      if (!kp || depth > 6) return keyLeaves(typeId, ctxX, els)
      const out = []
      for (const p of kp) { const l = leavesFor(p.player, depth + 1); if (!l) return null; out.push(...l) }
      return out
    }
    // A fully derived subtype that no rule maps on its own (Guess ORM2's
    // subtypes of a type column) is said by its rule: D(x) becomes φ_D(x).
    const unmapped = new Set(ctxX.objectTypes.filter(o => o.derivation === 'derived' && o.kind === 'entity' && !atomics.types.has(o.id)
      && ctxX.subtypes.some(l => l.subId === o.id)).map(o => o.id))
    if (namesAny(f, unmapped)) {
      const u = unfoldDerived(state, f, unmapped)
      if (u.error) fail(u.error)
      f = u.formula
    }
    let n = 0
    const slotType = new Map()   // slot var id → type id in Y (once known)
    const newSlot = () => { const id = `y${++n}`; return id }
    const env = new Map()        // Var (object) → [slot ids]
    const slotsOf = (x) => env.get(x) ?? fail('a variable is used outside its quantifier')

    // The other side of a rule, its frontier variables given by `front`
    // (name → slot id), its own variables fresh and ∃-bound.
    const instantiate = (ruleSide, front, what) => {
      const ex = expandSide(asSide(ruleSide), ctxY)
      const ren = new Map(), eqs = []
      const own = []
      const types = new Map(ex.vars.map(v => [v.id, v.typeId]))
      const bindVar = (v, y) => {
        // A value the constraint does not give (a subtype's row may also
        // hold its supertypes' keys): ∃ there, as in the rule's own side.
        if (!front.has(y)) {
          if (!types.get(v)) fail(`the rule for ${what} uses a value the constraint does not give`)
          const id = `z${++n}`
          own.push({ id, typeId: types.get(v) })
          slotType.set(id, types.get(v))
          front.set(y, id)
        }
        const s = front.get(y)
        if (types.get(v) && !slotType.has(s)) slotType.set(s, types.get(v))
        // A value of another value type (another column's type, say): a
        // variable of its own, equal to the slot by value.
        if (types.get(v) && slotType.get(s) !== types.get(v)) {
          if (!ren.has(v)) { const id = `z${++n}`; ren.set(v, id); own.push({ id, typeId: types.get(v) }) }
          eqs.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: ren.get(v) }, right: { t: 'var', id: s } })
          return
        }
        if (ren.has(v) && ren.get(v) !== s) eqs.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: ren.get(v) }, right: { t: 'var', id: s } })
        else ren.set(v, s)
      }
      const collect = (atoms) => {
        for (const a of atoms) {
          if (a.t === 'bind') bindVar(a.v, a.y)
          if (a.t === 'opt') collect(a.atoms)
        }
      }
      collect(ex.atoms)
      const r = (v) => {
        if (v == null) fail(`the rule for ${what} has an atom with a missing variable`)
        if (!ren.has(v)) { const id = `z${++n}`; ren.set(v, id); own.push({ id, typeId: types.get(v) }) }
        return ren.get(v)
      }
      const atomsOf = (atoms) => andOf(atoms.map(a => {
        switch (a.t) {
          case 'fact': return { t: 'fact', factId: a.factId, args: a.args.map(r) }
          // A variable has its type already.
          case 'type': return ctxY.otById.get(a.typeId)?.kind === 'value' || types.get(a.arg) === a.typeId ? (r(a.arg), null) : { t: 'type', typeId: a.typeId, arg: r(a.arg) }
          case 'bind': return null
          case 'const': return { t: 'vcmp', op: '≈', left: { t: 'var', id: r(a.v) }, right: { t: 'const', text: String(a.text ?? '').trim().replace(/^'(.*)'$/s, '$1') } }
          // The frontier values are given, so an optional part is there.
          case 'opt': return atomsOf(a.atoms)
          case 'not': {
            const before = own.length
            const body = atomsOf(a.atoms)
            const inner = own.splice(before)
            return { t: 'not', arg: existsAll(inner.map(v => ({ id: v.id, typeId: v.typeId })), body) }
          }
          default: return fail(`the rule for ${what} has a ${a.t} atom`)
        }
      }))
      const body = andOf([atomsOf(ex.atoms), ...eqs])
      return existsAll(own.map(v => ({ id: v.id, typeId: v.typeId })), body)
    }

    // E'(slots): an entity's existence on the other side.
    const entityGuard = (typeId, slots, x = null) => {
      const nested = ctxX.factById.get(typeId)?.objectified ? ctxX.factById.get(typeId) : null
      const t = ctxX.otById.get(typeId) ?? (nested && { ...nested, name: nested.objectifiedName ?? nested.name })
      if (!t || t.kind === 'value') return null
      const e = atomics.types.get(typeId)?.[0]
      if (!e && roots?.has(typeId)) {
        const d = roots.get(typeId)
        if (d.params.length !== slots.length) fail(`${t.name} has another number of reference values than its rule`)
        const ps = d.params.map(p => ({ ...p }))
        ps.forEach((p, i) => env.set(p, [slots[i]]))
        return tr(instantiateDef(d, ps))
      }
      if (!e && nested && x) {
        // An objectified fact type no rule maps on its own: its instances are
        // the facts, ∃p̄ (F(p̄) ∧ x is the nesting of F(p̄)).
        const ps = nested.roles.map(r => ({ typeId: r.objectTypeId }))
        return tr({ t: 'exists', vars: ps, body: { t: 'and', args: [{ t: 'fact', factId: nested.id, args: ps },
          ...ps.map((p, i) => ({ t: 'fact', factId: `${nested.id}_il_${i}`, args: [x, p] }))] } })
      }
      if (!e && x && needsCases(typeId)) {
        // No rule maps it on its own (Rmap gives it no table): an instance
        // of a type that is not independent plays some role besides its
        // identification, so it is there when it plays one of those.
        const plays = playedRoles(typeId)
        if (plays.length) return orOf(plays.map(({ fact, i }) => {
          const vars = fact.roles.map((r, k) => (k === i ? x : { typeId: r.objectTypeId }))
          return tr({ t: 'exists', vars: vars.filter((_, k) => k !== i), body: { t: 'fact', factId: fact.id, args: vars } })
        }))
      }
      if (!e) fail(`no mapping rule maps ${t.name} on its own`)
      return withKeyOf(typeId, slots, (ks) => withLeaves(e.atomic.key, ks, (front, extra) => andOf([instantiate(e.rule[Y], front, t.name), ...extra])))
    }
    // Frontier names of a rule's leaves matched to slots; constant leaves
    // become comparisons.
    const withLeaves = (leaves, slots, k) => {
      if (leaves.length !== slots.length) fail('a rule gives a type another identifier than its reference scheme')
      const front = new Map(), extra = []
      leaves.forEach((leaf, i) => {
        if (leaf.y != null) {
          if (front.has(leaf.y) && front.get(leaf.y) !== slots[i]) extra.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: front.get(leaf.y) }, right: { t: 'var', id: slots[i] } })
          else front.set(leaf.y, slots[i])
        } else extra.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: slots[i] }, right: { t: 'const', text: leaf.c } })
      })
      return k(front, extra)
    }

    // The roles of fact types that an instance of typeId plays besides its
    // identification: [{ fact, i }].
    const playedRoles = (typeId) => ctxX.facts.filter(f => f.derivation !== 'derived').flatMap(f => f.roles
      .map((r, i) => ({ fact: f, i, r }))
      .filter(({ r, i }) => r.objectTypeId === typeId && !identifying(f.id, i)))
      .map(({ fact, i }) => ({ fact, i }))
    const needsCases = (typeId) => {
      const t = ctxX.otById.get(typeId)
      return !!t && t.kind !== 'value' && !atomics.types.get(typeId)?.length && !roots?.has(typeId) && !isIndependentType(t, state.schemas) && playedRoles(typeId).length > 0
    }
    const subOf = (sub, sup) => sub === sup || ctxX.subtypes.some(st => st.subId === sub && subOf(st.superId, sup))
    const conjuncts = (n) => (!n ? [] : n.t === 'and' ? n.args.flatMap(conjuncts) : [n])
    // (Not an identifying fact: it only equates x's reference values with
    // others, so it says nothing of x's existence on the other side.)
    const identifying = (factId, i) => {
      const f = ctxX.factById.get(factId)
      return f?.roles.length === 2 && !!partsFor(f.roles[i]?.objectTypeId)?.some(q => q.factId === factId && q.entityRoleIndex === i)
    }
    const playsIn = (atoms, x) => atoms.some(a => a.t === 'fact' && a.args.some((v, i) => v === x
      && subOf(ctxX.factById.get(a.factId)?.roles[i]?.objectTypeId, x.typeId) && !identifying(a.factId, i)))

    const bind = (x) => {
      const leaves = leavesFor(x.typeId) ?? fail(`${ctxX.otById.get(x.typeId)?.name ?? 'a type'} has no reference scheme to carry over`)
      const slots = leaves.map(() => newSlot())
      slotOwner.set(slots, ownerOf(x.typeId))
      env.set(x, slots)
      return slots
    }
    // Whose identifier a type's instances are named by: a subtype with a
    // preferred identifier of its own names them by that one, others by
    // their supertype's. Slots of an entity are of one owner.
    const ownerOf = (typeId) => (partsFor(typeId) ?? []).map(p => p.factId).join(',') || typeId
    const slotOwner = new WeakMap()
    // slots of an entity named by another identifier than typeId's: typeId's
    // own key, found through the rule of a subtype that names both (an Rmap
    // row of a subtype with an identifier of its own keeps its supertypes'
    // keys). { slots, pre: the rule's other side or null, fresh: new slots }.
    const asKeyOf = (typeId, slots) => {
      const want = ownerOf(typeId), have = slotOwner.get(slots)
      if (!have || have === want) return { slots, pre: null, fresh: [] }
      // Each subtype rule that names two identifiers is a step from one to
      // the other; the shortest chain of steps (D's own, through B's own,
      // to A's).
      const steps = []
      for (const entries of atomics.types.values()) for (const e of entries) {
        const keys = [{ typeId: e.atomic.typeId, key: e.atomic.key }, ...(e.atomic.alt ?? [])]
        for (const a of keys) for (const b of keys) if (a !== b) steps.push({ e, from: a, to: b, a: ownerOf(a.typeId), b: ownerOf(b.typeId) })
      }
      const prev = new Map([[have, null]])
      const todo = [have]
      while (todo.length && !prev.has(want)) {
        const o = todo.shift()
        for (const st of steps) if (st.a === o && !prev.has(st.b)) { prev.set(st.b, st); todo.push(st.b) }
      }
      if (!prev.has(want)) return fail(`${ctxX.otById.get(typeId)?.name ?? 'a type'} is named by another identifier there, and no rule names both`)
      const path = []
      for (let o = want; prev.get(o); o = prev.get(o).a) path.unshift(prev.get(o))
      let cur = slots
      const pres = [], fresh = []
      for (const { e, from, to } of path) {
        if (from.key.length !== cur.length) fail('a rule gives a type another identifier than its reference scheme')
        const next = to.key.map(() => newSlot())
        const front = new Map(), extra = []
        const put = (leaf, s) => {
          if (leaf.y == null) { extra.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: s }, right: { t: 'const', text: leaf.c } }); return }
          if (front.has(leaf.y) && front.get(leaf.y) !== s) extra.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: front.get(leaf.y) }, right: { t: 'var', id: s } })
          else front.set(leaf.y, s)
        }
        from.key.forEach((leaf, i) => put(leaf, cur[i]))
        to.key.forEach((leaf, i) => put(leaf, next[i]))
        pres.push(instantiate(e.rule[Y], front, ctxX.otById.get(e.atomic.typeId)?.name ?? 'a subtype'), ...extra)
        fresh.push(...next)
        cur = next
      }
      slotOwner.set(cur, want)
      return { slots: cur, pre: andOf(pres), fresh }
    }
    // φ(k̄) with slots read as typeId's key: ∃k̄ (pre ∧ φ(k̄)) when they differ.
    const withKeyOf = (typeId, slots, k) => {
      const c = asKeyOf(typeId, slots)
      if (!c.pre) return k(slots)
      const body = k(c.slots)
      return existsAll(declared(c.fresh), andOf([c.pre, body]))
    }
    // A count of entities with a composite identifier, for bounds 0 and 1:
    // at least one is ∃s̄ (E(s̄) ∧ φ), at most one ¬∃s̄ s̄' (E(s̄) ∧ φ ∧
    // E(s̄') ∧ φ' ∧ s̄ ≉ s̄'), φ' φ translated again over new slots.
    const countOfComposite = (g) => {
      const x = g.vars[0]
      const once = () => {
        const slots = bind(x)
        const body = andOf([entityGuard(x.typeId, slots, x), tr(g.body)].filter(Boolean))
        return { slots, body, vars: declared(slots) }
      }
      const atLeastOne = () => { const a = once(); return existsAll(a.vars, a.body) }
      const atMostOne = () => {
        const a = once(), b = once()
        const differ = orOf(a.slots.map((s, i) => ({ t: 'vcmp', op: '≉', left: { t: 'var', id: s }, right: { t: 'var', id: b.slots[i] } })))
        return { t: 'not', arg: existsAll([...a.vars, ...b.vars], andOf([a.body, b.body, differ])) }
      }
      const { op, n } = g
      if (op === '≥' && n === 1) return atLeastOne()
      if ((op === '≤' && n === 0) || (op === '<' && n === 1)) return { t: 'not', arg: atLeastOne() }
      if ((op === '≤' && n === 1) || (op === '<' && n === 2)) return atMostOne()
      if (op === '=' && n === 1) return andOf([atLeastOne(), atMostOne()])
      return fail('it counts entities with a composite identifier')
    }
    const sameSlot = []   // slot pairs an identifying fact equates
    const typeOfSlot = (id) => {
      if (slotType.has(id)) return slotType.get(id)
      const seen = new Set([id]), todo = [id]
      while (todo.length) {
        const a = todo.pop()
        for (const [x, y] of sameSlot) for (const [u, w] of [[x, y], [y, x]]) {
          if (u !== a || seen.has(w)) continue
          if (slotType.has(w)) { slotType.set(id, slotType.get(w)); return slotType.get(w) }
          seen.add(w); todo.push(w)
        }
      }
      return undefined
    }
    const declared = (slots) => slots.map(id => ({ id, typeId: typeOfSlot(id) ?? fail('a value of the constraint has no counterpart in the other schema') }))

    const term = (t) => {
      if (t && !t.t && t.typeId) {
        const s = slotsOf(t)
        if (s.length !== 1) fail('it compares the value of an entity with a composite identifier')
        return { t: 'var', id: s[0] }
      }
      switch (t?.t) {
        case 'const': return { t: 'const', text: t.text }
        case 'fn': return { t: 'op', op: t.op, args: t.args.map(term) }
        case 'ite': return { t: 'if', cond: tr(t.cond), then: term(t.then), else: term(t.else) }
        case 'agg': {
          // An aggregate over the bindings of its variables (a computed
          // role's term, unfolded): the same aggregate over their values on
          // the other side, each entity variable guarded by its rule there.
          const slots = t.vars.map(bind)
          const known = conjuncts(t.cond)
          const guards = t.vars.map((x, i) => (playsIn(known, x) ? null : entityGuard(x.typeId, slots[i], x))).filter(Boolean)
          const cond = andOf([...guards, tr(t.cond)])
          const inner = t.term ? term(t.term) : undefined
          return { t: 'agg', fn: t.fn, distinct: !!t.distinct, vars: declared(slots.flat()), cond, ...(inner ? { term: inner } : {}) }
        }
      }
      return fail('it uses a term that is not carried over yet')
    }

    const tr = (g) => {
      switch (g.t) {
        case 'true': return { t: 'true' }
        case 'not': return { t: 'not', arg: tr(g.arg) }
        case 'and': return andOf(g.args.map(tr))
        case 'or': return orOf(g.args.map(tr))
        case 'implies': return { t: 'implies', left: tr(g.left), right: tr(g.right) }
        case 'iff': return { t: 'iff', left: tr(g.left), right: tr(g.right) }
        case 'forall': case 'exists': {
          // A variable of a type that no rule maps on its own: one case per
          // role it may play, ∀x φ as ∀x ∀ō (F(x, ō) → φ) for each such F
          // and ∃x φ as some ∃x ∃ō (F(x, ō) ∧ φ), so that in each case x
          // ranges over the values of that role's column.
          const known0 = conjuncts(g.t === 'forall' ? (g.body.t === 'implies' ? g.body.left : null) : g.body)
          const x = g.vars.find(v => !playsIn(known0, v) && needsCases(v.typeId))
          if (x) {
            const cases = playedRoles(x.typeId).map(({ fact, i }) => {
              const vars = fact.roles.map((r, k) => (k === i ? x : { typeId: r.objectTypeId }))
              const atom = { t: 'fact', factId: fact.id, args: vars }
              const more = [...g.vars, ...vars.filter((_, k) => k !== i)]
              if (g.t === 'exists') return { t: 'exists', vars: more, body: { t: 'and', args: [atom, ...conjuncts(g.body)] } }
              const [left, right] = g.body.t === 'implies' ? [conjuncts(g.body.left), g.body.right] : [[], g.body]
              return { t: 'forall', vars: more, body: { t: 'implies', left: { t: 'and', args: [atom, ...left] }, right } }
            })
            return (g.t === 'exists' ? orOf : andOf)(cases.map(tr))
          }
          const slots = g.vars.map(bind)
          // No guard where the formula itself says x is an E: x plays a role
          // of E (or of a subtype of E) in a fact atom of the antecedent.
          // (Through quantifiers of the same kind nested in it: ∀x ∀y (F(x, y) → ψ).)
          const inner = (n) => (n?.t === g.t ? inner(n.body) : n)
          const known = conjuncts(g.t === 'forall' ? (inner(g.body)?.t === 'implies' ? inner(g.body).left : null) : inner(g.body))
          const guards = g.vars.map((x, i) => (playsIn(known, x) ? null : entityGuard(x.typeId, slots[i], x))).filter(Boolean)
          const body = tr(g.body)
          const vars = declared(slots.flat())
          // ∀ȳ (E'(ȳ) → (ψ → χ)) is written ∀ȳ (E'(ȳ) ∧ ψ → χ).
          const guarded = !guards.length ? body
            : body.t === 'implies' ? { t: 'implies', left: andOf([...guards, body.left]), right: body.right }
            : { t: 'implies', left: andOf(guards), right: body }
          return g.t === 'forall'
            ? forallAll(vars, guarded)
            : existsAll(vars, andOf([...guards, body]))
        }
        case 'count': {
          if (g.vars.length !== 1) fail('it counts tuples of several variables')
          if (leavesFor(g.vars[0].typeId)?.length > 1) return countOfComposite(g)
          const slots = bind(g.vars[0])
          const guard = entityGuard(g.vars[0].typeId, slots, g.vars[0])
          const body = andOf([guard, tr(g.body)])
          const [v] = declared(slots)
          return g.op === '..' ? { t: 'count', op: '..', n: g.n, m: g.m, v, body } : { t: 'count', op: g.op, n: g.n, v, body }
        }
        case 'type': return entityGuard(g.typeId, slotsOf(g.arg), g.arg) ?? { t: 'true' }
        case 'cmp': {
          const a = slotsOf(g.left), b = slotsOf(g.right)
          if (a.length !== b.length) fail('it compares entities with different identifiers')
          const eqs = a.map((s, i) => ({ t: 'vcmp', op: g.op === '≠' ? '≉' : '≈', left: { t: 'var', id: s }, right: { t: 'var', id: b[i] } }))
          return g.op === '≠' ? orOf(eqs) : andOf(eqs)
        }
        case 'vcmp': return { t: 'vcmp', op: g.op, left: term(g.left), right: term(g.right) }
        case 'dpred': return { t: 'dpred', op: g.op, args: g.args.map(term) }
        case 'fact': {
          const fact = ctxX.factById.get(g.factId) ?? fail('it names a fact type that is not in its schema')
          const args = g.args.map(slotsOf)
          // An identifying fact: the reference values are the same.
          for (let e = 0; e < fact.roles.length && fact.roles.length === 2; e++) {
            const p = partsFor(fact.roles[e].objectTypeId)?.find(q => q.factId === fact.id && q.entityRoleIndex === e)
            if (!p) continue
            // (The part's value named by its own type's identifier.)
            return withKeyOf(fact.roles[e].objectTypeId, args[e], (es) => withKeyOf(fact.roles[p.roleIndex].objectTypeId, args[p.roleIndex], (vs) => {
              vs.forEach((s, i) => {
                const t = es[p.from + i]
                if (!slotType.has(s) && slotType.has(t)) slotType.set(s, slotType.get(t))
                if (!slotType.has(t) && slotType.has(s)) slotType.set(t, slotType.get(s))
                // (Neither known yet: a later atom may give one.)
                sameSlot.push([s, t])
              })
              return andOf(vs.map((s, i) => ({ t: 'vcmp', op: '≈', left: { t: 'var', id: es[p.from + i] }, right: { t: 'var', id: s } })))
            }))
          }
          const entry = atomics.facts.get(fact.id)?.[0]
          if (!entry) fail(`no mapping rule maps "${(fact.readingParts ?? []).join(' ').trim()}" on its own`)
          const leaves = entry.atomic.roles.flat()
          // Each argument named by its role player's identifier.
          const go = (i, done) => (i === args.length
            ? withLeaves(leaves, done.flat(), (front, extra) => andOf([instantiate(entry.rule[Y], front, 'a fact type'), ...extra]))
            : withKeyOf(fact.roles[i].objectTypeId, args[i], (ks) => go(i + 1, [...done, ks])))
          return go(0, [])
        }
        case 'tc': {
          // [TC_{v̄,w̄} φ](s̄, t̄): each position's variable becomes the slots
          // of its reference values, so the closure of φ's translation is
          // over the tuples of those values (one per position for entities
          // with one reference value each, several for a composite
          // identifier).
          const { v: vs, w: ws, s: ss, t: ts } = tcParts(g)
          const sv = vs.flatMap(bind), sw = ws.flatMap(bind)
          if (sv.length !== sw.length) fail('it takes a transitive closure from objects to objects identified by different numbers of values')
          const body = tr(g.body)
          if ([...ss, ...ts].some(a => !a)) fail('it uses a transitive closure with an open end')
          const s = ss.flatMap(slotsOf), t = ts.flatMap(slotsOf)
          if (s.length !== sv.length || t.length !== sv.length) fail('it takes a transitive closure whose ends are identified by other values than its steps')
          // Values of one key may sit in columns of several value types
          // there (e3_nr, e4_nr): the closure's binders and ends take the
          // types of v̄'s slots, met by ≈ where a slot has another.
          const v = declared(sv), w = declared(sw)
          const eq = (a, b) => ({ t: 'vcmp', op: '≈', left: { t: 'var', id: a }, right: { t: 'var', id: b } })
          const w1 = w.map((x, i) => (x.typeId === v[i].typeId ? x : { id: `${x.id}~w`, typeId: v[i].typeId }))
          const moved = w.filter((x, i) => w1[i] !== x)
          const step = moved.length ? existsAll(moved, andOf([body, ...moved.map(x => eq(x.id, `${x.id}~w`))])) : body
          const m = v.length
          const ends = [...s, ...t].map((x, j) => (slotType.get(x) === v[j % m].typeId ? { id: x } : { id: `${x}~e${j}`, typeId: v[j % m].typeId, of: x }))
          const tc = { t: 'tc', star: !!g.star, vars: [...v, ...w1], body: step, args: ends.map(e => e.id) }
          const outer = ends.filter(e => e.of)
          return outer.length ? existsAll(outer.map(({ id, typeId }) => ({ id, typeId })), andOf([...outer.map(e => eq(e.id, e.of)), tc])) : tc
        }
        default: return fail(`it uses ${g.t}`)
      }
    }
    const unique = new Set()
    for (const fy of ctxY.facts) {
      if (fy.roles?.length !== 2) continue
      for (const u of [...(fy.uniqueness ?? []).map(u => u.roles ?? []), ...(fy.preferredUniqueness ?? [])])
        if (u?.length === 1) unique.add(`${fy.id}:${u[0]}`)
    }
    const mandatory = new Set(ctxY.facts.flatMap(fy => (fy.roles ?? []).map((r, i) => (r.mandatory ? `${fy.id}:${i}` : null)).filter(Boolean)))
    // ∀x̄ (L ↔ R) as ∀x̄ (L → R) ∧ ∀x̄ (R → L): each direction's values are
    // then ranged over where its antecedent reads them (a value type of the
    // other schema may be split over several columns' types).
    const split = (g) => (g.t === 'forall' && g.body.t === 'iff'
      ? { t: 'and', args: [{ ...g, body: { t: 'implies', left: g.body.left, right: g.body.right } }, { ...g, body: { t: 'implies', left: g.body.right, right: g.body.left } }] }
      : g.t === 'and' ? { ...g, args: g.args.map(split) } : g)
    const rule = simplify(tr(split(f)), { unique, mandatory })
    return { rule, deontic }
  } catch (e) {
    if (e instanceof TranslateError) return { error: e.message }
    throw e
  }
}

// ── Simplification ───────────────────────────────────────────────────────────

// ∀y (… ∧ x ≈ y ∧ … → φ) and ∃y (… ∧ x ≈ y ∧ …) with x, y of one type: y is x.
// With `unique` (the binary fact type roles "factId:i" that are unique on
// their own), ∃z (F(z, v) ∧ …) where F(x, v) already holds there, z and x of
// one type and F's role of v unique: z is x (a row of a table found again
// through its key, as a translation does when a column of the row is read).
// `mandatory` ("factId:i") lets a guard F(z, v) on z's mandatory role go.
export function simplify(rule, { unique = null, mandatory = null } = {}) {
  const subst = (n, from, to) => JSON.parse(JSON.stringify(n).replaceAll(`"id":"${from}"`, `"id":"${to}"`)
    .replaceAll(`"arg":"${from}"`, `"arg":"${to}"`).replace(new RegExp(`"${from}"(?=[,\\]])`, 'g'), `"${to}"`))
  const typeOf = new Map()
  const note = (n) => { if (n && typeof n === 'object') { if ((n.t === 'forall' || n.t === 'exists' || n.t === 'count') && n.v) typeOf.set(n.v.id, n.v.typeId); Object.values(n).forEach(x => (Array.isArray(x) ? x.forEach(note) : note(x))) } }
  note(rule)
  const eqWith = (conj, y) => {
    const list = conj?.t === 'and' ? conj.args : conj ? [conj] : []
    for (const a of list) {
      if (a.t !== 'vcmp' || a.op !== '≈' || a.left?.t !== 'var' || a.right?.t !== 'var') continue
      const o = a.left.id === y ? a.right.id : a.right.id === y ? a.left.id : null
      if (o && o !== y && typeOf.get(o) === typeOf.get(y)) return { other: o, atom: a }
    }
    return null
  }
  const drop = (conj, atom) => (conj.t === 'and' ? andOf(conj.args.filter(a => a !== atom)) : { t: 'true' })
  const walk = (n) => {
    if (!n || typeof n !== 'object') return n
    if (Array.isArray(n)) return n.map(walk)
    let m = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, walk(v)]))
    if (m.t === 'forall' && m.body?.t === 'implies') {
      const hit = eqWith(m.body.left, m.v.id)
      if (hit) {
        const left = drop(m.body.left, hit.atom)
        const body = left.t === 'true' ? m.body.right : { ...m.body, left }
        return subst(body, m.v.id, hit.other)
      }
    }
    if (m.t === 'exists') {
      const hit = eqWith(m.body, m.v.id)
      if (hit) return subst(drop(m.body, hit.atom), m.v.id, hit.other)
    }
    if (m.t === 'and') m = andOf(m.args)
    return m
  }
  // ∃z over a conjunction with F(z, v), where the context knows F(x, v).
  const conjuncts = (n) => (n?.t === 'and' ? n.args : n ? [n] : [])
  const keyHit = (known, z, body) => {
    for (const a of conjuncts(body)) {
      if (a.t !== 'fact' || a.args?.length !== 2) continue
      const zi = a.args.indexOf(z)
      if (zi < 0 || a.args[1 - zi] === z || !unique.has(`${a.factId}:${1 - zi}`)) continue
      const v = a.args[1 - zi]
      const k = known.find(b => b.t === 'fact' && b.factId === a.factId && b.args[1 - zi] === v && b.args[zi] !== z && typeOf.get(b.args[zi]) === typeOf.get(z))
      if (k) return { other: k.args[zi], atom: a }
    }
    return null
  }
  const merge = (n, known) => {
    if (!n || typeof n !== 'object' || Array.isArray(n)) return n
    if (n.t === 'and') {
      const all = [...known, ...n.args]
      return andOf(n.args.map(a => merge(a, all.filter(b => b !== a))))
    }
    if (n.t === 'implies') {
      const left = merge(n.left, known)
      return { ...n, left, right: merge(n.right, [...known, ...conjuncts(left)]) }
    }
    if (n.t === 'exists') {
      const hit = keyHit(known, n.v.id, n.body)
      if (hit) return merge(subst(drop(n.body, hit.atom), n.v.id, hit.other), known)
      return { ...n, body: merge(n.body, known) }
    }
    if (n.t === 'forall') {
      // ∀v (∃z A ∧ B → R): when R reads a row again that A finds, z is
      // taken out of the antecedent, ∀v ∀z (A ∧ B → R), so R can use it;
      // and ∀v ∀z (L → R) with v only in L is ∀z (∃v L → R).
      const b = n.body
      const ex = b?.t === 'implies' ? conjuncts(b.left).filter(a => a.t === 'exists') : []
      if (ex.length) {
        let left = b.left, vars = []
        for (let k = 0; k < 4; k++) {
          const parts = conjuncts(left)
          const e = parts.find(a => a.t === 'exists')
          if (!e) break
          vars.push(e.v)
          left = andOf(parts.flatMap(a => (a === e ? conjuncts(e.body) : [a])))
        }
        const right = merge(b.right, [...known, ...conjuncts(left)])
        const used = (x, id) => JSON.stringify(x).includes(`"${id}"`)
        if (vars.some(v => used(right, v.id) && !used(b.right, v.id))) {
          const inner = forallAll(vars, { ...b, left, right })
          if (!used(right, n.v.id)) {
            // ∀v ∀z̄ (L → R), v not in R: ∀z̄ (∃v L → R), and ∀z̄ R when L
            // is F(z, v) with z's role mandatory (the row's own key).
            const zi = left.t === 'fact' && left.args?.length === 2 ? left.args.indexOf(left.args.find(a => a !== n.v.id)) : -1
            if (zi >= 0 && left.args[1 - zi] === n.v.id && mandatory?.has(`${left.factId}:${zi}`) && vars.some(v => v.id === left.args[zi]))
              return forallAll(vars, right)
            return forallAll(vars, { ...b, left: { t: 'exists', v: n.v, body: left }, right })
          }
          return { ...n, body: inner }
        }
      }
      return { ...n, body: merge(n.body, known) }
    }
    // Other connectives (∨, ¬, counts, …): the context still holds inside.
    if (n.t === 'or') return { ...n, args: n.args.map(a => merge(a, known)) }
    if (n.t === 'not') return { ...n, arg: merge(n.arg, known) }
    return n
  }
  let prev, cur = rule
  for (let i = 0; i < 6 && JSON.stringify(prev) !== JSON.stringify(cur); i++) {
    prev = cur
    cur = walk(cur)
    if (unique) cur = walk(merge(cur, []))
  }
  return cur
}

// ── Recognising value comparisons ────────────────────────────────────────────


// ∀x̄ (φ → x op y), with x and y variables that φ binds in fact atoms, as a
// value comparison constraint: { sequence: [role, role], query, operator }
// or null. The query is φ with x and y free (the others ∃-bound).
export function asValueComparison(rule) {
  const g = asGraphical(rule)
  return g?.constraintType === 'valueComparison' ? { sequence: g.sequences[0], query: g.queries[0], operator: g.operator } : null
}

// ── A proposal, checked ──────────────────────────────────────────────────────

// The translation of a lost constraint (an accounting item x of `side`),
// with what it would be in the other schema and whether accounting finds the
// constraint kept once it is there: { schemaId, rule, deontic, vc, entry,
// ctx, errors, status, reason } or { error }.
export function proposeTranslation(state, mapping, x, side, opts = {}) {
  mapping = withImplicitRules(state, mapping)
  const t = translateEntry(state, mapping, x.entry, side, opts)
  if (t.error) return { error: t.error }
  const schemaId = side === 'source' ? mapping.targetSchemaId : mapping.sourceSchemaId
  const c = { id: '__carried', kind: 'constraint', constraintType: 'formula', schemaId, rule: t.rule, roleSequences: [], subtypeIds: [], name: '',
    ...(t.deontic ? { deontic: true } : {}) }
  const state2 = { ...state, constraints: [...state.constraints, c] }
  const ctx = makeContext(state2)
  const errors = checkFormulaConstraint(c, state2, ctx).filter(i => i.severity === 'error').map(i => i.message)
  const entry = formulaConstraintEntry(c, state2, ctx)
  let status = null, reason = null
  if (!errors.length) {
    try {
      const gen = accountingSteps(state2, mapping, { onlyKeys: new Set([x.key]) })
      let r
      do r = gen.next(); while (!r.done)
      const y = r.value.sides[side].find(e => e.key === x.key)
      status = y?.status ?? null; reason = y?.reason ?? null
    } catch (e) { reason = `The check failed: ${e?.message ?? e}` }
  }
  // A graphical constraint that says the same, when it keeps the constraint
  // too (its join paths are checked as such). Tried also when the formula's
  // check is undecided: the chase knows graphical constraints better (a
  // frequency that is broken needs no cases).
  let graphical = null
  const g = !t.deontic && !errors.length && status !== 'lost' ? asGraphical(t.rule) : null
  if (g) {
    try {
      const gc = { ...mkConstraint(g.constraintType, 0, 0), id: '__carried', schemaId, name: '', ...graphicalFields(g) }
      const state3 = { ...state, constraints: [...state.constraints, gc] }
      const gen = accountingSteps(state3, mapping, { onlyKeys: new Set([x.key]) })
      let r
      do r = gen.next(); while (!r.done)
      const y = r.value.sides[side].find(e => e.key === x.key)
      if (['native', 'implied'].includes(y?.status)) { graphical = g; if (!['native', 'implied'].includes(status)) { status = y.status; reason = y.reason } }
    } catch { graphical = null }
  }
  const vc = graphical?.constraintType === 'valueComparison' ? { sequence: graphical.sequences[0], query: graphical.queries[0], operator: graphical.operator } : null
  return { schemaId, rule: t.rule, deontic: t.deontic, graphical, vc, entry, ctx, errors, status, reason }
}

export { SIDES }
