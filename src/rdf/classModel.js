// The class diagram of an RDF schema (stage 2 of docs/logic/owl-profile.tex,
// Section sec:notation): what each class box, property row, property line,
// subclass link and constraint node shows, read from the schema itself
// (encoding G: classes are entity types below Resource, properties binary
// fact types, every axiom and shape a formula constraint keeping owlSource).
//
// Nothing here is stored: the reading is of the constraints' formulas, so a
// saved RDF schema draws the same as a fresh import. A constraint whose
// formula is one of the shapes below is drawn in the boxes and lines (it is
// "absorbed"); every other one is a constraint node.
//
//   ∀x∀y (p(x, y) → C(x))              p sits at C (a domain)
//   ∀x∀y (p(x, y) → D(y))              p's values are Ds (a range: line to D)
//   ∀x:C ∃y p(x, y)                     at least one value at C
//   ∀x:C ∃^{op n} y p(x, y)             a multiplicity at C
//   ∀x:C ¬∃y p(x, y)                    none at C
//   ∀x:C ∀y (p(x, y) → ψ(y))            values at C: a class D, or a list or
//                                        range of data values
//   ∀x∀y (p(x, y) → ∃^{≤1} y' p(x, y')) functional (at every place of p)
//   ∀x∀y (p(x, y) → ∃^{≤1} x' p(x', y)) inverse functional
//   ∀x:C∀x2:C (∃y (p(x,y) ∧ p(x2,y)) → x = x2)   a key on p at C
//   ∀x (C(x) ↔ D(x))                    an equivalence badge on C
//   ∀x:C D(x), D a superclass of C      the subclass link (shapes' sh:class)
// with x's role taken by the other end when the fact atom is p(y, x) (an
// inverse path: the multiplicity at the far end of the line).
//
// Each item keeps the source of its constraint: 'o' (the ontology), 's' (the
// shapes) or 'b' (both), so a view (Both | Ontology | Shapes) shows the items
// of its sources and nothing moves (classView).

import { RESOURCE_ID, IRI_FACT_ID } from './encodingG.js'
import { asGraphical } from '../mapping/recognise.js'
import { shortIri } from './sourceLabel.js'

export const RDF_VIEWS = ['both', 'ontology', 'shapes']
export const ANY = '0..*'
const srcOf = (c) => c?.owlSource?.kind === 'axiom' ? 'o' : c?.owlSource?.kind === 'shape' ? 's' : 'b'
export const shownIn = (src, view) => view === 'both' || src === 'b' || (view === 'ontology' ? src === 'o' : src === 's')

// ── reading the formulas ────────────────────────────────────────────────────

const conj = (n) => n?.t === 'and' ? n.args.flatMap(conj) : [n]
const isTrue = (n) => n?.t === 'true' || (n?.t === 'and' && n.args.every(isTrue)) || (n?.t === 'iff' && isTrue(n.left) && isTrue(n.right))
// the other argument of a binary fact atom with x as one of its arguments
const factAt = (n, x) => {
  if (n?.t !== 'fact' || n.args?.length !== 2) return null
  const i = n.args.indexOf(x)
  if (i < 0 || n.args[1 - i] === x) return null
  return { factId: n.factId, end: i, other: n.args[1 - i] }
}
// a list or range of data values said of variable y: [{ op, text }]
function valueCond(n, y) {
  const parts = n?.t === 'and' ? n.args : [n]
  const out = []
  for (const p of parts) {
    if (p?.t === 'vcmp' && p.left?.t === 'var' && p.left.id === y && p.right?.t === 'const') out.push({ op: p.op, text: p.right.text })
    else if (p?.t === 'or' && p.args.every(a => a?.t === 'vcmp' && a.op === '≈' && a.left?.t === 'var' && a.left.id === y && a.right?.t === 'const'))
      out.push({ op: 'in', texts: p.args.map(a => a.right.text) })
    else return null
  }
  return out.length ? out : null
}

