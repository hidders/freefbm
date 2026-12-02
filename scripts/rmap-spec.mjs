// The specification of Generate tables (Rmap) as code: Definition 3 of
// docs/logic/rmap-correctness.tex, written from the definition and not from
// src/relational/rmap.js, together with a reader that puts what rmap.js
// generated into the same abstract form, and the constructions F (S → T) and
// G (T → S) of Section 5. scripts/rmap-property-check.mjs compares them (P6:
// the tables, columns, constraints and rules; P7: F and G against the runs).
//
// The abstract form names no SQL. A table is the type or fact type it is for
// ('E:<typeId>' or 'F:<factId>'), and a column is what it holds:
//   k<j>          item j of the table's key (its key root's natural key, or
//                 for an inheriting subtype of a key root with a surrogate,
//                 k0 holds that surrogate)
//   sur           the surrogate of a key root that has one
//   s<j>          item j of a subtype's supertypes' key (an own identifier)
//   a:<f>:<j>     item j of the far player's key of a binary f absorbed here
//   u:<f>         the boolean column of a unary f absorbed here
//   r<i>:<j>      item j of the key of the player of role i of a fact table
// An item is a leaf of the leaf key, or a surrogate standing for the leaves
// of a part whose key root has one (heldOf in rmap.js, H in Section 7).
//
// What the spec reads of the ORM2 schema is shared with the app: reference
// schemes (schemeOf), the identifying fact types (identifyingFactIds),
// readings of roles, uniqueness and mandatory flags, subtype links.
// CHECKs (C10): each column's value ranges (ranges: meaning → { vt, lists },
// compared as the values their intersection allows) and the CHECKs over the
// roles a row plays (plays: [{ kind, groups }], groups 'a:<f>' or 'u:<f>';
// the code's are read back from their SQL and compared by truth table).
// A fully derived binary is placed as if it were stored, as a view (its fact
// table) or a derived column (absorbed); P6 compares which tables are views
// and which columns derived, and F, G and P7 read populations with the
// derived facts computed (withDerivedPopulations), so that the views' rows
// are F of the derived facts.
// Out of scope (as in the proof): other derived elements, objectified fact types
// in subtype links or as value types, carried constraints. An objectified fact
// type is an entity type (C9) whose id is the fact type's: identified through
// its link fact types, its instances are its facts; with an identifier of its
// own, its instances are that identifier's values (nestedEntityMappings, row
// by row beside its facts), and its table also holds its roles (r<i>:<j>).

import { schemeOf } from '/src/mapping/runMapping.js'
import { findRefMode, findCompositePI, identifyingFactIds } from '/src/utils/refMode.js'
import { generateRelational } from '/src/relational/rmap.js'
import { relationalModel } from '/src/relational/relationalModel.js'
import { tableShape, tableRecords } from '/src/relational/records.js'
import { checkToRange } from '/src/relational/ddlImport.js'
import { intersectRanges } from '/src/utils/valueRanges.js'
import { valueKindOf } from '/src/utils/datatypeValues.js'

// ── The schema as the definitions read it ───────────────────────────────────

function schemaOf(state, S) {
  const objectTypes0 = state.objectTypes.filter(o => o.schemaId === S)
  const facts0 = state.facts.filter(f => f.schemaId === S && !f._implicit)
  // The user's choice per derived element (asView: false): without a view,
  // a fully derived fact type is not in the tables and a semi-derived
  // element is stored whole (its rule a carried constraint); an element
  // whose rule reads a fully derived one without a view has none either.
  const derivedEls = [...objectTypes0, ...facts0].filter(x => (x.derivation === 'derived' || x.derivation === 'semiDerived') && x.derivationRule)
  const no = new Set(derivedEls.filter(x => x.asView === false).map(x => x.id))
  for (let changed = true; changed;) {
    changed = false
    for (const x of derivedEls) {
      if (no.has(x.id)) continue
      const text = JSON.stringify(x.derivationRule)
      // (Or, for a subtype, a supertype without a view: no view of it to
      // restrict.)
      if (derivedEls.some(y => no.has(y.id) && y.derivation === 'derived' && (text.includes(`"${y.id}"`) || state.subtypes.some(l => l.subId === x.id && l.superId === y.id)))) { no.add(x.id); changed = true }
    }
  }
  const plain = (x) => ({ ...x, derivation: 'none', derivationRule: null })
  const objectTypes = objectTypes0.map(o => (!no.has(o.id) ? o : o.derivation === 'semiDerived' ? plain(o) : { ...o, noView: true }))
  const facts = facts0.filter(f => !(no.has(f.id) && f.derivation === 'derived')).map(f => (no.has(f.id) ? plain(f) : f))
  const subtypes = state.subtypes.filter(s => s.schemaId === S || (objectTypes.some(o => o.id === s.subId)))
  const constraints = state.constraints.filter(c => c.schemaId === S)
  const els = { objectTypes, facts, subtypes, constraints }
  const ot = new Map(objectTypes.map(o => [o.id, o]))
  const fact = new Map(facts.map(f => [f.id, f]))
  const ids = identifyingFactIds(facts, objectTypes, constraints)
  const ident = new Set([...ids.entity, ...ids.nested])
  // Objectified fact types: entity types identified through their link fact
  // types (C9); their id is the fact type's.
  const nested = new Map(facts.filter(f => f.objectified && !f._link).map(f => [f.id, f]))
  // Those with an identifier of their own.
  // (And those that inherit a supertype's identifier: their objects are
  // named by it, their roles columns of their own, as with one of their own.)
  const inhNested = new Set([...nested.keys()].filter(id => subtypes.some(l => l.subId === id && l.inheritsPreferredIdentifier !== false)))
  const ownNested = new Set([...nested.values()].filter(f => inhNested.has(f.id) || findRefMode(f, facts, objectTypes) || findCompositePI(f, facts, objectTypes, constraints)).map(f => f.id))
  return { S, els, ot, fact, ident, nested, ownNested, inhNested, objectTypes, facts, subtypes, constraints }
}

// Why the spec does not apply to a schema (null when it does).
export function outOfScope(state, S) {
  const sc = schemaOf(state, S)
  for (const f of sc.nested.values()) {
    if (f.objectifiedKind === 'value') return 'objectified fact types as value types'
    // (Subtypes of one are in scope, and so is one that is a subtype.)
  }
  // Fully derived binaries are in scope (as views, step 2 of the plan for
  // derived elements); other derived elements not yet.
  // Semi-derived binaries too (step 4); one whose rule reads itself only as
  // a fact table (no simple uniqueness constraint: a recursive view).
  // Fully derived unaries of stored entity types too (a boolean column
  // computed by the rule).
  const selfReading = (f) => JSON.stringify(f.derivationRule ?? null).includes(JSON.stringify(f.id))
  const factTable = (f) => !(f.uniqueness ?? []).some(u => (u.roles ?? []).length === 1) && !(f.preferredUniqueness ?? []).some(u => u.length === 1)
  const view = (f) => ((f.derivation === 'derived' || (f.derivation === 'semiDerived' && (!selfReading(f) || factTable(f)))) && (f.roles.length === 2 || (f.derivation === 'derived' && f.roles.length > 2)) && !f.objectified)
    || derivedUnary(sc, f)
  if (sc.facts.some(f => (f.derivation && f.derivation !== 'none' && !view(f)) || (f.derivationRule && !view(f)))) return 'derived elements other than fully and semi-derived binaries and view types'
  // View types (step 3): fully derived subtypes inheriting their identifier
  // from stored supertypes, with no stored unary and no subtypes.
  for (const o of sc.objectTypes) {
    if (!o.derivation || o.derivation === 'none') continue
    const links = sc.subtypes.filter(l => l.subId === o.id)
    if (!viewTypeOf(sc, o.id) && !semiTypeOf(sc, o.id) && !o.noView) return 'derived elements other than fully and semi-derived binaries and view types'
    // A fully derived type without a view (and the types below it, which
    // have none either) is in scope: it has no table.
    if (o.noView) continue
    // Stored subtypes of view types are in scope (tables of their own).
    const storedSub = (id) => !sc.ot.get(id)?.derivation || sc.ot.get(id).derivation === 'none'
    if (sc.subtypes.some(l => l.superId === o.id && !viewTypeOf(sc, l.subId) && !sc.ot.get(l.subId)?.noView && !(viewTypeOf(sc, o.id) && storedSub(l.subId)))) return 'derived subtypes with subtypes'
    if (!links.length && !viewTypeOf(sc, o.id)) return 'derived subtypes with subtypes'
  }
  return null
}

// A fully derived unary placed as a column of its player's table: true
// where its rule holds, false elsewhere.
function derivedUnary(sc, f) {
  const p = f.roles.length === 1 ? f.roles[0].objectTypeId : null
  return f.derivation === 'derived' && !!f.derivationRule && !!p && (sc.ot.get(p)?.kind === 'entity' || sc.nested.has(p)) && sc.ot.get(p)?.derivation !== 'derived'
}

// A semi-derived subtype (step 4) in scope: one inheriting its identifier
// from stored supertypes, independent or not (its table d_base plus the view
// d).
function semiTypeOf(sc, id) {
  const o = sc.ot.get(id)
  if (o?.kind !== 'entity' || o.derivation !== 'semiDerived' || !o.derivationRule) return false
  const links = sc.subtypes.filter(l => l.subId === id)
  if (!links.length || links.some(l => l.inheritsPreferredIdentifier === false || sc.ot.get(l.superId)?.derivation === 'derived')) return false
  return !(findRefMode(o, sc.facts, sc.objectTypes) || findCompositePI(o, sc.facts, sc.objectTypes, sc.constraints))
}

