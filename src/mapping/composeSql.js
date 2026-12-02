// Composed SQL for an exchange (data exchange plan, step 5): the whole chain
// as one script over the first schema's tables, INSERT INTO t … SELECT … for
// each table of the last schema, so the supplier's database fills the
// consumer's tables without the rows passing through FreeFBM.
//
// The rows of a table of the last schema are what the last step's rules give
// it: a two-way mapping run into it builds, for each match of a rule's other
// side, the rows its side names (keyed by their primary key, columns from
// the frontier values); a view gives its rows and columns by derivation
// rules. Each such rule is a query over the schema the step starts from, and
// that query is unfolded back through the steps before it, to a query over
// the first schema:
//
//   - a view (GAV) replaces each atom of its target by the rule that defines
//     it (a fact type's rule with its role variables the atom's arguments, a
//     type's rule with its reference values the instance; an entity type
//     without a rule of its own has the instances the fact rules make, one
//     case per such role);
//   - a two-way mapping replaces each atom of the schema it ends in by the
//     other side of the rule that maps it on its own (fold.js atomicRules),
//     its frontier values the atom's arguments;
//   - an identifying fact equates an instance with its value: values meet
//     across schemas by ≈ as in views, an entity with a reference mode being
//     the value it is identified by, a row being its primary key. An
//     instance of a type with a composite identifier is the list of its key
//     values (keyLeaves): its variable stands for one variable per value (its
//     slots), and an identifying fact equates the slots its part gives.
//
// Disjunctions are taken out as unions. The query over the first schema is
// written as SQL by formulaSql.js (the query of ∀ō ¬φ is SELECT ō WHERE φ).
//
// composeExchangeSql(state, ex) → { sql, tables: [{ name, rules }], notes } |
//   { error }. An optional part [$y](…) of a side read is written only where
// a value it gives is wanted: the rows are the matches without it, and a
// column it gives has a query of its own with it (and every part sharing a
// value with it), LEFT JOINed, so NULL where it does not match. An aggregate
// keeps a query of its own, rewritten through the steps with the rest, and
// is a correlated subquery. An objectified fact type identified through
// its link fact types is read as a composite identifier (its players' key
// values). Parts that can't be written yet leave their table or column out
// with a note.

import { stepMapping, stepEnds, checkExchange } from './exchanges.js'
import { expandSide, asSide, sideContext } from './mapping.js'
import { atomicRules, schemeParts, keyLeaves } from './fold.js'
import { upgradeRule, referenceParts, SUBJECT } from '../logic/derivationRule.js'
import { headId } from './views.js'
import { relationalModel } from '../relational/relationalModel.js'
import { formulaToSql } from '../relational/formulaSql.js'
import { tableViews } from '../relational/viewSql.js'
import { typeSql } from '../relational/ddlExport.js'
import { sqlServerType } from '../relational/mssqlDdl.js'
import { mysqlType } from '../relational/mysqlDdl.js'
import { sqliteType } from '../relational/sqliteDdl.js'
import { oracleType } from '../relational/oracleDdl.js'
import { relationalView } from '../relational/relationalView.js'
import { fkOrder, mysqlForeignKeyChecks, sqlServerConstraints } from '../relational/populationSql.js'
import { deferLines, DEFER_TABLE } from '../relational/enforcement.js'
import { quoteIdent as q, withDialect, sqlDialect } from '../relational/sqlNames.js'

class ComposeError extends Error {}
const fail = (m) => { throw new ComposeError(m) }

// A query: { vars: Map(id → typeId), atoms } with atoms in the rule-tree
// format (fact, type, vcmp, dpred; terms var/const/op/if), plus
// { t: 'not', q } and { t: 'or', qs }. Variable ids are unique in a
// composition, so queries can be merged by putting their maps together.
const newQ = () => ({ vars: new Map(), atoms: [] })
const MAX_UNION = 64

// ── Rule trees into queries ─────────────────────────────────────────────────

// ren: rule var id → query var id (a Map); fresh() gives new ids. An
// aggregate is a term { t: 'agg', fn, distinct, vars: [id], q, term }: its
// bag is one element per binding of vars (declared in q.vars, with the
// variables its condition's ∃ binds) that meets q.
function termOf(t, ren, fresh) {
  const rv = (id) => (ren.has(id) ? ren.get(id) : fail('a rule uses a variable outside its quantifier'))
  switch (t?.t) {
    case 'var': return { t: 'var', id: rv(t.id) }
    case 'const': return { t: 'const', text: t.text }
    case 'op': return { t: 'op', op: t.op, args: t.args.map(a => termOf(a, ren, fresh)) }
    case 'if': return { t: 'if', cond: condOf(t.cond, ren, fresh), then: termOf(t.then, ren, fresh), else: termOf(t.else, ren, fresh) }
    case 'agg': {
      const inner = newQ(), m = new Map(ren), vars = []
      for (const v of t.vars ?? []) { const id = fresh(); m.set(v.id, id); inner.vars.set(id, v.typeId); vars.push(id) }
      if (!vars.length) fail('a rule has an aggregate over no variables')
      addTree(inner, upgradeRule(t.cond), m, fresh)
      if (t.fn !== 'count' && !t.term) fail('a rule has an aggregate without a term')
      return { t: 'agg', fn: t.fn, distinct: !!t.distinct, vars, q: inner, term: t.fn === 'count' ? null : termOf(t.term, m, fresh) }
    }
    case 'hole': case undefined: case null: return fail('a rule is not finished')
  }
  return fail(`a rule uses a ${t.t} term`)
}
// A condition of an if-term (no quantifiers).
function condOf(n, ren, fresh) {
  switch (n?.t) {
    case 'true': return n
    case 'and': case 'or': return { t: n.t, args: n.args.map(a => condOf(a, ren, fresh)) }
    case 'not': return { t: 'not', arg: condOf(n.arg, ren, fresh) }
    case 'vcmp': return { t: 'vcmp', op: n.op, left: termOf(n.left, ren, fresh), right: termOf(n.right, ren, fresh) }
    case 'dpred': return { t: 'dpred', op: n.op, args: n.args.map(a => termOf(a, ren, fresh)) }
  }
  return fail('a rule has a condition in a term that is not written yet')
}
// The terms of an atom (vcmp, dpred) or term mapped by fn, inner terms first
// (conditions of if-terms included).
function mapTerms(x, fn) {
  const term = (t) => fn(t.t === 'op' ? { ...t, args: t.args.map(term) }
    : t.t === 'if' ? { ...t, cond: cond(t.cond), then: term(t.then), else: term(t.else) } : t)
  const cond = (n) => (n.t === 'and' || n.t === 'or' ? { ...n, args: n.args.map(cond) } : n.t === 'not' ? { ...n, arg: cond(n.arg) }
    : n.t === 'vcmp' ? { ...n, left: term(n.left), right: term(n.right) } : n.t === 'dpred' ? { ...n, args: n.args.map(term) } : n)
  return x.t === 'vcmp' || x.t === 'dpred' ? cond(x) : term(x)
}
// Whether an atom or term holds an aggregate.
const hasAgg = (x) => JSON.stringify(x, (k, v) => (v instanceof Map ? [...v] : v)).includes('"t":"agg"')

// Adds a rule tree's conjunction to query qq. ren: rule var id → query var id
// (a Map, extended by quantifiers); fresh() gives new ids.
function addTree(qq, node, ren, fresh) {
  const rv = (id) => (ren.has(id) ? ren.get(id) : fail('a rule uses a variable outside its quantifier'))
  switch (node?.t) {
    case 'true': return
    case 'and': node.args.forEach(a => addTree(qq, a, ren, fresh)); return
    case 'exists': {
      const id = fresh()
      qq.vars.set(id, node.v.typeId)
      addTree(qq, node.body, new Map(ren).set(node.v.id, id), fresh)
      return
    }
    case 'not': {
      const inner = newQ()
      addTree(inner, node.arg, ren, fresh)
      qq.atoms.push({ t: 'not', q: inner })
      return
    }
    case 'or': {
      qq.atoms.push({ t: 'or', qs: node.args.map(a => { const inner = newQ(); addTree(inner, a, ren, fresh); return inner }) })
      return
    }
    case 'fact': qq.atoms.push({ t: 'fact', factId: node.factId, args: node.args.map(rv) }); return
    case 'type': qq.atoms.push({ t: 'type', typeId: node.typeId, arg: rv(node.arg) }); return
    case 'cmp': qq.atoms.push({ t: 'vcmp', op: node.op === '≠' ? '≉' : '≈', left: { t: 'var', id: rv(node.left) }, right: { t: 'var', id: rv(node.right) } }); return
    case 'vcmp': qq.atoms.push({ t: 'vcmp', op: node.op, left: termOf(node.left, ren, fresh), right: termOf(node.right, ren, fresh) }); return
    case 'dpred': qq.atoms.push({ t: 'dpred', op: node.op, args: node.args.map(a => termOf(a, ren, fresh)) }); return
    case 'hole': case undefined: case null: return fail('a rule is not finished')
  }
  return fail(`a rule uses ${node.t === 'tc' ? 'a transitive closure' : node.t === 'count' ? 'a counting quantifier' : `${node.t}`}, which is not written as SQL in a chain yet`)
}

// A mapping side (expanded) as a query: vars renamed fresh, frontier binds
// returned as y → [var ids].
function sideQuery(ex, fresh) {
  const qq = newQ()
  const ren = new Map()
  for (const v of ex.vars) { const id = fresh(); ren.set(v.id, id); qq.vars.set(id, v.typeId) }
  const rv = (id) => ren.get(id) ?? fail('a mapping rule has an atom with a missing variable')
  const front = new Map()
  // Optional parts [$y](…): each a group of its own, with its parents'
  // atoms, put in only where a value it gives is wanted (withOpts).
  const opts = []
  const add = (target, atoms, group = null) => {
    for (const a of atoms) {
      switch (a.t) {
        case 'fact': target.atoms.push({ t: 'fact', factId: a.factId, args: a.args.map(rv) }); break
        case 'type': target.atoms.push({ t: 'type', typeId: a.typeId, arg: rv(a.arg) }); break
        case 'bind': {
          if (target !== qq && target !== group?.q) fail('a mapping rule reads a frontier value inside a negation')
          if (!front.has(a.y)) front.set(a.y, [])
          front.get(a.y).push(rv(a.v))
          if (group) group.ys.add(a.y)
          break
        }
        case 'const': target.atoms.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: rv(a.v) }, right: { t: 'const', text: String(a.text ?? '').trim().replace(/^'(.*)'$/s, '$1') } }); break
        case 'not': {
          const inner = newQ()
          for (const v of a.vars ?? []) { const id = fresh(); ren.set(v.id, id); inner.vars.set(id, v.typeId) }
          add(inner, a.atoms)
          target.atoms.push({ t: 'not', q: inner })
          break
        }
        case 'opt': {
          if (target !== qq && target !== group?.q) fail('a mapping rule has an optional part inside a negation')
          const g = { q: { vars: new Map(group?.q.vars ?? []), atoms: [...(group?.q.atoms ?? [])] }, ys: new Set([...(group?.ys ?? []), ...(a.y ? [a.y] : [])]) }
          for (const v of a.vars ?? []) { const id = fresh(); ren.set(v.id, id); g.q.vars.set(id, v.typeId) }
          opts.push(g)
          add(g.q, a.atoms, g)
          break
        }
        default: fail(`a mapping rule has a ${a.t} atom`)
      }
    }
  }
  add(qq, ex.atoms)
  // A frontier value read twice is the same value.
  const eqs = []
  for (const vs of front.values()) for (const v of vs.slice(1)) eqs.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: vs[0] }, right: { t: 'var', id: v } })
  const base = new Set(qq.vars.keys())
  // The equations about variables of the base alone go in the base.
  const inBase = (e) => base.has(e.left.id) && base.has(e.right.id)
  qq.atoms.push(...eqs.filter(inBase))
  const out = { q: qq, front: new Map([...front].map(([y, vs]) => [y, vs[0]])), opts, eqs: eqs.filter(e => !inBase(e)) }
  return out
}