// What a constraint's formula says, as diagram items, or null when it is not
// one of the shapes the diagram draws (then it is a node).
export function readItems(rule) {
  if (rule?.t === 'and') {
    const out = []
    for (const a of rule.args) { const its = readItems(a); if (!its) return null; out.push(...its) }
    return out
  }
  const vars = []
  let n = rule
  while (n?.t === 'forall') { vars.push(n.v); n = n.body }
  if (!vars.length || !n) return null
  if (isTrue(n)) return []
  if (vars.length === 1) {
    const x = vars[0]
    // ∀x (C(x) ↔ D(x)): an equivalence of named classes
    if (n.t === 'iff' && n.left?.t === 'type' && n.right?.t === 'type' && n.left.arg === x.id && n.right.arg === x.id)
      return [{ kind: 'equiv', cls: n.left.typeId, other: n.right.typeId }, { kind: 'equiv', cls: n.right.typeId, other: n.left.typeId }]
    const items = []
    for (const p of conj(n)) {
      const it = classPart(p, x)
      if (!it) return null
      items.push(...it)
    }
    return items
  }
  if (vars.length === 2 && n.t === 'implies') {
    const [x, y] = vars
    // a key: ∀x x2 (∃v (p(x, v) ∧ p(x2, v)) ∧ … → x = x2)
    if (n.right?.t === 'cmp' && n.right.op === '=' && x.typeId === y.typeId) {
      const facts = []
      for (const p of conj(n.left)) {
        if (p?.t !== 'exists') return null
        const b = conj(p.body)
        if (b.length !== 2) return null
        const a1 = factAt(b[0], x.id), a2 = factAt(b[1], y.id)
        if (!a1 || !a2 || a1.factId !== a2.factId || a1.end !== a2.end || a1.other !== p.v.id || a2.other !== p.v.id) return null
        facts.push({ factId: a1.factId, end: a1.end })
      }
      if (facts.length !== 1) return null   // a key over several properties is a node
      return [{ kind: 'key', cls: x.typeId, ...facts[0] }]
    }
    const a = factAt(n.left, x.id)
    if (!a || a.other !== y.id) return null
    const items = []
    for (const p of conj(n.right)) {
      if (isTrue(p)) continue
      // the domain or the range
      const subj = a.end === 0 ? x : y, obj = a.end === 0 ? y : x
      if (p?.t === 'type' && (p.arg === subj.id || p.arg === obj.id)) {
        items.push({ kind: p.arg === subj.id ? 'domain' : 'range', factId: a.factId, target: p.typeId, all: true })
        continue
      }
      // an inverse (one direction of owl:inverseOf)
      if (p?.t === 'fact' && p.factId !== a.factId && p.args?.length === 2 && p.args[0] === n.left.args[1] && p.args[1] === n.left.args[0]) {
        items.push({ kind: 'inverse', factId: a.factId, other: p.factId, all: true })
        continue
      }
      // functional, inverse functional
      if (p?.t === 'count' && p.op === '≤' && p.n === 1) {
        const b = p.body
        if (b?.t === 'fact' && b.factId === a.factId) {
          const keepsX = b.args.includes(x.id), keepsY = b.args.includes(y.id)
          if (keepsX && !keepsY && b.args.includes(p.v.id)) { items.push({ kind: 'max', n: 1, factId: a.factId, end: b.args.indexOf(x.id), all: true }); continue }
          if (keepsY && !keepsX && b.args.includes(p.v.id)) { items.push({ kind: 'max', n: 1, factId: a.factId, end: 1 - b.args.indexOf(y.id), all: true }); continue }
        }
        return null
      }
      // values at x's class
      const vs = valueCond(p, y.id)
      if (vs && a.end === 0) { items.push({ kind: 'values', factId: a.factId, end: 0, cls: x.typeId, values: vs }); continue }
      return null
    }
    return items
  }
  return null
}

