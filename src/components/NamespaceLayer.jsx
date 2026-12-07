import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useOrmStore } from '../store/ormStore'
import { computeOtSize } from './ObjectTypeNode'
import { nestedFactBounds, ROLE_W, ROLE_H, ROLE_GAP } from './FactTypeNode'
import { DIAGRAM_FONT, measureDiagramText } from '../diagram/diagramFont.js'
import { groupStyle } from '../utils/groups.js'
import { inkOn, underlineNamespaceOf } from '../utils/namespaces.js'
import { NamespaceSwatch } from './NamespacesDialog'

// Namespaces on a diagram (docs/logic/namespaces.tex, Section sec:colour):
// a tab on each marked shape's top left corner, in its namespace's colour,
// holding the prefix when the diagram shows the shape's name in two or more
// namespaces (`diagramNamespaceMarks`). Fact types carry it at the start of
// their row of role boxes. The legend lists the namespaces the diagram shows.

const TAB_H = 10
const TAB_FONT = 8
const SWATCH_W = 16
const NEUTRAL = '#8a8172'   // an ambiguous name's tab while colours are off

// Where a shape's tab goes: { x, y } of the tab's bottom left corner for a
// tab on a top edge, or `side: 'left'` with the tab's right middle for a fact
// type's row of role boxes. Also the shape's box, for the hover ring.
function tabPlace(el) {
  if (!el.roles) {
    const { w, h } = computeOtSize(el)
    const box = { left: el.x - w / 2, top: el.y - h / 2, right: el.x + w / 2, bottom: el.y + h / 2 }
    return { box, x: box.left + 5, y: box.top + 1 }
  }
  if (el.objectified || el.displayAsObjectType) {
    const b = nestedFactBounds(el)
    return { box: b, x: b.left + 5, y: b.top + 1 }
  }
  const n = Math.max(el.arity, 1)
  if (el.orientation === 'vertical') {
    const totalH = n * ROLE_W + (n - 1) * ROLE_GAP
    const box = { left: el.x - ROLE_H / 2, right: el.x + ROLE_H / 2, top: el.y - totalH / 2, bottom: el.y + totalH / 2 }
    return { box, x: box.left, y: box.top - 2 }
  }
  const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
  const box = { left: el.x - totalW / 2, right: el.x + totalW / 2, top: el.y - ROLE_H / 2, bottom: el.y + ROLE_H / 2 }
  return { box, side: 'left', x: box.left - 2, y: el.y }
}

export function NamespaceTabs({ marks, elements }) {
  const store = useOrmStore()
  const hover = store.namespaceHover
  if (!marks) return null
  const out = []
  const ring = []
  for (const el of elements) {
    if (el._implicit) continue
    const m = marks.marks.get(el.id)
    if (!m) continue
    // In the Fill style a shape with a fill of its own (an object type or an
    // objectified fact type without a group fill) needs no tab.
    const filled = marks.style === 'fill' && m.marked && (!el.roles || el.objectified || el.displayAsObjectType)
      && !groupStyle(store.groups, el.id)?.fill
    const showTab = (m.marked && !filled) || m.ambiguous
    const p = (showTab || hover === m.ns.id) ? tabPlace(el) : null
    if (hover && hover === m.ns.id && p) {
      ring.push(<rect key={`ring-${el.occurrenceId ?? el.id}`} className="ns-hover-ring"
        x={p.box.left - 4} y={p.box.top - 4} width={p.box.right - p.box.left + 8} height={p.box.bottom - p.box.top + 8}
        rx={5} fill="none" stroke={m.ns.colour} strokeWidth={2.5} strokeOpacity={0.85}/>)
    }
    if (!showTab) continue
    const colour = m.marked || marks.style !== 'off' ? m.ns.colour : NEUTRAL
    const text = m.ambiguous ? m.ns.prefix : null
    const w = text ? Math.ceil(measureDiagramText(text, TAB_FONT, 700)) + 6 : SWATCH_W
    const x = p.side === 'left' ? p.x - TAB_H : p.x
    const y = p.side === 'left' ? p.y - w / 2 : p.y - TAB_H
    const vertical = p.side === 'left'
    out.push(
      <g key={`ns-${el.occurrenceId ?? el.id}`} className="ns-tab" data-ns={m.ns.prefix} data-el={el.id}
        style={{ pointerEvents: 'all', cursor: 'pointer' }}
        onMouseDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); useOrmStore.getState().openNamespacesDialog?.(m.ns.id) }}>
        <title>{`${m.ns.label} (${m.ns.prefix})${m.ambiguous ? ': the diagram shows this name in another namespace too' : ''}`}</title>
        <rect x={x} y={y} width={vertical ? TAB_H : w} height={vertical ? w : TAB_H} rx={2.5}
          fill={colour} stroke="rgba(0,0,0,0.25)" strokeWidth={0.5}/>
        {text && (
          <text x={vertical ? x + TAB_H / 2 : x + w / 2} y={vertical ? y + w / 2 : y + TAB_H / 2 + 0.5}
            textAnchor="middle" dominantBaseline="middle" fontFamily={DIAGRAM_FONT} fontSize={TAB_FONT} fontWeight={700}
            fill={inkOn(colour)} transform={vertical ? `rotate(-90 ${x + TAB_H / 2} ${y + w / 2})` : undefined}
            style={{ pointerEvents: 'none' }}>{text}</text>
        )}
      </g>
    )
  }
  return <g className="namespace-tabs">{ring}{out}</g>
}