// The query of a side with the optional parts that give the frontier
// values ys (or any variable of vars): the rows where those parts match.
function withOpts(sq, ys = [], vars = []) {
  const want = new Set(ys), wantVars = new Set(vars)
  const q = { vars: new Map(sq.q.vars), atoms: [...sq.q.atoms] }
  // A part that reads a frontier value another part gives needs that part
  // too (the two must agree), so the choice is closed under shared values.
  const chosen = new Set()
  for (let grew = true; grew;) {
    grew = false
    for (const g of sq.opts) {
      if (chosen.has(g)) continue
      if (![...g.ys].some(y => want.has(y)) && ![...g.q.vars.keys()].some(v => wantVars.has(v))) continue
      chosen.add(g); grew = true
      for (const y of g.ys) want.add(y)
    }
  }
  for (const g of sq.opts) {
    if (!chosen.has(g)) continue
    for (const [k, v] of g.q.vars) q.vars.set(k, v)
    q.atoms.push(...g.q.atoms)
  }
  q.atoms.push(...sq.eqs.filter(e => q.vars.has(e.left.id) && q.vars.has(e.right.id)))
  return q
}
// The aggregates in an atom or term (outermost ones).
function aggsOf(x) {
  const out = []
  mapTerms(x, t => { if (t.t === 'agg') out.push(t); return t })
  return out
}
const exprVars = (e) => (e.t === 'lookup' ? e.where.flatMap(w => exprVars(w.expr)) : e.t === 'var' ? [e.id] : [])
const leafYs = (lists) => lists.flatMap(l => (l ?? []).filter(x => x.y != null).map(x => x.y))

const merge = (into, from) => { for (const [k, v] of from.vars) into.vars.set(k, v); into.atoms.push(...from.atoms) }
const eqv = (a, b) => ({ t: 'vcmp', op: '≈', left: { t: 'var', id: a }, right: { t: 'var', id: b } })

// The key leaves of an atomic rule's role or entity (frontier values or
// constants) equal to the slots of the atom's argument.
function leafAtoms(qq, front, xs, leaves) {
  if (xs.length !== leaves.length) fail('a mapping rule names an identifier whose parts do not line up')
  leaves.forEach((leaf, j) => {
    if (leaf.y != null) qq.atoms.push(eqv(xs[j], front.get(leaf.y) ?? fail('a mapping rule gives a value its other side does not read')))
    else qq.atoms.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: xs[j] }, right: { t: 'const', text: leaf.c } })
  })
}

// ── One step, backwards ─────────────────────────────────────────────────────

// What a step needs to rewrite queries over the schema it ends in into
// queries over the schema it starts from.
function stepContext(state, step, slotMap, fresh) {
  const sm = stepMapping(state, step)
  const ends = stepEnds(state, step)
  const ctxTo = sideContext(state, ends.to)
  const els = { objectTypes: ctxTo.objectTypes, facts: ctxTo.facts, subtypes: ctxTo.subtypes, constraints: ctxTo.constraints }
  const cx = { state, sm, ends, ctxTo, ctxFrom: sideContext(state, ends.from), els, isView: sm.isView, slotMap }
  // An instance of an entity type with a composite identifier is the list of
  // its key values (its type's key leaves, in order): a variable of such a
  // type stands for variables of those values, its slots, made once per
  // composition (slotMap). Other variables are their own one slot.
  //
  // A generated key that no rule of a two-way step gives a value is one a
  // run invents: it stands for the natural key of its row (the database
  // makes its own, found by that key), so a row of its table, and a value
  // of the key, is the list of the natural key's values.
  const toModel = !sm.isView && state.schemas?.find(x => x.id === ends.to)?.profile === 'relational' ? relationalModel(state, ends.to) : null
  const toSide = step.direction === 'backward' ? 'source' : 'target'
  const expanded = sm.isView ? [] : sm.m.rules.map(rule => {
    let ex
    try { ex = expandSide(asSide(rule[toSide]), ctxTo) } catch { return null }
    const binds = new Map(), consts = new Map()
    for (const a of ex.atoms) {
      if (a.t === 'bind') binds.set(a.v, a.y)
      if (a.t === 'const') consts.set(a.v, String(a.text ?? '').trim().replace(/^'(.*)'$/s, '$1'))
    }
    return { rule, ex, facts: ex.atoms.filter(a => a.t === 'fact'), binds, consts }
  }).filter(Boolean)
  const inventedPk = new Map()   // factId → col
  for (const t of toModel?.tables ?? []) {
    const col = t.pk?.length === 1 && t.pk[0].generated ? t.pk[0] : null
    if (!col || expanded.some(({ facts, binds, consts }) => facts.some(a => a.factId === col.fact.id && (binds.has(a.args[col.v]) || consts.has(a.args[col.v]))))) continue
    inventedPk.set(col.fact.id, col)
  }
  cx.inventedTypes = new Set([...inventedPk.values()].map(col => col.vt?.id).filter(Boolean))
  const standsFor = new Map()    // typeId → natural key columns
  for (const col of inventedPk.values()) {
    const nat = naturalKey(col.table)
    if (!nat) continue
    standsFor.set(col.table.id, nat)
    if (col.vt) standsFor.set(col.vt.id, nat)
  }
  const leaves = new Map()
  const leavesOf = (typeId) => {
    if (!leaves.has(typeId)) {
      leaves.set(typeId, null)
      const nat = standsFor.get(typeId)
      let out
      if (nat) out = nat.map(c => leavesOf(c.vt?.id))
      else if (standsFor.size && ctxTo.otById.get(typeId)?.kind === 'entity') out = schemeParts(typeId, ctxTo, els)?.map(p => leavesOf(p.player)) ?? [null]
      else out = [keyLeaves(typeId, ctxTo, els)]
      leaves.set(typeId, out.some(x => !x) ? null : out.flat())
    }
    return leaves.get(typeId)
  }
  // The parts of a type's identifier, with the key leaves each gives.
  const partsOf = (typeId) => {
    const ps = schemeParts(typeId, ctxTo, els)
    if (!ps || !standsFor.size) return ps
    let from = 0
    return ps.map(p => { const n = leavesOf(p.player)?.length ?? 1; const o = { ...p, from, n }; from += n; return o })
  }
  cx.composite = (typeId) => (leavesOf(typeId)?.length ?? 0) > 1
  // [{ id, typeId }] or null for a variable that is its own slot.
  cx.slotVars = (id, typeId) => {
    if (slotMap.has(id)) return slotMap.get(id)
    if (!cx.composite(typeId)) return null
    const out = leavesOf(typeId).map(vt => ({ id: fresh(), typeId: vt }))
    slotMap.set(id, out)
    return out
  }
  cx.slots = (id, typeId) => (cx.slotVars(id, typeId)?.map(x => x.id) ?? [id])
  // An identifying fact: { e (entity role), v (value role), from, n (the
  // entity's key leaves the value gives) } or null.
  const idents = new Map()
  cx.identifying = (factId) => {
    if (idents.has(factId)) return idents.get(factId)
    const f = ctxTo.factById.get(factId)
    let out = null
    const inv = inventedPk.get(factId)
    if (inv && standsFor.has(inv.table.id)) out = { e: inv.t, v: inv.v, player: inv.table.id, from: 0, n: leavesOf(inv.table.id)?.length ?? 0, part: inv.vt?.id }
    for (let e = 0; f && f.roles.length === 2 && e < 2 && !out; e++) {
      const player = f.roles[e].objectTypeId
      const p = partsOf(player)?.find(x => x.factId === f.id && x.entityRoleIndex === e)
      if (!p) continue
      if (!leavesOf(player)?.length) out = { composite: ctxTo.otById.get(player)?.name ?? 'an entity type' }
      else out = { e, v: p.roleIndex, player, from: p.from, n: p.n, part: p.player }
    }
    idents.set(factId, out)
    return out
  }
  if (sm.isView) {
    cx.factRules = new Map(), cx.typeRules = new Map()
    for (const r of sm.m.rules ?? []) {
      const id = headId(r)
      const m = r.head.factId ? cx.factRules : cx.typeRules
      if (id && !m.has(id)) m.set(id, r)
    }
    // An entity type without a rule has the instances that computed roles of
    // fact rules make (as contract.js's view:produce).
    cx.producers = new Map()
    for (const [fid, r] of cx.factRules) {
      const f = ctxTo.factById.get(fid)
      f?.roles.forEach((role, i) => {
        if (!r.rule?.terms?.[role.id]) return
        if (!cx.producers.has(role.objectTypeId)) cx.producers.set(role.objectTypeId, [])
        cx.producers.get(role.objectTypeId).push({ fact: f, i })
      })
    }
  } else {
    const back = step.direction === 'backward'
    cx.toSide = back ? 'source' : 'target'
    cx.fromSide = back ? 'target' : 'source'
    cx.atomics = atomicRules(sm.m, cx.toSide, ctxTo, els)
    // What each rule's side in the schema the step ends in builds: its
    // fact atoms (outside optional parts and negations) and variables, each
    // argument given by key leaves ({ y } or { c }) when it can be.
    const built = expanded.map(({ rule, ex, facts, binds, consts }) => {
      const types = new Map(ex.vars.map(v => [v.id, v.typeId]))
      const memo = new Map()
      const keyOf = (id, depth = 0) => {
        if (memo.has(id)) return memo.get(id)
        let out = null
        // A key the run invents stands for the natural key of its row (the
        // database makes its own, found by that key).
        const generatedPk = (factId) => (standsFor.has(inventedPk.get(factId)?.table.id) ? inventedPk.get(factId) : null)
        const naturalOf = (col, row, depth) => {
          const parts = []
          for (const c of standsFor.get(col.table.id)) {
            const a = facts.find(x => x.factId === c.fact.id && x.args[c.t] === row)
            const sub = a && keyOf(a.args[c.v], depth + 1)
            if (!sub) return null
            parts.push(...sub)
          }
          return parts
        }
        const gen = !binds.has(id) && !consts.has(id) && facts.find(a => generatedPk(a.factId)?.v !== undefined && a.args[generatedPk(a.factId).v] === id)
        if (binds.has(id)) out = [{ y: binds.get(id) }]
        else if (consts.has(id)) out = [{ c: consts.get(id) }]
        else if (gen && depth < 6) {
          const col = generatedPk(gen.factId)
          out = naturalOf(col, gen.args[col.t], depth)
        } else if (depth < 6) {
          const parts = schemeParts(types.get(id), ctxTo, els)
          if (parts) {
            out = []
            for (const p of parts) {
              const a = facts.find(x => x.factId === p.factId && x.args[p.entityRoleIndex] === id && x.args[p.roleIndex])
              const pk = !a && generatedPk(p.factId)
              const sub = a ? keyOf(a.args[p.roleIndex], depth + 1) : pk ? naturalOf(pk, id, depth) : null
              if (!sub) { out = null; break }
              out.push(...sub)
            }
          }
        }
        memo.set(id, out)
        return out
      }
      return { rule, ex, facts, keyOf }
    })
    cx.building = (factId) => built.flatMap(({ rule, facts, keyOf }) => facts.filter(a => a.factId === factId).map(a => ({ rule, roles: a.args.map(u => (u ? keyOf(u) : null)) })))
      .filter(x => x.roles.every(Boolean))
    cx.buildingType = (typeId) => built.flatMap(({ rule, ex, keyOf }) => ex.vars.filter(v => subOf(cx, v.typeId, typeId)).map(v => ({ rule, atomic: { key: keyOf(v.id) } })))
      .filter(x => x.atomic.key)
  }
  return cx
}