// one conjunct of ∀x:C φ
function classPart(p, x) {
  const C = x.typeId
  if (isTrue(p)) return []
  if (p.t === 'type' && p.arg === x.id) return [{ kind: 'isa', cls: C, other: p.typeId }]
  if (p.t === 'exists') {
    const a = factAt(p.body, x.id)
    if (a && a.other === p.v.id) return [{ kind: 'min', n: 1, factId: a.factId, end: a.end, cls: C }]
    // ∃y (p(x, y) ∧ D(y)): a qualified existential, a line to D
    const b = conj(p.body)
    if (b.length === 2) {
      const [f, t] = b[0]?.t === 'fact' ? b : [b[1], b[0]]
      const q = factAt(f, x.id)
      if (q && q.other === p.v.id && t?.t === 'type' && t.arg === p.v.id)
        return [{ kind: 'some', factId: q.factId, end: q.end, cls: C, target: t.typeId }]
    }
    return null
  }
  if (p.t === 'not' && p.arg?.t === 'exists') {
    const a = factAt(p.arg.body, x.id)
    if (a && a.other === p.arg.v.id) return [{ kind: 'max', n: 0, factId: a.factId, end: a.end, cls: C }]
    return null
  }
  if (p.t === 'count') {
    const a = factAt(p.body, x.id)
    if (!a || a.other !== p.v.id) return null
    if (p.op === '≥') return [{ kind: 'min', n: p.n, factId: a.factId, end: a.end, cls: C }]
    if (p.op === '>') return [{ kind: 'min', n: p.n + 1, factId: a.factId, end: a.end, cls: C }]
    if (p.op === '≤') return [{ kind: 'max', n: p.n, factId: a.factId, end: a.end, cls: C }]
    if (p.op === '<') return [{ kind: 'max', n: p.n - 1, factId: a.factId, end: a.end, cls: C }]
    if (p.op === '=') return [{ kind: 'min', n: p.n, factId: a.factId, end: a.end, cls: C }, { kind: 'max', n: p.n, factId: a.factId, end: a.end, cls: C }]
    if (p.op === '..') return [{ kind: 'min', n: p.n, factId: a.factId, end: a.end, cls: C }, { kind: 'max', n: p.m, factId: a.factId, end: a.end, cls: C }]
    return null
  }
  if (p.t === 'forall' && p.body?.t === 'implies') {
    const a = factAt(p.body.left, x.id)
    if (!a || a.other !== p.v.id) return null
    const r = p.body.right
    if (r?.t === 'type' && r.arg === p.v.id) return [{ kind: 'range', factId: a.factId, end: a.end, cls: C, target: r.typeId }]
    const vs = valueCond(r, p.v.id)
    if (vs) return [{ kind: 'values', factId: a.factId, end: a.end, cls: C, values: vs }]
    return null
  }
  return null
}

// ── the kind of a node ──────────────────────────────────────────────────────

const usesOf = (n, out = new Set()) => {
  if (!n || typeof n !== 'object') return out
  if (n.t === 'tc' || n.t === 'agg' || n.t === 'count') out.add(n.t)
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) v.forEach(x => usesOf(x, out))
    else if (v && typeof v === 'object') usesOf(v, out)
  }
  return out
}
// the glyph of a node: the graphical constraint the formula has the shape of,
// else what it uses (assertionKind of relational/erdAssertions.js, on rules)
export function nodeKind(rule) {
  let g = null
  try { g = asGraphical(rule) } catch { g = null }
  if (g) return { kind: g.constraintType, operator: g.operator ?? null, frequency: g.frequency ?? null }
  const u = usesOf(rule)
  let k = rule
  while (k?.t === 'forall') k = k.body
  if (k?.t === 'implies' && k.right?.t === 'cmp' && k.right.op === '=') return { kind: 'uniqueness' }
  if (u.has('tc')) return { kind: 'ring' }
  if (u.has('agg')) return { kind: 'aggregate' }
  // ∀x (A(x) → ¬B(x)), ∀x ¬(A ∧ B): disjoint classes
  let n = rule
  while (n?.t === 'forall') n = n.body
  const parts = conj(n)
  if (parts.length && parts.every(p => p?.t === 'not' && p.arg?.t === 'and')) return { kind: 'exclusion' }
  if (n?.t === 'or') return { kind: 'inclusiveOr' }
  if (u.has('count')) return { kind: 'frequency' }
  return { kind: 'formula' }
}

