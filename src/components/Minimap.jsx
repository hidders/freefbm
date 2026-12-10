import React, { useMemo, useCallback, useRef, useState, useEffect } from 'react'
import { isClassDiagram, classDiagramParts, mappingClassParts } from '../rdf/classLayout'
import { useOrmStore } from '../store/ormStore'
import { nearestSubtypeEnds } from '../utils/subtypeEnds'
import { useDiagramElements } from '../hooks/useDiagramElements'
import { entityBounds, computeOtSize } from './ObjectTypeNode'
import { factBounds, nestedFactBounds, ROLE_W, ROLE_H, ROLE_GAP } from './FactTypeNode'
import { mappingErdBoxes, erdLayout, isErdDiagram } from './ErdView'
import { relationalModel } from '../relational/relationalModel'
import { zoomPercent } from '../utils/viewScale.js'
import { playerLookup } from '../diagram/roleLinks.js'

const MM_W  = 170
const MM_H  = 110
const PAD   = 30
const HDR_H = 24   // header bar height
const NONE  = []

export default function Minimap() {
  const store = useOrmStore()
  const elems = useDiagramElements()
  const { diagram, erdSchemaIds } = elems
  // A relational schema's diagram in its relational face is drawn as an ERD
  // (ErdView): the minimap shows its table boxes and foreign keys only.
  const classes = isClassDiagram(store, diagram)
  const erd = isErdDiagram(store, diagram) || classes
  const visOts   = erd ? NONE : elems.objectTypes
  const visFacts = erd ? NONE : elems.facts
  const visCons  = erd ? NONE : elems.constraints
  const visSubs  = erd ? NONE : elems.subtypes
  // The ERD tables: the whole diagram's, or a mapping diagram's relational
  // sides. Laid out as ErdView lays them out.
  const { erdBoxes, erdFks } = useMemo(() => {
    if (!diagram) return { erdBoxes: [], erdFks: [] }
    const st = useOrmStore.getState()
    // An RDF class diagram: its class boxes (classLayout.js), no lines.
    if (classes) {
      try { return { erdBoxes: [...classDiagramParts(st, diagram).boxes.values()].map(b => ({ ...b, table: { id: b.id } })), erdFks: [] } }
      catch { return { erdBoxes: [], erdFks: [] } }
    }
    const sides = erd
      ? (() => { const model = relationalModel(st, diagram.schemaId); return [{ model, boxes: erdLayout(model, diagram) }] })()
      : (erdSchemaIds ?? []).map(sid => mappingErdBoxes(st, diagram, sid))
    const fks = []
    for (const { model, boxes } of sides)
      for (const fk of model.fks) {
        const a = boxes.get(fk.fromTable.id), b = boxes.get(fk.toTable.id)
        if (a && b && a !== b) fks.push({ key: fk.constraintId, a, b })
      }
    // A mapping diagram's RDF sides: their class boxes.
    const classBoxes = erd ? [] : mappingClassParts(st, diagram).flatMap(p => [...p.boxes.values()].map(b => ({ ...b, table: { id: b.id } })))
    return { erdBoxes: [...sides.flatMap(s => [...s.boxes.values()]), ...classBoxes], erdFks: fks }
  }, [diagram, erd, classes, erdSchemaIds?.join(), store.objectTypes, store.facts, store.constraints])   // eslint-disable-line react-hooks/exhaustive-deps

  const [collapsed,  setCollapsed]  = useState(false)
  const [expandFrom, setExpandFrom] = useState(null)  // { x, y } pill coords held during expand start
  const [animating,  setAnimating]  = useState(false) // true while expand/collapse transition runs
  const animTimerRef = useRef(null)

  // ── drag-to-move state ────────────────────────────────────────────────────
  const dragRef  = useRef(null)
  const panelRef = useRef(null)

  // ── canvas rect (viewport coords) ─────────────────────────────────────────
  // The panel is position:fixed, so it is laid out against the window; it is
  // kept inside the canvas container by measuring that container. A hidden
  // anchor (rendered even when the diagram is empty) gives us its element.
  const [canvasEl, setCanvasEl] = useState(null)
  const anchorRef = useCallback((node) => setCanvasEl(node?.parentElement ?? null), [])
  const [canvasRect, setCanvasRect] = useState(() => ({
    left: 0, top: 0, right: window.innerWidth - 240, bottom: window.innerHeight - 26,
  }))

  useEffect(() => {
    if (!canvasEl) return
    const measure = () => {
      const r = canvasEl.getBoundingClientRect()
      setCanvasRect(prev =>
        prev.left === r.left && prev.top === r.top && prev.right === r.right && prev.bottom === r.bottom
          ? prev : { left: r.left, top: r.top, right: r.right, bottom: r.bottom })
    }
    measure()
    // Inspector / tool panel / bottom panel dividers all resize the canvas.
    const obs = new ResizeObserver(measure)
    obs.observe(canvasEl)
    window.addEventListener('resize', measure)
    return () => { obs.disconnect(); window.removeEventListener('resize', measure) }
  }, [canvasEl])

  const parentSize = { w: canvasRect.right - canvasRect.left, h: canvasRect.bottom - canvasRect.top }

  useEffect(() => {
    return () => { if (animTimerRef.current) clearTimeout(animTimerRef.current) }
  }, [])

  const FULL_W = MM_W + 2
  const FULL_H = MM_H + HDR_H + 2
  // Default: bottom-right of the canvas, above the pill row (gap 8px + pill HDR_H) with an 8px gap
  const pillRowTop = canvasRect.bottom - 8 - HDR_H
  const defaultX = canvasRect.right - MM_W - 10
  const defaultY = pillRowTop - MM_H - HDR_H - 8

  // A stored position (window px, possibly saved on a larger screen or with a
  // narrower inspector) is clamped so the panel always stays inside the canvas.
  const clampX = (x) => Math.max(canvasRect.left, Math.min(canvasRect.right  - FULL_W, x))
  const clampY = (y) => Math.max(canvasRect.top,  Math.min(canvasRect.bottom - FULL_H, y))
  const posX = clampX(store.minimapPos.x ?? defaultX)
  const posY = clampY(store.minimapPos.y ?? defaultY)

  const handleHeaderMouseDown = useCallback((e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = {
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      startPosX:   posX,
      startPosY:   posY,
    }

    const onMove = (me) => {
      if (!dragRef.current) return
      const { startMouseX, startMouseY, startPosX, startPosY } = dragRef.current
      store.setMinimapPos(clampX(startPosX + me.clientX - startMouseX), clampY(startPosY + me.clientY - startMouseY))
    }

    const onUp = () => {
      dragRef.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [posX, posY, store, canvasRect])

  const handleCollapse = useCallback(() => {
    setCollapsed(true)
    setAnimating(true)
    if (animTimerRef.current) clearTimeout(animTimerRef.current)
    animTimerRef.current = setTimeout(() => setAnimating(false), 350)
  }, [])

  const handleExpand = useCallback(() => {
    setExpandFrom({ x: canvasRect.right - 6 - 114, y: canvasRect.bottom - 8 - HDR_H })
    setCollapsed(false)
    setAnimating(true)
    if (animTimerRef.current) clearTimeout(animTimerRef.current)
    animTimerRef.current = setTimeout(() => setAnimating(false), 350)
    requestAnimationFrame(() => requestAnimationFrame(() => setExpandFrom(null)))
  }, [canvasRect])

  // ── diagram bounds ────────────────────────────────────────────────────────
  const bounds = useMemo(() => {
    const all = [
      ...visOts.map(ot => {
        const b = entityBounds(ot)
        return { minX: b.left, minY: b.top, maxX: b.right, maxY: b.bottom }
      }),
      ...visFacts.map(f => {
        const b = factBounds(f)
        return { minX: b.left, minY: b.top, maxX: b.right, maxY: b.bottom }
      }),
      ...visCons.map(c => ({
        minX: c.x - 20, minY: c.y - 20, maxX: c.x + 20, maxY: c.y + 20,
      })),
      ...erdBoxes.map(b => ({ minX: b.x, minY: b.y, maxX: b.x + b.w, maxY: b.y + b.h })),
    ]
    if (!all.length) return { minX: 0, minY: 0, maxX: 800, maxY: 600 }
    return {
      minX: Math.min(...all.map(b => b.minX)) - PAD,
      minY: Math.min(...all.map(b => b.minY)) - PAD,
      maxX: Math.max(...all.map(b => b.maxX)) + PAD,
      maxY: Math.max(...all.map(b => b.maxY)) + PAD,
    }
  }, [visOts, visFacts, visCons, erdBoxes])

  const worldW = bounds.maxX - bounds.minX || 800
  const worldH = bounds.maxY - bounds.minY || 600
  const scale  = Math.min(MM_W / worldW, MM_H / worldH)

  const wx = (x) => (x - bounds.minX) * scale
  const wy = (y) => (y - bounds.minY) * scale

  // Viewport rect in world space
  const vW = parentSize.w / store.zoom
  const vH = parentSize.h / store.zoom
  const vX = -store.pan.x / store.zoom
  const vY = -store.pan.y / store.zoom

  // Click on SVG body → pan canvas to that world position
  const handleSVGClick = useCallback((e) => {
    if (dragRef.current) return
    const rect = e.currentTarget.getBoundingClientRect()
    const worldX = (e.clientX - rect.left)  / scale + bounds.minX
    const worldY = (e.clientY - rect.top)   / scale + bounds.minY
    store.setPan(
      -(worldX * store.zoom) + parentSize.w / 2,
      -(worldY * store.zoom) + parentSize.h / 2,
    )
  }, [scale, bounds, store, parentSize])

  // ── visibility guard ──────────────────────────────────────────────────────
  const isEmpty = visOts.length === 0 && visFacts.length === 0 && erdBoxes.length === 0
  const anchor = <span ref={anchorRef} style={{ display: 'none' }}/>
  if (isEmpty) return anchor

  const PILL_W = 114
  const panelW = collapsed ? PILL_W    : FULL_W
  const panelH = collapsed ? HDR_H     : FULL_H
  const panelR = collapsed ? HDR_H / 2 : 6

  const pillLeft = canvasRect.right - 6 - PILL_W
  const pillTop  = pillRowTop
  const displayLeft = expandFrom?.x ?? (collapsed ? pillLeft : posX)
  const displayTop  = expandFrom?.y ?? (collapsed ? pillTop  : posY)

  return (
    <>
      {anchor}
      {/* ── Single morphing panel ── */}
      <div
        ref={panelRef}
        onClick={collapsed ? handleExpand : undefined}
        style={{
          position: 'fixed',
          left: displayLeft, top: displayTop,
          width: panelW, height: panelH,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: panelR,
          overflow: 'hidden',
          boxShadow: 'var(--shadow-md)',
          userSelect: 'none',
          zIndex: 10,
          WebkitAppRegion: 'no-drag',
          cursor: collapsed ? 'pointer' : 'default',
          transition: animating
            ? 'width 0.28s ease, height 0.28s ease, border-radius 0.28s ease, left 0.28s ease, top 0.28s ease'
            : 'width 0.28s ease, height 0.28s ease, border-radius 0.28s ease',
        }}
      >
        {/* Pill label (fades in when collapsed) */}
        <div style={{
          position: 'absolute', inset: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
          fontSize: 9, color: 'var(--ink-muted)',
          letterSpacing: '0.05em', textTransform: 'uppercase',
          fontFamily: 'var(--font-ui)',
          whiteSpace: 'nowrap',
          opacity: collapsed ? 1 : 0,
          transition: collapsed ? 'opacity 0.14s ease 0.14s' : 'opacity 0.08s ease',
          pointerEvents: 'none',
        }}>
          <span style={{ fontSize: 11 }}>⊟</span>
          <span>minimap</span>
          <span>{zoomPercent(store.zoom)}%</span>
        </div>

        {/* Panel content (fades out when collapsed) */}
        <div style={{
          opacity: collapsed ? 0 : 1,
          transition: collapsed ? 'opacity 0.1s ease' : 'opacity 0.18s ease 0.12s',
          pointerEvents: collapsed ? 'none' : 'auto',
        }}>

      {/* Drag handle header */}
      <div
        onMouseDown={handleHeaderMouseDown}
        style={{
          height: HDR_H,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '0 6px',
          borderBottom: '1px solid var(--border-soft)',
          cursor: 'grab',
          background: 'var(--bg-raised)',
        }}
      >
        <span style={{ fontSize: 9, color: 'var(--ink-muted)',
          letterSpacing: '0.07em', textTransform: 'uppercase',
          pointerEvents: 'none' }}>
          ⠿ minimap
        </span>
        <span style={{ fontSize: 9, color: 'var(--ink-muted)', pointerEvents: 'none' }}>
          {zoomPercent(store.zoom)}%
        </span>
        <button
          onMouseDown={e => e.stopPropagation()}
          onClick={handleCollapse}
          title="Collapse minimap"
          style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px',
            fontSize: 11, lineHeight: 1, color: 'var(--ink-muted)', pointerEvents: 'all' }}
        >−</button>
      </div>

      {/* SVG thumbnail */}
      <svg
        width={MM_W} height={MM_H}
        onClick={handleSVGClick}
        style={{ display: 'block', cursor: 'crosshair' }}
      >
        <rect width={MM_W} height={MM_H} fill="var(--bg-diagram)"/>

        {/* Role connectors, to the occurrences the diagram draws them to (roleLinks.js) */}
        {(() => {
          const players = playerLookup(visOts, visFacts, { collapsedRefFacts: elems.collapsedRefFacts, refModeFacts: elems.refModeFacts,
            expandedOccs: new Set(elems.diagram?.expandedRefModeOccs ?? []) })
          return visFacts.flatMap(fact =>
            fact.roles.map((role, ri) => {
              const { ot, nf } = players.forRole(fact, ri)
              const player = ot ?? nf
              if (!player) return null
              return (
                <line key={`${fact.occurrenceId ?? fact.id}-${ri}`}
                  x1={wx(player.x)} y1={wy(player.y)} x2={wx(fact.x)} y2={wy(fact.y)}
                  stroke="var(--col-fact)" strokeWidth={0.6} strokeOpacity={0.4}/>
              )
            }).filter(Boolean)
          )
        })()}

        {/* Subtype arrows */}
        {(() => {
          const nestedMap = Object.fromEntries(visFacts.filter(f => f.objectified).map(f => [f.id, f]))
          const playerXY = (id) => {
            const ot = visOts.find(o => o.id === id)
            if (ot) return ot
            return nestedMap[id] ?? null
          }
          return visSubs.map(st => {
            const sub = playerXY(st.subId)
            const sup = playerXY(st.superId)
            if (!sub || !sup) return null
            return (
              <line key={st.occurrenceId ?? st.id}
                x1={wx(sub.x)} y1={wy(sub.y)} x2={wx(sup.x)} y2={wy(sup.y)}
                stroke="var(--col-subtype)" strokeWidth={0.8} strokeOpacity={0.5}/>
            )
          })
        })()}

        {/* Foreign keys between ERD tables (centre to centre) */}
        {erdFks.map(({ key, a, b }) => (
          <line key={`fk-${key}`}
            x1={wx(a.x + a.w / 2)} y1={wy(a.y + a.h / 2)} x2={wx(b.x + b.w / 2)} y2={wy(b.y + b.h / 2)}
            stroke="var(--ink-2)" strokeWidth={0.6} strokeOpacity={0.45}/>
        ))}

        {/* ERD tables (an ERD diagram, or a mapping diagram's relational side) */}
        {erdBoxes.map(b => (
          <rect key={`erd-${b.table.id}`} x={wx(b.x)} y={wy(b.y)} width={Math.max(4, b.w * scale)} height={Math.max(3, b.h * scale)} rx={1.5}
            fill={store.selectedId === b.table.id ? 'var(--accent)' : 'var(--bg-raised)'} fillOpacity={store.selectedId === b.table.id ? 0.5 : 1}
            stroke="var(--col-schema-relational)" strokeWidth={0.8}/>
        ))}

        {/* Entity / value types */}
        {visOts.map(ot => {
          const isSel = store.selectedId === ot.id
          const { w: otW, h: otH } = computeOtSize(ot)
          const ew = Math.max(4, otW * scale), eh = Math.max(2, otH * scale)
          return (
            <rect key={ot.occurrenceId ?? ot.id}
              x={wx(ot.x) - ew/2} y={wy(ot.y) - eh/2} width={ew} height={eh} rx={2}
              fill={isSel ? 'var(--accent)' : 'var(--bg-raised)'}
              stroke={isSel ? 'var(--accent)' : (ot.kind === 'value' ? 'var(--col-value)' : 'var(--col-entity)')}
              strokeWidth={isSel ? 1.5 : 0.8} fillOpacity={isSel ? 0.5 : 1}
              strokeDasharray={ot.kind === 'value' ? '3 1.5' : 'none'}/>
          )
        })}

        {/* Fact types */}
        {visFacts.map(f => {
          const isSel  = store.selectedId === f.id
          const isV    = f.orientation === 'vertical'
          const n      = Math.max(f.arity, 1)
          const long   = n * ROLE_W + (n - 1) * ROLE_GAP  // role-strip length
          const short  = ROLE_H                             // role-strip thickness
          // core role-bar rect (no bars/padding)
          const rw = Math.max(2, (isV ? short : long) * scale)
          const rh = Math.max(1, (isV ? long  : short) * scale)
          const rx = wx(f.x) - rw / 2
          const ry = wy(f.y) - rh / 2
          if (f.objectified) {
            const nb = nestedFactBounds(f)
            const nw = Math.max(4, (nb.right - nb.left) * scale)
            const nh = Math.max(3, (nb.bottom - nb.top) * scale)
            return (
              <g key={f.occurrenceId ?? f.id}>
                {/* outer entity box */}
                <rect
                  x={wx(nb.left)} y={wy(nb.top)} width={nw} height={nh} rx={2}
                  fill={isSel ? 'var(--accent)' : 'var(--bg-raised)'}
                  stroke={isSel ? 'var(--accent)' : 'var(--col-entity)'}
                  strokeWidth={isSel ? 1.5 : 0.8} fillOpacity={isSel ? 0.4 : 1}/>
                {/* inner role bar */}
                <rect
                  x={rx} y={ry} width={rw} height={rh} rx={0.5}
                  fill={isSel ? 'var(--accent)' : '#f0ede8'}
                  stroke={isSel ? 'var(--accent)' : 'var(--col-fact)'}
                  strokeWidth={0.5} fillOpacity={isSel ? 0.5 : 1}/>
              </g>
            )
          }
          return (
            <rect key={f.occurrenceId ?? f.id}
              x={rx} y={ry} width={rw} height={rh} rx={1}
              fill={isSel ? 'var(--accent)' : '#f0ede8'}
              stroke={isSel ? 'var(--accent)' : 'var(--col-fact)'}
              strokeWidth={isSel ? 1.5 : 0.7} fillOpacity={isSel ? 0.5 : 1}/>
          )
        })}

        {/* Constraint connectors (all types) + target object type edges */}
        {(() => {
          const nestedMap  = Object.fromEntries(visFacts.filter(f => f.objectified).map(f => [f.id, f]))
          const factMap    = Object.fromEntries(visFacts.map(f => [f.id, f]))

          return visCons.flatMap(c => {
            const lines = []

            if (c.sequences != null) {
              ;(c.sequences || []).forEach((seq, gi) => {
                seq.forEach((m, mi) => {
                  const key = `${c.id}-g${gi}-m${mi}`
                  if (m.kind === 'subtype') {
                    const ends = nearestSubtypeEnds(m.subtypeId, c.x, c.y, visSubs, visOts)
                    if (!ends) return
                    const { subOt, supOt } = ends
                    lines.push(<line key={key}
                      x1={wx(c.x)} y1={wy(c.y)}
                      x2={wx((subOt.x + supOt.x) / 2)} y2={wy((subOt.y + supOt.y) / 2)}
                      stroke="var(--col-constraint)" strokeWidth={0.6}
                      strokeDasharray="2 1.5" strokeOpacity={0.7}/>)
                  } else if (m.kind === 'role') {
                    const fact = factMap[m.factId]
                    if (!fact) return
                    lines.push(<line key={key}
                      x1={wx(c.x)} y1={wy(c.y)}
                      x2={wx(fact.x)} y2={wy(fact.y)}
                      stroke="var(--col-constraint)" strokeWidth={0.6}
                      strokeDasharray="2 1.5" strokeOpacity={0.7}/>)
                  }
                })
              })
            } else if (c.roleSequences != null) {
              ;(c.roleSequences || []).forEach((seq, gi) => {
                seq.forEach((ref, ri) => {
                  const fact = factMap[ref.factId]
                  if (!fact) return
                  lines.push(<line key={`${c.id}-g${gi}-r${ri}`}
                    x1={wx(c.x)} y1={wy(c.y)}
                    x2={wx(fact.x)} y2={wy(fact.y)}
                    stroke="var(--col-constraint)" strokeWidth={0.6}
                    strokeDasharray="2 1.5" strokeOpacity={0.7}/>)
                })
              })
            }

            return lines
          })
        })()}

        {/* Constraint nodes */}
        {visCons.map(c => {
          const isSubtype = c.constraintType === 'exclusiveOr' || c.constraintType === 'exclusion' || c.constraintType === 'inclusiveOr'
          const r = Math.max(1.5, (isSubtype ? 8 : 14) * scale)
          return (
            <circle key={c.occurrenceId ?? c.id} cx={wx(c.x)} cy={wy(c.y)} r={r}
              fill="var(--bg-diagram)" stroke="var(--col-constraint)" strokeWidth={0.7}/>
          )
        })}

        {/* Viewport rect */}
        <rect
          x={Math.max(0, wx(vX))} y={Math.max(0, wy(vY))}
          width={Math.min(MM_W, vW * scale)} height={Math.min(MM_H, vH * scale)}
          fill="none" stroke="var(--ink-3)"
          strokeWidth={1} strokeOpacity={0.4} strokeDasharray="3 2"/>
      </svg>
        </div>{/* end panel content */}
      </div>{/* end morphing panel */}
    </>
  )
}
