import React, { useState } from 'react'
import { useOrmStore, useOrmStoreIgnoring } from '../store/ormStore'
import { activeRelationalFace, activeReadOnly, isRdfSchema } from '../relational/face'
import { activeSchemaIdOf } from '../store/storeHelpers'
import { DIAGRAM_FONT } from '../diagram/diagramFont'

const COL_CONSTRAINT = '#7c4dbd'

const ALL_INTERNAL_CONSTRAINT_TYPES = [
  { key: 'internalUniqueness', label: 'Internal uniqueness', tool: 'addInternalUniqueness', shortcut: 'I' },
  { key: 'mandatoryRole',      label: 'Mandatory role', tool: 'toggleMandatory', shortcut: 'M' },
  { key: 'valueRange',         label: 'Value range', shortcut: 'R' },
  { key: 'cardinality',        label: 'Cardinality', shortcut: 'C' },
  { key: 'internalFrequency',  label: 'Internal frequency', tool: 'addInternalFrequency', shortcut: 'Q' },
]

const BASIC_INTERNAL_CONSTRAINT_TYPES    = ALL_INTERNAL_CONSTRAINT_TYPES.slice(0, 2)
const ADVANCED_INTERNAL_CONSTRAINT_TYPES = ALL_INTERNAL_CONSTRAINT_TYPES.slice(2)

const ALL_CONSTRAINT_TYPES = [
  { key: 'uniqueness',        label: 'External uniqueness',   short: null },
  { key: 'inclusiveOr',       label: 'Inclusive or', short: null },
  { key: 'exclusion',         label: 'Exclusion',    short: null },
  { key: 'exclusiveOr',       label: 'Exclusive or', short: null },
  { key: 'equality',          label: 'Equality',     short: null },
  { key: 'subset',            label: 'Subset',       short: null },
  { key: 'ring',              label: 'Ring',         short: null },
  { key: 'valueComparison',   label: 'Value comparison', short: null },
  { key: 'frequency',         label: 'External frequency', short: null },
  { key: 'formula',           label: 'Formula',      short: null },
]

const BASIC_CONSTRAINT_TYPES    = ALL_CONSTRAINT_TYPES.slice(0, 4)
const ADVANCED_CONSTRAINT_TYPES = ALL_CONSTRAINT_TYPES.slice(4)

function AdvancedSection({ show, showDelay = 0, hideDelay = 0, children }) {
  const delay = show ? showDelay : hideDelay
  return (
    <div style={{
      display: 'grid',
      gridTemplateRows: show ? '1fr' : '0fr',
      transition: `grid-template-rows 0.28s ease ${delay}ms`,
    }}>
      <div style={{
        overflow: 'hidden',
        opacity: show ? 1 : 0,
        transition: `opacity 0.18s ease ${delay}ms`,
      }}>
        {children}
      </div>
    </div>
  )
}

function SelectIcon({ active }) {
  const fill   = active ? '#fff' : 'var(--ink-2)'
  const stroke = active ? 'var(--accent)' : 'var(--bg-surface)'
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <path d="M 4 2 L 4 14 L 7 11 L 9.5 16.5 L 11.5 15.5 L 9 10 L 13 10 Z"
        fill={fill} stroke={stroke} strokeWidth={0.75} strokeLinejoin="round"/>
    </svg>
  )
}

export function EntityTypeIcon({ active }) {
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <rect x={0.6} y={3} width={16.8} height={12} rx={3.6}
        fill={active ? 'rgba(255,255,255,0.15)' : '#ffffff'} stroke={active ? '#fff' : 'var(--col-entity)'} strokeWidth={1.5} />
    </svg>
  )
}

export function ValueTypeIcon({ active }) {
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <rect x={0.6} y={3} width={16.8} height={12} rx={3.6}
        fill={active ? 'rgba(255,255,255,0.15)' : '#ffffff'} stroke={active ? '#fff' : 'var(--col-value)'} strokeWidth={1.5}
        strokeDasharray="3 2" />
    </svg>
  )
}

export function NestedFactTypeIcon({ active }) {
  const entityStroke = active ? '#fff' : 'var(--col-entity)'
  const factStroke   = active ? 'rgba(255,255,255,0.85)' : 'var(--col-fact)'
  const fill         = active ? 'rgba(255,255,255,0.15)' : '#ffffff'
  const ox = 0.6, oy = 1, ow = 16.8, oh = 16
  const ix1 = 3, ix2 = 9, ix3 = 15, iy1 = 5.5, iy2 = 12.5
  const sw = 1.5
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <rect x={ox} y={oy} width={ow} height={oh} rx={3.6}
        fill={fill} stroke={entityStroke} strokeWidth={sw}/>
      <rect x={ix1} y={iy1} width={ix2 - ix1} height={iy2 - iy1} fill={fill} stroke="none"/>
      <rect x={ix2} y={iy1} width={ix3 - ix2} height={iy2 - iy1} fill={fill} stroke="none"/>
      <line x1={ix1} y1={iy1} x2={ix1} y2={iy2} stroke={factStroke} strokeWidth={sw}/>
      <line x1={ix1} y1={iy1} x2={ix3} y2={iy1} stroke={factStroke} strokeWidth={sw}/>
      <line x1={ix3} y1={iy1} x2={ix3} y2={iy2} stroke={factStroke} strokeWidth={sw}/>
      <line x1={ix1} y1={iy2} x2={ix3} y2={iy2} stroke={factStroke} strokeWidth={sw}/>
      <line x1={ix2} y1={iy1} x2={ix2} y2={iy2} stroke={factStroke} strokeWidth={sw}/>
    </svg>
  )
}

