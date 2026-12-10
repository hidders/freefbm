// The class diagram of an RDF schema (stage 2 of docs/logic/owl-profile.tex,
// Section sec:notation), read-only like an ERD: a box per class with a row
// per data property (name : datatype [multiplicity] values, KEY), a line per
// object property with its multiplicities at the ends (an inverse pair one
// line named both ways), subclass links with hollow heads, and a constraint
// node per axiom or shape the boxes and lines don't say, linked to the boxes
// it reads (solid: constrained, dashed with an arrow: only referenced), with
// the glyph of its kind (ErdAssertions' AssertionGlyph).
//
// The diagram's view (diagram.rdfView, the Both | Ontology | Shapes switch
// right of the diagram tabs) filters by source; the layout is the Both
// view's, so a row or node another view leaves out leaves a gap and a box
// with nothing of this view's sources is faint. In Both, what only the shapes
// say is green-teal with a dotted underline.
//
// What is where: src/rdf/classModel.js (reading the formulas), classLayout.js
// (sizes, positions). A click selects the class, property or constraint for
// the Inspector; dragging a box or a node moves it (diagram.erdPositions,
// diagram.erdAssertionPositions), as on an ERD.
//
// On a mapping diagram (stage 3b) an RDF side is drawn the same way
// (schemaId: the side, tint: its side's colour), without constraint nodes,
// as an ERD side is drawn without assertions; the classes and properties a
// hovered rule names are highlighted, and dragged boxes tell MappingLayer
// (erdDragStore) so the rule links follow them.

import React, { useMemo, useState, useRef, useEffect } from 'react'
import { useOrmStore } from '../store/ormStore'
import { setErdDrag } from '../store/erdDragStore'
import { classDiagramParts, HEAD_H, ROW_H, PAD_X, BADGE_H, rowLeft, rowRight } from '../rdf/classLayout'
import { assignRowPorts, routeDirect } from '../relational/erdDirect'
import { placeAssertions, boxBorder, NODE_R, ASSERTION_KINDS } from '../relational/erdAssertions'
import { AssertionGlyph } from './ErdAssertions'
import { DIAGRAM_FONT, measureDiagramText } from '../diagram/diagramFont.js'
import { sourceLabel } from '../rdf/sourceLabel.js'

const FONT = DIAGRAM_FONT
const SHAPE = 'var(--col-rdf-shape)'
const LINE = 'var(--ink-2)'
const SRC_NAME = { o: 'the ontology', s: 'the shapes', b: 'the ontology and the shapes' }

