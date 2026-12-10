import React, { useRef, useCallback, useState, useEffect } from 'react'
import EmptyDiagramMark from './EmptyDiagramMark'
import { createPortal } from 'react-dom'
import { useOrmStore, useOrmStoreIgnoring, subtypeKindOf } from '../store/ormStore'
import { mappingOfDiagram } from '../store/storeHelpers'
import { useDiagramElements } from '../hooks/useDiagramElements'
import { useContextMenuHandlers, revealPlayer } from '../hooks/useContextMenuHandlers'
import ObjectTypeNode, { computeOtSize, entityBounds, collapsedRefValueRole } from './ObjectTypeNode'
import FactTypeNode, { factBounds, nestedFactBounds, makeImplicitLinkFact, ROLE_W, ROLE_H, ROLE_GAP } from './FactTypeNode'
import SubtypeArrows, { rectBorderPoint, playerBounds } from './SubtypeArrows'
import { EXTERNAL_CONSTRAINT_TYPES } from '../constants'
import ConstraintNodes from './ConstraintNodes'
import RoleConnectors, { MandatoryDots } from './RoleConnectors'
import Minimap from './Minimap'
import ErdView, { isErdDiagram } from './ErdView'
import RdfView from './RdfView'
import { isClassDiagram } from '../rdf/classLayout'
import { BadgePopup, popupPos } from './BadgePopup'
import { IMPORT_NOTE_SEVERITY } from '../utils/importNotes.js'
import { MappingTints, MappingRules, AccountingBadges } from './MappingLayer'
import { layoutMappingDiagram } from '../layout/mappingLayout'
import { GrowBadges } from './GrowBadges'
import { NamespaceTabs, NamespaceLegend } from './NamespaceLayer'
import { diagramNamespaceMarks, paleOf } from '../utils/namespaces.js'
import ContextMenu from './ContextMenu'
import ConstraintMemberLabels from './ConstraintMemberLabels'
import QueryAtoms from './QueryAtoms'
import NoteNode, { NOTE_FONT_SIZE, NOTE_LINE_HEIGHT } from './NoteNode'
import { ValueRangeEditor } from './Inspector'
import { isSelectionMode, isElementSelecting } from '../utils/cursorUtils'
import { groupStyle } from '../utils/groups.js'
import { NORMA, px, pt } from '../diagram/normaGeometry.js'
import { DIAGRAM_FONT } from '../diagram/diagramFont.js'

// NORMA's subset arrow head: the outline of its pen inside the arrow's size
const ARROW = (() => {
  const l = px(NORMA.constraintArrow.length), w = px(NORMA.constraintArrow.width)
  const pen = pt(NORMA.constraintArrow.penPt), p = pen / 2
  return { l, w, pen, p, d: `M ${p} ${p} L ${l - p} ${w / 2} L ${p} ${w - p} Z` }
})()

// Tools whose clicks pick roles (or a constraint) for a constraint.
const PICKING_TOOLS = new Set(['addInternalUniqueness', 'addInternalFrequency', 'toggleMandatory', 'connectConstraint'])

const SNAP = 10  // grid snap in world units

function snap(v) { return Math.round(v / SNAP) * SNAP }

// Point on the boundary of a note rectangle (centered at note.x, note.y) toward (tx, ty)
function noteEdgePoint(note, tx, ty) {
  const dx = tx - note.x
  const dy = ty - note.y
  if (dx === 0 && dy === 0) return { x: note.x, y: note.y }
  const hw = note.w / 2, hh = note.h / 2
  const tX = dx !== 0 ? hw / Math.abs(dx) : Infinity
  const tY = dy !== 0 ? hh / Math.abs(dy) : Infinity
  const t = Math.min(tX, tY)
  return { x: note.x + dx * t, y: note.y + dy * t }
}

// ── Import note badges ──────────────────────────────────────────────────────
// A small ✎ at the bottom-right corner of an element an import adapted
// (src/utils/importNotes.js): violet when the meaning changed, slate when it
// was only rewritten. Hover shows the notes, a click selects the element.

function ImportNoteBadges({ store, visibleOts, visibleFacts, visibleConstraints, visibleSubtypes }) {
  const [popup, setPopup] = useState(null)
  const has = el => (el?.importNotes?.length ?? 0) > 0
  const ots = visibleOts.filter(has), facts = visibleFacts.filter(f => !f._implicit && has(f))
  const cons = (visibleConstraints ?? []).filter(has), sts = (visibleSubtypes ?? []).filter(has)
  if (!ots.length && !facts.length && !cons.length && !sts.length) return null
  const R = 6
  const sevOf = el => el.importNotes.some(n => n.severity === 'changed') ? 'changed' : 'rewritten'
  const badge = (key, el, kind, bx, by) => (
    <g key={key} style={{ cursor: 'pointer', pointerEvents: 'all' }}
       onMouseEnter={e => { e.stopPropagation(); setPopup({ clientX: e.clientX, clientY: e.clientY,
         elementErrors: el.importNotes.map(n => ({ id: n.id, severity: n.severity, message: n.text,
           label: IMPORT_NOTE_SEVERITY[n.severity]?.label })) }) }}
       onMouseLeave={() => setPopup(null)}
       onMouseDown={e => e.stopPropagation()}
       onClick={e => { e.stopPropagation(); setPopup(null); store.select(el.id, kind, el.occurrenceId ?? null) }}>
      <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
      <circle cx={bx} cy={by} r={R} fill={IMPORT_NOTE_SEVERITY[sevOf(el)].colour}/>
      <text x={bx} y={by + 0.5} textAnchor="middle" dominantBaseline="middle"
        fontSize={8} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>✎</text>
    </g>
  )
  const otMap     = Object.fromEntries(visibleOts.map(o => [o.id, o]))
  const nestedMap = Object.fromEntries(visibleFacts.filter(f => f.objectified).map(f => [f.id, f]))
  return (
    <>
      <g>
        {ots.map(ot => {
          const { w, h } = computeOtSize(ot)
          return badge(`imp-${ot.occurrenceId ?? ot.id}`, ot, ot.kind, ot.x + w / 2 - 1, ot.y + h / 2 - 1)
        })}
        {facts.map(f => {
          let bx, by
          if (f.objectified) {
            const b = nestedFactBounds(f)
            bx = b.right - 1; by = b.bottom - 1
          } else {
            const n = Math.max(f.arity, 1)
            if (f.orientation === 'vertical') {
              const totalH = n * ROLE_W + (n - 1) * ROLE_GAP
              bx = f.x + ROLE_H / 2 + R - 1; by = f.y + totalH / 2 + R - 1
            } else {
              const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
              bx = f.x + totalW / 2 + R - 1; by = f.y + ROLE_H / 2 + R - 1
            }
          }
          return badge(`imp-${f.occurrenceId ?? f.id}`, f, 'fact', bx, by)
        })}
        {cons.map(c => badge(`imp-${c.id}`, c, 'constraint', c.x + R, c.y + R))}
        {sts.map(st => {
          const a = playerBounds(st.subId, otMap, nestedMap), b = playerBounds(st.superId, otMap, nestedMap)
          if (!a || !b) return null
          const from = rectBorderPoint(a, b.cx, b.cy), to = rectBorderPoint(b, a.cx, a.cy)
          return badge(`imp-${st.id}`, st, 'subtype', (from.x + to.x) / 2, (from.y + to.y) / 2 + R + 2)
        })}
      </g>
      <BadgePopup popup={popup}/>
    </>
  )
}

// ── Validation error badges ──────────────────────────────────────────────────
// OT badges are rendered inside ObjectTypeNode; this handles fact type and constraint badges.

