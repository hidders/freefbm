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
import { RESOURCE_ID, IRI_ID, IRI_FACT_ID } from './encodingG.js'
import { mkEntity, mkValue, mkFact, mkUniqueness, withMandatoryId, mkConstraint, mkDiagram, mkOcc,
  mkSubtype, uid, addOwnedRefModeOccsIfAbsent } from '../store/storeHelpers.js'
import { mkMapping } from '../mapping/mapping.js'

const words = (s) => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_\-.:/#]+/).filter(Boolean)
const pascal = (ws) => ws.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('')
const localOf = (iri) => { const s = String(iri ?? '').replace(/^.*[#/]/, ''); try { return decodeURIComponent(s) } catch { return s } }

// ── Analysis: what the dialog shows and what the choices are ────────────────

// analyseRdf(state, schemaId) → {
//   classes: [{ id, name, supers, root, keys: [{ id, label, parts, ok, why }], ident, forcedIri }],
//   props: [{ id, name, data, players }],
//   thing: { needed, reasons: [text] } }
// ident is the default identification: 'iri' or a key's id (the constraint
// that says it); a key qualifies when the class is a root, no Thing is
// needed, and each of its properties is one the class plays, functional and
// mandatory there.
export function analyseRdf(state, schemaId) {
  const model = rdfClassModel(state, schemaId)
  const mine = (x) => x.schemaId === schemaId
  const supersOf = new Map(), subsOf = new Map()
  for (const st of state.subtypes ?? []) {
    if (!mine(st) || !model.classes.has(st.subId) || !model.classes.has(st.superId) || st.superId === RESOURCE_ID) continue
    if (!supersOf.has(st.subId)) supersOf.set(st.subId, [])
    supersOf.get(st.subId).push(st.superId)
    if (!subsOf.has(st.superId)) subsOf.set(st.superId, [])
    subsOf.get(st.superId).push(st.subId)
  }
  const ancestors = (t) => {
    const out = new Set([t]), q = [t]
    while (q.length) for (const s of supersOf.get(q.pop()) ?? []) if (!out.has(s)) { out.add(s); q.push(s) }
    return out
  }
  const rootsOf = (t) => [...ancestors(t)].filter(a => !(supersOf.get(a) ?? []).length)
  const ids = [...model.classes.keys()].filter(id => id !== RESOURCE_ID)

  // Thing: a property end at Resource, or a class below two roots
  const reasons = []
  for (const p of model.props.values()) {
    const ends = p.data ? [0] : [0, 1]
    for (const e of ends) if (p.fact.roles[e].objectTypeId === RESOURCE_ID) {
      reasons.push(`${p.name} ${e === 0 ? 'has no domain' : 'has no range'} (its ${e === 0 ? 'subjects' : 'values'} may be any resource)`)
      break
    }
  }
  for (const id of ids) {
    const rs = rootsOf(id)
    if (rs.length > 1) reasons.push(`${model.classes.get(id).name} lies below ${rs.map(r => model.classes.get(r).name).join(' and ')}, which have no common superclass`)
  }
  const thing = { needed: reasons.length > 0, reasons }

  // keys
  const applies = (it, cls) => !it.cls || ancestors(cls).has(it.cls)
  const functionalAt = (factId, end, cls) => model.items.some(i => i.kind === 'max' && i.n <= 1 && i.factId === factId && i.end === end && applies(i, cls))
  const mandatoryAt = (factId, end, cls) => model.items.some(i => i.kind === 'min' && i.n >= 1 && i.factId === factId && i.end === end && i.cls && ancestors(cls).has(i.cls))
  const keysOf = new Map()
  for (const c of state.constraints ?? []) {
    if (!mine(c) || c.constraintType !== 'formula' || c.deontic || !c.rule) continue
    const k = formulaKey(c.rule)
    if (!k || !model.classes.has(k.typeId) || k.typeId === RESOURCE_ID) continue
    const why = []
    const cls = k.typeId
    for (const pt of k.parts) {
      const p = model.props.get(pt.factId)
      if (!p) { why.push('a property of another schema'); continue }
      if (pt.end !== 0) why.push(`${p.name} is read backwards`)
      else if (p.fact.roles[0].objectTypeId !== cls) why.push(`${model.classes.get(cls).name} is not ${p.name}'s domain`)
      else {
        if (!functionalAt(pt.factId, 0, cls)) why.push(`${p.name} is not functional`)
        if (!mandatoryAt(pt.factId, 0, cls)) why.push(`${p.name} is not mandatory`)
      }
    }
    if (!keysOf.has(cls)) keysOf.set(cls, [])
    if (keysOf.get(cls).some(x => sameParts(x.parts, k.parts))) continue
    keysOf.get(cls).push({ id: c.id, parts: k.parts, label: k.parts.map(pt => model.props.get(pt.factId)?.name ?? '?').join(', '), why, ok: !why.length })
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
    // (The IRI is kept by default: constraint accounting and carrying follow
    // a class's IRI; a key is offered, and identifies the class when chosen.)
    const best = keys.filter(k => k.ok).sort((a, b) => a.parts.length - b.parts.length)[0]
    return { id, name: c.name, iri: c.ot.iri ?? null, supers, root, keys, ident: 'iri', bestKey: best?.id ?? null, forcedIri }
  })
  // a key over an object property needs its range identified first: no cycles
  const byId = new Map(classes.map(c => [c.id, c]))
  const dropCycles = () => {
    for (const c of classes) {
      if (c.ident === 'iri') continue
      const seen = new Set()
      const reach = (cid) => {
        if (seen.has(cid)) return cid === c.id
        seen.add(cid)
        const cc = byId.get(rootOf(cid)) ?? null
        if (!cc || cc.ident === 'iri') return false
        const k = cc.keys.find(x => x.id === cc.ident)
        return k.parts.some(pt => { const p = model.props.get(pt.factId); return !p.data && reach(p.fact.roles[1].objectTypeId) })
      }
      const k = c.keys.find(x => x.id === c.ident)
      if (k.parts.some(pt => { const p = model.props.get(pt.factId); return !p.data && reach(p.fact.roles[1].objectTypeId) })) c.ident = 'iri'
    }
  }
  const rootOf = (cid) => (cid === RESOURCE_ID ? null : rootsOf(cid)[0] ?? cid)
  dropCycles()
  const props = [...model.props.values()].map(p => ({ id: p.fact.id, name: p.name, data: p.data, players: p.fact.roles.map(r => r.objectTypeId) }))
  return { classes, props, thing, model, supersOf, ancestors, rootOf, functionalAt, mandatoryAt }
}

const sameParts = (a, b) => a.length === b.length && a.every((x, i) => x.factId === b[i].factId && x.end === b[i].end)

// ── Derive ───────────────────────────────────────────────────────────────────

// deriveOrmSchema(state, rdfSchemaId, { schemaId, ident, mappingName })
//   → { objectTypes, facts, subtypes, constraints, diagram, mapping, log, stats }
// ident: { classId: 'iri' | keyConstraintId } overrides the defaults.
export function deriveOrmSchema(state, rdfSchemaId, { schemaId = null, ident = {}, mappingName = null } = {}) {
  const log = []
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })
  const an = analyseRdf(state, rdfSchemaId)
  const { model } = an
  const rdfOt = new Map((state.objectTypes ?? []).filter(o => o.schemaId === rdfSchemaId).map(o => [o.id, o]))
  const clsById = new Map(an.classes.map(c => [c.id, c]))

  // the identification of each root class
  for (const c of an.classes) {
    if (!c.root) continue
    const want = ident[c.id] ?? c.ident
    const k = want !== 'iri' ? c.keys.find(x => x.id === want) : null
    if (want !== 'iri' && !k?.ok) {
      if (k) warn(`${c.name} keeps its IRI: its key (${k.label}) does not identify it here (${k.why.join('; ')})`)
      c.chosen = 'iri'
    } else c.chosen = want
    c.key = c.chosen === 'iri' ? null : k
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
      return !!r?.key && r.key.parts.some(pt => !model.props.get(pt.factId).data && reach(model.props.get(pt.factId).fact.roles[1].objectTypeId))
    }
    if (c.key.parts.some(pt => !model.props.get(pt.factId).data && reach(model.props.get(pt.factId).fact.roles[1].objectTypeId))) {
      warn(`${c.name} keeps its IRI: its key (${c.key.label}) would identify it through itself`)
      c.chosen = 'iri'; c.key = null
    }
  }

  const objectTypes = [], facts = [], subtypes = [], constraints = []
  const names = new Set()
  const uniqueName = (n) => { let u = n; for (let i = 2; names.has(u); i++) u = `${n}${i}`; names.add(u); return u }

  // ── entity types ──────────────────────────────────────────────────────────
  const entityOf = new Map()   // RDF class id (Resource too, for Thing) → ORM2 entity type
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
    const src = rdfOt.get(c.id)
    const e = { ...mkEntity(0, 0), name: uniqueName(c.name), schemaId, isIndependent: true, ...docs(src) }
    objectTypes.push(e)
    entityOf.set(c.id, e)
    c.entity = e
  }
  for (const c of an.classes) {
    const sups = c.supers.length ? c.supers : thing ? [RESOURCE_ID] : []
    for (const s of sups) subtypes.push({ ...mkSubtype(c.entity.id, entityOf.get(s).id), schemaId })
  }
  const ormRootOf = (cid) => (thing ? RESOURCE_ID : an.rootOf(cid))

  // ── value types ───────────────────────────────────────────────────────────
  const vtByKey = new Map()
  const valueType = (name, rdfVt) => {
    const a = rdfVt?.datatypeAssignment ?? null
    const key = `${name}|${a?.datatypeId ?? ''}`
    if (vtByKey.has(key)) return vtByKey.get(key)
    const vt = { ...mkValue(0, 0), name: uniqueName(name), schemaId, datatypeAssignment: a ? { ...a, params: { ...(a.params ?? {}) } } : null }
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
      const d = entityOf.get(p.fact.roles[0].objectTypeId)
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
    const vt = { ...mkValue(0, 0), name: uniqueName(`${pascal(words(e.name))}IRI`), schemaId, datatypeAssignment: { profileId: 'xmlschema', datatypeId: 'xs:anyURI', params: {} } }
    objectTypes.push(vt)
    const f = binary(e, vt, ['', 'has', ''], { uniqueness: [mkUniqueness([1])], preferredUniqueness: [[1]],
      alternativeReadings: [{ roleOrder: [1, 0], parts: ['', 'refers to', ''] }] })
    e.refModeName = 'IRI'
    refFactOf.set(e.id, { fact: f, vt })
    iriRoots.push(e.name)
  }
  if (thing) iriRefMode(thing)
  else for (const c of an.classes) if (c.root && c.chosen === 'iri') iriRefMode(c.entity)

  // ── properties ────────────────────────────────────────────────────────────
  const factOf = new Map()   // RDF fact id → ORM2 fact
  const keyPart = new Set()  // RDF fact ids that identify (no rule)
  for (const c of an.classes) if (c.key) for (const pt of c.key.parts) keyPart.add(pt.factId)
  for (const p of model.props.values()) {
    const rf = p.fact
    const players = rf.roles.map(r => r.objectTypeId)
    const a = entityOf.get(players[0])
    let b = p.data ? null : entityOf.get(players[1])
    if (!a || (!p.data && !b)) { warn(`${p.name} is left out: its ${!a ? 'domain' : 'range'} has no entity type`); continue }
    if (p.data) b = valueType(vtName(p), rdfOt.get(players[1]))
    // (a data property's reading: "has" unless it says more than its value
    // type's name: Book has Title, Staff member is employed since Date)
    let reading = rf.readingParts ? [...rf.readingParts] : ['', p.name, '']
    if (p.data) {
      const t = (reading[1] ?? '').trim().toLowerCase()
      const fallback = `is ${words(localOf(rf.iri)).join(' ').toLowerCase()}`
      if (t === fallback || !/^(is|was|can|may|must|does)\b/.test(t)) reading = ['', 'has', '']
    }
    const f = binary(a, b, reading, { ...docs(rf) })
    if (rf.alternativeReadings?.length) f.alternativeReadings = rf.alternativeReadings.map(r => ({ ...r, parts: [...r.parts] }))
    // structure: functional and mandatory ends at the players
    const ends = p.data ? [0] : [0, 1]
    for (const e of ends) {
      const cls = players[e]
      if (an.functionalAt(rf.id, e, cls)) f.uniqueness.push(mkUniqueness([e]))
      if (cls !== RESOURCE_ID && an.mandatoryAt(rf.id, e, cls)) f.roles[e] = withMandatoryId({ ...f.roles[e], mandatory: true })
    }
    if (!f.uniqueness.length) f.uniqueness.push(mkUniqueness([0, 1]))
    factOf.set(rf.id, f)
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
    for (const k of c.keys) {
      if (k === c.key || k.parts.some(pt => pt.end !== 0 || model.props.get(pt.factId)?.fact.roles[0].objectTypeId !== c.id)) continue
      const fs = k.parts.map(pt => factOf.get(pt.factId))
      if (fs.some(f => !f)) continue
      if (fs.length === 1) {
        if (!fs[0].uniqueness.some(u => u.roles.length === 1 && u.roles[0] === 1)) fs[0].uniqueness.push(mkUniqueness([1]))
        fs[0].uniqueness = fs[0].uniqueness.filter(u => u.roles.length === 1)
      } else constraints.push({ ...mkConstraint('uniqueness', 0, 0), schemaId, isPreferredIdentifier: false, targetObjectTypeId: c.entity.id,
        sequences: [fs.map(f => ({ kind: 'role', factId: f.id, roleIndex: 1 }))], queries: [null] })
    }
  }

  // ── rules ─────────────────────────────────────────────────────────────────
  const and = (parts) => (parts.length === 1 ? parts[0] : { t: 'and', args: parts })
  const exists = (vars, body) => vars.reduceRight((acc, v) => ({ t: 'exists', v, body: acc }), body)
  const factAtom = (factId, args) => ({ t: 'fact', factId, args })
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
        const inner = identify(sc, v.id, w.id, p.fact.roles[1].objectTypeId)
        src.push(exists([v], and([factAtom(p.fact.id, [x, v.id]), ...inner.src])))
        tgt.push(exists([w], and([factAtom(f.id, [x2, w.id]), ...inner.tgt])))
      }
    }
    return { src, tgt }
  }
  const rules = []
  const classRule = (cls, e) => {
    const sc = scope()
    const x = sc.v(cls), x2 = sc.v(e.id)
    const id = identify(sc, x.id, x2.id, cls)
    rules.push({ id: uid(), name: e.name, source: exists([x], and(id.src)), target: exists([x2], and(id.tgt)) })
  }
  if (thing) classRule(RESOURCE_ID, thing)
  for (const c of an.classes) classRule(c.id, c.entity)
  for (const p of model.props.values()) {
    const f = factOf.get(p.fact.id)
    if (!f || keyPart.has(p.fact.id)) continue
    const sc = scope()
    const [d, r] = p.fact.roles.map(x => x.objectTypeId)
    const x = sc.v(d), x2 = sc.v(f.roles[0].objectTypeId)
    const y = sc.v(r), y2 = sc.v(f.roles[1].objectTypeId)
    const ix = identify(sc, x.id, x2.id, d)
    let src, tgt
    if (p.data) {
      const fv = sc.y(localOf(p.fact.iri) || 'value')
      src = exists([x, y], and([factAtom(p.fact.id, [x.id, y.id]), bindAtom(y.id, fv), ...ix.src]))
      tgt = exists([x2, y2], and([factAtom(f.id, [x2.id, y2.id]), bindAtom(y2.id, fv), ...ix.tgt]))
    } else {
      const iy = identify(sc, y.id, y2.id, r)
      src = exists([x, y], and([factAtom(p.fact.id, [x.id, y.id]), ...ix.src, ...iy.src]))
      tgt = exists([x2, y2], and([factAtom(f.id, [x2.id, y2.id]), ...ix.tgt, ...iy.tgt]))
    }
    rules.push({ id: uid(), name: p.name, source: src, target: tgt })
  }
  const mapping = { ...mkMapping(mappingName ?? 'Mapping', rdfSchemaId, schemaId), rules }

  if (iriRoots.length) note(`Referred to by IRI (a reference mode): ${iriRoots.join(', ')}; their subtypes too`)
  const diagram = gridDiagram({ objectTypes, facts, subtypes, constraints, schemaId, refFactOf })
  const stats = {
    entityTypes: objectTypes.filter(o => o.kind === 'entity').length, valueTypes: objectTypes.filter(o => o.kind === 'value').length,
    factTypes: facts.length, subtypes: subtypes.length, keys: an.classes.filter(c => c.key).length, rules: rules.length, thing: !!thing,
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