function useDrag(onMove, onEnd) {
  const ref = useRef(null)
  useEffect(() => () => ref.current?.cleanup?.(), [])
  return (e) => {
    const sx = e.clientX, sy = e.clientY
    const move = (ev) => {
      const z = useOrmStore.getState().zoom
      const dx = (ev.clientX - sx) / z, dy = (ev.clientY - sy) / z
      if (!ref.current.moved && Math.hypot(dx, dy) < 3 / z) return
      ref.current.moved = true; ref.current.dx = dx; ref.current.dy = dy
      onMove(dx, dy)
    }
    const cleanup = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    const up = () => { cleanup(); const r = ref.current; ref.current = null; onEnd(r) }
    ref.current = { moved: false, dx: 0, dy: 0, cleanup }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
}

function ClassBox({ b, selectedId, multi, onHeaderDown, onRowDown, tint = null, ruleHl = null }) {
  const { x, y, w, h, head, box } = b
  const sel = selectedId === b.id || multi
  const faint = box.faint
  const hot = !!ruleHl?.typeIds?.includes(b.id)
  return (
    <g className="rdf-class" data-class-id={b.id} data-table-id={b.id} data-cx={x + w / 2} data-cy={y + h / 2}
      style={{ fontFamily: FONT }} opacity={faint && !hot ? 0.35 : 1}>
      {tint && <rect x={x - 6} y={y - 6} width={w + 12} height={h + 12} rx={9} fill={`var(--map-${tint}-bg)`}
        stroke={`var(--map-${tint})`} strokeOpacity={0.35} strokeWidth={1} style={{ pointerEvents: 'none' }}/>}
      <rect x={x} y={y} width={w} height={h} rx={4} fill="var(--bg-text-panel)"
        stroke={sel || hot ? 'var(--accent)' : 'var(--col-schema-rdf)'} strokeWidth={sel || hot ? 2.2 : 1.2}
        filter={sel ? 'url(#selectGlow)' : undefined}/>
      <g onMouseDown={e => onHeaderDown(e, b)} style={{ cursor: 'move' }}>
        <path d={`M ${x} ${y + head} L ${x} ${y + 4} Q ${x} ${y} ${x + 4} ${y} L ${x + w - 4} ${y} Q ${x + w} ${y} ${x + w} ${y + 4} L ${x + w} ${y + head} Z`}
          fill="var(--col-schema-rdf)"/>
        <text x={x + PAD_X} y={y + HEAD_H / 2 + 4.5} fontSize={13} fontWeight={700} fill="#fff"
          style={{ userSelect: 'none', pointerEvents: 'none' }}>{box.name}</text>
        {box.badgesShown?.length > 0 && (
          <text x={x + PAD_X} y={y + HEAD_H + BADGE_H / 2} fontSize={10} fill="#ffd98a" style={{ userSelect: 'none', pointerEvents: 'none' }}>
            {box.badgesShown.map((bd, i) => <tspan key={i} fill={bd.shapeOnly ? '#9be8d8' : '#ffd98a'}>{i ? '  ' : ''}{bd.text}</tspan>)}
          </text>
        )}
      </g>
      {box.rows.map((r, i) => {
        if (!r) return null
        const ry = y + head + 3 + i * ROW_H
        const rsel = selectedId === r.factId || !!ruleHl?.factIds?.includes(r.factId)
        const ink = r.shapeOnly ? SHAPE : 'var(--ink)'
        const deco = (s) => (s ? 'underline dotted' : undefined)
        const right = rowRight(r)
        return (
          <g key={r.factId} onMouseDown={e => onRowDown(e, r)} style={{ cursor: 'pointer' }}>
            <title>{r.shapeOnly ? 'Said only by the shapes' : ''}</title>
            <rect x={x + 1} y={ry} width={w - 2} height={ROW_H} fill={rsel ? 'var(--selection)' : 'transparent'}/>
            <text x={x + PAD_X} y={ry + ROW_H / 2 + 4} fontSize={12} fill={ink} textDecoration={deco(r.shapeOnly)}
              style={{ userSelect: 'none' }}>{rowLeft(r)}</text>
            <text x={x + w - PAD_X - (r.key ? 32 : 0)} y={ry + ROW_H / 2 + 4} fontSize={11} textAnchor="end" style={{ userSelect: 'none' }}>
              {r.mult && <tspan fill={r.multS ? SHAPE : 'var(--ink-3)'} textDecoration={deco(r.multS)}>[{r.mult}]</tspan>}
              {r.values && <tspan fill={r.valuesS ? SHAPE : 'var(--ink-3)'} textDecoration={deco(r.valuesS)}>{r.mult ? ' ' : ''}{r.values}</tspan>}
              {!right && ''}
            </text>
            {r.key && <g>
              <rect x={x + w - PAD_X - 26} y={ry + 3.5} width={26} height={12} rx={2.5} fill="none" stroke={r.keyS ? SHAPE : 'var(--ink-2)'} strokeWidth={0.9}/>
              <text x={x + w - PAD_X - 13} y={ry + ROW_H / 2 + 3} fontSize={8} textAnchor="middle" fill={r.keyS ? SHAPE : 'var(--ink-2)'}
                style={{ userSelect: 'none', letterSpacing: '0.04em' }}>KEY</text>
            </g>}
          </g>
        )
      })}
      {!box.rows.some(Boolean) && (
        <text x={x + PAD_X} y={y + head + 3 + ROW_H / 2 + 4} fontSize={11} fill="var(--ink-muted)">—</text>
      )}
    </g>
  )
}

// a point at distance d along the route from its start (or end)
function along(points, d, fromEnd = false) {
  const pts = fromEnd ? [...points].reverse() : points
  let left = d
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[i + 1]
    const L = Math.hypot(x2 - x1, y2 - y1)
    if (L >= left || i === pts.length - 2) { const t = L ? Math.min(1, left / L) : 0; return { x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, dx: (x2 - x1) / (L || 1), dy: (y2 - y1) / (L || 1) } }
    left -= L
  }
  return { x: pts[0][0], y: pts[0][1], dx: 1, dy: 0 }
}

const arrowOf = (dx, dy) => (Math.abs(dy) > 0.9 ? (dy > 0 ? '▾' : '▴') : dx >= 0 ? '▸' : '◂')
const lineName = (l, dx, dy) => { const a = arrowOf(dx, dy); return a === '◂' ? `◂ ${l.name}` : `${l.name} ${a}` }
const overlaps = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2

