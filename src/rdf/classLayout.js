// Where the class diagram of an RDF schema (RdfView.jsx) draws its boxes,
// lines and nodes. The layout is made for the Both view and used for all
// three, so switching views moves nothing (owl-profile.tex, sec:notation):
// a box is as wide and as tall as it is in Both, and a view leaves rows out
// without closing up.
//
// Positions: diagram.erdPositions (top-left corners, kept per class id, as an
// ERD keeps its tables'), else a layered layout: the subclass hierarchy top
// down (a class one row below its lowest superclass), each row ordered by
// where the classes it is linked to are (barycentres, a few sweeps), rows
// wider than MAX_ROW_W wrapped. Lines are routed by the ERD's router
// (relational/erdDirect.js); nodes placed as ERD assertion nodes are
// (relational/erdAssertions.js placeAssertions), or at
// diagram.erdAssertionPositions.

import { measureDiagramText } from '../diagram/diagramFont.js'
import { inDiag } from '../store/storeHelpers.js'
import { rdfClassModel, classView, defaultRdfView, RDF_VIEWS } from './classModel.js'
import { isRdfFace, classSchemasOfDiagram } from '../relational/face.js'
import { RESOURCE_ID } from './encodingG.js'

export const HEAD_H = 24, ROW_H = 19, PAD_X = 8, MIN_W = 120, BADGE_H = 15
const GAP_X = 70, GAP_Y = 90, MAX_ROW_W = 1800

// Whether a diagram is drawn as a class diagram: its schema is an RDF schema
// that shows its class face (not its logical view, Advanced mode).
export function isClassDiagram(state, diagram) {
  if (!diagram || diagram.mappingId) return false
  return isRdfFace(state, diagram.schemaId)
}

// The view a diagram shows (on a mapping diagram, of its RDF side schemaId).
export function rdfViewOf(state, diagram, schemaId = null) {
  const v = diagram?.rdfView
  if (RDF_VIEWS.includes(v)) return v
  const sid = schemaId ?? (diagram?.mappingId ? classSchemasOfDiagram(state, diagram)[0] : diagram?.schemaId)
  return sid ? defaultRdfView(rdfClassModel(state, sid)) : 'both'
}

export const rowLeft = (r) => `${r.name} : ${r.type}`
export const rowRight = (r) => [r.mult && `[${r.mult}]`, r.values].filter(Boolean).join(' ')
const measure = (t, size = 12, weight = 400) => measureDiagramText(t, size, weight)
const KEY_W = 26

function sizeBox(b) {
  let w = measure(b.name, 13, 700) + PAD_X * 2
  if (b.badges.length) w = Math.max(w, measure(b.badges.map(x => x.text).join('  '), 10) + PAD_X * 2)
  for (const r of b.rows) w = Math.max(w, PAD_X * 2 + measure(rowLeft(r)) + 16 + measure(rowRight(r), 11) + (r.key ? KEY_W + 6 : 0))
  const head = HEAD_H + (b.badges.length ? BADGE_H : 0)
  return { w: Math.ceil(Math.max(MIN_W, w)), h: head + Math.max(1, b.rows.length) * ROW_H + 6, head }
}

// The parts of a diagram: { view, model, cv (the view's items), boxes:
// Map(classId → { id, x, y, w, h, head, box }) }; box is the view's box
// (rows, badges, faint) with sizes from Both. With schemaId, the RDF side of
// a mapping diagram (stage 3b): only the classes the diagram shows (Resource
// too only when shown), new boxes laid out from where that side's
// occurrences are (their top-left), as mappingErdBoxes does for tables.
export function classDiagramParts(state, diagram, schemaId = null) {
  const side = !!schemaId
  const sid = schemaId ?? diagram.schemaId
  const model = rdfClassModel(state, sid)
  const view = rdfViewOf(state, diagram, sid)
  const shown = new Set(Object.keys(Object.fromEntries((diagram.occurrences ?? []).map(o => [o.schemaElementId, 1]))))
  const both = classView(model, 'both', shown)
  const cv = view === 'both' ? both : classView(model, view, shown)
  const boxes = new Map()
  for (const [id, b] of both.boxes) {
    if ((side || id !== RESOURCE_ID) && !inDiag(diagram, id)) continue
    const { w, h, head } = sizeBox(b)
    const vb = cv.boxes.get(id) ?? { ...b, rows: [], badges: [], faint: true }
    // the view's rows in Both's places, so nothing moves
    const rows = b.rows.map(r => vb.rows.find(x => x.factId === r.factId) ?? null)
    boxes.set(id, { id, w, h, head, box: { ...vb, rows, badgesShown: vb.badges } })
  }
  let origin = null
  if (side) {
    const ids = new Set(boxes.keys())
    const occs = (diagram.occurrences ?? []).filter(o => ids.has(o.schemaElementId))
    origin = occs.length ? { x: Math.min(...occs.map(o => o.x)) - 60, y: Math.min(...occs.map(o => o.y)) - 20 } : { x: 0, y: 0 }
  }
  layout(boxes, both, diagram.erdPositions ?? {}, origin)
  return { view, model, both, cv, boxes }
}