// A view type: a fully derived entity subtype whose supertypes are stored
// and whose identifier is theirs (every link inherits, no identifier of its
// own), and which plays no stored unary.
// View types: candidates by their own conditions, then those with a
// supertype or subtype that is not one dropped, until none is.
const viewTypeCache = new WeakMap()
function viewTypeOf(sc, id) {
  if (!viewTypeCache.has(sc)) {
    const unary = (o) => sc.facts.some(f => f.roles.length === 1 && f.roles[0].objectTypeId === o.id && f.derivation !== 'derived')
    const scheme = (o) => !!(findRefMode(o, sc.facts, sc.objectTypes) || findCompositePI(o, sc.facts, sc.objectTypes, sc.constraints))
    const cands = new Set(sc.objectTypes.filter(o => {
      if (o.kind !== 'entity' || o.derivation !== 'derived' || o.noView || unary(o)) return false
      const links = sc.subtypes.filter(l => l.subId === o.id)
      // A root view type: no supertypes, a reference mode or a composite
      // identifier, its rule over its reference values.
      if (!links.length) return !!o.derivationRule && scheme(o)
      // A view type: it inherits its identifier from each supertype.
      return !links.some(l => l.inheritsPreferredIdentifier === false) && !scheme(o)
    }).map(o => o.id))
    // Its supertypes stored or view types, its derived subtypes view types
    // (a stored subtype below a view has a table of its own, and a derived
    // one without a view is in none).
    for (let changed = true; changed;) {
      changed = false
      for (const x of [...cands]) {
        const bad = sc.subtypes.some(l => (l.subId === x && sc.ot.get(l.superId)?.derivation === 'derived' && !cands.has(l.superId)) || (l.superId === x && sc.ot.get(l.subId)?.derivation === 'derived' && !cands.has(l.subId) && !sc.ot.get(l.subId).noView))
        if (bad) { cands.delete(x); changed = true }
      }
    }
    viewTypeCache.set(sc, cands)
  }
  return viewTypeCache.get(sc).has(id)
}

// ── Definition 3 ────────────────────────────────────────────────────────────

// A derived element whose view can't list what it ranges over (noView below)
// is read as one the user asked not to write as a view: a fully derived one
// is not in the tables, a semi-derived one is stored whole.
export function specRmap(state, S, opts = {}) {
  let st = state, sp
  for (let round = 0; round < 5; round++) {
    sp = specOnce(st, S, opts)
    if (!sp.noView.size) return sp
    st = { ...st, facts: st.facts.map(f => (sp.noView.has(f.id) ? { ...f, asView: false } : f)) }
  }
  return sp
}