// Where each line's name goes: along one of its stretches, on either side,
// the first spot that overlaps no box and no name placed before, else the
// middle of its longest stretch.
function placeNames(lines, routes, boxes, nodePlaces) {
  const taken = [...boxes.values()].map(b => ({ x1: b.x - 2, y1: b.y - 2, x2: b.x + b.w + 2, y2: b.y + b.h + 2 }))
  for (const p of nodePlaces.values()) taken.push({ x1: p.x - NODE_R - 2, y1: p.y - NODE_R - 2, x2: p.x + NODE_R + 2, y2: p.y + NODE_R + 2 })
  const out = new Map()
  for (const l of lines) {
    const pts = routes.get(l.key)?.points
    if (!pts || pts.length < 2) continue
    const segs = []
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[i + 1]
      const L = Math.hypot(x2 - x1, y2 - y1)
      segs.push({ x1, y1, x2, y2, L, dx: (x2 - x1) / (L || 1), dy: (y2 - y1) / (L || 1) })
    }
    segs.sort((a, b) => b.L - a.L)
    let best = null
    search:
    for (const sg of segs) {
      const name = lineName(l, sg.dx, sg.dy)
      const w = measureDiagramText(name, 11) + 4, h = 13
      for (const t of [0.5, 0.35, 0.65, 0.22, 0.78]) {
        for (const side of [1, -1]) {
          const nx = -sg.dy, ny = sg.dx
          const flip = (ny > 0 || (ny === 0 && nx > 0) ? -1 : 1) * side
          const off = Math.abs(nx) > 0.9 ? w / 2 + 4 : 9   // beside a vertical stretch: clear of it
          const cx = sg.x1 + (sg.x2 - sg.x1) * t + nx * off * flip, cy = sg.y1 + (sg.y2 - sg.y1) * t + ny * 9 * flip
          const r = { x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 }
          const spot = { x: cx, y: cy, name, r }
          if (!best) best = spot
          if (!taken.some(o => overlaps(o, r))) { best = spot; break search }
        }
      }
    }
    if (best) { taken.push(best.r); out.set(l.key, best) }
  }
  return out
}

function PropLine({ l, route, label, selected, hot = false, onDown }) {
  if (!route) return null
  const pts = route.points
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' ')
  const col = selected || hot ? 'var(--accent)' : l.shapeOnly ? SHAPE : LINE
  const endLabel = (text, s, atEnd) => {
    if (!text) return null
    const p = along(pts, 14, atEnd)
    const ox = -p.dy * 9, oy = p.dx * 9
    return <text x={p.x + ox} y={p.y + oy} fontSize={11} textAnchor="middle" dominantBaseline="central"
      fill={s ? SHAPE : 'var(--ink-2)'} textDecoration={s ? 'underline dotted' : undefined} style={{ userSelect: 'none', pointerEvents: 'none' }}>{text}</text>
  }
  return (
    <g onMouseDown={e => onDown(e, l)} style={{ cursor: 'pointer', fontFamily: FONT }}>
      <title>{l.name}{l.shapeOnly ? ' (said only by the shapes)' : ''}</title>
      <path d={d} fill="none" stroke="transparent" strokeWidth={10}/>
      <path d={d} fill="none" stroke={col} strokeWidth={selected || hot ? 2.4 : 1.3} strokeLinejoin="round"/>
      {label && <text x={label.x} y={label.y} fontSize={11} textAnchor="middle" dominantBaseline="central"
        fill={selected ? 'var(--accent)' : l.shapeOnly ? SHAPE : 'var(--ink)'} style={{ userSelect: 'none', pointerEvents: 'none' }}>{label.name}</text>}
      {endLabel(l.multFrom, l.multFromS, false)}
      {endLabel(l.multTo, l.multToS, true)}
    </g>
  )
}

