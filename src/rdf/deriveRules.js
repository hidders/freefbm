// The axioms of an RDF schema that shape what Derive ORM2 schema makes (stage
// 4 of docs/logic/owl-profile.tex, sec:derive): read off the formula
// constraints, by their form, not by the Turtle they came from.
//
//   inverse pairs    ∀xy (p(x, y) → q(y, x)) ∧ ∀xy (q(y, x) → p(x, y)), or the
//                    same with ↔ (owl:inverseOf); with x, y in the same order,
//                    equivalent properties: q's facts are p's, one fact type
//   union ends       ∀xy (p(x, y) → A(x) ∨ B(x) ∨ …) of named classes: a
//                    domain (or range) that is a union, a supertype of its own
//   unions           ∀x (C(x) ↔ A(x) ∨ B(x) ∨ …): A, B, … lie below C
//   definitions      ∀x (C(x) ↔ φ(x)), φ something else: C can be a fully
//                    derived subtype with the rule φ
//   property rules   ∀x̄ (L → p(a, b)), L a conjunction of fact atoms that
//                    is a sub-property (q(a, b)), transitivity (p(a, c) ∧
//                    p(c, b)) or a chain from a to b: p can be semi-derived,
//                    with the facts L gives added
//   keys             formulaKey (keys.js)
//
// toOrmRule renames a rule tree over the RDF schema into one over the ORM2
// schema (classes to their entity types, properties to their fact types, the
// arguments of a merged inverse swapped); Derive's mapping is one to one on
// what such rules read, so this is the formula's translation.

const foralls = (t) => {
  const vars = []
  while (t?.t === 'forall') { vars.push(t.v); t = t.body }
  return { vars, body: t }
}
const isFact = (t) => t?.t === 'fact' && t.args.length === 2

// the two directions of an inverse or equivalence of two properties
function propertyPair(rule) {
  const sides = []
  if (rule?.t === 'and' && rule.args.length === 2) {
    for (const a of rule.args) {
      const { body } = foralls(a)
      if (body?.t !== 'implies' || !isFact(body.left) || !isFact(body.right)) return null
      sides.push([body.left, body.right])
    }
    const [[l1, r1], [l2, r2]] = sides
    if (l1.factId !== r2.factId || r1.factId !== l2.factId) return null
  } else {
    const { body } = foralls(rule)
    if (body?.t !== 'iff' || !isFact(body.left) || !isFact(body.right)) return null
    sides.push([body.left, body.right])
  }
  const [l, r] = sides[0]
  if (l.factId === r.factId) return null
  const same = l.args[0] === r.args[0] && l.args[1] === r.args[1]
  const swapped = l.args[0] === r.args[1] && l.args[1] === r.args[0]
  if (!same && !swapped) return null
  return { a: l.factId, b: r.factId, inverse: swapped }
}

// ∀x (C(x) ↔ φ(x))
function definition(rule) {
  const { vars, body } = foralls(rule)
  if (vars.length !== 1 || body?.t !== 'iff') return null
  const x = vars[0].id
  const left = body.left
  if (left?.t !== 'type' || left.arg !== x) return null
  const right = body.right
  if (right?.t === 'type' && right.arg === x) return right.typeId === left.typeId ? null : { kind: 'same', cls: left.typeId, other: right.typeId }
  const disj = right?.t === 'or' ? right.args : null
  if (disj && disj.length >= 2 && disj.every(d => d.t === 'type' && d.arg === x)) return { kind: 'union', cls: left.typeId, members: disj.map(d => d.typeId), x }
  return { kind: 'definition', cls: left.typeId, x, xType: vars[0].typeId, body: right }
}