function specOnce(state, S, { surrogates = 'never', overrides = {} } = {}) {
  const sc = schemaOf(state, S)
  const { ot, fact, ident, facts, subtypes, nested, ownNested, inhNested } = sc
  const isValue = (id) => ot.get(id)?.kind === 'value'
  const isEntity = (id) => ot.get(id)?.kind === 'entity' || nested.has(id)
  const supersOf = (id) => subtypes.filter(s => s.subId === id).map(s => s.superId)
  const subsOf = (id) => subtypes.filter(s => s.superId === id).map(s => s.subId)
  const viewTypes = new Set(sc.objectTypes.filter(o => viewTypeOf(sc, o.id)).map(o => o.id))
  // The stored tables holding a view type's members: its supertypes'.
  const storedSupers = (id) => (viewTypes.has(id) ? supersOf(id).flatMap(storedSupers) : [id])

  // Key roots: a type with an identifier of its own is its own key root; a
  // subtype that inherits takes the key root of the link it inherits through.
  const hasOwn = (id) => !!(findRefMode(ot.get(id), sc.facts, sc.objectTypes) || findCompositePI(ot.get(id), sc.facts, sc.objectTypes, sc.constraints))
  const krMemo = new Map()
  const kr = (id) => {
    if (isValue(id)) return id
    if (krMemo.has(id)) return krMemo.get(id)
    krMemo.set(id, null)
    let r = hasOwn(id) || (nested.has(id) && !inhNested.has(id)) ? id : null
    if (!r) {
      const link = subtypes.find(s => s.subId === id && s.inheritsPreferredIdentifier !== false && isEntity(s.superId))
      r = link ? kr(link.superId) : null
    }
    krMemo.set(id, r)
    return r
  }
  // The parts of a key root's own identifier: [{ factId, entityRi, ri, player }].
  const partsOf = (X) => {
    const nf = !ownNested.has(X) && nested.get(X)
    if (nf) return nf.roles.map((r, i) => ({ factId: `${X}_il_${i}`, entityRi: 0, ri: 1, player: r.objectTypeId }))
    const sch = schemeOf(X, sc.els)
    if (sch?.kind === 'refMode') return [{ factId: sch.rm.factId, entityRi: 1 - sch.rm.vtRoleIndex, ri: sch.rm.vtRoleIndex, player: sch.rm.vtId }]
    if (sch?.kind === 'composite') return sch.parts.map(p => ({ factId: p.factId, entityRi: p.entityRoleIndex, ri: p.roleIndex, player: fact.get(p.factId)?.roles[p.roleIndex]?.objectTypeId }))
    return null
  }
  // Leaf keys: the identification paths of the leaves (Definition 1).
  const leafMemo = new Map()
  const leaves = (T) => {
    if (leafMemo.has(T)) return leafMemo.get(T)
    let out
    if (isValue(T)) out = ['']
    else {
      const X = kr(T), ps = X && partsOf(X)
      out = ps ? ps.flatMap(p => leaves(p.player).map(l => `/${p.factId}.${p.ri}${l}`)) : null
    }
    leafMemo.set(T, out)
    return out
  }
  const n = (T) => leaves(T)?.length ?? 0

  // ── Absorption (C2–C4) ──
  const simpleUc = (f, i) => (f.uniqueness ?? []).some(u => (u.roles ?? []).length === 1 && u.roles[0] === i)
    || (f.preferredUniqueness ?? []).some(u => u.length === 1 && u[0] === i)
  const absorbed = new Map()   // E → [{ f, own, other }]
  const FT = []
  const stored = facts.filter(f => !ident.has(f.id) && !f.objectified && !f._link && f.derivation !== 'derived')
  // A fully derived binary is placed where it would be if it were stored,
  // as a view: its fact table a view, or its column a derived column.
  const placed = facts.filter(f => !ident.has(f.id) && !f.objectified && !f._link && (f.derivation !== 'derived' || f.roles.length >= 2 || derivedUnary(sc, f)))
  // (A derived binary whose rule has a reflexive closure TC* over an entity
  // type without a table has no view: the view can't list its instances;
  // nor does one whose closure's step holds a negation and has such an end.
  // specRmap then reads it as one without a view.)
  const noView = new Set()
  const isView = (f) => f.derivation === 'derived' && !noView.has(f.id)
  const isSemi = (f) => f.derivation === 'semiDerived'
  for (const f of placed) {
    const players = f.roles.map(r => r.objectTypeId)
    if (players.some(p => !leaves(p))) throw new Error(`not well-formed: a player of ${f.id} has no leaf key`)
    let to = null
    if (f.roles.length === 1) to = { own: 0, other: null }
    else if (f.roles.length === 2) {
      // (A derived fact type is not absorbed into a view type.)
      // (Nor into a derived type without a view: it has no table.)
      const cands = [0, 1].filter(i => simpleUc(f, i) && isEntity(players[i]) && !(ot.get(players[i])?.derivation === 'derived' && !viewTypes.has(players[i])) && !((isView(f) || isSemi(f)) && viewTypes.has(players[i])))
      if (cands.length === 2) to = { own: f.roles[1].mandatory && !f.roles[0].mandatory ? 1 : 0 }
      else if (cands.length === 1) to = { own: cands[0] }
      if (to && f.roles.length === 2) to.other = 1 - to.own
    }
    if (to) { const E = players[to.own]; if (!absorbed.has(E)) absorbed.set(E, []); absorbed.get(E).push({ f, ...to, derived: isView(f), semi: isSemi(f) }) }
    else FT.push(f)
  }

  // ── Tables (C1, C6, C7) ──
  const playsIn = new Set()
  for (const f of FT) for (const r of f.roles) playsIn.add(r.objectTypeId)
  for (const list of absorbed.values()) for (const a of list) for (const r of a.f.roles) playsIn.add(r.objectTypeId)
  const keyRoots = [...sc.objectTypes.filter(o => o.kind === 'entity').map(o => o.id), ...nested.keys()].filter(id => kr(id) === id)
  for (const X of keyRoots) for (const p of partsOf(X) ?? []) playsIn.add(p.player)
  // (The roles of an objectified fact type with an identifier of its own are
  // columns of its table.)
  for (const X of ownNested) for (const r of nested.get(X).roles) playsIn.add(r.objectTypeId)
  // The supertypes that may have a table, looking through fully derived
  // types without a view (a stored subtype of one refers to that type's
  // own supertypes; its membership is a carried constraint).
  const noTable = (id) => ot.get(id)?.derivation === 'derived' && !viewTypes.has(id)
  const tableSupersOf = (id, seen = new Set()) => supersOf(id).flatMap(s => (!noTable(s) ? [s] : seen.has(s) ? [] : (seen.add(s), tableSupersOf(s, seen))))
  // An objectified fact type always has a table: its rows are its facts.
  const Tab = new Set(nested.keys())
  for (const o of sc.objectTypes) {
    if (o.kind !== 'entity' || !leaves(o.id)) continue
    if (o.derivation === 'derived' && !viewTypes.has(o.id)) continue
    if (absorbed.has(o.id) || o.isIndependent || viewTypes.has(o.id) || supersOf(o.id).length || subsOf(o.id).length || !playsIn.has(o.id)) Tab.add(o.id)
  }
  for (let changed = true; changed;) {
    changed = false
    for (const id of [...Tab]) for (const s of tableSupersOf(id)) if (!Tab.has(s)) { Tab.add(s); changed = true }
  }
  // Whether a variable occurs in a fact atom of a stored fact type outside
  // the closures of a rule.
  const boundOutside = (body, v) => {
    let found = false
    const w = (n) => {
      if (found || !n || typeof n !== 'object') return
      if (Array.isArray(n)) { n.forEach(w); return }
      if (n.t === 'tc') return
      if (n.t === 'fact' && (n.args ?? []).includes(v) && fact.get(n.factId) && fact.get(n.factId).derivation !== 'derived') { found = true; return }
      Object.values(n).forEach(w)
    }
    w(body)
    return found
  }
  // Whether a view can list the instances of an entity type without a table
  // for a TC* end: they play stored roles besides their identification (the
  // type is not independent), each with a rule of its own (not in another
  // type's identifier, unless that type has a table); through a mandatory
  // one, the only one, or a union of them (in the part of the rule that
  // holds the closure: the top, a negation or an aggregate).
  const instancesListed = (E) => {
    const X = kr(E), own = new Set(X === E ? (partsOf(E) ?? []).map(p => `${p.factId}#${p.entityRi}`) : [])
    const roles = []
    for (const g of sc.facts) if (!g._link && g.derivation !== 'derived') g.roles.forEach((r, i) => { if (r.objectTypeId === E && !own.has(`${g.id}#${i}`)) roles.push({ g, r }) })
    // (A role in another type's identifier: that type's rows, when it has a table.)
    if (!roles.length || roles.some(x => ident.has(x.g.id) && !(x.g.roles.length === 2 && Tab.has(x.g.roles.find(r => r !== x.r)?.objectTypeId)))) return false
    return true
  }
  for (const f of placed) {
    if (f.derivation !== 'derived') continue
    const types = new Map(f.roles.map(r => [`role:${r.id}`, r.objectTypeId]))
    for (const v of f.derivationRule?.extraVars ?? []) types.set(v.id, v.typeId)
    const walk = (n, deep = false) => {
      if (!n || typeof n !== 'object') return
      if (Array.isArray(n)) { n.forEach(x => walk(x, deep)); return }
      if (n.t === 'exists' && n.v) types.set(n.v.id, n.v.typeId)
      if (n.t === 'agg') for (const v of n.vars ?? []) types.set(v.id, v.typeId)
      // (Nor one over such a type whose step holds a negation: its end
      // would be bound by a copy of the step, a negation outside the closure;
      // a TC* end is bound by the roles its instances play instead.)
      const stepNeg = n.t === 'tc' && JSON.stringify(n.body ?? null).includes('"t":"not"')
      if (n.t === 'tc' && !n.star && stepNeg && (n.args ?? []).some(a => isEntity(types.get(a)) && !Tab.has(types.get(a)))) noView.add(f.id)
      // (A TC* end over such a type needs its instances: a view lists them
      // when the rule binds the end in a fact atom outside the closure, else
      // through the roles its instances play, instancesListed; else no view.)
      if (n.t === 'tc' && n.star && (n.args ?? []).some(a => isEntity(types.get(a)) && !Tab.has(types.get(a)) && !boundOutside(f.derivationRule?.body, a) && !instancesListed(types.get(a)))) noView.add(f.id)
      // (Nor one over a type with a composite identifier and no table: the
      // view's closure ranges over the rows of the type's table.)
      if (n.t === 'tc' && (n.vars ?? []).some(v => isEntity(v.typeId) && (leaves(v.typeId)?.length ?? 1) > 1 && !Tab.has(v.typeId))) noView.add(f.id)
      Object.values(n).forEach(x => walk(x, deep || n.t === 'not' || n.t === 'agg'))
    }
    walk(f.derivationRule?.body)
    walk(f.derivationRule?.terms)
  }

  // ── Surrogates (C12) and held keys ──
  const Sur = new Set()
  for (const X of Tab) if (kr(X) === X && !nested.has(X) && !viewTypes.has(X)) {
    const want = overrides[X] ?? (surrogates === 'always' || (surrogates === 'composite' && n(X) > 1))
    if (want) Sur.add(X)
  }
  // N(X): the items of a key root's own key; H(Q): the items holding Q's key.
  const N = (X) => {
    if (isValue(X)) return [{ from: 0, to: 1, sur: null }]
    const out = []
    let from = 0
    for (const p of partsOf(X)) {
      const k = n(p.player)
      for (const it of H(p.player)) out.push({ from: from + it.from, to: from + it.to, sur: it.sur })
      from += k
    }
    return out
  }
  const H = (Q) => {
    if (isValue(Q)) return [{ from: 0, to: 1, sur: null }]
    const X = kr(Q)
    return Sur.has(X) ? [{ from: 0, to: n(Q), sur: X }] : N(X)
  }
  // sr(D): the key root all direct supertypes' tables hold, most specific first.
  const holds = (B) => (ownKey(B) ? [kr(B), sr(B)] : [kr(B)])
  const ownKey = (D) => supersOf(D).length > 0 && kr(D) === D
  const srMemo = new Map()
  function sr(D) {
    if (srMemo.has(D)) return srMemo.get(D)
    srMemo.set(D, null)
    const lists = tableSupersOf(D).filter(s => Tab.has(s)).map(holds)
    const r = lists.length ? lists[0].find(k => lists.every(l => l.includes(k))) ?? null : null
    if (!r) throw new Error(`not well-formed: the supertypes of ${D} hold no common key`)
    srMemo.set(D, r)
    return r
  }

  // ── The tables of T ──
  const tables = new Map()
  const tid = (Q) => `E:${Q}`
  // The primary key columns of Q's table, which a reference to Q points at.
  const pkOf = (Q) => {
    const X = kr(Q)
    if (Sur.has(X)) return X === Q ? ['sur'] : ['k0']
    return N(X).map((_, j) => `k${j}`)
  }
  const colsOfItems = (prefix, items, of, role = null) => items.map((it, j) => ({ m: `${prefix}${j}`, item: it, of, role }))
  // Ref(Q, c): foreign keys from columns c (with their items, holding λ_Q).
  const refs = (Q, cols) => {
    if (isValue(Q)) return []
    // A reference to a view type: to the view (an assertion) and to the
    // stored tables holding its members.
    if (Tab.has(Q)) return [Q, ...(viewTypes.has(Q) ? storedSupers(Q) : [])].map(P => ({ from: cols.map(c => c.m), to: tid(P), toCols: pkOf(P) }))
    // A reference to a fully derived type without a table that inherits its
    // identifier: to its nearest supertypes with a table.
    // (A view type among them brings its stored supertypes, as a reference
    // to it does.)
    if (noTable(Q) && !hasOwn(Q)) { const to = [...new Set(tableSupersOf(Q).filter(P => Tab.has(P)).flatMap(P => [P, ...(viewTypes.has(P) ? storedSupers(P) : [])]))]; if (to.length) return to.map(P => ({ from: cols.map(c => c.m), to: tid(P), toCols: pkOf(P) })) }
    const out = []
    let from = 0
    const its = cols.map(c => c.item)
    for (const p of partsOf(kr(Q))) {
      const k = n(p.player)
      const sub = cols.filter((c, i) => its[i].from >= from && its[i].from < from + k)
        .map(c => ({ ...c, item: { ...c.item, from: c.item.from - from, to: c.item.to - from } }))
      out.push(...refs(p.player, sub))
      from += k
    }
    return out
  }
  // The foreign key of a subtype link D ⊑ B, from D's columns holding key
  // root R to the columns of B's table holding R. A link B's table holds no
  // such columns for is one the other links imply (B is a supertype of
  // another direct supertype of D) and gets none.
  const ancestors = (id, out = new Set()) => { for (const s of supersOf(id)) if (!out.has(s)) { out.add(s); ancestors(s, out) } return out }
  let curT = null
  const superFk = (D, B, R, from) => {
    if (!Tab.has(B)) return
    if (R === kr(B)) {
      // To a view type (a stored subtype of one): to the view (its
      // membership, an assertion) and to the stored tables holding its members.
      for (const P of [B, ...(viewTypes.has(B) ? storedSupers(B) : [])])
        if (!curT.fks.some(k => k.to === tid(P) && k.from.join() === from.join())) curT.fks.push({ from, to: tid(P), toCols: pkOf(P) })
    }
    else if (ownKey(B) && sr(B) === R) curT.fks.push({ from, to: tid(B), toCols: H(R).map((_, j) => `s${j}`) })
    else if (!supersOf(D).some(o => o !== B && ancestors(o).has(B))) throw new Error(`not well-formed: ${B}'s table holds no key of ${D}`)
  }
  for (const E of Tab) {
    const t = { id: tid(E), cols: [], pk: [], uniques: [], notNull: new Set(), fks: [], allOrNone: [], ranges: new Map(), plays: [], view: false, semi: semiTypeOf(sc, E), derivedCols: new Set(), semiCols: new Set() }
    curT = t
    const X = kr(E)
    const add = (cs, nn) => { for (const c of cs) { t.cols.push(c); if (nn) t.notNull.add(c.m) } return cs }
    // C9, with an identifier of its own or one it inherits: its roles are
    // columns of their own, NOT NULL, referring to their players, and its
    // uniqueness constraints UNIQUE over them (all of them when it has none).
    const roleColumns = (nf) => {
      const roleCols = nf.roles.map((r, i) => {
        const cs = add(colsOfItems(`r${i}:`, H(r.objectTypeId), r.objectTypeId, `${E}:${i}`), true)
        t.fks.push(...refs(r.objectTypeId, cs))
        return cs
      })
      const ucs = [...(nf.preferredUniqueness ?? []), ...(nf.uniqueness ?? []).map(u => u.roles ?? [])].filter(u => u.length)
      const same = (a, b) => a.length === b.length && a.every(c => b.includes(c))
      for (const u of ucs.length ? ucs : [nf.roles.map((_, i) => i)]) {
        const cols = [...new Set(u)].flatMap(i => roleCols[i].map(c => c.m))
        if (![t.pk, ...t.uniques].some(k => same(k, cols))) t.uniques.push(cols)
      }
    }
    if (X === E) {
      // A key root (C1, C8): its natural key, or its surrogate and the
      // natural key UNIQUE.
      if (Sur.has(E)) { add([{ m: 'sur', item: { sur: E } }], true); t.pk = ['sur'] }
      const nat = add(colsOfItems('k', N(E), E), true)
      if (Sur.has(E)) t.uniques.push(nat.map(c => c.m)); else t.pk = nat.map(c => c.m)
      if (viewTypes.has(E)) t.view = true
      const nf = nested.get(E)
      if (nf && ownNested.has(E)) {
        roleColumns(nf)
      } else if (nf) {
        // C9: keyed by its shortest uniqueness constraint (its identifier
        // first), the whole key UNIQUE, the others UNIQUE.
        const ranges = []
        let from = 0
        for (const p of partsOf(E)) { const k = H(p.player).length; ranges.push([from, from + k]); from += k }
        const colsOf = (u) => [...new Set(u)].sort((a, b) => a - b).flatMap(i => nat.slice(...ranges[i]).map(c => c.m))
        const ucs = [...(nf.objectifiedIdentifier ? [nf.objectifiedIdentifier] : []), ...(nf.preferredUniqueness ?? []), ...(nf.uniqueness ?? []).map(u => u.roles ?? [])].filter(u => u.length)
        const uc = [...ucs].sort((a, b) => a.length - b.length)[0]
        if (uc && uc.length < nf.roles.length) { t.pk = colsOf(uc); t.uniques.push(nat.map(c => c.m)) }
        const same = (a, b) => a.length === b.length && a.every(c => b.includes(c))
        for (const u of (nf.uniqueness ?? []).map(x => x.roles ?? [])) {
          if (!u.length || u.length >= nf.roles.length) continue
          const cols = colsOf(u)
          if (![t.pk, ...t.uniques].some(k => same(k, cols))) t.uniques.push(cols)
        }
      }
      // Part foreign keys.
      let from = 0
      for (const p of partsOf(E)) {
        const k = n(p.player)
        const sub = nat.filter(c => c.item.from >= from && c.item.from < from + k).map(c => ({ ...c, item: { ...c.item, from: c.item.from - from, to: c.item.to - from } }))
        t.fks.push(...refs(p.player, sub))
        from += k
      }
      if (ownKey(E)) {
        // Its supertypes' key: NOT NULL, UNIQUE, a foreign key to each supertype.
        const R = sr(E)
        const sup = add(colsOfItems('s', H(R), R), true)
        t.uniques.push(sup.map(c => c.m))
        for (const B of tableSupersOf(E)) superFk(E, B, R, sup.map(c => c.m))
      }
    } else {
      // An inheriting subtype (C7): its key root's key.
      const key = add(colsOfItems('k', H(E), E), true)
      t.pk = key.map(c => c.m)
      // A view type's table is a view of its members: no foreign keys.
      if (viewTypes.has(E)) t.view = true
      else for (const B of tableSupersOf(E)) superFk(E, B, X, t.pk)
      // (Below a key root without a table and no supertype with one, it is
      // keyed by that root's key, whose parts' tables it refers to.)
      if (!viewTypes.has(E) && !tableSupersOf(E).length) {
        let from = 0
        for (const p of partsOf(X)) {
          const k = n(p.player)
          const sub = key.filter(c => c.item.from >= from && c.item.from < from + k).map(c => ({ ...c, item: { ...c.item, from: c.item.from - from, to: c.item.to - from } }))
          t.fks.push(...refs(p.player, sub))
          from += k
        }
      }
      if (ownNested.has(E)) roleColumns(nested.get(E))
    }
    // A view type's stored fact types: in B:<type>, keyed like it, with
    // foreign keys to its stored supertypes' tables and to the view (its
    // membership), and a row only for a member that plays one of them.
    let base = null
    if (viewTypes.has(E) && (absorbed.get(E) ?? []).length) {
      base = { id: `B:${E}`, cols: [], pk: [], uniques: [], notNull: new Set(), fks: [], allOrNone: [], ranges: new Map(), plays: [], view: false, semi: false, derivedCols: new Set(), semiCols: new Set() }
      const key = colsOfItems('k', H(E), E)
      for (const c of key) { base.cols.push(c); base.notNull.add(c.m) }
      base.pk = key.map(c => c.m)
      for (const P of [...storedSupers(E), E]) base.fks.push({ from: base.pk, to: tid(P), toCols: pkOf(P) })
      base.plays.push({ kind: 'inclusiveOr', groups: absorbed.get(E).map(a => `a:${a.f.id}`) })
      tables.set(base.id, base)
      // A mandatory role in the stored part: each member has a row there.
      if (absorbed.get(E).some(a => !a.derived && a.f.roles[a.own].mandatory)) curT.fks.push({ from: curT.pk, to: base.id, toCols: base.pk })
    }
    for (const a of absorbed.get(E) ?? []) {
      const t = base ?? curT
      const add = (cs, nn) => { for (const c of cs) { t.cols.push(c); if (nn) t.notNull.add(c.m) } return cs }
      const f = a.f
      if (a.other == null) { add([{ m: `u:${f.id}`, item: null }], true); if (a.derived) t.derivedCols.add(`u:${f.id}`); continue }
      const F = f.roles[a.other].objectTypeId
      const cs = add(colsOfItems(`a:${f.id}:`, H(F), F, `${f.id}:${a.other}`), !!f.roles[a.own].mandatory)
      if (a.derived) for (const c of cs) t.derivedCols.add(c.m)
      if (a.semi) for (const c of cs) t.semiCols.add(c.m)
      if (simpleUc(f, a.other)) t.uniques.push(cs.map(c => c.m))
      t.fks.push(...refs(F, cs))
      if (cs.length > 1 && !f.roles[a.own].mandatory && !a.derived) t.allOrNone.push(cs.map(c => c.m))
    }
    tables.set(t.id, t)
  }
  for (const f of FT) {
    const t = { id: `F:${f.id}`, cols: [], pk: [], uniques: [], notNull: new Set(), fks: [], allOrNone: [], ranges: new Map(), plays: [], view: isView(f), semi: isSemi(f), derivedCols: new Set(), semiCols: new Set() }
    const roleCols = f.roles.map((r, i) => {
      const cs = colsOfItems(`r${i}:`, H(r.objectTypeId), r.objectTypeId, `${f.id}:${i}`)
      for (const c of cs) { t.cols.push(c); t.notNull.add(c.m) }
      t.fks.push(...refs(r.objectTypeId, cs))
      return cs
    })
    const ucs = [...(f.preferredUniqueness ?? []), ...(f.uniqueness ?? []).map(u => u.roles ?? [])].filter(u => u.length)
    for (const u of ucs) {
      const k = [...new Set(u)].flatMap(i => roleCols[i].map(c => c.m))
      if (!t.pk.length) t.pk = k; else t.uniques.push(k)
    }
    if (!t.pk.length) t.pk = t.cols.map(c => c.m)
    tables.set(t.id, t)
  }
  // A mandatory role of a view type D outside its stored part: a foreign key
  // from D's view to the columns holding the role (every member is there).
  for (const f of placed) {
    if (isView(f)) continue
    f.roles.forEach((r, i) => {
      const D = r.objectTypeId
      if (!viewTypes.has(D) || !r.mandatory) return
      let at = null, prefix = null
      const a = [...absorbed].flatMap(([E, list]) => list.map(x => ({ E, ...x }))).find(x => x.f.id === f.id)
      if (a) { if (a.own === i) return; at = viewTypes.has(a.E) && tables.has(`B:${a.E}`) ? `B:${a.E}` : tid(a.E); prefix = `a:${f.id}:` }
      else { at = `F:${f.id}`; prefix = `r${i}:` }
      const t = tables.get(at), d = tables.get(tid(D))
      if (!t || !d) return
      d.fks.push({ from: d.pk, to: at, toCols: t.cols.filter(c => c.m.startsWith(prefix)).map(c => c.m) })
    })
  }

  // ── CHECKs (C10) ──
  // Value ranges: a column holding a leaf of value type V (not a surrogate)
  // takes V's range and the range of the role the leaf plays at the end of
  // its identification path; a column holding the value-type player of a
  // role directly also that role's. A role of a link fact type of an
  // objectified fact type f is f's role. Each column's ranges as a list of
  // range lists (their intersection is what it takes).
  const roleRange = (rk) => {
    const [fid, ri] = [rk.slice(0, rk.lastIndexOf(':')), Number(rk.slice(rk.lastIndexOf(':') + 1))]
    const il = /^(.*)_il_(\d+)$/.exec(fid)
    const r = il ? (Number(ri) === 1 ? nested.get(il[1])?.roles[Number(il[2])] : null) : fact.get(fid)?.roles[ri]
    return r?.valueRange?.length ? r.valueRange : null
  }
  const rangesOfCol = (c) => {
    if (!c.item || c.item.sur) return []
    const path = leaves(c.of)[c.item.from]
    const seg = path.slice(path.lastIndexOf('/') + 1)
    const vt = path ? fact.get(seg.slice(0, seg.lastIndexOf('.')))?.roles[Number(seg.slice(seg.lastIndexOf('.') + 1))]?.objectTypeId
      ?? (() => { const il = /^(.*)_il_(\d+)$/.exec(seg.slice(0, seg.lastIndexOf('.'))); return il && nested.get(il[1])?.roles[Number(il[2])]?.objectTypeId })()
      : c.of
    const out = []
    if (ot.get(vt)?.valueRange?.length) out.push(ot.get(vt).valueRange)
    if (path) { const rr = roleRange(`${seg.slice(0, seg.lastIndexOf('.'))}:${seg.slice(seg.lastIndexOf('.') + 1)}`); if (rr) out.push(rr) }
    if (c.role && isValue(c.of)) { const rr = roleRange(c.role); if (rr) out.push(rr) }
    return out.length ? [{ vt, lists: out }] : []
  }
  for (const t of tables.values()) for (const c of t.cols) for (const x of rangesOfCol(c)) t.ranges.set(c.m, x)
  // Constraints over roles that all are the own roles of fact types absorbed
  // into one table: a CHECK over whether each row plays them.
  for (const c of sc.constraints) {
    const kind = c.constraintType === 'inclusiveOr' && c.exclusive ? 'exclusiveOr' : c.constraintType
    if (!['inclusiveOr', 'exclusiveOr', 'exclusion', 'equality', 'subset'].includes(kind) || c.deontic || c.frequency || (c.subtypeIds ?? []).length) continue
    const seqs = c.sequences ?? []
    if (seqs.length < 2 || seqs.some(q => q.length !== 1 || q[0]?.kind !== 'role') || (kind === 'subset' && seqs.length !== 2)) continue
    let E = null
    const groups = []
    for (const [m] of seqs) {
      const at = [...absorbed].find(([, list]) => list.some(a => a.f.id === m.factId && a.own === m.roleIndex))
      if (!at || (E && at[0] !== E)) { E = null; break }
      E = at[0]
      const a = at[1].find(x => x.f.id === m.factId)
      // (Not over a derived column: a view takes no CHECK.)
      // (Nor over a semi-derived one: its rows are stored or derived.)
      if (a.derived || a.semi) { E = null; break }
      groups.push(a.other == null ? `u:${a.f.id}` : `a:${a.f.id}`)
    }
    if (E) tables.get(viewTypes.has(E) ? `B:${E}` : tid(E)).plays.push({ kind, groups })
  }

  // ── The rules of M, as signatures ──
  // A rule's signature: its main atom, and its row atom with each column's
  // argument written as the identification path of the frontier value it
  // holds (anchor, then the identifying fact types and roles walked), a
  // constant, or a join through the row of a key root with a surrogate.
  // An item's argument: the frontier value at its leaf's path, or a join
  // through the row of the key root with the surrogate (one path per leaf).
  const itemArg = (it, paths) => (it.sur ? join(it.sur, paths.slice(it.from, it.to)) : `fv:${paths[it.from]}`)
  const join = (X, paths) => `J(${tid(X)}|sur)[${N(X).map((it, j) => `k${j}=${itemArg(it, paths)}`).sort().join(',')}]`
  const pathsOf = (Q, anchor) => leaves(Q).map(l => anchor + l)
  // The arguments of the columns holding λ_Q of the object at anchor.
  const argsFor = (prefix, Q, anchor) => H(Q).map((it, j) => [`${prefix}${j}`, itemArg(it, pathsOf(Q, anchor))])
  const row = (table, args) => `${table}[${args.map(([m, a]) => `${m}=${a}`).sort().join(',')}]`
  const keyArgs = (E, anchor) => (kr(E) === E ? N(E).map((it, j) => [`k${j}`, itemArg(it, pathsOf(E, anchor))]) : argsFor('k', E, anchor))
  const rules = []
  for (const E of Tab) {
    const nf = nested.get(E)
    // (A subtype that does not inherit: the supertypes' key of x too.)
    const supArgs = ownKey(E) ? argsFor('s', sr(E), 'x') : []
    if (nf && ownNested.has(E)) {
      // R_D: the fact, its object named by its own key and its players by theirs.
      rules.push(`fact:${E} ⟺ ${row(tid(E), [...keyArgs(E, 'x'), ...supArgs, ...nf.roles.flatMap((r, i) => argsFor(`r${i}:`, r.objectTypeId, `r${i}`))])}`)
    } else if (nf) {
      // R_D: the fact, its players named by their keys.
      const args = []
      partsOf(E).forEach((p, i) => H(p.player).forEach(it => args.push(itemArg(it, pathsOf(p.player, `r${i}`)))))
      rules.push(`fact:${E} ⟺ ${row(tid(E), [...args.map((a, j) => [`k${j}`, a]), ...supArgs])}`)
    }
    const main = tableSupersOf(E).length ? `type:${E}` : 'none'
    const args = keyArgs(E, 'x')
    if (ownKey(E)) {
      // The supertypes' key of x: its leaves through R's identifier.
      args.push(...argsFor('s', sr(E), 'x'))
    }
    if (!nf) rules.push(`${main} ⟺ ${row(tid(E), args)}`)
    const at = viewTypes.has(E) ? `B:${E}` : tid(E)
    for (const a of absorbed.get(E) ?? []) {
      const f = a.f
      if (a.other == null) {
        rules.push(`fact:${f.id} ⟺ ${row(tid(E), [...keyArgs(E, 'r0'), [`u:${f.id}`, 'c:true']])}`)
        rules.push(`not:${f.id} ⟺ ${row(tid(E), [...keyArgs(E, 'x'), [`u:${f.id}`, 'c:false']])}`)
        continue
      }
      const F = f.roles[a.other].objectTypeId
      rules.push(`fact:${f.id} ⟺ ${row(at, [...keyArgs(E, `r${a.own}`), ...argsFor(`a:${f.id}:`, F, `r${a.other}`)])}`)
    }
  }
  for (const f of FT) rules.push(`fact:${f.id} ⟺ ${row(`F:${f.id}`, f.roles.flatMap((r, i) => argsFor(`r${i}:`, r.objectTypeId, `r${i}`)))}`)

  return { S, tables, rules, Tab, Sur, viewTypes, kr, ancestors, supersOf, nested, ownNested, inhNested, sr: (D) => (ownKey(D) ? sr(D) : null), leaves, N, H, absorbed, FT, partsOf, ownKey, subtypes, isValue, isEntity, objectTypes: sc.objectTypes, stored, placed, noView }
}

