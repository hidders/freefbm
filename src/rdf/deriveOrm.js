// Derive ORM2 schema (stage 3 of docs/logic/owl-profile.tex, Section
// sec:derive): an ORM2 schema read off an RDF schema, with the mapping from
// the RDF schema to it. The record-like core: classes, subclasses, object and
// data properties, keys, and IRIs as surrogates (kept, or dropped for a key).
//
//   class C          entity type C' (independent: an individual may have no
//                    properties); a stated named superclass a subtype link
//                    that inherits the identifier
//   identification   per root class: its IRI (reference mode "has IRI", the
//                    IRI passes), or a key of functional, mandatory
//                    properties that C plays (HasKey or a key shape; the
//                    IRI is dropped, sec:identification): one data property a
//                    reference mode, several (data or object properties) a
//                    preferred external uniqueness constraint
//   property p       binary fact type F_p between the counterparts of its
//                    players, its reading; a data property's value type named
//                    after it ("hasName" → Name) with the datatype of its
//                    range; a uniqueness constraint per functional end and a
//                    mandatory role per end every player must fill, as the
//                    class model reads them (classModel.js), else the
//                    spanning uniqueness
//   Thing            when a property's end is Resource, or a class lies below
//                    roots of two hierarchies: an entity type Thing for
//                    Resource, identified by IRI, every root below it (then no
//                    root drops its IRI)
//
// Every axiom and shape stays a constraint of the RDF schema; Derive does not
// translate them: constraint accounting gives each its status with respect to
// the ORM2 schema, and what is lost is carried (carryLost, by the store), as
// Generate tables carries ORM2 constraints into tables (sec:accounting).
//
// The rules (sec:rules, "The rule shapes Derive ORM2 schema writes"):
//   class     ∃x:C id_C(x, ȳ)                ⟺ ∃x':C' id'_C'(x', ȳ)
//   property  ∃x:D ∃y:R (p(x, y) ∧ id(x) ∧ id(y)) ⟺ ∃x' y' (F_p(x', y') ∧ id'(x') ∧ id'(y'))
//             (a data property: y ≈ $v on both sides)
// with id_C its IRI (x has IRI i ∧ i ≈ $iri) or its key's values. A key's
// properties of a class identified by them have no rule: their facts are the
// identification.

import { rdfClassModel } from './classModel.js'
import { formulaKey } from './keys.js'
import { readDeriveAxioms, toOrmRule, NoOrmReading } from './deriveRules.js'
import { RESOURCE_ID, IRI_ID, IRI_FACT_ID } from './encodingG.js'
import { mkEntity, mkValue, mkFact, mkUniqueness, withMandatoryId, mkConstraint, mkDiagram, mkOcc,
  mkSubtype, uid, addOwnedRefModeOccsIfAbsent } from '../store/storeHelpers.js'
import { mkMapping } from '../mapping/mapping.js'

