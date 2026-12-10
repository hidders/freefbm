// The vocabulary of an RDF schema as the Browser, the Inspector and the record
// grid read it (stage 2b of docs/logic/owl-profile.tex): its classes, object
// and data properties, axioms and shapes, and for each class and property the
// axioms and shapes it comes from. Read from the class model
// (classModel.js), nothing stored; cached per model.

import { rdfClassModel, classView, ANY } from './classModel.js'
import { RESOURCE_ID } from './encodingG.js'
import { sourceLabel } from './sourceLabel.js'

const cache = new WeakMap()

// rdfVocabulary(state, schemaId) → {
//   classes: Map(id → { id, name, iri, supers, subs, equiv, rows, out, in, sources }),
//   props:   Map(id → { id, name, iri, data, places: [{ cls, target, mult, multInv, values, key }], inverse, sources }),
//   axioms:  [{ id, c, kind, label }], shapes: [{ … }],   (a constraint said by both is in both)
//   sourcesOf: Map(constraintId → { types: [id], facts: [id] }) }
// rows: the class's data properties (as its box shows them in Both); out/in:
// object property lines from and to it.
export function rdfVocabulary(state, schemaId) {
  const model = rdfClassModel(state, schemaId)
  if (cache.has(model)) return cache.get(model)
  const schema = state.schemas?.find(s => s.id === schemaId)
  const nss = state.namespaces ?? [], dflt = schema?.namespaceId ?? null
  const cv = classView(model, 'both')

  // which constraints say something of which element
  const said = new Map()   // element id → Set(constraint id)
  const sourcesOf = new Map()
  const say = (el, cid) => {
    if (!el) return
    if (!said.has(el)) said.set(el, new Set())
    said.get(el).add(cid)
  }
  const reads = (cid) => { if (!sourcesOf.has(cid)) sourcesOf.set(cid, { types: new Set(), facts: new Set() }); return sourcesOf.get(cid) }
  for (const i of model.items) {
    const r = reads(i.cid)
    for (const k of i.kind === 'inverse' ? ['cls', 'target'] : ['cls', 'target', 'other']) if (i[k] && i[k] !== RESOURCE_ID) { say(i[k], i.cid); r.types.add(i[k]) }
    if (i.factId) { say(i.factId, i.cid); r.facts.add(i.factId) }
    if (i.kind === 'inverse' && i.other) { say(i.other, i.cid); r.facts.add(i.other) }
  }
  for (const n of model.nodes) {
    const r = reads(n.id)
    for (const t of n.reads.types) if (t.id !== RESOURCE_ID) { say(t.id, n.id); r.types.add(t.id) }
    for (const f of n.reads.facts) { say(f.id, n.id); r.facts.add(f.id) }
  }
  const sorted = (s) => [...(s ?? [])]

  const classes = new Map()
  for (const [id, c] of model.classes) {
    if (id === RESOURCE_ID) continue
    const box = cv.boxes.get(id)
    classes.set(id, {
      id, name: c.name, iri: c.ot.iri ?? null, ot: c.ot,
      supers: model.links.filter(l => l.sub === id).map(l => l.sup),
      subs: model.links.filter(l => l.sup === id).map(l => l.sub),
      equiv: [...new Set(model.items.filter(i => i.kind === 'equiv' && (i.cls === id || i.other === id)).map(i => i.cls === id ? i.other : i.cls))],
      rows: box?.rows ?? [],
      out: cv.lines.filter(l => l.from === id),
      in: cv.lines.filter(l => l.to === id && l.from !== id),
      sources: sorted(said.get(id)),
    })
  }
  const props = new Map()
  for (const [id, p] of model.props) {
    const places = []
    for (const [cls, b] of cv.boxes) for (const r of b.rows) if (r.factId === id) places.push({ cls, target: p.fact.roles[1].objectTypeId, type: r.type, mult: r.mult, values: r.values, key: r.key })
    for (const l of cv.lines) if (l.factId === id) places.push({ cls: l.from, target: l.to, mult: l.multTo ?? '', multInv: l.multFrom === ANY ? '' : l.multFrom ?? '' })
    if (!places.length) places.push({ cls: p.fact.roles[0].objectTypeId, target: p.fact.roles[1].objectTypeId, mult: '' })
    const inv = model.items.find(i => i.kind === 'inverse' && (i.factId === id || i.other === id))
    props.set(id, {
      id, name: p.name, iri: p.fact.iri ?? null, data: p.data, fact: p.fact, places,
      inverse: inv ? (inv.factId === id ? inv.other : inv.factId) : null,
      sources: sorted(said.get(id)),
    })
  }
  const axioms = [], shapes = []
  const mine = (x) => (x.schemaId ?? null) === schemaId || (!x.schemaId && (state.schemas?.length ?? 1) <= 1)
  for (const c of state.constraints) {
    if (!mine(c) || !c.owlSource) continue
    const e = { id: c.id, c, kind: c.owlSource.kind, label: (!c.owlSource.dl && c.name) || sourceLabel(c.owlSource, nss, 120, dflt) || c.id }
    if (c.owlSource.kind !== 'shape') axioms.push(e)
    if (c.owlSource.kind !== 'axiom') shapes.push(e)
    const r = reads(c.id)
    sourcesOf.set(c.id, r)
  }
  const out = {
    model, classes, props, axioms, shapes, nss, dflt,
    sourcesOf: new Map([...sourcesOf].map(([k, v]) => [k, { types: [...v.types], facts: [...v.facts] }])),
  }
  cache.set(model, out)
  return out
}