// The classes and properties a node's formula reads, each constrained (its
// atoms occur negatively: more of them can break it) or referenced (only
// positively). Rule trees.
export function nodeReads(rule) {
  const types = new Map(), facts = new Map()
  const mark = (m, id, p) => {
    if (!m.has(id)) m.set(id, new Set())
    if (p === 0) { m.get(id).add(1); m.get(id).add(-1) } else m.get(id).add(p)
  }
  // a variable's own type is read only when no type atom says what it is
  // (∀x:Agent ¬(Person(x) ∧ Organization(x)) reads Person and Organization)
  const typed = new Set()
  const scan = (n) => { if (!n || typeof n !== 'object') return; if (n.t === 'type') typed.add(n.arg); for (const v of Object.values(n)) { if (Array.isArray(v)) v.forEach(scan); else if (v && typeof v === 'object') scan(v) } }
  scan(rule)
  const varType = (v, p) => { if (!typed.has(v.id)) mark(types, v.typeId, p) }
  const go = (n, p) => {
    if (!n || typeof n !== 'object') return
    switch (n.t) {
      case 'fact': mark(facts, n.factId, p); return
      case 'type': mark(types, n.typeId, p); return
      case 'forall': varType(n.v, -p); go(n.body, p); return
      case 'exists': varType(n.v, p); go(n.body, p); return
      case 'not': go(n.arg, -p); return
      case 'implies': go(n.left, -p); go(n.right, p); return
      case 'iff': go(n.left, 0); go(n.right, 0); return
      case 'and': case 'or': (n.args ?? []).forEach(a => go(a, p)); return
      case 'count': { const q = n.op === '≤' || n.op === '<' ? -p : n.op === '≥' || n.op === '>' ? p : 0; varType(n.v, q); go(n.body, q); return }
      default: for (const v of Object.values(n)) { if (Array.isArray(v)) v.forEach(x => go(x, 0)); else if (v && typeof v === 'object') go(v, 0) }
    }
  }
  go(rule, 1)
  const role = (s) => s.has(-1) ? 'constrained' : 'referenced'
  return { types: [...types].map(([id, s]) => ({ id, role: role(s) })), facts: [...facts].map(([id, s]) => ({ id, role: role(s) })) }
}

// ── the model ───────────────────────────────────────────────────────────────

const cache = new WeakMap()   // constraints array → Map(schemaId → model)

// rdfClassModel(state, schemaId) → {
//   classes: Map(typeId → { id, ot, name }),
//   props: Map(factId → { fact, name, data }),
//   items: [{ ...item, src, cid }],            the absorbed constraints' items
//   nodes: [{ id, c, src, deontic, kind…, reads }],
//   links: [{ id, sub, sup, src }],           subclass links (not to Resource)
//   isa: Set('sub>sup') }
export function rdfClassModel(state, schemaId) {
  let per = cache.get(state.constraints)
  if (per?.has(schemaId)) {
    const m = per.get(schemaId)
    if (m.objectTypes === state.objectTypes && m.facts === state.facts && m.subtypes === state.subtypes && m.namespaces === state.namespaces) return m
  }
  const schema = state.schemas?.find(s => s.id === schemaId)
  const nss = state.namespaces ?? []
  const dflt = schema?.namespaceId ?? null
  const mine = (x) => (x.schemaId ?? null) === schemaId || (!x.schemaId && (state.schemas?.length ?? 1) <= 1)
  const classes = new Map(), props = new Map()
  for (const ot of state.objectTypes) if (mine(ot) && ot.kind === 'entity') classes.set(ot.id, { id: ot.id, ot, name: ot.iri && ot.namespaceId && ot.namespaceId !== dflt ? shortIri(ot.iri, nss, dflt) : ot.name })
  const otById = new Map(state.objectTypes.map(o => [o.id, o]))
  for (const f of state.facts) {
    if (!mine(f) || f.id === IRI_FACT_ID || f.roles?.length !== 2) continue
    const name = f.iri ? shortIri(f.iri, nss, dflt) : (f.readingParts?.[1] ?? f.id)
    props.set(f.id, { fact: f, name, data: otById.get(f.roles[1].objectTypeId)?.kind === 'value' })
  }
  const links = [], isa = new Set()
  for (const st of state.subtypes ?? []) {
    if (!classes.has(st.subId) || !classes.has(st.superId)) continue
    isa.add(`${st.subId}>${st.superId}`)
    if (st.superId === RESOURCE_ID) continue
    links.push({ id: st.id, sub: st.subId, sup: st.superId, src: st.owlSource ? 'o' : 'b' })
  }
  const items = [], nodes = []
  for (const c of state.constraints) {
    if (!mine(c) || c.constraintType !== 'formula' || !c.rule) continue
    const src = srcOf(c)
    let its = c.deontic ? null : readItems(c.rule)
    // a shape's sh:class of a class's own superclass is the subclass link;
    // another sh:class is a node
    if (its?.some(i => i.kind === 'isa' && !superOf(state, i.cls, i.other))) its = null
    if (its?.some(i => i.factId && !props.has(i.factId))) its = null
    if (its) { for (const i of its) items.push({ ...i, src, cid: c.id }); continue }
    nodes.push({ id: c.id, c, src, deontic: !!c.deontic, ...nodeKind(c.rule), reads: nodeReads(c.rule) })
  }
  // classes drawn only as an equivalence badge on another class (another
  // vocabulary's: schema:Person on foaf:Person) get no box
  const used = new Set()
  for (const i of items) { if (i.kind === 'equiv') continue; for (const k of ['cls', 'target', 'other']) if (i[k]) used.add(i[k]) }
  for (const p of props.values()) p.fact.roles.forEach(r => used.add(r.objectTypeId))
  for (const l of links) { used.add(l.sub); used.add(l.sup) }
  for (const n of nodes) n.reads.types.forEach(t => used.add(t.id))
  const badgeOnly = new Set(items.filter(i => i.kind === 'equiv' && !used.has(i.other) && used.has(i.cls)).map(i => i.other))
  const m = { badgeOnly, objectTypes: state.objectTypes, facts: state.facts, subtypes: state.subtypes, namespaces: state.namespaces, classes, props, items, nodes, links, isa }
  if (!per) { per = new Map(); cache.set(state.constraints, per) }
  per.set(schemaId, m)
  return m
}