export default function RdfView({ schemaId: sideSchemaId = null, tint = null }) {
  const objectTypes = useOrmStore(s => s.objectTypes)
  const facts = useOrmStore(s => s.facts)
  const constraints = useOrmStore(s => s.constraints)
  const subtypes = useOrmStore(s => s.subtypes)
  const namespaces = useOrmStore(s => s.namespaces)
  const advancedMode = useOrmStore(s => s.advancedMode)
  const diagram = useOrmStore(s => s.diagrams.find(d => d.id === s.activeDiagramId))
  const selectedId = useOrmStore(s => s.selectedId)
  const multiIds = useOrmStore(s => s.multiSelectedIds)
  const multi = useMemo(() => new Set(multiIds), [multiIds])
  const ruleHl = useOrmStore(s => (sideSchemaId ? s.ruleHighlight : null))

  const parts = useMemo(() => classDiagramParts(useOrmStore.getState(), diagram, sideSchemaId),
    [objectTypes, facts, constraints, subtypes, namespaces, advancedMode, diagram, sideSchemaId])   // eslint-disable-line react-hooks/exhaustive-deps
  const { cv, boxes } = parts

  const [drag, setDrag] = useState(null)   // { ids, dx, dy } | { node, dx, dy }
  const shown = drag?.ids
    ? new Map([...boxes].map(([id, b]) => [id, drag.ids.has(id) ? { ...b, x: b.x + drag.dx, y: b.y + drag.dy } : b]))
    : boxes

  // lines: object properties (self-references too) routed around the boxes
  const lines = useMemo(() => cv.lines.filter(l => boxes.has(l.from) && boxes.has(l.to)), [cv, boxes])
  const links = useMemo(() => lines.map(l => ({ key: l.key, a: l.from, b: l.to })), [lines])
  // routed once the boxes are where they stay (routing Pizza's 150 lines
  // takes seconds): while boxes are dragged their lines are straight
  const settled = useMemo(() => routeDirect(boxes, assignRowPorts(boxes, links, HEAD_H)), [boxes, links])
  const routes = useMemo(() => {
    if (!drag?.ids) return settled
    const out = new Map(settled)
    for (const l of lines) {
      if (!drag.ids.has(l.from) && !drag.ids.has(l.to)) continue
      const a = shown.get(l.from), b = shown.get(l.to)
      const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 }
      const s0 = boxBorder(a, cb.x, cb.y), t0 = boxBorder(b, ca.x, ca.y)
      out.set(l.key, { points: [[s0.x, s0.y], [t0.x, t0.y]] })
    }
    return out
  }, [settled, drag, lines, shown])

  // nodes, at stored places or near their boxes
  const nodes = useMemo(() => (sideSchemaId ? [] : cv.nodes.filter(n => n.boxes.every(b => boxes.has(b.id)))), [cv, boxes, sideSchemaId])
  const places = useMemo(() => placeAssertions(nodes.map(n => ({ rmId: n.id, tables: n.boxes })), boxes, diagram?.erdAssertionPositions ?? {}),
    [nodes, boxes, diagram?.erdAssertionPositions])
  const names = useMemo(() => placeNames(lines, routes, shown, places), [lines, routes, shown, places])

  const startBox = useDrag(
    (dx, dy) => {
      setDrag(d => ({ ...d, dx, dy }))
      if (sideSchemaId) setErdDrag({ diagramId: diagram.id, schemaId: sideSchemaId, ids: dragIds.current, dx, dy })
    },
    (r) => {
      const ids = dragIds.current
      setDrag(null)
      if (sideSchemaId) setErdDrag(null)
      if (!r?.moved) return
      const positions = {}
      for (const [id, b] of boxes) positions[id] = { x: b.x, y: b.y }
      for (const id of ids) positions[id] = { x: Math.round(boxes.get(id).x + r.dx), y: Math.round(boxes.get(id).y + r.dy) }
      useOrmStore.getState().setErdPositions(diagram.id, positions)
    })
  const dragIds = useRef(new Set())
  const onHeaderDown = (e, b) => {
    if (e.button !== 0) return
    e.stopPropagation(); e.preventDefault()
    const store = useOrmStore.getState()
    if (e.shiftKey || e.metaKey || e.ctrlKey) { store.shiftSelect(b.id); return }
    const ids = new Set(multi.has(b.id) ? [...boxes.keys()].filter(id => multi.has(id)) : [b.id])
    if (ids.size < 2) store.select(b.id, 'entity')
    dragIds.current = ids
    setDrag({ ids, dx: 0, dy: 0 })
    startBox(e)
  }
  const onRowDown = (e, r) => { if (e.button !== 0) return; e.stopPropagation(); useOrmStore.getState().select(r.factId, 'fact') }
  const onLineDown = (e, l) => { if (e.button !== 0) return; e.stopPropagation(); useOrmStore.getState().select(l.factId, 'fact') }

  const nodeDragId = useRef(null)
  const startNode = useDrag(
    (dx, dy) => setDrag({ node: nodeDragId.current, dx, dy }),
    (r) => {
      const id = nodeDragId.current
      setDrag(null)
      if (!r?.moved) return
      const positions = {}
      for (const [k, p] of places) positions[k] = { x: p.x, y: p.y }
      const p = places.get(id)
      positions[id] = { x: Math.round(p.x + r.dx), y: Math.round(p.y + r.dy) }
      useOrmStore.getState().setErdAssertionPositions(diagram.id, positions)
    })
  const onNodeDown = (e, n) => {
    if (e.button !== 0) return
    e.stopPropagation(); e.preventDefault()
    useOrmStore.getState().select(n.id, 'constraint')
    nodeDragId.current = n.id
    startNode(e)
  }
  const placeOf = (id) => { const p = places.get(id); return p && drag?.node === id ? { x: p.x + drag.dx, y: p.y + drag.dy } : p }

  const nss = namespaces ?? []
  const dflt = useOrmStore.getState().schemas?.find(s => s.id === (sideSchemaId ?? diagram?.schemaId))?.namespaceId
  const nodeColour = (n) => n.deontic ? 'var(--col-deontic)' : 'var(--col-constraint)'
  const selectedFact = facts.some(f => f.id === selectedId) ? selectedId : null

  return (
    <g className={sideSchemaId ? 'mapping-erd rdf-side' : 'rdf-view'}>
      <defs>
        <marker id="rdfSubclassHead" viewBox="0 0 12 12" refX={11} refY={6} markerWidth={12} markerHeight={12} markerUnits="userSpaceOnUse" orient="auto">
          <path d="M 1 1 L 11 6 L 1 11 z" fill="var(--bg-diagram)" stroke="var(--ink)" strokeWidth={1.2}/>
        </marker>
        <marker id="rdfNodeArrow" viewBox="0 0 10 10" refX={9} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
          <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--col-constraint)"/>
        </marker>
      </defs>
      {/* node links under the boxes */}
      {nodes.map(n => {
        const p = placeOf(n.id)
        if (!p) return null
        const hot = selectedId === n.id
        return (
          <g key={`e-${n.id}`} style={{ pointerEvents: 'none' }}>
            {n.boxes.map(t => {
              const b = shown.get(t.id)
              if (!b) return null
              const e = boxBorder(b, p.x, p.y)
              const ref = t.role === 'referenced'
              return <line key={t.id} x1={p.x} y1={p.y} x2={e.x} y2={e.y} stroke={nodeColour(n)} strokeWidth={hot ? 2 : 1.1}
                strokeDasharray={ref ? '5 3' : '2 3'} opacity={hot ? 1 : 0.8} markerEnd={ref ? 'url(#rdfNodeArrow)' : undefined}/>
            })}
          </g>
        )
      })}
      {/* generalisation sets: their subclasses' links joined into one arrow, labelled */}
      {(cv.gens ?? []).map((g, k) => {
        const S = shown.get(g.sup)
        const ms = g.members.map(id => shown.get(id)).filter(Boolean)
        if (!S || ms.length < 2) return null
        const mx = ms.reduce((a, b) => a + b.x + b.w / 2, 0) / ms.length, my = ms.reduce((a, b) => a + b.y + b.h / 2, 0) / ms.length
        const e0 = boxBorder(S, mx, my)
        const L = Math.hypot(mx - e0.x, my - e0.y) || 1
        const ux = (mx - e0.x) / L, uy = (my - e0.y) / L
        const nth = (cv.gens ?? []).filter((h, j) => j < k && h.sup === g.sup).length
        const side = nth % 2 ? -1 : 1, off = Math.ceil(nth / 2) * 18 * side
        const e = { x: e0.x - uy * off, y: e0.y + ux * off }
        const J = { x: e.x + ux * 30, y: e.y + uy * 30 }
        const col = g.shapeOnly ? SHAPE : 'var(--ink)'
        const sel = g.constraintIds.includes(selectedId)
        const label = `{${[g.disjoint && 'disjoint', g.complete && 'complete'].filter(Boolean).join(', ')}}`
        const pick = (e2) => { if (e2.button) return; e2.stopPropagation(); if (g.constraintIds[0]) useOrmStore.getState().select(g.constraintIds[0], 'constraint') }
        return (
          <g key={g.id} style={{ fontFamily: FONT }}>
            {ms.map(m => {
              const t = boxBorder(m, J.x, J.y)
              const lk = cv.links.find(l => l.sub === m.id && l.sup === g.sup)
              const lsel = lk && selectedId === lk.id
              return <g key={m.id} style={{ cursor: 'pointer' }} onMouseDown={e2 => { if (e2.button || !lk) return; e2.stopPropagation(); useOrmStore.getState().select(lk.id, 'subtype') }}>
                <line x1={t.x} y1={t.y} x2={J.x} y2={J.y} stroke="transparent" strokeWidth={10}/>
                <line x1={t.x} y1={t.y} x2={J.x} y2={J.y} stroke={lsel ? 'var(--accent)' : col} strokeWidth={lsel ? 2.2 : 1.3}/>
              </g>
            })}
            <g style={{ cursor: 'pointer' }} onMouseDown={pick}>
              <title>{`${label}: ${g.members.map(id => shown.get(id)?.box.name ?? id).join(', ')}`}</title>
              <line x1={J.x} y1={J.y} x2={e.x} y2={e.y} stroke="transparent" strokeWidth={10}/>
              <line x1={J.x} y1={J.y} x2={e.x} y2={e.y} stroke={sel ? 'var(--accent)' : col} strokeWidth={sel ? 2.2 : 1.3} markerEnd="url(#rdfSubclassHead)"/>
              <text x={J.x + 6} y={J.y - 6} fontSize={11} fill={sel ? 'var(--accent)' : g.shapeOnly ? SHAPE : 'var(--ink-2)'}
                style={{ userSelect: 'none' }}>{label}</text>
            </g>
          </g>
        )
      })}
      {/* subclass links: straight, hollow head at the superclass */}
      {cv.links.filter(l => !(cv.gens ?? []).some(g => g.sup === l.sup && g.members.includes(l.sub))).map(l => {
        const a = shown.get(l.sub), b = shown.get(l.sup)
        if (!a || !b) return null
        const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 }
        const s = boxBorder(a, cb.x, cb.y), t = boxBorder(b, ca.x, ca.y)
        const sel = selectedId === l.id
        return (
          <g key={l.id} onMouseDown={e => { if (e.button) return; e.stopPropagation(); useOrmStore.getState().select(l.id, 'subtype') }} style={{ cursor: 'pointer' }}>
            <line x1={s.x} y1={s.y} x2={t.x} y2={t.y} stroke="transparent" strokeWidth={10}/>
            <line x1={s.x} y1={s.y} x2={t.x} y2={t.y} stroke={sel ? 'var(--accent)' : 'var(--ink)'} strokeWidth={sel ? 2.2 : 1.3} markerEnd="url(#rdfSubclassHead)"/>
          </g>
        )
      })}
      {lines.map(l => <PropLine key={l.key} l={l} route={routes.get(l.key)} label={names.get(l.key)} onDown={onLineDown}
        selected={selectedFact && (l.factId === selectedFact || l.inverseFactId === selectedFact)}
        hot={!!ruleHl?.factIds?.some(f => f === l.factId || f === l.inverseFactId)}/>)}
      {[...shown.values()].map(b => (
        <ClassBox key={b.id} b={b} selectedId={selectedId} multi={multi.has(b.id)} onHeaderDown={onHeaderDown} onRowDown={onRowDown}
          tint={tint} ruleHl={ruleHl}/>
      ))}
      {nodes.map(n => {
        const p = placeOf(n.id)
        if (!p) return null
        const sel = selectedId === n.id
        const col = nodeColour(n)
        const text = sourceLabel(n.c.owlSource, nss, 160, dflt)
        return (
          <g key={n.id} data-rdf-node={n.id} style={{ cursor: 'grab' }} onMouseDown={e => onNodeDown(e, n)}
            filter={sel ? 'url(#selectGlow)' : undefined}>
            <title>{[text, ASSERTION_KINDS[n.kind] ?? n.kind, `From ${SRC_NAME[n.src]}`].filter(Boolean).join('\n')}</title>
            <circle cx={p.x} cy={p.y} r={NODE_R} fill="#ffffff" stroke={n.shapeOnly ? SHAPE : col} strokeWidth={sel ? 2 : 1.5}
              strokeDasharray={n.deontic ? '3 2' : undefined}/>
            <AssertionGlyph shape={n} cx={p.x} cy={p.y} color={col}/>
          </g>
        )
      })}
    </g>
  )
}