export function NestedValueTypeIcon({ active }) {
  const valueStroke  = active ? '#fff' : 'var(--col-value)'
  const factStroke   = active ? 'rgba(255,255,255,0.85)' : 'var(--col-fact)'
  const fill         = active ? 'rgba(255,255,255,0.15)' : '#ffffff'
  const ox = 0.6, oy = 1, ow = 16.8, oh = 16
  const ix1 = 3, ix2 = 9, ix3 = 15, iy1 = 5.5, iy2 = 12.5
  const sw = 1.5
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <rect x={ox} y={oy} width={ow} height={oh} rx={3.6}
        fill={fill} stroke={valueStroke} strokeWidth={sw} strokeDasharray="5 3"/>
      <rect x={ix1} y={iy1} width={ix2 - ix1} height={iy2 - iy1} fill={fill} stroke="none"/>
      <rect x={ix2} y={iy1} width={ix3 - ix2} height={iy2 - iy1} fill={fill} stroke="none"/>
      <line x1={ix1} y1={iy1} x2={ix1} y2={iy2} stroke={factStroke} strokeWidth={sw}/>
      <line x1={ix1} y1={iy1} x2={ix3} y2={iy1} stroke={factStroke} strokeWidth={sw}/>
      <line x1={ix3} y1={iy1} x2={ix3} y2={iy2} stroke={factStroke} strokeWidth={sw}/>
      <line x1={ix1} y1={iy2} x2={ix3} y2={iy2} stroke={factStroke} strokeWidth={sw}/>
      <line x1={ix2} y1={iy1} x2={ix2} y2={iy2} stroke={factStroke} strokeWidth={sw}/>
    </svg>
  )
}

export function FactTypeIcon({ active }) {
  const stroke = active ? '#fff' : 'var(--col-fact)'
  const fill   = active ? 'rgba(255,255,255,0.15)' : '#ffffff'
  // Two role boxes sharing a centre divider. Drawn as filled rects plus explicit
  // lines so every edge (outer left, outer right, top, bottom, centre divider)
  // is exactly one stroke width — no double-stroke overlap at the join.
  const x1 = 1, x2 = 9, x3 = 17, y1 = 4.2, y2 = 13.8, sw = 1.5
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <rect x={x1} y={y1} width={x2 - x1} height={y2 - y1} fill={fill} stroke="none" />
      <rect x={x2} y={y1} width={x3 - x2} height={y2 - y1} fill={fill} stroke="none" />
      {/* outer left */}  <line x1={x1} y1={y1} x2={x1} y2={y2} stroke={stroke} strokeWidth={sw} />
      {/* top */}         <line x1={x1} y1={y1} x2={x3} y2={y1} stroke={stroke} strokeWidth={sw} />
      {/* outer right */} <line x1={x3} y1={y1} x2={x3} y2={y2} stroke={stroke} strokeWidth={sw} />
      {/* bottom */}      <line x1={x1} y1={y2} x2={x3} y2={y2} stroke={stroke} strokeWidth={sw} />
      {/* divider */}     <line x1={x2} y1={y1} x2={x2} y2={y2} stroke={stroke} strokeWidth={sw} />
    </svg>
  )
}

function RoleIcon({ active }) {
  const colour = active ? '#fff' : 'var(--col-fact)'
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <line x1={2} y1={9} x2={16} y2={9} stroke={colour} strokeWidth={1.5} strokeOpacity={active ? 1 : 0.75} />
    </svg>
  )
}

export function SubtypeIcon({ active }) {
  const colour = active ? '#fff' : 'var(--col-subtype)'
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <line x1={2} y1={9} x2={11} y2={9} stroke={colour} strokeWidth={2} />
      <path d="M 10 6 L 16 9 L 10 12 Z" fill={colour} />
    </svg>
  )
}


function ConstraintEdgeIcon({ active }) {
  const colour = active ? '#fff' : 'var(--col-constraint)'
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <line x1={2} y1={9} x2={16} y2={9} stroke={colour} strokeWidth={1.2}
        strokeDasharray="4 2" opacity={0.75} />
    </svg>
  )
}