const words = (s) => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_\-.:/#]+/).filter(Boolean)
const pascal = (ws) => ws.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('')
const localOf = (iri) => { const s = String(iri ?? '').replace(/^.*[#/]/, ''); try { return decodeURIComponent(s) } catch { return s } }

// ── Analysis: what the dialog shows and what the choices are ────────────────

// analyseRdf(state, schemaId, options) → {
//   classes: [{ id, name, supers, root, keys: [{ id, label, parts, ok, why }], ident, forcedIri }],
//   unionTypes: [{ id, members, name, supers }],
//   props: [{ id, name, data, players }],
//   pairs: [{ key, a, b, inverse, text, merge }],         inverse and equivalent properties
//   rules: [{ key, kind, text, target, conId, ok, why, rule }], axioms that may be rules
//   unaries: [{ id, name, super }], reifiable: [{ id, name, key }],
//   thing: { needed, reasons: [text] } }
// ident is the default identification: 'iri' or a key's id (the constraint
// that says it); a key qualifies when the class is a root, no Thing is
// needed, and each of its properties is one the class plays, functional and
// mandatory there.
// options (the dialog's choices, defaults as the one-step import had them):
//   merge: { pairKey: false }      keep a property and its inverse apart
//   asConstraints: { ruleKey: true } read the axiom as a constraint
//   unaries: { classId: true }      read a leaf class as a unary fact type
//   reify: { classId: false }       keep a reifiable class an entity type
export function analyseRdf(state, schemaId, { merge = {}, asConstraints = {}, unaries: asUnary = {}, reify = {} } = {}) {
  const model = rdfClassModel(state, schemaId)
  const mine = (x) => x.schemaId === schemaId
  const ax = readDeriveAxioms((state.constraints ?? []).filter(mine))
  const isClass = (id) => model.classes.has(id) && id !== RESOURCE_ID
  const nameOf = (id) => id === RESOURCE_ID ? 'Resource' : unionById.get(id)?.name ?? model.classes.get(id)?.name ?? '?'
  const unionById = new Map()

  // equivalent named classes are one entity type
  const alias = new Map()
  const rep = (c) => { while (alias.has(c)) c = alias.get(c); return c }
  const sameAs = []
  for (const d of ax.sames) {
    if (!isClass(d.cls) || !isClass(d.other)) continue
    const a = rep(d.cls), b = rep(d.other)
    if (a === b) continue
    alias.set(b, a)
    sameAs.push({ cls: a, other: b })
  }
  const ids = [...model.classes.keys()].filter(id => id !== RESOURCE_ID && rep(id) === id)

  // the hierarchy: stated links, and the superclasses axioms give
  const supersOf = new Map(), subsOf = new Map()
  const link = (a, b) => {
    if (!supersOf.has(a)) supersOf.set(a, [])
    supersOf.get(a).push(b)
    if (!subsOf.has(b)) subsOf.set(b, [])
    subsOf.get(b).push(a)
  }
  const ancestors = (t) => {
    const out = new Set([t]), q = [t]
    while (q.length) for (const s of supersOf.get(q.pop()) ?? []) if (!out.has(s)) { out.add(s); q.push(s) }
    return out
  }
  for (const st of state.subtypes ?? []) {
    if (!mine(st) || !isClass(st.subId) || !isClass(st.superId)) continue
    const a = rep(st.subId), b = rep(st.superId)
    if (a !== b && !(supersOf.get(a) ?? []).includes(b)) link(a, b)
  }
  const added = []
  const tryLink = (a0, b0, why) => {
    if (!isClass(a0) || !isClass(b0)) return false
    const a = rep(a0), b = rep(b0)
    if (a === b || ancestors(b).has(a) || ancestors(a).has(b)) return false
    link(a, b)
    added.push({ sub: a, sup: b, why })
    return true
  }
  // C ≡ A ⊔ B: A and B lie below C
  for (const u of ax.unions) for (const m of u.members) tryLink(m, u.cls, `${nameOf(rep(m))} is part of the union that defines ${nameOf(rep(u.cls))}`)
  // C ≡ A ⊓ …, C ⊑ A ⊓ …: C lies below A
  for (const d of ax.definitions) {
    const parts = d.body?.t === 'and' ? d.body.args : [d.body]
    let n = 0
    for (const p of parts) if (p?.t === 'type' && p.arg === d.x && tryLink(d.cls, p.typeId, `${nameOf(rep(d.cls))} is defined as a kind of ${nameOf(rep(p.typeId))}`)) n++
    if (n || (supersOf.get(rep(d.cls)) ?? []).length) continue
    // C ≡ ∃p.D …: C lies below p's domain (the type of the expression)
    for (const p of parts) {
      const a = p?.t === 'exists' || p?.t === 'count' ? [p.body, ...(p.body?.t === 'and' ? p.body.args : [])].find(b => b?.t === 'fact' && b.args.includes(d.x)) : null
      const pl = a && model.props.get(a.factId)?.fact.roles[a.args.indexOf(d.x)]?.objectTypeId
      if (pl && isClass(pl) && tryLink(d.cls, pl, `${nameOf(rep(d.cls))} is defined by a restriction on ${model.props.get(a.factId).name}, whose ${a.args.indexOf(d.x) === 0 ? 'domain' : 'range'} is ${nameOf(rep(pl))}`)) break
    }
  }
  for (const c of ax.conjSupers) for (const s of c.supers) tryLink(c.cls, s, `${nameOf(rep(c.cls))} is a subclass of an intersection with ${nameOf(rep(s))}`)
  // (a link that another path gives goes: the hierarchy transitively reduced)
  const dropped = []
  const reduce = () => {
    for (const [a, sups] of [...supersOf]) for (const b of [...sups]) {
      sups.splice(sups.indexOf(b), 1)
      if (ancestors(a).has(b)) {
        const subs = subsOf.get(b)
        subs.splice(subs.indexOf(a), 1)
        const i = added.findIndex(l => l.sub === a && l.sup === b)
        if (i >= 0) added.splice(i, 1); else if (isClass(a) && isClass(b)) dropped.push({ sub: a, sup: b })
      } else sups.push(b)
    }
  }
  reduce()

  // the players of each property: the stated ones, then union domains and
  // ranges, inverses and super-properties where nothing is stated
  const props = new Map([...model.props].map(([id, p]) => [id, p]))
  const players = new Map()
  for (const [id, p] of props) players.set(id, p.fact.roles.map(r => (isClass(r.objectTypeId) ? rep(r.objectTypeId) : r.objectTypeId)))
  const isTypeId = (id) => isClass(id) || unionById.has(id)
  const lcsOf = (ms) => {
    const anc = ms.map(m => ancestors(m))
    const common = [...anc[0]].filter(a => anc.every(s => s.has(a)) && !ms.includes(a))
    return common.find(a => common.every(b => ancestors(a).has(b))) ?? null
  }
  const unionKeys = new Map()
  for (const u of ax.unionEnds) {
    if (!props.has(u.factId) || !u.members.every(isClass)) continue
    if (u.end === 1 && props.get(u.factId).data) continue
    // a domain or range: about every fact of the property (not a class's
    // ∀p.(A ⊔ B), whose subject is of that class)
    const exp = props.get(u.factId).fact.roles.map(r => r.objectTypeId)
    const vt = u.xFirst ? u.varTypes : [...u.varTypes].reverse()
    if (vt[0] !== exp[0] || vt[1] !== exp[1]) continue
    const ms = [...new Set(u.members.map(rep))]
    const cur = players.get(u.factId)[u.end]
    let t = ms.find(m => ms.every(o => ancestors(o).has(m)))
    if (!t) {
      const k = [...ms].sort().join(',')
      if (!unionKeys.has(k)) {
        const lcs = lcsOf(ms)
        const ut = { id: `u:${unionKeys.size + 1}`, members: ms, name: ms.map(m => pascal(words(String(nameOf(m)).replace(/^[A-Za-z][\w.-]*:/, '')))).join('Or'), supers: lcs ? [lcs] : [] }
        unionKeys.set(k, ut)
        unionById.set(ut.id, ut)
      }
      t = unionKeys.get(k).id
    }
    if (cur === RESOURCE_ID || (isClass(cur) && t !== cur && (unionById.has(t) ? unionById.get(t).members : [t]).every(m => ancestors(m).has(cur)))) players.get(u.factId)[u.end] = t
  }
  // a union lies below the unions whose members include all of its own
  for (const ut of unionById.values()) {
    for (const s of ut.supers) link(ut.id, s)
    for (const m of ut.members) link(m, ut.id)
    for (const vt of unionById.values()) if (vt !== ut && vt.members.length > ut.members.length && ut.members.every(m => vt.members.includes(m))) link(ut.id, vt.id)
  }
  reduce()
  for (const ut of unionById.values()) ut.supers = [...(supersOf.get(ut.id) ?? [])]

  // inverse and equivalent properties: one fact type (the property named as
  // the inverse keeps it); a merged property's facts are read the other way
  const mergedInto = new Map()   // fact id → { rep, rev }
  const resolve = (id) => { let rev = false; while (mergedInto.has(id)) { const m = mergedInto.get(id); rev = rev !== m.rev; id = m.rep } return { id, rev } }
  const pairs = []
  for (const pr of ax.pairs) {
    if (!props.has(pr.a) || !props.has(pr.b)) continue
    const pa = props.get(pr.a), pb = props.get(pr.b)
    if (pa.data !== pb.data || (pr.inverse && pa.data)) continue
    const key = `pair:${pr.a}:${pr.b}`
    const on = merge[key] !== false
    pairs.push({ key, a: pr.a, b: pr.b, inverse: pr.inverse, merge: on, text: `${pa.name} ${pr.inverse ? 'is the inverse of' : 'is equivalent to'} ${pb.name}` })
    if (!on) continue
    const ra = resolve(pr.a), rb = resolve(pr.b)
    if (ra.id === rb.id) continue
    mergedInto.set(ra.id, { rep: rb.id, rev: pr.inverse !== ra.rev !== rb.rev })
  }
  const fromIndividuals = []
  const better = (x, y) => (x === RESOURCE_ID ? y : y === RESOURCE_ID ? x : isTypeId(x) && isTypeId(y) && ancestors(y).has(x) ? y : x)
  // super-properties and merged inverses share their players, to a fixpoint
  for (let round = 0; round < 8; round++) {
    let changed = false
    const meet = (f, e, g, e2) => {
      const a = players.get(f)?.[e], b = players.get(g)?.[e2]
      if (a == null || b == null) return
      if (a === RESOURCE_ID && b !== RESOURCE_ID && isTypeId(b)) { players.get(f)[e] = b; changed = true }
    }
    for (const r of ax.propRules) {
      if (r.kind !== 'sub' || !props.has(r.from) || !props.has(r.head)) continue
      for (const e of props.get(r.from).data ? [0] : [0, 1]) meet(r.from, e, r.head, r.inverse ? 1 - e : e)
    }
    for (const [id] of mergedInto) {
      const { id: rid, rev } = resolve(id)
      for (const e of props.get(id).data ? [0] : [0, 1]) {
        const e2 = rev ? 1 - e : e
        const a = players.get(id)[e], b = players.get(rid)[e2]
        const best = better(b, a)
        if (best !== b) { players.get(rid)[e2] = best; changed = true }
      }
    }
    if (!changed) break
  }

  // an end nothing gives a class: the least common class of the individuals
  // that play it, when they have one
  const definedCls = new Set([...ax.definitions.map(d => rep(d.cls)), ...ax.unions.map(u => rep(u.cls))])
  {
    const pops = state.populations ?? {}, fpops = state.factPopulations ?? {}
    const classesOf = new Map()   // cell → Set(class)
    const key = (c) => (typeof c === 'string' ? c : JSON.stringify(c))
    for (const id of ids) for (const c of pops[id] ?? []) { const k = key(c); if (!classesOf.has(k)) classesOf.set(k, new Set()); classesOf.get(k).add(id) }
    for (const al of alias.keys()) for (const c of pops[al] ?? []) { const k = key(c); if (!classesOf.has(k)) classesOf.set(k, new Set()); classesOf.get(k).add(rep(al)) }
    for (const [id, p] of props) {
      const tuples = fpops[id] ?? []
      if (!tuples.length) continue
      for (const e of p.data ? [0] : [0, 1]) {
        if (players.get(id)[e] !== RESOURCE_ID) continue
        let common = null
        for (const t of tuples) {
          const cs = new Set([...(classesOf.get(key(t[e])) ?? [])].flatMap(c => [...ancestors(c)]))
          common = common ? new Set([...common].filter(c => cs.has(c))) : cs
          if (!common.size) break
        }
        // (classes a definition gives are what the closure infers, not stated)
        const cands = common && [...common].filter(c => !definedCls.has(c))
        const lc = cands && cands.find(a => cands.every(b => ancestors(a).has(b)))
        if (lc) { players.get(id)[e] = lc; fromIndividuals.push({ factId: id, end: e, cls: lc }) }
      }
    }
  }

  // a merged property is played as the fact type it is merged into
  for (const [id] of mergedInto) {
    const { id: rid, rev } = resolve(id)
    const pr = players.get(rid)
    if (props.get(id).data) players.set(id, [pr[0], players.get(id)[1]])
    else players.set(id, rev ? [pr[1], pr[0]] : [...pr])
  }

  // Thing: a property end at Resource, or a class below two roots
  const rootsOf = (t) => [...ancestors(t)].filter(a => !(supersOf.get(a) ?? []).length)
  const reasons = []
  for (const [id, p] of props) {
    if (mergedInto.has(id)) continue
    const ends = p.data ? [0] : [0, 1]
    for (const e of ends) if (players.get(id)[e] === RESOURCE_ID) {
      reasons.push(`${p.name} ${e === 0 ? 'has no domain' : 'has no range'} (its ${e === 0 ? 'subjects' : 'values'} may be any resource)`)
      break
    }
  }
  for (const id of [...ids, ...unionById.keys()]) {
    const rs = rootsOf(id)
    if (rs.length > 1) reasons.push(`${nameOf(id)} lies below ${rs.map(nameOf).join(' and ')}, which have no common superclass`)
  }
  const thing = { needed: reasons.length > 0, reasons }

  // keys
  const applies = (it, cls) => !it.cls || ancestors(cls).has(rep(it.cls))
  const functionalAt = (factId, end, cls) => model.items.some(i => i.kind === 'max' && i.n <= 1 && i.factId === factId && i.end === end && applies(i, cls))
  const mandatoryAt = (factId, end, cls) => model.items.some(i => i.kind === 'min' && i.n >= 1 && i.factId === factId && i.end === end && i.cls && ancestors(cls).has(rep(i.cls)))
  const keysOf = new Map()
  for (const c of state.constraints ?? []) {
    if (!mine(c) || c.constraintType !== 'formula' || c.deontic || !c.rule) continue
    const k = formulaKey(c.rule)
    if (!k || !isClass(k.typeId)) continue
    const why = []
    const cls = rep(k.typeId)
    for (const pt of k.parts) {
      const p = props.get(pt.factId)
      if (!p) { why.push('a property of another schema'); continue }
      if (mergedInto.has(pt.factId)) why.push(`${p.name} is read as the inverse of another property`)
      else if (pt.end !== 0) why.push(`${p.name} is read backwards`)
      else if (players.get(pt.factId)[0] !== cls) why.push(`${nameOf(cls)} is not ${p.name}'s domain`)
      else {
        if (!functionalAt(pt.factId, 0, cls)) why.push(`${p.name} is not functional`)
        if (!mandatoryAt(pt.factId, 0, cls)) why.push(`${p.name} is not mandatory`)
      }
    }
    if (!keysOf.has(cls)) keysOf.set(cls, [])
    if (keysOf.get(cls).some(x => sameParts(x.parts, k.parts))) continue
    keysOf.get(cls).push({ id: c.id, parts: k.parts, label: k.parts.map(pt => props.get(pt.factId)?.name ?? '?').join(', '), why, ok: !why.length })
  }

  // reifiable classes: a key of two or more functional, mandatory properties
  // of its own and nothing else (no other property ends at it, no
  // subclasses or superclasses): a fact type of that many roles
  const ends = new Map()   // class → number of property ends it plays
  for (const [id, p] of props) if (!mergedInto.has(id)) players.get(id).forEach((t, e) => { if (!p.data || e === 0) ends.set(t, (ends.get(t) ?? 0) + 1) })
  const reifiable = []
  for (const id of ids) {
    const k = (keysOf.get(id) ?? []).find(x => x.ok && x.parts.length >= 2 && x.parts.every(pt => pt.end === 0))
    if (!k || (supersOf.get(id) ?? []).length || (subsOf.get(id) ?? []).length) continue
    if ((ends.get(id) ?? 0) !== k.parts.length) continue
    if (k.parts.some(pt => !props.get(pt.factId).data && players.get(pt.factId)[1] === RESOURCE_ID)) continue
    reifiable.push({ id, name: nameOf(id), key: k, on: reify[id] !== false })
  }
  const reified = new Set(reifiable.filter(r => r.on).map(r => r.id))

  // axioms that may be rules
  const rules = []
  const ruleOn = (key) => !asConstraints[key]
  const defined = new Set()
  for (const d of ax.definitions) {
    const C = rep(d.cls)
    if (!isClass(C)) continue
    const key = `equiv:${C}`
    const why = []
    if (defined.has(C)) why.push('another axiom defines it already')
    if (!(supersOf.get(C) ?? []).length && !thing.needed) why.push(`it lies below no other class (${nameOf(C)} has no superclass to be a subtype of)`)
    if (readsType(d.body, C, rep)) why.push('its definition reads itself')
    if (reified.has(C)) why.push('it is read as a fact type')
    const ok = !why.length
    if (ok) defined.add(C)
    rules.push({ key, kind: 'definition', target: C, conId: d.conId, ok, why, rule: ok && ruleOn(key), def: d,
      text: `${nameOf(C)} is defined by a class expression (EquivalentClasses)` })
  }
  // a definition that reads, through others, a type defined over it: those keep it a constraint
  {
    const byCls = new Map(rules.filter(r => r.rule).map(r => [r.target, r]))
    const deps = (r) => [...typesRead(r.def.body)].map(rep).filter(t => byCls.has(t))
    const state0 = new Map()
    const visit = (r) => {
      state0.set(r.target, 1)
      for (const t of deps(r)) {
        const s = state0.get(t)
        if (s === 1) { r.rule = false; r.ok = false; r.why.push('its definition reads, through others, a type defined over it'); byCls.delete(r.target) }
        else if (!s && byCls.has(t)) visit(byCls.get(t))
      }
      state0.set(r.target, 2)
    }
    for (const r of [...byCls.values()]) if (!state0.get(r.target)) visit(r)
  }
  const propName = (id) => props.get(id)?.name ?? '?'
  const chains = new Map()
  for (const r of ax.propRules) {
    if (!props.has(r.head) || !r.from || [r.from].flat().some(f => !props.has(f))) continue
    const h = resolve(r.head).id
    if (r.kind === 'sub' && resolve(r.from).id === h) continue
    const n = chains.get(r.head) ?? 0
    const key = r.kind === 'sub' ? `sub:${r.from}>${r.head}` : r.kind === 'transitive' ? `trans:${r.head}` : `chain:${r.head}:${n}`
    if (r.kind === 'chain') chains.set(r.head, n + 1)
    const text = r.kind === 'sub' ? `${propName(r.from)} is a sub-property of ${propName(r.head)}`
      : r.kind === 'transitive' ? `${propName(r.head)} is transitive`
        : `${r.from.map(propName).join(', then ')} gives ${propName(r.head)} (a property chain)`
    rules.push({ key, kind: r.kind, target: r.head, conId: r.conId, ok: true, why: [], rule: ruleOn(key), prop: r, text })
  }

  // unaries: a leaf class with one superclass that plays nothing
  const unaries = []
  for (const id of ids) {
    const sups = supersOf.get(id) ?? []
    if (sups.length !== 1 || !isClass(sups[0]) || (subsOf.get(id) ?? []).length || ends.get(id) || keysOf.has(id) || defined.has(id)) continue
    if (ax.unionEnds.some(u => u.members.map(rep).includes(id)) || ax.unions.some(u => rep(u.cls) === id || u.members.map(rep).includes(id))) continue
    unaries.push({ id, name: nameOf(id), super: sups[0], on: !!asUnary[id] })
  }

  const classes = ids.map(id => {
    const c = model.classes.get(id)
    const supers = supersOf.get(id) ?? []
    const root = !supers.length
    const keys = keysOf.get(id) ?? []
    let forcedIri = null
    if (!root) forcedIri = 'a subclass is identified as its superclass is'
    else if (thing.needed) forcedIri = 'every root class is below Thing, identified by IRI'
    for (const k of keys) if (forcedIri) { k.ok = false; if (!k.why.includes(forcedIri)) k.why.push(forcedIri) }
    // A qualifying key identifies the class by default (the fewest
    // properties); carrying names its nodes by the key (translate.js).
    const best = keys.filter(k => k.ok).sort((a, b) => a.parts.length - b.parts.length)[0]
    return { id, name: c.name, ot: c.ot, iri: c.ot.iri ?? null, supers, root, keys, ident: best?.id ?? 'iri', bestKey: best?.id ?? null, forcedIri,
      aliases: [...alias.keys()].filter(a => rep(a) === id) }
  })
  // a key over an object property needs its range identified first: no cycles
  const byId = new Map(classes.map(c => [c.id, c]))
  const rootOf = (cid) => (cid === RESOURCE_ID ? null : rootsOf(cid)[0] ?? cid)
  for (const c of classes) {
    if (c.ident === 'iri') continue
    const seen = new Set()
    const reach = (cid) => {
      if (seen.has(cid)) return cid === c.id
      seen.add(cid)
      const cc = byId.get(rootOf(cid)) ?? null
      if (!cc || cc.ident === 'iri') return false
      const k = cc.keys.find(x => x.id === cc.ident)
      return k.parts.some(pt => !props.get(pt.factId).data && reach(players.get(pt.factId)[1]))
    }
    const k = c.keys.find(x => x.id === c.ident)
    if (k.parts.some(pt => !props.get(pt.factId).data && reach(players.get(pt.factId)[1]))) c.ident = 'iri'
  }
  const propList = [...props.values()].map(p => ({ id: p.fact.id, name: p.name, data: p.data, players: players.get(p.fact.id) }))
  return { classes, unionTypes: [...unionById.values()], fromIndividuals, dropped, props: propList, pairs, rules, unaries, reifiable, reified, sameAs, added, thing,
    model, supersOf, ancestors, rootOf, rep, resolve, mergedInto, playersOf: (id) => players.get(id), functionalAt, mandatoryAt, nameOf, isClass }
}

// the types a rule tree reads in type atoms
function typesRead(t, out = new Set()) {
  if (t == null || typeof t !== 'object') return out
  if (Array.isArray(t)) { t.forEach(x => typesRead(x, out)); return out }
  if (t.t === 'type') out.add(t.typeId)
  for (const v of Object.values(t)) if (v && typeof v === 'object') typesRead(v, out)
  return out
}
const readsType = (t, C, rep) => [...typesRead(t)].some(x => rep(x) === C)

const sameParts = (a, b) => a.length === b.length && a.every((x, i) => x.factId === b[i].factId && x.end === b[i].end)

// ── Derive ───────────────────────────────────────────────────────────────────

// deriveOrmSchema(state, rdfSchemaId, { schemaId, ident, merge, asConstraints, unaries, reify, mappingName })
//   → { objectTypes, facts, subtypes, constraints, diagram, mapping, log, stats }
// ident: { classId: 'iri' | keyConstraintId } overrides the defaults; the
// others are analyseRdf's options.
export function deriveOrmSchema(state, rdfSchemaId, { schemaId = null, ident = {}, merge = {}, asConstraints = {}, unaries = {}, reify = {}, mappingName = null } = {}) {
  const log = []
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })
  const an = analyseRdf(state, rdfSchemaId, { merge, asConstraints, unaries, reify })
  const { model } = an
  const rdfOt = new Map((state.objectTypes ?? []).filter(o => o.schemaId === rdfSchemaId).map(o => [o.id, o]))
  const rdfSchema = (state.schemas ?? []).find(x => x.id === rdfSchemaId)
  const clsById = new Map(an.classes.map(c => [c.id, c]))
  const unaryOn = new Map(an.unaries.filter(u => u.on).map(u => [u.id, u]))
  const reifiedOn = new Map(an.reifiable.filter(r => r.on).map(r => [r.id, r]))

  // the identification of each root class
  for (const c of an.classes) {
    if (!c.root) continue
    const want = ident[c.id] ?? c.ident
    const k = want !== 'iri' ? c.keys.find(x => x.id === want) : null
    if (want !== 'iri' && !k?.ok) {
      if (k) warn(`${c.name} keeps its IRI: its key (${k.label}) does not identify it here (${k.why.join('; ')})`)
      c.chosen = 'iri'
    } else c.chosen = want
    c.key = c.chosen === 'iri' || reifiedOn.has(c.id) ? null : k
    if (reifiedOn.has(c.id)) c.chosen = 'reified'
  }
  // (a choice may make a cycle of keys through object properties: those keep the IRI)
  for (const c of an.classes) {
    if (!c.key) continue
    const seen = new Set()
    const reach = (cid) => {
      if (cid === c.id) return true
      if (seen.has(cid) || cid === RESOURCE_ID) return false
      seen.add(cid)
      const r = clsById.get(an.rootOf(cid))
      return !!r?.key && r.key.parts.some(pt => !model.props.get(pt.factId).data && reach(an.playersOf(pt.factId)[1]))
    }
    if (c.key.parts.some(pt => !model.props.get(pt.factId).data && reach(an.playersOf(pt.factId)[1]))) {
      warn(`${c.name} keeps its IRI: its key (${c.key.label}) would identify it through itself`)
      c.chosen = 'iri'; c.key = null
    }
  }

  const objectTypes = [], facts = [], subtypes = [], constraints = []
  // names are unique per namespace; elements keep their class's or property's
  const dfltNs = rdfSchema?.namespaceId ?? null
  const names = new Map()
  const uniqueName = (n, ns = dfltNs) => {
    const k = ns ?? ''
    if (!names.has(k)) names.set(k, new Set())
    const used = names.get(k)
    let u = n
    for (let i = 2; used.has(u); i++) u = `${n}${i}`
    used.add(u)
    return u
  }
  const nsOf = (el) => (el?.namespaceId && el.namespaceId !== dfltNs ? { namespaceId: el.namespaceId } : {})

  // ── entity types ──────────────────────────────────────────────────────────
  const entityOf = new Map()   // RDF class id (Resource too, for Thing; union types) → ORM2 entity type
  const docs = (o) => Object.fromEntries(['definition', 'note', 'lexicon'].filter(k => o?.[k]).map(k => [k, o[k]]))
  let thing = null
  if (an.thing.needed) {
    thing = { ...mkEntity(0, 0), name: uniqueName('Thing'), schemaId, isIndependent: true, spreadOccurrences: true,
      definition: 'Any resource: the counterpart of the RDF schema\'s Resource, so that properties without a domain or range, and classes below two roots, have a common supertype.' }
    objectTypes.push(thing)
    entityOf.set(RESOURCE_ID, thing)
    note(`${thing.name} stands for any resource, every root type below it: ${an.thing.reasons.slice(0, 4).join('; ')}${an.thing.reasons.length > 4 ? '; …' : ''}`)
  }
  for (const c of an.classes) {
    if (unaryOn.has(c.id) || reifiedOn.has(c.id)) continue
    const src = rdfOt.get(c.id)
    const e = { ...mkEntity(0, 0), name: uniqueName(src?.name ?? c.name, src?.namespaceId ?? dfltNs), schemaId, isIndependent: true, ...nsOf(src), ...docs(src) }
    objectTypes.push(e)
    entityOf.set(c.id, e)
    for (const a of c.aliases) entityOf.set(a, e)
    c.entity = e
  }
  for (const u of an.unionTypes) {
    const e = { ...mkEntity(0, 0), name: uniqueName(u.name), schemaId, isIndependent: true,
      definition: `Whatever is ${u.members.map(an.nameOf).join(' or ')}: a union that a property's domain or range names.` }
    objectTypes.push(e)
    entityOf.set(u.id, e)
    note(`${e.name} is a union of ${u.members.map(an.nameOf).join(', ')} (the domain or range of a property); they are its subtypes.`)
  }
  for (const s of an.sameAs) note(`${an.nameOf(s.cls)} and ${model.classes.get(s.other)?.name ?? '?'} are one entity type (equivalent classes).`)
  if (an.added.length) note(`Subtype links that axioms give (besides the stated subclasses): ${an.added.slice(0, 12).map(l => `${an.nameOf(l.sub)} of ${an.nameOf(l.sup)} (${l.why})`).join('; ')}${an.added.length > 12 ? `; and ${an.added.length - 12} more` : ''}.`)
  for (const x of an.fromIndividuals) note(`${model.props.get(x.factId)?.name ?? '?'} has no ${x.end === 0 ? 'domain' : 'range'}: ${an.nameOf(x.cls)}, the least common class of the individuals that have it, plays its ${x.end === 0 ? 'first' : 'second'} role.`)
  const supersOfType = (id) => an.supersOf.get(id) ?? []
  for (const id of [...an.classes.map(c => c.id), ...an.unionTypes.map(u => u.id)]) {
    const e = entityOf.get(id)
    if (!e) continue
    const sups = supersOfType(id).length ? supersOfType(id) : thing ? [RESOURCE_ID] : []
    for (const s of sups) if (entityOf.get(s)) subtypes.push({ ...mkSubtype(e.id, entityOf.get(s).id), schemaId })
  }
  const ormRootOf = (cid) => (thing ? RESOURCE_ID : an.rootOf(cid))

  // ── value types ───────────────────────────────────────────────────────────
  const vtByKey = new Map()
  const valueType = (name, rdfVt, ns = dfltNs) => {
    const a = rdfVt?.datatypeAssignment ?? null
    const key = `${ns ?? ''}|${name}|${a?.datatypeId ?? ''}`
    if (vtByKey.has(key)) return vtByKey.get(key)
    const vt = { ...mkValue(0, 0), name: uniqueName(name, ns), schemaId, ...(ns && ns !== dfltNs ? { namespaceId: ns } : {}), datatypeAssignment: a ? { ...a, params: { ...(a.params ?? {}) } } : null }
    objectTypes.push(vt)
    vtByKey.set(key, vt)
    return vt
  }
  const entityNames = new Set(objectTypes.map(o => o.name))
  const vtName = (p) => {
    let ws = words(localOf(p.fact.iri) || p.name)
    if (ws.length > 1 && /^(has|is|get)$/i.test(ws[0])) ws = ws.slice(1)
    let n = pascal(ws) || 'Value'
    if (entityNames.has(n)) {
      const d = entityOf.get(an.playersOf(p.fact.id)[0])
      n = d && !n.startsWith(d.name) ? `${pascal(words(d.name))}${n}` : `${n}Value`
    }
    return n
  }

  // ── reference modes by IRI ────────────────────────────────────────────────
  const refFactOf = new Map()   // ORM2 root entity id → { fact, vt }
  const binary = (a, b, readingParts, extra = {}) => {
    const f = { ...mkFact(0, 0, 2), schemaId, readingParts }
    f.roles = [{ ...f.roles[0], objectTypeId: a.id }, { ...f.roles[1], objectTypeId: b.id }]
    Object.assign(f, extra)
    facts.push(f)
    return f
  }
  const iriRoots = []
  const iriRefMode = (e) => {
    const vt = { ...mkValue(0, 0), name: uniqueName(`${pascal(words(e.name))}IRI`, e.namespaceId ?? dfltNs), schemaId, ...(e.namespaceId ? { namespaceId: e.namespaceId } : {}),
      datatypeAssignment: { profileId: 'xmlschema', datatypeId: 'xs:anyURI', params: {} } }
    objectTypes.push(vt)
    const f = binary(e, vt, ['', 'has', ''], { uniqueness: [mkUniqueness([1])], preferredUniqueness: [[1]],
      alternativeReadings: [{ roleOrder: [1, 0], parts: ['', 'refers to', ''] }] })
    e.refModeName = 'IRI'
    refFactOf.set(e.id, { fact: f, vt })
    iriRoots.push(e.name)
  }
  if (thing) iriRefMode(thing)
  else {
    for (const c of an.classes) if (c.root && c.chosen === 'iri' && c.entity) iriRefMode(c.entity)
    for (const u of an.unionTypes) if (!u.supers.length) iriRefMode(entityOf.get(u.id))
  }

  // ── properties ────────────────────────────────────────────────────────────
  const factOf = new Map()   // RDF fact id → ORM2 fact (a merged property's: its inverse's)
  const revOf = new Map()    // RDF fact id → true when its facts are the ORM2 fact's read backwards
  const keyPart = new Set()  // RDF fact ids that identify (no rule)
  for (const c of an.classes) if (c.key) for (const pt of c.key.parts) keyPart.add(pt.factId)
  const reifiedPart = new Map()   // RDF fact id → { r, i }
  for (const r of reifiedOn.values()) r.key.parts.forEach((pt, i) => reifiedPart.set(pt.factId, { r, i }))
  const readingOf = (p) => {
    const rf = p.fact
    let reading = rf.readingParts ? [...rf.readingParts] : ['', p.name, '']
    if (p.data) {
      // a data property's reading: "has" unless it says more than its value
      // type's name: Book has Title, Staff member is employed since Date
      const t = (reading[1] ?? '').trim().toLowerCase()
      const fallback = `is ${words(localOf(rf.iri)).join(' ').toLowerCase()}`
      if (t === fallback || !/^(is|was|can|may|must|does)\b/.test(t)) reading = ['', 'has', '']
    } else if (!rf.readingParts?.[0] && !rf.readingParts?.[2]) {
      // the players' names taken off: Animal has gender Gender → has
      const r = entityOf.get(an.playersOf(rf.id)[1])
      const ws = String(reading[1] ?? '').split(/\s+/).filter(Boolean), rn = words(r?.name ?? '').map(w => w.toLowerCase())
      if (rn.length && ws.length > rn.length && ws.slice(-rn.length).map(w => w.toLowerCase()).join(' ') === rn.join(' '))
        reading = ['', ws.slice(0, -rn.length).join(' '), '']
    }
    return reading
  }
  const structure = (rfId, f, rev) => {
    const p = model.props.get(rfId)
    const pl = an.playersOf(rfId)
    for (const e of p.data ? [0] : [0, 1]) {
      const fe = rev ? 1 - e : e
      if (an.functionalAt(rfId, e, pl[e]) && !f.uniqueness.some(u => u.roles.length === 1 && u.roles[0] === fe)) f.uniqueness.push(mkUniqueness([fe]))
      if (pl[e] !== RESOURCE_ID && an.isClass(pl[e]) && an.mandatoryAt(rfId, e, pl[e]) && !f.roles[fe].mandatory) f.roles[fe] = withMandatoryId({ ...f.roles[fe], mandatory: true })
    }
  }
  const readingSeen = new Set()
  for (const p of model.props.values()) {
    const rf = p.fact
    if (an.mergedInto.has(rf.id) || reifiedPart.has(rf.id)) continue
    const pl = an.playersOf(rf.id)
    const a = entityOf.get(pl[0])
    let b = p.data ? null : entityOf.get(pl[1])
    if (!a || (!p.data && !b)) { warn(`${p.name} is left out: its ${!a ? 'domain' : 'range'} has no entity type`); continue }
    if (p.data) b = valueType(vtName(p), rdfOt.get(pl[1]), rf.namespaceId ?? dfltNs)
    let reading = readingOf(p)
    if (p.data && reading[1] !== 'has') {
      // the value type's name taken off: Person is hard working HardWorking → is
      const ws = String(reading[1] ?? '').split(/\s+/).filter(Boolean), rn = words(b.name).map(w => w.toLowerCase())
      if (rn.length && ws.length > rn.length && ws.slice(-rn.length).map(w => w.toLowerCase()).join(' ') === rn.join(' ')) reading = ['', ws.slice(0, -rn.length).join(' '), '']
    }
    // two properties with the same players and reading (foaf:familyName and
    // foaf:family_name): the second keeps the property's own name
    const rkey = (r) => `${a.name.toLowerCase()}|${b.name.toLowerCase()}|${r.join(' ').trim().toLowerCase()}`
    if (readingSeen.has(rkey(reading))) reading = ['', `has ${p.name}`, '']
    for (let i = 2; readingSeen.has(rkey(reading)); i++) reading = ['', `has ${p.name} ${i}`, '']
    readingSeen.add(rkey(reading))
    const f = binary(a, b, reading, { ...docs(rf), ...nsOf(rf) })
    if (rf.alternativeReadings?.length) f.alternativeReadings = rf.alternativeReadings.map(r => ({ ...r, parts: [...r.parts] }))
    structure(rf.id, f, false)
    factOf.set(rf.id, f)
  }
  // a property merged with its inverse (or an equivalent one): a reading of
  // the fact type it is merged into, its structure added
  for (const p of model.props.values()) {
    const rf = p.fact
    if (!an.mergedInto.has(rf.id)) continue
    const { id: rid, rev } = an.resolve(rf.id)
    const f = factOf.get(rid)
    if (!f) continue
    factOf.set(rf.id, f)
    if (rev) revOf.set(rf.id, true)
    const parts = p.data ? readingOf(p) : rf.readingParts ? [...rf.readingParts] : ['', p.name, '']
    // a reading the fact type has already in this order is said once
    const order = rev ? [1, 0] : [0, 1], txt = (ps) => ps.join(' ').trim().toLowerCase()
    const same = (!rev && txt(f.readingParts ?? []) === txt(parts)) || (f.alternativeReadings ?? []).some(r => r.roleOrder?.join() === order.join() && txt(r.parts) === txt(parts))
    if (!same) f.alternativeReadings = [...(f.alternativeReadings ?? []), { roleOrder: order, parts }]
    structure(rf.id, f, rev)
    note(`${p.name} is read as ${rev ? 'the inverse of' : 'the same fact type as'} ${model.props.get(rid)?.name ?? '?'}: one fact type with a reading each way.`)
  }
  for (const f of facts) if (!f.uniqueness.length) f.uniqueness.push(mkUniqueness(f.roles.map((_, i) => i)))
  // reified classes: a fact type over their key's players
  const reifiedFact = new Map()
  for (const r of reifiedOn.values()) {
    const ps = r.key.parts.map(pt => model.props.get(pt.factId))
    const pls = ps.map(p => p.data ? valueType(vtName(p), rdfOt.get(an.playersOf(p.fact.id)[1]), p.fact.namespaceId ?? dfltNs) : entityOf.get(an.playersOf(p.fact.id)[1]))
    if (pls.some(x => !x)) { warn(`${r.name} is not read as a fact type: a role of it has no player`); continue }
    const src = rdfOt.get(r.id)
    const f = { ...mkFact(0, 0, pls.length), schemaId, ...nsOf(src), ...docs(src),
      readingParts: ['', ...ps.slice(1).map((_, i) => i === 0 ? `has ${words(r.name).join(' ').toLowerCase()} with` : 'and'), ''] }
    f.roles = f.roles.map((x, i) => ({ ...x, objectTypeId: pls[i].id, roleName: ps[i].name }))
    f.uniqueness = [mkUniqueness(pls.map((_, i) => i))]
    facts.push(f)
    reifiedFact.set(r.id, f)
    note(`${r.name} has a key over ${ps.length} functional, mandatory properties of its own: it is read as a fact type of ${ps.length} roles.`)
  }
  // unaries: a leaf class as a fact type of one role, played by its superclass
  const unaryFact = new Map()
  for (const u of unaryOn.values()) {
    const sup = entityOf.get(u.super)
    if (!sup) continue
    const src = rdfOt.get(u.id)
    const f = { ...mkFact(0, 0, 1), schemaId, ...nsOf(src), ...docs(src), readingParts: ['', `is ${words(u.name).join(' ').toLowerCase()}`] }
    f.roles = [{ ...f.roles[0], objectTypeId: sup.id }]
    f.uniqueness = [mkUniqueness([0])]
    facts.push(f)
    unaryFact.set(u.id, f)
    note(`${u.name} is read as the unary fact type ${sup.name} ${f.readingParts[1]}.`)
  }

  // keys: a reference mode, or a preferred external uniqueness constraint
  for (const c of an.classes) {
    if (!c.key) continue
    const fs = c.key.parts.map(pt => factOf.get(pt.factId))
    if (fs.length === 1) {
      const f = fs[0]
      f.uniqueness = [mkUniqueness([1])]
      f.preferredUniqueness = [[1]]
      f.roles[0] = withMandatoryId({ ...f.roles[0], mandatory: false })
      if (f.roles[1] && objectTypes.find(o => o.id === f.roles[1].objectTypeId)?.kind === 'value')
        f.alternativeReadings = [...(f.alternativeReadings ?? []), { roleOrder: [1, 0], parts: ['', 'refers to', ''] }]
    } else {
      for (const f of fs) {
        if (!f.uniqueness.some(u => u.roles.length === 1 && u.roles[0] === 0)) f.uniqueness.push(mkUniqueness([0]))
        f.uniqueness = f.uniqueness.filter(u => u.roles.length === 1)
      }
      constraints.push({ ...mkConstraint('uniqueness', 0, 0), schemaId, isPreferredIdentifier: true, targetObjectTypeId: c.entity.id,
        sequences: [fs.map(f => ({ kind: 'role', factId: f.id, roleIndex: 1 }))], queries: [null] })
    }
    note(`${c.name} is identified by ${c.key.label} (its key); its IRI is dropped`)
  }

  // other keys a class plays: an alternate key (a uniqueness constraint)
  for (const c of an.classes) {
    if (!c.entity) continue
    for (const k of c.keys) {
      if (k === c.key || k.parts.some(pt => pt.end !== 0 || an.mergedInto.has(pt.factId) || an.playersOf(pt.factId)?.[0] !== c.id)) continue
      const fs = k.parts.map(pt => factOf.get(pt.factId))
      if (fs.some(f => !f)) continue
      if (fs.length === 1) {
        if (!fs[0].uniqueness.some(u => u.roles.length === 1 && u.roles[0] === 1)) fs[0].uniqueness.push(mkUniqueness([1]))
        fs[0].uniqueness = fs[0].uniqueness.filter(u => u.roles.length === 1)
      } else constraints.push({ ...mkConstraint('uniqueness', 0, 0), schemaId, isPreferredIdentifier: false, targetObjectTypeId: c.entity.id,
        sequences: [fs.map(f => ({ kind: 'role', factId: f.id, roleIndex: 1 }))], queries: [null] })
    }
  }

  // ── rules of the ORM2 schema: derived subtypes, semi-derived fact types ────
  // an axiom's formula renamed into the ORM2 schema (the mapping is one to
  // one on what it reads)
  const factRef = (rfId) => {
    const f = factOf.get(rfId)
    return f ? { id: f.id, rev: !!revOf.get(rfId) } : null
  }
  const ren = (tree, free, freeTypes = []) => toOrmRule(tree, {
    typeOf: (t) => {
      if (t === RESOURCE_ID) return thing?.id ?? null
      if (unaryFact.has(an.rep(t))) return { unary: unaryFact.get(an.rep(t)).id }
      const e = entityOf.get(t) ?? entityOf.get(an.rep(t))
      if (e) return e.id
      return model.classes.has(t) ? undefined : null
    },
    factOf: (fid, argTypes) => {
      if (fid !== IRI_FACT_ID) return factRef(fid)
      // x has IRI v: the reference mode of x's root type
      let t = argTypes[0]
      for (let k = 0; t && k < 64; k++) { const st = subtypes.find(x => x.subId === t); if (!st) break; t = st.superId }
      const rm = t && refFactOf.get(t)
      return rm ? { id: rm.fact.id, rev: false } : null
    },
    playerOf: (fid, i) => facts.find(f => f.id === fid)?.roles[i]?.objectTypeId ?? null,
    free, freeTypes,
  })
  const derivedTypes = [], semiFacts = []
  for (const r of an.rules) {
    if (!r.ok) continue
    if (r.kind === 'definition') {
      if (!r.rule) continue
      const e = entityOf.get(r.target)
      if (!e) continue
      try {
        const sup = subtypes.find(st => st.subId === e.id)?.superId
        e.derivationRule = ren(r.def.body, new Map([[r.def.x, 'subject']]), sup ? [['subject', sup]] : [])
        e.derivation = 'derived'
        derivedTypes.push(e.name)
      } catch (err) {
        if (!(err instanceof NoOrmReading)) throw err
        warn(`${e.name} stays a stored type: its definition reads ${err.message}`)
      }
    }
  }
  // semi-derived fact types: the union of the parts each rule gives
  const semiParts = new Map()   // ORM2 fact id → [{ r, body }]
  for (const r of an.rules) {
    if (r.kind === 'definition' || !r.rule) continue
    const pr = r.prop
    if (keyPart.has(pr.head) || reifiedPart.has(pr.head)) continue
    const f = factOf.get(pr.head)
    if (!f) continue
    const rev = !!revOf.get(pr.head)
    // the head's arguments, as the ORM2 fact type's roles
    const [a, b] = rev ? [pr.b, pr.a] : [pr.a, pr.b]
    const ex = pr.vars.filter(v => v.id !== pr.a && v.id !== pr.b)
    const body0 = pr.atoms.length === 1 ? pr.atoms[0] : { t: 'and', args: pr.atoms }
    const body1 = ex.reduceRight((acc, v) => ({ t: 'exists', v, body: acc }), body0)
    try {
      const body = ren(body1, new Map([[a, `role:${f.roles[0].id}`], [b, `role:${f.roles[1].id}`]]), f.roles.map(r => [`role:${r.id}`, r.objectTypeId]))
      if (!semiParts.has(f.id)) semiParts.set(f.id, [])
      semiParts.get(f.id).push({ r, body })
    } catch (err) {
      if (!(err instanceof NoOrmReading)) throw err
      warn(`${r.text}: read as a constraint, as it reads ${err.message}`)
    }
  }
  for (const [fid, parts] of semiParts) {
    const f = facts.find(x => x.id === fid)
    f.derivation = 'semiDerived'
    f.derivationRule = { extraVars: [], terms: {}, body: parts.length === 1 ? parts[0].body : { t: 'or', args: parts.map(p => p.body) } }
    semiFacts.push(`${f.readingParts?.[1] ?? fid} (${parts.map(p => p.r.kind === 'sub' ? 'a sub-property' : p.r.kind === 'transitive' ? 'its transitivity' : 'a property chain').join(', ')})`)
  }
  if (derivedTypes.length) note(`Fully derived subtypes, defined by class expressions (EquivalentClasses): ${derivedTypes.join(', ')}. The dialog can read them as constraints instead.`)
  if (semiFacts.length) note(`Semi-derived fact types, whose rules add the facts OWL infers: ${semiFacts.join('; ')}. The dialog can read them as constraints instead.`)

  // ── mapping rules ─────────────────────────────────────────────────────────
  const and = (parts) => (parts.length === 1 ? parts[0] : { t: 'and', args: parts })
  const exists = (vars, body) => vars.reduceRight((acc, v) => ({ t: 'exists', v, body: acc }), body)
  const factAtom = (factId, args) => ({ t: 'fact', factId, args })
  const typeAtom = (typeId, arg) => ({ t: 'type', typeId, arg })
  const bindAtom = (id, y) => ({ t: 'vcmp', op: '≈', left: { t: 'var', id }, right: { t: 'fv', y } })
  const scope = () => {
    let n = 0
    const ys = new Set()
    return {
      v: (typeId) => ({ id: `g${++n}`, typeId }),
      y: (name) => {
        const base = String(name).replace(/[^A-Za-z0-9_]/g, '_') || 'y'
        let y = base
        for (let i = 2; ys.has(y); i++) y = `${base}${i}`
        ys.add(y)
        return y
      },
    }
  }
  // the parts that identify RDF node x of class cls and ORM2 entity x2
  const identify = (sc, x, x2, cls) => {
    const root = ormRootOf(cls)
    const rc = root === RESOURCE_ID ? null : clsById.get(root)
    if (!rc?.key) {
      const rm = refFactOf.get(entityOf.get(root).id)
      const i = sc.v(IRI_ID), w = sc.v(rm.vt.id), y = sc.y('iri')
      return { src: [exists([i], and([factAtom(IRI_FACT_ID, [x, i.id]), bindAtom(i.id, y)]))],
        tgt: [exists([w], and([factAtom(rm.fact.id, [x2, w.id]), bindAtom(w.id, y)]))] }
    }
    const src = [], tgt = []
    for (const pt of rc.key.parts) {
      const p = model.props.get(pt.factId), f = factOf.get(pt.factId)
      const v = sc.v(p.fact.roles[1].objectTypeId), w = sc.v(f.roles[1].objectTypeId)
      if (p.data) {
        const y = sc.y(localOf(p.fact.iri) || 'key')
        src.push(exists([v], and([factAtom(p.fact.id, [x, v.id]), bindAtom(v.id, y)])))
        tgt.push(exists([w], and([factAtom(f.id, [x2, w.id]), bindAtom(w.id, y)])))
      } else {
        const inner = identify(sc, v.id, w.id, an.playersOf(pt.factId)[1])
        src.push(exists([v], and([factAtom(p.fact.id, [x, v.id]), ...inner.src])))
        tgt.push(exists([w], and([factAtom(f.id, [x2, w.id]), ...inner.tgt])))
      }
    }
    return { src, tgt }
  }
  const rules = []
  const classRule = (cls, e, name = e.name, srcCls = cls) => {
    const sc = scope()
    const x = sc.v(srcCls), x2 = sc.v(e.id)
    const id = identify(sc, x.id, x2.id, cls)
    rules.push({ id: uid(), name, source: exists([x], and(id.src)), target: exists([x2], and(id.tgt)) })
  }
  if (thing) classRule(RESOURCE_ID, thing)
  for (const c of an.classes) {
    if (!c.entity || c.entity.derivation === 'derived') continue
    classRule(c.id, c.entity)
  }
  // a union type: one rule per member (its instances are the members')
  for (const u of an.unionTypes) for (const m of u.members) if (entityOf.get(m)?.derivation !== 'derived') classRule(m, entityOf.get(u.id), `${entityOf.get(u.id).name} (${an.nameOf(m)})`)
  // a unary: ∃x:C id(x) ⟺ ∃x':S (U(x') ∧ id'(x'))
  for (const u of unaryOn.values()) {
    const f = unaryFact.get(u.id)
    if (!f) continue
    const sc = scope()
    const x = sc.v(u.id), x2 = sc.v(f.roles[0].objectTypeId)
    const id = identify(sc, x.id, x2.id, u.super)
    rules.push({ id: uid(), name: `${u.name} (unary)`, source: exists([x], and(id.src)), target: exists([x2], and([factAtom(f.id, [x2.id]), ...id.tgt])) })
  }
  // a reified class: R{r1 = y1, …} ⟺ F(y1', …)
  for (const r of reifiedOn.values()) {
    const f = reifiedFact.get(r.id)
    if (!f) continue
    const sc = scope()
    const x = sc.v(r.id)
    const src = [], tgt = [], vs = [], ws = []
    r.key.parts.forEach((pt, i) => {
      const p = model.props.get(pt.factId)
      const v = sc.v(p.fact.roles[1].objectTypeId), w = sc.v(f.roles[i].objectTypeId)
      vs.push(v); ws.push(w)
      src.push(factAtom(p.fact.id, [x.id, v.id]))
      if (p.data) { const y = sc.y(localOf(p.fact.iri) || 'value'); src.push(bindAtom(v.id, y)); tgt.push(bindAtom(w.id, y)) }
      else { const inner = identify(sc, v.id, w.id, an.playersOf(pt.factId)[1]); src.push(...inner.src); tgt.push(...inner.tgt) }
    })
    rules.push({ id: uid(), name: r.name, source: exists([x, ...vs], and(src)), target: exists(ws, and([factAtom(f.id, ws.map(w => w.id)), ...tgt])) })
  }
  for (const p of model.props.values()) {
    const f = factOf.get(p.fact.id)
    if (!f || keyPart.has(p.fact.id) || reifiedPart.has(p.fact.id)) continue
    const rev = !!revOf.get(p.fact.id)
    const sc = scope()
    const [d, r] = an.playersOf(p.fact.id)
    const x = sc.v(p.fact.roles[0].objectTypeId), x2 = sc.v(f.roles[rev ? 1 : 0].objectTypeId)
    const y = sc.v(p.fact.roles[1].objectTypeId), y2 = sc.v(f.roles[rev ? 0 : 1].objectTypeId)
    const ix = identify(sc, x.id, x2.id, d)
    const ord = (a, b) => (rev ? [b, a] : [a, b])
    let src, tgt
    if (p.data) {
      const fv = sc.y(localOf(p.fact.iri) || 'value')
      src = exists([x, y], and([factAtom(p.fact.id, [x.id, y.id]), bindAtom(y.id, fv), ...ix.src]))
      tgt = exists([x2, y2], and([factAtom(f.id, ord(x2.id, y2.id)), bindAtom(y2.id, fv), ...ix.tgt]))
    } else {
      const iy = identify(sc, y.id, y2.id, r)
      src = exists([x, y], and([factAtom(p.fact.id, [x.id, y.id]), ...ix.src, ...iy.src]))
      tgt = exists([x2, y2], and([factAtom(f.id, ord(x2.id, y2.id)), ...ix.tgt, ...iy.tgt]))
    }
    rules.push({ id: uid(), name: p.name, source: src, target: tgt })
  }
  const mapping = { ...mkMapping(mappingName ?? 'Mapping', rdfSchemaId, schemaId), rules }

  if (iriRoots.length) note(`Referred to by IRI (a reference mode): ${iriRoots.join(', ')}; their subtypes too`)
  const diagram = gridDiagram({ objectTypes, facts, subtypes, constraints, schemaId, refFactOf })
  const stats = {
    entityTypes: objectTypes.filter(o => o.kind === 'entity').length, valueTypes: objectTypes.filter(o => o.kind === 'value').length,
    factTypes: facts.length, subtypes: subtypes.length, keys: an.classes.filter(c => c.key).length, rules: rules.length, thing: !!thing,
    derived: derivedTypes.length, semiDerived: semiFacts.length,
  }
  return { objectTypes, facts, subtypes, constraints, diagram, mapping, log, stats }
}

// ── Diagram ──────────────────────────────────────────────────────────────────

// Every element on one diagram, on a plain grid (the store's caller lays it
// out with the ORM2 auto layout); reference modes drawn as "(.ref)".
function gridDiagram({ objectTypes, facts, subtypes, constraints, schemaId, refFactOf }) {
  let d = mkDiagram('Main', schemaId)
  const refVts = new Set([...refFactOf.values()].map(r => r.vt.id)), refFacts = new Set([...refFactOf.values()].map(r => r.fact.id))
  const occOf = new Map()
  const occs = []
  let i = 0
  const place = (el) => {
    const x = 120 + (i % 8) * 220, y = 100 + Math.floor(i / 8) * 140
    i++
    el.x = x; el.y = y
    const o = mkOcc(el.id, x, y)
    occs.push(o); occOf.set(el.id, o)
  }
  for (const o of objectTypes) if (!refVts.has(o.id)) place(o)
  for (const f of facts) if (!refFacts.has(f.id)) place(f)
  d.occurrences = occs
  for (const [entityId, r] of refFactOf) {
    const e = objectTypes.find(o => o.id === entityId)
    r.vt.x = e.x + 160; r.vt.y = e.y; r.fact.x = e.x + 80; r.fact.y = e.y
    d = addOwnedRefModeOccsIfAbsent(d, entityId, r.vt.id, r.vt.x, r.vt.y, r.fact.id, r.fact.x, r.fact.y, 1)
  }
  d.subtypeOccurrences = subtypes.map(st => st.id)
  d.subtypeEndpointOccs = Object.fromEntries(subtypes.map(st => [st.id, [{ subOccId: occOf.get(st.subId).id, superOccId: occOf.get(st.superId).id }]]))
  d.constraintOccurrences = constraints.map(c => {
    const fs = c.sequences[0].map(m => facts.find(f => f.id === m.factId))
    c.x = Math.round(fs.reduce((s, f) => s + f.x, 0) / fs.length); c.y = Math.round(fs.reduce((s, f) => s + f.y, 0) / fs.length) - 40
    return { id: `cocc_${uid()}`, schemaConstraintId: c.id, x: c.x, y: c.y, roleOccurrenceRefs: {}, queryOccurrenceRefs: {} }
  })
  return d
}