// The class boxes of the RDF sides of a mapping diagram: [{ schemaId, view,
// model, cv, boxes }].
export function mappingClassParts(state, diagram) {
  if (!diagram?.mappingId) return []
  return classSchemasOfDiagram(state, diagram).map(sid => ({ schemaId: sid, ...classDiagramParts(state, diagram, sid) }))
}

// Where a property is drawn among a diagram's class boxes: { box, row } for
// a data property's row (row index in Both's rows), else { box, row: -1 }
// for the class an object property's line leaves; null when not drawn.
export function propertyPlace(parts, factId) {
  for (const [id, b] of parts.boxes) {
    const i = parts.both.boxes.get(id)?.rows.findIndex(r => r.factId === factId) ?? -1
    if (i >= 0) return { box: id, row: i }
  }
  for (const l of parts.both.lines) {
    if (l.factId !== factId && l.inverseFactId !== factId) continue
    if (parts.boxes.has(l.from)) return { box: l.from, row: -1 }
    if (parts.boxes.has(l.to)) return { box: l.to, row: -1 }
  }
  return null
}

// The bounds of the class boxes of a mapping diagram's RDF sides, or null.
export function mappingClassBounds(state, diagram) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of mappingClassParts(state, diagram)) for (const b of p.boxes.values()) {
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h)
  }
  return minX < Infinity ? { minX, minY, maxX, maxY } : null
}