function superOf(state, a, b) {
  const seen = new Set([a]), st = [a]
  while (st.length) {
    const t = st.pop()
    if (t === b) return true
    for (const s of state.subtypes ?? []) if (s.subId === t && !seen.has(s.superId)) { seen.add(s.superId); st.push(s.superId) }
  }
  return false
}

// ── one view ────────────────────────────────────────────────────────────────

// multiplicity text from the items of one end: '' when nothing is said
function multText(its) {
  const mins = its.filter(i => i.kind === 'min').map(i => i.n)
  const maxs = its.filter(i => i.kind === 'max').map(i => i.n)
  if (!mins.length && !maxs.length) return ''
  const lo = mins.length ? Math.max(...mins) : 0
  const hi = maxs.length ? Math.min(...maxs) : Infinity
  if (lo === hi) return `${lo}`
  return `${lo}..${hi === Infinity ? '*' : hi}`
}
function valuesText(its) {
  const vs = its.flatMap(i => i.values)
  if (!vs.length) return ''
  const ins = vs.filter(v => v.op === 'in')
  if (ins.length) { const t = ins[0].texts; return `{${t.slice(0, 3).join(', ')}${t.length > 3 ? ', …' : ''}}` }
  const lo = vs.find(v => v.op === '≥' || v.op === '>'), hi = vs.find(v => v.op === '≤' || v.op === '<')
  if (lo && hi && lo.op === '≥' && hi.op === '≤') return `${lo.text}..${hi.text}`
  return vs.map(v => `${v.op}${v.text}`).join(' ')
}