function _RemovedTargetConnectorIcon({ active }) {
  const colour = active ? '#fff' : 'var(--col-constraint)'
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <line x1={2} y1={9} x2={12} y2={9} stroke={colour} strokeWidth={1.5} strokeDasharray="3 2"/>
      <path d="M 11 6 L 16 9 L 11 12 Z" fill={colour}/>
    </svg>
  )
}

export function ExclusionConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2, d = r * 0.707
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <line x1={cx - d} y1={cy - d} x2={cx + d} y2={cy + d}
        stroke={COL_CONSTRAINT} strokeWidth={1.5} strokeLinecap="round"/>
      <line x1={cx + d} y1={cy - d} x2={cx - d} y2={cy + d}
        stroke={COL_CONSTRAINT} strokeWidth={1.5} strokeLinecap="round"/>
    </svg>
  )
}

export function ValueComparisonConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <circle cx={cx - r} cy={cy} r={2} fill={COL_CONSTRAINT}/>
      <circle cx={cx + r} cy={cy} r={2} fill={COL_CONSTRAINT}/>
      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central"
        fontSize={8} fill={COL_CONSTRAINT} fontFamily="var(--font-mono)" fontWeight={600}>
        ≤
      </text>
    </svg>
  )
}

export function RingConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2
  const rt = 6
  const tx  = cx,          ty  = cy - rt
  const blx = cx - rt * Math.sin(Math.PI / 3), bly = cy + rt * 0.5
  const brx = cx + rt * Math.sin(Math.PI / 3), bry = cy + rt * 0.5
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <polygon points={`${tx},${ty} ${blx},${bly} ${brx},${bry}`}
        fill="none" stroke={COL_CONSTRAINT} strokeWidth={1.2} strokeLinejoin="round"/>
      <circle cx={tx}  cy={ty}  r={1.5} fill={COL_CONSTRAINT}/>
      <circle cx={blx} cy={bly} r={1.5} fill={COL_CONSTRAINT}/>
      <circle cx={brx} cy={bry} r={1.5} fill={COL_CONSTRAINT}/>
    </svg>
  )
}

export function FrequencyConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central"
        fontSize={8} fill={COL_CONSTRAINT} fontFamily="var(--font-mono)" fontWeight={600}>≤3</text>
    </svg>
  )
}

// φ in the diagram font, as FormulaBadge draws it on the canvas (the open
// \varphi-like form, unlike the closed one of Segoe UI and Helvetica).
export function FormulaConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central"
        fontSize={10} fill={COL_CONSTRAINT} fontFamily={DIAGRAM_FONT}>φ</text>
    </svg>
  )
}

export function SubsetConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central"
        fontSize={10} fill={COL_CONSTRAINT}>
        ⊆
      </text>
    </svg>
  )
}

export function EqualityConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <line x1={cx - 3.5} y1={cy - 1.5} x2={cx + 3.5} y2={cy - 1.5}
        stroke={COL_CONSTRAINT} strokeWidth={1.5} strokeLinecap="round"/>
      <line x1={cx - 3.5} y1={cy + 1.5} x2={cx + 3.5} y2={cy + 1.5}
        stroke={COL_CONSTRAINT} strokeWidth={1.5} strokeLinecap="round"/>
    </svg>
  )
}

export function InclusiveOrConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <circle cx={cx} cy={cy} r={2.5} fill={COL_CONSTRAINT}/>
    </svg>
  )
}

export function UniquenessConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <line x1={cx - r} y1={cy} x2={cx + r} y2={cy}
        stroke={COL_CONSTRAINT} strokeWidth={1.5} strokeLinecap="round"/>
    </svg>
  )
}

export function SubtypeConstraintIcon() {
  const cx = 9, cy = 9, r = 7.2, d = r * 0.707
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" stroke={COL_CONSTRAINT} strokeWidth={1.5}/>
      <line x1={cx - d} y1={cy - d} x2={cx + d} y2={cy + d}
        stroke={COL_CONSTRAINT} strokeWidth={1.5} strokeLinecap="round"/>
      <line x1={cx + d} y1={cy - d} x2={cx - d} y2={cy + d}
        stroke={COL_CONSTRAINT} strokeWidth={1.5} strokeLinecap="round"/>
      <circle cx={cx} cy={cy} r={2.5} fill={COL_CONSTRAINT}/>
    </svg>
  )
}

function ToolBtn({ label, title, active, onClick }) {
  return (
    <button
      title={title}
      onClick={onClick}
      style={{
        width: '100%',
        padding: '3px 10px',
        fontSize: 12,
        textAlign: 'left',
        background: active ? 'var(--accent)' : 'transparent',
        color: active ? '#fff' : 'var(--ink-2)',
        border: `1px solid ${active ? 'var(--accent)' : 'transparent'}`,
        borderRadius: 4,
        fontFamily: 'var(--font-ui)',
        cursor: 'pointer',
        transition: 'all 0.12s',
        whiteSpace: 'nowrap',
      }}
      onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'var(--bg-hover)' }}
      onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent' }}
    >
      {label}
    </button>
  )
}