// ∀x y (p(x, y) → A(z) ∨ …), z one of x, y
function unionEnd(rule) {
  const { vars, body } = foralls(rule)
  if (vars.length !== 2 || body?.t !== 'implies' || !isFact(body.left)) return null
  const [x, y] = body.left.args
  const r = body.right
  if (r?.t !== 'or' || r.args.length < 2 || !r.args.every(d => d.t === 'type' && d.arg === r.args[0].arg)) return null
  const end = r.args[0].arg === x ? 0 : r.args[0].arg === y ? 1 : -1
  if (end < 0) return null
  return { factId: body.left.factId, end, members: r.args.map(d => d.typeId), varTypes: vars.map(v => v.typeId), xFirst: vars[0].id === x }
}

// ∀x̄ (L → p(a, b)): sub-property, transitivity or chain
function propertyRule(rule) {
  const { vars, body } = foralls(rule)
  if (body?.t !== 'implies' || !isFact(body.right)) return null
  const head = body.right
  const [a, b] = head.args
  if (a === b) return null
  const atoms = body.left?.t === 'and' ? body.left.args : [body.left]
  if (!atoms.every(isFact)) return null
  const bound = new Set(vars.map(v => v.id))
  if (!atoms.every(t => t.args.every(v => bound.has(v)))) return null
  if (atoms.length === 1) {
    const q = atoms[0]
    if (q.factId === head.factId) return null
    if (q.args[0] === a && q.args[1] === b) return { kind: 'sub', head: head.factId, from: q.factId, inverse: false, vars, atoms, a, b }
    if (q.args[0] === b && q.args[1] === a) return { kind: 'sub', head: head.factId, from: q.factId, inverse: true, vars, atoms, a, b }
    return null
  }
  // a path from a to b, each atom used once, in either direction
  let cur = a
  const left = [...atoms]
  const steps = []
  while (left.length) {
    const i = left.findIndex(t => t.args.includes(cur))
    if (i < 0) return null
    const [t] = left.splice(i, 1)
    if (t.args[0] === t.args[1]) return null
    cur = t.args[0] === cur ? t.args[1] : t.args[0]
    steps.push(t)
  }
  if (cur !== b) return null
  const kind = atoms.length === 2 && atoms.every(t => t.factId === head.factId) && steps[0].args[0] === a && steps[1].args[1] === b ? 'transitive' : 'chain'
  return { kind, head: head.factId, vars, atoms, a, b, from: atoms.map(t => t.factId) }
}

// ∀x:C (… ∧ A(x) ∧ …): C lies below A (a superclass in an intersection)
function conjunctSupers(rule) {
  const { vars, body } = foralls(rule)
  if (vars.length !== 1) return null
  const x = vars[0].id
  const parts = body?.t === 'and' ? body.args : [body]
  const sups = parts.filter(p => p?.t === 'type' && p.arg === x).map(p => p.typeId)
  return sups.length ? { cls: vars[0].typeId, supers: sups } : null
}

// The rule-or-constraint choices and the structure the axioms give, for
// constraints of one RDF schema.
export function readDeriveAxioms(constraints) {
  const pairs = [], unionEnds = [], unions = [], definitions = [], propRules = [], conjSupers = [], sames = []
  for (const c of constraints) {
    if (c.constraintType !== 'formula' || !c.rule || c.deontic) continue
    const pr = propertyPair(c.rule)
    if (pr) { pairs.push({ ...pr, conId: c.id }); continue }
    const d = definition(c.rule)
    if (d?.kind === 'union') { unions.push({ ...d, conId: c.id }); continue }
    if (d?.kind === 'same') { sames.push({ ...d, conId: c.id }); continue }
    if (d) { definitions.push({ ...d, conId: c.id }); continue }
    const u = unionEnd(c.rule)
    if (u) { unionEnds.push({ ...u, conId: c.id }); continue }
    const r = propertyRule(c.rule)
    if (r) { propRules.push({ ...r, conId: c.id }); continue }
    const cs = conjunctSupers(c.rule)
    if (cs) conjSupers.push({ ...cs, conId: c.id })
  }
  return { pairs, unionEnds, unions, definitions, propRules, conjSupers, sames }
}