function ValidationBadges({ store, visibleOts, visibleFacts, visibleConstraints, visibleSubtypes }) {
  const errors    = store.validationErrors || []
  const popIssues = store.populationIssues || []
  const [popup, setPopup] = useState(null)  // { clientX, clientY, elementErrors }

  if (errors.length === 0 && popIssues.length === 0) return null

  const errorIds = new Set(errors.map(e => e.elementId))
  const badgeColour = (id) => errors.some(e => e.elementId === id && e.severity === 'error') ? '#dc2626' : '#d97706'
  const R = 6

  const handleMouseEnter = (e, elementId) => {
    e.stopPropagation()
    setPopup({ clientX: e.clientX, clientY: e.clientY, elementErrors: errors.filter(err => err.elementId === elementId) })
  }

  // Population issues — yellow badges in the TL corner of the affected element.
  const popIssueElementIds = new Set(popIssues.map(i => i.elementId))
  const handlePopBadgeMouseEnter = (e, elementId) => {
    e.stopPropagation()
    const items = popIssues
      .filter(i => i.elementId === elementId)
      .map((i, idx) => ({ id: `pop-${elementId}-${idx}`, severity: 'population', message: i.message }))
    setPopup({ clientX: e.clientX, clientY: e.clientY, elementErrors: items })
  }

  return (
    <>
      <g>
        {visibleOts.filter(ot => errorIds.has(ot.id)).map(ot => {
          const { w, h } = computeOtSize(ot)
          const bx = ot.x + w / 2 - 1, by = ot.y - h / 2 + 1
          return (
            <g key={ot.occurrenceId ?? ot.id} style={{ cursor: 'help', pointerEvents: 'all' }}
               onMouseEnter={e => handleMouseEnter(e, ot.id)}
               onMouseLeave={() => setPopup(null)}>
              <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
              <circle cx={bx} cy={by} r={R} fill={badgeColour(ot.id)}/>
              <text x={bx} y={by} textAnchor="middle" dominantBaseline="middle"
                fontSize={7} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>!</text>
            </g>
          )
        })}
        {visibleFacts.filter(f => !f._implicit && errorIds.has(f.id)).map(f => {
          let bx, by
          if (f.objectified) {
            const b = nestedFactBounds(f)
            bx = b.right - 1
            by = b.top   + 1
          } else {
            const n = Math.max(f.arity, 1)
            const isVert = f.orientation === 'vertical'
            if (isVert) {
              const totalH = n * ROLE_W + (n - 1) * ROLE_GAP
              bx = f.x + ROLE_H / 2 + R - 1
              by = f.y - totalH / 2 - R + 1
            } else {
              const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
              bx = f.x + totalW / 2 + R - 1
              by = f.y - ROLE_H / 2 - R + 1
            }
          }
          return (
            <g key={f.occurrenceId ?? f.id} style={{ cursor: 'help', pointerEvents: 'all' }}
               onMouseEnter={e => handleMouseEnter(e, f.id)}
               onMouseLeave={() => setPopup(null)}>
              <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
              <circle cx={bx} cy={by} r={R} fill={badgeColour(f.id)}/>
              <text x={bx} y={by} textAnchor="middle" dominantBaseline="middle"
                fontSize={7} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>!</text>
            </g>
          )
        })}
        {visibleConstraints.filter(c => errorIds.has(c.id)).map(c => {
          const bx = c.x + R, by = c.y - R
          return (
            <g key={c.id} style={{ cursor: 'help', pointerEvents: 'all' }}
               onMouseEnter={e => handleMouseEnter(e, c.id)}
               onMouseLeave={() => setPopup(null)}>
              <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
              <circle cx={bx} cy={by} r={R} fill={badgeColour(c.id)}/>
              <text x={bx} y={by} textAnchor="middle" dominantBaseline="middle"
                fontSize={7} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>!</text>
            </g>
          )
        })}
        {(() => {
          const sts = (visibleSubtypes ?? []).filter(st => errorIds.has(st.id))
          if (sts.length === 0) return null
          const otMap     = Object.fromEntries(visibleOts.map(o => [o.id, o]))
          const nestedMap = Object.fromEntries(visibleFacts.filter(f => f.objectified).map(f => [f.id, f]))
          return sts.map(st => {
            const subBounds = playerBounds(st.subId,   otMap, nestedMap)
            const supBounds = playerBounds(st.superId, otMap, nestedMap)
            if (!subBounds || !supBounds) return null
            const from = rectBorderPoint(subBounds, supBounds.cx, supBounds.cy)
            const to   = rectBorderPoint(supBounds, subBounds.cx, subBounds.cy)
            const bx = (from.x + to.x) / 2
            const by = (from.y + to.y) / 2
            return (
              <g key={st.id} style={{ cursor: 'help', pointerEvents: 'all' }}
                 onMouseEnter={e => handleMouseEnter(e, st.id)}
                 onMouseLeave={() => setPopup(null)}>
                <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
                <circle cx={bx} cy={by} r={R} fill={badgeColour(st.id)}/>
                <text x={bx} y={by} textAnchor="middle" dominantBaseline="middle"
                  fontSize={7} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>!</text>
              </g>
            )
          })
        })()}
        {visibleOts.filter(ot => popIssueElementIds.has(ot.id)).map(ot => {
          const { w, h } = computeOtSize(ot)
          const bx = ot.x - w / 2 + 1, by = ot.y - h / 2 + 1
          return (
            <g key={`pop-${ot.occurrenceId ?? ot.id}`} style={{ cursor: 'help', pointerEvents: 'all' }}
               onMouseEnter={e => handlePopBadgeMouseEnter(e, ot.id)}
               onMouseLeave={() => setPopup(null)}>
              <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
              <circle cx={bx} cy={by} r={R} fill="#f5b400"/>
              <text x={bx} y={by} textAnchor="middle" dominantBaseline="middle"
                fontSize={7} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>!</text>
            </g>
          )
        })}
        {visibleFacts.filter(f => !f._implicit && popIssueElementIds.has(f.id)).map(f => {
          const fx = f.x, fy = f.y
          let bx, by
          if (f.objectified) {
            const b = nestedFactBounds({ ...f, x: fx, y: fy })
            bx = b.left + 1
            by = b.top  + 1
          } else {
            const n = Math.max(f.arity, 1)
            const isVert = f.orientation === 'vertical'
            if (isVert) {
              const totalH = n * ROLE_W + (n - 1) * ROLE_GAP
              bx = fx - ROLE_H / 2 - R + 1
              by = fy - totalH / 2 - R + 1
            } else {
              const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
              bx = fx - totalW / 2 - R + 1
              by = fy - ROLE_H / 2 - R + 1
            }
          }
          return (
            <g key={`pop-${f.occurrenceId ?? f.id}`} style={{ cursor: 'help', pointerEvents: 'all' }}
               onMouseEnter={e => handlePopBadgeMouseEnter(e, f.id)}
               onMouseLeave={() => setPopup(null)}>
              <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
              <circle cx={bx} cy={by} r={R} fill="#f5b400"/>
              <text x={bx} y={by} textAnchor="middle" dominantBaseline="middle"
                fontSize={7} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>!</text>
            </g>
          )
        })}
        {(() => {
          const sts = (visibleSubtypes ?? []).filter(st => popIssueElementIds.has(st.id))
          if (sts.length === 0) return null
          const otMap     = Object.fromEntries(visibleOts.map(o => [o.id, o]))
          const nestedMap = Object.fromEntries(visibleFacts.filter(f => f.objectified).map(f => [f.id, f]))
          return sts.map(st => {
            const subBounds = playerBounds(st.subId,   otMap, nestedMap)
            const supBounds = playerBounds(st.superId, otMap, nestedMap)
            if (!subBounds || !supBounds) return null
            const from = rectBorderPoint(subBounds, supBounds.cx, supBounds.cy)
            const to   = rectBorderPoint(supBounds, subBounds.cx, subBounds.cy)
            // Offset slightly from the midpoint so it doesn't overlap the
            // error badge if both are present on the same edge.
            const bx = (from.x + to.x) / 2 + R + 2
            const by = (from.y + to.y) / 2
            return (
              <g key={`pop-${st.id}`} style={{ cursor: 'help', pointerEvents: 'all' }}
                 onMouseEnter={e => handlePopBadgeMouseEnter(e, st.id)}
                 onMouseLeave={() => setPopup(null)}>
                <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
                <circle cx={bx} cy={by} r={R} fill="#f5b400"/>
                <text x={bx} y={by} textAnchor="middle" dominantBaseline="middle"
                  fontSize={7} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>!</text>
              </g>
            )
          })
        })()}
        {/* Population badges for constraints (exclusion / equality / subset violations).
            Schema-error badges sit at (c.x+R, c.y-R); population badges go to the
            left so both can be visible simultaneously. */}
        {(visibleConstraints ?? []).filter(c => popIssueElementIds.has(c.id)).map(c => {
          const bx = c.x - R, by = c.y - R
          return (
            <g key={`pop-${c.id}`} style={{ cursor: 'help', pointerEvents: 'all' }}
               onMouseEnter={e => handlePopBadgeMouseEnter(e, c.id)}
               onMouseLeave={() => setPopup(null)}>
              <circle cx={bx} cy={by} r={R + 2} fill="transparent"/>
              <circle cx={bx} cy={by} r={R} fill="#f5b400"/>
              <text x={bx} y={by} textAnchor="middle" dominantBaseline="middle"
                fontSize={7} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>!</text>
            </g>
          )
        })}
      </g>
      <BadgePopup popup={popup}/>
    </>
  )
}

// ── Draggable popup hook ──────────────────────────────────────────────────────
// Returns { dragOffset, onDragMouseDown } — apply transform + cursor to header.
function usePopupDrag() {
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const activeHandlers = useRef(null)

  useEffect(() => {
    return () => {
      if (activeHandlers.current) {
        document.removeEventListener('mousemove', activeHandlers.current.onMove)
        document.removeEventListener('mouseup',   activeHandlers.current.onUp)
        activeHandlers.current = null
      }
    }
  }, [])

  const onDragMouseDown = useCallback((e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX - offset.x
    const startY = e.clientY - offset.y
    const onMove = (ev) => setOffset({ x: ev.clientX - startX, y: ev.clientY - startY })
    const onUp   = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      activeHandlers.current = null
    }
    activeHandlers.current = { onMove, onUp }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [offset.x, offset.y])

  return { dragOffset: offset, onDragMouseDown }
}

// ── Frequency Range pop-up (stage 3 of internal frequency construction) ──────
function FrequencyRangePopup({ range, onChange, x, y, onDone, onAbort }) {
  const ref = useRef(null)
  const { dragOffset, onDragMouseDown } = usePopupDrag()

  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target)) onAbort() }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [onAbort])

  const POP_W = 280
  const pos = popupPos(x, y, POP_W)

  return createPortal(
    <div ref={ref}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); onDone() } }}
      style={{
        position: 'fixed', ...pos,
        transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)`,
        width: POP_W,
        overflowY: 'auto',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border)',
        borderRadius: 6,
        boxShadow: '0 4px 20px rgba(0,0,0,0.2)',
        padding: '10px 12px',
        zIndex: 10200,
        fontFamily: 'var(--font-ui)',
        fontSize: 12,
        color: 'var(--ink-2)',
      }}>
      <div
        onMouseDown={onDragMouseDown}
        style={{ fontSize: 10, fontWeight: 600, color: 'var(--ink-muted)',
          textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8,
          cursor: 'move', userSelect: 'none' }}>
        Frequency range
      </div>
      <ValueRangeEditor range={range} onChange={onChange} naturalNumbers={true}/>
      <button
        onClick={onDone}
        style={{
          marginTop: 8,
          padding: '4px 12px',
          background: 'var(--accent)',
          color: '#fff',
          border: 'none',
          borderRadius: 4,
          cursor: 'pointer',
          fontSize: 11,
          fontFamily: 'var(--font-ui)',
        }}>
        Done
      </button>
    </div>,
    document.body
  )
}

// ── Value Range pop-up ────────────────────────────────────────────────────────
function ValueRangePopup({ title, initialRange, onCommit, x, y, onClose, naturalNumbers }) {
  const ref = useRef(null)
  const [range, setRange] = React.useState(initialRange)
  // Enter in a field blurs it (applying its value via onChange) and then bubbles
  // up to the popup's own Enter handler in the same event, before React has
  // re-rendered. Commit from a ref so that last edit is not lost.
  const rangeRef = useRef(initialRange)
  const updateRange = (r) => { rangeRef.current = r; setRange(r) }
  const { dragOffset, onDragMouseDown } = usePopupDrag()

  useEffect(() => {
    const onDown = (e) => { if (!ref.current?.contains(e.target)) onClose() }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [onClose])

  const commit = () => { onCommit(rangeRef.current); onClose() }

  const POP_W = 280
  const pos = popupPos(x, y, POP_W)

  return createPortal(
    <div ref={ref}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit() } }}
      style={{
        position: 'fixed',
        ...pos,
        transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)`,
        width: POP_W,
        overflowY: 'auto',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border)',
        borderRadius: 6,
        boxShadow: '0 4px 20px rgba(0,0,0,0.2)',
        padding: '10px 12px',
        zIndex: 10200,
        fontFamily: 'var(--font-ui)',
        fontSize: 12,
        color: 'var(--ink-2)',
      }}>
      <div
        onMouseDown={onDragMouseDown}
        style={{ fontSize: 10, fontWeight: 600, color: 'var(--ink-muted)',
          textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8,
          cursor: 'move', userSelect: 'none' }}>
        {title}
      </div>
      <ValueRangeEditor range={range} onChange={updateRange} naturalNumbers={naturalNumbers}/>
      <button
        onClick={commit}
        style={{
          marginTop: 8,
          padding: '4px 12px',
          background: 'var(--accent)',
          color: '#fff',
          border: 'none',
          borderRadius: 4,
          cursor: 'pointer',
          fontSize: 11,
          fontFamily: 'var(--font-ui)',
        }}>
        Done
      </button>
    </div>,
    document.body
  )
}

// The pan/zoom transform of the diagram. Only this and GridPatterns re-render
// on a pan: `children` are the same elements, so React skips them.
function ViewportGroup({ children }) {
  const pan  = useOrmStore(s => s.pan)
  const zoom = useOrmStore(s => s.zoom)
  return <g transform={`translate(${pan.x},${pan.y}) scale(${zoom})`}>{children}</g>
}

function GridPatterns() {
  const pan  = useOrmStore(s => s.pan)
  const zoom = useOrmStore(s => s.zoom)
  return (
    <>
      <pattern id="gridSm" width={20 * zoom} height={20 * zoom}
        x={pan.x % (20 * zoom)} y={pan.y % (20 * zoom)}
        patternUnits="userSpaceOnUse">
        <path d={`M ${20 * zoom} 0 L 0 0 0 ${20 * zoom}`}
          fill="none" stroke="var(--dg-grid-sm)" strokeWidth="0.5"/>
      </pattern>
      <pattern id="gridLg" width={100 * zoom} height={100 * zoom}
        x={pan.x % (100 * zoom)} y={pan.y % (100 * zoom)}
        patternUnits="userSpaceOnUse">
        <rect width={100 * zoom} height={100 * zoom} fill="url(#gridSm)"/>
        <path d={`M ${100 * zoom} 0 L 0 0 0 ${100 * zoom}`}
          fill="none" stroke="var(--dg-grid-lg)" strokeWidth="1"/>
      </pattern>
    </>
  )
}