function MandatoryRoleIcon({ active }) {
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <circle cx={9} cy={9} r={3} fill={active ? '#fff' : COL_CONSTRAINT}/>
    </svg>
  )
}

function InternalUniquenessIcon({ active }) {
  const x1 = 1, x2 = 9, x3 = 17, y1 = 6, y2 = 14
  const boxFill   = active ? 'rgba(255,255,255,0.2)' : '#e8e8e8'
  const boxStroke = active ? 'rgba(255,255,255,0.5)' : '#aaa'
  const barStroke = active ? '#fff' : COL_CONSTRAINT
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <rect x={x1} y={y1} width={x2-x1} height={y2-y1} fill={boxFill} stroke={boxStroke} strokeWidth={1.2}/>
      <rect x={x2} y={y1} width={x3-x2} height={y2-y1} fill={boxFill} stroke={boxStroke} strokeWidth={1.2}/>
      <line x1={x1} y1={4} x2={x3} y2={4} stroke={barStroke} strokeWidth={2} strokeLinecap="round"/>
    </svg>
  )
}

function InternalFrequencyIcon({ active }) {
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" overflow="visible" style={{ display: 'block', flexShrink: 0 }}>
      <text x={9} y={9} textAnchor="middle" dominantBaseline="central"
        fontSize={11} fill={active ? '#fff' : COL_CONSTRAINT} fontFamily="var(--font-mono)" fontWeight={600}>≤3</text>
    </svg>
  )
}

function CardinalityIcon({ active }) {
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" overflow="visible" style={{ display: 'block', flexShrink: 0 }}>
      <text x={9} y={9} textAnchor="middle" dominantBaseline="central"
        fontSize={11} fill={active ? '#fff' : COL_CONSTRAINT} fontFamily="var(--font-mono)" fontWeight={600}>#≤3</text>
    </svg>
  )
}

function ValueRangeIcon({ active }) {
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" overflow="visible" style={{ display: 'block', flexShrink: 0 }}>
      <text x={9} y={9} textAnchor="middle" dominantBaseline="central"
        fontSize={8} fill={active ? '#fff' : COL_CONSTRAINT} fontFamily="var(--font-mono)" fontWeight={600}>{'{a,b}'}</text>
    </svg>
  )
}

const GREYED_OUT_INTERNAL = new Set()

function InternalConstraintBtn({ ct, active, onClick, shortcut }) {
  const iconMap = {
    mandatoryRole:      <MandatoryRoleIcon      active={active} />,
    internalUniqueness: <InternalUniquenessIcon active={active} />,
    internalFrequency:  <InternalFrequencyIcon  active={active} />,
    cardinality:        <CardinalityIcon         active={active} />,
    valueRange:         <ValueRangeIcon          active={active} />,
  }
  const greyed = GREYED_OUT_INTERNAL.has(ct.key)
  return (
    <button
      title={ct.shortcut ? `${ct.label} (${ct.shortcut})` : ct.label}
      onClick={greyed ? undefined : onClick}
      disabled={greyed}
      style={{
        width: '100%',
        padding: '2px 10px',
        fontSize: 12,
        textAlign: 'left',
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        background: active ? 'var(--accent)' : 'transparent',
        color: greyed ? 'var(--ink-muted)' : active ? '#fff' : 'var(--ink-2)',
        border: `1px solid ${active ? 'var(--accent)' : 'transparent'}`,
        borderRadius: 4,
        fontFamily: 'var(--font-ui)',
        cursor: greyed ? 'default' : 'pointer',
        transition: 'all 0.12s',
        whiteSpace: 'nowrap',
        opacity: greyed ? 0.5 : 1,
      }}
      onMouseEnter={e => { if (!active && !greyed) e.currentTarget.style.background = 'var(--bg-hover)' }}
      onMouseLeave={e => { if (!active && !greyed) e.currentTarget.style.background = 'transparent' }}
    >
      {iconMap[ct.key]}
      {ct.label}
    </button>
  )
}

function ConstraintBtn({ ct, active, onClick }) {
  return (
    <button
      title={`Add ${ct.label} Constraint`}
      onClick={onClick}
      style={{
        width: '100%',
        padding: '2px 10px',
        fontSize: 12,
        textAlign: 'left',
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        background: active ? 'var(--accent)' : 'transparent',
        color: active ? '#fff' : 'var(--ink-2)',
        border: `1px solid ${active ? 'var(--accent)' : 'transparent'}`,
        borderRadius: 4,
        fontFamily: 'var(--font-ui)',
        cursor: 'pointer',
        transition: 'all 0.12s',
        whiteSpace: 'nowrap',
      }}
      onMouseEnter={e => { if (!active) e.currentTarget.style.background = 'var(--bg-hover)' }}
      onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent' }}
    >
      {ct.short !== null
        ? <span style={{ width: 18, textAlign: 'center', fontSize: ct.shortSize ?? 13, color: active ? '#fff' : COL_CONSTRAINT, flexShrink: 0 }}>{ct.short}</span>
        : ct.key === 'uniqueness'
          ? <UniquenessConstraintIcon />
          : ct.key === 'exclusion'
            ? <ExclusionConstraintIcon />
            : ct.key === 'ring'
            ? <RingConstraintIcon />
            : ct.key === 'frequency'
            ? <FrequencyConstraintIcon />
            : ct.key === 'formula'
            ? <FormulaConstraintIcon />
            : ct.key === 'subset'
            ? <SubsetConstraintIcon />
            : ct.key === 'equality'
            ? <EqualityConstraintIcon />
            : ct.key === 'inclusiveOr'
              ? <InclusiveOrConstraintIcon />
              : ct.key === 'valueComparison'
                ? <ValueComparisonConstraintIcon />
                : <SubtypeConstraintIcon />}
      {ct.label}
    </button>
  )
}