const subOf = (cx, sub, sup) => sub === sup || cx.ctxTo.subtypes.some(st => st.subId === sub && subOf(cx, st.superId, sup))

const oneOrUnion = (alts0) => { const alts = alts0.length > 1 ? pruneAlts(alts0) : alts0; if (process.env.CDBG && alts.length > 1) console.log('ALTS', alts0.length, alts.length, JSON.stringify(alts.map(a => a.atoms.map(x => x.factId ?? x.typeId ?? x.t)))); return alts.length === 1 ? { q: alts[0] } : { alts } }

// One atom of the schema the step ends in, rewritten: { q } (a conjunction
// to put in its place), { alts: [q] } (a union) or { none: true } (false).
function rewriteAtom(cx, a, fresh) {
  const { ctxTo } = cx
  if (a.t === 'fact') {
    const f = ctxTo.factById.get(a.factId) ?? fail('a fact type that is not in its schema')
    const id = cx.identifying(f.id)
    if (id?.composite) fail(`${id.composite} has an identifier that is not written as SQL in a chain yet`)
    if (f._link && !id) fail('an objectified fact type identified through its links is not written as SQL in a chain yet')
    if (id) {
      // The value (or the part's own key values) is the entity's key leaves
      // from `from` on.
      const xs = cx.slots(a.args[id.e], id.player).slice(id.from, id.from + id.n)
      const vs = cx.slots(a.args[id.v], id.part)
      if (xs.length !== vs.length) fail('an identifier whose parts do not line up')
      return { q: { vars: new Map(), atoms: xs.map((x, j) => eqv(x, vs[j])) } }
    }
    if (cx.isView) {
      const r = cx.factRules.get(f.id)
      if (!r) return { none: true }
      const rule = r.rule ?? {}
      const qq = newQ()
      const ren = new Map(f.roles.map((role, i) => [`role:${role.id}`, a.args[i]]))
      for (const v of rule.extraVars ?? []) { const nid = fresh(); ren.set(v.id, nid); qq.vars.set(nid, v.typeId) }
      addTree(qq, upgradeRule(rule.body), ren, fresh)
      f.roles.forEach((role, i) => {
        const t = rule.terms?.[role.id]
        if (t) qq.atoms.push({ t: 'vcmp', op: '≈', left: { t: 'var', id: a.args[i] }, right: termOf(t, ren, fresh) })
        // A selected role ranges over its player's instances.
        else if (ctxTo.otById.get(role.objectTypeId)?.kind === 'entity') qq.atoms.push({ t: 'type', typeId: role.objectTypeId, arg: a.args[i] })
      })
      return { q: qq }
    }
    const entries = cx.atomics.facts.get(f.id) ?? []
    if (!entries.length) {
      // No rule maps the fact type on its own: it holds where a rule that
      // builds more builds it too (a run's population is what the rules
      // build).
      const alts = cx.building(f.id).map(({ rule, roles }) => {
        const sq = sideQuery(expandSide(asSide(rule[cx.fromSide]), cx.ctxFrom), fresh)
        const qq = withOpts(sq, leafYs(roles)), front = sq.front
        roles.forEach((leaves, i) => leafAtoms(qq, front, cx.slots(a.args[i], f.roles[i].objectTypeId), leaves))
        return qq
      })
      if (!alts.length) return { none: true }
      return oneOrUnion(alts)
    }
    const alts = entries.map(({ rule, atomic }) => {
      const sq = sideQuery(expandSide(asSide(rule[cx.fromSide]), cx.ctxFrom), fresh)
      const qq = withOpts(sq, leafYs(atomic.roles)), front = sq.front
      atomic.roles.forEach((leaves, i) => leafAtoms(qq, front, cx.slots(a.args[i], f.roles[i].objectTypeId), leaves))
      return qq
    })
    return oneOrUnion(alts)
  }
  if (a.t === 'type') {
    const t = ctxTo.otById.get(a.typeId)
    if (!t) fail('a type that is not in its schema')
    if (cx.isView) {
      if (t.kind === 'value') return { q: newQ() }
      const r = cx.typeRules.get(t.id)
      if (r) {
        const qq = newQ()
        const supers = ctxTo.subtypes.some(st => st.subId === t.id)
        let ren
        if (supers) ren = new Map([[SUBJECT, a.arg]])
        else {
          const parts = referenceParts(t.id, cx.state) ?? fail(`${t.name} has no reference scheme`)
          if (parts.length === 1) ren = new Map([[parts[0].id, a.arg]])
          else {
            // Each reference value is the key leaf of its part.
            const sp = schemeParts(t.id, ctxTo, cx.els) ?? []
            const xs = cx.slots(a.arg, t.id)
            ren = new Map(parts.map((p, j) => {
              if (sp[j]?.n !== 1) fail(`${t.name} has a part of its identifier with a composite identifier itself, which is not written as SQL in a chain yet`)
              return [p.id, xs[sp[j].from]]
            }))
          }
        }
        addTree(qq, upgradeRule(r.rule), ren, fresh)
        return { q: qq }
      }
      const ps = [...cx.producers.entries()].filter(([typeId]) => subOf(cx, typeId, t.id)).flatMap(([, list]) => list)
      if (!ps.length) return { none: true }
      const alts = ps.map(({ fact, i }) => {
        const qq = newQ()
        const args = fact.roles.map((role, k) => {
          if (k === i) return a.arg
          const nid = fresh()
          qq.vars.set(nid, role.objectTypeId)
          return nid
        })
        qq.atoms.push({ t: 'fact', factId: fact.id, args })
        return qq
      })
      return oneOrUnion(alts)
    }
    let entries = cx.atomics.types.get(t.id) ?? []
    if (!entries.length) {
      if (t.kind === 'value') return { q: newQ() }
      // Instances that rules building more build.
      entries = cx.buildingType(t.id)
      if (!entries.length) return { none: true }
    }
    const alts = entries.map(({ rule, atomic }) => {
      const sq = sideQuery(expandSide(asSide(rule[cx.fromSide]), cx.ctxFrom), fresh)
      const qq = withOpts(sq, leafYs([atomic.key])), front = sq.front
      leafAtoms(qq, front, cx.slots(a.arg, t.id), atomic.key)
      return qq
    })
    return oneOrUnion(alts)
  }
  return fail(`a ${a.t} atom`)
}

// A union without the cases another case contains: a case B goes when a
// case A maps into it (A's own variables onto B's terms, the variables they
// share kept), since then every answer of B is one of A. Only conjunctions
// of fact, type and ≈ atoms are compared.
function homomorphic(a, b) {
  const simple = (qq) => qq.atoms.every(x => x.t === 'fact' || x.t === 'type' || (x.t === 'vcmp' && x.op === '≈'))
  if (!simple(a) || !simple(b)) return false
  // (A variable no atom of A reads still says its type has an instance.)
  const read = new Set(a.atoms.flatMap(x => (x.t === 'fact' ? x.args : x.t === 'type' ? [x.arg] : [])))
  if ([...a.vars.keys()].some(x => !read.has(x))) return false
  const h = new Map()
  const term = (t) => (t.t === 'var' ? (a.vars.has(t.id) ? h.get(t.id) ?? null : t.id) : null)
  const bind = (x, y, undo) => {
    if (!a.vars.has(x)) return x === y
    if (h.has(x)) return h.get(x) === y
    h.set(x, y); undo.push(x); return true
  }
  const termEq = (s, t, undo) => {
    if (s.t === 'const' || t.t === 'const') return s.t === 'const' && t.t === 'const' && s.text === t.text
    if (s.t !== 'var' || t.t !== 'var') return false
    return bind(s.id, t.id, undo)
  }
  const matches = (x, y, undo) => {
    if (x.t !== y.t) return false
    if (x.t === 'fact') return x.factId === y.factId && x.args.every((u, i) => bind(u, y.args[i], undo))
    if (x.t === 'type') return x.typeId === y.typeId && bind(x.arg, y.arg, undo)
    return (termEq(x.left, y.left, undo) && termEq(x.right, y.right, undo))
  }
  // ≈ between a variable and itself always holds.
  const trivial = (x) => x.t === 'vcmp' && x.left.t === 'var' && x.right.t === 'var' && term(x.left) && term(x.left) === term(x.right)
  const go = (i) => {
    if (i === a.atoms.length) return true
    const x = a.atoms[i]
    const ys = x.t === 'vcmp' ? [...b.atoms, ...b.atoms.filter(y => y.t === 'vcmp').map(y => ({ ...y, left: y.right, right: y.left }))] : b.atoms
    for (const y of ys) {
      const undo = []
      if (matches(x, y, undo) && go(i + 1)) return true
      for (const u of undo) h.delete(u)
    }
    if (trivial(x)) return go(i + 1)
    return false
  }
  return a.atoms.length <= 40 && b.atoms.length <= 60 && go(0)
}
function pruneAlts(alts) {
  const out = []
  alts.forEach((b, j) => {
    const gone = alts.some((a, i) => i !== j && homomorphic(a, b) && (i < j || !homomorphic(b, a)))
    if (!gone) out.push(b)
  })
  return out
}

// Whether an atom is about the schema the step ends in.
const ofTo = (cx, a) => (a.t === 'fact' && cx.ctxTo.factById.has(a.factId)) || (a.t === 'type' && cx.ctxTo.otById.has(a.typeId))