// ── What rmap.js generated, in the same form ────────────────────────────────

export function codeRmap(state, S, T, mapping, { surrogates = 'never', overrides = {} } = {}) {
  // (The plan Generate tables ends with: derived elements whose rules it
  // could not write as views are planned again as ones without a view.)
  const plan = generateRelational(state, S, { surrogates, overrides }).plan
  // Column names of the plan → meanings.
  const meaning = new Map()   // `${table}\u0000${col}` → { tid, m }
  const tableId = new Map()   // table name → tid
  for (const t of plan.tables) {
    const id = t.kind === 'fact' ? `F:${t.factId}` : t.baseOf ? `B:${t.baseOf}` : `E:${t.typeId}`
    tableId.set(t.name, id)
    const put = (c, m) => meaning.set(`${t.name}\u0000${c.name}`, { tid: id, m })
    if (t.kind === 'fact') { t.roleCols.forEach((cs, i) => cs.forEach((c, j) => put(c, `r${i}:${j}`))); continue }
    const e = plan.entities.get(t.typeId)
    if (t.baseOf) {
      e.baseKeyCols.forEach((c, j) => put(c, `k${j}`))
      for (const p of t.parts) p.cols.forEach((c, j) => put(c, `a:${p.fact.id}:${j}`))
      continue
    }
    if (e.keyRoot === e.typeId && e.surrogate) put({ name: e.surrogate.name }, 'sur')
    ;(e.naturalCols ?? []).forEach((c, j) => put(c, `k${j}`))
    ;(e.keyCols ?? []).forEach((c, j) => put(c, `k${j}`))
    ;(e.superCols ?? []).forEach((c, j) => put(c, `s${j}`))
    ;(e.roleCols ?? []).forEach((cs, i) => cs.forEach((c, j) => put(c, `r${i}:${j}`)))
    for (const p of t.parts) p.cols.forEach((c, j) => put(c, p.other == null ? `u:${p.fact.id}` : `a:${p.fact.id}:${j}`))
  }
  const model = relationalModel(state, T)
  const carried = new Set(state.constraints.filter(c => c.schemaId === T && c.carriedFrom).map(c => c.id))
  const problems = []
  const mOf = (table, col) => {
    const x = meaning.get(`${table}\u0000${col}`)
    if (!x) problems.push(`column ${table}.${col} has no meaning in the plan`)
    return x?.m ?? `?${col}`
  }
  const tables = new Map()
  const colMeaning = new Map()   // column fact id → { tid, m }
  for (const t of model.tables) {
    const id = tableId.get(t.name)
    if (!id) { problems.push(`table ${t.name} is not in the plan`); continue }
    const ent = state.objectTypes.find(o => o.id === t.id)
    const out = { id, cols: [], pk: [], uniques: [], notNull: new Set(), fks: [], allOrNone: [], ranges: new Map(), playTexts: [], view: ent?.derivation === 'derived' && !id.startsWith('B:'), semi: ent?.derivation === 'semiDerived', derivedCols: new Set(), semiCols: new Set() }
    for (const c of t.columns) {
      const m = mOf(t.name, c.name)
      out.cols.push({ m })
      if (c.fact.derivation === 'derived' && !out.view) out.derivedCols.add(m)
      if (c.fact.derivation === 'semiDerived' && !out.semi) out.semiCols.add(m)
      colMeaning.set(c.fact.id, { tid: id, m })
      if (c.notNull) out.notNull.add(m)
      // Value ranges: the column role's (the import intersects its CHECKs
      // there) and its value type's.
      const lists = [c.fact.roles[c.v]?.valueRange, c.vt?.valueRange].filter(x => x?.length)
      if (lists.length) out.ranges.set(m, { vt: c.vt?.id, lists, kind: valueKindOf(c.vt?.datatypeAssignment) })
    }
    out.pk = (t.pk ?? []).map(c => mOf(t.name, c.name))
    t.uniques.forEach((u, i) => { if (!carried.has(t.uniqueSources[i]?.constraintId)) out.uniques.push(u.map(c => mOf(t.name, c.name))) })
    for (const fk of t.fks) {
      if (carried.has(fk.constraintId)) continue
      out.fks.push({ from: fk.from.map(c => mOf(t.name, c.name)), to: tableId.get(fk.toTable.name), toCols: fk.to.map(c => mOf(fk.toTable.name, c.name)) })
    }
    for (const ch of t.checks) {
      if (carried.has(ch.constraintId)) continue
      const cols = allOrNoneColumns(ch.text)
      if (cols) { out.allOrNone.push(cols.map(c => mOf(t.name, c))); continue }
      // A range the import could not intersect with the column's.
      const r = checkToRange(ch.text)
      const col = r && t.columns.find(c => c.name === r.column)
      if (col) {
        const m = mOf(t.name, col.name)
        const x = out.ranges.get(m) ?? { vt: col.vt?.id, lists: [], kind: valueKindOf(col.vt?.datatypeAssignment) }
        x.lists.push(r.specs)
        out.ranges.set(m, x)
        continue
      }
      out.playTexts.push(ch.text)
    }
    out.plays = playChecks(out.playTexts, (c) => mOf(t.name, c), problems, t.name)
    tables.set(id, out)
  }
  // Rules → signatures.
  const ids = identifyingFactIds(state.facts.filter(f => f.schemaId === S), state.objectTypes.filter(o => o.schemaId === S), state.constraints.filter(c => c.schemaId === S))
  const ident = new Set([...ids.entity, ...ids.nested])
  for (const f of state.facts) if (f.schemaId === S && f.objectified && !f._link) f.roles.forEach((_, i) => ident.add(`${f.id}_il_${i}`))
  const rules = (mapping.rules ?? []).map(r => ruleSignature(r, ident, colMeaning, problems))
  return { tables, rules, problems, plan, colMeaning }
}