function GroupLabel({ children }) {
  return (
    <span style={{
      fontSize: 10,
      fontFamily: 'var(--font-ui)',
      color: 'var(--ink-muted)',
      textTransform: 'uppercase',
      letterSpacing: '0.08em',
      padding: '0 10px',
      marginTop: 2,
      display: 'block',
    }}>
      {children}
    </span>
  )
}

function Divider() {
  return <div style={{ height: 1, background: 'var(--border-soft)', margin: '4px 0' }} />
}

export function SectionLabel({ children }) {
  return (
    <div style={{
      fontSize: 9, color: 'var(--ink-muted)', letterSpacing: '0.08em',
      textTransform: 'uppercase', padding: '4px 10px 2px',
      fontFamily: 'var(--font-ui)',
    }}>{children}</div>
  )
}

export function NoteIcon({ active }) {
  const FOLD = 4
  const stroke = active ? '#fff' : '#b8a040'
  const fill   = active ? 'rgba(255,255,255,0.15)' : '#fffde7'
  const fold   = active ? 'rgba(255,255,255,0.3)'  : '#f0d060'
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <path d={`M 2 2 L ${16 - FOLD} 2 L 16 ${2 + FOLD} L 16 16 L 2 16 Z`}
        fill={fill} stroke={stroke} strokeWidth={1.5}/>
      <path d={`M ${16 - FOLD} 2 L ${16 - FOLD} ${2 + FOLD} L 16 ${2 + FOLD} Z`}
        fill={fold} stroke={stroke} strokeWidth={1}/>
      <line x1={5} y1={8}  x2={13} y2={8}  stroke={active ? '#fff' : '#999'} strokeWidth={1}/>
      <line x1={5} y1={11} x2={13} y2={11} stroke={active ? '#fff' : '#999'} strokeWidth={1}/>
      <line x1={5} y1={14} x2={10} y2={14} stroke={active ? '#fff' : '#999'} strokeWidth={1}/>
    </svg>
  )
}

export function NoteConnectorIcon({ active }) {
  const stroke = active ? '#fff' : '#b8a040'
  const fill   = active ? 'rgba(255,255,255,0.15)' : '#fffde7'
  const fold   = active ? 'rgba(255,255,255,0.3)'  : '#f0d060'
  const ink    = active ? '#fff' : '#777'
  const FOLD = 3
  return (
    <svg width={22} height={22} viewBox="0 0 18 18" style={{ display: 'block', flexShrink: 0 }}>
      <path d={`M 1 3 L ${9 - FOLD} 3 L 9 ${3 + FOLD} L 9 12 L 1 12 Z`}
        fill={fill} stroke={stroke} strokeWidth={1.4}/>
      <path d={`M ${9 - FOLD} 3 L ${9 - FOLD} ${3 + FOLD} L 9 ${3 + FOLD} Z`}
        fill={fold} stroke={stroke} strokeWidth={1}/>
      <line x1={9} y1={7.5} x2={13} y2={7.5} stroke={ink} strokeWidth={1.2} strokeDasharray="2 1.5"/>
      <circle cx={15.5} cy={7.5} r={2.2} fill="none" stroke={ink} strokeWidth={1.2}/>
    </svg>
  )
}

// In place of the drawing tools for an RDF schema (src/rdf/encodingG.js): it
// is the face of the files it was imported from, so it is not drawn by hand.
function RdfTools() {
  return (
    <div style={{ padding: '6px 6px', fontSize: 11, color: 'var(--ink-2)', lineHeight: 1.45 }}>
      An RDF schema is read-only: it is an ontology or a shapes graph as FreeFBM reads it, one root Resource with its
      classes below it, each property a fact type and each axiom or shape a constraint, with its source text in the
      Inspector. Add or remove its elements on a diagram from the schema browser.
    </div>
  )
}