function layout(boxes, both, stored, origin = null) {
  const ids = [...boxes.keys()]
  const missing = ids.filter(id => !stored[id])
  let originY = 0
  for (const id of ids) {
    const p = stored[id]
    if (p) { const b = boxes.get(id); b.x = p.x; b.y = p.y; originY = Math.max(originY, p.y + b.h + GAP_Y) }
  }
  if (!missing.length) return
  const set = new Set(missing)
  const sups = new Map(missing.map(id => [id, []]))
  for (const l of both.links) if (set.has(l.sub) && set.has(l.sup)) sups.get(l.sub).push(l.sup)
  // neighbours, weighted: a subclass link pulls hardest, a node least
  const nbrs = new Map(missing.map(id => [id, new Map()]))
  const tie = (a, b, w) => {
    if (a === b || !set.has(a) || !set.has(b)) return
    nbrs.get(a).set(b, (nbrs.get(a).get(b) ?? 0) + w); nbrs.get(b).set(a, (nbrs.get(b).get(a) ?? 0) + w)
  }
  for (const l of both.links) tie(l.sub, l.sup, 4)
  for (const l of both.lines) tie(l.from, l.to, 1)
  for (const n of both.nodes) for (const a of n.boxes) for (const b of n.boxes) if (a.id < b.id) tie(a.id, b.id, 0.3)
  // depth: one below the deepest superclass (cycles ignored)
  const depth = new Map(), on = new Set()
  const dep = (id) => {
    if (depth.has(id)) return depth.get(id)
    on.add(id)
    let d = 0
    for (const s of sups.get(id)) if (!on.has(s)) d = Math.max(d, dep(s) + 1)
    on.delete(id)
    depth.set(id, d)
    return d
  }
  missing.forEach(dep)
  // classes in no hierarchy and linked to nothing go last, in a row of their own
  const alone = missing.filter(id => !nbrs.get(id).size)
  const rows = []
  for (const id of missing) if (!alone.includes(id)) (rows[depth.get(id)] ??= []).push(id)
  const layers = rows.filter(Boolean)
  // wrap wide layers: the subclasses of one class stay together
  const wrapped = []
  for (const L of layers) {
    let cur = [], w = 0
    for (const id of L) {
      const bw = boxes.get(id).w + GAP_X
      if (cur.length && w + bw > MAX_ROW_W) { wrapped.push(cur); cur = []; w = 0 }
      cur.push(id); w += bw
    }
    if (cur.length) wrapped.push(cur)
  }
  if (alone.length) {
    let cur = [], w = 0
    for (const id of alone) { const bw = boxes.get(id).w + GAP_X; if (cur.length && w + bw > MAX_ROW_W) { wrapped.push(cur); cur = []; w = 0 } cur.push(id); w += bw }
    if (cur.length) wrapped.push(cur)
  }
  // order within rows by the barycentre of their neighbours, a few sweeps
  const pos = new Map()
  const place = () => {
    for (const R of wrapped) {
      let x = 0
      for (const id of R) { const b = boxes.get(id); pos.set(id, x + b.w / 2); x += b.w + GAP_X }
    }
  }
  place()
  const bary = (id) => {
    let sw = 0, sx = 0
    for (const [n, w] of nbrs.get(id)) if (pos.has(n)) { sw += w; sx += w * pos.get(n) }
    return sw ? sx / sw : pos.get(id)
  }
  // centres as near the barycentres as the row's order allows
  const placeRow = (R) => {
    const want = R.map(bary)
    let x = 0, start = Infinity
    for (let i = 0; i < R.length; i++) { start = Math.min(start, want[i] - (x + boxes.get(R[i]).w / 2)); x += boxes.get(R[i]).w + GAP_X }
    x = Math.max(0, Number.isFinite(start) ? start : 0)
    R.forEach((id, i) => {
      const b = boxes.get(id)
      const c = Math.max(x + b.w / 2, want[i])
      pos.set(id, c)
      x = c + b.w / 2 + GAP_X
    })
  }
  for (let k = 0; k < 7; k++) {   // ends top-down, so lower rows follow the final upper ones
    for (const R of (k % 2 ? [...wrapped].reverse() : wrapped)) {
      const bs = new Map(R.map(id => [id, bary(id)]))
      R.sort((a, b) => bs.get(a) - bs.get(b))
      placeRow(R)
    }
  }
  // then swap neighbours in a row while that shortens the links (weighted)
  const rowOf = new Map(wrapped.flatMap((R, i) => R.map(id => [id, i])))
  const cost = () => {
    let c = 0
    for (const [a, m] of nbrs) for (const [b, w] of m) if (a < b) c += w * (Math.abs(pos.get(a) - pos.get(b)) + 200 * Math.abs(rowOf.get(a) - rowOf.get(b)))
    return c
  }
  const leftOf = (R) => Math.min(...R.map(id => pos.get(id) - boxes.get(id).w / 2))
  const pack = (R, x) => { for (const id of R) { const b = boxes.get(id); pos.set(id, x + b.w / 2); x += b.w + GAP_X } }
  for (const R of wrapped) pack(R, leftOf(R))
  let c0 = cost()
  for (let pass = 0; pass < 20; pass++) {
    let better = false
    for (const R of wrapped) for (let i = 0; i + 1 < R.length; i++) {
      const x = leftOf(R)
      ;[R[i], R[i + 1]] = [R[i + 1], R[i]]
      pack(R, x)
      const c1 = cost()
      if (c1 < c0 - 1e-6) { c0 = c1; better = true }
      else { [R[i], R[i + 1]] = [R[i + 1], R[i]]; pack(R, x) }
    }
    if (!better) break
  }
  for (const R of wrapped) placeRow(R)
  // classes linked to nothing: packed from the left edge of the others
  const aloneSet = new Set(alone)
  const linked = [...pos].filter(([id]) => !aloneSet.has(id))
  const left0 = linked.length ? Math.min(...linked.map(([id, c]) => c - boxes.get(id).w / 2)) : 0
  for (const R of wrapped) if (R.every(id => aloneSet.has(id))) pack(R, left0)
  // the leftmost box at x = 0
  const minX = Math.min(...[...pos].map(([id, c]) => c - boxes.get(id).w / 2))
  if (Number.isFinite(minX)) for (const [id, c] of pos) pos.set(id, c - minX)
  // the stored boxes' origin, else the side's place on a mapping diagram
  let y = origin && !Object.keys(stored).some(id => boxes.has(id)) ? origin.y : originY
  const x0 = origin && !Object.keys(stored).some(id => boxes.has(id)) ? origin.x : 0
  if (x0) for (const [id, c] of pos) pos.set(id, c + x0)
  for (const R of wrapped) {
    const h = Math.max(...R.map(id => boxes.get(id).h))
    for (const id of R) { const b = boxes.get(id); b.x = Math.round(pos.get(id) - b.w / 2); b.y = Math.round(y) }
    y += h + GAP_Y
  }
}

// The bounds of what a class diagram draws (for fit and reset view).
export function classDiagramBounds(state, diagram) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  try {
    for (const b of classDiagramParts(state, diagram).boxes.values()) {
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y)
      maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h)
    }
  } catch { return null }
  // constraint nodes sit beside the boxes, at most a few rings out
  const M = 70
  return minX < Infinity ? { minX: minX - M, minY: minY - M, maxX: maxX + M, maxY: maxY + M } : null
}