// What a selected id is in the vocabulary: { kind: 'class'|'objectProperty'|
// 'dataProperty'|'axiom'|'shape'|'axiomShape', … } or null.
export function vocabularyItem(vocab, id) {
  if (!id) return null
  if (vocab.classes.has(id)) return { kind: 'class', item: vocab.classes.get(id) }
  if (vocab.props.has(id)) { const p = vocab.props.get(id); return { kind: p.data ? 'dataProperty' : 'objectProperty', item: p } }
  const a = vocab.axioms.find(x => x.id === id), s = vocab.shapes.find(x => x.id === id)
  if (a || s) return { kind: a && s ? 'axiomShape' : a ? 'axiom' : 'shape', item: a ?? s }
  return null
}

// The records of a class: one row per individual (the class's population,
// closed), one column per property placed at the class or one of its
// superclasses, then the other properties these individuals have values
// for. Cells hold every value (an RDF property may have several).
// → { columns: [{ factId, name, data, placed }], rows: [{ node, values: [[v…] per column] }] }
export function classRecords(state, vocab, classId) {
  const nodes = state.populations?.[classId] ?? []
  const set = new Set(nodes.map(String))
  // the class and its superclasses
  const up = new Set([classId]), st = [classId]
  while (st.length) {
    const t = st.pop()
    for (const s of state.subtypes ?? []) if (s.subId === t && !up.has(s.superId)) { up.add(s.superId); st.push(s.superId) }
  }
  const columns = []
  for (const p of vocab.props.values()) {
    const placed = p.places.some(pl => up.has(pl.cls))
    const tuples = state.factPopulations?.[p.id] ?? []
    const by = new Map()
    for (const t of tuples) {
      const k = String(t?.[0])
      if (!set.has(k)) continue
      if (!by.has(k)) by.set(k, [])
      by.get(k).push(t[1])
    }
    if (placed || by.size) columns.push({ factId: p.id, name: p.name, data: p.data, placed, by })
  }
  columns.sort((a, b) => (b.placed - a.placed) || a.name.localeCompare(b.name))
  const rows = nodes.map(n => ({ node: n, values: columns.map(c => c.by.get(String(n)) ?? []) }))
  return { columns: columns.map(({ by, ...c }) => c), rows }
}