// A query over the schema the step ends in (and maybe others) as a union of
// queries without its atoms: [q] ([] when it is always false).
function rewrite(cx, q0, fresh, depth = 0) {
  if (depth > 12) fail('the rules of a view use each other in a cycle')
  // An entity variable that plays no role of the schema says that it is an
  // instance there: a type atom.
  const plays = new Set(q0.atoms.filter(a => a.t === 'fact' && ofTo(cx, a) && !cx.identifying(a.factId)).flatMap(a => a.args))
  const typed = new Set(q0.atoms.filter(a => a.t === 'type').map(a => a.arg))
  const existence = [...q0.vars].filter(([id, typeId]) => cx.ctxTo.otById.get(typeId)?.kind === 'entity' && !plays.has(id) && !typed.has(id))
    .map(([id, typeId]) => ({ t: 'type', typeId, arg: id }))
  // Variables of a type with a composite identifier get their slots, in the
  // scope they are declared in.
  const declare = (vars, into) => {
    for (const [id, typeId] of vars) for (const x of cx.slotVars(id, typeId) ?? []) into.forEach(b => b.vars.set(x.id, x.typeId))
  }
  let branches = [{ vars: new Map(q0.vars), atoms: [] }]
  declare(q0.vars, branches)
  const todo = [...q0.atoms, ...existence]
  let steps = 0
  while (todo.length) {
    if (++steps > 5000) fail('the query grows too large')
    const a = todo.shift()
    // Two such instances equal: their key values equal.
    if (a.t === 'vcmp' && a.op === '≈' && a.left.t === 'var' && a.right.t === 'var' && (slotMap(cx, a.left.id) || slotMap(cx, a.right.id))) {
      let xs = cx.slots(a.left.id, null), ys = cx.slots(a.right.id, null)
      // A value equal to a key a run invents is that key: it takes the
      // key's slots (its natural key's values).
      if (xs.length !== ys.length) {
        const [one, other] = !slotMap(cx, a.left.id) ? [a.left.id, a.right.id] : !slotMap(cx, a.right.id) ? [a.right.id, a.left.id] : []
        if (!one || !cx.slotMap.has(other)) fail('two instances with identifiers of different lengths are compared')
        cx.slotMap.set(one, cx.slotMap.get(other))
        cx.slotMap.adopted.add(one)
        continue
      }
      todo.unshift(...xs.map((x, j) => eqv(x, ys[j])))
      continue
    }
    if (a.t === 'not') {
      const inner = rewrite(cx, a.q, fresh, depth + 1)
      for (const b of branches) for (const iq of inner) b.atoms.push({ t: 'not', q: iq })
      continue
    }
    let alts = null
    if (a.t === 'or') alts = a.qs
    else if (ofTo(cx, a)) {
      const r = rewriteAtom(cx, a, fresh)
      if (r.none) return []
      if (r.q) {
        for (const [k, v] of r.q.vars) for (const b of branches) b.vars.set(k, v)
        declare(r.q.vars, branches)
        todo.unshift(...r.q.atoms)
        continue
      }
      alts = r.alts
    }
    if (alts) {
      const done = alts.flatMap(alt => rewrite(cx, alt, fresh, depth + 1))
      if (!done.length) return []
      const next = []
      for (const b of branches) for (const d of done) { const c = { vars: new Map(b.vars), atoms: [...b.atoms] }; merge(c, d); next.push(c) }
      if (next.length > MAX_UNION) fail('the query has too many cases')
      branches = next
      continue
    }
    for (const b of branches) b.atoms.push(hasAgg(a) ? mapTerms(a, t => (t.t === 'agg' ? rewriteAgg(cx, t, fresh, depth) : t)) : a)
  }
  // The instances themselves are now only their slots.
  for (const b of branches) for (const [id, typeId] of [...b.vars]) if ((cx.ctxTo.otById.has(typeId) || cx.ctxTo.factById.get(typeId)?.objectified) && cx.composite(typeId)) b.vars.delete(id)
  return branches
}
const slotMap = (cx, id) => cx.slotVars(id, null)
// An aggregate's query rewritten: its variables are their slots, and a
// query that falls into cases is their union.
function rewriteAgg(cx, t, fresh, depth) {
  const vars = t.vars.flatMap(id => (cx.slotVars(id, t.q.vars.get(id)) ?? [{ id }]).map(x => x.id))
  const qs = rewrite(cx, t.q, fresh, depth + 1)
  const typeOf = (id) => qs.find(b => b.vars.has(id))?.vars.get(id) ?? t.q.vars.get(id)
  let q1
  if (qs.length === 1) q1 = qs[0]
  else {
    q1 = { vars: new Map(vars.map(id => [id, typeOf(id)])), atoms: [{ t: 'or', qs: qs.map(b => ({ vars: new Map([...b.vars].filter(([k]) => !vars.includes(k))), atoms: b.atoms })) }] }
  }
  for (const id of vars) if (!q1.vars.has(id)) q1.vars.set(id, typeOf(id))
  return { ...t, vars, q: q1 }
}

// ── The first schema's query as SQL ─────────────────────────────────────────

// A query over a relational schema with output terms → SELECT text, or
// throws. Columns are named by `names`.
// Renames variables in an atom or term (sub: id → id).
function substAtom(a, sub) {
  const v = (id) => sub.get(id) ?? id
  const term = (t) => (t.t === 'var' ? { t: 'var', id: v(t.id) } : t.t === 'op' ? { ...t, args: t.args.map(term) }
    : t.t === 'if' ? { ...t, cond: cond(t.cond), then: term(t.then), else: term(t.else) }
    : t.t === 'agg' ? aggIn({ ...t, vars: t.vars.map(v), q: substQ(t.q, sub), term: t.term && term(t.term) }) : t)
  const cond = (n) => (n.t === 'and' || n.t === 'or' ? { ...n, args: n.args.map(cond) } : n.t === 'not' ? { ...n, arg: cond(n.arg) }
    : n.t === 'vcmp' ? { ...n, left: term(n.left), right: term(n.right) } : n.t === 'dpred' ? { ...n, args: n.args.map(term) } : n)
  switch (a.t) {
    case 'fact': return { ...a, args: a.args.map(v) }
    case 'type': return { ...a, arg: v(a.arg) }
    case 'vcmp': case 'dpred': return cond(a)
    case 'not': return { t: 'not', q: substQ(a.q, sub) }
    case 'or': return { t: 'or', qs: a.qs.map(x => substQ(x, sub)) }
  }
  return a
}
// An aggregate's variables are those of its own scope: one made equal to an
// outer variable has that variable's one value.
const aggIn = (t) => ({ ...t, vars: [...new Set(t.vars)].filter(v => t.q.vars.has(v)) })
const substQ = (qq, sub) => ({ vars: new Map([...qq.vars].filter(([k]) => !sub.has(k))), atoms: qq.atoms.map(a => substAtom(a, sub)) })