// In place of the drawing tools for a relational schema showing its tables:
// such a schema changes only by transformations (or by importing DDL).
function RelationalTools({ advanced, logical }) {
  const open = () => {
    const st = useOrmStore.getState()
    useOrmStore.setState({ transformDialog: { schemaId: activeSchemaIdOf(st) } })
  }
  return (
    <div style={{ padding: '6px 6px', fontSize: 11, color: 'var(--ink-2)', lineHeight: 1.45 }}>
      <div style={{ marginBottom: 8 }}>
        A relational schema is read-only. Add or remove whole tables on a diagram from the schema browser, and change it
        with a transformation, which makes a new version with the mapping from this one.
      </div>
      <button onClick={open} className="relational-transform"
        style={{ width: '100%', padding: '3px 10px', fontSize: 12, textAlign: 'left', fontFamily: 'var(--font-ui)',
          background: 'transparent', color: 'var(--ink-1)', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer' }}
        onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-hover)' }}
        onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
      >Transform…</button>
      {advanced && !logical && (
        <div style={{ marginTop: 8, color: 'var(--ink-3)' }}>
          The Logical switch above the diagram shows the ORM2 schema that stores it.
        </div>
      )}
      {logical && (
        <div style={{ marginTop: 8, color: 'var(--ink-3)' }}>
          This is the ORM2 schema that stores it, shown to read. The Tables switch above the diagram goes back to its tables.
        </div>
      )}
    </div>
  )
}

export default function ToolPanel() {
  const store = useOrmStoreIgnoring('pan', 'zoom')
  const tool = store.sequenceConstruction ? 'connectConstraint' : store.tool
  const advanced = useOrmStore(s => s.advancedMode)
  const setAdvanced = (f) => useOrmStore.getState().setAdvancedMode(f(advanced))
  // A relational schema showing its tables is not drawn by hand (relational/face.js).
  // In its logical view too: a relational schema is read-only.
  const relational = useOrmStore(s => activeReadOnly(s))
  const logical = useOrmStore(s => activeReadOnly(s) && !activeRelationalFace(s))
  const rdf = useOrmStore(s => activeReadOnly(s) && isRdfSchema(s, activeSchemaIdOf(s)))

  return (
    <div style={{
      width: 195,
      flexShrink: 0,
      display: 'flex',
      flexDirection: 'column',
      gap: 0,
      padding: '6px 6px',
      background: 'var(--bg-surface)',
      borderRight: '1px solid var(--border-soft)',
      overflowY: 'auto',
    }}>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        padding: '2px 4px 5px',
        marginBottom: 2,
      }}>
        <span style={{ fontSize: 10, color: advanced ? 'var(--ink-muted)' : 'var(--ink-2)', fontFamily: 'var(--font-ui)', userSelect: 'none' }}>
          Basic
        </span>
        <div
          title={advanced ? 'Switch to Basic mode' : 'Switch to Advanced mode'}
          onClick={() => setAdvanced(a => !a)}
          style={{
            position: 'relative',
            width: 34,
            height: 18,
            borderRadius: 9,
            background: advanced ? 'var(--accent)' : 'var(--border)',
            cursor: 'pointer',
            transition: 'background 0.2s',
            flexShrink: 0,
          }}
        >
          <div style={{
            position: 'absolute',
            top: 2,
            left: advanced ? 16 : 2,
            width: 14,
            height: 14,
            borderRadius: '50%',
            background: '#fff',
            boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
            transition: 'left 0.2s',
          }}/>
        </div>
        <span style={{ fontSize: 10, color: advanced ? 'var(--ink-2)' : 'var(--ink-muted)', fontFamily: 'var(--font-ui)', userSelect: 'none' }}>
          Advanced
        </span>
      </div>

      {rdf ? <RdfTools /> : relational ? <RelationalTools advanced={advanced} logical={logical} /> : <>
      <button
        title="Select (S)"
        onClick={() => store.setTool('select')}
        style={{
          width: '100%',
          padding: '2px 10px',
          fontSize: 12,
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: tool === 'select' ? 'var(--accent)' : 'transparent',
          color: tool === 'select' ? '#fff' : 'var(--ink-2)',
          border: `1px solid ${tool === 'select' ? 'var(--accent)' : 'transparent'}`,
          borderRadius: 4,
          fontFamily: 'var(--font-ui)',
          cursor: 'pointer',
          transition: 'all 0.12s',
          whiteSpace: 'nowrap',
        }}
        onMouseEnter={e => { if (tool !== 'select') e.currentTarget.style.background = 'var(--bg-hover)' }}
        onMouseLeave={e => { if (tool !== 'select') e.currentTarget.style.background = 'transparent' }}
      >
        <SelectIcon active={tool === 'select'} />
        Select
      </button>

      <Divider />
      <GroupLabel>Types</GroupLabel>

      <button
        title="Add entity type (E)"
        onClick={() => store.setTool('addEntity')}
        style={{
          width: '100%',
          padding: '2px 10px',
          fontSize: 12,
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: tool === 'addEntity' ? 'var(--accent)' : 'transparent',
          color: tool === 'addEntity' ? '#fff' : 'var(--ink-2)',
          border: `1px solid ${tool === 'addEntity' ? 'var(--accent)' : 'transparent'}`,
          borderRadius: 4,
          fontFamily: 'var(--font-ui)',
          cursor: 'pointer',
          transition: 'all 0.12s',
          whiteSpace: 'nowrap',
        }}
        onMouseEnter={e => { if (tool !== 'addEntity') e.currentTarget.style.background = 'var(--bg-hover)' }}
        onMouseLeave={e => { if (tool !== 'addEntity') e.currentTarget.style.background = 'transparent' }}
      >
        <EntityTypeIcon active={tool === 'addEntity'} />
        Entity type
      </button>
      <button
        title="Add value type (V)"
        onClick={() => store.setTool('addValue')}
        style={{
          width: '100%',
          padding: '2px 10px',
          fontSize: 12,
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: tool === 'addValue' ? 'var(--accent)' : 'transparent',
          color: tool === 'addValue' ? '#fff' : 'var(--ink-2)',
          border: `1px solid ${tool === 'addValue' ? 'var(--accent)' : 'transparent'}`,
          borderRadius: 4,
          fontFamily: 'var(--font-ui)',
          cursor: 'pointer',
          transition: 'all 0.12s',
          whiteSpace: 'nowrap',
        }}
        onMouseEnter={e => { if (tool !== 'addValue') e.currentTarget.style.background = 'var(--bg-hover)' }}
        onMouseLeave={e => { if (tool !== 'addValue') e.currentTarget.style.background = 'transparent' }}
      >
        <ValueTypeIcon active={tool === 'addValue'} />
        Value type
      </button>
      <button
        title="Add fact type (F)"
        onClick={() => store.setTool('addFact2')}
        style={{
          width: '100%',
          padding: '2px 10px',
          fontSize: 12,
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: tool === 'addFact2' ? 'var(--accent)' : 'transparent',
          color: tool === 'addFact2' ? '#fff' : 'var(--ink-2)',
          border: `1px solid ${tool === 'addFact2' ? 'var(--accent)' : 'transparent'}`,
          borderRadius: 4,
          fontFamily: 'var(--font-ui)',
          cursor: 'pointer',
          transition: 'all 0.12s',
          whiteSpace: 'nowrap',
        }}
        onMouseEnter={e => { if (tool !== 'addFact2') e.currentTarget.style.background = 'var(--bg-hover)' }}
        onMouseLeave={e => { if (tool !== 'addFact2') e.currentTarget.style.background = 'transparent' }}
      >
        <FactTypeIcon active={tool === 'addFact2'} />
        Fact type
      </button>
      <AdvancedSection show={advanced} showDelay={200} hideDelay={0}>
        <button
          title="Add objectified fact type"
          onClick={() => store.setTool('addNestedFact')}
          style={{
            width: '100%',
            padding: '2px 10px',
            fontSize: 12,
            textAlign: 'left',
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            background: tool === 'addNestedFact' ? 'var(--accent)' : 'transparent',
            color: tool === 'addNestedFact' ? '#fff' : 'var(--ink-2)',
            border: `1px solid ${tool === 'addNestedFact' ? 'var(--accent)' : 'transparent'}`,
            borderRadius: 4,
            fontFamily: 'var(--font-ui)',
            cursor: 'pointer',
            transition: 'all 0.12s',
            whiteSpace: 'nowrap',
          }}
          onMouseEnter={e => { if (tool !== 'addNestedFact') e.currentTarget.style.background = 'var(--bg-hover)' }}
          onMouseLeave={e => { if (tool !== 'addNestedFact') e.currentTarget.style.background = 'transparent' }}
        >
          <NestedFactTypeIcon active={tool === 'addNestedFact'} />
          Objectified fact type
        </button>
      </AdvancedSection>
      <button
        title="Assign object type to role (A)"
        onClick={() => { store.clearSelection(); store.setTool('assignRole') }}
        style={{
          width: '100%',
          padding: '2px 10px',
          fontSize: 12,
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: tool === 'assignRole' ? 'var(--accent)' : 'transparent',
          color: tool === 'assignRole' ? '#fff' : 'var(--ink-2)',
          border: `1px solid ${tool === 'assignRole' ? 'var(--accent)' : 'transparent'}`,
          borderRadius: 4,
          fontFamily: 'var(--font-ui)',
          cursor: 'pointer',
          transition: 'all 0.12s',
          whiteSpace: 'nowrap',
        }}
        onMouseEnter={e => { if (tool !== 'assignRole') e.currentTarget.style.background = 'var(--bg-hover)' }}
        onMouseLeave={e => { if (tool !== 'assignRole') e.currentTarget.style.background = 'transparent' }}
      >
        <RoleIcon active={tool === 'assignRole'} />
        Role connector
      </button>
      <button
        title="Draw subtype link (U)"
        onClick={() => { store.clearSelection(); store.setTool('addSubtype') }}
        style={{
          width: '100%',
          padding: '2px 10px',
          fontSize: 12,
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: tool === 'addSubtype' ? 'var(--accent)' : 'transparent',
          color: tool === 'addSubtype' ? '#fff' : 'var(--ink-2)',
          border: `1px solid ${tool === 'addSubtype' ? 'var(--accent)' : 'transparent'}`,
          borderRadius: 4,
          fontFamily: 'var(--font-ui)',
          cursor: 'pointer',
          transition: 'all 0.12s',
          whiteSpace: 'nowrap',
        }}
        onMouseEnter={e => { if (tool !== 'addSubtype') e.currentTarget.style.background = 'var(--bg-hover)' }}
        onMouseLeave={e => { if (tool !== 'addSubtype') e.currentTarget.style.background = 'transparent' }}
      >
        <SubtypeIcon active={tool === 'addSubtype'} />
        Subtype link
      </button>

      <Divider />
      <GroupLabel>Internal constraints</GroupLabel>

      {BASIC_INTERNAL_CONSTRAINT_TYPES.map(ct => (
        <InternalConstraintBtn
          key={ct.key}
          ct={ct}
          active={tool === (ct.tool ?? `addConstraint:${ct.key}`)}
          onClick={() => store.setTool(ct.tool ?? `addConstraint:${ct.key}`)}
          shortcut={ct.shortcut}
        />
      ))}
      <AdvancedSection show={advanced} showDelay={100} hideDelay={100}>
        {ADVANCED_INTERNAL_CONSTRAINT_TYPES.map(ct => (
          <InternalConstraintBtn
            key={ct.key}
            ct={ct}
            active={tool === (ct.tool ?? `addConstraint:${ct.key}`)}
            onClick={() => store.setTool(ct.tool ?? `addConstraint:${ct.key}`)}
            shortcut={ct.shortcut}
          />
        ))}
      </AdvancedSection>

      <Divider />
      <GroupLabel>External constraints</GroupLabel>

      {BASIC_CONSTRAINT_TYPES.map(ct => (
        <ConstraintBtn
          key={ct.key}
          ct={ct}
          active={tool === `addConstraint:${ct.key}`}
          onClick={() => store.setTool(`addConstraint:${ct.key}`)}
        />
      ))}
      <AdvancedSection show={advanced} showDelay={0} hideDelay={200}>
        {ADVANCED_CONSTRAINT_TYPES.map(ct => (
          <ConstraintBtn
            key={ct.key}
            ct={ct}
            active={tool === `addConstraint:${ct.key}`}
            onClick={() => store.setTool(`addConstraint:${ct.key}`)}
          />
        ))}
      </AdvancedSection>
      <button
        title="Connect constraint to role / object type"
        onClick={() => { store.clearSelection(); store.setTool('connectConstraint') }}
        style={{
          width: '100%',
          padding: '2px 10px',
          fontSize: 12,
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          background: tool === 'connectConstraint' ? 'var(--accent)' : 'transparent',
          color: tool === 'connectConstraint' ? '#fff' : 'var(--ink-2)',
          border: `1px solid ${tool === 'connectConstraint' ? 'var(--accent)' : 'transparent'}`,
          borderRadius: 4,
          fontFamily: 'var(--font-ui)',
          cursor: 'pointer',
          transition: 'all 0.12s',
          whiteSpace: 'nowrap',
        }}
        onMouseEnter={e => { if (tool !== 'connectConstraint') e.currentTarget.style.background = 'var(--bg-hover)' }}
        onMouseLeave={e => { if (tool !== 'connectConstraint') e.currentTarget.style.background = 'transparent' }}
      >
        <ConstraintEdgeIcon active={tool === 'connectConstraint'} />
        Constraint connector
      </button>
      <Divider />
      <SectionLabel>Notes</SectionLabel>
      {[
        { key: 'addNote',          Icon: NoteIcon,          label: 'Note',           title: 'Add note (N)' },
        { key: 'addNoteConnector', Icon: NoteConnectorIcon, label: 'Note connector', title: 'Add note connector' },
      ].map(({ key, Icon, label, title }) => (
        <button key={key}
          title={title}
          onClick={() => store.setTool(key)}
          style={{
            width: '100%', padding: '2px 10px', fontSize: 12, textAlign: 'left',
            display: 'flex', alignItems: 'center', gap: 7,
            background: tool === key ? 'var(--accent)' : 'transparent',
            color: tool === key ? '#fff' : 'var(--ink-2)',
            border: `1px solid ${tool === key ? 'var(--accent)' : 'transparent'}`,
            borderRadius: 4, fontFamily: 'var(--font-ui)',
            cursor: 'pointer', transition: 'all 0.12s', whiteSpace: 'nowrap',
          }}
          onMouseEnter={e => { if (tool !== key) e.currentTarget.style.background = 'var(--bg-hover)' }}
          onMouseLeave={e => { if (tool !== key) e.currentTarget.style.background = 'transparent' }}
        >
          <Icon active={tool === key} />
          {label}
        </button>
      ))}
      <Divider />

      </>}
    </div>
  )
}