// The legend: a small panel in the canvas's bottom left corner listing the
// namespaces the diagram shows. Hovering a row rings that namespace's shapes;
// a click opens its settings. It can be dragged aside (session only).
export function NamespaceLegend({ marks }) {
  const [pos, setPos] = useState(null)
  const drag = useRef(null)
  useEffect(() => () => useOrmStore.getState().setNamespaceHover?.(null), [])
  if (!marks || (marks.style === 'off') || marks.legend.length < 1) return null
  const onDown = (e) => {
    if (e.button !== 0) return
    const box = e.currentTarget.parentElement.getBoundingClientRect()
    const host = e.currentTarget.parentElement.offsetParent?.getBoundingClientRect()
    if (!host) return
    drag.current = { dx: e.clientX - box.left, dy: e.clientY - box.top, host }
    const move = (ev) => {
      const d = drag.current
      setPos({ left: Math.max(0, ev.clientX - d.host.left - d.dx), top: Math.max(0, ev.clientY - d.host.top - d.dy) })
    }
    const up = () => { drag.current = null; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    e.preventDefault()
  }
  const place = pos ? { left: pos.left, top: pos.top } : { left: 12, bottom: 30 }
  return (
    <div className="namespace-legend" onMouseDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}
      style={{ position: 'absolute', ...place, zIndex: 5, background: 'var(--bg-surface)', border: '1px solid var(--border)',
        borderRadius: 6, boxShadow: '0 2px 10px rgba(0,0,0,0.12)', fontSize: 11, minWidth: 150, maxWidth: 280, userSelect: 'none' }}>
      <div onMouseDown={onDown} title="Drag to move"
        style={{ padding: '4px 8px', fontWeight: 600, color: 'var(--ink-2)', borderBottom: '1px solid var(--border)', cursor: 'move' }}>
        Namespaces
      </div>
      {marks.legend.map(({ ns, count, marked, isDefault }) => (
        <div key={ns.id} className="namespace-legend-row" data-ns={ns.prefix}
          title={`${count} element${count === 1 ? '' : 's'} on this diagram${marked ? '' : ' (not marked: this schema\'s own namespace)'} · click for its settings`}
          onMouseEnter={() => useOrmStore.getState().setNamespaceHover(ns.id)}
          onMouseLeave={() => useOrmStore.getState().setNamespaceHover(null)}
          onClick={() => useOrmStore.getState().openNamespacesDialog(ns.id)}
          style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px', cursor: 'pointer' }}>
          <span style={{ opacity: marked ? 1 : 0.35, display: 'inline-flex' }}><NamespaceSwatch ns={ns}/></span>
          <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--ink-2)' }}>{ns.prefix}</span>
          <span style={{ color: 'var(--ink-1)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ns.label}</span>
          {isDefault && <span style={{ color: 'var(--ink-3)', fontSize: 10 }}>this schema</span>}
        </div>
      ))}
    </div>
  )
}

// Names in text panels (Constraints tab, rule editors, Mappings tab): a thin
// underline in the colour of the name's namespace when it is marked
// (`underlineNamespaceOf`). Gives (typeId) → { style, title } or null; the
// underline is a cue only, so copied text stays the same.
export function useNamespaceUnderline() {
  const namespaces = useOrmStore(s => s.namespaces)
  const schemas = useOrmStore(s => s.schemas)
  const objectTypes = useOrmStore(s => s.objectTypes)
  const facts = useOrmStore(s => s.facts)
  const diagrams = useOrmStore(s => s.diagrams)
  const activeDiagramId = useOrmStore(s => s.activeDiagramId)
  return useMemo(() => {
    if ((namespaces?.length ?? 0) < 2) return () => null
    const state = { namespaces, schemas }
    const diagram = (diagrams ?? []).find(d => d.id === activeDiagramId)
    const byId = new Map([...(objectTypes ?? []), ...(facts ?? [])].map(e => [e.id, e]))
    const cache = new Map()
    return (id) => {
      if (!id) return null
      if (cache.has(id)) return cache.get(id)
      const ns = underlineNamespaceOf(state, byId.get(id), diagram)
      const mark = ns ? {
        style: { textDecorationLine: 'underline', textDecorationColor: ns.colour,
          textDecorationThickness: '1.5px', textUnderlineOffset: '0.2em', textDecorationSkipInk: 'none' },
        title: `${ns.label || ns.prefix} (${ns.prefix})`,
      } : null
      cache.set(id, mark)
      return mark
    }
  }, [namespaces, schemas, objectTypes, facts, diagrams, activeDiagramId])
}

// A type's name in a rule editor, underlined as useNamespaceUnderline says.
export function NamespaceName({ id, style, children }) {
  const mark = useNamespaceUnderline()(id)
  return mark
    ? <span style={{ ...style, ...mark.style }} title={mark.title}>{children}</span>
    : <span style={style}>{children}</span>
}
