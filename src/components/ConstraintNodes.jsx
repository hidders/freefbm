import React, { useCallback } from 'react'
import { useOrmStore, useOrmStoreIgnoring } from '../store/ormStore'
import { nearestSubtypeEnds } from '../utils/subtypeEnds'
import { useDiagramElements } from '../hooks/useDiagramElements'
import { roleCenter, nestedFactBounds, ROLE_H, displayRoleOrder, makeImplicitLinkFact } from './FactTypeNode'
import { rectBorderPoint } from '../diagram/rectBorder.js'
import { roleAnchor } from './RoleConnectors'

// An objectified fact type drawn as an object type: lines end at its box.
const isCollapsed = fact => !!(fact?.objectified && fact.displayAsObjectType)
import { entityBounds, formatValueRange } from './ObjectTypeNode'
import { EXTERNAL_CONSTRAINT_TYPES, RAKE_TOOTH, RAKE_STAGGER, RAKE_TOOTH_GAP } from '../constants.js'
import { isSelectionMode, isElementSelecting } from '../utils/cursorUtils'
import { groupStyle } from '../utils/groups.js'
import { isFormulaConstraint, formulaElements } from '../logic/formulaConstraint.js'
import { DIAGRAM_FONT, measureDiagramText } from '../diagram/diagramFont.js'
import { NORMA, px, pt } from '../diagram/normaGeometry.js'

// NORMA's sizes (src/diagram/normaGeometry.js): external constraints 0.16 in
// across, ring constraints 0.2133 in, pens 1.35 pt, connectors 1 pt
const CONSTRAINT_R = px(NORMA.ringConstraint.diameter) / 2          // ring constraint circle
const EXTERNAL_CONSTRAINT_R = px(NORMA.externalConstraint.diameter) / 2 // external constraint circle
const SHAPE_W = pt(NORMA.externalConstraint.penPt)   // pen of constraint shapes and glyphs
const CONN_W  = pt(NORMA.rolePlayerPenPt) // pen of constraint connectors
const GLYPH_SIZE = pt(7)

const FREQ_FONT_SIZE = pt(7)
const FREQ_PAD_X     = 6   // horizontal padding inside a formula pill, each side

function measureFreqText(text) {
  return measureDiagramText(text, FREQ_FONT_SIZE)
}


function formatFrequencyRange(frequency) {
  if (!frequency || frequency.length === 0) return null
  if (frequency.length === 1) {
    const s = frequency[0]
    if (s.type === 'lower' && (s.lower ?? '') !== '') return `\u2265${s.lower}`
    if (s.type === 'upper' && (s.upper ?? '') !== '') return `\u2264${s.upper}`
  }
  const full = formatValueRange(frequency)
  return full ? full.slice(1, -1) : null
}

// An external frequency constraint is a pill D high (FreeFBM's own shape,
// Jan's choice; NORMA draws a growing circle) as wide as its text plus half
// the text's height, as NORMA pads it, and never narrower than a circle.
export function freqStadiumW(label) {
  const minW = EXTERNAL_CONSTRAINT_R * 2   // never narrower than a circle
  if (!label) return minW
  return Math.max(minW, measureFreqText(label) + px(NORMA.lineHeight) / 2)
}

// The symbol inside an external constraint's circle (diameter D = 0.16 in,
// pen p = 1.35 pt), with NORMA's proportions:
//  equality: two lines from 0.3 D to 0.7 D, p above and below the centre;
//  inclusive-or: a dot 0.56 D across; exclusion: a cross whose ends are
//  (D + p)(1 − cos 45°)/2 in from the box; exclusive-or: both;
//  uniqueness: a line across, inset p/2 (two at ±0.7 p for a preferred one);
//  subset: a half circle 0.3 D across, shifted left by 0.1225 D and up by
//  0.7 p, with lines from its centre to the right, and a line 1.4 p below;
//  value comparison: dots 0.35 D across on the left and right edge, and the
//  operator drawn in a 1 pt pen inside the box inscribed at 60°.
function ExternalSymbol({ c, color }) {
  const D = EXTERNAL_CONSTRAINT_R * 2, p = SHAPE_W
  const L = c.x - D / 2, T = c.y - D / 2, R = c.x + D / 2, B = c.y + D / 2
  const ln = (x1, y1, x2, y2, k, w = p) => <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={w}/>
  const t = c.constraintType
  const parts = []
  if (t === 'equality') {
    parts.push(ln(L + 0.3 * D, c.y - p, R - 0.3 * D, c.y - p, 'a'), ln(L + 0.3 * D, c.y + p, R - 0.3 * D, c.y + p, 'b'))
  }
  if (t === 'exclusion' || t === 'exclusiveOr') {
    const o = (D + p) * (1 - Math.SQRT1_2) / 2
    parts.push(ln(L + o, T + o, R - o, B - o, 'x1'), ln(L + o, B - o, R - o, T + o, 'x2'))
  }
  if (t === 'inclusiveOr' || t === 'exclusiveOr') {
    parts.push(<circle key="dot" cx={c.x} cy={c.y} r={0.28 * D} fill={color}/>)
  }
  if (t === 'uniqueness') {
    if (c.isPreferredIdentifier) parts.push(ln(L + p / 2, c.y - 0.7 * p, R - p / 2, c.y - 0.7 * p, 'u1'), ln(L + p / 2, c.y + 0.7 * p, R - p / 2, c.y + 0.7 * p, 'u2'))
    else parts.push(ln(L + p / 2, c.y, R - p / 2, c.y, 'u'))
    if (c.outerJoin) parts.push(<circle key="oj" cx={c.x} cy={c.y} r={0.14 * D} fill="#ffffff" stroke={color} strokeWidth={p * 0.9}/>)
  }
  if (t === 'subset') {
    const s = 0.35 * D, dx = -0.35 * s, dy = -0.7 * p
    const al = L + s + dx, ar = R - s + dx, at = T + s + dy, ab = B - s + dy
    const r = (ab - at) / 2, acx = (al + ar) / 2
    const xr = R - s - dx
    parts.push(<path key="arc" d={`M ${acx} ${ab} A ${r} ${r} 0 0 1 ${acx} ${at}`} fill="none" stroke={color} strokeWidth={p}/>)
    parts.push(ln(acx, at, xr, at, 's1'), ln(acx, ab, xr, ab, 's2'), ln(al, ab + 2 * (0.7 * p), xr, ab + 2 * (0.7 * p), 's3'))
  }
  if (t === 'valueComparison') {
    const dr = 0.35 * D / 2
    parts.push(<circle key="dl" cx={L} cy={c.y} r={dr} fill={color}/>, <circle key="dr" cx={R} cy={c.y} r={dr} fill={color}/>)
    const op = c.operator ?? '='
    const w = 0.5 * D, h = Math.sin(Math.PI / 3) * D
    const bl = c.x - w / 2, br = c.x + w / 2, bt = c.y - h / 2
    const opw = pt(NORMA.rolePlayerPenPt)
    if (op === '=' || op === '≠') {
      const e = 1.5 * opw
      parts.push(ln(bl, c.y - e, br, c.y - e, 'e1', opw), ln(bl, c.y + e, br, c.y + e, 'e2', opw))
      if (op === '≠') parts.push(ln(bl + opw, c.y + h / 2 - opw * 1.25, br - opw, c.y - h / 2 + opw * 1.25, 'sl', opw))
    } else {
      const eq = op === '≤' || op === '≥' || op === '<=' || op === '>='
      const less = op === '<' || op === '≤' || op === '<='
      const open = less ? br : bl, closed = less ? bl + opw / 2 : br - opw / 2
      const sinA = Math.sin(Math.PI / (eq ? 7.5 : 6))
      const off = eq ? 0.8 * opw : 0
      const top = bt + h / 2 * (1 - sinA), bot = bt + h / 2 * (1 + sinA)
      parts.push(<polyline key="cmp" points={`${open},${top - off} ${closed},${c.y - off} ${open},${bot - off}`} fill="none" stroke={color} strokeWidth={opw}/>)
      if (eq) parts.push(ln(bl, bot + off, br, bot + off, 'ceq', opw))
    }
  }
  return <>{parts}</>
}