// ── renaming into the ORM2 schema ────────────────────────────────────────────

export class NoOrmReading extends Error {}

// toOrmRule(tree, { typeOf(typeId) → ORM2 type id | null (Resource: no type) | { unary: factId },
//   factOf(factId, argTypes) → { id, rev } | null (argTypes: the ORM2 types
//   of the arguments, where known), freeTypes: [[ORM2 var id, type id]], playerOf(factId, i) → type id,
//   free: Map(RDF var id → ORM2 var id) })
// A variable of a type with no counterpart takes the player of the first
// role it plays; a type atom of such a type is dropped (true).
export function toOrmRule(tree, { typeOf, factOf, playerOf, free = new Map(), freeTypes = [] }) {
  const ren = new Map(free)
  const decls = []
  const vid = (x) => (typeof x === 'string' ? ren.get(x) ?? x : x)
  const decl = (v) => {
    const ty = v.typeId == null ? null : typeOf(v.typeId)
    if (ty === undefined) throw new NoOrmReading('a class with no entity type')
    const d = { id: ren.get(v.id) ?? v.id, typeId: ty && typeof ty === 'object' ? null : ty }
    decls.push(d)
    declType.set(d.id, d.typeId)
    return d
  }
  const uses = new Map()   // ORM2 var id → player of a role it plays
  const declType = new Map(freeTypes)
  const go = (t) => {
    if (t == null || typeof t !== 'object') return t
    if (Array.isArray(t)) return t.map(go)
    switch (t.t) {
      case 'type': {
        const ty = typeOf(t.typeId)
        if (ty === undefined) throw new NoOrmReading('a class with no entity type')
        if (ty && typeof ty === 'object') {
          // a class read as a unary fact type
          const a = vid(t.arg)
          if (!uses.has(a)) uses.set(a, playerOf(ty.unary, 0))
          return { t: 'fact', factId: ty.unary, args: [a] }
        }
        return ty == null ? { t: 'true' } : { t: 'type', typeId: ty, arg: vid(t.arg) }
      }
      case 'fact': {
        const args = t.args.map(vid)
        const f = factOf(t.factId, args.map(a => declType.get(a) ?? null))
        if (!f) throw new NoOrmReading('a property with no fact type')
        const out = f.rev ? [args[1], args[0]] : args
        out.forEach((a, i) => { if (!uses.has(a)) uses.set(a, playerOf(f.id, i)) })
        return { t: 'fact', factId: f.id, args: out }
      }
      case 'var': return { t: 'var', id: vid(t.id) }
      case 'cmp': return { ...t, left: vid(t.left), right: vid(t.right) }
      case 'tc': return { ...t, vars: t.vars.map(decl), body: go(t.body), args: t.args.map(vid) }
      case 'agg': return { ...t, vars: t.vars.map(decl), cond: go(t.cond), ...(t.term ? { term: go(t.term) } : {}) }
    }
    const out = {}
    for (const [k, v] of Object.entries(t)) out[k] = k === 'v' ? decl(v) : go(v)
    return out
  }
  const res = simplify(go(tree))
  for (const d of decls) {
    if (d.typeId) continue
    d.typeId = uses.get(d.id) ?? null
    if (!d.typeId) throw new NoOrmReading('a variable of no type')
  }
  return res
}

// drop ⊤ from conjunctions (a type atom of Resource)
function simplify(t) {
  if (t == null || typeof t !== 'object' || Array.isArray(t)) return t
  if (t.t === 'and') {
    const args = t.args.map(simplify).filter(a => a.t !== 'true')
    return args.length === 0 ? { t: 'true' } : args.length === 1 ? args[0] : { t: 'and', args }
  }
  const out = {}
  for (const [k, v] of Object.entries(t)) out[k] = Array.isArray(v) ? v.map(simplify) : v && typeof v === 'object' && v.t ? simplify(v) : v
  return out
}