export default function Canvas() {
  const store = useOrmStoreIgnoring('pan')
  const { objectTypes: visibleOts, facts: visibleFacts, constraints: visibleConstraints, subtypes: visibleSubtypes, erdSchemaIds, classSchemaIds } = useDiagramElements()
  const sharedIds = store.getSharedIds?.() ?? new Set()
  const activeDiagram = store.diagrams.find(d => d.id === store.activeDiagramId)
  const visibleNotes = activeDiagram?.notes ?? []
  // A relational schema's diagram may be drawn as a read-only ERD instead.
  // An RDF schema's diagram is drawn as a class diagram (RdfView.jsx), read
  // like an ERD: no tools, boxes found by the rubber band through the DOM.
  const rdfClasses = isClassDiagram(store, activeDiagram)
  const erd = isErdDiagram(store, activeDiagram) || rdfClasses
  // Namespace tabs, fills and legend (NamespaceLayer.jsx).
  const nsMarks = React.useMemo(() => (activeDiagram && !erd
      ? diagramNamespaceMarks(store, activeDiagram, [...visibleOts, ...visibleFacts]) : null),
    [store.namespaces, store.schemas, activeDiagram, erd, visibleOts, visibleFacts])
  const nsFillOf = (el) => {
    if (nsMarks?.style !== 'fill') return undefined
    const m = nsMarks.marks.get(el.id)
    return m?.marked ? paleOf(m.ns.colour) : undefined
  }

  // ── Note inline editing ──────────────────────────────────────────────────
  const [noteEditing, setNoteEditing] = useState(null)  // { noteId, text } | null
  // The note editor and frequency popup are placed in screen space, so while
  // either is open Canvas re-renders on a pan to keep them in place.
  const overlayPan = useOrmStore(s => (noteEditing || s.frequencyConstruction?.stage === 3) ? s.pan : null)

  const commitNoteEdit = useCallback(() => {
    if (!noteEditing) return
    store.updateNote(noteEditing.noteId, { text: noteEditing.text })
    setNoteEditing(null)
  }, [noteEditing, store])

  // ── Note "remove subject" dim state ─────────────────────────────────────
  const rsNote = store.noteRemoveSubjectDraft
    ? visibleNotes.find(n => n.id === store.noteRemoveSubjectDraft.noteId) : null
  const rsIds  = rsNote ? new Set((rsNote.connectors ?? []).map(c => c.targetId)) : null

  // "Pick a note" mode — initiated by the Note Connector tool button
  const isNotePickMode = store.tool === 'addNoteConnector'

  // ── Query edit state ─────────────────────────────────────────────────────
  const qd = store.queryEditDraft
  // A query is shown (queryIndexHighlight) or edited: what is not in it is dimmed.
  const queryDim = !!(qd || store.queryIndexHighlight)

  // ── Dim mode — non-interactive elements dimmed while a tool is active ─────
  const dimMode = (() => {
    if (qd) return null  // query edit handles its own dimming
    const { tool, linkDraft, sequenceConstruction, uniquenessConstruction, frequencyConstruction, pendingTargetPick } = store
    const objectifiedIds = new Set(visibleFacts.filter(f => f.objectified).map(f => f.id))
    const NONE = null          // null = all elements of this type are undimmed
    const ALL  = new Set()    // empty Set = all elements of this type are dimmed

    if (pendingTargetPick) {
      return { factIds: objectifiedIds, otIds: NONE, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true, dimInnerFact: true }
    }
    if (tool === 'addSubtype') {
      // Value types cannot be subtype endpoints — only entity OTs and entity-objectified facts.
      const entityOtIds = new Set(visibleOts.filter(o => o.kind === 'entity').map(o => o.id))
      const entityFactIds = new Set(visibleFacts.filter(f => f.objectified && f.objectifiedKind !== 'value').map(f => f.id))
      return { factIds: entityFactIds, otIds: entityOtIds, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true, dimInnerFact: true }
    }
    if (linkDraft?.type === 'subtypeEndpointPick') {
      const pickSt = store.subtypes.find(x => x.id === linkDraft.stId)
      if (pickSt) {
        const targetSchemaId = linkDraft.subOccId === null ? pickSt.subId : pickSt.superId
        const candidateOtIds = new Set(visibleOts.filter(o => o.id === targetSchemaId).map(o => o.id))
        const candidateFactIds = new Set(visibleFacts.filter(f => f.objectified && f.id === targetSchemaId).map(f => f.id))
        return { factIds: candidateFactIds, otIds: candidateOtIds, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true, dimInnerFact: true }
      }
    }
    if (linkDraft?.type === 'constraintEndpointPick') {
      const pick = linkDraft.pendingPicks?.[0]
      if (pick) {
        if (pick.kind === 'ot') {
          return { factIds: new Set(), otIds: new Set(visibleOts.filter(o => o.id === pick.schemaId).map(o => o.id)), subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true }
        }
        return { factIds: new Set(visibleFacts.filter(f => f.id === pick.schemaId).map(f => f.id)), otIds: new Set(), subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true, dimInnerFact: true }
      }
    }
    if (tool === 'assignRole') {
      if (linkDraft?.type === 'roleAssign' && linkDraft.factId != null) {
        return { factIds: new Set([...objectifiedIds, linkDraft.factId]), otIds: NONE, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true, dimInnerFact: true }
      }
      return { factIds: NONE, otIds: ALL, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true, dimObjectification: true }
    }
    if (tool === 'toggleMandatory') {
      return { factIds: NONE, otIds: ALL, subtypesDim: true, constraintsDim: true, connectorsDim: true, dimObjectification: true }
    }
    if (uniquenessConstruction) {
      return { factIds: new Set([uniquenessConstruction.factId]), otIds: ALL, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true }
    }
    if (frequencyConstruction) {
      return { factIds: new Set([frequencyConstruction.factId]), otIds: ALL, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true }
    }
    if (tool === 'addInternalUniqueness') {
      return { factIds: NONE, otIds: ALL, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true }
    }
    if (tool === 'addInternalFrequency') {
      return { factIds: NONE, otIds: ALL, subtypesDim: true, constraintsDim: true, connectorsDim: true, impliedLinksDim: true }
    }
    if (sequenceConstruction) {
      const scConstraint = store.constraints.find(c => c.id === sequenceConstruction.constraintId)
      if (scConstraint?.constraintType === 'valueComparison') {
        const vcFactIds = new Set(
          visibleFacts.filter(f =>
            f.roles.some(r => store.objectTypes.find(o => o.id === r.objectTypeId)?.kind === 'value')
          ).map(f => f.id)
        )
        // Entities with a collapsed value-type ref mode stand for their ref fact's value role.
        const vcOtIds = new Set(visibleOts.filter(ot => collapsedRefValueRole(ot)).map(ot => ot.id))
        return { factIds: vcFactIds, otIds: vcOtIds, subtypesDim: true, constraintsDim: true, connectorsDim: true }
      }
      // Entities with a collapsed value-type ref mode stand for their ref fact's value role.
      const refOtIds = new Set(visibleOts.filter(ot => collapsedRefValueRole(ot)).map(ot => ot.id))
      return { factIds: NONE, otIds: refOtIds, subtypesDim: false, constraintsDim: true, connectorsDim: true }
    }
    if (tool === 'connectConstraint') {
      return { factIds: ALL, otIds: ALL, subtypesDim: true, constraintsDim: false, connectorsDim: true }
    }
    if (tool === 'addConstraint:valueRange') {
      const eligibleOtIds = new Set(
        visibleOts.filter(ot => ot.kind === 'value' || collapsedRefValueRole(ot)).map(ot => ot.id)
      )
      return { factIds: NONE, otIds: eligibleOtIds, subtypesDim: true, constraintsDim: true, connectorsDim: true, dimObjectification: true }
    }
    if (tool === 'addConstraint:cardinality') {
      return { factIds: NONE, otIds: NONE, subtypesDim: true, constraintsDim: true, connectorsDim: true }
    }
    return null
  })()

  // Choosing roles (or a constraint) for a constraint: candidates are tinted and
  // only they get the dashed hover ring (index.css, .picking); the fact type
  // itself is no click target, so it gets none.
  const isPicking = !qd && !!(store.uniquenessConstruction || store.frequencyConstruction?.stage === 2
    || store.sequenceConstruction || PICKING_TOOLS.has(store.tool))

  const isFactDimmed  = (f)  => dimMode?.factIds != null && !dimMode.factIds.has(f.id)
  const isOtDimmed    = (ot) => dimMode?.otIds   != null && !dimMode.otIds.has(ot.id)
  const queryOpacity  = (id) => {
    if (!queryReachable) return null
    return queryReachable.has(id) ? 1 : 0.2
  }

  // During query construction: set of original IDs that are NOT selectable next (used by SubtypeArrows/RoleConnectors)
  const queryOriginals = qd ? new Set(qd.atoms.map(at => at.originalId)) : null
  const queryReachable = (() => {
    if (!qd) return null
    if (!qd.pendingClick) return new Set()  // no first click yet — all originals dimmed

    // After first click on an atom: only originals directly reachable from its underlying original
    const pending = qd.pendingClick
    const reachable = new Set()  // intentionally empty — no 0.45 tier

    if (pending.type === 'otAtom') {
      const pendingOrigId = qd.atoms.find(a => a.id === pending.id)?.originalId
      if (pendingOrigId) {
        if (store.objectTypes.some(o => o.id === pendingOrigId)) {
          store.facts.forEach(f => {
            if (!f._implicit && f.roles.some(r => r.objectTypeId === pendingOrigId))
              reachable.add(f.id)
          })
          store.subtypes.forEach(st => {
            if (st.subId === pendingOrigId || st.superId === pendingOrigId)
              reachable.add(st.subId === pendingOrigId ? st.superId : st.subId)
          })
        } else {
          // Objectified fact used as outer-frame OT click: treat as a regular OT.
          // Find facts that use this objectified fact as a role player, and OTs via subtype edges.
          store.facts.forEach(f => {
            if (!f._implicit && f.roles.some(r => r.objectTypeId === pendingOrigId))
              reachable.add(f.id)
          })
          store.subtypes.forEach(st => {
            if (st.subId === pendingOrigId || st.superId === pendingOrigId)
              reachable.add(st.subId === pendingOrigId ? st.superId : st.subId)
          })
        }
      }
    } else if (pending.type === 'factAtomRole') {
      const factOrigId = qd.atoms.find(a => a.id === pending.id)?.originalId
      const fact = factOrigId ? store.facts.find(f => f.id === factOrigId) : null
      if (fact) {
        const otId = fact.roles[pending.roleIndex]?.objectTypeId
        if (otId) reachable.add(otId)
      }
    } else if (pending.type === 'subtypeAtom') {
      const stOrigId = qd.atoms.find(a => a.id === pending.id)?.originalId
      const st = stOrigId ? store.subtypes.find(s => s.id === stOrigId) : null
      if (st) { reachable.add(st.subId); reachable.add(st.superId) }
    }

    return reachable
  })()

  const svgRef = useRef(null)
  const [dragState, setDragState]     = useState(null)
  const [bandRect, setBandRect]       = useState(null)  // { x1,y1,x2,y2 } world coords | null
  const [mousePos, setMousePos]       = useState({ x: 0, y: 0 })
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [spaceDown, setSpaceDown]     = useState(false)
  const spaceRef                      = useRef(false)   // always-current mirror for event handlers
  const [contextMenu, setContextMenu] = useState(null) // { x, y, items } | null
  const [vrPopup, setVrPopup] = useState(null)         // { factId?, roleIndex?, otId?, x, y } | null

  const closeContextMenu = useCallback(() => setContextMenu(null), [])

  // ── Note hit-testing (for connectors and remove-subject) ────────────────
  const hitTestElement = useCallback((wx, wy) => {
    for (const c of visibleConstraints) {
      if (Math.hypot(wx - c.x, wy - c.y) < 14) return c.id
    }
    for (const ot of visibleOts) {
      const { w: ow, h: oh } = computeOtSize(ot)
      if (Math.abs(wx - ot.x) < ow / 2 && Math.abs(wy - ot.y) < oh / 2) return ot.id
    }
    for (const f of visibleFacts) {
      const b = factBounds(f)
      if (wx >= b.left && wx <= b.right && wy >= b.top && wy <= b.bottom) return f.id
    }
    const diag = store.diagrams.find(d => d.id === store.activeDiagramId)
    for (const f of visibleFacts.filter(vf => vf.objectified)) {
      for (const il of (f.implicitLinks || []).filter(il => store.isImplicitLinkShown(f.id, il.roleIndex))) {
        const role   = f.roles[il.roleIndex]
        const assoc  = visibleOts.find(o => o.id === role?.objectTypeId)
                    || visibleFacts.find(vf => vf.id === role?.objectTypeId && vf.objectified)
        if (assoc) {
          const ilPos = diag?.implicitLinkPositions?.[`${f.id}:il:${il.roleIndex}`]
          const ilX   = ilPos?.x ?? Math.round((f.x + assoc.x) / 2)
          const ilY   = ilPos?.y ?? Math.round((f.y + assoc.y) / 2)
          if (Math.hypot(wx - ilX, wy - ilY) < 18) return `${f.id}_il_${il.roleIndex}`
        }
      }
    }
    for (const st of visibleSubtypes) {
      const otMap     = Object.fromEntries(visibleOts.map(o => [o.id, o]))
      const nestedMap = Object.fromEntries(visibleFacts.filter(vf => vf.objectified).map(vf => [vf.id, vf]))
      const subB = playerBounds(st.subId,   otMap, nestedMap)
      const supB = playerBounds(st.superId,  otMap, nestedMap)
      if (subB && supB) {
        const from = rectBorderPoint(subB, supB.cx, supB.cy)
        const to   = rectBorderPoint(supB, subB.cx, subB.cy)
        const dx = to.x - from.x, dy = to.y - from.y
        const lenSq = dx * dx + dy * dy
        const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((wx - from.x) * dx + (wy - from.y) * dy) / lenSq))
        const dist = Math.hypot(wx - (from.x + t * dx), wy - (from.y + t * dy))
        if (dist < 8) return st.id
      }
    }
    return null
  }, [visibleOts, visibleFacts, visibleConstraints, visibleSubtypes, store])

  // ── Note context menu ────────────────────────────────────────────────────
  const handleNoteContextMenu = useCallback((note, e) => {
    store.select(note.id, 'note')
    setContextMenu({
      x: e.clientX, y: e.clientY,
      items: [
        { label: 'Add subject',    action: () => store.startNoteConnector(note.id) },
        { label: 'Remove subject', removal: false, disabled: !(note.connectors?.length),
          action: () => store.startNoteRemoveSubject(note.id) },
        '---',
        { label: 'Delete note', danger: true, action: () => store.deleteNote(note.id) },
      ],
    })
  }, [store])

  const {
    handleMultiSelectionContextMenu,
    handleImplicitLinkContextMenu,
    handleOtContextMenu,
    handleRoleContextMenu,
    handleFactContextMenu,
    handleIfContextMenu,
    handleRoleValueContextMenu,
    handleRoleCrContextMenu,
    handleNestedVrContextMenu,
    handleNestedCrContextMenu,
    handleOtValueRangeContextMenu,
    handleOtCardinalityRangeContextMenu,
    handleMandatoryDotContextMenu,
    handleUniquenessBarContextMenu,
    handleImplicitLinkBarContextMenu,
    handleSubtypeContextMenu,
    handleConstraintContextMenu,
  } = useContextMenuHandlers(store, setContextMenu, setVrPopup)

  // Selected rule nodes of a mapping diagram: split them off into a new
  // diagram (laid out afresh), or take them off this one.
  const handleRuleContextMenu = useCallback((e, diagramId) => {
    const ids = useOrmStore.getState().selectedRuleIds ?? []
    if (!ids.length) return
    const n = ids.length === 1 ? 'Rule' : `${ids.length} Rules`
    const st = useOrmStore.getState
    setContextMenu({
      x: e.clientX, y: e.clientY,
      items: [
        { label: `Move ${n} to new diagram`, title: 'Elements still linked to rules that stay here are kept on both diagrams',
          action: () => st().rulesToNewDiagram(diagramId, ids, { move: true, layout: layoutMappingDiagram }) },
        { label: `Copy ${n} to new diagram`,
          action: () => st().rulesToNewDiagram(diagramId, ids, { layout: layoutMappingDiagram }) },
        '---',
        { label: `Remove ${n} from diagram`, action: () => { st().hideMappingRules(diagramId, ids); st().setRuleSelection([]) } },
      ],
    })
  }, [setContextMenu])

  const handleRoleValueClick = useCallback((fact, roleIndex, clientX, clientY) => {
    store.setTool('select')
    setVrPopup({ factId: fact.id, roleIndex, x: clientX, y: clientY })
  }, [store])

  const handleOtValueRangeClick = useCallback((ot, clientX, clientY) => {
    store.setTool('select')
    setVrPopup({ otId: ot.id, x: clientX, y: clientY })
  }, [store])

  const handleNestedFactVrClick = useCallback((fact, clientX, clientY) => {
    store.setTool('select')
    setVrPopup({ nestedFactId: fact.id, x: clientX, y: clientY })
  }, [store])

  const handleOtCardinalityRangeClick = useCallback((ot, clientX, clientY) => {
    store.setTool('select')
    setVrPopup({ otId: ot.id, x: clientX, y: clientY, naturalNumbers: true, title: `Cardinality range — ${ot.name || 'Object type'}` })
  }, [store])

  const handleRoleCardinalityClick = useCallback((fact, roleIndex, clientX, clientY) => {
    store.setTool('select')
    setVrPopup({ factId: fact.id, roleIndex, x: clientX, y: clientY, naturalNumbers: true, title: `Cardinality range — Role ${roleIndex + 1}` })
  }, [store])

  const handleNestedFactCrClick = useCallback((fact, clientX, clientY) => {
    store.setTool('select')
    setVrPopup({ nestedFactId: fact.id, x: clientX, y: clientY, naturalNumbers: true, title: `Cardinality range — ${fact.objectifiedName || 'objectified fact type'}` })
  }, [store])

  // Canvas doesn't re-render on a pan (see ViewportGroup), so `pan` is read
  // from the store when needed rather than from `store`.
  const screenToWorld = useCallback((sx, sy) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    const { pan, zoom } = useOrmStore.getState()
    return {
      x: (sx - rect.left - pan.x) / zoom,
      y: (sy - rect.top  - pan.y) / zoom,
    }
  }, [])

  const worldToScreen = useCallback((wx, wy) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    const { pan, zoom } = useOrmStore.getState()
    return {
      x: wx * zoom + pan.x + rect.left,
      y: wy * zoom + pan.y + rect.top,
    }
  }, [])

  // ── background click / placement ────────────────────────────────────────
  const handleSVGMouseDown = useCallback((e) => {
    const isBackground = e.target === svgRef.current || e.target.closest('.canvas-bg')
    if (!isBackground) return

    // ERD view: no tools; as on an ORM2 diagram a background drag selects
    // tables by a rubber band (a click clears the selection), and a middle
    // or Space drag pans.
    {
      const st = useOrmStore.getState()
      const ad = st.diagrams.find(d => d.id === st.activeDiagramId)
      if (isErdDiagram(st, ad) || isClassDiagram(st, ad)) {
        if (e.button !== 0 && e.button !== 1) return
        e.preventDefault()
        if (e.button === 1 || spaceRef.current) {
          setDragState({ type: 'pan', startX: e.clientX, startY: e.clientY, origX: st.pan.x, origY: st.pan.y })
          return
        }
        if (!e.shiftKey) st.clearSelection()
        const { x: wx, y: wy } = screenToWorld(e.clientX, e.clientY)
        setDragState({ type: 'band', startX: e.clientX, startY: e.clientY, wx, wy, active: false, endWx: wx, endWy: wy, additive: e.shiftKey })
        setBandRect(null)
        return
      }
    }

    // Target pick mode: background click cancels it
    if (store.pendingTargetPick) { store.cancelTargetPick(); return }

    // Query edit mode: background click cancels any pending connection, but not the edit itself
    if (store.queryEditDraft) { if (e.button === 0) store.cancelQueryPendingClick(); return }

    // Selection-mode tools: no panning, cancel on background click
    if (isSelectionMode(store.tool)) {
      if (e.button === 0) {
        if (store.uniquenessConstruction) { store.abandonUniquenessConstruction() }
        if (store.frequencyConstruction) { store.abandonFrequencyConstruction() }
        if (store.sequenceConstruction) { store.abandonSequenceConstruction() }
        if (store.linkDraft) { store.clearLinkDraft() }
        store.setTool('select')
        e.preventDefault()
        return
      }
      return // ignore all other buttons in selection mode
    }

    // Sequence construction (from double-clicking constraint): cancel on background click
    if (store.sequenceConstruction && e.button === 0) {
      store.abandonSequenceConstruction()
      e.preventDefault()
      return
    }

    // Middle-click → pan
    if (e.button === 1 || (e.button === 0 && spaceRef.current)) {
      e.preventDefault()
      setDragState({ type: 'pan', startX: e.clientX, startY: e.clientY,
                     origX: useOrmStore.getState().pan.x, origY: useOrmStore.getState().pan.y })
      return
    }
    if (e.button !== 0) return

    let { x, y } = screenToWorld(e.clientX, e.clientY)
    if (snapEnabled) { x = snap(x); y = snap(y) }

    if (store.tool === 'addNote')          { store.addNote(x, y);   store.setTool('select'); return }
    if (store.tool === 'addNoteConnector') { store.setTool('select'); return }
    if (store.tool === 'addEntity')     { store.addEntity(x, y); store.setTool('select'); return }
    if (store.tool === 'addValue')      { store.addValue(x, y);  store.setTool('select'); return }
    if (store.tool === 'addFact2')      { store.addFact(x, y, 2); store.setTool('select'); return }
    if (store.tool === 'addNestedFact')      { store.addNestedFact(x, y, 2); store.setTool('select'); return }
    if (store.tool.startsWith('addConstraint:') && store.tool !== 'addConstraint:valueRange' && store.tool !== 'addConstraint:cardinality') {
      const type = store.tool.split(':')[1]
      const id = store.addConstraint(type, x, y)
      store.setTool('select')
      // A formula constraint is written in the rule editor.
      if (type === 'formula') store.openRuleEditor({ formulaId: id })
      return
    }
    if (store.uniquenessConstruction) {
      store.abandonUniquenessConstruction()
      store.setTool('select')
      return
    }
    if (store.frequencyConstruction) {
      store.abandonFrequencyConstruction()
      store.setTool('select')
      return
    }
    if (store.sequenceConstruction) {
      store.abandonSequenceConstruction()
      if (useOrmStore.getState().tool === 'connectConstraint') {
        store.clearSelection()
        store.setTool('select')
      }
      return
    }
    if (store.tool === 'assignRole' || store.tool === 'addSubtype' || store.tool === 'toggleMandatory' || store.tool === 'addInternalUniqueness' || store.tool === 'addInternalFrequency' || store.tool === 'addConstraint:valueRange' || store.tool === 'addConstraint:cardinality') { store.setTool('select'); return }
    if (store.tool === 'connectConstraint') { store.clearSelection(); store.setTool('select'); return }
    if (store.linkDraft) { store.clearLinkDraft(); return }

    // In select mode: start rubber-band (replaces left-drag pan)
    if (!e.shiftKey) store.clearSelection()
    const { x: wx, y: wy } = screenToWorld(e.clientX, e.clientY)
    setDragState({ type: 'band', startX: e.clientX, startY: e.clientY,
                   wx, wy, active: false, endWx: wx, endWy: wy,
                   additive: e.shiftKey })
    setBandRect(null)
    e.preventDefault()
  }, [store, screenToWorld, snapEnabled])

  // ── element drag start (called by child nodes) ──────────────────────────
  const handleDragStart = useCallback((id, kind, e, occurrenceId) => {
    // Query edit mode: no dragging allowed
    if (store.queryEditDraft) return
    // Selection-mode tools and sequence construction handle interactions in child components; prevent fallback dragging
    if (isSelectionMode(store.tool) || store.sequenceConstruction) return

    // If we're in roleAssign mode and the drag starts on an object type,
    // start the link-draft rather than dragging the element.
    if (store.tool === 'assignRole' && kind !== 'fact' && kind !== 'constraint') {
      store.setLinkDraft({ type: 'roleAssign', objectTypeId: id })
      e.stopPropagation()
      return
    }

    // Handle implicit link drag
    if (kind === 'implicitLink') {
      const [factId, roleIndex] = id.split('_il_').map((v, i) => i === 0 ? v : Number(v))
      const parentFact = visibleFacts.find(f => f.id === factId)
      const il = parentFact?.implicitLinks?.find(l => l.roleIndex === roleIndex)
      if (!parentFact || !il) return
      const diag = store.diagrams.find(d => d.id === store.activeDiagramId)
      const ilPos = diag?.implicitLinkPositions?.[`${factId}:il:${roleIndex}`]
      const role = parentFact.roles[roleIndex]
      const associatedOtid = role?.objectTypeId
      const associatedOt = visibleOts.find(o => o.id === associatedOtid)
      const associatedNf = !associatedOt ? visibleFacts.find(f => f.id === associatedOtid && f.objectified) : null
      const defaultX = (associatedOt || associatedNf) ? Math.round((parentFact.x + (associatedOt || associatedNf).x) / 2) : parentFact.x
      const defaultY = (associatedOt || associatedNf) ? Math.round((parentFact.y + (associatedOt || associatedNf).y) / 2) : parentFact.y
      const origX = ilPos?.x ?? il.x ?? defaultX
      const origY = ilPos?.y ?? il.y ?? defaultY
      setDragState({ type: 'element', id, kind: 'implicitLink',
                     startX: e.clientX, startY: e.clientY,
                     origX, origY,
                     implicitFactId: factId, implicitRoleIndex: roleIndex })
      return
    }

    const multiIds = store.multiSelectedIds
    const multiOccIds = store.multiSelectedOccurrenceIds
    const isInMultiSelect = multiOccIds.length > 0
      ? (occurrenceId ? multiOccIds.includes(occurrenceId) : multiIds.includes(id))
      : (multiIds.length > 0 && multiIds.includes(id))
    if (isInMultiSelect) {
      // Multi-element drag — record initial position from diagram-positioned elements
      let elements = []
      if (multiOccIds.length > 0) {
        // Occurrence-aware: one entry per occurrence
        for (const oid of multiOccIds) {
          const ot = visibleOts.find(o => o.occurrenceId === oid)
          if (ot) { elements.push({ id: ot.id, occurrenceId: oid, kind: 'ot', origX: ot.x, origY: ot.y }); continue }
          const f = visibleFacts.find(f => f.occurrenceId === oid)
          if (f) { elements.push({ id: f.id, occurrenceId: oid, kind: 'fact', origX: f.x, origY: f.y }); continue }
          const c = visibleConstraints.find(c => c.constraintOccurrenceId === oid)
          if (c) { elements.push({ id: c.id, constraintOccurrenceId: oid, kind: 'constraint', origX: c.x, origY: c.y }) }
        }
        // Also add non-occurrence items (subtypes, implicit links) from multiSelectedIds
        for (const sid of multiIds) {
          const alreadyAdded = elements.some(el => el.id === sid)
          if (alreadyAdded) continue
          if (sid.includes('_il_')) {
            const [factId, roleIndex] = sid.split('_il_').map((v, i) => i === 0 ? v : Number(v))
            const parentFact = visibleFacts.find(f => f.id === factId)
            const il = parentFact?.implicitLinks?.find(l => l.roleIndex === roleIndex)
            if (parentFact && il) {
              const diag = store.diagrams.find(d => d.id === store.activeDiagramId)
              const ilPos = diag?.implicitLinkPositions?.[`${factId}:il:${roleIndex}`]
              const role = parentFact.roles[roleIndex]
              const associatedOtid = role?.objectTypeId
              const associatedOt = visibleOts.find(o => o.id === associatedOtid)
              const associatedNf = !associatedOt ? visibleFacts.find(f => f.id === associatedOtid && f.objectified) : null
              const defaultX = (associatedOt || associatedNf) ? Math.round((parentFact.x + (associatedOt || associatedNf).x) / 2) : parentFact.x
              const defaultY = (associatedOt || associatedNf) ? Math.round((parentFact.y + (associatedOt || associatedNf).y) / 2) : parentFact.y
              elements.push({ id: sid, kind: 'implicitLink', origX: ilPos?.x ?? il.x ?? defaultX, origY: ilPos?.y ?? il.y ?? defaultY, implicitFactId: factId, implicitRoleIndex: roleIndex })
            }
          }
        }
      } else {
        // Legacy schema-ID-based drag — collects ALL visible occurrences per schema ID
        // and passes occurrenceId so moveOccurrence is used instead of moveFact/moveObjectType.
        // This prevents multi-occurrence facts from having occurrences scattered when only
        // one of them is moved (which would leave "isolated" role connectors behind).
        const getPos = (eid) => {
          const otOccs = visibleOts.filter(o => o.id === eid)
          if (otOccs.length > 0) return otOccs.map(o => ({ id: eid, kind: 'ot', origX: o.x, origY: o.y, occurrenceId: o.occurrenceId ?? null }))
          const factOccs = visibleFacts.filter(f => f.id === eid)
          if (factOccs.length > 0) return factOccs.map(f => ({ id: eid, kind: 'fact', origX: f.x, origY: f.y, occurrenceId: f.occurrenceId ?? null }))
          const cOccs = visibleConstraints.filter(c => c.id === eid)
          if (cOccs.length > 0) return cOccs.map(c => ({ id: eid, kind: 'constraint', origX: c.x, origY: c.y, constraintOccurrenceId: c.constraintOccurrenceId ?? null }))
          if (eid.includes('_il_')) {
            const [factId, roleIndex] = eid.split('_il_').map((v, i) => i === 0 ? v : Number(v))
            const parentFact = visibleFacts.find(f => f.id === factId)
            const il = parentFact?.implicitLinks?.find(l => l.roleIndex === roleIndex)
            if (parentFact && il) {
              const diag = store.diagrams.find(d => d.id === store.activeDiagramId)
              const ilPos = diag?.implicitLinkPositions?.[`${factId}:il:${roleIndex}`]
              const role = parentFact.roles[roleIndex]
              const associatedOtid = role?.objectTypeId
              const associatedOt = visibleOts.find(o => o.id === associatedOtid)
              const associatedNf = !associatedOt ? visibleFacts.find(f => f.id === associatedOtid && f.objectified) : null
              const defaultX = (associatedOt || associatedNf) ? Math.round((parentFact.x + (associatedOt || associatedNf).x) / 2) : parentFact.x
              const defaultY = (associatedOt || associatedNf) ? Math.round((parentFact.y + (associatedOt || associatedNf).y) / 2) : parentFact.y
              return [{ id: eid, kind: 'implicitLink', origX: ilPos?.x ?? il.x ?? defaultX, origY: ilPos?.y ?? il.y ?? defaultY, implicitFactId: factId, implicitRoleIndex: roleIndex }]
            }
          }
          return []
        }
        elements = multiIds.flatMap(getPos)
      }
      setDragState({ type: 'multiElement', startX: e.clientX, startY: e.clientY, elements })
      return
    }

    if (kind === 'note') {
      const diag = store.diagrams.find(d => d.id === store.activeDiagramId)
      const noteEl = (diag?.notes ?? []).find(n => n.id === id)
      if (!noteEl) return
      store.select(id, 'note')
      setDragState({ type: 'element', id, kind: 'note',
                     startX: e.clientX, startY: e.clientY,
                     origX: noteEl.x, origY: noteEl.y })
      return
    }

    const el = kind === 'fact'
      ? (occurrenceId ? visibleFacts.find(f => f.occurrenceId === occurrenceId) : visibleFacts.find(f => f.id === id))
      : kind === 'constraint'
        ? (occurrenceId ? visibleConstraints.find(c => c.constraintOccurrenceId === occurrenceId) : visibleConstraints.find(c => c.id === id))
        : (occurrenceId ? visibleOts.find(o => o.occurrenceId === occurrenceId) : visibleOts.find(o => o.id === id))
    if (!el) return
    setDragState({ type: 'element', id, kind,
                   startX: e.clientX, startY: e.clientY,
                   origX: el.x, origY: el.y,
                   occurrenceId: occurrenceId ?? null })
  }, [store, visibleOts, visibleFacts, visibleConstraints])

  // ── mouse move ──────────────────────────────────────────────────────────
  const handleMouseMove = useCallback((e) => {
    const world = screenToWorld(e.clientX, e.clientY)
    setMousePos(world)
    if (!dragState) return

    const dx = e.clientX - dragState.startX
    const dy = e.clientY - dragState.startY

    if (dragState.type === 'pan') {
      store.setPan(dragState.origX + dx, dragState.origY + dy)
    } else if (dragState.type === 'element') {
      if (dx * dx + dy * dy < 16) return
      let wx = dragState.origX + dx / store.zoom
      let wy = dragState.origY + dy / store.zoom
      if (snapEnabled) { wx = snap(wx); wy = snap(wy) }
      if (dragState.kind === 'fact') {
        if (dragState.occurrenceId) store.moveOccurrence(dragState.occurrenceId, wx, wy)
        else store.moveFact(dragState.id, wx, wy)
      } else if (dragState.kind === 'constraint') {
        if (dragState.occurrenceId) store.moveConstraintOccurrence(dragState.occurrenceId, wx, wy)
        else store.moveConstraint(dragState.id, wx, wy)
      }
      else if (dragState.kind === 'implicitLink') store.updateImplicitLink(dragState.implicitFactId, dragState.implicitRoleIndex, { x: snapEnabled ? snap(wx) : wx, y: snapEnabled ? snap(wy) : wy }, { x: dragState.origX, y: dragState.origY })
      else if (dragState.kind === 'note')       store.updateNote(dragState.id, { x: snapEnabled ? snap(wx) : wx, y: snapEnabled ? snap(wy) : wy })
      else {
        if (dragState.occurrenceId) store.moveOccurrence(dragState.occurrenceId, wx, wy)
        else store.moveObjectType(dragState.id, wx, wy)
      }
    } else if (dragState.type === 'noteResize') {
      const newW = Math.max(80, dragState.origW + dx / store.zoom)
      const newH = Math.max(40, dragState.origH + dy / store.zoom)
      store.updateNote(dragState.noteId, { w: Math.round(newW), h: Math.round(newH) })
    } else if (dragState.type === 'multiElement') {
      if (dx * dx + dy * dy < 16) return
      const wdx = dx / store.zoom
      const wdy = dy / store.zoom
      for (const el of dragState.elements) {
        let wx = el.origX + wdx
        let wy = el.origY + wdy
        if (snapEnabled) { wx = snap(wx); wy = snap(wy) }
        if (el.occurrenceId) store.moveOccurrence(el.occurrenceId, wx, wy)
        else if (el.constraintOccurrenceId) store.moveConstraintOccurrence(el.constraintOccurrenceId, wx, wy)
        else if (el.kind === 'fact') store.moveFact(el.id, wx, wy)
        else if (el.kind === 'constraint') store.moveConstraint(el.id, wx, wy)
        else if (el.kind === 'implicitLink') store.updateImplicitLink(el.implicitFactId, el.implicitRoleIndex, { x: snapEnabled ? snap(wx) : wx, y: snapEnabled ? snap(wy) : wy }, { x: el.origX, y: el.origY })
        else store.moveObjectType(el.id, wx, wy)
      }
    } else if (dragState.type === 'band') {
      if (!dragState.active && dx * dx + dy * dy < 16) return
      const { x: endWx, y: endWy } = screenToWorld(e.clientX, e.clientY)
      setDragState(prev => ({ ...prev, active: true, endWx, endWy }))
      setBandRect({ x1: dragState.wx, y1: dragState.wy, x2: endWx, y2: endWy })
    }
  }, [dragState, store, screenToWorld, snapEnabled])

  const handleMouseUp = useCallback(() => {
    if (dragState?.type === 'band' && dragState.active) {
      const minX = Math.min(dragState.wx, dragState.endWx)
      const maxX = Math.max(dragState.wx, dragState.endWx)
      const minY = Math.min(dragState.wy, dragState.endWy)
      const maxY = Math.max(dragState.wy, dragState.endWy)
      const inBand    = (x, y) => x >= minX && x <= maxX && y >= minY && y <= maxY
      const boxInBand = (b)    => b.left >= minX && b.right <= maxX && b.top >= minY && b.bottom <= maxY
      // Use visibleOts/visibleFacts/visibleConstraints: they carry diagram-merged positions
      // so the hit-test matches what is actually rendered on screen.
      const nestedMap = Object.fromEntries(visibleFacts.filter(f => f.objectified).map(f => [f.id, f]))
      const diag = store.diagrams.find(d => d.id === store.activeDiagramId)
      const diagPos = diag?.implicitLinkPositions ?? {}
      const ids = []
      const occIds = []
      // ERD table boxes (ErdView.jsx: an ERD, or a mapping diagram's relational
      // sides) whose centre is in the band. An ERD draws nothing else.
      for (const n of svgRef.current?.querySelectorAll('.erd-table[data-table-id], .rdf-class[data-table-id]') ?? [])
        if (inBand(Number(n.dataset.cx), Number(n.dataset.cy))) ids.push(n.dataset.tableId)
      if (!isErdDiagram(store, diag) && !isClassDiagram(store, diag)) {
        for (const o of visibleOts) {
          if (inBand(o.x, o.y)) { ids.push(o.id); if (o.occurrenceId) occIds.push(o.occurrenceId) }
        }
        for (const f of visibleFacts) {
          if (boxInBand(factBounds(f))) { ids.push(f.id); if (f.occurrenceId) occIds.push(f.occurrenceId) }
        }
        for (const c of visibleConstraints) {
          if (inBand(c.x, c.y)) { ids.push(c.id); if (c.constraintOccurrenceId) occIds.push(c.constraintOccurrenceId) }
        }
        for (const st of visibleSubtypes) {
          const sub = visibleOts.find(o => o.id === st.subId) || nestedMap[st.subId]
          const sup = visibleOts.find(o => o.id === st.superId) || nestedMap[st.superId]
          if (!sub || !sup) continue
          if (inBand((sub.x + sup.x) / 2, (sub.y + sup.y) / 2)) ids.push(st.id)
        }
        for (const f of visibleFacts) {
          for (const il of (f.implicitLinks || [])) {
            const ilKey = `${f.id}:il:${il.roleIndex}`
            const ilPos = diagPos[ilKey]
            const role = f.roles[il.roleIndex]
            const associatedOtid = role?.objectTypeId
            const associatedOt = visibleOts.find(o => o.id === associatedOtid)
            const associatedNf = !associatedOt ? visibleFacts.find(ff => ff.id === associatedOtid && ff.objectified) : null
            const defaultX = (associatedOt || associatedNf) ? Math.round((f.x + (associatedOt || associatedNf).x) / 2) : f.x
            const defaultY = (associatedOt || associatedNf) ? Math.round((f.y + (associatedOt || associatedNf).y) / 2) : f.y
            const ilX = ilPos?.x ?? il.x ?? defaultX
            const ilY = ilPos?.y ?? il.y ?? defaultY
            if (inBand(ilX, ilY)) ids.push(`${f.id}_il_${il.roleIndex}`)
          }
        }
      }
      const finalIds = dragState.additive
        ? [...new Set([...store.multiSelectedIds, ...ids])]
        : ids
      const finalOccIds = dragState.additive
        ? [...new Set([...store.multiSelectedOccurrenceIds, ...occIds])]
        : occIds
      store.setMultiSelection(finalIds, finalOccIds)
      // Rule nodes of a mapping diagram (MappingLayer.jsx) whose centre is in the band.
      const ruleIds = [...(svgRef.current?.querySelectorAll('.mapping-rule[data-rule-id]') ?? [])]
        .filter(n => inBand(Number(n.dataset.x), Number(n.dataset.y))).map(n => n.dataset.ruleId)
      if (ruleIds.length || !dragState.additive)
        store.setRuleSelection(dragState.additive ? [...(useOrmStore.getState().selectedRuleIds ?? []), ...ruleIds] : ruleIds)
    }
    setDragState(null)
    setBandRect(null)
  }, [dragState, store, visibleOts, visibleFacts, visibleConstraints, visibleSubtypes])

  // ── wheel zoom ──────────────────────────────────────────────────────────
  const handleWheel = useCallback((e) => {
    e.preventDefault()
    if (e.ctrlKey) {
      // Pinch-to-zoom (macOS trackpad) or Ctrl+scroll wheel → zoom
      const rect = svgRef.current.getBoundingClientRect()
      const cx = e.clientX - rect.left
      const cy = e.clientY - rect.top
      const factor = e.deltaY < 0 ? 1.1 : 0.909
      const { pan, zoom } = useOrmStore.getState()
      const newZoom = Math.min(3, Math.max(0.15, zoom * factor))
      store.setPan(
        cx - (cx - pan.x) * (newZoom / zoom),
        cy - (cy - pan.y) * (newZoom / zoom),
      )
      store.setZoom(newZoom)
    } else {
      // Two-finger trackpad scroll (or plain scroll wheel) → pan
      const { pan } = useOrmStore.getState()
      store.setPan(pan.x - e.deltaX, pan.y - e.deltaY)
    }
  }, [store])

  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [handleWheel])

  // Snap toggle (Shift) and pan mode (Space)
  useEffect(() => {
    const down = (e) => {
      if (e.key === 'Shift') setSnapEnabled(false)
      if (e.key === ' ') {
        const tag = document.activeElement?.tagName
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault()
          spaceRef.current = true
          setSpaceDown(true)
        }
      }
    }
    const up = (e) => {
      if (e.key === 'Shift') setSnapEnabled(true)
      if (e.key === ' ') { spaceRef.current = false; setSpaceDown(false) }
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup',   up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [])

  // Delete and Backspace are handled in App.jsx (utils/deleteSelection.js).

  // ── cursor ──────────────────────────────────────────────────────────────
  const cursor =
    dragState?.type === 'pan'          ? 'grabbing'
    : spaceDown                        ? 'grab'
    : isElementSelecting(store.tool, store.sequenceConstruction) ? 'crosshair'
    : store.tool === 'select'
      ? (dragState?.type === 'band'         ? 'crosshair'
       : dragState?.type === 'multiElement' ? 'grabbing'
       : 'default')
    : store.tool.startsWith('add') ? 'crosshair'
    : 'default'

  // ── Shared hover-outline helper for note connector modes ─────────────────
  // Shapes, stroke-width and stroke-dasharray match the CSS .hover-ring elements
  // used in select mode. All measurements are in world units (= CSS user units
  // inside the SVG transform group), so they scale with zoom identically to the
  // CSS-driven rings.
  const noteHoverOutline = (hoverId) => {
    if (!hoverId) return null
    const color = 'rgba(64,120,200,0.55)'
    const noEvents = { pointerEvents: 'none' }

    // Object type — rect+3px pad, rx=8, strokeWidth=2, dash=4 3  (matches ObjectTypeNode hover-ring)
    const ot = visibleOts.find(o => o.id === hoverId)
    if (ot) {
      const b = entityBounds(ot)
      return <rect fill="none" stroke={color} strokeWidth={2} strokeDasharray="4 3" style={noEvents}
        x={b.left - 3} y={b.top - 3} width={b.right - b.left + 6} height={b.bottom - b.top + 6} rx={8}/>
    }

    // Fact / nested OT — tight rect around role boxes only (matches FactTypeNode line 1733)
    const f = visibleFacts.find(vf => vf.id === hoverId)
    if (f) {
      const n     = f.arity
      const isVert = f.orientation === 'vertical'
      const span  = n * ROLE_W + (n - 1) * ROLE_GAP   // same formula for both axes
      if (isVert) {
        const lx = f.x - ROLE_H / 2, ty = f.y - span / 2
        return <rect fill="none" stroke={color} strokeWidth={2} strokeDasharray="4 3" style={noEvents}
          x={lx - 3} y={ty - 3} width={ROLE_H + 6} height={span + 6} rx={2}/>
      } else {
        const lx = f.x - span / 2, ty = f.y - ROLE_H / 2
        return <rect fill="none" stroke={color} strokeWidth={2} strokeDasharray="4 3" style={noEvents}
          x={lx - 3} y={ty - 3} width={span + 6} height={ROLE_H + 6} rx={2}/>
      }
    }

    // External constraint — circle matching ConstraintNodes hover-ring radius (+4px)
    const c = visibleConstraints.find(vc => vc.id === hoverId)
    if (c) {
      const r = (EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType) && c.constraintType !== 'ring' ? 10 : 14) + 4
      return <circle fill="none" stroke={color} strokeWidth={2} strokeDasharray="4 3" style={noEvents}
        cx={c.x} cy={c.y} r={r}/>
    }

    // Subtype — thick dashed line along the arrow (matches SubtypeArrows hover-ring line,
    // which uses inline strokeWidth=10 world-units and CSS stroke-dasharray=4 3)
    const st = visibleSubtypes.find(s => s.id === hoverId)
    if (st) {
      const otMap     = Object.fromEntries(visibleOts.map(o => [o.id, o]))
      const nestedMap = Object.fromEntries(visibleFacts.filter(vf => vf.objectified).map(vf => [vf.id, vf]))
      const subB = playerBounds(st.subId,   otMap, nestedMap)
      const supB = playerBounds(st.superId,  otMap, nestedMap)
      if (subB && supB) {
        const from    = rectBorderPoint(subB, supB.cx, supB.cy)
        const to      = rectBorderPoint(supB, subB.cx, subB.cy)
        const arrowLen = 4 * 4.5
        const edgeDx  = to.x - from.x, edgeDy = to.y - from.y
        const edgeDist = Math.sqrt(edgeDx * edgeDx + edgeDy * edgeDy)
        const lineEnd  = edgeDist > arrowLen
          ? { x: to.x - edgeDx / edgeDist * arrowLen, y: to.y - edgeDy / edgeDist * arrowLen }
          : to
        return <line fill="none" stroke={color} strokeWidth={10} strokeDasharray="4 3" style={noEvents}
          x1={from.x} y1={from.y} x2={lineEnd.x} y2={lineEnd.y}/>
      }
    }

    return null
  }

  return (
    <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
      <svg
        ref={svgRef}
        id="orm2-canvas-svg"
        className={qd ? 'query-edit' : isPicking ? 'picking' : store.tool === 'select' ? 'tool-select' : undefined}
        tabIndex={0}
        style={{ width: '100%', height: '100%', display: 'block',
                 background: 'var(--bg-diagram)', cursor, outline: 'none' }}
        onMouseEnter={() => {
          const ae = document.activeElement
          if (!ae || ae === document.body || ae === svgRef.current)
            svgRef.current?.focus({ preventScroll: true })
        }}
        onMouseDown={handleSVGMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      >
        <defs>
          <GridPatterns/>
          <marker id="arrowSubtype" markerWidth="4.5" markerHeight="4.5" refX="0.25" refY="2" orient="auto">
            <path d="M 0.25 0.25 L 4.25 2 L 0.25 3.75 Z" fill="var(--col-subtype)" stroke="none"/>
          </marker>
          <marker id="arrowSubtypeAccent" markerWidth="4.5" markerHeight="4.5" refX="0.25" refY="2" orient="auto">
            <path d="M 0.25 0.25 L 4.25 2 L 0.25 3.75 Z" fill="var(--accent)" stroke="none"/>
          </marker>
          <marker id="arrowSubtypeQueryIn" markerWidth="4.5" markerHeight="4.5" refX="0.25" refY="2" orient="auto">
            <path d="M 0.25 0.25 L 4.25 2 L 0.25 3.75 Z" fill="var(--col-query-in)" stroke="none"/>
          </marker>
          <marker id="arrowSubtypeAtom" markerWidth="4.5" markerHeight="4.5" refX="0.25" refY="2" orient="auto">
            <path d="M 0.25 0.25 L 4.25 2 L 0.25 3.75 Z" fill="#15803d" stroke="none"/>
          </marker>
          {/* subset arrow heads at NORMA's size, whatever the connector's pen */}
          <marker id="arrowSubset" markerUnits="userSpaceOnUse" markerWidth={ARROW.l + 2} markerHeight={ARROW.w + 2} refX={ARROW.l} refY={ARROW.w / 2 + 1} orient="auto">
            <path d={`M ${ARROW.p} 1 L ${ARROW.l - ARROW.p} ${ARROW.w / 2 + 1} L ${ARROW.p} ${ARROW.w + 1}`} fill="none" stroke="var(--col-excl)" strokeWidth={ARROW.pen}/>
          </marker>
          <marker id="arrowSubsetSolid" markerUnits="userSpaceOnUse" markerWidth={ARROW.l} markerHeight={ARROW.w} refX={ARROW.l} refY={ARROW.w / 2} orient="auto">
            <path d={ARROW.d} fill="var(--col-excl)" stroke="var(--col-excl)" strokeWidth={ARROW.pen} strokeLinejoin="round"/>
          </marker>
          <marker id="arrowSubsetSolidDeontic" markerUnits="userSpaceOnUse" markerWidth={ARROW.l} markerHeight={ARROW.w} refX={ARROW.l} refY={ARROW.w / 2} orient="auto">
            <path d={ARROW.d} fill="var(--col-deontic)" stroke="var(--col-deontic)" strokeWidth={ARROW.pen} strokeLinejoin="round"/>
          </marker>
          <marker id="arrowConstraintTarget" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M 1 1 L 7 4 L 1 7" fill="none" stroke="var(--col-constraint)" strokeWidth="1.5"
              strokeLinecap="round" strokeLinejoin="round"/>
          </marker>
          <filter id="selectGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="0" stdDeviation="3"
              floodColor="var(--accent)" floodOpacity="0.5"/>
          </filter>
          <filter id="sharedGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="5" dy="5" stdDeviation="0"
              floodColor="#444" floodOpacity="0.5"/>
          </filter>
        </defs>

        <rect className="canvas-bg" width="100%" height="100%" fill="url(#gridLg)"/>

        <ViewportGroup>
          {erd && (rdfClasses ? <RdfView/> : <ErdView/>)}
          {!erd && <>
          {/* Mapping diagrams: each element tinted by its schema's side */}
          <MappingTints/>
          {/* Mapping diagrams: a relational side's tables as ERD boxes */}
          {(erdSchemaIds ?? []).map(sid => {
            const m = mappingOfDiagram(store, activeDiagram)
            return <ErdView key={sid} schemaId={sid} tint={m && m.sourceSchemaId !== m.targetSchemaId ? (sid === m.targetSchemaId ? 'target' : 'source') : null}/>
          })}
          {/* Mapping diagrams: an RDF side's classes as class boxes */}
          {(classSchemaIds ?? []).map(sid => {
            const m = mappingOfDiagram(store, activeDiagram)
            return <RdfView key={sid} schemaId={sid} tint={m && m.sourceSchemaId !== m.targetSchemaId ? (sid === m.targetSchemaId ? 'target' : 'source') : null}/>
          })}
          {/* Notes and their connectors are never part of a query: dimmed like
              everything else outside it while a query is shown or edited. */}
          <g opacity={queryDim ? 0.2 : 1} style={queryDim ? { pointerEvents: 'none' } : undefined}>
          {/* Note connectors — rendered below notes so notes sit on top */}
          {visibleNotes.flatMap(note => (note.connectors ?? []).map(conn => {
            let tx, ty
            const tid = conn.targetId
            if (tid.includes('_il_')) {
              const [fid, riStr] = tid.split('_il_')
              const pf  = visibleFacts.find(f => f.id === fid)
              const il  = pf?.implicitLinks?.find(l => l.roleIndex === Number(riStr))
              const assoc = pf ? (visibleOts.find(o => o.id === pf.roles[Number(riStr)]?.objectTypeId)
                              || visibleFacts.find(f => f.id === pf.roles[Number(riStr)]?.objectTypeId)) : null
              if (pf && assoc) {
                const ilPos = activeDiagram?.implicitLinkPositions?.[`${fid}:il:${Number(riStr)}`]
                tx = ilPos?.x ?? Math.round((pf.x + assoc.x) / 2)
                ty = ilPos?.y ?? Math.round((pf.y + assoc.y) / 2)
              }
            } else {
              const tgt = visibleOts.find(o => o.id === tid)
                || visibleFacts.find(f => f.id === tid)
                || visibleConstraints.find(c => c.id === tid)
              if (tgt) { tx = tgt.x; ty = tgt.y }
              else {
                const st  = visibleSubtypes.find(s => s.id === tid)
                if (st) {
                  const sub = visibleOts.find(o => o.id === st.subId)  || visibleFacts.find(f => f.id === st.subId)
                  const sup = visibleOts.find(o => o.id === st.superId) || visibleFacts.find(f => f.id === st.superId)
                  if (sub && sup) { tx = (sub.x + sup.x) / 2; ty = (sub.y + sup.y) / 2 }
                }
              }
            }
            if (tx == null) return null
            const ep = noteEdgePoint(note, tx, ty)
            return (
              <line key={conn.id}
                x1={ep.x} y1={ep.y} x2={tx} y2={ty}
                stroke="#b8a040" strokeWidth={1 / store.zoom}
                strokeDasharray={`${5 / store.zoom} ${3 / store.zoom}`}
                style={{ pointerEvents: 'none' }}
              />
            )
          }))}

          {/* Notes render beneath diagram elements */}
          {visibleNotes.map(note => (
            <g key={note.id} opacity={rsIds && !rsIds.has(note.id) ? 0.15 : 1}>
              <NoteNode
                note={note}
                selected={store.selectedId === note.id && store.selectedKind === 'note'}
                groupStyle={groupStyle(store.groups, note.id)}
                onDragStart={handleDragStart}
                onResizeStart={(noteId, e) => {
                  setDragState({ type: 'noteResize', noteId,
                                 startX: e.clientX, startY: e.clientY,
                                 origW: note.w, origH: note.h })
                }}
                onDoubleClick={noteId => {
                  const n = visibleNotes.find(vn => vn.id === noteId)
                  if (n) setNoteEditing({ noteId, text: n.text })
                }}
                onContextMenu={handleNoteContextMenu}
              />
            </g>
          ))}
          </g>
          <g opacity={store.queryIndexHighlight && !qd ? 0.2 : 1} style={store.queryIndexHighlight && !qd ? { pointerEvents: 'none' } : undefined}>
          <g style={(dimMode?.subtypesDim) ? { pointerEvents: 'none' } : undefined}>
            <SubtypeArrows mousePos={mousePos} onContextMenu={handleSubtypeContextMenu} dimAllSubtypes={dimMode?.subtypesDim ?? false} queryReachable={queryReachable} queryOriginals={queryOriginals} noteSubjectIds={isNotePickMode ? new Set() : rsIds}/>
          </g>
          {visibleFacts.map(f => {
            const factDimmed = isFactDimmed(f) || (rsIds != null && !rsIds.has(f.id)) || isNotePickMode
            const factOpacity = factDimmed ? (rsIds != null ? 0.12 : 0.35) : (queryOpacity(f.id) ?? 1)
            return (
            <g key={f.occurrenceId ?? f.id} opacity={factOpacity < 1 ? factOpacity : 1} style={factOpacity <= 0.2 ? { pointerEvents: 'none' } : undefined}>
            <FactTypeNode fact={f} occurrenceId={f.occurrenceId} onDragStart={handleDragStart}
              nsFill={nsFillOf(f)}
              dimObjectification={!!(f.objectified && dimMode?.dimObjectification)}
              dimInnerFact={!!(f.objectified && dimMode?.dimInnerFact)}
              dimInternalConstraints={!!store.noteConnectorDraft || (rsIds != null && rsIds.has(f.id))}
              isShared={sharedIds.has(f.id)}
              visibleConstraints={visibleConstraints}
              onContextMenu={(e, occId) => handleFactContextMenu(f, e, occId ?? f.occurrenceId ?? null)}
              onRoleContextMenu={(roleIndex, e) => handleRoleContextMenu(f, roleIndex, e)}
              onRevealPlayer={(roleIndex) => revealPlayer(f, roleIndex)}
              onBarContextMenu={(ui, e) => handleUniquenessBarContextMenu(f, ui, e)}
              onRoleValueClick={(roleIndex, cx, cy) => handleRoleValueClick(f, roleIndex, cx, cy)}
              onNestedVrClick={(cx, cy) => handleNestedFactVrClick(f, cx, cy)}
              onRoleCardinalityClick={(roleIndex, cx, cy) => handleRoleCardinalityClick(f, roleIndex, cx, cy)}
              onNestedCrClick={(cx, cy) => handleNestedFactCrClick(f, cx, cy)}
              onIfContextMenu={(ifId, e) => handleIfContextMenu(f, ifId, e)}
              onRoleValueContextMenu={(ri, e) => handleRoleValueContextMenu(f, ri, e)}
              onRoleCrContextMenu={(ri, e) => handleRoleCrContextMenu(f, ri, e)}
              onNestedVrContextMenu={(e) => handleNestedVrContextMenu(f, e)}
              onNestedCrContextMenu={(e) => handleNestedCrContextMenu(f, e)}/>
            </g>
            )
          })}
           {/* link fact types once per diagram, however often their fact type is drawn */}
           {visibleFacts.filter((f, i, all) => f.objectified && all.findIndex(g => g.id === f.id) === i).map(f =>
              (f.implicitLinks || []).filter(il => store.isImplicitLinkShown(f.id, il.roleIndex)).map(il => {
                 const synth = makeImplicitLinkFact(f, il)
                 const ilDimmed = (dimMode?.factIds != null && !dimMode.factIds.has(f.id)) || dimMode?.impliedLinksDim
                   || queryReachable != null
                return (
                  <g key={synth.id} opacity={ilDimmed ? 0.2 : 1}
                    style={ilDimmed ? { pointerEvents: 'none' } : undefined}>
                    <FactTypeNode fact={synth}
                      onDragStart={(id, kind, e) => handleDragStart(id, 'implicitLink', e)}
                      isShared={false}
                      visibleConstraints={visibleConstraints}
                      onContextMenu={(e) => handleImplicitLinkContextMenu(f.id, il.roleIndex, e)}
                      onBarContextMenu={(ui, e) => handleImplicitLinkBarContextMenu(f, il, ui, e)}/>
                  </g>
               )
             })
           )}
          <g opacity={(rsIds != null || !!store.noteConnectorDraft || isNotePickMode) ? 0.12 : dimMode?.connectorsDim ? 0.35 : 1} style={(dimMode?.connectorsDim || !!qd) ? { pointerEvents: 'none' } : undefined}>
            <RoleConnectors mousePos={mousePos} queryReachable={queryReachable} queryOriginals={queryOriginals}/>
          </g>
          {visibleOts.map(ot => {
            const otDimmed = isOtDimmed(ot) || (rsIds != null && !rsIds.has(ot.id)) || isNotePickMode
            const otOpacity = otDimmed ? (rsIds != null ? 0.12 : 0.35) : (queryOpacity(ot.id) ?? 1)
            return (
            <g key={ot.occurrenceId ?? ot.id} opacity={otOpacity < 1 ? otOpacity : 1} style={otOpacity <= 0.2 ? { pointerEvents: 'none' } : undefined}>
            <ObjectTypeNode objectType={ot}
              occurrenceId={ot.occurrenceId}
              nsFill={nsFillOf(ot)}
              onDragStart={handleDragStart}
              mousePos={mousePos}
              isShared={sharedIds.has(ot.id)}
              dimInternalConstraints={!!store.noteConnectorDraft || (rsIds != null && rsIds.has(ot.id))}
              onContextMenu={(e, occId) => handleOtContextMenu(ot, e, occId ?? ot.occurrenceId ?? null)}
              onDoubleClickValueRange={(cx, cy) => handleOtValueRangeClick(ot, cx, cy)}
              onValueRangeClick={(cx, cy) => handleOtValueRangeClick(ot, cx, cy)}
              onCardinalityRangeClick={(cx, cy) => handleOtCardinalityRangeClick(ot, cx, cy)}
              onRefRoleValueRangeClick={(m, cx, cy) => handleRoleValueClick({ id: m.factId }, m.roleIndex, cx, cy)}
              onValueRangeContextMenu={(e, desc) => desc?.factId
                ? handleRoleValueContextMenu({ id: desc.factId }, desc.roleIndex, e)
                : handleOtValueRangeContextMenu(desc?.otId ? { ...ot, id: desc.otId } : ot, e)}
              onCardinalityRangeContextMenu={(e) => handleOtCardinalityRangeContextMenu(ot, e)}/>
            </g>
            )
          })}
          <g opacity={(rsIds != null || !!store.noteConnectorDraft || isNotePickMode) ? 0.12 : dimMode?.connectorsDim ? 0.35 : 1} style={(dimMode?.connectorsDim || !!qd) ? { pointerEvents: 'none' } : undefined}>
            <MandatoryDots onContextMenu={handleMandatoryDotContextMenu} queryReachable={queryReachable} queryOriginals={queryOriginals}/>
          </g>
          {/* While a sequence is built ConstraintNodes dims the other constraints
              itself: the one being built stays clickable (Done). */}
          <g opacity={(qd || (dimMode?.constraintsDim && !store.sequenceConstruction)) ? 0.35 : 1}
            style={((dimMode?.constraintsDim && !store.sequenceConstruction) || !!qd) ? { pointerEvents: 'none' } : undefined}>
            <ConstraintNodes onDragStart={handleDragStart} mousePos={mousePos}
              onContextMenu={(c, e, cOccId) => handleConstraintContextMenu(c, e, cOccId)}
              noteSubjectIds={isNotePickMode ? new Set() : rsIds}/>
          </g>
          <ConstraintMemberLabels/>
          {/* Badges are not part of a query either (the wrapper dims them only
              while a query is shown, not while one is edited). */}
          <g opacity={qd ? 0.2 : 1} style={qd ? { pointerEvents: 'none' } : undefined}>
          <ValidationBadges store={store} visibleOts={visibleOts} visibleFacts={visibleFacts} visibleConstraints={visibleConstraints} visibleSubtypes={visibleSubtypes}/>
          <ImportNoteBadges store={store} visibleOts={visibleOts} visibleFacts={visibleFacts} visibleConstraints={visibleConstraints} visibleSubtypes={visibleSubtypes}/>
          <NamespaceTabs marks={nsMarks} elements={[...visibleFacts, ...visibleOts]}/>
          </g>
          </g>{/* end previewDim wrapper */}
          {/* Mapping diagrams: rules as nodes linked to their elements */}
          <g opacity={queryDim ? 0.2 : 1} style={queryDim ? { pointerEvents: 'none' } : undefined}>
          <MappingRules onRuleContextMenu={handleRuleContextMenu}/>
          <AccountingBadges/>
          <GrowBadges/>
          </g>
          {(qd || store.queryIndexHighlight) && <QueryAtoms
            mousePos={mousePos}
            onAtomClick={target => store.queryEditClick(target)}
            onAtomContextMenu={(e, atomId, isProtected, isAtDefault) => {
              setContextMenu({
                x: e.clientX, y: e.clientY,
                items: [
                  { label: 'Reset position', disabled: isAtDefault, action: () => store.resetQueryAtomPosition(atomId) },
                  '---',
                  { label: 'Remove atom', danger: !isProtected, disabled: isProtected, action: () => store.removeQueryAtom(atomId) },
                ],
              })
            }}
          />}

          {/* Note connector draft — rubber-band line, hover outline + transparent click overlay */}
          {store.noteConnectorDraft && (() => {
            const srcNote = visibleNotes.find(n => n.id === store.noteConnectorDraft.noteId)
            if (!srcNote) return null
            const ep = mousePos ? noteEdgePoint(srcNote, mousePos.x, mousePos.y) : null
            const hoverId = hitTestElement(mousePos.x, mousePos.y)
            return (
              <>
                {ep && mousePos && (
                  <line x1={ep.x} y1={ep.y} x2={mousePos.x} y2={mousePos.y}
                    stroke="#b8a040" strokeWidth={1 / store.zoom}
                    strokeDasharray={`${5 / store.zoom} ${3 / store.zoom}`}
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                {noteHoverOutline(hoverId)}
                <rect x={-50000} y={-50000} width={100000} height={100000}
                  fill="rgba(0,0,0,0)"
                  style={{ cursor: hoverId ? 'pointer' : 'crosshair', pointerEvents: 'all' }}
                  onMouseDown={e => {
                    if (e.button !== 0) return
                    e.stopPropagation()
                    const { x: wx, y: wy } = screenToWorld(e.clientX, e.clientY)
                    const targetId = hitTestElement(wx, wy)
                    if (targetId) store.addNoteConnector(store.noteConnectorDraft.noteId, targetId)
                    else store.cancelNoteConnector()
                  }}
                />
              </>
            )
          })()}

          {/* Note remove-subject mode — hover outline + click handler */}
          {store.noteRemoveSubjectDraft && rsNote && (() => {
            const hoverId = (() => {
              const id = hitTestElement(mousePos.x, mousePos.y)
              return (id && rsIds?.has(id)) ? id : null
            })()
            return (
              <>
                {noteHoverOutline(hoverId)}
                <rect x={-50000} y={-50000} width={100000} height={100000}
                  fill="rgba(0,0,0,0)"
                  style={{ cursor: hoverId ? 'pointer' : 'default', pointerEvents: 'all' }}
                  onMouseDown={e => {
                    if (e.button !== 0) return
                    e.stopPropagation()
                    const { x: wx, y: wy } = screenToWorld(e.clientX, e.clientY)
                    const targetId = hitTestElement(wx, wy)
                    if (targetId && rsIds?.has(targetId)) {
                      const conn = rsNote.connectors.find(c => c.targetId === targetId)
                      if (conn) store.removeNoteConnector(rsNote.id, conn.id)
                    }
                    store.cancelNoteRemoveSubject()
                  }}
                />
              </>
            )
          })()}

          {/* Note-pick mode — dim everything except notes; hover outline + click to pick */}
          {isNotePickMode && (() => {
            const hovered = visibleNotes.find(n =>
              mousePos.x >= n.x - n.w / 2 && mousePos.x <= n.x + n.w / 2 &&
              mousePos.y >= n.y - n.h / 2 && mousePos.y <= n.y + n.h / 2
            ) ?? null
            return (
              <>
                {hovered && (
                  <rect fill="none" stroke="rgba(64,120,200,0.55)" strokeWidth={2}
                    strokeDasharray="4 3" style={{ pointerEvents: 'none' }}
                    x={hovered.x - hovered.w / 2 - 3} y={hovered.y - hovered.h / 2 - 3}
                    width={hovered.w + 6} height={hovered.h + 6} rx={4}
                  />
                )}
                <rect x={-50000} y={-50000} width={100000} height={100000}
                  fill="rgba(0,0,0,0)"
                  style={{ cursor: hovered ? 'pointer' : 'default', pointerEvents: 'all' }}
                  onMouseDown={e => {
                    if (e.button !== 0) return
                    e.stopPropagation()
                    const { x: wx, y: wy } = screenToWorld(e.clientX, e.clientY)
                    const picked = visibleNotes.find(n =>
                      wx >= n.x - n.w / 2 && wx <= n.x + n.w / 2 &&
                      wy >= n.y - n.h / 2 && wy <= n.y + n.h / 2
                    )
                    if (picked) store.startNoteConnector(picked.id)
                    store.setTool('select')
                  }}
                />
              </>
            )
          })()}

          {/* Rubber-band selection rect */}
          {bandRect && (
            <rect
              x={Math.min(bandRect.x1, bandRect.x2)}
              y={Math.min(bandRect.y1, bandRect.y2)}
              width={Math.abs(bandRect.x2 - bandRect.x1)}
              height={Math.abs(bandRect.y2 - bandRect.y1)}
              fill="rgba(30,120,220,0.08)"
              stroke="rgba(30,120,220,0.6)"
              strokeWidth={1 / store.zoom}
              strokeDasharray={`${4 / store.zoom} ${2 / store.zoom}`}
              style={{ pointerEvents: 'none' }}
            />
          )}
          </>}
        </ViewportGroup>

        {/* Space-pan overlay — covers all elements when Space is held so only panning is possible */}
        {spaceDown && (
          <rect
            x="0" y="0" width="100%" height="100%"
            fill="transparent"
            style={{ cursor: dragState?.type === 'pan' ? 'grabbing' : 'grab' }}
            onMouseDown={e => {
              if (e.button !== 0) return
              e.stopPropagation()
              setDragState({ type: 'pan', startX: e.clientX, startY: e.clientY,
                             origX: useOrmStore.getState().pan.x, origY: useOrmStore.getState().pan.y })
            }}
          />
        )}
      </svg>

      {/* Note inline editing textarea — absolutely positioned over the note */}
      {noteEditing && (() => {
        const note = visibleNotes.find(n => n.id === noteEditing.noteId)
        if (!note) return null
        const FOLD = 16
        const left   = (note.x - note.w / 2) * store.zoom + overlayPan.x
        const top    = (note.y - note.h / 2) * store.zoom + overlayPan.y
        const width  = (note.w - FOLD) * store.zoom
        const height = note.h * store.zoom
        return (
          <>
            {/* Click-outside backdrop — commits the edit when user clicks off the note */}
            <div
              style={{ position: 'absolute', inset: 0, zIndex: 49 }}
              onMouseDown={commitNoteEdit}
            />
            <textarea
            autoFocus
            value={noteEditing.text}
            onChange={e => setNoteEditing(prev => ({ ...prev, text: e.target.value }))}
            onKeyDown={e => {
              if (e.key === 'Escape') { setNoteEditing(null); return }
              e.stopPropagation()
            }}
            style={{
              position: 'absolute',
              left: Math.round(left), top: Math.round(top),
              width: Math.round(width), height: Math.round(height),
              fontSize: NOTE_FONT_SIZE * store.zoom,
              fontFamily: DIAGRAM_FONT,
              lineHeight: `${NOTE_LINE_HEIGHT * store.zoom}px`,
              background: '#fffde7',
              border: 'none',
              outline: '2px solid var(--accent)',
              resize: 'none',
              padding: `${Math.round(7 * store.zoom)}px ${Math.round(7 * store.zoom)}px`,
              color: '#333',
              zIndex: 50,
              boxSizing: 'border-box',
              borderRadius: 0,
            }}
          />
          </>
        )
      })()}

      {/* Minimap overlay */}
      <EmptyDiagramMark/>
      <Minimap/>
      <NamespaceLegend marks={nsMarks}/>

      {/* Context menu — rendered via portal at document.body to escape all stacking contexts */}
      {contextMenu && createPortal(
        <ContextMenu
          x={contextMenu.x} y={contextMenu.y}
          items={contextMenu.items}
          onClose={closeContextMenu}/>,
        document.body
      )}

      {vrPopup && (() => {
        let title, initialRange, onCommit
        if (vrPopup.naturalNumbers) {
          // Cardinality range popup
          title = vrPopup.title
          if (vrPopup.factId != null) {
            const fact = store.facts.find(f => f.id === vrPopup.factId)
            initialRange = fact?.roles[vrPopup.roleIndex]?.cardinalityRange
            onCommit = vr => store.updateRole(vrPopup.factId, vrPopup.roleIndex, { cardinalityRange: vr })
          } else if (vrPopup.nestedFactId != null) {
            const fact = store.facts.find(f => f.id === vrPopup.nestedFactId)
            initialRange = fact?.cardinalityRange
            onCommit = vr => store.updateFact(vrPopup.nestedFactId, { cardinalityRange: vr })
          } else {
            const ot = store.objectTypes.find(o => o.id === vrPopup.otId)
            initialRange = ot?.cardinalityRange
            onCommit = vr => store.updateObjectType(vrPopup.otId, { cardinalityRange: vr })
          }
        } else {
          // Value range popup
          if (vrPopup.factId != null) {
            const fact = store.facts.find(f => f.id === vrPopup.factId)
            initialRange = fact?.roles[vrPopup.roleIndex]?.valueRange
            onCommit = vr => store.updateRole(vrPopup.factId, vrPopup.roleIndex, { valueRange: vr })
            title    = `Value range — Role ${vrPopup.roleIndex + 1}`
          } else if (vrPopup.nestedFactId != null) {
            const fact = store.facts.find(f => f.id === vrPopup.nestedFactId)
            initialRange = fact?.valueRange
            onCommit = vr => store.updateFact(vrPopup.nestedFactId, { valueRange: vr })
            title    = `Value range — ${fact?.objectifiedName || 'objectified fact type'}`
          } else {
            const ot = store.objectTypes.find(o => o.id === vrPopup.otId)
            initialRange = ot?.valueRange
            onCommit = vr => store.updateObjectType(vrPopup.otId, { valueRange: vr })
            title    = `Value range — ${ot?.name || 'Object type'}`
          }
        }
        return <ValueRangePopup title={title} initialRange={initialRange} onCommit={onCommit}
          x={vrPopup.x} y={vrPopup.y} onClose={() => setVrPopup(null)}
          naturalNumbers={vrPopup.naturalNumbers}/>
      })()}

      {store.frequencyConstruction?.stage === 3 && (() => {
        const fc = store.frequencyConstruction
        const sp = worldToScreen(fc.x, fc.y)
        return <FrequencyRangePopup
          range={fc.range ?? []}
          onChange={range => store.updateFrequencyConstructionRange(range)}
          x={sp.x} y={sp.y}
          onDone={() => store.commitFrequencyConstruction()}
          onAbort={() => { store.abandonFrequencyConstruction(); store.setTool('select') }}
        />
      })()}

      {/* Snap indicator */}
      <div style={{
        position: 'absolute', bottom: 6, left: 10,
        fontSize: 10, color: 'var(--ink-muted)',
        fontFamily: 'var(--font-ui)',
        pointerEvents: 'none',
      }}>
        {snapEnabled ? '⊞ snap on' : '⊡ snap off'} · hold Shift to toggle · hold Space to pan
      </div>
    </div>
  )
}