const CONSTRAINT_SYMBOL = {
  equality:   '=',
  subset:     '⊆',
  ring:       '↺',
  frequency:  'F',
}

// Ring symbols are drawn in units of RING_UNIT (their own size, as in the
// Inspector's list); on the canvas they are scaled up to the ring
// constraint's NORMA size (RING_SCALE) and drawn with NORMA's pen.
const RING_UNIT = 10
const RING_SCALE = 1.2 * CONSTRAINT_R / 14

// ── ORM2 ring constraint mini-symbols ─────────────────────────────────────────
// Each symbol is drawn centered at (cx, cy) within a ~19×19 bounding box.
// Arch symbols: feet at cy+4, apex at cy-4 (radius 8).
// Triangle symbols: same vertical span.
export function RingMiniSymbol({ type, cx, cy, color, scale = 1, strokeWidth = 1.4 }) {
  const sw  = strokeWidth
  const hw  = 8 * scale
  const bot = cy + 4 * scale
  const top = cy - 4 * scale

  // Semicircle arch: feet at (cx±hw, bot), apex at (cx, top)
  const archD = `M ${cx - hw},${bot} A ${hw},${hw} 0 0,1 ${cx + hw},${bot}`

  const a = 5 * scale, b = 3 * scale   // arrowhead length and half width
  // Filled arrowhead at right arch foot, pointing →
  const ArrR = () => <polygon
    points={`${cx+hw},${bot} ${cx+hw-a},${bot-b} ${cx+hw-a},${bot+b}`}
    fill={color}/>
  // Filled arrowhead at left arch foot, pointing ←
  const ArrL = () => <polygon
    points={`${cx-hw},${bot} ${cx-hw+a},${bot-b} ${cx-hw+a},${bot+b}`}
    fill={color}/>

  const Arch = () =>
    <path d={archD} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round"/>

  switch (type) {
    case 'irreflexive': {
      const cr = RING_UNIT * scale
      const dashLen = 2.5 * scale
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - cr} cy={cy} r={2.5 * scale} fill={color}/>
        <line x1={cx + cr - dashLen} y1={cy} x2={cx + cr + dashLen} y2={cy}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'reflexive': {
      const cr = RING_UNIT * scale
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - cr} cy={cy} r={2.5 * scale} fill={color}/>
      </g>
    }

    case 'purely-reflexive': {
      const cr = RING_UNIT * scale
      const halfLen = cr / 3
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - cr} cy={cy} r={2.5 * scale} fill={color}/>
        <line x1={cx} y1={cy - halfLen} x2={cx} y2={cy + halfLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'asymmetric': {
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const dashLen = 2.5 * scale
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill={color}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'symmetric': {
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill={color}/>
      </g>
    }

    case 'antisymmetric': {
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const dashLen = 2.5 * scale
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill="white" stroke={color} strokeWidth={sw}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'transitive': {
      const cr = RING_UNIT * scale
      const tx = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      return <g>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
      </g>
    }

    case 'intransitive': {
      const cr = RING_UNIT * scale
      const tx = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      const midY = cy + cr * 0.5
      const dashLen = 2.5 * scale
      return <g>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'strongly-intransitive': {
      const cr = RING_UNIT * scale
      const tx = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      const midY = cy + cr * 0.5
      const dashLen = 2.5 * scale
      const rmx = (tx[0] + tx[2]) / 2
      const rmy = (ty[0] + ty[2]) / 2
      return <g>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <circle cx={rmx} cy={rmy} r={2.5 * scale} fill={color}/>
      </g>
    }

    case 'acyclic': {
      const cr = RING_UNIT * scale
      const tx = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      const dashLen = 2.5 * scale
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
        <line x1={cx} y1={cy + cr - dashLen} x2={cx} y2={cy + cr + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'acyclic+intransitive': {
      // Acyclic circle + Intransitive triangle inscribed in the same circle, sharing the three dots
      const cr = RING_UNIT * scale
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      const midY = cy + cr * 0.5
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <line x1={cx} y1={cy + cr - dashLen} x2={cx} y2={cy + cr + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'acyclic+strongly-intransitive': {
      // Acyclic circle + Strongly Intransitive triangle inscribed in the same circle, sharing the three dots
      const cr = RING_UNIT * scale
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      const midY = cy + cr * 0.5
      const rmx = (tx[0] + tx[2]) / 2
      const rmy = (ty[0] + ty[2]) / 2
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <circle cx={rmx} cy={rmy} r={2.5 * scale} fill={color}/>
        <line x1={cx} y1={cy + cr - dashLen} x2={cx} y2={cy + cr + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'acyclic+transitive': {
      // Acyclic circle + Transitive triangle inscribed in the same circle, sharing the three dots
      const cr = RING_UNIT * scale
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
        <line x1={cx} y1={cy + cr - dashLen} x2={cx} y2={cy + cr + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'transitive+strongly-intransitive': {
      // Strongly Intransitive triangle (outer, slightly enlarged) + smaller Transitive triangle centred inside
      const cr = RING_UNIT * scale * 1.5
      const ri = RING_UNIT * scale / 2
      const dashLen = 2.5 * scale
      const tx  = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty  = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      const tx2 = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty2 = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      const midY = cy + cr * 0.5
      const rmx = (tx[0] + tx[2]) / 2
      const rmy = (ty[0] + ty[2]) / 2
      return <g>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <circle cx={rmx} cy={rmy} r={2.5 * scale} fill={color}/>
        <polygon points={tx2.map((x, i) => `${x},${ty2[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx2.map((x, i) => <circle key={`i${i}`} cx={x} cy={ty2[i]} r={1.7 * scale} fill={color}/>)}
      </g>
    }

    case 'transitive+intransitive': {
      // Intransitive triangle (outer, slightly enlarged) + smaller Transitive triangle centred inside
      const cr = RING_UNIT * scale * 1.35
      const ri = RING_UNIT * scale / 2
      const dashLen = 2.5 * scale
      const tx  = [cx,              cx - cr * 0.866, cx + cr * 0.866]
      const ty  = [cy - cr,         cy + cr * 0.5,   cy + cr * 0.5  ]
      const tx2 = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty2 = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      const midY = cy + cr * 0.5
      return <g>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={2.5 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <polygon points={tx2.map((x, i) => `${x},${ty2[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx2.map((x, i) => <circle key={`i${i}`} cx={x} cy={ty2[i]} r={1.7 * scale} fill={color}/>)}
      </g>
    }

    case 'antisymmetric+intransitive': {
      // Antisymmetric ellipse (outer) + smaller Intransitive triangle centred inside
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      const midY = cy + ri * 0.5
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill="white" stroke={color} strokeWidth={sw}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'antisymmetric+transitive': {
      // Antisymmetric ellipse (outer) + smaller Transitive triangle centred inside
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill="white" stroke={color} strokeWidth={sw}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
      </g>
    }

    case 'symmetric+transitive': {
      // Symmetric ellipse (outer) + smaller Transitive triangle centred inside
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const tx = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill={color}/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
      </g>
    }

    case 'symmetric+intransitive': {
      // Symmetric ellipse (outer) + smaller Intransitive triangle centred inside
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      const midY = cy + ri * 0.5
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill={color}/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'symmetric+antisymmetric': {
      // Antisymmetric ellipse (outer) + smaller Symmetric ellipse centred inside
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ry_i = RING_UNIT * scale / 2
      const rx_i = ry_i * 1.2
      const dashLen = 2.5 * scale
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill="white" stroke={color} strokeWidth={sw}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <ellipse cx={cx} cy={cy} rx={rx_i} ry={ry_i} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx_i} cy={cy} r={1.7 * scale} fill={color}/>
        <circle cx={cx + rx_i} cy={cy} r={1.7 * scale} fill={color}/>
      </g>
    }

    case 'asymmetric+intransitive': {
      // Asymmetric ellipse (outer) + smaller Intransitive triangle centred inside
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      const midY = cy + ri * 0.5
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill={color}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
        <line x1={cx} y1={midY - dashLen} x2={cx} y2={midY + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'asymmetric+transitive': {
      // Asymmetric ellipse (outer) + smaller Transitive triangle centred inside
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill={color}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
      </g>
    }

    case 'reflexive+transitive': {
      // Reflexive circle (outer) + smaller Transitive triangle centred inside
      const cr = RING_UNIT * scale
      const ri = cr / 2
      const tx = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - cr} cy={cy} r={2.5 * scale} fill={color}/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
      </g>
    }

    case 'irreflexive+transitive': {
      // Irreflexive circle (outer) + smaller Transitive triangle centred inside
      const cr = RING_UNIT * scale
      const ri = cr / 2
      const dashLen = 2.5 * scale
      const tx = [cx,              cx - ri * 0.866, cx + ri * 0.866]
      const ty = [cy - ri,         cy + ri * 0.5,   cy + ri * 0.5  ]
      return <g>
        <circle cx={cx} cy={cy} r={cr} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - cr} cy={cy} r={2.5 * scale} fill={color}/>
        <line x1={cx + cr - dashLen} y1={cy} x2={cx + cr + dashLen} y2={cy}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
      </g>
    }

    case 'antisymmetric+irreflexive': {
      // Antisymmetric ellipse (outer) + smaller Irreflexive circle nested inside,
      // sharing the left dot. Open right dot and bottom dash from Antisymmetric.
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const icx = cx - rx + ri
      const dashLen = 2.5 * scale
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={icx} cy={cy} r={ri} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill="white" stroke={color} strokeWidth={sw}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <line x1={icx + ri - dashLen} y1={cy} x2={icx + ri + dashLen} y2={cy}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'reflexive+antisymmetric+transitive': {
      // Larger Antisymmetric ellipse + inner Reflexive circle (left) + Transitive triangle (right)
      const ry  = RING_UNIT * scale * 1.2
      const rx  = RING_UNIT * scale * 1.44
      const ri  = RING_UNIT * scale / 2
      const icx = cx - rx + ri
      const r_tri = RING_UNIT * scale * 0.5
      const tcx   = cx + RING_UNIT * scale * 0.35
      const dashLen = 2.5 * scale
      const tx = [tcx,          tcx - r_tri * 0.866, tcx + r_tri * 0.866]
      const ty = [cy - r_tri,   cy + r_tri * 0.5,    cy + r_tri * 0.5   ]
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={icx} cy={cy} r={ri} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill="white" stroke={color} strokeWidth={sw}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
        <polygon points={tx.map((x, i) => `${x},${ty[i]}`).join(' ')}
          fill="none" stroke={color} strokeWidth={sw}
          strokeLinejoin="round" strokeLinecap="round"/>
        {tx.map((x, i) => <circle key={i} cx={x} cy={ty[i]} r={1.7 * scale} fill={color}/>)}
      </g>
    }

    case 'reflexive+antisymmetric': {
      // Antisymmetric ellipse (outer) + smaller Reflexive circle nested inside,
      // sharing the left dot. Open right dot and bottom dash from Antisymmetric.
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const icx = cx - rx + ri
      const dashLen = 2.5 * scale
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={icx} cy={cy} r={ri} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill="white" stroke={color} strokeWidth={sw}/>
        <line x1={cx} y1={cy + ry - dashLen} x2={cx} y2={cy + ry + dashLen}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    case 'reflexive+symmetric': {
      // Symmetric ellipse (outer) + smaller Reflexive circle nested inside,
      // sharing the left dot position. No dash (Reflexive has none).
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const icx = cx - rx + ri
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={icx} cy={cy} r={ri} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill={color}/>
      </g>
    }

    case 'symmetric+irreflexive': {
      const ry = RING_UNIT * scale
      const rx = RING_UNIT * scale * 1.2
      const ri = RING_UNIT * scale / 2
      const icx = cx - rx + ri
      const dashLen = 2.5 * scale
      return <g>
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={icx} cy={cy} r={ri} fill="none" stroke={color} strokeWidth={sw}/>
        <circle cx={cx - rx} cy={cy} r={2.5 * scale} fill={color}/>
        <circle cx={cx + rx} cy={cy} r={2.5 * scale} fill={color}/>
        <line x1={icx + ri - dashLen} y1={cy} x2={icx + ri + dashLen} y2={cy}
          stroke={color} strokeWidth={sw} strokeLinecap="round"/>
      </g>
    }

    default:
      return null
  }
}

const CONSTRAINT_COLOR = {
  exclusion:        'var(--col-constraint)',
  inclusiveOr:      'var(--col-constraint)',
  exclusiveOr:      'var(--col-constraint)',
  uniqueness:       'var(--col-constraint)',
  equality:         'var(--col-excl)',
  subset:           'var(--col-excl)',
  ring:             'var(--col-ring)',
  frequency:        'var(--col-freq)',
  valueComparison:  'var(--col-constraint)',
  formula:          'var(--col-constraint)',
}

const HIGHLIGHT_ARC_COLOR = '#e67e22'   // orange — used when table row/col/cell is pressed

// `ot` may also be an objectified fact (nested entity), e.g. the owner of a collapsed ref mode.
export function borderPoint(ot, tx, ty) {
  return rectBorderPoint(ot.kind === 'fact' ? nestedFactBounds(ot) : entityBounds(ot), tx, ty)
}

// Most selected constraints drawn with the selection glow (see ConstraintNodes).
const GLOW_LIMIT = 40

export default function ConstraintNodes({ onDragStart, mousePos, onContextMenu, noteSubjectIds }) {
  const store = useOrmStoreIgnoring('pan', 'zoom')
  const { objectTypes, facts, constraints: visibleConstraints, subtypes, collapsedRefFacts, collapsedRefFactOccs } = useDiagramElements()
  // factMap: schema ID → first (oldest) occurrence, so adding a second occurrence of a fact
  // doesn't move existing constraint connectors that have no explicit roleOccurrenceRefs.
  const factMap = {}
  for (const f of facts) { if (!(f.id in factMap)) factMap[f.id] = f }
  // Add synthetic implied link facts so constraint connectors can resolve them
  facts.filter(f => f.objectified).forEach(f => {
    (f.implicitLinks || []).forEach(il => {
      if (store.isImplicitLinkShown(f.id, il.roleIndex)) {
        const synth = makeImplicitLinkFact(f, il)
        factMap[synth.id] = synth
      }
    })
  })
  // occFactMap: occurrence ID → specific fact entry (used when roleOccurrenceRefs is set)
  const occFactMap = {}
  facts.forEach(f => { if (f.occurrenceId) occFactMap[f.occurrenceId] = f })
  const subtypeMap = Object.fromEntries(subtypes.map(st => [st.id, st]))
  const otMap      = Object.fromEntries(objectTypes.map(o => [o.id, o]))
  const nestedMap  = Object.fromEntries(facts.filter(f => f.objectified).map(f => [f.id, f]))

  // Entity drawn in place of a role of a collapsed ref-mode fact, or null. A role reference
  // pinned to a hidden fact occurrence follows that occurrence's owning entity.
  function collapsedOwner(c, si, mi, member) {
    if (member?.kind !== 'role') return null
    const refs = c.roleOccurrenceRefs
    const occId = refs && !Array.isArray(refs) ? refs[`${si}:${mi}`] : null
    return (occId && collapsedRefFactOccs[occId]?.owner) || collapsedRefFacts[member.factId]?.owner || null
  }

  // Build a per-constraint fact map that respects roleOccurrenceRefs for occurrence-aware rendering.
  function buildLocalFactMap(c) {
    const refs = c.roleOccurrenceRefs
    if (!refs || Array.isArray(refs) || !c.sequences) return factMap
    const override = { ...factMap }
    for (const [key, occId] of Object.entries(refs)) {
      if (key === 'targetOt') continue
      const [si, mi] = key.split(':').map(Number)
      const member = c.sequences[si]?.[mi]
      if (!member || member.kind !== 'role') continue
      const factOcc = occFactMap[occId]
      if (factOcc) override[member.factId] = factOcc
    }
    return override
  }


  // Returns true when every member across all groups resolves to the same object type,
  // meaning the target object type connector would be redundant.
  function allSequenceMembersSameOt(c) {
    const members = (c.sequences || []).flat()
    if (members.length === 0) return false
    const getId = m => {
      if (m.kind === 'role')    return factMap[m.factId]?.roles[m.roleIndex]?.objectTypeId ?? null
      if (m.kind === 'subtype') return subtypeMap[m.subtypeId]?.superId ?? null
      return null
    }
    const ids = members.map(getId)
    if (ids.some(id => !id)) return false
    return ids.every(id => id === ids[0])
  }

  // If two consecutive roles in the same fact, returns the point on the shared edge
  // (top/bottom for horizontal facts, left/right for vertical) closest to (cx, cy); else null.
  function consecutiveRoleMidpoint(factId0, ri0, factId1, ri1, cx, cy, fMap = factMap) {
    if (factId0 !== factId1) return null
    const fact = fMap[factId0]
    if (!fact) return null
    const dro = displayRoleOrder(fact)
    const pos0 = dro.indexOf(ri0)
    const pos1 = dro.indexOf(ri1)
    // drawn as an object type: the box border, as for a single role
    if (isCollapsed(fact)) return roleAnchor(fact, ri0, cx, cy)
    if (Math.abs(pos0 - pos1) !== 1) return null
    const rc0 = roleCenter(fact, ri0)
    const rc1 = roleCenter(fact, ri1)
    const midX = (rc0.x + rc1.x) / 2
    const midY = (rc0.y + rc1.y) / 2
    if (fact.orientation === 'vertical') {
      // Shared horizontal edge — pick left or right endpoint
      const lx = fact.x - ROLE_H / 2, rx = fact.x + ROLE_H / 2
      return (lx - cx) ** 2 < (rx - cx) ** 2
        ? { x: lx, y: midY }
        : { x: rx, y: midY }
    } else {
      // Shared vertical edge — pick top or bottom endpoint
      const ty = fact.y - ROLE_H / 2, by = fact.y + ROLE_H / 2
      return (ty - cy) ** 2 < (by - cy) ** 2
        ? { x: midX, y: ty }
        : { x: midX, y: by }
    }
  }

  // Returns a string key identifying which fact+side a rake would land on, or null if
  // the sequence doesn't qualify for a rake. Used to group same-side rakes for staggering.
  // roleSeq: [{factId, roleIndex}]
  function rakeKeyFor(roleSeq, cx, cy, fMap = factMap) {
    if (!roleSeq || roleSeq.length < 2) return null
    const factId = roleSeq[0]?.factId
    if (!roleSeq.every(m => m.factId === factId)) return null
    const fact = fMap[factId]
    if (!fact) return null
    if (isCollapsed(fact)) return null
    if (roleSeq.length === 2) {
      const dro = displayRoleOrder(fact)
      const p0 = dro.indexOf(roleSeq[0].roleIndex)
      const p1 = dro.indexOf(roleSeq[1].roleIndex)
      if (Math.abs(p0 - p1) === 1) return null
    }
    if (fact.orientation === 'vertical') {
      const lx = fact.x - ROLE_H / 2, rx = fact.x + ROLE_H / 2
      return `${factId}:${(lx - cx) ** 2 < (rx - cx) ** 2 ? 'L' : 'R'}`
    }
    const ty = fact.y - ROLE_H / 2, by = fact.y + ROLE_H / 2
    return `${factId}:${(ty - cy) ** 2 < (by - cy) ** 2 ? 'T' : 'B'}`
  }

  // Returns rake geometry when all roleSeq members target the same fact and it isn't a
  // simple adjacent pair (which is handled by consecutiveRoleMidpoint).
  // roleSeq: [{factId, roleIndex}]  →  {spineStart, spineEnd, anchor, teeth} or null
  // stagger: 0-based index within same-side rakes — each level pushes the spine further out.
  // When the spine side has uniqueness bars the rakes sit between the role boxes and the bars.
  function rakeForRoleSeq(roleSeq, cx, cy, stagger = 0, fMap = factMap) {
    if (roleSeq.length < 2) return null
    const factId = roleSeq[0].factId
    if (!roleSeq.every(m => m.factId === factId)) return null
    const fact = fMap[factId]
    if (!fact) return null
    if (isCollapsed(fact)) return null
    // Skip the simple adjacent-pair case — consecutiveRoleMidpoint handles it
    if (roleSeq.length === 2) {
      const dro = displayRoleOrder(fact)
      const pos0 = dro.indexOf(roleSeq[0].roleIndex)
      const pos1 = dro.indexOf(roleSeq[1].roleIndex)
      if (Math.abs(pos0 - pos1) === 1) return null
    }

    const barsBelow  = !!fact.uniquenessBelow
    const roleCenters = roleSeq.map(m => roleCenter(fact, m.roleIndex))

    if (fact.orientation === 'vertical') {
      // Spine is a vertical bar to the left or right of the fact.
      // barsBelow=true → bars on LEFT;  barsBelow=false → bars on RIGHT
      const leftEdge  = fact.x - ROLE_H / 2
      const rightEdge = fact.x + ROLE_H / 2
      const useLeft   = (leftEdge - cx) ** 2 < (rightEdge - cx) ** 2
      const edgeX     = useLeft ? leftEdge : rightEdge
      let spineX
      if (useLeft) {
        spineX  = leftEdge  - RAKE_TOOTH
        spineX -= stagger * RAKE_STAGGER
      } else {
        spineX  = rightEdge + RAKE_TOOTH
        spineX += stagger * RAKE_STAGGER
      }
      const minY = Math.min(...roleCenters.map(rc => rc.y))
      const maxY = Math.max(...roleCenters.map(rc => rc.y))
      // Tooth endpoint: stagger 0 reaches the role-box edge; higher stagger stops just
      // short of the adjacent inner spine so teeth don't visually merge when roles overlap.
      const toX = stagger === 0
        ? edgeX
        : useLeft
          ? spineX + RAKE_STAGGER - RAKE_TOOTH_GAP   // rightward, stopping just before inner spine
          : spineX - RAKE_STAGGER + RAKE_TOOTH_GAP   // leftward, stopping just before inner spine
      return {
        spineStart: { x: spineX, y: minY },
        spineEnd:   { x: spineX, y: maxY },
        anchor:     { x: spineX, y: (minY + maxY) / 2 },
        teeth: roleCenters.map(rc => ({ from: { x: spineX, y: rc.y }, to: { x: toX, y: rc.y } })),
      }
    } else {
      // Spine is a horizontal bar above or below the fact.
      // barsBelow=false → bars ABOVE;  barsBelow=true → bars BELOW
      const topEdge    = fact.y - ROLE_H / 2
      const bottomEdge = fact.y + ROLE_H / 2
      const useTop     = (topEdge - cy) ** 2 < (bottomEdge - cy) ** 2
      const edgeY      = useTop ? topEdge : bottomEdge
      let spineY
      if (useTop) {
        spineY  = topEdge    - RAKE_TOOTH
        spineY -= stagger * RAKE_STAGGER
      } else {
        spineY  = bottomEdge + RAKE_TOOTH
        spineY += stagger * RAKE_STAGGER
      }
      const minX = Math.min(...roleCenters.map(rc => rc.x))
      const maxX = Math.max(...roleCenters.map(rc => rc.x))
      // Tooth endpoint: stagger 0 reaches the role-box edge; higher stagger stops just
      // short of the adjacent inner spine so teeth don't visually merge when roles overlap.
      const toY = stagger === 0
        ? edgeY
        : useTop
          ? spineY + RAKE_STAGGER - RAKE_TOOTH_GAP   // downward, stopping just before inner spine
          : spineY - RAKE_STAGGER + RAKE_TOOTH_GAP   // upward, stopping just before inner spine
      return {
        spineStart: { x: minX, y: spineY },
        spineEnd:   { x: maxX, y: spineY },
        anchor:     { x: (minX + maxX) / 2, y: spineY },
        teeth: roleCenters.map(rc => ({ from: { x: rc.x, y: spineY }, to: { x: rc.x, y: toY } })),
      }
    }
  }

  // Geometry helper: line from constraint centre to a member (role or subtype midpoint)
  function memberArcLine(member, key, cx, cy, r0, color, selected, markerEnd, fMap = factMap, refOwner = null) {
    const sw = selected ? CONN_W + 1 : CONN_W
    const op = selected ? 1   : 0.75
    if (member.kind === 'role') {
      const fact = fMap[member.factId]
      const owner = fact ? null : (refOwner ?? collapsedRefFacts[member.factId]?.owner)
      if (!fact && !owner) return null
      const anchor = fact ? roleAnchor(fact, member.roleIndex, cx, cy) : borderPoint(owner, cx, cy)
      const dx = anchor.x - cx, dy = anchor.y - cy
      const len = Math.sqrt(dx * dx + dy * dy) || 1
      return (
        <line key={key}
          x1={cx + dx / len * r0} y1={cy + dy / len * r0}
          x2={anchor.x} y2={anchor.y}
          stroke={color} strokeWidth={sw} strokeDasharray="4 2" opacity={op}
          markerEnd={markerEnd}/>
      )
    } else {
      const ends = nearestSubtypeEnds(member.subtypeId, cx, cy, subtypes, objectTypes)
      if (!ends) return null
      const { subOt, supOt } = ends
      const from = borderPoint(subOt, supOt.x, supOt.y)
      const to   = borderPoint(supOt, subOt.x, subOt.y)
      const midX = (from.x + to.x) / 2, midY = (from.y + to.y) / 2
      const dx = midX - cx, dy = midY - cy
      const len = Math.sqrt(dx * dx + dy * dy) || 1
      return (
        <line key={key}
          x1={cx + dx / len * r0} y1={cy + dy / len * r0}
          x2={midX} y2={midY}
          stroke={color} strokeWidth={sw} strokeDasharray="4 2" opacity={op}
          markerEnd={markerEnd}/>
      )
    }
  }

  // Pre-compute stagger indices so that multiple rakes on the same fact+side are
  // drawn at slightly different heights rather than directly on top of each other.
  const rakeGroups = new Map()  // 'factId:side' → [{cId, gi}]
  visibleConstraints.forEach(c => {
    const isExt = EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType)
    ;(isExt ? (c.sequences || []) : (c.roleSequences || [])).forEach((seq, gi) => {
      const roleSeq = isExt
        ? (seq.every(m => m.kind === 'role') ? seq.map(m => ({ factId: m.factId, roleIndex: m.roleIndex })) : null)
        : seq
      const key = rakeKeyFor(roleSeq, c.x, c.y)
      if (!key) return
      if (!rakeGroups.has(key)) rakeGroups.set(key, [])
      rakeGroups.get(key).push({ cId: c.id, gi })
    })
  })
  const getRakeStagger = (roleSeq, cx, cy, cId, gi) => {
    const key = rakeKeyFor(roleSeq, cx, cy)
    if (!key) return 0
    const group = rakeGroups.get(key) ?? []
    const idx = group.findIndex(e => e.cId === cId && e.gi === gi)
    return idx < 0 ? 0 : idx
  }

  const isConnectTool      = store.tool === 'connectConstraint'

  // The selection glow is an SVG filter over the constraint with its
  // connectors, whose region grows with them: hundreds at once (Add all ready
  // on Pizza, ⌘A) made the window stop drawing parts of itself. Past
  // GLOW_LIMIT selected constraints each gets a plain ring instead.
  const selectedCount = store.multiSelectedOccurrenceIds.length
    ? visibleConstraints.filter(c => store.multiSelectedOccurrenceIds.includes(c.constraintOccurrenceId)).length
    : (() => { const ids = new Set(store.multiSelectedIds); return visibleConstraints.filter(c => ids.has(c.id)).length })()
  const glowSelected = selectedCount <= GLOW_LIMIT

  return (
    <g>
      {visibleConstraints.map(c => {
        const isSelected = c.constraintOccurrenceId
          ? ((store.selectedOccurrenceId !== null
               ? store.selectedOccurrenceId === c.constraintOccurrenceId
               : store.selectedId === c.id)
             ||
             (store.multiSelectedOccurrenceIds.length > 0
               ? store.multiSelectedOccurrenceIds.includes(c.constraintOccurrenceId)
               : store.multiSelectedIds.includes(c.id)))
          : (store.selectedId === c.id || store.multiSelectedIds.includes(c.id))
        const cgs = groupStyle(store.groups, c.id)
        const color = (c.deontic ? cgs?.deontic : cgs?.constraint) ?? cgs?.outline
          ?? (c.deontic ? 'var(--col-deontic)' : CONSTRAINT_COLOR[c.constraintType] || 'var(--ink-3)')
        if (isFormulaConstraint(c)) return (
          <FormulaBadge key={c.constraintOccurrenceId ?? c.id} c={c} color={color} isSelected={isSelected} glow={glowSelected}
            factMap={factMap} otMap={otMap} store={store} onDragStart={onDragStart} onContextMenu={onContextMenu}
            dim={noteSubjectIds != null && !noteSubjectIds.has(c.id)} />
        )
        const symbol = CONSTRAINT_SYMBOL[c.constraintType] || '?'

        // Draw arcs from constraint node — unified groups for subtype-like, roleGroups for others
        const r0 = (EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType) && c.constraintType !== 'ring') ? EXTERNAL_CONSTRAINT_R : CONSTRAINT_R

        const h = store.constraintHighlight
        const isArcHighlighted = (gi, pi) => {
          if (!h || h.constraintId !== c.id) return false
          const gMatch = h.sequenceIndex == null || h.sequenceIndex === gi
          const pMatch = h.positionIndex == null || h.positionIndex === pi
          return gMatch && pMatch
        }

        const localFactMap = buildLocalFactMap(c)
        const arcs = EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType)
          ? (c.sequences || []).flatMap((seq, gi) => {
              const markerEnd = c.constraintType === 'subset' && gi === 1 ? (c.deontic ? 'url(#arrowSubsetSolidDeontic)' : 'url(#arrowSubsetSolid)') : undefined
              // Rake: all-role sequence targeting same fact, ≥3 members or non-adjacent pair
              const allRole  = seq.every(m => m.kind === 'role')
              const roleRefs = allRole ? seq.map(m => ({ factId: m.factId, roleIndex: m.roleIndex })) : null
              const rake     = roleRefs && rakeForRoleSeq(roleRefs, c.x, c.y, getRakeStagger(roleRefs, c.x, c.y, c.id, gi), localFactMap)
              if (rake) {
                // Per-tooth highlighting: connector lit if any tooth lit;
                // spine drawn at base style with an orange overlay from the anchor
                // to the range of lit tooth attachment points.
                const litTeeth = rake.teeth.map((_, ti) => isArcHighlighted(gi, ti))
                const anyLit   = litTeeth.some(Boolean)
                const connSw   = anyLit ? CONN_W + 1 : CONN_W, connOp = anyLit ? 1 : 0.75
                const dx = rake.anchor.x - c.x, dy = rake.anchor.y - c.y
                const len = Math.sqrt(dx * dx + dy * dy) || 1

                // Highlighted spine segment: anchor → union of lit teeth positions
                const isHSpine = rake.spineStart.y === rake.spineEnd.y
                const litSpine = (() => {
                  const litPos = rake.teeth
                    .map((t, ti) => litTeeth[ti] ? (isHSpine ? t.from.x : t.from.y) : null)
                    .filter(p => p !== null)
                  if (!litPos.length) return null
                  const anchor  = isHSpine ? rake.anchor.x : rake.anchor.y
                  const lo = Math.min(anchor, ...litPos), hi = Math.max(anchor, ...litPos)
                  return isHSpine
                    ? { x1: lo, y1: rake.anchor.y, x2: hi, y2: rake.anchor.y }
                    : { x1: rake.anchor.x, y1: lo, x2: rake.anchor.x, y2: hi }
                })()

                return [
                  <line key={`${c.id}-g${gi}-rake-conn`}
                    x1={c.x + dx / len * r0} y1={c.y + dy / len * r0}
                    x2={rake.anchor.x} y2={rake.anchor.y}
                    stroke={anyLit ? HIGHLIGHT_ARC_COLOR : color}
                    strokeWidth={connSw} strokeDasharray="4 2" opacity={connOp}
                    markerEnd={markerEnd}/>,
                  <line key={`${c.id}-g${gi}-rake-spine`}
                    x1={rake.spineStart.x} y1={rake.spineStart.y}
                    x2={rake.spineEnd.x} y2={rake.spineEnd.y}
                    stroke={color} strokeWidth={CONN_W} opacity={0.75}/>,
                  ...(litSpine ? [
                    <line key={`${c.id}-g${gi}-rake-spine-lit`}
                      x1={litSpine.x1} y1={litSpine.y1}
                      x2={litSpine.x2} y2={litSpine.y2}
                      stroke={HIGHLIGHT_ARC_COLOR} strokeWidth={2.2} opacity={1}/>
                  ] : []),
                  ...rake.teeth.map((t, ti) => {
                    const litT = litTeeth[ti]
                    return (
                      <line key={`${c.id}-g${gi}-rake-t${ti}`}
                        x1={t.from.x} y1={t.from.y}
                        x2={t.to.x} y2={t.to.y}
                        stroke={litT ? HIGHLIGHT_ARC_COLOR : color}
                        strokeWidth={litT ? CONN_W + 1 : CONN_W}
                        opacity={litT ? 1 : 0.75}/>
                    )
                  }),
                ]
              }
              // Two consecutive roles in the same fact → single arc to the midpoint
              if (seq.length === 2 && seq[0].kind === 'role' && seq[1].kind === 'role') {
                const mid = consecutiveRoleMidpoint(seq[0].factId, seq[0].roleIndex, seq[1].factId, seq[1].roleIndex, c.x, c.y, localFactMap)
                if (mid) {
                  const lit = isArcHighlighted(gi, 0) || isArcHighlighted(gi, 1)
                  const sw = lit ? CONN_W + 1 : CONN_W, op = lit ? 1 : 0.75
                  const dx = mid.x - c.x, dy = mid.y - c.y
                  const len = Math.sqrt(dx * dx + dy * dy) || 1
                  return [<line key={`${c.id}-g${gi}-mid`}
                    x1={c.x + dx / len * r0} y1={c.y + dy / len * r0}
                    x2={mid.x} y2={mid.y}
                    stroke={lit ? HIGHLIGHT_ARC_COLOR : color}
                    strokeWidth={sw} strokeDasharray="4 2" opacity={op}
                    markerEnd={markerEnd}/>]
                }
              }
              return seq.map((member, mi) => {
                const lit = isArcHighlighted(gi, mi)
                return memberArcLine(member, `${c.id}-g${gi}-m${mi}`, c.x, c.y, r0,
                  lit ? HIGHLIGHT_ARC_COLOR : color, lit, markerEnd, localFactMap, collapsedOwner(c, gi, mi, member))
              }).filter(Boolean)
            })
          : (c.roleSequences || []).flatMap((seq, gi) => {
              const dashArray = gi === 1 ? '4 2' : 'none'
              const markerEnd = c.constraintType === 'subset' && gi === 0 ? 'url(#arrowSubset)' : undefined
              // Rake: all roles in same fact, ≥3 members or non-adjacent pair
              const rake = rakeForRoleSeq(seq, c.x, c.y, getRakeStagger(seq, c.x, c.y, c.id, gi), localFactMap)
              if (rake) {
                const dx = rake.anchor.x - c.x, dy = rake.anchor.y - c.y
                const len = Math.sqrt(dx * dx + dy * dy) || 1
                return [
                  <line key={`${c.id}-g${gi}-rake-conn`}
                    x1={c.x + dx / len * r0} y1={c.y + dy / len * r0}
                    x2={rake.anchor.x} y2={rake.anchor.y}
                    stroke={color} strokeWidth={CONN_W} strokeDasharray={dashArray} opacity={0.75}
                    markerEnd={markerEnd}/>,
                  <line key={`${c.id}-g${gi}-rake-spine`}
                    x1={rake.spineStart.x} y1={rake.spineStart.y}
                    x2={rake.spineEnd.x} y2={rake.spineEnd.y}
                    stroke={color} strokeWidth={CONN_W} opacity={0.75}/>,
                  ...rake.teeth.map((t, ti) => (
                    <line key={`${c.id}-g${gi}-rake-t${ti}`}
                      x1={t.from.x} y1={t.from.y}
                      x2={t.to.x} y2={t.to.y}
                      stroke={color} strokeWidth={CONN_W} opacity={0.75}/>
                  )),
                ]
              }
              // Two consecutive roles in the same fact → single arc to the midpoint
              if (seq.length === 2) {
                const mid = consecutiveRoleMidpoint(seq[0].factId, seq[0].roleIndex, seq[1].factId, seq[1].roleIndex, c.x, c.y, localFactMap)
                if (mid) {
                  const dx = mid.x - c.x, dy = mid.y - c.y
                  const len = Math.sqrt(dx * dx + dy * dy) || 1
                  return [<line key={`${c.id}-g${gi}-mid`}
                    x1={c.x + dx / len * r0} y1={c.y + dy / len * r0}
                    x2={mid.x} y2={mid.y}
                    stroke={color} strokeWidth={CONN_W}
                    strokeDasharray={dashArray} opacity={0.75}
                    markerEnd={markerEnd}/>]
                }
              }
              return seq.map((ref, ri) => {
                const fact = localFactMap[ref.factId]
                const owner = fact ? null : collapsedRefFacts[ref.factId]?.owner
                if (!fact && !owner) return null
                const rc = fact ? (isCollapsed(fact) ? roleAnchor(fact, ref.roleIndex, c.x, c.y) : roleCenter(fact, ref.roleIndex)) : borderPoint(owner, c.x, c.y)
                const dx = rc.x - c.x, dy = rc.y - c.y
                const len = Math.sqrt(dx * dx + dy * dy) || 1
                const key = `${c.id}-g${gi}-r${ri}`
                return (
                  <line key={key}
                    x1={c.x + dx / len * r0} y1={c.y + dy / len * r0}
                    x2={rc.x} y2={rc.y}
                    stroke={color} strokeWidth={CONN_W}
                    strokeDasharray={dashArray} opacity={0.75}
                    markerEnd={markerEnd}/>
                )
              }).filter(Boolean)
            })

        // Arcs for members already collected in the current sequence construction session
        const gc = store.sequenceConstruction?.constraintId === c.id ? store.sequenceConstruction : null
        const constructionArcs = gc
          ? gc.collected.map(({ member }, i) =>
              memberArcLine(member, `${c.id}-gc-${i}`, c.x, c.y, r0, color, true, undefined, localFactMap)
            ).filter(Boolean)
          : []

        const subtypeArcs = []  // now handled inside arcs above

        return (
          <g key={c.constraintOccurrenceId ?? c.id}
            className={gc ? 'selectable-group pick-target'
              : isConnectTool && !store.sequenceConstruction ? 'selectable-group pick-candidate' : 'selectable-group'}
            opacity={noteSubjectIds != null && !noteSubjectIds.has(c.id) ? 0.12
              : store.sequenceConstruction && !gc ? 0.35 : 1}
            onMouseDown={(e) => {
              e.stopPropagation()
              if (e.button !== 0 || e.detail >= 2) return  // skip second click of double-click
              if (store.queryEditDraft) return
              if (store.tool === 'addConstraint:valueRange' || store.tool === 'addConstraint:cardinality') { store.setTool('select'); return }
              // Done: a click on the constraint being built keeps what was picked
              if (store.sequenceConstruction) {
                if (gc) store.finishSequenceConstruction()
                return
              }
              if (isConnectTool) {
                store.select(c.id, 'constraint')
                store.startSequenceConstruction(c.id, 'newSequence')
                return
              }
              if (store.tool === 'assignRole' || store.tool === 'addSubtype' || store.tool === 'toggleMandatory' || store.tool === 'addInternalUniqueness' || store.tool === 'addInternalFrequency') { store.clearLinkDraft(); store.setTool('select'); return }
              if (e.shiftKey) {
                store.shiftSelect(c.id, c.constraintOccurrenceId ?? null)
                return
              }
              store.select(c.id, 'constraint', c.constraintOccurrenceId ?? null)
              onDragStart(c.id, 'constraint', e, c.constraintOccurrenceId)
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              if (!EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType)) return
              if (store.sequenceConstruction) return
              store.select(c.id, 'constraint', c.constraintOccurrenceId ?? null)
              store.startSequenceConstruction(c.id, 'newSequence')
            }}
            onContextMenu={(e) => onContextMenu(c, e, c.constraintOccurrenceId ?? null)}
            style={{ pointerEvents: store.sequenceConstruction && !gc ? 'none' : undefined, cursor: (() => {
              if (store.queryEditDraft) return 'not-allowed'
              if (isElementSelecting(store.tool, store.sequenceConstruction)) {
                if (store.sequenceConstruction) return gc ? 'pointer' : 'not-allowed'
                if (isConnectTool) return 'pointer'
                return 'not-allowed'
              }
              return isConnectTool ? 'cell' : 'grab'
            })() }}
            filter={isSelected && glowSelected ? 'url(#selectGlow)' : undefined}
          >
            {isSelected && !glowSelected && (
              <circle cx={c.x} cy={c.y} r={r0 + 4} fill="none" stroke="var(--accent)" strokeWidth={2}
                opacity={0.7} style={{ pointerEvents: 'none' }} />
            )}
            {arcs}
            {subtypeArcs}
            {constructionArcs.length > 0 && (
              <g filter="url(#selectGlow)">{constructionArcs}</g>
            )}

            {/* Draft line to mouse during group construction */}
            {gc && mousePos && (() => {
              const dx = mousePos.x - c.x, dy = mousePos.y - c.y
              const len = Math.sqrt(dx * dx + dy * dy) || 1
              return (
                <line
                  x1={c.x + dx / len * r0} y1={c.y + dy / len * r0}
                  x2={mousePos.x} y2={mousePos.y}
                  stroke={color} strokeWidth={CONN_W}
                  strokeDasharray="4 2" opacity={0.5}
                  style={{ pointerEvents: 'none' }}/>
              )
            })()}


            {/* Constraint circle — omitted for ring with exactly 1 property / combined symbol, and for frequency (uses stadium) */}
            {c.constraintType !== 'frequency' && !(c.constraintType === 'ring' && (() => {
              const rt = c.ringTypes || []
              return rt.length === 1 ||
                (rt.length === 3 && rt.includes('reflexive') && rt.includes('antisymmetric') && rt.includes('transitive')) ||
                (rt.length === 2 && rt.includes('reflexive')   && rt.includes('symmetric')) ||
                (rt.length === 2 && rt.includes('reflexive')   && rt.includes('antisymmetric')) ||
                (rt.length === 2 && rt.includes('reflexive')   && rt.includes('transitive')) ||
                (rt.length === 2 && rt.includes('asymmetric')  && rt.includes('transitive')) ||
                (rt.length === 2 && rt.includes('asymmetric')  && rt.includes('intransitive')) ||
                (rt.length === 2 && rt.includes('symmetric')   && rt.includes('antisymmetric')) ||
                (rt.length === 2 && rt.includes('symmetric')     && rt.includes('transitive')) ||
                (rt.length === 2 && rt.includes('symmetric')     && rt.includes('intransitive')) ||
                (rt.length === 2 && rt.includes('antisymmetric') && rt.includes('transitive')) ||
                (rt.length === 2 && rt.includes('antisymmetric') && rt.includes('intransitive')) ||
                (rt.length === 2 && rt.includes('transitive') && rt.includes('intransitive')) ||
                (rt.length === 2 && rt.includes('transitive') && rt.includes('strongly-intransitive')) ||
                (rt.length === 2 && rt.includes('transitive')          && rt.includes('acyclic')) ||
                (rt.length === 2 && rt.includes('intransitive')         && rt.includes('acyclic')) ||
                (rt.length === 2 && rt.includes('strongly-intransitive') && rt.includes('acyclic')) ||
                (rt.length === 2 && rt.includes('irreflexive') && rt.includes('symmetric')) ||
                (rt.length === 2 && rt.includes('irreflexive') && rt.includes('antisymmetric')) ||
                (rt.length === 2 && rt.includes('irreflexive') && rt.includes('transitive'))
            })()) && (() => {
              const ringEmpty = c.constraintType === 'ring' && !(c.ringTypes || []).length
              return (
                <circle cx={c.x} cy={c.y}
                  r={c.constraintType === 'ring' ? CONSTRAINT_R : EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType) ? EXTERNAL_CONSTRAINT_R : CONSTRAINT_R}
                  fill={ringEmpty ? 'transparent' : '#ffffff'}
                  stroke={color}
                  strokeWidth={isSelected ? SHAPE_W + 1 : SHAPE_W}
                  strokeDasharray={c.constraintType === 'ring' ? '3 2' : 'none'}
                />
              )
            })()}

            {/* Symbol — text for standard types (never shown for ring constraints) */}
            {!EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType) && c.constraintType !== 'ring' && (
              <text x={c.x} y={c.y}
                textAnchor="middle" dominantBaseline="central"
                fontSize={GLYPH_SIZE}
                fill={color}
                fontFamily="var(--font-mono)"
                fontWeight={600}
                style={{ pointerEvents: 'none' }}
              >
                {symbol}
              </text>
            )}

            {/* External constraint symbols, drawn as NORMA draws them
                (ExternalConstraintShape, ValueComparisonConstraintShape:
                measurements only), inside a circle of diameter D */}
            {EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType) && c.constraintType !== 'frequency' && (
              <g style={{ pointerEvents: 'none' }}>
                <ExternalSymbol c={c} color={color}/>
              </g>
            )}

            {/* Frequency — a pill as wide as its range needs, NORMA's pen and text */}
            {c.constraintType === 'frequency' && (() => {
              const lbl = formatFrequencyRange(c.frequency) ?? ''
              const w = freqStadiumW(lbl), r = EXTERNAL_CONSTRAINT_R
              return (
                <g>
                  <rect x={c.x - w / 2} y={c.y - r} width={w} height={2 * r} rx={r}
                    fill='#ffffff'
                    stroke={color}
                    strokeWidth={isSelected ? SHAPE_W + 1 : SHAPE_W}
                  />
                  <text x={c.x} y={c.y}
                    textAnchor="middle" dominantBaseline="central"
                    fontSize={FREQ_FONT_SIZE} fill={color}
                    fontFamily={DIAGRAM_FONT}
                    style={{ pointerEvents: 'none' }}
                  >
                    {lbl || 'F'}
                  </text>
                </g>
              )
            })()}

            {/* Ring type icons — ORM2 graphical symbols for each active property */}
            {c.constraintType === 'ring' && (() => {
              const types = c.ringTypes || (c.ringType ? [c.ringType] : [])
              if (!types.length) return null

              // Single property or special combined symbol: centred at constraint position, no circle
              const isCombined =
                (types.length === 3 && types.includes('reflexive') && types.includes('antisymmetric') && types.includes('transitive')) ||
                (types.length === 2 && types.includes('reflexive')   && types.includes('symmetric')) ||
                (types.length === 2 && types.includes('reflexive')   && types.includes('antisymmetric')) ||
                (types.length === 2 && types.includes('reflexive')   && types.includes('transitive')) ||
                (types.length === 2 && types.includes('asymmetric')  && types.includes('transitive')) ||
                (types.length === 2 && types.includes('asymmetric')  && types.includes('intransitive')) ||
                (types.length === 2 && types.includes('symmetric')   && types.includes('antisymmetric')) ||
                (types.length === 2 && types.includes('symmetric')     && types.includes('transitive')) ||
                (types.length === 2 && types.includes('symmetric')     && types.includes('intransitive')) ||
                (types.length === 2 && types.includes('antisymmetric') && types.includes('transitive')) ||
                (types.length === 2 && types.includes('antisymmetric') && types.includes('intransitive')) ||
                (types.length === 2 && types.includes('transitive') && types.includes('intransitive')) ||
                (types.length === 2 && types.includes('transitive') && types.includes('strongly-intransitive')) ||
                (types.length === 2 && types.includes('transitive')           && types.includes('acyclic')) ||
                (types.length === 2 && types.includes('intransitive')          && types.includes('acyclic')) ||
                (types.length === 2 && types.includes('strongly-intransitive') && types.includes('acyclic')) ||
                (types.length === 2 && types.includes('irreflexive') && types.includes('symmetric')) ||
                (types.length === 2 && types.includes('irreflexive') && types.includes('antisymmetric')) ||
                (types.length === 2 && types.includes('irreflexive') && types.includes('transitive'))
              const combinedType =
                (types.includes('reflexive') && types.includes('antisymmetric') && types.includes('transitive')) ? 'reflexive+antisymmetric+transitive' :
                (types.includes('reflexive')  && types.includes('symmetric'))     ? 'reflexive+symmetric'      :
                (types.includes('reflexive')  && types.includes('antisymmetric')) ? 'reflexive+antisymmetric'  :
                (types.includes('reflexive')  && types.includes('transitive'))    ? 'reflexive+transitive'     :
                (types.includes('asymmetric') && types.includes('transitive'))    ? 'asymmetric+transitive'    :
                (types.includes('asymmetric') && types.includes('intransitive'))  ? 'asymmetric+intransitive'  :
                (types.includes('symmetric')  && types.includes('antisymmetric')) ? 'symmetric+antisymmetric'  :
                (types.includes('symmetric')     && types.includes('transitive'))    ? 'symmetric+transitive'     :
                (types.includes('symmetric')     && types.includes('intransitive'))  ? 'symmetric+intransitive'   :
                (types.includes('antisymmetric') && types.includes('transitive'))    ? 'antisymmetric+transitive'   :
                (types.includes('antisymmetric') && types.includes('intransitive'))  ? 'antisymmetric+intransitive'  :
                (types.includes('transitive')           && types.includes('acyclic')) ? 'acyclic+transitive'            :
                (types.includes('intransitive')          && types.includes('acyclic')) ? 'acyclic+intransitive'          :
                (types.includes('strongly-intransitive') && types.includes('acyclic')) ? 'acyclic+strongly-intransitive' :
                (types.includes('transitive') && types.includes('strongly-intransitive')) ? 'transitive+strongly-intransitive' :
                (types.includes('transitive') && types.includes('intransitive'))          ? 'transitive+intransitive'          :
                (types.includes('irreflexive') && types.includes('symmetric'))    ? 'symmetric+irreflexive'    :
                (types.includes('irreflexive') && types.includes('antisymmetric'))? 'antisymmetric+irreflexive':
                                                                                    'irreflexive+transitive'
              if (types.length === 1 || isCombined) {
                const symType = isCombined ? combinedType : types[0]
                return (
                  <g>
                    <rect x={c.x - CONSTRAINT_R} y={c.y - CONSTRAINT_R}
                      width={CONSTRAINT_R * 2} height={CONSTRAINT_R * 2}
                      fill="transparent"/>
                    <RingMiniSymbol type={symType} cx={c.x} cy={c.y} color={color} scale={RING_SCALE} strokeWidth={SHAPE_W}/>
                  </g>
                )
              }

              // Multiple properties: layout below the dashed circle
              const COLS = 5, CELL_W = 22 * RING_SCALE / 1.2, CELL_H = 20 * RING_SCALE / 1.2
              const baseY = c.y + CONSTRAINT_R + 5
              return (
                <g style={{ pointerEvents: 'none' }}>
                  {types.map((type, i) => {
                    const col = i % COLS
                    const row = Math.floor(i / COLS)
                    const countInRow = Math.min(types.length - row * COLS, COLS)
                    const sx = c.x - (countInRow * CELL_W) / 2 + col * CELL_W + CELL_W / 2
                    const sy = baseY + row * CELL_H + CELL_H / 2
                    return <RingMiniSymbol key={type} type={type} cx={sx} cy={sy} color={color} scale={RING_SCALE} strokeWidth={SHAPE_W}/>
                  })}
                </g>
              )
            })()}
            {/* Hover ring — expanded 3–4px outward so it shows as a halo around the element */}
            {c.constraintType === 'frequency' ? (
              (() => { const w = freqStadiumW(formatFrequencyRange(c.frequency) ?? ''), r = EXTERNAL_CONSTRAINT_R
                return <rect className="hover-ring" x={c.x - w / 2 - 4} y={c.y - r - 4} width={w + 8} height={2 * r + 8} rx={r + 4}/> })()
            ) : (
              <circle className="hover-ring" cx={c.x} cy={c.y}
                r={(EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType) && c.constraintType !== 'ring' ? EXTERNAL_CONSTRAINT_R : CONSTRAINT_R) + 4}/>
            )}

            {/* Deontic mark — a small open circle on the top-left of the shape, as
                in NORMA (not for ring and value comparison constraints). */}
            {c.deontic && c.constraintType !== 'ring' && c.constraintType !== 'valueComparison' && (() => {
              const R = EXTERNAL_CONSTRAINT_TYPES.has(c.constraintType) || c.constraintType === 'frequency' ? EXTERNAL_CONSTRAINT_R : CONSTRAINT_R
              const left = c.constraintType === 'frequency' ? c.x - freqStadiumW(formatFrequencyRange(c.frequency) ?? '') / 2 : c.x - R
              const d = (1 - 0.7071) * 2 * R
              return (
                <circle cx={left + d / 2} cy={c.y - R + d / 2} r={d / 2}
                  fill="#ffffff" stroke={color} strokeWidth={SHAPE_W * 0.7} style={{ pointerEvents: 'none' }}/>
              )
            })()}
          </g>
        )
      })}

    </g>
  )
}

// A formula constraint (logic/formulaConstraint.js): like the other external
// constraints a white circle, here with φ, and a pill (as for external
// frequency) when it has a name to show; linked by dotted lines to the fact
// types (the nearest role's box edge) and object types its formula names. Double-click opens
// the formula in the rule editor.
function FormulaBadge({ c, color, isSelected, glow = true, factMap, otMap, store, onDragStart, onContextMenu, dim }) {
  const label = c.name ? `φ ${c.name}` : 'φ'
  const w = freqStadiumW(label), h = EXTERNAL_CONSTRAINT_R * 2
  const { facts, types } = formulaElements(c.rule)
  const links = []
  for (const id of facts) {
    const f = factMap[id]
    if (!f) continue
    let best = null
    // the nearest role, its connector ending at the edge of its box (or of
    // the object type box of a fact type drawn as one), as for the other
    // external constraints
    f.roles.forEach((_, i) => {
      const p = roleAnchor(f, i, c.x, c.y)
      const d = (p.x - c.x) ** 2 + (p.y - c.y) ** 2
      if (!best || d < best.d) best = { x: p.x, y: p.y, d }
    })
    if (best) links.push({ key: `f:${id}`, x: best.x, y: best.y })
  }
  for (const id of types) {
    if ([...facts].some(fid => factMap[fid]?.roles.some(r => r.objectTypeId === id))) continue
    const o = otMap[id]
    if (o) { const p = borderPoint(o, c.x, c.y); links.push({ key: `t:${id}`, x: p.x, y: p.y }) }
  }
  return (
    <g className="selectable-group formula-constraint" data-constraint-id={c.id} opacity={dim ? 0.12 : 1}
      onMouseDown={(e) => {
        e.stopPropagation()
        if (e.button !== 0 || e.detail >= 2 || store.queryEditDraft) return
        if (store.tool !== 'select') store.setTool('select')
        if (e.shiftKey) { store.shiftSelect(c.id, c.constraintOccurrenceId ?? null); return }
        store.select(c.id, 'constraint', c.constraintOccurrenceId ?? null)
        onDragStart(c.id, 'constraint', e, c.constraintOccurrenceId)
      }}
      onDoubleClick={(e) => { e.stopPropagation(); store.openRuleEditor({ formulaId: c.id }) }}
      onContextMenu={(e) => onContextMenu(c, e, c.constraintOccurrenceId ?? null)}
      style={{ cursor: 'grab' }}
      filter={isSelected && glow ? 'url(#selectGlow)' : undefined}>
      {/* from the centre: the white pill drawn after them hides the inner part */}
      {links.map(l => <line key={l.key} x1={c.x} y1={c.y} x2={l.x} y2={l.y} stroke={color} strokeWidth={1.1} strokeDasharray="2 3" opacity={0.75} />)}
      <rect x={c.x - w / 2} y={c.y - h / 2} width={w} height={h} rx={h / 2} fill="#ffffff" stroke={color} strokeWidth={isSelected ? SHAPE_W + 1 : SHAPE_W} />
      <text x={c.x} y={c.y} textAnchor="middle" dominantBaseline="central" fontSize={FREQ_FONT_SIZE} fill={color}
        fontFamily={DIAGRAM_FONT} style={{ pointerEvents: 'none' }}>{label}</text>
    </g>
  )
}