// What the diagram draws in one view:
// { boxes: Map(classId → { id, name, rows: [{ factId, name, type, mult, values, key, srcMark }], badges, faint }),
//   lines: [{ key, factId, name, from, to, multFrom, multTo, srcMark }],
//   links, nodes }
// Every class with an occurrence is a box in every view (the layout is the
// same); a box with nothing of this view's sources is faint. srcMark: 's'
// where the Both view shows what only the shapes say (it differs from the
// Ontology view's text).
export function classView(model, view, shown = null) {
  const vis = (i) => shownIn(i.src, view)
  const ont = (i) => shownIn(i.src, 'ontology')
  // places of properties: (fact, class, end 0) for forward rows and lines,
  // from domains and items at a class; inverse items at the far end
  const placesOf = new Map()   // factId → Map(classId → { src set })
  const place = (fid, cls, src) => {
    if (!placesOf.has(fid)) placesOf.set(fid, new Map())
    const m = placesOf.get(fid)
    if (!m.has(cls)) m.set(cls, new Set())
    m.get(cls).add(src)
  }
  for (const i of model.items) {
    if (!i.factId || i.kind === 'key' || (!i.cls && i.kind !== 'domain')) continue
    if (i.kind === 'some') continue
    if (i.kind === 'domain') { place(i.factId, i.target, i.src); continue }
    if (i.all) continue
    else if ((i.end ?? 0) === 0) place(i.factId, i.cls, i.src)
  }
  for (const [fid, p] of model.props) {
    const pl = p.fact.roles[0].objectTypeId
    if (pl !== RESOURCE_ID) place(fid, pl, 'o')
    if (!placesOf.has(fid)) place(fid, pl, 'b')
  }
  const inView = (srcs) => [...srcs].some(s => shownIn(s, view))
  const itemsAt = (fid, cls, end, pred = vis) => model.items.filter(i => i.factId === fid && pred(i) && (i.end ?? 0) === end && (i.all || i.cls === cls))
  // the far class of a forward place: a range said at that class, else one
  // said of the property, else the fact's second player
  const targetOf = (fid, cls, pred = vis) => {
    const at = model.items.find(i => i.kind === 'range' && !i.all && i.factId === fid && i.cls === cls && (i.end ?? 0) === 0 && pred(i))
    if (at) return at.target
    const all = model.items.find(i => i.kind === 'range' && i.all && i.factId === fid && pred(i))
    return all?.target ?? model.props.get(fid).fact.roles[1].objectTypeId
  }
  const boxes = new Map()
  const box = (id) => {
    if (!boxes.has(id)) {
      const c = model.classes.get(id)
      boxes.set(id, { id, name: c?.name ?? id, rows: [], badges: [], lit: view === 'both' })
    }
    return boxes.get(id)
  }
  for (const id of model.classes.keys()) if (id !== RESOURCE_ID && !model.badgeOnly.has(id) && (!shown || shown.has(id))) box(id)
  const lines = []
  const shownBox = (id) => !shown || shown.has(id) || id === RESOURCE_ID
  for (const [fid, places] of placesOf) {
    const p = model.props.get(fid)
    if (!p) continue
    for (const [cls, srcs] of places) {
      if (!inView(srcs) || !shownBox(cls)) continue
      const near = itemsAt(fid, cls, 0)
      const mult = multText(near), multO = multText(itemsAt(fid, cls, 0, ont))
      const values = valuesText(near.filter(i => i.kind === 'values'))
      const valuesO = valuesText(itemsAt(fid, cls, 0, ont).filter(i => i.kind === 'values'))
      const key = model.items.some(i => i.kind === 'key' && i.factId === fid && i.cls === cls && vis(i))
      const keyO = model.items.some(i => i.kind === 'key' && i.factId === fid && i.cls === cls && ont(i))
      const b = box(cls)
      if (view === 'both' ? true : inView(srcs)) b.lit = true
      if (p.data) {
        const vt = p.fact.roles[1].objectTypeId
        b.rows.push({ factId: fid, name: p.name, type: model.objectTypes.find(o => o.id === vt)?.name ?? '',
          mult, values, key,
          shapeOnly: view === 'both' && ![...srcs].some(s => shownIn(s, 'ontology')),
          multS: view === 'both' && mult !== multO, valuesS: view === 'both' && values !== valuesO, keyS: view === 'both' && key && !keyO })
      } else {
        const to = targetOf(fid, cls)
        if (!shownBox(to)) continue
        const multFrom = multText(itemsAt(fid, to, 1)), multFromO = multText(itemsAt(fid, to, 1, ont))
        box(to).lit ||= view === 'both' || inView(srcs)
        lines.push({ key: `${fid}@${cls}`, factId: fid, name: p.name, from: cls, to,
          multTo: mult, multFrom, multToS: view === 'both' && mult !== multO, multFromS: view === 'both' && multFrom !== multFromO,
          shapeOnly: view === 'both' && ![...srcs].some(s => shownIn(s, 'ontology')) })
      }
    }
  }
  // inverse items at a class no forward place reaches: a line from the
  // property's first player
  for (const i of model.items) {
    if ((i.end ?? 0) !== 1 || !i.cls || !vis(i) || !model.props.has(i.factId) || model.props.get(i.factId).data) continue
    if (lines.some(l => l.factId === i.factId && l.to === i.cls) || !shownBox(i.cls)) continue
    const from = model.props.get(i.factId).fact.roles[0].objectTypeId
    if (!shownBox(from)) continue
    box(from); box(i.cls).lit = true
    const far = itemsAt(i.factId, i.cls, 1)
    lines.push({ key: `${i.factId}@${from}>${i.cls}`, factId: i.factId, name: model.props.get(i.factId).name, from, to: i.cls,
      multTo: '', multFrom: multText(far), multFromS: view === 'both' && multText(far) !== multText(itemsAt(i.factId, i.cls, 1, ont)), shapeOnly: view === 'both' && i.src === 's' })
  }
  // qualified existentials: a line to the class the value is of, at least one
  for (const i of model.items) {
    if (i.kind !== 'some' || !vis(i) || !model.props.has(i.factId) || model.props.get(i.factId).data) continue
    const [from, to] = (i.end ?? 0) === 0 ? [i.cls, i.target] : [i.target, i.cls]
    if (!shownBox(from) || !shownBox(to) || !model.classes.has(i.target)) continue
    const end = (i.end ?? 0) === 0 ? 'multTo' : 'multFrom'
    const same = lines.find(l => l.factId === i.factId && l.from === from && l.to === to)
    const sOnly = view === 'both' && i.src === 's'
    if (same) { if (!same[end]) { same[end] = '1..*'; same[end + 'S'] = sOnly } continue }
    box(from).lit = true; box(to).lit = true
    lines.push({ key: `${i.factId}@${from}>${to}`, factId: i.factId, name: model.props.get(i.factId).name, from, to,
      multTo: '', multFrom: '', [end]: '1..*', [end + 'S']: sOnly, shapeOnly: sOnly })
  }
  // an inverse pair is one line, named both ways, when the second
  // property's line says no multiplicities of its own
  const inv = new Set(model.items.filter(i => i.kind === 'inverse' && vis(i)).map(i => `${i.factId}>${i.other}`))
  const order = [...model.props.keys()]
  for (const l of [...lines]) {
    const pair = lines.find(o => o !== l && inv.has(`${l.factId}>${o.factId}`) && inv.has(`${o.factId}>${l.factId}`) && o.from === l.to && o.to === l.from)
    if (!pair || order.indexOf(l.factId) > order.indexOf(pair.factId) || pair.multTo || pair.multFrom || !lines.includes(l)) continue
    lines.splice(lines.indexOf(pair), 1)
    l.name = `${l.name} / ${pair.name}`
    l.inverseFactId = pair.factId
  }
  for (const i of model.items) if (i.kind === 'equiv' && vis(i) && boxes.has(i.cls) && model.classes.has(i.other) && !boxes.has(i.other))
    boxes.get(i.cls).badges.push({ text: `≡ ${model.classes.get(i.other).name}`, shapeOnly: view === 'both' && i.src === 's' })
  // nothing said about an end: any number of values, written 0..* (a blank
  // would read as exactly one in UML; Jan, 2026-12-10)
  for (const l of lines) { l.multTo ||= ANY; l.multFrom ||= ANY }
  for (const b of boxes.values()) for (const r of b.rows) if (r) r.mult ||= ANY
  for (const b of boxes.values()) if (b.rows.length || b.badges.length) b.lit = true
  // nodes of this view whose classes are all shown, linked to the boxes of
  // the classes they read and of the places of the properties they read
  const nodes = []
  for (const n of model.nodes) {
    if (!shownIn(n.src, view)) continue
    const links = new Map()
    for (const t of n.reads.types) if (t.id !== RESOURCE_ID && boxes.has(t.id)) links.set(t.id, t.role)
    for (const f of n.reads.facts) {
      const places = placesOf.get(f.id)
      if (!places) continue
      for (const cls of places.keys()) if (boxes.has(cls) && !links.has(cls)) links.set(cls, f.role)
    }
    if (!links.size) continue
    if (shown && [...links.keys()].some(id => !shown.has(id))) continue
    for (const id of links.keys()) boxes.get(id).lit = true
    const nb = [...links].map(([id, role]) => ({ id, role }))
    // FOAF states each disjointness both ways: one node
    const same = n.kind === 'exclusion' && nodes.find(o => o.kind === 'exclusion' && o.deontic === n.deontic && o.boxes.length === nb.length && nb.every(b => o.boxes.some(x => x.id === b.id)))
    if (same) { (same.also ??= []).push(n.id); continue }
    nodes.push({ ...n, boxes: nb, shapeOnly: view === 'both' && n.src === 's' })
  }
  const links = model.links.filter(l => boxes.has(l.sub) && boxes.has(l.sup))
  const gens = generalisations(links, nodes, view)
  // Resource only when something sits at it
  if (boxes.has(RESOURCE_ID)) boxes.get(RESOURCE_ID).name = model.classes.get(RESOURCE_ID)?.name ?? 'Resource'
  for (const b of boxes.values()) b.faint = !b.lit
  return { boxes, lines, links, nodes: nodes.filter(n => !gens.absorbed.has(n)), gens: gens.sets.filter(g => g.members.every(id => boxes.has(id)) && boxes.has(g.sup)) }
}