// The query with variables that ≈ makes equal taken together (those of the
// query's own scope go to the outer or first one), and rows of one table
// with the same primary key value taken together. Returns the substitution
// made (id → id), the query changed in place.
function simplifyQ(qq, outer, tables, outerKeys = new Map(), outerAtoms = new Set()) {
  let keys = outerKeys
  const all = new Map()
  for (let round = 0; round < 20; round++) {
    const parent = new Map()
    const find = (x) => { while (parent.has(x)) x = parent.get(x); return x }
    const own = (x) => qq.vars.has(x)
    const isRow = (x) => tables.has(qq.vars.get(x) ?? outer.get(x))
    const union = (a, b) => {
      a = find(a); b = find(b)
      if (a === b) return
      if (own(a) && !own(b)) parent.set(a, b)
      else if (own(b)) parent.set(b, a)
    }
    for (const a of qq.atoms) {
      if (a.t === 'vcmp' && a.op === '≈' && a.left.t === 'var' && a.right.t === 'var' && !isRow(a.left.id) && !isRow(a.right.id)) union(a.left.id, a.right.id)
    }
    // Rows of one table with the same key value.
    const keyOf = new Map(outerKeys)
    // (A row's key: the values of all its key columns.)
    const keyCols = new Map()   // row → Map(factId → value)
    for (const a of qq.atoms) {
      if (a.t !== 'fact') continue
      for (const t of tables.values()) {
        const pk = t.pk?.find(c => c.fact.id === a.factId)
        if (!pk) continue
        const r = a.args[pk.t]
        if (!keyCols.has(r)) keyCols.set(r, { t, vals: new Map() })
        keyCols.get(r).vals.set(a.factId, a.args[pk.v])
      }
    }
    for (const [r, { t, vals }] of keyCols) {
      if (!t.pk.every(c => vals.has(c.fact.id))) continue
      const key = `${t.id}|${t.pk.map(c => find(vals.get(c.fact.id))).join('|')}`
      if (keyOf.has(key)) union(keyOf.get(key), r)
      else keyOf.set(key, r)
    }
    const sub = new Map()
    for (const x of new Set([...parent.keys()])) sub.set(x, find(x))
    keys = keyOf
    if (!sub.size) break
    const next = substQ(qq, sub)
    qq.vars = next.vars
    qq.atoms = next.atoms
    for (const [k, v] of all) all.set(k, sub.get(v) ?? v)
    for (const [k, v] of sub) all.set(k, v)
  }
  // Atoms that say nothing, and atoms said twice (here or outside).
  const seen = new Set(outerAtoms)
  qq.atoms = qq.atoms.filter(a => {
    if (a.t === 'vcmp' && a.op === '≈' && a.left.t === 'var' && a.right.t === 'var' && a.left.id === a.right.id) return false
    if (a.t === 'not' || a.t === 'or') return true
    const k = JSON.stringify(a)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  const inner = new Map([...outer, ...qq.vars])
  for (const a of qq.atoms) {
    if (a.t === 'not') simplifyQ(a.q, inner, tables, keys, seen)
    if (a.t === 'or') a.qs.forEach(x => simplifyQ(x, inner, tables, keys, seen))
  }
  // An aggregate's query in its own scope (its variables renamed with it).
  qq.atoms = qq.atoms.map(a => (!hasAgg(a) || (a.t !== 'vcmp' && a.t !== 'dpred') ? a : mapTerms(a, t => {
    if (t.t !== 'agg') return t
    const q1 = { vars: new Map(t.q.vars), atoms: [...t.q.atoms] }
    const sub = simplifyQ(q1, inner, tables, keys, new Set(seen))
    const r = (id) => sub.get(id) ?? id
    const term1 = t.term && substAtom({ t: 'vcmp', op: '≈', left: t.term, right: t.term }, sub).left
    return aggIn({ ...t, vars: t.vars.map(r), q: q1, term: term1 })
  })))
  return all
}

function querySql(q0, outputs0, names, model, fresh, qualify, hoisted = null) {
  const tables = new Map(model.tables.map(t => [t.id, t]))
  const renamed = simplifyQ(q0, new Map(), tables)
  const outputs = outputs0.map(t => substAtom({ t: 'vcmp', op: '≈', left: t, right: t }, renamed).left)
  // A row used as a value is its primary key.
  const pkVar = new Map()
  const prepare = (qq) => {
    for (const [id, typeId] of qq.vars) {
      const t = tables.get(typeId)
      if (!t) continue
      const k = fresh()
      pkVar.set(id, { k, t, q: qq })
    }
    for (const a of qq.atoms) {
      if (a.t === 'not') prepare(a.q)
      if (a.t === 'or') a.qs.forEach(prepare)
      if (hasAgg(a)) aggsOf(a).forEach(t => prepare(t.q))
    }
  }
  prepare(q0)
  const used = new Set()
  const asValue = (id) => {
    const p = pkVar.get(id)
    if (!p) return id
    if (!used.has(id)) {
      if (p.t.pk?.length !== 1) fail(`table ${p.t.name} has ${p.t.pk ? 'a composite' : 'no'} primary key, so its rows can't be compared with values`)
      used.add(id)
      const col = p.t.pk[0]
      p.q.vars.set(p.k, col.vt.id)
      typeOf.set(p.k, col.vt.id)
      const args = []
      args[col.t] = id
      args[col.v] = p.k
      p.q.atoms.push({ t: 'fact', factId: col.fact.id, args })
    }
    return p.k
  }
  // Query vars as formula.js variables.
  const V = new Map()
  const varOf = (id, typeId) => { if (!V.has(id)) V.set(id, { typeId }); return V.get(id) }
  const typeOf = new Map()
  const note = (qq) => { for (const [k, v] of qq.vars) typeOf.set(k, v); for (const a of qq.atoms) { if (a.t === 'not') note(a.q); if (a.t === 'or') a.qs.forEach(note); if (hasAgg(a)) aggsOf(a).forEach(t => note(t.q)) } }
  note(q0)
  // Rows used as values read their key first, so the formula sees the
  // key's column and variable.
  const termIds = (x) => { const ids = []; mapTerms(x, t => { if (t.t === 'var') ids.push(t.id); return t }); return ids }
  const eager = (qq) => {
    for (const a of [...qq.atoms]) {
      if (a.t === 'fact') { const col = model.columnByFact.get(a.factId); a.args.forEach((x, i) => { if (col && i !== col.t && pkVar.has(x)) asValue(x) }) }
      if (a.t === 'vcmp' || a.t === 'dpred') {
        termIds(a).forEach(x => { if (pkVar.has(x)) asValue(x) })
        aggsOf(a).forEach(t => eager(t.q))
      }
      if (a.t === 'not') eager(a.q)
      if (a.t === 'or') a.qs.forEach(eager)
    }
  }
  eager(q0)
  outputs.forEach(t => termIds(t).forEach(x => { if (pkVar.has(x)) asValue(x) }))
  const vref = (id) => varOf(asValue(id), typeOf.get(asValue(id)) ?? fail('a value of the query is not bound'))
  const term = (t) => {
    switch (t.t) {
      case 'var': return vref(t.id)
      case 'const': return { t: 'const', text: t.text, quoted: true }
      case 'op': return { t: 'fn', op: t.op, args: t.args.map(term) }
      case 'if': return { t: 'ite', cond: cond(t.cond), then: term(t.then), else: term(t.else) }
      case 'agg': {
        // (A row among its variables counts by its key.)
        const vars = t.vars.map(id => varOf(id, typeOf.get(id)))
        const rest = { vars: new Map([...t.q.vars].filter(([k]) => !t.vars.includes(k))), atoms: t.q.atoms }
        // (All its variables have outer values: one binding or none.)
        if (!vars.length) {
          if (t.fn === 'count') return { t: 'ite', cond: body(rest), then: { t: 'const', text: '1', quoted: false }, else: { t: 'const', text: '0', quoted: false } }
          if (t.fn === 'sum') return { t: 'ite', cond: body(rest), then: term(t.term), else: { t: 'const', text: '0', quoted: false } }
          fail(`a ${t.fn} over one value is not written as SQL yet`)
        }
        return { t: 'agg', fn: t.fn, distinct: t.distinct, vars, cond: body(rest), term: t.term ? term(t.term) : null }
      }
    }
    return fail('a term')
  }
  const cond = (n) => {
    switch (n.t) {
      case 'true': return n
      case 'and': case 'or': return { t: n.t, args: n.args.map(cond) }
      case 'not': return { t: 'not', arg: cond(n.arg) }
      case 'vcmp': return { t: 'vcmp', op: n.op, left: term(n.left), right: term(n.right) }
      case 'dpred': return { t: 'dpred', op: n.op, args: n.args.map(term) }
    }
    return fail('a condition')
  }
  const atomF = (a) => {
    switch (a.t) {
      case 'fact': {
        const col = model.columnByFact.get(a.factId) ?? fail('the first schema has a fact type that is not a column')
        return { t: 'fact', factId: a.factId, args: a.args.map((x, i) => (i === col.t ? varOf(x, typeOf.get(x)) : vref(x))) }
      }
      case 'type': return tables.has(a.typeId) && pkVar.has(a.arg) ? { t: 'type', typeId: a.typeId, arg: varOf(a.arg, a.typeId) } : null
      case 'vcmp': case 'dpred': return cond(a)
      case 'not': return { t: 'not', arg: body(a.q) }
      case 'or': return { t: 'or', args: a.qs.map(body) }
    }
    return fail(`a ${a.t} atom`)
  }
  const body = (qq) => {
    const atoms = qq.atoms.map(atomF).filter(Boolean)
    const conj = atoms.length === 0 ? { t: 'true' } : atoms.length === 1 ? atoms[0] : { t: 'and', args: atoms }
    const vars = [...qq.vars.keys()].map(id => varOf(id, qq.vars.get(id)))
    return vars.length ? { t: 'exists', vars, body: conj } : conj
  }
  // One variable per output column, equal to its term.
  const outs = outputs.map((t, i) => {
    const id = fresh()
    // (A constant or computed column has no type of the query's own.)
    const typeId = t.t === 'var' ? typeOf.get(asValue(t.id)) : 'value'
    q0.vars.set(id, typeId)
    typeOf.set(id, typeId)
    q0.atoms.push({ t: 'vcmp', op: '≈', left: { t: 'var', id }, right: t })
    return { id, name: names[i] }
  })
  const outIds = new Set(outs.map(o => o.id))
  const outVars = outs.map(o => varOf(o.id, typeOf.get(o.id)))
  const inner = { vars: new Map([...q0.vars].filter(([k]) => !outIds.has(k))), atoms: q0.atoms }
  const formula = { t: 'forall', vars: outVars, body: { t: 'not', arg: body(inner) } }
  const nameOf = new Map(outs.map((o, i) => [outVars[i], o.name]))
  const r = formulaToSql(formula, model, (v) => nameOf.get(v) ?? 'value', { qualify })
  if (r.error) fail(r.error)
  if (!r.query) fail('the query could not be written')
  if (!r.with) return r.query
  // T-SQL: the recursive queries of closures go to the top of the
  // statement (hoisted), renamed apart from other queries' (formulaToSql
  // numbers them per query).
  if (!hoisted) fail('a transitive closure is read where SQL Server cannot write one')
  const tag = fresh()
  const ren = (text) => text.replace(/\btc(\d+)/g, `tc${tag}_$1`)
  hoisted.push(ren(r.with.replace(/^WITH /, '')))
  return ren(r.body)
}

// ── What the last step gives each table ─────────────────────────────────────

// The columns a table's rows are found by when its key is generated: its
// first UNIQUE of columns that are not generated (Rmap keeps the natural key
// so); null when it has none.
// given(col) says whether a rule gives a column: the first such key it gives.
function naturalKey(t, given = () => true) {
  if (t.pk?.length && !t.pk.some(c => c.generated)) return t.pk.every(given) ? t.pk : null
  return (t.uniques ?? []).find(u => u.length && u.every(c => !c.generated && c.notNull && given(c))) ?? null
}
// Whether an expression looks a row of table t up.
const readsTable = (e, t) => e.t === 'lookup' && (e.table === t || e.where.some(w => readsTable(w.expr, t)))
// A row of table t found in its key map (freefbm_map_<t>: the values a key
// the chain invents stands for, k1…kn, and the key the database gives it).
const mapLookup = (t, exprs) => ({ t: 'lookup', map: true, table: t, col: t.pk[0], where: exprs.map(expr => ({ col: null, expr })) })
// (SQL Server: a #temporary table; Oracle: a private temporary table, whose
// name starts with ORA$PTT_; SQLite: a temporary table; MySQL: a table.)
function mapName(t) {
  const name = `freefbm_map_${t.name}`
  if (sqlDialect() === 'sqlserver') return /^[A-Za-z0-9_]+$/.test(name) ? `#${name}` : `[#${name.replace(/]/g, ']]')}]`
  if (sqlDialect() === 'oracle') return /^[a-z0-9_]+$/.test(name) ? `ora$ptt_${name}` : `"ORA$PTT_${name.replace(/"/g, '""')}"`
  if (sqlDialect() === 'sqlite') return `temp.${q(name)}`
  return q(name)
}

// The values (terms) an expression reads, in order: a term reads itself, a
// lookup what its natural key reads.
const leavesOf = (e) => (e.t === 'lookup' ? e.where.flatMap(w => leavesOf(w.expr)) : [e])
// The column each of those values is compared with or goes into.
const leafColumns = (e, col) => (e.t === 'lookup' ? e.where.flatMap(w => leafColumns(w.expr, w.col)) : [col ?? null])
// A constant is text to PostgreSQL once it is in a union: an output that is
// a constant is cast to the type of the column its value goes to.
// (MySQL casts only to a few types: text is CHAR, whole numbers SIGNED.)
const mysqlCast = (ty) => (/^(TINY|SMALL|MEDIUM|BIG)?INT\b|^BOOLEAN/i.test(ty) ? 'SIGNED' : /CHAR|TEXT/i.test(ty) ? 'CHAR' : /BLOB|BINARY/i.test(ty) ? 'BINARY' : ty)
function typedConstants(sql, types0) {
  const types = sqlDialect() === 'mysql' ? new Map([...types0].map(([k, t]) => [k, t && mysqlCast(t)])) : types0
  // (MySQL and SQLite write a truth value as TRUE or FALSE, which is 1 or 0:
  // into a text column it goes as the word.)
  if (['mysql', 'sqlite'].includes(sqlDialect())) sql = sql.replace(/\b(TRUE|FALSE) AS (\w+)/g, (m, b, name) => (/CHAR|TEXT|CLOB/i.test(types0.get(name) ?? '') ? `'${b.toLowerCase()}' AS ${name}` : m))
  return sql.replace(/('(?:[^']|'')*') AS (\w+)/g, (m, lit, name) => (types.get(name) ? `CAST(${lit} AS ${types.get(name)}) AS ${name}` : m))
}
// An expression as SQL, its terms read as ref(i) in the order of leavesOf.
// tableName(name): the name as the script writes it (with its schema).
function exprSql(e, ref, tableName, at = { i: 0 }) {
  if (e.t !== 'lookup') return ref(at.i++)
  if (e.map) return `(SELECT id FROM ${mapName(e.table)} WHERE ${e.where.map((w, i) => `k${i + 1} = ${exprSql(w.expr, ref, tableName, at)}`).join(' AND ')})`
  return `(SELECT ${q(e.col.name)} FROM ${tableName(e.table.name)} WHERE ${e.where.map(w => `${q(w.col.name)} = ${exprSql(w.expr, ref, tableName, at)}`).join(' AND ')})`
}

// [{ tableId, key: [term], cols: Map(factId → term), q, label }] over the
// schema the last step starts from (views: may still name its target).
// A contribution whose values are keys a run invents in a schema in between
// (read as the natural keys of their rows): its table's own generated key is
// left to the database, and a column referring to a generated key looks the
// row up by its natural key.
function withInventedKeys(c, t, lastModel, slotMap) {
  const isInvented = (e) => e?.t === 'var' && (e.inv || slotMap.adopted?.has(e.id))
  if (![...c.given.values()].some(isInvented)) return c
  // (A column of a generated key's value type without a foreign key holds
  // that key too.)
  const generatedRef = (col) => lastModel.fks.find(f => f.from.length === 1 && f.from[0] === col && f.toTable.pk?.length === 1 && f.to[0] === f.toTable.pk[0] && f.toTable.pk[0].generated)
    ?? (() => {
      const to = lastModel.tables.find(t2 => t2.pk?.length === 1 && t2.pk[0].generated && t2.pk[0] !== col && col.vt && t2.pk[0].vt === col.vt)
      return to && { toTable: to, to: to.pk }
    })()
  // The values of columns from the natural key values, in order: a column
  // referring to a generated key looks its row up by that row's natural key.
  // A table without a natural key is found through its key map, by the
  // values its key stands for: those the other columns leave (one such
  // table among the columns at most).
  const need = (cols, depth = 0) => cols.reduce((acc, col) => {
    const fk = generatedRef(col)
    if (fk && !naturalKey(fk.toTable)) return { ...acc, maps: acc.maps + 1 }
    const nat = fk && naturalKey(fk.toTable)
    if (!nat || depth > 6) return { ...acc, fixed: acc.fixed + 1 }
    const r = need(nat, depth + 1)
    return { fixed: acc.fixed + r.fixed, maps: acc.maps + r.maps }
  }, { fixed: 0, maps: 0 })
  const fromLeaves = (cols, take, depth = 0, mapN = 0) => cols.map(col => {
    const fk = generatedRef(col)
    if (fk && !naturalKey(fk.toTable)) return mapLookup(fk.toTable, Array.from({ length: mapN }, take))
    const nat = fk && naturalKey(fk.toTable)
    if (!nat) return take()
    if (depth > 6) fail('natural keys refer to each other in a cycle')
    return { t: 'lookup', table: fk.toTable, col: fk.to[0], where: fromLeaves(nat, take, depth + 1, mapN).map((expr, i) => ({ col: nat[i], expr })) }
  })
  const leavesFor = (e, cols) => {
    const xs = slotMap.get(e.id)?.map(x => x.id) ?? [e.id]
    const { fixed, maps } = need(cols)
    if (maps > 1) fail('a natural key refers to two tables that have no natural key')
    const mapN = xs.length - fixed
    if (maps && mapN < 1) fail('a key a run invents does not line up with the natural key')
    let i = 0
    const out = fromLeaves(cols, () => (i < xs.length ? { t: 'var', id: xs[i++] } : fail('a key a run invents does not line up with the natural key')), 0, mapN)
    if (i !== xs.length) fail('a key a run invents does not line up with the natural key')
    return out
  }
  const given = new Map()
  for (const [fid, e] of c.given) {
    if (!isInvented(e)) { given.set(fid, e); continue }
    const col = lastModel.columnByFact.get(fid)
    if (col.generated && t.pk?.length === 1 && t.pk[0] === col) {
      // Its value is the row's natural key, or without one the values it
      // stands for, which its key map gives a key.
      const nat = naturalKey(t)
      if (!nat) { given.set(fid, mapLookup(t, (slotMap.get(e.id)?.map(x => x.id) ?? [e.id]).map(id => ({ t: 'var', id })))); continue }
      leavesFor(e, nat).forEach((x, i) => { if (!c.given.has(nat[i].fact.id)) given.set(nat[i].fact.id, x) })
      continue
    }
    if (!generatedRef(col)) fail(`it gives ${t.name}.${col.name} a key a run invents`)
    given.set(fid, leavesFor(e, [col])[0])
  }
  return { ...c, given }
}

// A view's values equal (≈) to a key the step before invents are such keys.
function markInvented(qq, given, prev) {
  if (!prev?.inventedTypes?.size) return given
  const parent = new Map()
  const find = (x) => { while (parent.has(x)) x = parent.get(x); return x }
  for (const a of qq.atoms) {
    if (a.t !== 'vcmp' || a.op !== '≈' || a.left.t !== 'var' || a.right.t !== 'var') continue
    const x = find(a.left.id), y = find(a.right.id)
    if (x !== y) parent.set(x, y)
  }
  const roots = new Set([...qq.vars].filter(([, typeId]) => prev.inventedTypes.has(typeId)).map(([id]) => find(id)))
  return new Map([...given].map(([fid, e]) => [fid, e?.t === 'var' && roots.has(find(e.id)) ? { ...e, inv: true } : e]))
}

function contributions(state, step, lastModel, fresh, notes, cx, prev) {
  const sm = stepMapping(state, step)
  const ends = stepEnds(state, step)
  const ctxTo = sideContext(state, ends.to)
  const tables = new Map(lastModel.tables.map(t => [t.id, t]))
  const out = []
  if (!sm.isView) {
    const back = step.direction === 'backward'
    const toSide = back ? 'source' : 'target', fromSide = back ? 'target' : 'source'
    const ctxFrom = sideContext(state, ends.from)
    for (const rule of sm.m.rules) {
      try {
        const to0 = expandSide(asSide(rule[toSide]), ctxTo)
        // What the side builds: a negation builds nothing (it says a row is
        // not there, which the rows the rules build give), and an optional
        // part [$y](…) its row's columns, NULL where $y is.
        const to = { vars: [...to0.vars], atoms: [] }
        const flat = (atoms) => {
          for (const a of atoms) {
            if (a.t === 'not') continue
            if (a.t === 'opt') { to.vars.push(...(a.vars ?? [])); flat(a.atoms ?? []); continue }
            to.atoms.push(a)
          }
        }
        flat(to0.atoms)
        const sq = sideQuery(expandSide(asSide(rule[fromSide]), ctxFrom), fresh)
        const { front } = sq
        const allVars = new Map([...sq.q.vars, ...sq.opts.flatMap(g => [...g.q.vars])])
        // Values of keys the step before invents.
        const inventedVars = new Set([...allVars].filter(([, typeId]) => prev?.inventedTypes?.has(typeId)).map(([id]) => id))
        const valueOf = (v) => {
          const b = to.atoms.find(a => a.t === 'bind' && a.v === v)
          if (b) {
            const id = front.get(b.y) ?? fail(`it gives ${b.y} a value its other side does not read (a run invents it)`)
            return inventedVars.has(id) ? { t: 'var', id, inv: true } : { t: 'var', id }
          }
          const c = to.atoms.find(a => a.t === 'const' && a.v === v)
          if (c) return { t: 'const', text: String(c.text ?? '').trim().replace(/^'(.*)'$/s, '$1') }
          return null
        }
        const varType = new Map(to.vars.map(v => [v.id, v.typeId]))
        // The column atoms of each row variable: row → [{ col, arg }].
        const rowCols = new Map()
        for (const a of to.atoms) {
          if (a.t !== 'fact') continue
          const col = lastModel.columnByFact.get(a.factId)
          if (!col || varType.get(a.args[col.t]) !== col.table.id) continue
          if (!rowCols.has(a.args[col.t])) rowCols.set(a.args[col.t], [])
          rowCols.get(a.args[col.t]).push({ col, arg: a.args[col.v] })
        }
        // A value the rule does not give is a generated key the database
        // makes: the row it is the key of is found by its natural key
        // (a lookup in the table, filled before this one: tables go in
        // foreign key order).
        const exprOf = (arg, row, depth = 0) => {
          const val = valueOf(arg)
          if (val) return val
          if (depth > 8) return null
          for (const [r, cs] of rowCols) {
            if (r === row) continue
            const t2 = tables.get(varType.get(r))
            const own = cs.find(c => c.arg === arg && t2.pk?.length === 1 && t2.pk[0] === c.col && c.col.generated)
            if (!own) continue
            const nat = naturalKey(t2, c => cs.some(x => x.col === c))
            if (!nat) return null
            const where = nat.map(c => {
              const at = cs.find(x => x.col === c)
              return at && { col: c, expr: exprOf(at.arg, r, depth + 1) }
            })
            if (where.some(w => !w?.expr)) return null
            return { t: 'lookup', table: t2, col: own.col, where }
          }
          return null
        }
        for (const v of to.vars) {
          const t = tables.get(v.typeId)
          if (!t) continue
          const given = new Map()
          for (const { col, arg } of rowCols.get(v.id) ?? []) {
            const val = exprOf(arg, v.id)
            if (val) { given.set(col.fact.id, val); continue }
            // The row's own generated key.
            if (col.generated && t.pk?.includes(col)) continue
            fail(`it does not say what goes in ${t.name}.${col.name}`)
          }
          if (!t.pk?.length) fail(`${t.name} has no primary key`)
          // Each table row of the side gets the whole match.
          // The rows are the matches of the side without its optional
          // parts; a column from an optional part has its value where that
          // part matches (the column's LEFT JOIN gives NULL elsewhere).
          const keyVars = t.pk.flatMap(k => (given.has(k.fact.id) ? exprVars(given.get(k.fact.id)) : []))
          const colQ = new Map()
          for (const [fid, e] of given) if (sq.opts.length) colQ.set(fid, withOpts(sq, [], [...keyVars, ...exprVars(e)]))
          out.push({ tableId: t.id, given, q: withOpts(sq, [], keyVars), colQ, label: rule.name || 'a rule' })
        }
      } catch (e) {
        if (!(e instanceof ComposeError)) throw e
        notes.push(`The rule ${rule.name || '(unnamed)'} of ${sm.m.name} is left out: ${e.message}.`)
      }
    }
    return out
  }
  for (const r of sm.m.rules ?? []) {
    try {
      if (r.head.typeId) {
        const t = tables.get(r.head.typeId)
        if (!t) continue
        const parts = referenceParts(t.id, state) ?? fail(`${t.name} has no primary key`)
        const qq = newQ()
        const ren = new Map(parts.map(p => { const id = fresh(); qq.vars.set(id, p.typeId); return [p.id, id] }))
        addTree(qq, upgradeRule(r.rule), ren, fresh)
        // The key columns in the table's key order.
        const byFact = new Map(parts.map(p => [p.factId, { t: 'var', id: ren.get(p.id) }]))
        out.push({ tableId: t.id, given: markInvented(qq, new Map(t.pk.map(c => [c.fact.id, byFact.get(c.fact.id) ?? fail(`the rows of ${t.name} are not given by its key`)])), prev), q: qq, label: r.name || t.name })
        continue
      }
      const col = lastModel.columnByFact.get(r.head.factId)
      if (!col) continue
      const t = col.table
      if (!t.pk?.length) fail(`${t.name} has no primary key`)
      const f = col.fact, rule = r.rule ?? {}
      const qq = newQ()
      const ren = new Map(f.roles.map((role, i) => { const id = fresh(); qq.vars.set(id, role.objectTypeId); return [`role:${role.id}`, id] }))
      for (const v of rule.extraVars ?? []) { const id = fresh(); ren.set(v.id, id); qq.vars.set(id, v.typeId) }
      addTree(qq, upgradeRule(rule.body), ren, fresh)
      const rv = (x) => (ren.has(x) ? ren.get(x) : fail('a rule uses a variable outside its quantifier'))
      const roleTerm = (i) => {
        const role = f.roles[i]
        const term = rule.terms?.[role.id]
        if (term) {
          const e = termOf(term, ren, fresh)
          const id = ren.get(`role:${role.id}`)
          if (!hasAgg(e)) { qq.vars.delete(id); return e }
          // An aggregate is a value of the query (the role's), so the steps
          // before rewrite its own query too.
          qq.atoms.push({ t: 'vcmp', op: '≈', left: { t: 'var', id }, right: e })
          return { t: 'var', id }
        }
        if (i === col.t) qq.atoms.push({ t: 'type', typeId: t.id, arg: ren.get(`role:${role.id}`) })
        return { t: 'var', id: ren.get(`role:${role.id}`) }
      }
      const row = roleTerm(col.t)
      let key = [row]
      if (t.pk.length > 1) {
        // The row's key values: its slots, in the order of the table's key.
        if (row.t !== 'var') fail(`a rule computes the rows of ${t.name}`)
        const xs = cx.slots(row.id, t.id)
        const sp = schemeParts(t.id, cx.ctxTo, cx.els) ?? []
        key = t.pk.map(c => {
          const p = sp.find(x => x.factId === c.fact.id)
          if (!p || p.n !== 1 || xs.length < 2) fail(`the key of ${t.name} is not its identifier`)
          return { t: 'var', id: xs[p.from] }
        })
      }
      out.push({ tableId: t.id, given: markInvented(qq, new Map([...t.pk.map((c, i) => [c.fact.id, key[i]]), [f.id, roleTerm(col.v)]]), prev), q: qq, label: r.name || `${t.name}.${col.name}` })
    } catch (e) {
      if (!(e instanceof ComposeError)) throw e
      notes.push(`A rule of ${sm.m.name} is left out: ${e.message}.`)
    }
  }
  return out
}

const clone = (qq) => ({ vars: new Map(qq.vars), atoms: qq.atoms.map(a => (a.t === 'not' ? { t: 'not', q: clone(a.q) } : a.t === 'or' ? { t: 'or', qs: a.qs.map(clone) }
  : hasAgg(a) ? mapTerms(a, t => (t.t === 'agg' ? { ...t, q: clone(t.q) } : t)) : a)) })

// ── The script ──────────────────────────────────────────────────────────────

// The SELECTs of a union without those another one contains: the same
// SELECT and FROM lines, and a WHERE that asks for more (formulaToSql
// numbers aliases per query, so the same tables read the same way look the
// same).
function pruneUnion(selects) {
  const parse = (sql) => {
    const [head, where = ''] = sql.split(/\nWHERE /)
    return { head, conds: new Set(where ? where.split(/\n {2}AND /) : []) }
  }
  const ps = selects.map(parse)
  return selects.filter((_, i) => !ps.some((a, j) => j !== i && a.head === ps[i].head && a.conds.size < ps[i].conds.size && [...a.conds].every(c => ps[i].conds.has(c))))
}

const indent = (s, n = 2) => s.split('\n').map(l => ' '.repeat(n) + l).join('\n')

// dialect: 'postgresql' (default), 'sqlserver' or 'oracle'. Schema names
// may be qualified (db.schema on SQL Server).
export function composeExchangeSql(state, ex, opts = {}) {
  const dialect = opts.dialect ?? 'postgresql'
  if (dialect === 'postgresql') return compose(state, ex, opts)
  // (The relational views, cached with PostgreSQL text, before switching.)
  for (const step of ex.steps ?? []) {
    try {
      const ends = stepEnds(state, step)
      for (const id of [ends.from, ends.to]) if (state.schemas?.find(x => x.id === id)?.profile === 'relational') relationalView(state, id)
    } catch { /* checkExchange says why */ }
  }
  // (MySQL, SQLite: whether the last schema's assertions wait for the end.)
  let defers = false
  try { defers = !!deferLines(state, stepEnds(state, ex.steps.at(-1)).to, dialect) } catch { /* checkExchange says why */ }
  return withDialect(dialect, () => compose(state, ex, { ...opts, defers }))
}

function compose(state, ex, { header = null, sourceSchema = '', targetSchema = '', defers = false } = {}) {
  const dialect = sqlDialect()
  const tsql = dialect === 'sqlserver', ora = dialect === 'oracle'
  const my = dialect === 'mysql', lite = dialect === 'sqlite'
  const typer = { sqlserver: sqlServerType, oracle: oracleType, mysql: mysqlType, sqlite: sqliteType }[dialect]
  const typeFor = typer ? (a, g) => typer(a, g)?.type ?? null : typeSql
  const as = ora ? '' : ' AS'   // (Oracle: no AS before a table alias)
  try {
    const problems = checkExchange(state, ex).filter(p => !/passes a schema twice/.test(p.message))
    if (problems.length) fail(problems[0].message)
    const steps = ex.steps
    const first = stepEnds(state, steps[0]).from, last = stepEnds(state, steps[steps.length - 1]).to
    const schemaOf = (id) => state.schemas?.find(s => s.id === id)
    if (schemaOf(first)?.profile !== 'relational') fail(`the chain starts at ${schemaOf(first)?.name ?? 'a deleted schema'}, which is not a relational schema`)
    if (schemaOf(last)?.profile !== 'relational') fail(`the chain ends at ${schemaOf(last)?.name ?? 'a deleted schema'}, which is not a relational schema`)
    let n = 0
    const fresh = () => `q${++n}`
    const notes = []
    const firstModel = relationalModel(state, first)
    const lastModel = relationalModel(state, last)
    const lastStep = steps.length - 1
    const slotMap = new Map()
    slotMap.adopted = new Set()
    const cxs = steps.map(s => stepContext(state, s, slotMap, fresh))
    const contribs = contributions(state, steps[lastStep], lastModel, fresh, notes, cxs[lastStep], cxs[lastStep - 1])

    // Each contribution, unfolded to the first schema: [q].
    const unfold = (c, q0 = c.q) => {
      let qs = [q0]
      for (let i = lastStep; i >= 0; i--) {
        if (i === lastStep && !cxs[i].isView) continue
        qs = qs.flatMap(qq => rewrite(cxs[i], qq, fresh))
        if (qs.length > MAX_UNION) fail('the query has too many cases')
      }
      return qs
    }
    // SELECT texts of a contribution for some outputs.
    const inSchema = (schema, name) => (schema ? `${schema.split('.').map(x => q(x.trim())).join('.')}.${q(name)}` : q(name))
    const qualify = (table) => inSchema(sourceSchema, table.name)
    const inTarget = (name) => inSchema(targetSchema, name)
    const defer = defers ? [[`INSERT INTO ${inTarget(DEFER_TABLE)} VALUES (1);   -- assertions that ask for rows are checked once, at the end`], [`DELETE FROM ${inTarget(DEFER_TABLE)};   -- checks them`]] : null
    // (T-SQL: the recursive queries a table's SELECTs use, written at the
    // top of each of its statements.)
    let hoisted = []
    const selects = (c, qs, outputs, names) => qs.map(qq => querySql(clone(qq), outputs, names, firstModel, fresh, qualify, tsql ? hoisted : null))
    const withHoisted = (ctes) => [...hoisted, ...ctes]
    const option = () => (hoisted.length ? '\nOPTION (MAXRECURSION 0)' : '')

    const views = tableViews(state, lastModel, typeFor)
    const { order, cyclic } = fkOrder(lastModel.tables)
    const lines = []
    if (header) lines.push(...header.split('\n').map(l => `-- ${l}`), '')
    // One transaction, so assertions exported as deferred constraint triggers
    // (ddlExport.js) are checked once, on all the rows. (SQL Server checks
    // its assertion triggers after each statement; Oracle starts a
    // transaction by itself.)
    // (MySQL: a backslash in a string is itself, and key maps are made
    // before the transaction, as CREATE TABLE ends one.)
    if (my) lines.push("SET SESSION sql_mode = CONCAT(@@SESSION.sql_mode, ',NO_BACKSLASH_ESCAPES');")
    const startAt = lines.length
    const before = []
    if (tsql) lines.push('SET XACT_ABORT ON;', 'BEGIN TRANSACTION;')
    else if (my) lines.push('START TRANSACTION;')
    else if (lite) lines.push('PRAGMA foreign_keys = ON;', 'BEGIN;')
    else if (!ora) lines.push('BEGIN;')
    if (defer) lines.push(...defer[0])
    const nameIn = (t) => inTarget(views.get(t.id)?.kind === 'base' ? views.get(t.id).baseName : t.name)
    if (cyclic && tsql) lines.push('-- Foreign keys form a cycle, which SQL Server cannot defer: they are off while the rows go in, and checked again at the end.', ...sqlServerConstraints(lastModel.tables, views, false, nameIn))
    else if (cyclic && my) lines.push('-- Foreign keys form a cycle, which MySQL cannot defer: they are not checked while the rows go in.', 'SET FOREIGN_KEY_CHECKS = 0;')
    else if (cyclic && lite) lines.push('-- Foreign keys form a cycle: SQLite checks them (deferred) at the end of the transaction.')
    else if (cyclic) lines.push('-- Foreign keys form a cycle: run with deferred constraints.', 'SET CONSTRAINTS ALL DEFERRED;')
    lines.push('')
    const written = []
    const empty = []
    const after = []    // statements after the COMMIT
    for (const t of order) {
      hoisted = []
      const view = views.get(t.id)
      const mine = contribs.filter(c => c.tableId === t.id)
      if (view?.kind === 'view') { if (mine.length) notes.push(`${t.name} is a view in the last schema, so nothing is inserted into it.`); continue }
      if (!mine.length) continue
      const skip = view?.kind === 'base' ? view.derivedCols : new Set()
      const name = view?.kind === 'base' ? view.baseName : t.name
      const full = inTarget(name)
      const unfolded = []
      for (const c of mine) {
        let qs
        try { qs = unfold(c) } catch (e) {
          if (!(e instanceof ComposeError)) throw e
          notes.push(`${c.label} (rows of ${t.name}) is left out: ${e.message}.`)
          continue
        }
        if (!qs.length) continue
        // A column read from an optional part: its own query.
        const colQs = new Map()
        try {
          for (const [fid, q1] of c.colQ ?? []) colQs.set(fid, unfold(c, q1))
        } catch (e) {
          if (!(e instanceof ComposeError)) throw e
          notes.push(`${c.label} (rows of ${t.name}) is left out: ${e.message}.`)
          continue
        }
        // (A value that took a key's slots is only their name.)
        for (const qq of [qs, ...colQs.values()].flat()) for (const id of slotMap.adopted) if (qq.vars.has(id) && !JSON.stringify(qq.atoms).includes(`"${id}"`)) qq.vars.delete(id)
        try { unfolded.push({ c: withInventedKeys(c, t, lastModel, slotMap), qs, colQs }) } catch (e) {
          if (!(e instanceof ComposeError)) throw e
          notes.push(`${c.label} (rows of ${t.name}) is left out: ${e.message}.`)
        }
      }
      // The rows are keyed by their primary key when every rule gives it,
      // else (a key the database generates) by their natural key.
      const keyCols = unfolded.every(({ c }) => t.pk.every(k => c.given.has(k.fact.id))) ? t.pk
        : naturalKey(t, col => unfolded.every(({ c }) => c.given.has(col.fact.id)))
      if (!keyCols) {
        if (unfolded.length) notes.push(`${t.name} is left out: its rules do not give its primary key, and it has no natural key to find its rows by.`)
        continue
      }
      // Each expression's shape (how many values it reads) as the first
      // rule that gives it writes it; the other rules must read as many.
      const shape = new Map()
      const fits = (fid, e) => {
        if (!shape.has(fid)) shape.set(fid, e)
        return leavesOf(shape.get(fid)).length === leavesOf(e).length && (shape.get(fid).t === 'lookup') === (e.t === 'lookup')
      }
      const keySelects = []
      const colSelects = new Map()   // factId → [select]
      const outTypes = new Map()     // output name → SQL type, for constants
      const typeOfCol = (c) => (c?.vt ? typeFor(c.vt.datatypeAssignment, null) : null)
      let keyNames = null
      for (const { c, qs, colQs } of unfolded) {
        const missing = keyCols.find(k => !c.given.has(k.fact.id))
        if (missing) { notes.push(`${c.label} (rows of ${t.name}) is left out: it does not give ${t.name}.${missing.name}.`); continue }
        if (!keyCols.every(k => fits(k.fact.id, c.given.get(k.fact.id)))) { notes.push(`${c.label} (rows of ${t.name}) is left out: it gives the key of ${t.name} in another form than the other rules.`); continue }
        const keyLeaves = keyCols.flatMap(k => leavesOf(c.given.get(k.fact.id)))
        keyNames ??= keyLeaves.map((_, i) => `k${i + 1}`)
        keyCols.flatMap(k => leafColumns(c.given.get(k.fact.id), k)).forEach((col, i) => outTypes.set(keyNames[i], typeOfCol(col)))
        try { keySelects.push(...selects(c, qs, keyLeaves, keyNames).map(x => typedConstants(x, outTypes))) } catch (e) {
          if (!(e instanceof ComposeError)) throw e
          notes.push(`${c.label} (rows of ${t.name}) is left out: ${e.message}.`)
          continue
        }
        for (const [fid, expr] of c.given) {
          if (skip.has(fid) || keyCols.some(k => k.fact.id === fid)) continue
          const col = lastModel.columnByFact.get(fid)
          try {
            if (!fits(fid, expr)) fail('its rules give it in different forms')
            const vs = leavesOf(expr)
            const colTypes = new Map([...outTypes, ...leafColumns(expr, col).map((x, i) => [`v${i + 1}`, typeOfCol(x)])])
            const s = selects(c, colQs.get(fid) ?? qs, [...keyLeaves, ...vs], [...keyNames, ...vs.map((_, i) => `v${i + 1}`)]).map(x => typedConstants(x, colTypes))
            if (!colSelects.has(fid)) colSelects.set(fid, [])
            colSelects.get(fid).push(...s)
          } catch (e) {
            if (!(e instanceof ComposeError)) throw e
            notes.push(`${t.name}.${col?.name} from ${c.label} is left out: ${e.message}.`)
          }
        }
      }
      if (!keySelects.length) {
        if (!unfolded.length && !notes.some(n => n.includes(`rows of ${t.name})`))) empty.push(name)
        continue
      }
      // A column that looks up a row of this table itself is set once its
      // rows are in (an UPDATE after the INSERT).
      const later = t.columns.filter(c => colSelects.has(c.fact.id) && readsTable(shape.get(c.fact.id), t))
      const ownMap = keyCols.length === 1 && shape.get(keyCols[0].fact.id)?.map && shape.get(keyCols[0].fact.id).table === t
      if (!ownMap && keyCols.some(k => readsTable(shape.get(k.fact.id), t))) { notes.push(`${t.name} is left out: its natural key refers to ${t.name} itself.`); continue }
      const cols = t.columns.filter(c => colSelects.has(c.fact.id) && !later.includes(c))
      const target = [...keyCols, ...cols]
      const union = (ss) => pruneUnion([...new Set(ss)]).join('\nUNION\n')
      const ctes = [`k AS (\n${indent(union(keySelects))}\n)`]
      cols.forEach((c, i) => ctes.push(`c${i + 1} AS (\n${indent(union(colSelects.get(c.fact.id)))}\n)`))
      const on = (alias) => keyNames.map(k => `${alias}.${k} = k.${k}`).join(' AND ')
      lines.push(`-- ${name}: ${mine.length} rule${mine.length === 1 ? '' : 's'}`)
      const lit = (x) => `'${x.replace(/'/g, "''")}'`
      if (ownMap) {
        // No natural key finds its rows: each gets a key first, kept with
        // the values it stands for (PostgreSQL: from the table's sequence;
        // SQL Server and Oracle: numbered past the largest key there).
        const ks = keyNames.map((k, i) => `k${i + 1}`)
        const pk = q(t.pk[0].name)
        const numbered = `COALESCE((SELECT MAX(${pk}) FROM ${full}), 0) + ROW_NUMBER() OVER (ORDER BY ${tsql ? '(SELECT NULL)' : ks.map(k => `k.${k}`).join(', ')}) AS id`
        const keysFrom = `FROM (\n${indent(union(keySelects))}\n)${as} k`
        lines.push(`-- ${t.pk[0].name}: a key the chain invents and ${t.name} has no natural key for, so the keys are kept in ${mapName(t)}`)
        if (tsql) {
          if (hoisted.length) lines.push(`WITH ${withHoisted([]).join(',\n')}`)
          lines.push(`SELECT ${ks.map(k => `k.${k}`).join(', ')}, ${numbered}`, `INTO ${mapName(t)}`, `${keysFrom}${option()};`, '')
          after.push(`DROP TABLE ${mapName(t)};`)
        } else if (my) {
          before.push(`-- ${t.pk[0].name} of ${t.name}: a key the chain invents and ${t.name} has no natural key for`, `DROP TABLE IF EXISTS ${mapName(t)};`, `CREATE TABLE ${mapName(t)} AS`,
            `SELECT ${ks.map(k => `k.${k}`).join(', ')}, ROW_NUMBER() OVER (ORDER BY ${ks.map(k => `k.${k}`).join(', ')}) AS id`, `${keysFrom};`, '')
          lines.push(`UPDATE ${mapName(t)} SET id = id + (SELECT COALESCE(MAX(${pk}), 0) FROM ${full});`, '')
          after.push(`DROP TABLE ${mapName(t)};`)
        } else if (lite) {
          lines.push(`CREATE TEMP TABLE ${q(`freefbm_map_${t.name}`)} AS`, `SELECT ${ks.map(k => `k.${k}`).join(', ')}, ${numbered}`, `${keysFrom};`, '')
          after.push(`DROP TABLE ${mapName(t)};`)
        } else if (ora) {
          lines.push('-- (A private temporary table belongs to the user who runs the script: run it as that user, without ALTER SESSION SET CURRENT_SCHEMA.)')
          lines.push(`CREATE PRIVATE TEMPORARY TABLE ${mapName(t)} ON COMMIT DROP DEFINITION AS`)
          // (It may not read a table the transaction has changed: the keys
          // are numbered past the largest one there by an UPDATE.)
          lines.push(`SELECT ${ks.map(k => `k.${k}`).join(', ')}, ROW_NUMBER() OVER (ORDER BY ${ks.map(k => `k.${k}`).join(', ')}) AS id`, `${keysFrom};`)
          lines.push(`UPDATE ${mapName(t)} SET id = id + (SELECT COALESCE(MAX(${pk}), 0) FROM ${full});`, '')
        } else {
          lines.push(`CREATE TEMPORARY TABLE ${mapName(t)} ON COMMIT DROP AS`)
          lines.push(`SELECT ${ks.map(k => `k.${k}`).join(', ')}, nextval(pg_get_serial_sequence(${lit(full)}, ${lit(t.pk[0].name)})) AS id`)
          lines.push(`${keysFrom};`, '')
        }
      }
      if (keyCols !== t.pk) lines.push(`-- ${t.pk.map(c => c.name).join(', ')} generated by the database; rows found by ${keyCols.map(c => c.name).join(', ')}`)
      // A key column's value from k's values; a generated key of another
      // table is looked up by that table's natural key.
      const at = { i: 0 }
      const keyValues = keyCols.map(k => exprSql(shape.get(k.fact.id), (i) => `k.${keyNames[i]}`, inTarget, at))
      const colValue = (c, i) => exprSql(shape.get(c.fact.id), (j) => `c${i + 1}.v${j + 1}`, inTarget)
      const identity = tsql && target.some(c => c.generated)
      if (identity) lines.push(`SET IDENTITY_INSERT ${full} ON;`)
      const insert = `INSERT INTO ${full} (${target.map(c => q(c.name)).join(', ')})`
      if (tsql) lines.push(`WITH ${withHoisted(ctes).join(',\n')}`, insert)
      else lines.push(insert, `WITH ${ctes.join(',\n')}`)
      lines.push(`SELECT ${[...keyValues, ...cols.map(colValue)].join(', ')}`)
      lines.push(`FROM k${cols.map((c, i) => `\n  LEFT JOIN c${i + 1} ON ${on(`c${i + 1}`)}`).join('')}${option()};`)
      if (identity) lines.push(`SET IDENTITY_INSERT ${full} OFF;`)
      lines.push('')
      for (const c of later) {
        const keyAt = { i: 0 }
        const keys = keyCols.map(k => exprSql(shape.get(k.fact.id), (i) => `c.${keyNames[i]}`, inTarget, keyAt))
        const v = exprSql(shape.get(c.fact.id), (j) => `c.v${j + 1}`, inTarget)
        const cte = `c AS (\n${indent(union(colSelects.get(c.fact.id)))}\n)`
        const u = `SELECT ${[...keys.map((x, i) => `${x} AS x${i + 1}`), `${v} AS v`].join(', ')} FROM c`
        const match = keyCols.map((k, i) => `r.${q(k.name)} = u.x${i + 1}`).join(' AND ')
        lines.push(`-- ${t.name}.${c.name} refers to rows of ${t.name}: set once they are in`)
        if (tsql) {
          lines.push(`WITH ${withHoisted([cte]).join(',\n')}`)
          lines.push(`UPDATE r SET ${q(c.name)} = u.v`, `FROM ${full} AS r JOIN (${u}) AS u ON ${match}${option()};`, '')
        } else if (my) {
          lines.push(`UPDATE ${full} AS r JOIN (WITH ${cte}
${u}) AS u ON ${match}`, `SET r.${q(c.name)} = u.v;`, '')
        } else if (ora) {
          lines.push(`MERGE INTO ${full} r`, `USING (WITH ${cte}\n${u}) u`, `ON (${match})`, `WHEN MATCHED THEN UPDATE SET r.${q(c.name)} = u.v;`, '')
        } else {
          lines.push(`WITH ${cte}`)
          lines.push(`UPDATE ${full} AS r SET ${q(c.name)} = u.v`)
          lines.push(`FROM (${u}) AS u`)
          lines.push(`WHERE ${match};`, '')
        }
      }
      written.push({ name, rules: mine.length, columns: target.length + later.length })
      // Generated keys given values: the database's own numbering moved
      // past them (SQL Server does so by itself; Oracle's is DDL, so after
      // the COMMIT).
      for (const c of target) {
        if (!c.generated) continue
        if (ora) after.push(`ALTER TABLE ${full} MODIFY (${q(c.name)} GENERATED BY DEFAULT AS IDENTITY (START WITH LIMIT VALUE));`)
        else if (!tsql && !my && !lite) lines.push(`SELECT setval(pg_get_serial_sequence(${lit(full)}, ${lit(c.name)}), COALESCE(MAX(${q(c.name)}), 0) + 1, false) FROM ${full};`, '')
      }
    }
    if (cyclic && my) lines.push(...mysqlForeignKeyChecks(lastModel.tables, nameIn, views), 'SET FOREIGN_KEY_CHECKS = 1;', '')
    if (cyclic && tsql) lines.push(...sqlServerConstraints(lastModel.tables, views, true, nameIn), '')
    if (defer) lines.push(...defer[1])
    lines.push(tsql ? 'COMMIT TRANSACTION;' : 'COMMIT;', '')
    if (after.length) lines.push(...after, '')
    if (before.length) lines.splice(startAt, 0, ...before)
    if (empty.length) notes.push(`Nothing earlier in the chain gives rows of ${empty.length === 1 ? '' : 'these tables: '}${empty.join(', ')}${empty.length === 1 ? ', so it is left out' : ''}.`)
    if (!written.length) notes.push('No table of the last schema gets rows.')
    return { sql: lines.join('\n'), tables: written, notes }
  } catch (e) {
    if (e instanceof ComposeError) return { error: e.message }
    throw e
  }
}