// CHECKs over whether a row plays roles (C10): the columns they read, as
// meanings, and the conditions as functions of column values (SQL's
// three-valued logic; a row passes unless the condition is false).
function playChecks(texts, mOf, problems, table) {
  const out = []
  for (const text of texts) {
    const e = parseCond(text)
    if (!e) { problems.push(`CHECK (${text}) of ${table} is not read`); continue }
    const cols = new Set()
    const walk = (x) => { if (x.col) cols.add(x.col); for (const y of x.args ?? []) walk(y) }
    walk(e)
    const ms = new Map([...cols].map(c => [c, mOf(c)]))
    out.push({ text, eval: (val) => evalCond(e, (c) => val(ms.get(c))), cols: [...ms.values()] })
  }
  return out
}
function parseCond(text) {
  const toks = (text.match(/"(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_]*|\(|\)|\S/g) ?? [])
  let i = 0
  const peek = (w) => toks[i]?.toUpperCase() === w
  const or = () => { let a = and(); while (peek('OR')) { i++; a = { op: 'or', args: [a, and()] } } return a }
  const and = () => { let a = not(); while (peek('AND')) { i++; a = { op: 'and', args: [a, not()] } } return a }
  const not = () => { if (peek('NOT')) { i++; return { op: 'not', args: [not()] } } return atom() }
  const atom = () => {
    if (toks[i] === '(') { i++; const a = or(); if (toks[i++] !== ')') throw new Error('('); return a }
    const t = toks[i++]
    if (!t || !/^("|[A-Za-z_])/.test(t)) throw new Error(`token ${t}`)
    if (/^(TRUE|FALSE)$/i.test(t)) return { op: 'const', v: /^TRUE$/i.test(t) }
    const col = t.startsWith('"') ? t.slice(1, -1).replace(/""/g, '"') : t.toLowerCase() === t ? t : t
    if (peek('IS')) {
      i++
      const neg = peek('NOT') ? (i++, true) : false
      if (!peek('NULL')) throw new Error('IS')
      i++
      return { op: neg ? 'notnull' : 'null', col, args: [] }
    }
    return { op: 'col', col }
  }
  try { const e = or(); return i === toks.length ? e : null } catch { return null }
}
// 'T', 'F' or 'U' for the condition, given each column's value (null, true,
// false or another value).
function evalCond(e, val) {
  const and = (a, b) => (a === 'F' || b === 'F' ? 'F' : a === 'U' || b === 'U' ? 'U' : 'T')
  switch (e.op) {
    case 'const': return e.v ? 'T' : 'F'
    case 'null': return val(e.col) == null ? 'T' : 'F'
    case 'notnull': return val(e.col) == null ? 'F' : 'T'
    case 'col': { const v = val(e.col); return v == null ? 'U' : v === true ? 'T' : v === false ? 'F' : 'U' }
    case 'not': { const a = evalCond(e.args[0], val); return a === 'T' ? 'F' : a === 'F' ? 'T' : 'U' }
    case 'and': return and(evalCond(e.args[0], val), evalCond(e.args[1], val))
    case 'or': { const a = evalCond(e.args[0], val), b = evalCond(e.args[1], val); return a === 'T' || b === 'T' ? 'T' : a === 'U' || b === 'U' ? 'U' : 'F' }
  }
  return 'U'
}

// The columns of a CHECK (a IS NULL AND b IS NULL) OR (a IS NOT NULL AND b IS NOT NULL).
function allOrNoneColumns(text) {
  const unq = (s) => s.trim().replace(/^"(.*)"$/, '$1')
  const m = /^\s*\(?\s*\((.*)\)\s+OR\s+\((.*)\)\s*\)?\s*$/i.exec(text ?? '')
  if (!m) return null
  const side = (s, not) => s.split(/\s+AND\s+/i).map(p => { const x = new RegExp(`^(.*)\\s+IS\\s+${not ? 'NOT\\s+' : ''}NULL$`, 'i').exec(p.trim()); return x ? unq(x[1]) : null })
  const a = side(m[1], false), b = side(m[2], true)
  if (a.some(x => !x) || b.some(x => !x) || a.length !== b.length || a.some((x, i) => x !== b[i])) return null
  return a
}

// The signature of a code rule (see specRmap's rules).
function ruleSignature(rule, ident, colMeaning, problems) {
  const flat = (n, out = []) => {
    if (!n) return out
    if (n.t === 'exists') return flat(n.body, out)
    if (n.t === 'and') { n.args.forEach(a => flat(a, out)); return out }
    out.push(n)
    return out
  }
  const src = flat(rule.source), tgt = flat(rule.target)
  // ORM2 side: the main atom and the anchors.
  const anchors = new Map()   // var → anchor path
  let main = 'none'
  const mains = src.filter(a => (a.t === 'fact' && !ident.has(a.factId)) || a.t === 'type' || a.t === 'not')
  if (mains.length > 1) problems.push(`rule ${rule.name}: more than one main atom`)
  const m0 = mains[0]
  if (m0?.t === 'fact') {
    main = `fact:${m0.factId}`
    m0.args.forEach((v, i) => { if (v) anchors.set(v, `r${i}`) })
    // The object of an objectified fact type: the variable its link fact
    // types join to the players (named by its own identifier, when it has one).
    const obj = src.find(a => a.t === 'fact' && a.factId === `${m0.factId}_il_0` && a.args[1] === m0.args[0])?.args[0]
    if (obj && !anchors.has(obj)) anchors.set(obj, 'x')
  }
  else if (m0?.t === 'type') { main = `type:${m0.typeId}`; anchors.set(m0.arg, 'x') }
  else if (m0?.t === 'not') { main = `not:${m0.arg.factId}`; anchors.set(m0.arg.args[0], 'x') }
  const idAtoms = src.filter(a => a.t === 'fact' && ident.has(a.factId))
  if (!anchors.size) {
    // The row's variable: the one no identifying atom reaches.
    const reached = new Set()
    for (const a of idAtoms) {
      const vs = a.args.map((v, i) => [v, i]).filter(([v]) => v)
      // The part side is the later-created one (identify makes it), which
      // is the one that is not the first variable; find the root below.
      for (const [v] of vs.slice(1)) reached.add(v)
    }
    const vars = new Set(idAtoms.flatMap(a => a.args.filter(Boolean)))
    for (const a of src) if (a.t === 'vcmp' && a.left?.t === 'var') vars.add(a.left.id)
    const roots = [...vars].filter(v => !idAtoms.some(a => a.args.filter(Boolean).length === 2 && a.args.some(x => x === v) && isPart(a, v)))
    if (roots.length !== 1) problems.push(`rule ${rule.name}: ${roots.length} root variables`)
    if (roots[0]) anchors.set(roots[0], 'x')
  }
  // Walk identifying atoms from the anchors.
  function isPart(a, v) {
    // In an identifying atom made by identify(), the entity's variable was
    // made before the part's (ids r1, r2, … in order of creation).
    const vs = a.args.filter(Boolean)
    const num = (x) => Number(String(x).replace(/\D/g, ''))
    return vs.length === 2 && v === (num(vs[0]) > num(vs[1]) ? vs[0] : vs[1])
  }
  const path = new Map(anchors)
  for (let changed = true; changed;) {
    changed = false
    for (const a of idAtoms) {
      const pos = a.args.map((v, i) => [v, i]).filter(([v]) => v)
      if (pos.length !== 2) continue
      for (const [v] of pos) {
        if (!path.has(v)) continue
        const other = pos.find(([w]) => w !== v)
        if (!other || path.has(other[0]) || !isPart(a, other[0])) continue
        path.set(other[0], `${path.get(v)}/${a.factId}.${other[1]}`)
        changed = true
      }
    }
  }
  const fvPath = new Map()
  for (const a of src) if (a.t === 'vcmp' && a.op === '≈' && a.left?.t === 'var' && a.right?.t === 'fv') {
    const p = path.get(a.left.id)
    if (p == null) problems.push(`rule ${rule.name}: $${a.right.y} is not reached from the row`)
    fvPath.set(a.right.y, p ?? '?')
  }
  // Relational side.
  const rels = tgt.filter(a => a.t === 'rel')
  const mOf = (fid) => colMeaning.get(fid) ?? { tid: '?', m: `?${fid}` }
  const holder = (v, not) => rels.find(r => r !== not && Object.entries(r.args).some(([fid, x]) => x.k === 'var' && x.v === v && mOf(fid).m === 'sur'))
  const render = (r, without) => {
    const items = Object.entries(r.args).filter(([fid]) => fid !== without).map(([fid, x]) => {
      const m = mOf(fid).m
      let a
      if (x.k === 'fv') a = `fv:${fvPath.get(x.y) ?? `?${x.y}`}`
      else if (x.k === 'const') a = `c:${x.text}`
      else if (x.k === 'var') {
        const h = holder(x.v, r)
        if (!h) a = `?var`
        else {
          const surFid = Object.entries(h.args).find(([, y]) => y.k === 'var' && y.v === x.v)[0]
          a = `J(${mOf(surFid).tid}|sur)[${render(h, surFid).inner}]`
        }
      } else a = `?${x.k}`
      return `${m}=${a}`
    }).sort()
    const tidOf = mOf(Object.keys(r.args)[0]).tid
    return { tid: tidOf, inner: items.join(',') }
  }
  const mainRel = rels.find(r => !Object.entries(r.args).some(([fid, x]) => x.k === 'var' && mOf(fid).m === 'sur'))
  if (!mainRel) { problems.push(`rule ${rule.name}: no row atom`); return `${main} ⟺ ?` }
  const rr = render(mainRel)
  return `${main} ⟺ ${rr.tid}[${rr.inner}]`
}

// ── Comparing ───────────────────────────────────────────────────────────────

export function compareRmap(spec, code) {
  const out = [...code.problems]
  const fk = (f) => `${f.from.map((c, i) => `${c}→${f.toCols[i]}`).sort().join(',')} → ${f.to}`
  const set = (xs) => new Set(xs.map(x => [...x].sort().join(',')))
  const diff = (what, a, b) => {
    for (const x of a) if (!b.has(x)) out.push(`${what}: the spec has ${x}, the code not`)
    for (const x of b) if (!a.has(x)) out.push(`${what}: the code has ${x}, the spec not`)
  }
  diff('tables', new Set(spec.tables.keys()), new Set(code.tables.keys()))
  for (const [id, s] of spec.tables) {
    const c = code.tables.get(id)
    if (!c) continue
    diff(`${id} columns`, new Set(s.cols.map(x => x.m)), new Set(c.cols.map(x => x.m)))
    diff(`${id} primary key`, new Set([[...s.pk].sort().join(',')]), new Set([[...c.pk].sort().join(',')]))
    diff(`${id} NOT NULL`, s.notNull, c.notNull)
    diff(`${id} UNIQUE`, set(s.uniques), set(c.uniques))
    diff(`${id} foreign keys`, new Set(s.fks.map(fk)), new Set(c.fks.map(fk)))
    diff(`${id} all-or-none CHECKs`, set(s.allOrNone), set(c.allOrNone))
    // Derived elements: views and derived columns.
    if (!!s.view !== !!c.view) out.push(`${id}: the spec has it ${s.view ? 'a view' : 'stored'}, the code ${c.view ? 'a view' : 'stored'}`)
    diff(`${id} derived columns`, s.derivedCols ?? new Set(), c.derivedCols ?? new Set())
    if (!!s.semi !== !!c.semi) out.push(`${id}: the spec has it ${s.semi ? 'semi-derived' : 'not semi-derived'}, the code ${c.semi ? 'semi-derived' : 'not'}`)
    diff(`${id} semi-derived columns`, s.semiCols ?? new Set(), c.semiCols ?? new Set())
    // Value ranges: the same values allowed (the intersection of each
    // column's ranges, in its value type's kind).
    const norm = (r, kind) => {
      let acc = null, empty = false
      for (const l of r?.lists ?? []) { acc = acc == null ? l : intersectRanges(acc, l, kind); if (!acc) { empty = true; break } }
      if (empty) return 'empty'
      if (!acc) return 'none'
      return key(acc.map(x => x.type === 'single' ? ['=', String(x.value)] : [x.type, x.type !== 'upper' ? [String(x.lower), !!x.lowerOpen] : null, x.type !== 'lower' ? [String(x.upper), !!x.upperOpen] : null]).map(key).sort())
    }
    for (const col of s.cols) {
      const sr = s.ranges.get(col.m), cr = c.ranges.get(col.m)
      const kind = valueKindOf(spec.objectTypes.find(o => o.id === sr?.vt)?.datatypeAssignment)
      const a = norm(sr, kind), b = norm(cr, cr?.kind ?? kind)
      if (a !== b) out.push(`${id} ${col.m} value range: the spec has ${a}, the code ${b}`)
    }
    // CHECKs over played roles: the same rows allowed, over every way the
    // rows can play the roles the spec's or the code's CHECKs name (a
    // binary's columns all filled in or none, a unary's true or false).
    const groupOf = (m) => (m.startsWith('u:') ? m : m.startsWith('a:') ? m.slice(0, m.lastIndexOf(':')) : null)
    const codeGroups = new Set(c.plays.flatMap(p => p.cols.map(groupOf)))
    if (codeGroups.has(null)) { out.push(`${id} CHECKs over other columns: ${c.plays.filter(p => p.cols.some(m => !groupOf(m))).map(p => p.text).join('; ')}`); continue }
    const groups = [...new Set([...s.plays.flatMap(p => p.groups), ...codeGroups])].sort()
    if (groups.length > 12) { out.push(`${id}: too many roles in CHECKs to compare`); continue }
    const specOk = (on) => s.plays.every(({ kind, groups: g }) => {
      const p = g.map(x => on.has(x))
      const k = p.filter(Boolean).length
      return kind === 'inclusiveOr' ? k >= 1 : kind === 'exclusiveOr' ? k === 1 : kind === 'exclusion' ? k <= 1
        : kind === 'equality' ? k === 0 || k === p.length : kind === 'subset' ? !p[0] || p[1] : true
    })
    const codeOk = (on) => c.plays.every(p => p.eval((m) => (m.startsWith('u:') ? on.has(m) : on.has(groupOf(m)) ? 'v' : null)) !== 'F')
    for (let bits = 0; bits < 1 << groups.length; bits++) {
      const on = new Set(groups.filter((_, i) => bits & (1 << i)))
      if (specOk(on) !== codeOk(on)) { out.push(`${id} CHECKs over roles played: rows playing {${[...on].join(', ')}} are ${specOk(on) ? 'refused by the code, allowed by the spec' : 'allowed by the code, refused by the spec'}`); break }
    }
  }
  const count = (xs) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())
  const sr = count(spec.rules), cr = count(code.rules)
  for (const [x, k] of sr) if ((cr.get(x) ?? 0) !== k) out.push(`rule: the spec has ${k}× ${x}, the code ${cr.get(x) ?? 0}×`)
  for (const [x, k] of cr) if (!sr.has(x)) out.push(`rule: the code has ${k}× ${x}, the spec not`)
  return out
}

// ── F and G (Section 5), on canonical populations ───────────────────────────
//
// A canonical population names no cells: an object is the list of its leaf
// values (λ), as strings. A row of T is { meaning: value } with each column's
// value the leaves its item stands for (a surrogate replaced by the natural
// key of its row, σ), a unary's column 'true' or 'false', NULL null. S is
// the set of 'E:<type>:λ', 'f:<fact>:[λ…]' and, for subtype links that do
// not inherit, 'l:<link>:[λ sub, λ super]' (value types are left out: runs
// add the reference values they build, which the spec does not ask for).

const key = (x) => JSON.stringify(x)
const sortedRow = (r) => key(Object.keys(r).sort().map(k => [k, r[k]]))

// The instances of type E: for an objectified fact type, its facts.
// (With an identifier of its own: that identifier's values.)
const instancesOf = (sp, state, E) => (sp.ownNested.has(E) ? state.nestedEntityMappings?.[E] : sp.nested.has(E) ? state.factPopulations?.[E] : state.populations?.[E]) ?? []
// The fact of an instance of an objectified fact type with an identifier of
// its own: the tuple beside its cell.
const factOfOwn = (state, E, cell) => {
  const i = (state.nestedEntityMappings?.[E] ?? []).findIndex(c => key(c) === key(cell))
  return i < 0 ? null : state.factPopulations?.[E]?.[i] ?? null
}

// λ of the instance with cell `cell` of type Q.
function leafValsOf(sp, Q, cell) {
  if (sp.isValue(Q)) return [String(cell)]
  const ps = sp.partsOf(sp.kr(Q))
  if (!ps) return null
  if (ps.length === 1 && !Array.isArray(cell)) return leafValsOf(sp, ps[0].player, cell)
  return ps.flatMap((p, j) => leafValsOf(sp, p.player, Array.isArray(cell) ? cell[j] : undefined) ?? [])
}

// The cell of the same object as an instance of supertype B (through the
// link's subtypeMappings when it does not inherit).
function superCell(state, link, cell, sp = null) {
  if (link.inheritsPreferredIdentifier !== false) return cell
  const i = (sp?.nested.has(link.subId) ? instancesOf(sp, state, link.subId) : state.populations?.[link.subId] ?? []).findIndex(c => key(c) === key(cell))
  const row = state.subtypeMappings?.[link.id]?.[i]
  if (!Array.isArray(row)) return undefined
  return row.length === 1 ? row[0] : row
}
// λ of the object (an instance of D with cell `cell`) as an instance of key root R.
function leavesAs(sp, state, D, cell, R, depth = 0) {
  if (sp.kr(D) === R) return leafValsOf(sp, D, cell)
  if (depth > 8) return null
  for (const l of sp.subtypes.filter(s => s.subId === D)) {
    const c = superCell(state, l, cell, sp)
    if (c === undefined) continue
    const v = leavesAs(sp, state, l.superId, c, R, depth + 1)
    if (v) return v
  }
  return null
}

// F(I): the rows of T, per table, from the population of S in `state`.
export function F(sp, state) {
  const out = new Map()
  const pops = state.populations ?? {}, fpops = state.factPopulations ?? {}
  const slice = (vals, it) => vals.slice(it.from, it.to)
  const put = (tid, row) => { if (!out.has(tid)) out.set(tid, new Set()); out.get(tid).add(sortedRow(row)) }
  for (const E of sp.Tab) {
    const X = sp.kr(E)
    for (const cell of instancesOf(sp, state, E)) {
      const lam = leafValsOf(sp, E, cell)
      const row = {}
      if (X === E) {
        if (sp.Sur.has(E)) row.sur = lam
        sp.N(E).forEach((it, j) => { row[`k${j}`] = slice(lam, it) })
        if (sp.ownKey(E)) {
          const R = sp.sr(E), lr = leavesAs(sp, state, E, cell, R)
          sp.H(R).forEach((it, j) => { row[`s${j}`] = lr ? slice(lr, it) : '?' })
        }
      } else sp.H(E).forEach((it, j) => { row[`k${j}`] = slice(lam, it) })
      // An objectified fact type with an identifier of its own: its fact's players.
      if (sp.ownNested.has(E)) {
        const tu = factOfOwn(state, E, cell)
        sp.nested.get(E).roles.forEach((r, i) => { const l = tu ? leafValsOf(sp, r.objectTypeId, tu[i]) : null; sp.H(r.objectTypeId).forEach((it, j) => { row[`r${i}:${j}`] = l ? slice(l, it) : '?' }) })
      }
      // A view type's absorbed fact types are in its stored part, a row
      // for a member that plays one of them.
      const view = sp.viewTypes.has(E)
      const brow = view ? { ...row } : row
      let plays = false
      for (const a of sp.absorbed.get(E) ?? []) {
        const row = brow
        const f = a.f
        const t = (fpops[f.id] ?? []).find(tu => key(tu[a.own]) === key(cell))
        if (a.other == null) { row[`u:${f.id}`] = String(!!t); continue }
        const Fp = f.roles[a.other].objectTypeId
        const lf = t ? leafValsOf(sp, Fp, t[a.other]) : null
        if (t) plays = true
        sp.H(Fp).forEach((it, j) => { row[`a:${f.id}:${j}`] = lf ? slice(lf, it) : null })
      }
      put(`E:${E}`, row)
      if (view && plays) put(`B:${E}`, brow)
    }
  }
  for (const f of sp.FT) for (const t of fpops[f.id] ?? []) {
    const row = {}
    f.roles.forEach((r, i) => { const l = leafValsOf(sp, r.objectTypeId, t[i]); sp.H(r.objectTypeId).forEach((it, j) => { row[`r${i}:${j}`] = slice(l, it) }) })
    put(`F:${f.id}`, row)
  }
  return out
}

// The rows of T in `state`, in the same form (σ applied to surrogates).
export function image(sp, code, state, T) {
  const raw = new Map()   // tid → [{ m: value }]
  const model = relationalModel(state, T)
  for (const t of model.tables) {
    const shape = tableShape(state, T, t.id)
    const recs = tableRecords(state, shape)
    const rows = recs.map(r => {
      const row = {}
      for (const [fid, v] of Object.entries(r.values)) {
        const cm = code.colMeaning.get(fid)
        if (cm) { row[cm.m] = v; row.__tid = cm.tid }
      }
      return row
    }).filter(r => r.__tid)
    if (rows.length) raw.set(rows[0].__tid, rows)
  }
  // σ_X: surrogate value → leaves of X's row with it.
  const sigma = new Map()
  const sigmaOf = (X, v, depth = 0) => {
    if (!sigma.has(X)) {
      const m = new Map()
      sigma.set(X, m)
      for (const row of raw.get(`E:${X}`) ?? []) m.set(String(row.sur), row)
    }
    const row = sigma.get(X).get(String(v))
    if (!row || depth > 8) return [`?${v}`]
    return sp.N(X).flatMap((it, j) => canon(it, row[`k${j}`], depth + 1))
  }
  const canon = (it, v, depth = 0) => {
    if (v == null) return null
    if (!it) return String(v)
    if (it.sur) return sigmaOf(it.sur, v, depth)
    return [String(v)]
  }
  const out = new Map()
  for (const [tid, rows] of raw) {
    const items = new Map((sp.tables.get(tid)?.cols ?? []).map(c => [c.m, c.item]))
    out.set(tid, new Set(rows.map(r => {
      const row = {}
      for (const [m, v] of Object.entries(r)) {
        if (m === '__tid') continue
        if (m.startsWith('u:')) { row[m] = String(v === true || v === 'true'); continue }
        row[m] = canon(m === 'sur' ? { sur: tid.slice(2) } : items.get(m), v)
      }
      return sortedRow(row)
    })))
  }
  return out
}

// The population of S in `state`, canonical.
export function canonS(sp, state) {
  const out = new Set()
  const pops = state.populations ?? {}, fpops = state.factPopulations ?? {}
  // (A fully derived type without a view is not in T: its population is
  // derived from the rest on either side, so it is left out.)
  for (const o of sp.objectTypes) if (o.kind === 'entity' && !(o.noView && o.derivation === 'derived'))
    for (const c of pops[o.id] ?? []) out.add(`E:${o.id}:${key(leafValsOf(sp, o.id, c))}`)
  for (const [D, f] of sp.nested) (fpops[D] ?? []).forEach((t, i) => {
    const tu = key(f.roles.map((r, j) => leafValsOf(sp, r.objectTypeId, t[j])))
    // With an identifier of its own: its object, and which fact it is.
    if (sp.ownNested.has(D)) {
      const c = state.nestedEntityMappings?.[D]?.[i]
      const lam = c === undefined ? null : key(leafValsOf(sp, D, c))
      if (lam) { out.add(`E:${D}:${lam}`); out.add(`o:${D}:${lam}:${tu}`) }
      out.add(`f:${D}:${tu}`)
      return
    }
    out.add(`E:${D}:${key(leafValsOf(sp, D, t))}`)
    out.add(`f:${D}:${tu}`)
  })
  for (const f of sp.placed) for (const t of fpops[f.id] ?? [])
    out.add(`f:${f.id}:${key(f.roles.map((r, i) => leafValsOf(sp, r.objectTypeId, t[i])))}`)
  for (const l of sp.subtypes) if (l.inheritsPreferredIdentifier === false)
    (sp.nested.has(l.subId) ? instancesOf(sp, state, l.subId) : pops[l.subId] ?? []).forEach((c, i) => {
      const sc = superCell(state, l, c, sp)
      if (sc !== undefined) out.add(`l:${l.id}:${key([leafValsOf(sp, l.subId, c), leafValsOf(sp, l.superId, sc)])}`)
    })
  return out
}

// G(J): the population of S, canonical, from rows of T (image's form).
export function G(sp, rows) {
  const out = new Set()
  const parse = (r) => Object.fromEntries(JSON.parse(r))
  const tab = (tid) => [...(rows.get(tid) ?? [])].map(parse)
  const cat = (row, prefix, items) => items.flatMap((_, j) => row[`${prefix}${j}`] ?? [])
  // An object of type Q with leaves lam, and the objects of its parts.
  const object = (Q, lam) => {
    if (sp.isValue(Q) || !lam) return
    out.add(`E:${Q}:${key(lam)}`)
    const nf = !sp.ownNested.has(Q) && sp.nested.get(Q)
    if (nf) {
      // An objectified fact type's object is a fact of it (C9).
      const tu = []
      let at = 0
      for (const r of nf.roles) { const k = sp.leaves(r.objectTypeId).length; tu.push(lam.slice(at, at + k)); at += k }
      out.add(`f:${Q}:${key(tu)}`)
    }
    let from = 0
    for (const p of sp.partsOf(sp.kr(Q)) ?? []) { const k = sp.leaves(p.player).length; object(p.player, lam.slice(from, from + k)); from += k }
  }
  // The leaves, as an instance of B, of the Q whose leaves for key root R
  // are lam (B is Q or one of its supertypes): up the subtype links, through
  // the row of an own-key subtype to its supertypes' key.
  const rowBy = (Q, prefix, items, lam) => tab(`E:${Q}`).find(r => key(cat(r, prefix, items)) === key(lam))
  const holdsR = (Q, R) => sp.kr(Q) === R || (sp.ownKey(Q) && sp.sr(Q) === R)
  const as = (Q, R, lam, B, depth = 0) => {
    if (!lam || depth > 8) return null
    if (Q === B) {
      if (sp.kr(Q) === R) return lam
      const row = sp.ownKey(Q) && sp.sr(Q) === R ? rowBy(Q, 's', sp.H(R), lam) : null
      return row ? cat(row, 'k', sp.N(Q)) : null
    }
    for (const Q2 of sp.supersOf(Q)) {
      if (Q2 !== B && !sp.ancestors(Q2).has(B)) continue
      let R2 = R, lam2 = lam
      if (!holdsR(Q2, R)) {
        if (!(sp.ownKey(Q) && R === Q)) continue
        const row = rowBy(Q, 'k', sp.N(Q), lam)
        if (!row) continue
        R2 = sp.sr(Q); lam2 = cat(row, 's', sp.H(R2))
      }
      const v = as(Q2, R2, lam2, B, depth + 1)
      if (v) return v
    }
    return null
  }
  for (const E of sp.Tab) {
    const own = sp.ownKey(E), X = sp.kr(E)
    for (const row of tab(`E:${E}`)) {
      const lam = cat(row, 'k', X === E ? sp.N(E) : sp.H(E))
      object(E, lam)
      // With an identifier of its own: the fact its roles' columns give.
      if (sp.ownNested.has(E)) {
        const nf = sp.nested.get(E)
        const tu = nf.roles.map((r, i) => cat(row, `r${i}:`, sp.H(r.objectTypeId)))
        nf.roles.forEach((r, i) => object(r.objectTypeId, tu[i]))
        out.add(`f:${E}:${key(tu)}`)
        out.add(`o:${E}:${key(lam)}:${key(tu)}`)
      }
      for (const l of sp.subtypes.filter(s => s.subId === E && s.inheritsPreferredIdentifier === false)) {
        const b = as(E, X, lam, l.superId)
        if (b) out.add(`l:${l.id}:${key([lam, b])}`)
      }
    }
    // A view type's absorbed fact types, from its stored part.
    for (const row of sp.viewTypes.has(E) ? tab(`B:${E}`) : tab(`E:${E}`)) {
      const lam = cat(row, 'k', X === E ? sp.N(E) : sp.H(E))
      for (const a of sp.absorbed.get(E) ?? []) {
        const f = a.f
        if (a.other == null) { if (row[`u:${f.id}`] === 'true') out.add(`f:${f.id}:${key([lam])}`); continue }
        const Fp = f.roles[a.other].objectTypeId
        if (row[`a:${f.id}:0`] == null) continue
        const lf = cat(row, `a:${f.id}:`, sp.H(Fp))
        object(Fp, lf)
        const tu = []; tu[a.own] = lam; tu[a.other] = lf
        out.add(`f:${f.id}:${key(tu)}`)
      }
    }
  }
  for (const f of sp.FT) for (const row of tab(`F:${f.id}`)) {
    const tu = f.roles.map((r, i) => cat(row, `r${i}:`, sp.H(r.objectTypeId)))
    f.roles.forEach((r, i) => object(r.objectTypeId, tu[i]))
    out.add(`f:${f.id}:${key(tu)}`)
  }
  // Instances of supertypes (inheriting links: the same leaves).
  for (let changed = true; changed;) {
    changed = false
    for (const x of [...out]) {
      if (!x.startsWith('E:')) continue
      const i = x.indexOf(':', 2), E = x.slice(2, i), lam = x.slice(i + 1)
      for (const l of sp.subtypes.filter(s => s.subId === E && s.inheritsPreferredIdentifier !== false)) {
        const y = `E:${l.superId}:${lam}`
        if (!out.has(y)) { out.add(y); changed = true }
      }
    }
  }
  for (const x of [...out]) if (x.startsWith('l:')) {
    const i = x.indexOf(':', 2), l = sp.subtypes.find(s => s.id === x.slice(2, i)), [, b] = JSON.parse(x.slice(i + 1))
    out.add(`E:${l.superId}:${key(b)}`)
  }
  // (A fully derived type without a view is left out, as in canonS: the
  // players of its roles are its members, but which are is its rule's.)
  for (const o of sp.objectTypes) if (o.noView && o.derivation === 'derived')
    for (const x of [...out]) if (x.startsWith(`E:${o.id}:`)) out.delete(x)
  return out
}

// The differences of two sets (of rows or canonical facts), at most k.
export function setDiff(what, a, b, k = 4) {
  const out = []
  for (const x of a) if (!b.has(x) && out.length < k) out.push(`${what}: only the spec has ${x}`)
  for (const x of b) if (!a.has(x) && out.length < 2 * k) out.push(`${what}: only the code has ${x}`)
  return out
}
export function rowsDiff(a, b, k = 4) {
  const out = []
  for (const tid of new Set([...a.keys(), ...b.keys()])) out.push(...setDiff(tid, a.get(tid) ?? new Set(), b.get(tid) ?? new Set(), k))
  return out
}