// Generalisation sets (UML): subclasses of one class drawn joined into one
// arrow with a label. Alethic exclusion nodes over subclasses of one class
// give the pairs said disjoint; each clique of a greedy edge clique cover of
// them (two or more subclasses) is a {disjoint} set, and the exclusion nodes
// that lie in one clique go. An inclusive-or over a class and exactly its
// shown subclasses makes them a {complete} set (an exclusive-or {disjoint,
// complete}), merged with a {disjoint} set of the same subclasses. Gives
// { sets: [{ id, sup, members, disjoint, complete, constraintIds, shapeOnly }],
// absorbed: Set(node) }.
// ∀x (S(x) → B1(x) ∨ … ∨ Bn(x)) or ∀x (S(x) ↔ B1(x) ∨ …): S covered by
// named classes (with each Bi ⊑ S stated, as for a generalisation set, the
// ↔ says no more). Gives { sup, members } or null.
function unionCover(rule) {
  if (rule?.t !== 'forall') return null
  const x = rule.v.id, n = rule.body
  if ((n?.t !== 'implies' && n?.t !== 'iff') || n.left?.t !== 'type' || n.left.arg !== x || n.right?.t !== 'or') return null
  const ms = n.right.args.map(a => (a?.t === 'type' && a.arg === x ? a.typeId : null))
  return ms.every(Boolean) ? { sup: n.left.typeId, members: ms } : null
}

function generalisations(links, nodes, view) {
  const kids = new Map()
  for (const l of links) { if (!kids.has(l.sup)) kids.set(l.sup, []); kids.get(l.sup).push(l.sub) }
  const sets = [], absorbed = new Set()
  const pk = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`)
  const onlyShapes = (ns) => view === 'both' && ns.length > 0 && ns.every(n => n.src === 's')
  for (const [sup, k] of kids) {
    if (k.length < 2) continue
    const ks = new Set(k)
    const excl = nodes.filter(n => !n.deontic && n.kind === 'exclusion' && n.boxes.length >= 2 && n.boxes.every(b => ks.has(b.id)))
    const pairs = new Set()
    for (const n of excl) for (const a of n.boxes) for (const b of n.boxes) if (a.id < b.id) pairs.add(pk(a.id, b.id))
    const covered = new Set(), cliques = []
    for (const a of k) for (const b of k) {
      if (a >= b || !pairs.has(pk(a, b)) || covered.has(pk(a, b))) continue
      const c = [a, b]
      for (const x of k) if (!c.includes(x) && c.every(y => pairs.has(pk(x, y)))) c.push(x)
      for (const x of c) for (const y of c) if (x < y) covered.add(pk(x, y))
      cliques.push(c)
    }
    const cover = nodes.filter(n => {
      if (n.deontic) return false
      const u = unionCover(n.c?.rule)
      if (u) return u.sup === sup && u.members.length === k.length && k.every(x => u.members.includes(x))
      if (n.kind !== 'inclusiveOr' && n.kind !== 'exclusiveOr') return false
      const ids = new Set(n.boxes.map(b => b.id))
      return ids.has(sup) && ids.size === k.length + 1 && k.every(x => ids.has(x))
    })
    const xor = cover.some(n => n.kind === 'exclusiveOr')
    for (const c of cliques) {
      const cs = new Set(c)
      const used = excl.filter(n => n.boxes.every(b => cs.has(b.id)))
      used.forEach(n => absorbed.add(n))
      const whole = c.length === k.length && cover.length > 0
      if (whole) cover.forEach(n => absorbed.add(n))
      const ns = whole ? [...used, ...cover] : used
      sets.push({ id: `gen:${sup}:${sets.length}`, sup, members: c, disjoint: true, complete: whole,
        constraintIds: ns.flatMap(n => [n.c.id, ...(n.also ?? [])]), shapeOnly: onlyShapes(ns) })
    }
    if (cover.length && !cliques.some(c => c.length === k.length)) {
      cover.forEach(n => absorbed.add(n))
      sets.push({ id: `gen:${sup}:${sets.length}`, sup, members: [...k], disjoint: xor, complete: true,
        constraintIds: cover.map(n => n.c.id), shapeOnly: onlyShapes(cover) })
    }
  }
  return { sets, absorbed }
}

// the view a diagram shows: its own choice, else Shapes for a schema whose
// constraints are all from shapes, else Both
export function defaultRdfView(model) {
  const srcs = new Set([...model.items, ...model.nodes].map(i => i.src))
  return srcs.size && !srcs.has('o') && !srcs.has('b') ? 'shapes' : 'both'
}
