import React, { useCallback, useEffect, useRef, useState } from 'react'
import { factDerivationMark } from '../logic/factDerivation.js'
import { useOrmStore, useOrmStoreIgnoring, subtypeKindOf } from '../store/ormStore'
import { isFallbackReading } from '../store/viewLanguage.js'
import { formatValueRange, formatCardinalityRange, formatFrequencyRange, OT_SIZE_NAME, OT_STROKE, OT_RADIUS, otBoxSize, defaultRangeOffset } from './ObjectTypeNode'
import { isSelectionMode, isElementSelecting } from '../utils/cursorUtils'
import { roleAnchor } from '../utils/geometry'
import { RAKE_TOOTH, RAKE_STAGGER, RAKE_COMFORT, RAKE_BAR_ZONE } from '../constants.js'
import { findCompositePI } from '../utils/refMode'
import { queryElements } from '../logic/query.js'
import { preferredReadings } from '../store/readings.js'
import { groupStyle } from '../utils/groups.js'
import { DIAGRAM_FONT, measureDiagramText } from '../diagram/diagramFont.js'
import { NORMA, px, pt } from '../diagram/normaGeometry.js'
import { nearestTo, factShapeCentre } from '../diagram/roleLinks.js'
import { useLabelNudge } from '../hooks/useLabelNudge.js'

const VR_DEFAULT_OFFSET = { dx: 0, dy: -50 }
const VR_FONT      = DIAGRAM_FONT
const VR_FONT_SIZE = pt(7)
const IF_FONT_SIZE = pt(7)
const VR_PAD_X     = 3   // horizontal margin inside text box
const VR_PAD_Y     = 3   // vertical margin inside text box

function measureVrText(text) {
  return measureDiagramText(text, VR_FONT_SIZE)
}

const NESTED_READING_FONT_SIZE = pt(7)
const NESTED_READING_PAD_BELOW = 4    // gap between reading and bottom of outer box

function measureNestedReadingText(text) {
  return measureDiagramText(text, NESTED_READING_FONT_SIZE)
}

// Return the point on the text-box border closest to (fromX, fromY)
function vrBoxEdge(textX, textY, halfW, halfH, fromX, fromY) {
  const dx = fromX - textX, dy = fromY - textY
  if (dx === 0 && dy === 0) return { x: textX, y: textY }
  const t = Math.abs(dx) * halfH > Math.abs(dy) * halfW
    ? halfW / Math.abs(dx)
    : halfH / Math.abs(dy)
  return { x: textX + dx * t, y: textY + dy * t }
}

// NORMA's role boxes: 0.16 × 0.11 in, side by side with shared borders,
// drawn with a 1 pt pen (diagram/normaGeometry.js).
export const ROLE_W = px(NORMA.roleBox.width)
export const ROLE_H = px(NORMA.roleBox.height)
export const ROLE_GAP = 0
export const ROLE_STROKE = pt(NORMA.roleBox.penPt)
// Diagram text: Tahoma 7 pt (readings, ranges, frequencies, names)
export const LABEL_SIZE = pt(NORMA.fontSizePt)

// Width of an input for one fragment of a reading being edited in place: the
// fragment's text in the diagram font, room for the caret, and at least two
// characters' width so an empty fragment can still be clicked.
function segmentInputWidth(seg, size) {
  return Math.ceil(Math.max(measureDiagramText(seg, size), measureDiagramText('mm', size)) + size * 0.6)
}
// One line of text: an objectified fact type's name above its frame, and its
// reference mode under the name
export const NAME_LINE = px(NORMA.lineHeight)

// A reading's default place above or below a fact type leaves the same white
// space on both sides: READING_GAP from the outermost ink of the fact type
// (role box pen, bars, rake spines) to the reading's baseline above it, or to
// the tops of its capitals and ascenders below it. Readings are drawn with
// dominant-baseline middle; in Tahoma the baseline is then 0.273 em below the
// text's y and capitals reach 0.498 em above it.
export const READING_GAP = 6
const READING_BASE_BELOW = 0.273 * LABEL_SIZE
export const READING_CAP_ABOVE  = 0.498 * LABEL_SIZE
export const READING_DESC_BELOW = 0.525 * LABEL_SIZE   // descenders (g, p, y)
// From the outermost ink to the reading's y
export const READING_Y_ABOVE = READING_GAP + READING_BASE_BELOW
export const READING_Y_BELOW = READING_GAP + READING_CAP_ABOVE
// The pen of rake spines (constraint connectors)
const RAKE_PEN = pt(NORMA.rolePlayerPenPt)
// A range label's braces reach 0.498 em above its y and 0.479 em below it.
const RANGE_ABOVE = 0.498 * LABEL_SIZE
const RANGE_BELOW = 0.479 * LABEL_SIZE
// A reading inside an objectified fact type's outline: from the outermost
// ink to the outline, the gap, the text and NESTED_READING_PAD_BELOW.
const NESTED_ABOVE_SPAN = READING_GAP + READING_BASE_BELOW + READING_CAP_ABOVE + NESTED_READING_PAD_BELOW
const NESTED_BELOW_SPAN = READING_GAP + READING_CAP_ABOVE + READING_DESC_BELOW + NESTED_READING_PAD_BELOW
// The ink beyond a side's outermost bar edge, rake zone or role box edge.
function nestedInk(barsHere, rakeZone) {
  return barsHere ? 0 : rakeZone > 0 ? RAKE_PEN / 2 - BAR_SIDE_COMFORT : ROLE_STROKE / 2
}

/**
 * Returns the effective display role order for a fact.
 * `fact.roleOrder[pi]` gives the actual role index displayed at position `pi`.
 * Falls back to natural order `[0, 1, ...]` if not set.
 */
export function displayRoleOrder(fact) {
  const n = Math.max(fact.arity, 1)
  const ro = fact.roleOrder
  if (!ro || ro.length !== n) return Array.from({ length: n }, (_, i) => i)
  return ro
}

/** Returns the bounding rect of the outer entity box drawn around an objectified fact.
 *  rakeMinPad: optional minimum padding on each side to contain rake heads. */
// An objectified fact type drawn as an object type (NORMA's Display As
// Object Type): a box around its name, as an object type's, with before the
// name a small fact type glyph: one box per role, 0.05in by 0.035in each,
// 0.03in from the left edge and from the name (FactTypeShape.cs,
// CollapsedRoleBox*). The name is centred between the glyph's field and the
// right margin.
const GLYPH_BOX_W = px(0.05), GLYPH_H = px(0.035), GLYPH_GAP = px(0.03)
export function collapsedObjectificationBox(fact) {
  const refText = fact.objectifiedRefMode && fact.objectifiedRefMode !== 'none' ? fact.objectifiedRefMode : null
  const { w, h } = otBoxSize(fact.objectifiedName || '', refText)
  const n = Math.max(1, fact.arity ?? fact.roles?.length ?? 2)
  return { w: w + n * GLYPH_BOX_W + ROLE_STROKE, h }
}
// The glyph's left edge and width, and the name's centre, from the box's left.
export function collapsedGlyphLayout(fact, w) {
  const n = Math.max(1, fact.arity ?? fact.roles?.length ?? 2)
  const field = n * GLYPH_BOX_W + ROLE_STROKE + 2 * GLYPH_GAP
  return { n, x: GLYPH_GAP + ROLE_STROKE / 2, w: n * GLYPH_BOX_W, h: GLYPH_H, textCx: (field + w - 2 * GLYPH_GAP) / 2 }
}

// fact type id → its entity roles in some entity type's external preferred
// identifier; kept while the schema's arrays are the same.
let compositeCache = null
function compositeIdentifierRoles(state) {
  const c = compositeCache
  if (c && c.objectTypes === state.objectTypes && c.facts === state.facts && c.constraints === state.constraints) return c.byFact
  const byFact = new Map()
  for (const ot of state.objectTypes) {
    if (ot.kind !== 'entity') continue
    const cp = findCompositePI(ot, state.facts, state.objectTypes, state.constraints)
    if (!cp?.factIds) continue
    cp.factIds.forEach((fid, ci) => {
      const ri = cp.entityRoleIndices?.[ci] ?? cp.entityRoleIndex
      if (ri != null) { if (!byFact.has(fid)) byFact.set(fid, []); byFact.get(fid).push(ri) }
    })
  }
  compositeCache = { objectTypes: state.objectTypes, facts: state.facts, constraints: state.constraints, byFact }
  return byFact
}

// The room an objectified fact type's frame leaves for the rakes of external
// constraints over its roles, from their counts per side (rakeCountsForFact).
export function nestedRakePadOf(fact, counts) {
  if (!fact.objectified) return { top: 0, bottom: 0, left: 0, right: 0, rakeZoneOnBarSide: 0 }
  const hasAnyBar_r    = fact.uniqueness.length > 0
  const barsBelow_r    = !!fact.uniquenessBelow
  // For horizontal facts, track whether a nested reading occupies the top or bottom region
  const readingAbove_r = fact.nestedReading && !!fact.readingAbove
  const readingBelow_r = fact.nestedReading && !fact.readingAbove
  // Minimum padding from role-box edge needed to contain n rakes on a given side.
  // Rakes sit between the role boxes and any bars; barPad (which includes RAKE_BAR_ZONE
  // when rakes are present) already ensures bars clear the rakes — this value covers
  // only the rake zone itself.
  const minPad = (n, sideHasBars, hasReadingOnSide = false) => {
    if (n === 0) return 0
    const rakeExtent = RAKE_TOOTH + (n - 1) * RAKE_STAGGER
    if (hasReadingOnSide) {
      return rakeExtent + RAKE_PEN / 2 + NESTED_BELOW_SPAN
    }
    return rakeExtent + 10
  }
  const rakeCountOnBarSide = fact.orientation === 'vertical'
    ? (barsBelow_r ? counts.L : counts.R)
    : (barsBelow_r ? counts.B : counts.T)
  const rakeZoneOnBarSide = rakeCountOnBarSide > 0
    ? RAKE_TOOTH + (rakeCountOnBarSide - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT
    : 0
  const rakeZoneT = counts.T > 0 ? RAKE_TOOTH + (counts.T - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT : 0
  const rakeZoneB = counts.B > 0 ? RAKE_TOOTH + (counts.B - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT : 0
  return {
    top:    minPad(counts.T, !barsBelow_r && hasAnyBar_r, readingAbove_r),
    bottom: minPad(counts.B,  barsBelow_r && hasAnyBar_r, readingBelow_r),
    left:   minPad(counts.L,  barsBelow_r && hasAnyBar_r, false),
    right:  minPad(counts.R, !barsBelow_r && hasAnyBar_r, false),
    rakeZoneOnBarSide,
    rakeZoneT,
    rakeZoneB,
  }
}

// The constraints drawn on the active diagram, at their places there (the
// rakes of an objectified fact type depend on which side they are on).
let diagramConstraintCache = null
function activeDiagramConstraints(state) {
  const diagram = state.diagrams?.find(d => d.id === state.activeDiagramId)
  const c = diagramConstraintCache
  if (c && c.constraints === state.constraints && c.diagram === diagram) return c.list
  const at = new Map((diagram?.constraintOccurrences ?? []).map(o => [o.schemaConstraintId, o]))
  const list = (state.constraints ?? []).filter(k => at.has(k.id)).map(k => ({ ...k, x: at.get(k.id).x, y: at.get(k.id).y }))
  diagramConstraintCache = { constraints: state.constraints, diagram, list }
  return list
}

// Roles that get an implied unary uniqueness bar (and mandatory dot): the
// roles a preferred uniqueness constraint leaves out, and the entity role of
// each binary in an entity type's external preferred identifier, unless a
// real unary constraint already covers them. They count as bar levels, so the
// frame of an objectified fact type is as tall as they make it.
// Link fact types get none here (the Inspector looks them up by the parent).
export function impliedUnaryRoles(fact, state = useOrmStore.getState()) {
  const existingUnaryRoles = new Set(
    (fact.uniqueness || []).filter(u => u.roles.length === 1).map(u => u.roles[0])
  )
  const impliedRoles = []
  if (fact._implicit) return impliedRoles
  ;(fact.preferredUniqueness || []).forEach(pu => {
    const covered = new Set(pu)
    for (let ri = 0; ri < fact.arity; ri++) {
      if (!covered.has(ri) && !existingUnaryRoles.has(ri) && !impliedRoles.includes(ri)) {
        impliedRoles.push(ri)
      }
    }
  })
  for (const entityRoleIdx of compositeIdentifierRoles(state).get(fact.id) ?? []) {
    if (!existingUnaryRoles.has(entityRoleIdx) && !impliedRoles.includes(entityRoleIdx)) {
      impliedRoles.push(entityRoleIdx)
    }
  }
  return impliedRoles
}

export function nestedFactBounds(fact, rakeMinPad) {
  rakeMinPad ??= fact.objectified && !fact._implicit
    ? nestedRakePadOf(fact, rakeCountsForFact(fact, activeDiagramConstraints(useOrmStore.getState())))
    : {}
  if (fact.displayAsObjectType) {
    const { w, h } = collapsedObjectificationBox(fact)
    return { left: fact.x - w / 2, right: fact.x + w / 2, top: fact.y - h / 2, bottom: fact.y + h / 2, cx: fact.x, cy: fact.y }
  }
  const { top: rT = 0, bottom: rB = 0, left: rL = 0, right: rR = 0,
    rakeZoneOnBarSide = 0, rakeZoneT = 0, rakeZoneB = 0 } = rakeMinPad
  const PAD_X = OBJ_MARGIN_X, PAD_Y = OBJ_MARGIN_Y   // NORMA's margins of an objectified fact type
  const n    = Math.max(fact.arity, 1)
  const isV  = fact.orientation === 'vertical'
  const barsBelow = !!fact.uniquenessBelow

  // Compute how many uniqueness bar levels are used (mirrors render logic)
  const implied   = impliedUnaryRoles(fact)
  const { multiCount } = uniquenessLevels(fact, implied.length > 0)
  const hasAnyBar  = (fact.uniqueness?.length ?? 0) > 0 || implied.length > 0
  const effBarMargin = barMarginWith(rakeZoneOnBarSide)
  const barSpace   = hasAnyBar
    ? effBarMargin + rakeZoneOnBarSide + BAR_SPACING * (multiCount + 1) + BAR_BAND_END + PAD_Y
    : 0
  const barPad = Math.max(PAD_Y, Math.ceil(barSpace))

  // Compute reading text extent for nestedReading
  const readingText = fact.nestedReading ? getDisplayReading(fact) : ''
  const readingTextW = readingText ? measureNestedReadingText(readingText) : 0

  if (isV) {
    const totalH    = n * ROLE_W + (n - 1) * ROLE_GAP
    const padLeft   = Math.max(barsBelow ? barPad : PAD_Y, rL)
    const padRight  = Math.max(barsBelow ? PAD_Y    : barPad, rR)
    const outermostBottomV = fact.y + totalH / 2 + rakeZoneB
    const padBottom = fact.nestedReading
      ? Math.max(PAD_X, Math.ceil(rakeZoneB + nestedInk(false, rakeZoneB) + NESTED_BELOW_SPAN))
      : PAD_X
    return {
      left:   fact.x - ROLE_H / 2 - padLeft,
      right:  fact.x + ROLE_H / 2 + padRight,
      top:    fact.y - totalH / 2 - PAD_X,
      bottom: fact.y + totalH / 2 + padBottom,
      cx: fact.x, cy: fact.y,
    }
  }
  const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
  const ow     = Math.max(totalW + PAD_X * 2, readingTextW + PAD_X * 2)
  const readingAboveActive = fact.nestedReading && !!fact.readingAbove
  const barsAbove = hasAnyBar && !barsBelow
  const rakeZoneBelowH = barsBelow ? rakeZoneOnBarSide : rakeZoneB
  const rakeZoneAboveH = !barsBelow ? rakeZoneOnBarSide : rakeZoneT
  const outermostBelowH = hasAnyBar && barsBelow
    ? fact.y + ROLE_H / 2 + effBarMargin + rakeZoneOnBarSide + BAR_SPACING * (multiCount + 1)
    : fact.y + ROLE_H / 2 + rakeZoneBelowH
  const outermostAboveH = hasAnyBar && !barsBelow
    ? fact.y - ROLE_H / 2 - effBarMargin - rakeZoneOnBarSide - BAR_SPACING * (multiCount + 1)
    : fact.y - ROLE_H / 2 - rakeZoneAboveH
  const readingPadAbove = readingAboveActive
    ? Math.ceil(fact.y - ROLE_H / 2 - outermostAboveH + nestedInk(hasAnyBar && !barsBelow, rakeZoneAboveH) + NESTED_ABOVE_SPAN)
    : 0
  const readingPadBelow = (fact.nestedReading && !readingAboveActive)
    ? Math.ceil(outermostBelowH - fact.y - ROLE_H / 2 + nestedInk(hasAnyBar && barsBelow, rakeZoneBelowH) + NESTED_BELOW_SPAN)
    : 0
  const padTop = Math.max(barsAbove ? barPad : PAD_Y, readingPadAbove, rT)
  const baseBottom = barsBelow ? barPad : PAD_Y
  const padBottom = Math.max(baseBottom, readingPadBelow, rB)
  return {
    left:   fact.x - ow / 2,
    right:  fact.x + ow / 2,
    top:    fact.y - ROLE_H / 2 - padTop,
    bottom: fact.y + ROLE_H / 2 + padBottom,
    cx: fact.x, cy: fact.y,
  }
}

// A unary's reading as drawn: "is violent" for "… is violent", as NORMA
// shows it; the ellipsis stays only when text comes before the player.
function unaryReading(before, after) {
  if (!before) return after
  return [before, '...', after].filter(Boolean).join(' ')
}

export function buildDisplayReading(parts, n) {
  if (!parts || parts.every(p => !p?.trim())) return ''
  const t = i => parts[i]?.trim() || ''

  if (n === 1) return unaryReading(t(0), t(1))

  const tokens = []
  for (let i = 0; i <= n; i++) {
    if (t(i)) tokens.push(t(i))
    if (i < n) tokens.push('...')
  }
  if (n === 2 && !t(0) && !t(n)) {
    while (tokens.length && tokens[0] === '...') tokens.shift()
    while (tokens.length && tokens[tokens.length - 1] === '...') tokens.pop()
  }
  return tokens.join(' ')
}

// A reading in another role order than the role boxes', as drawn: with "..."
// for the players, as NORMA shows it (Jan's choice; it used to name them).
export function buildShownReading(parts, roleOrder, fact) {
  return buildDisplayReading(parts, fact.arity)
}

export function getDisplayReading(fact) {
  return buildDisplayReading(fact.readingParts, fact.arity)
}

/** Generate a synthetic fact object for rendering an implicit link fact type. */
export function makeImplicitLinkFact(parentFact, implicitLink) {
  const role = parentFact.roles[implicitLink.roleIndex]
  const associatedOtid = role?.objectTypeId
  const nestedOtid = parentFact.id
  const roleOrder = implicitLink.roleOrder || [0, 1]
  const roleNames = implicitLink.roleNames || [null, null]
  const roles = [
    { objectTypeId: nestedOtid, roleName: roleNames[0] || '', mandatory: true },
    { objectTypeId: associatedOtid, roleName: roleNames[1] || '', mandatory: !!role?.mandatory },
  ]

  const state = useOrmStore.getState()
  const diag = state.diagrams.find(d => d.id === state.activeDiagramId)
  const occMap = Object.fromEntries((diag?.occurrences ?? []).map(o => [o.schemaElementId, o]))
  const ilPos = diag?.implicitLinkPositions?.[`${parentFact.id}:il:${implicitLink.roleIndex}`]

  const otMap = Object.fromEntries(state.objectTypes.map(o => {
    const p = occMap[o.id]
    return [o.id, p ? { ...o, x: p.x, y: p.y } : o]
  }))
  const nestedMap = Object.fromEntries(state.facts.filter(f => f.objectified).map(f => {
    const p = occMap[f.id]
    return [f.id, p ? { ...f, x: p.x, y: p.y } : f]
  }))
  // Until it is moved, a link fact type sits halfway between the first
  // occurrence of its fact type and the occurrence of the role's player
  // nearest to it, as RoleConnectors links it (playerLookup).
  const occsOf = (id) => (diag?.occurrences ?? []).filter(o => o.schemaElementId === id && !o.refModeOwnerOccId)
  const parentOcc = occsOf(parentFact.id)[0] ?? parentFact
  const nearestOcc = (id) => nearestTo(parentOcc, occsOf(id),
    (o) => nestedMap[o.schemaElementId] ? factShapeCentre(nestedMap[o.schemaElementId], o) : o)
  const near = nearestOcc(associatedOtid)
  const associatedOt = otMap[associatedOtid] && (near ? { ...otMap[associatedOtid], x: near.x, y: near.y } : otMap[associatedOtid])
  const associatedNf = !associatedOt ? (nestedMap[associatedOtid] && (near ? { ...nestedMap[associatedOtid], x: near.x, y: near.y } : nestedMap[associatedOtid])) : null

  const schemaX = implicitLink.x
  const schemaY = implicitLink.y
  const defaultX = (associatedOt || associatedNf) ? Math.round((parentOcc.x + (associatedOt || associatedNf).x) / 2) : parentOcc.x
  const defaultY = (associatedOt || associatedNf) ? Math.round((parentOcc.y + (associatedOt || associatedNf).y) / 2) : parentOcc.y
  const x = ilPos?.x ?? schemaX ?? defaultX
  const y = ilPos?.y ?? schemaY ?? defaultY

  const hasSoloBaseRoleUniqueness = (parentFact.uniqueness || []).some(u => u.roles.length === 1 && u.roles[0] === implicitLink.roleIndex)
  const ilUc = i => ({ id: `${parentFact.id}_il_${implicitLink.roleIndex}_u${i}`, roles: [i] })
  const propagatedUniqueness = hasSoloBaseRoleUniqueness ? [ilUc(0), ilUc(1)] : [ilUc(0)]

  const propagatedFrequency = (parentFact.internalFrequency || [])
    .filter(ifc => ifc.roles.length === 1 && ifc.roles[0] === implicitLink.roleIndex)
    .map(ifc => {
      const synthIfId = `${parentFact.id}_il_${implicitLink.roleIndex}_if_${ifc.id}`
      const ifKey = `${parentFact.id}:il:${implicitLink.roleIndex}:if:${ifc.id}`
      const ifPos = diag?.implicitLinkPositions?.[ifKey] ?? {}
      if (ifPos.x != null && ifPos.y != null) {
        return { ...ifc, id: synthIfId, roles: [1], x: ifPos.x, y: ifPos.y, _origIfId: ifc.id }
      }
      // Default position: near the connector to the associated object type
      const assocX = associatedOt?.x ?? associatedNf?.x ?? x
      const assocY = associatedOt?.y ?? associatedNf?.y ?? y
      const defX = Math.round((x + assocX) / 2)
      const defY = Math.round((y + assocY) / 2)
      return { ...ifc, id: synthIfId, roles: [1], x: defX, y: defY, _origIfId: ifc.id }
    })

  return {
    id: `${parentFact.id}_il_${implicitLink.roleIndex}`,
    kind: 'fact',
    x, y,
    arity: 2,
    roles: roles.map((r, i) => ({
      id: `${parentFact.id}_il_${implicitLink.roleIndex}_r${i}`,
      objectTypeId: r.objectTypeId,
      roleName: r.roleName,
      mandatory: r.mandatory,
      linkReadingParts: ['', 'involves', ''],
      linkReadingReverseParts: null,
    })),
    readingParts: implicitLink.readingParts || ['', 'involves', ''],
    alternativeReadings: implicitLink.alternativeReadings || [],
    _fb: implicitLink._fb,
    readingDisplay: ilPos?.readingDisplay ?? implicitLink.readingDisplay ?? 'forward',
    shownReadingOrder: roleOrder,
    roleOrder: ilPos?.roleOrder || roleOrder,
    readingOrder: ilPos?.readingOrder || roleOrder,
    uniqueness: propagatedUniqueness,
    preferredUniqueness: [],
    internalFrequency: propagatedFrequency,
    orientation: ilPos?.orientation ?? implicitLink.orientation ?? 'horizontal',
    readingOffsetAbove: ilPos?.readingOffsetAbove ?? implicitLink.readingOffsetAbove ?? null,
    readingOffsetBelow: ilPos?.readingOffsetBelow ?? implicitLink.readingOffsetBelow ?? null,
    readingAbove: ilPos?.readingAbove ?? implicitLink.readingAbove ?? false,
    uniquenessBelow: implicitLink.uniquenessBelow ?? false,
    _implicit: true,
    _parentFactId: parentFact.id,
    _implicitRoleIndex: implicitLink.roleIndex,
  }
}

export const IF_CIRCLE_R = 8    // radius of internal-frequency constraint circle (matches external constraint size)
const IF_PAD_X    = 5    // horizontal padding inside IF stadium when range text is shown

function measureIfText(text) {
  return measureDiagramText(text, IF_FONT_SIZE)
}

/** Half-width of the IF shape: circle (IF_CIRCLE_R) when no label, stadium when label present. */
export function ifShapeHalfW(label) {
  if (!label) return IF_CIRCLE_R
  return Math.max(IF_CIRCLE_R, (measureIfText(label) + IF_PAD_X * 2) / 2)
}

/**
 * If ri0 and ri1 are adjacent roles in the same fact, returns the point on their
 * shared edge (top/bottom for horizontal, left/right for vertical) closest to (cx, cy).
 * Otherwise returns null (fall back to individual connectors).
 */
function ifConsecutiveMidpoint(fact, ri0, ri1, cx, cy) {
  const dro = displayRoleOrder(fact)
  const pos0 = dro.indexOf(ri0)
  const pos1 = dro.indexOf(ri1)
  if (Math.abs(pos0 - pos1) !== 1) return null
  const rc0 = roleCenter(fact, ri0)
  const rc1 = roleCenter(fact, ri1)
  const midX = (rc0.x + rc1.x) / 2
  const midY = (rc0.y + rc1.y) / 2
  if (fact.orientation === 'vertical') {
    const lx = fact.x - ROLE_H / 2, rx = fact.x + ROLE_H / 2
    return (lx - cx) ** 2 < (rx - cx) ** 2 ? { x: lx, y: midY } : { x: rx, y: midY }
  }
  const ty = fact.y - ROLE_H / 2, by = fact.y + ROLE_H / 2
  return (ty - cy) ** 2 < (by - cy) ** 2 ? { x: midX, y: ty } : { x: midX, y: by }
}

/** Border point of a rounded-rect stadium facing toward (tx, ty). */
function stadiumEdge(cx, cy, hw, hh, tx, ty) {
  const dx = tx - cx, dy = ty - cy
  if (dx === 0 && dy === 0) return { x: cx, y: cy - hh }
  const t = Math.abs(dx) * hh > Math.abs(dy) * hw ? hw / Math.abs(dx) : hh / Math.abs(dy)
  return { x: cx + dx * t, y: cy + dy * t }
}


// NORMA draws each level of uniqueness bars in the middle of a band 0.07 in
// high (FreeFBM's bands are tighter, BAR_SPACING), the first band against the role boxes' outline, with a 1 pt pen and
// a gap of one pen width at each end; a preferred identifier is two lines
// 0.75 pen widths either side of the middle; a deontic bar starts with a
// circle that fills the band less a pen width.
const BAR_H            = pt(1)                           // stroke width of each uniqueness bar
// distance between successive bar levels: FreeFBM's own, tighter than NORMA's
// band of 0.07 in (14 px; Jan, 2026-11-16). The NORMA import and export keep
// NORMA's band (normaGeometry.js).
const BAR_SPACING      = 10
// White space between the role boxes' pen and the first bar's pen: a little
// less than between two levels (BAR_SPACING − BAR_H), enough that a deontic
// bar's circle clears the role boxes (Jan, 2026-11-19).
const BAR_INNER_GAP    = 6
// gap between the role box and the first bar's outer edge, as the formulas
// below use it (bar centre = margin + spacing × (level + 1) − BAR_H / 2)
const BAR_MARGIN       = ROLE_STROKE / 2 + BAR_INNER_GAP + BAR_H - BAR_SPACING
const DEONTIC_R        = px(NORMA.constraintBand) / 2 - BAR_H   // radius of the circle that starts a deontic uniqueness bar (NORMA's)
// From the outermost rake spine's comfort zone to the first bar's inner edge
// when rakes sit on the bars' side, and the margin that gives in the formulas.
const RAKE_BAR_GAP     = 8
const RAKE_BAR_MARGIN  = RAKE_BAR_GAP + BAR_H - BAR_SPACING
const barMarginWith    = (rakeZone) => rakeZone > 0 ? RAKE_BAR_MARGIN : BAR_MARGIN
// From a bar's outer edge to the outer edge of its band (NORMA draws each bar
// in the middle of a constraintBand-high row).
const BAR_BAND_END     = BAR_SPACING / 2 - BAR_H / 2
// NORMA's margins between an objectified fact type's role boxes and bands and
// its outline: marginX along the roles, marginY across them.
const OBJ_MARGIN_X     = px(NORMA.objectified.marginX)
const OBJ_MARGIN_Y     = px(NORMA.objectified.marginY)
const PREF_OFFSET      = 0.75 * BAR_H                    // shift for preferred uniqueness bar
const STUB_W           = pt(NORMA.rolePlayerPenPt)       // pen of the stub from a bar to an objectification's frame
// How far the ink of `levels` levels of uniqueness bars reaches beyond the
// role boxes' edge (a preferred identifier's outer line 2 × PREF_OFFSET
// further), or the role boxes' own pen without bars; no rakes counted.
export function barInkExtent(levels, preferred = false) {
  if (levels <= 0) return ROLE_STROKE / 2
  return BAR_MARGIN + BAR_SPACING * levels + (preferred ? 2 * PREF_OFFSET : 0)
}
// The level of each uniqueness bar (0 nearest the role boxes) and the
// highest level of the bars over more than one role. Single-role bars share
// level 0, those over more roles follow in their order in the store. The bar
// that identifies the objectified fact type goes on the outermost level (Jan,
// 2026-11-16), so the stub from it to the frame crosses no other bar; a
// single-role one gets a level of its own when longer bars are there.
export function uniquenessLevels(fact, implied) {
  const ucs = fact.uniqueness || []
  const objKey = fact.objectified && !fact._implicit && !fact.displayAsObjectType && Array.isArray(fact.objectifiedIdentifier)
    ? JSON.stringify([...fact.objectifiedIdentifier].sort((a, b) => a - b)) : null
  const keyOf = (roles) => JSON.stringify([...roles].sort((a, b) => a - b))
  const top = objKey == null ? -1 : ucs.findIndex(u => keyOf(u.roles) === objKey)
  const multi = ucs.filter((u, i) => i !== top && u.roles.length > 1).length
  // the identifier stays at level 0 only when it is single-role and nothing is longer
  const raise = top >= 0 && (ucs[top].roles.length > 1 || multi > 0)
  const unaryLevel = implied || ucs.some((u, i) => u.roles.length === 1 && !(raise && i === top))
  let multiLevel = unaryLevel ? 0 : -1
  const levels = ucs.map(({ roles }, i) => i === top || roles.length === 1 ? 0 : ++multiLevel)
  if (raise) levels[top] = ++multiLevel
  return { levels, multiCount: multiLevel }
}

const BAR_SIDE_COMFORT = 2    // rake comfort used when bars sit beyond the rakes on the same side
const UNARY_CAP_R = 8

// Returns {T, B, L, R} counts of external-constraint rake heads per side of a fact.
// Used to decide whether to push uniqueness bars outward to make room for rakes.
function rakeCountsForFact(fact, constraints) {
  const counts = { T: 0, B: 0, L: 0, R: 0 }
  for (const c of constraints) {
    const seqGroups = [
      ...(c.sequences || []).map(seq =>
        seq.every(m => m.kind === 'role')
          ? seq.map(m => ({ factId: m.factId, roleIndex: m.roleIndex }))
          : null
      ),
      ...(c.roleSequences || []),
    ]
    for (const roleSeq of seqGroups) {
      if (!roleSeq || roleSeq.length < 2) continue
      if (!roleSeq.every(m => m.factId === fact.id)) continue
      if (roleSeq.length === 2) {
        const dro = displayRoleOrder(fact)
        const p0 = dro.indexOf(roleSeq[0].roleIndex)
        const p1 = dro.indexOf(roleSeq[1].roleIndex)
        if (Math.abs(p0 - p1) === 1) continue
      }
      if (fact.orientation === 'vertical') {
        const lx = fact.x - ROLE_H / 2, rx = fact.x + ROLE_H / 2
        counts[(lx - c.x) ** 2 < (rx - c.x) ** 2 ? 'L' : 'R']++
      } else {
        const ty = fact.y - ROLE_H / 2, by = fact.y + ROLE_H / 2
        counts[(ty - c.y) ** 2 < (by - c.y) ** 2 ? 'T' : 'B']++
      }
    }
  }
  return counts
}

export function roleCenter(fact, roleIndex) {
  const n = Math.max(fact.arity, 1)
  const ro = fact.roleOrder || Array.from({ length: n }, (_, i) => i)
  if (fact.orientation === 'vertical') {
    const totalH = n * ROLE_W + (n - 1) * ROLE_GAP
    const startY = fact.y - totalH / 2
    return { x: fact.x, y: startY + ro.indexOf(roleIndex) * (ROLE_W + ROLE_GAP) + ROLE_W / 2 }
  }
  const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
  const startX = fact.x - totalW / 2
  return {
    x: startX + ro.indexOf(roleIndex) * (ROLE_W + ROLE_GAP) + ROLE_W / 2,
    y: fact.y,
  }
}

export function roleLeft(fact, roleIndex) {
  const n = Math.max(fact.arity, 1)
  const dro = displayRoleOrder(fact)
  const posIdx = dro.indexOf(roleIndex)
  const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
  return fact.x - totalW / 2 + posIdx * (ROLE_W + ROLE_GAP)
}

export function factBounds(fact) {
  const n = Math.max(fact.arity, 1)
  const multiCount = fact.uniqueness ? fact.uniqueness.filter(u => u.roles.length > 1).length : 0
  const hasUnary   = fact.uniqueness ? fact.uniqueness.some(u => u.roles.length === 1) : false
  const levelsUsed = (hasUnary ? 1 : 0) + multiCount + 1
  const barsBelow = !!fact.uniquenessBelow
  if (fact.orientation === 'vertical') {
    const totalH = n * ROLE_W + (n - 1) * ROLE_GAP
    const barsWidth = BAR_MARGIN + RAKE_BAR_ZONE + BAR_SPACING * (levelsUsed + 1)
    return {
      left:   fact.x - ROLE_H / 2 - (barsBelow ? barsWidth : 1),
      right:  fact.x + ROLE_H / 2 + (barsBelow ? 1 : barsWidth),
      top:    fact.y - totalH / 2 - 1,
      bottom: fact.y + totalH / 2 + 1,
    }
  }
  const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
  const barsHeight = BAR_MARGIN + RAKE_BAR_ZONE + BAR_SPACING * (levelsUsed + 1)
  return {
    left:   fact.x - totalW / 2 - 1,
    right:  fact.x + totalW / 2 + 1,
    top:    fact.y - ROLE_H / 2 - (barsBelow ? 1 : barsHeight),
    bottom: fact.y + ROLE_H / 2 + (barsBelow ? barsHeight : 0) + 18,
  }
}

export default function FactTypeNode({ fact, occurrenceId, onDragStart, onContextMenu, onRoleContextMenu, onRevealPlayer, onBarContextMenu, onRoleValueClick, onNestedVrClick, onRoleCardinalityClick, onNestedCrClick, onIfContextMenu, onRoleValueContextMenu, onRoleCrContextMenu, onNestedVrContextMenu, onNestedCrContextMenu, isShared, dimObjectification, dimInnerFact, visibleConstraints, dimInternalConstraints, nsFill }) {
  const store = useOrmStoreIgnoring('pan', 'zoom')
  const isImplicitSelected = fact._implicit && store.selectedKind === 'implicitLink' && store.selectedId === fact._parentFactId && store.selectedImplicitLink === fact._implicitRoleIndex
  const hasSelectedImplicitLink = !fact._implicit && store.selectedKind === 'implicitLink' && store.selectedId === fact.id
  const isSelected = isImplicitSelected || (fact._implicit ? false : (
    occurrenceId
      ? ((store.selectedOccurrenceId !== null
           ? store.selectedOccurrenceId === occurrenceId
           : store.selectedId === fact.id && !hasSelectedImplicitLink)
         ||
         (store.multiSelectedOccurrenceIds.length > 0
           ? store.multiSelectedOccurrenceIds.includes(occurrenceId)
           : store.multiSelectedIds.includes(fact.id)))
      : ((store.selectedId === fact.id && !hasSelectedImplicitLink) || store.multiSelectedIds.includes(fact.id))
  ))
  const hasSelectedRole = store.selectedRole?.factId === fact.id &&
    (!occurrenceId || !store.selectedRole?.occurrenceId || store.selectedRole?.occurrenceId === occurrenceId)
  const hasSelectedUniqueness = store.selectedUniqueness?.factId === fact.id &&
    (!occurrenceId || !store.selectedUniqueness?.occurrenceId || store.selectedUniqueness?.occurrenceId === occurrenceId)
  const hasSelectedImplicitLinkRole = fact._implicit && store.selectedImplicitLinkRole?.factId === fact._parentFactId &&
    store.selectedImplicitLinkRole?.roleIndex === fact._implicitRoleIndex
  const isFactSelected  = isSelected && !hasSelectedRole && !hasSelectedUniqueness && !hasSelectedImplicitLinkRole
  const isAssignTool      = store.tool === 'assignRole'
  const isSubtypeTool     = store.tool === 'addSubtype'
  const isUniquenessTool  = store.tool === 'addInternalUniqueness'
  const isFrequencyTool   = store.tool === 'addInternalFrequency'
  const isRoleValueTool   = store.tool === 'addConstraint:valueRange'
  const isCrTool          = store.tool === 'addConstraint:cardinality'
  const isConnectorTool = isAssignTool || isSubtypeTool || store.tool === 'connectConstraint'
  // For subtype tool: true when a different-kind endpoint is already in the draft
  // (entity↔value subtype edges are not allowed).
  const subtypeKindMismatch = isSubtypeTool && fact.objectified
    && store.linkDraft?.type === 'subtype' && store.linkDraft.fromId && store.linkDraft.fromId !== fact.id
    && (() => {
        const k = subtypeKindOf(store.linkDraft.fromId, store.objectTypes, store.facts)
        return k && k !== fact.objectifiedKind
      })()
  const qd = store.queryEditDraft
  const inQueryEdit = !!qd
  const hasError = !fact._implicit && (store.validationErrors || []).some(e => e.elementId === fact.id)

  // When an OT atom is the pending first click, only the role boxes whose assigned OT
  // matches the pending original are selectable next — all others are dimmed.
  const querySelectableRoles = (() => {
    if (!inQueryEdit || !qd.pendingClick || qd.pendingClick.type !== 'otAtom') return null
    const pendingOrigId = qd.atoms.find(c => c.id === qd.pendingClick.id)?.originalId
    if (!pendingOrigId) return null
    const s = new Set()
    fact.roles.forEach((r, ri) => { if (r.objectTypeId === pendingOrigId) s.add(ri) })
    return s
  })()
  // Roles highlighted because the selected constraint's queries include them.
  // When queryOccurrenceRefs is set on the constraint occurrence, only highlight the
  // anchored occurrence of each fact type (not all occurrences of the same schema element).
  const { queryHighlightRoles, nestedInQueryHighlight } = (() => {
    if (inQueryEdit) return { queryHighlightRoles: null, nestedInQueryHighlight: false }
    const qh = store.queryIndexHighlight
    const showAll = store.showConstraintQueries && store.selectedKind === 'constraint'
    if (qh || !showAll) return { queryHighlightRoles: null, nestedInQueryHighlight: false }
    const c = store.constraints.find(c => c.id === store.selectedId)
    if (!c?.queries) return { queryHighlightRoles: null, nestedInQueryHighlight: false }
    // Check whether this specific occurrence is the anchored one for the query
    const activeDiag = store.diagrams.find(d => d.id === store.activeDiagramId)
    const activeCocc = store.selectedOccurrenceId
      ? activeDiag?.constraintOccurrences?.find(co => co.id === store.selectedOccurrenceId)
      : activeDiag?.constraintOccurrences?.find(co => co.schemaConstraintId === store.selectedId)
    // Build effective QOR: fill gaps in queryOccurrenceRefs from roleOccurrenceRefs so
    // that elements added to the diagram before queryOccurrenceRefs was tracked still anchor correctly.
    const rorFt = activeCocc?.roleOccurrenceRefs ?? {}
    const qor = { ...(activeCocc?.queryOccurrenceRefs ?? {}) }
    ;(c.sequences ?? c.roleSequences ?? []).forEach((seq, si) => {
      seq.forEach((m, mi) => {
        const sid = m.factId ?? null
        if (!sid || qor[sid]) return
        const mk = `${si}:${mi}`
        if (rorFt[mk]) qor[sid] = rorFt[mk]
      })
    })
    const anchoredOccId = qor[fact.id]
    if (anchoredOccId && occurrenceId && occurrenceId !== anchoredOccId) {
      return { queryHighlightRoles: null, nestedInQueryHighlight: false }
    }
    const roles = new Set()
    let nestedHighlight = false
    for (let qi = 0; qi < c.queries.length; qi++) {
      const q = c.queries[qi]
      if (!q) continue
      const atoms = queryElements(q, store.subtypes)
      for (const at of atoms) {
        if (at.kind === 'fact' && at.originalId === fact.id) {
          // Highlight all roles: the whole fact type participates in this constraint.
          // Seeded/linked roles alone are unreliable for visibility because the
          // ConstraintMemberLabels badge sits on the seeded role and covers the fill.
          for (let ri = 0; ri < fact.arity; ri++) roles.add(ri)
        }
      }
      if (fact.objectified && atoms.some(at => at.originalId === fact.id)) nestedHighlight = true
    }
    return { queryHighlightRoles: roles.size > 0 ? roles : null, nestedInQueryHighlight: nestedHighlight }
  })()
  const isDraftFrom       = store.linkDraft?.type === 'subtype' && store.linkDraft.fromId === fact.id
  const isAssigning    = store.linkDraft?.type === 'roleAssign'
  const roleFirstDraft = isAssigning && store.linkDraft.factId === fact.id
  const inConstruction           = store.uniquenessConstruction?.factId === fact.id
  const ucRoles                  = inConstruction ? store.uniquenessConstruction.roleIndices : []
  const inFrequencyConstruction  = store.frequencyConstruction?.factId === fact.id
  const fcRoles                  = inFrequencyConstruction ? store.frequencyConstruction.roleIndices : []

  // Role boxes highlighted by constraint group table interaction
  // Also every role of a fact type that the derivation rule editor points at.
  const highlightedRoles = (() => {
    const rh = store.ruleHighlight
    if (rh && (rh.factIds.includes(fact.id) || rh.typeIds.includes(fact.id))) {
      return new Set(Array.from({ length: fact.arity }, (_, i) => i))
    }
    const h = store.constraintHighlight
    if (!h) return null
    const hc = store.constraints.find(c => c.id === h.constraintId)
    if (!hc) return null
    const result = new Set()
    const sequences = hc.sequences || []
    for (let gi = 0; gi < sequences.length; gi++) {
      if (h.sequenceIndex != null && h.sequenceIndex !== gi) continue
      for (let pi = 0; pi < sequences[gi].length; pi++) {
        if (h.positionIndex != null && h.positionIndex !== pi) continue
        const m = sequences[gi][pi]
        if (m.kind === 'role' && m.factId === fact.id) result.add(m.roleIndex)
      }
    }
    return result.size > 0 ? result : null
  })()
  const n      = Math.max(fact.arity, 1)
  const totalW = n * ROLE_W + (n - 1) * ROLE_GAP
  const startX = fact.x - totalW / 2
  const topY   = fact.y - ROLE_H / 2

  const handleMouseDown = useCallback((e) => {
    e.stopPropagation()
    if (e.button !== 0) return

    // Query edit mode: objectified facts act as OT originals; plain facts are ignored
    if (inQueryEdit) {
      if (fact.objectified) store.queryEditClick({ type: 'otOriginal', id: fact.id })
      return
    }

    // Target pick mode: click on objectified fact to set it as target
    if (store.pendingTargetPick && fact.objectified) {
      store.commitTargetPick(fact.id)
      return
    }

    // Constraint endpoint pick: click fact to select which occurrence to connect
    if (store.linkDraft?.type === 'constraintEndpointPick') {
      const pick = store.linkDraft.pendingPicks?.[0]
      if (pick && pick.kind === 'fact' && fact.id === pick.schemaId) {
        store.pickConstraintEndpoint(occurrenceId ?? fact.id)
      }
      return
    }

    // Objectified (nested) facts also act as entity types for role assignment and subtype links
    if (fact.objectified) {
      if (isAssignTool) {
        const draft = store.linkDraft
        if (draft?.factId != null && draft?.roleIndex != null) {
          store.assignObjectTypeToRole(draft.factId, draft.roleIndex, fact.id)
          const autoReturn = draft?.autoReturn
          store.clearLinkDraft()
          if (autoReturn) store.setTool('select')
        } else {
          store.setTool('select')
        }
        return
      }
      if (store.tool === 'addSubtype') {
        if (!store.linkDraft) {
          store.setLinkDraft({ type: 'subtype', fromId: fact.id })
        } else if (store.linkDraft.fromId !== fact.id) {
          // Reject mixed-kind subtype edges (entity↔value)
          const draftKind = subtypeKindOf(store.linkDraft.fromId, store.objectTypes, store.facts)
          if (draftKind && draftKind !== fact.objectifiedKind) return
          store.addSubtype(store.linkDraft.fromId, fact.id)
          store.clearLinkDraft()
          store.setTool('select')
        } else {
          // Clicked the source again → abort
          store.clearLinkDraft()
          store.setTool('select')
        }
        return
      }
      if (isRoleValueTool) {
        const canHaveVr = !!fact.objectifiedRefMode && fact.objectifiedRefMode !== 'none'
        if (canHaveVr) { onNestedVrClick?.(e.clientX, e.clientY) }
        else { store.setTool('select') }
        return
      }
      if (isCrTool) {
        onNestedCrClick?.(e.clientX, e.clientY)
        return
      }
    }

    if (isRoleValueTool) { store.setTool('select'); return }
    if (isCrTool) { store.setTool('select'); return }
    // The Internal uniqueness and frequency tools start only from a role box
    // (Jan, 2026-11-15): the fact type itself is no click target.
    if (isUniquenessTool || isFrequencyTool) return
    if (isConnectorTool) {
      const wasConnect = store.tool === 'connectConstraint'
      if (store.sequenceConstruction) store.abandonSequenceConstruction()
      if (wasConnect) store.clearSelection()
      store.clearLinkDraft()
      store.setTool('select')
      return
    }
    if (inConstruction) return  // Enter key confirms; clicking fact body does nothing
    if (inFrequencyConstruction) return  // Enter key confirms
    if (store.sequenceConstruction) return  // only role boxes and subtype links are picked
    if (e.shiftKey) {
      store.shiftSelect(fact.id, fact._implicit ? null : (occurrenceId ?? null))
      onDragStart(fact.id, fact._implicit ? 'implicitLink' : 'fact', e, occurrenceId)
      return
    }
    if (fact._implicit) {
      store.selectImplicitLink(fact._parentFactId, fact._implicitRoleIndex)
      onDragStart(fact.id, 'implicitLink', e)
      return
    }
    store.select(fact.id, 'fact', occurrenceId ?? null)
    onDragStart(fact.id, 'fact', e, occurrenceId)
  }, [store, fact.id, onDragStart, isAssignTool, inConstruction, inFrequencyConstruction, occurrenceId])

  const isRoleSelected = (ri) =>
    store.selectedRole?.factId === fact.id && store.selectedRole?.roleIndex === ri &&
    (!occurrenceId || !store.selectedRole?.occurrenceId || store.selectedRole?.occurrenceId === occurrenceId)

  const isImplicitLinkRoleSelected = (ri) =>
    fact._implicit && store.selectedImplicitLinkRole?.factId === fact._parentFactId &&
    store.selectedImplicitLinkRole?.roleIndex === fact._implicitRoleIndex &&
    store.selectedImplicitLinkRole?.ilRoleIndex === ri

  const isBaseRoleOfSelectedImplicitLink = (ri) =>
    !fact._implicit && (
      (store.selectedImplicitLinkRole?.factId === fact.id && store.selectedImplicitLinkRole?.roleIndex === ri) ||
      (store.selectedKind === 'implicitLink' && store.selectedImplicitLink != null && store.selectedId === fact.id && store.selectedImplicitLink === ri)
    )

  const handleRoleDoubleClick = useCallback((roleIndex, e) => {
    e.stopPropagation()
    if (inQueryEdit) return
    if (fact._implicit) return
    if (store.sequenceConstruction || inConstruction) return
    if (store.tool !== 'select') return
    // A role with a player but no connector: show the player next to it.
    if (onRevealPlayer?.(roleIndex)) return

    store.setTool('assignRole')
    store.setLinkDraft({ type: 'roleAssign', factId: fact.id, factOccId: fact.occurrenceId ?? null, roleIndex, autoReturn: true })
  }, [store, fact.id, fact.occurrenceId, fact._implicit, inConstruction, inQueryEdit, onRevealPlayer])

  const handleRoleContextMenu = useCallback((roleIndex, e) => {
    e.preventDefault(); e.stopPropagation()
    const BORDER_PX = 3 * useOrmStore.getState().zoom
    const bbox = e.currentTarget.getBoundingClientRect()
    const inInterior = e.clientX > bbox.left + BORDER_PX && e.clientX < bbox.right  - BORDER_PX &&
                       e.clientY > bbox.top  + BORDER_PX && e.clientY < bbox.bottom - BORDER_PX
    if (!inInterior) {
      onContextMenu(e)
    } else if (onRoleContextMenu) {
      onRoleContextMenu(roleIndex, e)
    } else {
      onContextMenu(e)
    }
  }, [onContextMenu, onRoleContextMenu])

  const handleRoleMouseDown = useCallback((roleIndex, e) => {
    e.stopPropagation()
    if (e.button !== 0) return
    if (e.detail >= 2) return  // second click of a double-click: do nothing
    if (store.linkDraft?.type === 'constraintEndpointPick') {
      const pick = store.linkDraft.pendingPicks?.[0]
      if (pick && pick.kind === 'fact' && fact.id === pick.schemaId) {
        store.pickConstraintEndpoint(occurrenceId ?? fact.id)
      }
      return
    }
    if (inQueryEdit) {
      store.queryEditClick({ type: 'factOriginalRole', id: fact.id, roleIndex })
      return
    }
    if (fact._implicit) {
      if (isConnectorTool) {
        const wasConnect = store.tool === 'connectConstraint'
        if (store.sequenceConstruction) store.abandonSequenceConstruction()
        if (wasConnect) store.clearSelection()
        store.clearLinkDraft()
        store.setTool('select')
        return
      }
      if (store.sequenceConstruction) {
        if (roleIndex !== 0) return
        if (isVcConstruction && !vcEligibleRoles.has(roleIndex)) return
        store.collectSequenceMember({ kind: 'role', factId: fact.id, roleIndex })
        return
      }
      if (e.shiftKey) {
        store.shiftSelect(fact.id)
        onDragStart(fact.id, 'implicitLink', e)
        return
      }
      const r = e.currentTarget.getBoundingClientRect()
      const ex = e.clientX - r.left
      const ey = e.clientY - r.top
      const EDGE = 4
      const onEdge = ex < EDGE || ex > r.width - EDGE || ey < EDGE || ey > r.height - EDGE
      if (onEdge) {
        store.selectImplicitLink(fact._parentFactId, fact._implicitRoleIndex)
        onDragStart(fact.id, 'implicitLink', e)
        return
      }
      store.selectImplicitLinkRole(fact._parentFactId, fact._implicitRoleIndex, roleIndex)
      onDragStart(fact.id, 'implicitLink', e)
      return
    }
    if (e.shiftKey) { store.shiftSelect(fact.id, occurrenceId ?? null); return }
    if (store.sequenceConstruction) {
      if (isVcConstruction && !vcEligibleRoles.has(roleIndex)) return
      store.collectSequenceMember({ kind: 'role', factId: fact.id, roleIndex })
      return
    }
    if (inConstruction) {
      store.toggleUniquenessConstructionRole(roleIndex)
      return
    }
    if (inFrequencyConstruction) {
      store.toggleFrequencyConstructionRole(roleIndex)
      return
    }
    if (isSubtypeTool) {
      if (fact.objectified) {
        if (!store.linkDraft) {
          store.setLinkDraft({ type: 'subtype', fromId: fact.id })
        } else if (store.linkDraft.fromId !== fact.id) {
          // Reject mixed-kind subtype edges (entity↔value)
          const draftKind = subtypeKindOf(store.linkDraft.fromId, store.objectTypes, store.facts)
          if (draftKind && draftKind !== fact.objectifiedKind) return
          store.addSubtype(store.linkDraft.fromId, fact.id)
          store.clearLinkDraft()
          store.setTool('select')
        }
      } else {
        store.setTool('select')
      }
      return
    }
    if (store.tool === 'connectConstraint') { return }  // wait for user to click a constraint circle first
    if (isUniquenessTool) {
      store.setTool('select')
      store.startUniquenessConstruction(fact.id, roleIndex)
      return
    }
    if (isFrequencyTool) {
      store.setTool('select')
      store.startFrequencyConstruction(fact.id, roleIndex)
      return
    }
    if (store.tool === 'toggleMandatory') {
      const role = fact.roles[roleIndex]
      store.updateRole(fact.id, roleIndex, { mandatory: !role.mandatory })
      store.setTool('select')
      return
    }
    if (isRoleValueTool) {
      if (vrEligibleRoles.has(roleIndex)) onRoleValueClick?.(roleIndex, e.clientX, e.clientY)
      else store.setTool('select')
      return
    }
    if (isCrTool) {
      onRoleCardinalityClick?.(roleIndex, e.clientX, e.clientY)
      return
    }
    if (isAssignTool) {
      const draft = store.linkDraft
      // Stage 2 on an objectified fact: clicking anywhere in the role box area
      // is equivalent to clicking the outer box — assign this as the object type.
      if (draft?.factId != null && draft?.roleIndex != null && fact.objectified) {
        store.assignObjectTypeToRole(draft.factId, draft.roleIndex, fact.id)
        const autoReturn = draft?.autoReturn
        store.clearLinkDraft()
        if (autoReturn) store.setTool('select')
        return
      }
      if (draft?.factId === fact.id && draft?.roleIndex === roleIndex) {
        // Same role clicked again → abort
        const autoReturn = draft?.autoReturn
        store.clearLinkDraft()
        if (autoReturn) store.setTool('select')
        return
      }
      // If a source role was already chosen, clicking any other role cancels
      if (draft?.factId != null) {
        const autoReturn = draft?.autoReturn
        store.clearLinkDraft()
        if (autoReturn) store.setTool('select')
        return
      }
      // No source role yet (draft came from an object type click) → set this role as source
      store.setLinkDraft({ type: 'roleAssign', factId: fact.id, roleIndex, autoReturn: draft?.autoReturn ?? true })
      return
    }

    // Select mode: use click position to decide border (→ fact) vs interior (→ role)
    const thisRoleSelected = store.selectedRole?.factId === fact.id && store.selectedRole?.roleIndex === roleIndex &&
      (!occurrenceId || !store.selectedRole?.occurrenceId || store.selectedRole?.occurrenceId === occurrenceId)
    const BORDER_PX = 3 * useOrmStore.getState().zoom
    const bbox = e.currentTarget.getBoundingClientRect()
    const inInterior = (
      e.clientX > bbox.left + BORDER_PX && e.clientX < bbox.right  - BORDER_PX &&
      e.clientY > bbox.top  + BORDER_PX && e.clientY < bbox.bottom - BORDER_PX
    )
    if (inInterior) {
      const startX = e.clientX, startY = e.clientY
      let done = false
      const onMove = (me) => {
        const dx = me.clientX - startX, dy = me.clientY - startY
        if (dx * dx + dy * dy > 16) {
          if (done) return; done = true
          window.removeEventListener('mousemove', onMove)
          window.removeEventListener('mouseup',   onUp)
          onDragStart(fact.id, 'fact', { clientX: startX, clientY: startY }, occurrenceId)
        }
      }
      const onUp = (ue) => {
        if (done) return; done = true
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup',   onUp)
        // Second click of a double-click: the onUp listener was registered by the
        // first click's mousedown. Skip — handleRoleDoubleClick already handled it.
        if (ue.detail >= 2) return
        if (store.selectedRole?.factId === fact.id && store.selectedRole?.roleIndex === roleIndex &&
            (!occurrenceId || !store.selectedRole?.occurrenceId || store.selectedRole?.occurrenceId === occurrenceId)) {
          store.select(fact.id, 'fact', occurrenceId ?? null)
        } else {
          store.selectRole(fact.id, roleIndex, occurrenceId ?? null)
        }
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup',   onUp)
    } else {
      // Border click: select fact and start drag
      store.select(fact.id, 'fact', occurrenceId ?? null)
      onDragStart(fact.id, 'fact', e, occurrenceId)
    }
  }, [store, fact.id, isAssignTool, inConstruction, inFrequencyConstruction, isSelected, onDragStart, occurrenceId])

  // Dynamic cursor on role boxes: crosshair (interior → selects role) vs pointer (border → selects fact)
  const handleRoleMouseMove = useCallback((e) => {
    const BORDER_PX = 3 * useOrmStore.getState().zoom
    const bbox = e.currentTarget.getBoundingClientRect()
    const inInterior = e.clientX > bbox.left + BORDER_PX && e.clientX < bbox.right  - BORDER_PX &&
                       e.clientY > bbox.top  + BORDER_PX && e.clientY < bbox.bottom - BORDER_PX
    e.currentTarget.parentElement?.classList.toggle('role-interior', inInterior)
  }, [])

  const handleRoleMouseLeave = useCallback((e) => {
    e.currentTarget.parentElement?.classList.remove('role-interior')
  }, [])

  // When the tool leaves select mode, clean up any stale role-interior classes
  // that were left behind because mouseLeave didn't fire during the transition.
  useEffect(() => {
    if (store.tool !== 'select') {
      document.querySelectorAll('.role-box-group.role-interior')
        .forEach(el => el.classList.remove('role-interior'))
    }
  }, [store.tool])

  // ── Annotation drag (value-range labels + reading text) ───────────────────
  const vrDragRef       = useRef(null)
  const nestedVrDragRef = useRef(null)
  const crDragRef       = useRef(null)
  const nestedCrDragRef = useRef(null)
  const vrWasDragged       = useRef(false)
  const crWasDragged       = useRef(false)
  const nestedVrWasDragged = useRef(false)
  const nestedCrWasDragged = useRef(false)
  const readingWasDragged  = useRef(false)
  const nameWasDragged     = useRef(false)
  const ifDragRef         = useRef(null)   // { ifId, startX, startY, origX, origY } | null
  const ifWasDragged      = useRef(false)  // set true when existing IF circle drag threshold exceeded
  const ifConstrDragRef   = useRef(null)   // { startX, startY, origX, origY } | null (construction circle)
  const ifConstrWasDragged = useRef(false) // set true when construction circle drag threshold exceeded
  const readingDragRef  = useRef(null)
  const nameDragRef     = useRef(null)
  const [vrLive,       setVrLive]       = useState(null) // { roleIndex, dx, dy } | null
  const [nestedVrLive, setNestedVrLive] = useState(null) // { dx, dy } | null
  const [crLive,       setCrLive]       = useState(null) // { roleIndex, dx, dy } | null
  const [nestedCrLive, setNestedCrLive] = useState(null) // { dx, dy } | null
  const [ifLive,       setIfLive]       = useState(null) // { ifId, x, y } | null (existing IF circle live pos)
  const [ifConstrLive, setIfConstrLive] = useState(null) // { x, y } | null  (construction circle live pos)
  const [readingLive,    setReadingLive]    = useState(null)  // { dx, dy } | null
  const [nameLive,       setNameLive]       = useState(null)  // { dx, dy } | null
  const [editingName,    setEditingName]    = useState(false)
  const [nameDraft,      setNameDraft]      = useState('')
  const [editingReading,        setEditingReading]        = useState(false)
  const [editingReadingIsReverse, setEditingReadingIsReverse] = useState(false)
  const [readingDraft,          setReadingDraft]          = useState([])  // string[] of length arity+1
  const nameInputRef = useRef(null)
  const [editingRefMode, setEditingRefMode] = useState(false)
  const [refModeDraft,   setRefModeDraft]   = useState('')
  const refModeInputRef = useRef(null)

  useEffect(() => {
    const onMove = (e) => {
      const zoom = useOrmStore.getState().zoom
      const d = vrDragRef.current
      if (d) {
        const rawDx = e.clientX - d.startX, rawDy = e.clientY - d.startY
        if (rawDx*rawDx + rawDy*rawDy > 9) vrWasDragged.current = true
        setVrLive({ roleIndex: d.roleIndex, dx: d.origDx + rawDx / zoom, dy: d.origDy + rawDy / zoom })
      }
      const nvd = nestedVrDragRef.current
      if (nvd) {
        const rawDx = e.clientX - nvd.startX, rawDy = e.clientY - nvd.startY
        if (rawDx*rawDx + rawDy*rawDy > 9) nestedVrWasDragged.current = true
        setNestedVrLive({ dx: nvd.origDx + rawDx / zoom, dy: nvd.origDy + rawDy / zoom })
      }
      const cd = crDragRef.current
      if (cd) {
        const rawDx = e.clientX - cd.startX, rawDy = e.clientY - cd.startY
        if (rawDx*rawDx + rawDy*rawDy > 9) crWasDragged.current = true
        setCrLive({ roleIndex: cd.roleIndex, dx: cd.origDx + rawDx / zoom, dy: cd.origDy + rawDy / zoom })
      }
      const ncd = nestedCrDragRef.current
      if (ncd) {
        const rawDx = e.clientX - ncd.startX, rawDy = e.clientY - ncd.startY
        if (rawDx*rawDx + rawDy*rawDy > 9) nestedCrWasDragged.current = true
        setNestedCrLive({ dx: ncd.origDx + rawDx / zoom, dy: ncd.origDy + rawDy / zoom })
      }
      const rd = readingDragRef.current
      if (rd) {
        const rawDx = e.clientX - rd.startX, rawDy = e.clientY - rd.startY
        if (rawDx*rawDx + rawDy*rawDy > 9) readingWasDragged.current = true
        setReadingLive({ dx: rd.origDx + rawDx / zoom, dy: rd.origDy + rawDy / zoom })
      }
      const ifd = ifDragRef.current
      if (ifd) {
        const rawDx = e.clientX - ifd.startX, rawDy = e.clientY - ifd.startY
        if (rawDx*rawDx + rawDy*rawDy > 9) ifWasDragged.current = true
        setIfLive({ ifId: ifd.ifId, x: ifd.origX + rawDx / zoom, y: ifd.origY + rawDy / zoom })
      }
      const ifcd = ifConstrDragRef.current
      if (ifcd) {
        const dx = e.clientX - ifcd.startX, dy = e.clientY - ifcd.startY
        if (dx*dx + dy*dy > 9) ifConstrWasDragged.current = true
        const x = ifcd.origX + dx / zoom
        const y = ifcd.origY + dy / zoom
        setIfConstrLive({ x, y })
      }
      const nd = nameDragRef.current
      if (nd) {
        const rawDx = e.clientX - nd.startX, rawDy = e.clientY - nd.startY
        if (rawDx*rawDx + rawDy*rawDy > 9) nameWasDragged.current = true
        setNameLive({ dx: nd.origDx + rawDx / zoom, dy: nd.origDy + rawDy / zoom })
      }
    }
    const onUp = (e) => {
      const zoom = useOrmStore.getState().zoom
      const ifd = ifDragRef.current
      if (ifd) {
        const x = ifd.origX + (e.clientX - ifd.startX) / zoom
        const y = ifd.origY + (e.clientY - ifd.startY) / zoom
        if (fact._implicit) {
          useOrmStore.getState().updateImplicitLinkInternalFrequency(fact._parentFactId, fact._implicitRoleIndex, ifd.origIfId, { x, y })
        } else {
          useOrmStore.getState().updateInternalFrequency(fact.id, ifd.ifId, { x, y })
        }
        ifDragRef.current = null
        setIfLive(null)
      }
      const ifcd = ifConstrDragRef.current
      if (ifcd) {
        const x = ifcd.origX + (e.clientX - ifcd.startX) / zoom
        const y = ifcd.origY + (e.clientY - ifcd.startY) / zoom
        useOrmStore.getState().moveFrequencyConstructionCircle(x, y)
        ifConstrDragRef.current = null
        setIfConstrLive(null)
      }
      const d = vrDragRef.current
      if (d) {
        const dx = d.origDx + (e.clientX - d.startX) / zoom
        const dy = d.origDy + (e.clientY - d.startY) / zoom
        useOrmStore.getState().updateValueRangeOffset(fact.id, d.roleIndex, { dx, dy })
        vrDragRef.current = null
        setVrLive(null)
      }
      const nvd = nestedVrDragRef.current
      if (nvd) {
        const dx = nvd.origDx + (e.clientX - nvd.startX) / zoom
        const dy = nvd.origDy + (e.clientY - nvd.startY) / zoom
        useOrmStore.getState().updateFact(fact.id, { valueRangeOffset: { dx, dy } })
        nestedVrDragRef.current = null
        setNestedVrLive(null)
      }
      const cd = crDragRef.current
      if (cd) {
        const dx = cd.origDx + (e.clientX - cd.startX) / zoom
        const dy = cd.origDy + (e.clientY - cd.startY) / zoom
        useOrmStore.getState().updateCardinalityRangeOffset(fact.id, cd.roleIndex, { dx, dy })
        crDragRef.current = null
        setCrLive(null)
      }
      const ncd = nestedCrDragRef.current
      if (ncd) {
        const dx = ncd.origDx + (e.clientX - ncd.startX) / zoom
        const dy = ncd.origDy + (e.clientY - ncd.startY) / zoom
        useOrmStore.getState().updateFact(fact.id, { cardinalityRangeOffset: { dx, dy } })
        nestedCrDragRef.current = null
        setNestedCrLive(null)
      }
      const rd = readingDragRef.current
      if (rd) {
        const dx = rd.origDx + (e.clientX - rd.startX) / zoom
        const dy = rd.origDy + (e.clientY - rd.startY) / zoom
        if (fact._implicit) {
          const aboveKey = fact.readingAbove ? 'readingOffsetAbove' : 'readingOffsetBelow'
          store.updateImplicitLink(fact._parentFactId, fact._implicitRoleIndex, { [aboveKey]: { dx, dy } })
        } else {
          const aboveKey = fact.readingAbove ? 'readingOffsetAbove' : 'readingOffsetBelow'
          store.updateFactLayout(fact.id, { [aboveKey]: { dx, dy } })
        }
        readingDragRef.current = null
        setReadingLive(null)
      }
      const nd = nameDragRef.current
      if (nd) {
        const s = useOrmStore.getState()
        if (s.sequenceConstruction) { nameDragRef.current = null; return }
        const dx = nd.origDx + (e.clientX - nd.startX) / zoom
        const dy = nd.origDy + (e.clientY - nd.startY) / zoom
        s.updateFactLayout(fact.id, { nameOffset: { dx, dy } })
        nameDragRef.current = null
        setNameLive(null)
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup',   onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup',   onUp)
    }
  }, [fact.id, store])

  const commitNameEdit = useCallback(() => {
    setEditingName(false)
    const trimmed = nameDraft.trim()
    // Left empty, a name not yet in the view language keeps showing the base name.
    if (!trimmed && fact._fb?.name != null) return
    store.updateFact(fact.id, { objectifiedName: trimmed })
  }, [nameDraft, fact.id, fact._fb, store])

  useEffect(() => {
    if (editingName && nameInputRef.current) {
      nameInputRef.current.focus()
      nameInputRef.current.select()
    }
  }, [editingName])

  const commitRefModeEdit = useCallback(() => {
    setEditingRefMode(false)
    store.updateFact(fact.id, { objectifiedRefMode: refModeDraft.trim() })
    window.getSelection()?.removeAllRanges()
    setTimeout(() => window.getSelection()?.removeAllRanges(), 0)
  }, [refModeDraft, fact.id, store])

  const commitReadingEdit = useCallback(() => {
    const parts = readingDraft.map(p => p.trim())
    while (parts.length < fact.arity + 1) parts.push('')
    parts.length = fact.arity + 1
    if (fact._implicit) {
      if (editingReadingIsReverse) {
        store.updateAlternativeReading(fact._parentFactId, [1, 0], parts, fact._implicitRoleIndex)
      } else {
        store.updateImplicitLink(fact._parentFactId, fact._implicitRoleIndex, { readingParts: parts })
      }
    } else {
      if (editingReadingIsReverse) {
        store.updateAlternativeReading(fact.id, [1, 0], parts)
      } else {
        store.updateFact(fact.id, { readingParts: parts })
      }
    }
    setEditingReading(false)
  }, [readingDraft, editingReadingIsReverse, fact.arity, fact.id, fact._implicit, fact._parentFactId, fact._implicitRoleIndex, store])

  useEffect(() => {
    if (editingRefMode && refModeInputRef.current) {
      refModeInputRef.current.focus()
      refModeInputRef.current.select()
    }
  }, [editingRefMode])

  // Commit reading edit when user clicks outside the foreignObject
  useEffect(() => {
    if (!editingReading) return
    const onDown = (e) => { if (!e.target.closest?.('foreignObject')) commitReadingEdit() }
    window.addEventListener('mousedown', onDown, true)
    return () => window.removeEventListener('mousedown', onDown, true)
  }, [editingReading, commitReadingEdit])

  // Commit name/refMode/reading edits when the fact is deselected
  useEffect(() => {
    if (!isSelected && editingName) commitNameEdit()
    if (!isSelected && editingRefMode) commitRefModeEdit()
    if (!isSelected && editingReading) commitReadingEdit()
  }, [isSelected])  // eslint-disable-line react-hooks/exhaustive-deps

  // Commit name edit when user clicks outside the foreignObject
  useEffect(() => {
    if (!editingName) return
    const onDown = (e) => { if (!e.target.closest?.('foreignObject')) commitNameEdit() }
    window.addEventListener('mousedown', onDown, true)
    return () => window.removeEventListener('mousedown', onDown, true)
  }, [editingName, commitNameEdit])

  // Commit ref-mode edit when user clicks outside the foreignObject
  useEffect(() => {
    if (!editingRefMode) return
    const onDown = (e) => { if (!e.target.closest?.('foreignObject')) commitRefModeEdit() }
    window.addEventListener('mousedown', onDown, true)
    return () => window.removeEventListener('mousedown', onDown, true)
  }, [editingRefMode, commitRefModeEdit])

  // Stage-1 frequency: tool is active but no construction started yet → fact is selectable candidate
  const isFrequencyCandidate = isFrequencyTool && !store.frequencyConstruction && !fact._implicit
  const isAdjFact = false  // no adjacent-fact dimming in new query model
  // Colours set by the fact type's groups, and a role's own groups for its
  // box (utils/groups.js); any highlight takes precedence.
  const gs = groupStyle(store.groups, fact.id)
  const roleGs = (ri) => {
    const r = groupStyle(store.groups, fact.roles[ri]?.id)
    // An objectified fact's fill goes on its frame, not on its role boxes.
    const own = fact.objectified && gs?.fill ? { ...gs, fill: undefined } : gs
    return r || own ? { ...own, ...r } : undefined
  }
  const roleStroke    = isFactSelected               ? 'var(--accent)'
    : (isDraftFrom && fact.objectified)              ? 'var(--col-subtype)'
    : gs?.graphics ?? gs?.outline                    ?? 'var(--col-fact)'
  const roleStrokeW   = isFactSelected ? ROLE_STROKE + 1 : (isDraftFrom && fact.objectified) ? ROLE_STROKE + 1 : ROLE_STROKE
  const gc = store.sequenceConstruction
  const gcConstraint = gc ? store.constraints.find(c => c.id === gc.constraintId) : null
  const isVcConstruction = gcConstraint?.constraintType === 'valueComparison'

  // Helper: is a role connected to a value type?
  const isVrEligibleRole = (role) => {
    if (!role.objectTypeId) return false
    const ot = store.objectTypes.find(o => o.id === role.objectTypeId)
    return !!ot && ot.kind === 'value'
  }

  const vcEligibleRoles = isVcConstruction ? new Set(
    fact.roles.flatMap((role, ri) => isVrEligibleRole(role) ? [ri] : [])
  ) : null

  // A role box a click would pick for the constraint being built (or start one
  // with): tinted, and the only thing that gets the dashed hover ring.
  const pickCandidateRole = (ri) => {
    if (fact._implicit || inQueryEdit) return false
    if (inConstruction || inFrequencyConstruction) return true
    if (store.uniquenessConstruction || store.frequencyConstruction) return false
    if (gc) return isVcConstruction ? vcEligibleRoles.has(ri) : true
    return isUniquenessTool || isFrequencyTool || store.tool === 'toggleMandatory'
  }

   const isRoleCandidate = (isAssignTool && !isAssigning) || store.tool === 'toggleMandatory' || isUniquenessTool
    || isFrequencyCandidate  // stage 1: all facts' roles are candidate (drives cursor)
    || (!!gc && !isVcConstruction)

  // Roles eligible for a value range constraint: connected to a value type or entity with a reference mode
  const vrEligibleRoles = isRoleValueTool ? new Set(
    fact.roles.flatMap((role, ri) => isVrEligibleRole(role) ? [ri] : [])
  ) : null
  const getRoleCursor = (ri, roleSelected) => {
    if (fact._implicit) {
      if (store.sequenceConstruction) return 'not-allowed'
      if (store.tool === 'connectConstraint') return ri === 0 ? 'pointer' : 'not-allowed'
      return isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab'
    }
    if (isSubtypeTool && fact.objectified) return subtypeKindMismatch ? 'not-allowed' : 'cell'
    if (isElementSelecting(store.tool, store.sequenceConstruction)) {
      if (store.sequenceConstruction) return 'pointer'
      if (store.tool === 'toggleMandatory') return 'pointer'
      if (isUniquenessTool || isFrequencyTool) return 'pointer'
      if (isRoleValueTool) return vrEligibleRoles.has(ri) ? 'pointer' : 'not-allowed'
      if (isCrTool) return 'pointer'
      if (isAssignTool) return 'pointer'
      if (isSubtypeTool) return fact.objectified ? (subtypeKindMismatch ? 'not-allowed' : 'pointer') : 'not-allowed'
      if (store.tool === 'connectConstraint') return 'pointer'
      return 'not-allowed'
    }
    if (isAssignTool || inConstruction || (!!store.sequenceConstruction && !isVcConstruction) || roleSelected) return 'crosshair'
    if (isVcConstruction && !vcEligibleRoles.has(ri)) return 'not-allowed'
    if (isVcConstruction) return 'crosshair'
    return 'grab'
  }
  const roleInQueryPattern = (ri) => !!queryHighlightRoles?.has(ri)
  const isVertical = fact.orientation === 'vertical'

  // Implied internal constraints derived from each preferred uniqueness:
  // the role NOT covered by the preferred UC gets an implied unary UC + mandatory.
  // Only rendered when no real unary UC already covers that role.
  // Skipped for implicit-link synthetic facts — the inspector lookup uses the
  // parent fact id, so implied selection wouldn't resolve correctly here.
  // Computed before level assignment so that implied roles can influence hasUnary.
  const impliedRoles = impliedUnaryRoles(fact, store)

  // ── Uniqueness bar level assignment ────────────────────────────────────────
  // The uniqueness array is kept sorted in the store (ascending role count),
  // so level assignment here is simply positional. Among bars of one length a
  // new one goes first, nearest the role boxes, as in NORMA (an import keeps
  // NORMA's stacking).
  // Implied unary UCs are treated as if explicitly specified for level purposes,
  // so that explicit multi-role UCs are pushed to higher levels and don't overlap.
  const { levels, multiCount } = uniquenessLevels(fact, impliedRoles.length > 0)
  const ifItems = fact.internalFrequency || []

  const INSET = BAR_H   // NORMA leaves a pen width between a bar's end and the role box's edge
  const FONT = DIAGRAM_FONT
  const barsBelow = !!fact.uniquenessBelow
  // Compute which sides have external-constraint rakes so bars can be shifted only when needed.
  // The zone grows with rake count so the innermost bar always clears the outermost rake.
  const rakeCounts  = rakeCountsForFact(fact, visibleConstraints ?? store.constraints)
  const rakeCount_h = barsBelow ? rakeCounts.B : rakeCounts.T
  const rakeCount_v = barsBelow ? rakeCounts.L : rakeCounts.R
  // On the bar side use BAR_SIDE_COMFORT (tighter) so the bars sit close to the rakes.
  const rakeZone_h  = rakeCount_h > 0 ? RAKE_TOOTH + (rakeCount_h - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT : 0
  const rakeZone_v  = rakeCount_v > 0 ? RAKE_TOOTH + (rakeCount_v - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT : 0
  // When rakes are on the bar side the rakeZone already ends close to the first bar;
  // no additional margin is needed.
  const effBarMargin_h = barMarginWith(rakeZone_h)
  const effBarMargin_v = barMarginWith(rakeZone_v)
  const preferredKeys = new Set((fact.preferredUniqueness || []).map(pu => JSON.stringify([...pu].sort((a, b) => a - b))))
  // The uniqueness constraint that identifies the objectified fact type is
  // not drawn double (that says it identifies the player of the role it
  // leaves out, as without objectification) but gets a solid stub from the
  // middle of the bar to the frame (Jan, 2026-11-16; NORMA draws it double).
  const objectifiedKey = fact.objectified && !fact._implicit && !fact.displayAsObjectType && Array.isArray(fact.objectifiedIdentifier)
    ? JSON.stringify([...fact.objectifiedIdentifier].sort((a, b) => a - b)) : null
  const identifiesObjectification = (uRoles) => objectifiedKey != null && objectifiedKey === JSON.stringify([...uRoles].sort((a, b) => a - b))
  // Deontic uniqueness constraints are drawn in blue with a small circle at
  // the start of the bar, as in NORMA.
  const deonticKeys = new Set((fact.deonticUniqueness || []).map(du => JSON.stringify([...du].sort((a, b) => a - b))))
  const isDeonticUC = (uRoles) => deonticKeys.has(JSON.stringify([...uRoles].sort((a, b) => a - b)))
  if (fact._implicit) {
    const il = store.facts.find(f => f.id === fact._parentFactId)?.implicitLinks?.find(il => il.roleIndex === fact._implicitRoleIndex)
    if (Array.isArray(il?.preferredUniqueness)) {
      il.preferredUniqueness.forEach(pu => preferredKeys.add(JSON.stringify([...pu].sort((a, b) => a - b))))
    }
  }
  const pIndices = fact.uniqueness
    .map((u, idx) => ({ idx, key: JSON.stringify([...u.roles].sort((a, b) => a - b)) }))
    .filter(({ key }) => preferredKeys.has(key))
    .map(({ idx }) => idx)
  const pLevels = pIndices.map(idx => levels[idx])
  const minPLevel = pLevels.length > 0 ? Math.min(...pLevels) : -1

  // Bar coordinate helpers
  const barY_h = (level) => barsBelow
    ? topY + ROLE_H + effBarMargin_h + rakeZone_h + BAR_SPACING * (level + 1) - BAR_H / 2
    : topY - effBarMargin_h - rakeZone_h - BAR_SPACING * (level + 1) + BAR_H / 2

  // Adjust barY to keep the preferred bar's inner line at the original position,
  // and shift bars further from role boxes (above the preferred) by the same amount.
  const adjustedBarY = (level, isThisPreferred) => {
    if (minPLevel < 0) return barY_h(level)
    const isAbove = level > minPLevel  // further from role boxes in both orientations
    // Bars above shift by 2×PREF_OFFSET so their gap from the preferred outer line
    // equals the normal BAR_SPACING; the preferred bar itself shifts by 1×PREF_OFFSET.
    const shiftCount = (isAbove ? 2 : 0) + (isThisPreferred ? 1 : 0)
    const dir = barsBelow ? 1 : -1  // positive = away from role boxes
    return barY_h(level) + dir * PREF_OFFSET * shiftCount
  }

  // How far the drawing reaches beyond the role boxes on each side (T, B for
  // a horizontal fact type, L, R for a vertical one). stackOn is the distance
  // from the role boxes' edge to the outermost bar's outer edge or past the
  // outermost rake (with BAR_SIDE_COMFORT), as nestedFactBounds counts it;
  // inkOn is how far ink reaches: a preferred identifier's outer line lies
  // 2 × PREF_OFFSET beyond its bar, a rake spine has a pen, and with nothing
  // on a side the role boxes' own pen.
  const hasAnyBar_rd = fact.uniqueness.length > 0 || impliedRoles.length > 0
  const barSideOf = isVertical ? (barsBelow ? 'L' : 'R') : (barsBelow ? 'B' : 'T')
  const stackOn = {}, inkOn = {}
  for (const side of ['T', 'B', 'L', 'R']) {
    const barSide = hasAnyBar_rd && side === barSideOf
    const rakes = rakeCounts[side]
    const sideV = side === 'L' || side === 'R'
    stackOn[side] = barSide
      ? (sideV ? effBarMargin_v + rakeZone_v : effBarMargin_h + rakeZone_h) + BAR_SPACING * (multiCount + 1)
      : rakes > 0 ? RAKE_TOOTH + (rakes - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT : 0
    inkOn[side] = barSide ? stackOn[side] + (minPLevel >= 0 ? 2 * PREF_OFFSET : 0)
      : rakes > 0 ? stackOn[side] - BAR_SIDE_COMFORT + RAKE_PEN / 2
      : ROLE_STROKE / 2
  }

  // ── Horizontal helpers ─────────────────────────────────────────────────────
  function buildRuns(uRoles, level, ui, deontic = false) {
    const dro = displayRoleOrder(fact)
    const posSet = new Set(uRoles.map(ri => dro.indexOf(ri)))
    const minPos = Math.min(...posSet)
    const maxPos = Math.max(...posSet)
    const barY    = barY_h(level)
    const spanX1  = startX + minPos * (ROLE_W + ROLE_GAP)
    const spanX2  = startX + maxPos * (ROLE_W + ROLE_GAP) + ROLE_W
    const runs    = []
    let runStart  = minPos
    let runSolid  = posSet.has(minPos)
    for (let pi = minPos + 1; pi <= maxPos + 1; pi++) {
      const solid = pi <= maxPos ? posSet.has(pi) : null
      if (solid !== runSolid || pi > maxPos) {
        let x1 = startX + runStart * (ROLE_W + ROLE_GAP)
        let x2 = startX + (pi - 1) * (ROLE_W + ROLE_GAP) + ROLE_W
        if (x1 === spanX1) x1 += INSET
        if (x2 === spanX2) x2 -= INSET
        runs.push({ x1, x2, solid: runSolid, key: `${ui}-${runStart}` })
        runStart = pi
        runSolid = solid
      }
    }
    // A deontic bar starts with a small circle; the first run makes room for it.
    let dot = null
    if (deontic && runs.length) {
      dot = { cx: runs[0].x1 + DEONTIC_R, cy: barY }
      runs[0] = { ...runs[0], x1: runs[0].x1 + 2 * DEONTIC_R + 1 }
    }
    return { barY, runs, dot }
  }

  // ── Vertical helpers ───────────────────────────────────────────────────────
  const totalH_v  = n * ROLE_W + (n - 1) * ROLE_GAP
  const startY_v  = fact.y - totalH_v / 2
  const leftX_v   = fact.x - ROLE_H / 2

  const barX_v = (level) => barsBelow
    ? leftX_v - effBarMargin_v - rakeZone_v - BAR_SPACING * (level + 1) + BAR_H / 2
    : leftX_v + ROLE_H + effBarMargin_v + rakeZone_v + BAR_SPACING * (level + 1) - BAR_H / 2

  // Adjust barX similarly: inner line of preferred stays put; bars further away shift outward.
  const adjustedBarX = (level, isThisPreferred) => {
    if (minPLevel < 0) return barX_v(level)
    const isAbove = level > minPLevel
    const shiftCount = (isAbove ? 2 : 0) + (isThisPreferred ? 1 : 0)
    const dir = barsBelow ? -1 : 1  // barsBelow=false → bars right (+X); barsBelow=true → bars left (-X)
    return barX_v(level) + dir * PREF_OFFSET * shiftCount
  }

  function buildRunsV(uRoles, level, ui, deontic = false) {
    const dro = displayRoleOrder(fact)
    const posSet = new Set(uRoles.map(ri => dro.indexOf(ri)))
    const minPos   = Math.min(...posSet)
    const maxPos   = Math.max(...posSet)
    const barX    = barX_v(level)
    const spanY1  = startY_v + minPos * (ROLE_W + ROLE_GAP)
    const spanY2  = startY_v + maxPos * (ROLE_W + ROLE_GAP) + ROLE_W
    const runs    = []
    let runStart  = minPos
    let runSolid  = posSet.has(minPos)
    for (let pi = minPos + 1; pi <= maxPos + 1; pi++) {
      const solid = pi <= maxPos ? posSet.has(pi) : null
      if (solid !== runSolid || pi > maxPos) {
        let y1 = startY_v + runStart * (ROLE_W + ROLE_GAP)
        let y2 = startY_v + (pi - 1) * (ROLE_W + ROLE_GAP) + ROLE_W
        if (y1 === spanY1) y1 += INSET
        if (y2 === spanY2) y2 -= INSET
        runs.push({ y1, y2, solid: runSolid, key: `${ui}-${runStart}` })
        runStart = pi
        runSolid = solid
      }
    }
    let dot = null
    if (deontic && runs.length) {
      dot = { cx: barX, cy: runs[0].y1 + DEONTIC_R }
      runs[0] = { ...runs[0], y1: runs[0].y1 + 2 * DEONTIC_R + 1 }
    }
    return { barX, runs, dot }
  }

  // Shared bar click handler
  const barClickHandler = (ui) => (e) => {
    e.stopPropagation()
    if (isConnectorTool || store.sequenceConstruction) {
      const wasConnect = store.tool === 'connectConstraint'
      store.abandonSequenceConstruction()
      if (wasConnect) store.clearSelection()
      store.setTool('select')
      return
    }
    if (inConstruction && store.uniquenessConstruction?.uIndex === ui) {
      store.commitUniquenessConstruction()
      return
    }
    if (fact._implicit) {
      store.selectImplicitLinkUniqueness(fact._parentFactId, fact._implicitRoleIndex, ui)
      return
    }
    store.selectUniqueness(fact.id, ui, occurrenceId ?? null)
  }

  const barDoubleClickHandler = (ui) => (e) => {
    e.stopPropagation()
    if (fact._implicit) return
    store.startUniquenessEdit(fact.id, ui)
  }

  // ── Reading text builder ───────────────────────────────────────────────────
  function renderReading() {
    const otMap = Object.fromEntries(store.objectTypes.map(o => [o.id, o]))
    const nestedMap = Object.fromEntries(store.facts.filter(f => f.objectified).map(f => [f.id, f]))

    const hasContent = (parts) => parts && parts.some(p => p?.trim())

    // The preferred reading of each role order that has one with content (a
    // role order may have several readings; the diagram shows the first).
    const readingsWithContent = preferredReadings([
      ...(hasContent(fact.readingParts) ? [{ roleOrder: Array.from({ length: fact.arity }, (_, i) => i), parts: fact.readingParts, isDefault: true }] : []),
      ...(fact.alternativeReadings || []).filter(alt => hasContent(alt.parts)).map(alt => ({ roleOrder: alt.roleOrder, parts: alt.parts, isDefault: false })),
    ])

    const dro = displayRoleOrder(fact)
    const defaultOrder = Array.from({ length: fact.arity }, (_, i) => i)
    const reverseOrder = [...dro].reverse()

    let text
    let onlyReading = null

    if (fact.arity === 2) {
      // Binary: forward = reading matching role box order, reverse = matching reversed order
      if (readingsWithContent.length === 1) {
        onlyReading = readingsWithContent[0]
        let raw = JSON.stringify(onlyReading.roleOrder) === JSON.stringify(dro)
          ? buildDisplayReading(onlyReading.parts, fact.arity)
          : buildShownReading(onlyReading.parts, onlyReading.roleOrder, fact, otMap, nestedMap)
        const showTriangle = JSON.stringify(onlyReading.roleOrder) !== JSON.stringify(dro)
        text = showTriangle ? ((isVertical ? '▲ ' : '◀ ') + raw) : raw
      } else {
        const forwardParts = readingsWithContent.find(r => JSON.stringify(r.roleOrder) === JSON.stringify(dro))
        const forwardReading = forwardParts
          ? (JSON.stringify(forwardParts.roleOrder) === JSON.stringify(defaultOrder)
            ? buildDisplayReading(forwardParts.parts, fact.arity)
            : buildShownReading(forwardParts.parts, forwardParts.roleOrder, fact, otMap, nestedMap))
          : ''

        const displayMode = fact.readingDisplay || 'forward'
        text = forwardReading

        if (displayMode === 'both' || displayMode === 'reverse') {
          const reverseReadingEntry = readingsWithContent.find(r => JSON.stringify(r.roleOrder) === JSON.stringify(reverseOrder))
          const reverseReading = reverseReadingEntry
            ? (JSON.stringify(reverseOrder) === JSON.stringify(defaultOrder)
              ? buildDisplayReading(reverseReadingEntry.parts, 2)
              : buildShownReading(reverseReadingEntry.parts, reverseReadingEntry.roleOrder, fact, otMap, nestedMap))
            : ''
          if (displayMode === 'both') {
            text = [forwardReading, reverseReading].filter(Boolean).join(' / ')
          } else {
            text = reverseReading ? ((isVertical ? '▲ ' : '◀ ') + reverseReading) : ''
          }
        }
      }
    } else {
      // N-ary: use readingOrder to pick which reading to show
      const showOrder = fact.readingOrder || defaultOrder
      const selectedReading = readingsWithContent.find(r => JSON.stringify(r.roleOrder) === JSON.stringify(showOrder))
        ?? readingsWithContent[0]
      if (selectedReading) {
        onlyReading = selectedReading
        text = JSON.stringify(selectedReading.roleOrder) === JSON.stringify(defaultOrder)
          ? buildDisplayReading(selectedReading.parts, fact.arity)
          : buildShownReading(selectedReading.parts, selectedReading.roleOrder, fact, otMap, nestedMap)
      }
    }

    // Readings not yet in the view language: the base readings, grey and italic.
    const readingFallback = readingsWithContent.length > 0 && readingsWithContent.every(r => isFallbackReading(fact, r.roleOrder, r.parts))

    // The mark of a derived (*) or semi-derived (+) fact type follows the reading.
    const dmark = fact._implicit ? '' : factDerivationMark(fact)
    if (!text && !dmark && !editingReading) return null

    const topStackH_rd = stackOn.T, botStackH_rd = stackOn.B

    const AUTO_DX = (() => {
      if (!isVertical) return 0
      const tw = measureDiagramText(text, LABEL_SIZE)
      if (fact.objectified) {
        const bounds = nestedFactBounds(fact, nestedRakePad)
        return fact.readingAbove
          ? bounds.right - fact.x + tw / 2 + 10
          : bounds.left  - fact.x - tw / 2 - 10
      }
      if (fact.readingAbove) {
        // Reading to the right — stack is on the right side
        const rightStackW = stackOn.R
        return ROLE_H / 2 + rightStackW + tw / 2 + 10
      } else {
        // Reading to the left — stack is on the left side
        const leftStackW = stackOn.L
        return -(ROLE_H / 2 + leftStackW + tw / 2 + 10)
      }
    })()
    const AUTO_DY = isVertical ? 0
      : fact.readingAbove
        ? fact.objectified
          ? nestedFactBounds(fact, nestedRakePad).top    - fact.y - OT_STROKE / 2 - READING_Y_ABOVE
          : -(ROLE_H / 2 + inkOn.T + READING_Y_ABOVE)
        : fact.objectified
          ? nestedFactBounds(fact, nestedRakePad).bottom - fact.y + OT_STROKE / 2 + READING_Y_BELOW
          : ROLE_H / 2 + inkOn.B + READING_Y_BELOW
    const defaultOff = { dx: AUTO_DX, dy: AUTO_DY }
    const storedOff = fact.readingAbove ? fact.readingOffsetAbove : fact.readingOffsetBelow
    const off = readingLive ?? (storedOff ?? defaultOff)
    const tx = fact.x + off.dx
    const ty = fact.y + off.dy
    const isDraggingReading = !!readingLive

    if (editingReading) {
      const subscriptNums = ['₀','₁','₂','₃','₄','₅','₆','₇','₈','₉']
      const nameOccurrences = new Map()
      const defaultOrder = Array.from({ length: fact.arity }, (_, k) => k)
      for (const ri of defaultOrder) {
        const oid = fact.roles?.[ri]?.objectTypeId
        const ot  = otMap?.[oid]
        const nf  = nestedMap?.[oid]
        const name = ot?.name ?? nf?.objectifiedName ?? '?'
        const prev = nameOccurrences.get(name) ?? []
        prev.push({ ri, idx: prev.length })
        nameOccurrences.set(name, prev)
      }
      const roleNamesW = (() => {
        let total = 0
        for (let i = 0; i < fact.arity; i++) {
          const oid = fact.roles[i]?.objectTypeId
          const ot  = otMap?.[oid]
          const nf  = nestedMap?.[oid]
          const name = ot?.name ?? nf?.objectifiedName ?? '?'
          total += measureDiagramText(name + '₉', LABEL_SIZE, 700) + 8
        }
        return total
      })()
      const W = Math.max(120,
        readingDraft.reduce((s, seg) => s + segmentInputWidth(seg, LABEL_SIZE), 0)
        + roleNamesW + 10)
      const H = Math.ceil(LABEL_SIZE * 1.5)
      return (
        <foreignObject x={tx - W / 2} y={ty - H / 2} width={W} height={H}>
          <div style={{ display:'flex', alignItems:'center', height:'100%', background:'#fff',
            border:'1px solid var(--accent)', borderRadius:3, padding:'0 4px', boxSizing:'border-box' }}>
            {readingDraft.map((seg, i) => (
              <React.Fragment key={i}>
                <input
                  // eslint-disable-next-line jsx-a11y/no-autofocus
                  autoFocus={i === 0}
                  value={seg}
                  onChange={e => { const v = e.target.value; setReadingDraft(prev => { const next = [...prev]; next[i] = v; return next }) }}
                  onBlur={() => { setTimeout(() => { if (!document.activeElement?.closest?.('foreignObject')) commitReadingEdit() }, 0) }}
                  onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); commitReadingEdit() } if (e.key === 'Escape') { e.stopPropagation(); setEditingReading(false) } }}
                  onMouseDown={e => e.stopPropagation()}
                  style={{ width: segmentInputWidth(seg, LABEL_SIZE), minWidth: 0, flexShrink: 0, border:'none',
                    outline:'1px dotted var(--border)', background:'#fef6ec', color:'var(--ink-2)',
                    fontSize:LABEL_SIZE, fontFamily:FONT, textAlign:'center',
                    padding:'0', boxSizing:'border-box' }}
                />
                {i < fact.arity && (() => {
                  const oid = fact.roles[i]?.objectTypeId
                  const ot  = otMap?.[oid]
                  const nf  = nestedMap?.[oid]
                  const name = ot?.name ?? nf?.objectifiedName ?? '?'
                  let displayName = name
                  const occ = nameOccurrences.get(name)
                  if (occ && occ.length > 1) {
                    const occIdx = occ.find(o => o.ri === i)?.idx ?? 0
                    const subscript = occIdx + 1 < 10 ? subscriptNums[occIdx + 1] : `(${occIdx + 1})`
                    displayName = `${name}${subscript}`
                  }
                  return (
                    <span style={{ userSelect:'none', pointerEvents:'none', color:'var(--col-constraint)',
                      fontWeight:700, fontSize:LABEL_SIZE, fontFamily:FONT, padding:'0 4px', flexShrink:0 }}>{displayName}</span>
                  )
                })()}
              </React.Fragment>
            ))}
          </div>
        </foreignObject>
      )
    }

    return (
      <text data-look="reading" data-occ={occurrenceId} x={tx} y={ty} textAnchor="middle" dominantBaseline="middle"
        fontSize={LABEL_SIZE} fill={readingFallback ? 'var(--ink-muted)' : gs?.floating ?? gs?.text ?? 'var(--dg-text)'} fontStyle={readingFallback ? 'italic' : undefined} fontFamily={FONT}
        style={{ cursor: isDraggingReading ? 'grabbing' : isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab', userSelect: 'none', pointerEvents: inQueryEdit ? 'none' : undefined }}
        onMouseDown={e => {
          e.stopPropagation()
          readingWasDragged.current = false
          readingDragRef.current = { startX: e.clientX, startY: e.clientY, origDx: off.dx, origDy: off.dy }
          setReadingLive({ dx: off.dx, dy: off.dy })
        }}
        onClick={e => {
          e.stopPropagation()
          if (readingWasDragged.current) { readingWasDragged.current = false; return }
          if (fact._implicit) {
            store.selectImplicitLink(fact._parentFactId, fact._implicitRoleIndex)
          } else {
            store.select(fact.id, 'fact', occurrenceId ?? null)
          }
        }}
        onDoubleClick={e => {
          e.stopPropagation()
          if (store.sequenceConstruction || inConstruction || inFrequencyConstruction) return
          if (onlyReading) {
            setReadingDraft(Array.from({ length: fact.arity + 1 }, (_, i) => onlyReading.parts[i] ?? ''))
            const isReverse = onlyReading.roleOrder?.length === 2 && onlyReading.roleOrder[0] === 1 && onlyReading.roleOrder[1] === 0
            setEditingReadingIsReverse(isReverse)
          } else {
            const displayMode = fact.arity === 2 ? (fact.readingDisplay || 'forward') : 'forward'
            let isReverse = displayMode === 'reverse'
            if (displayMode === 'both') {
              const ctm = e.currentTarget.ownerSVGElement?.getScreenCTM()
              const worldClickX = ctm ? (e.clientX - ctm.e) / ctm.a : e.clientX
              isReverse = worldClickX > tx
            }
            if (isReverse) {
              const reverseAlt = (fact.alternativeReadings || []).find(
                r => r.roleOrder.length === 2 && r.roleOrder[0] === 1 && r.roleOrder[1] === 0
              )
              const existing = reverseAlt?.parts || []
              setReadingDraft(Array.from({ length: fact.arity + 1 }, (_, i) => existing[i] ?? ''))
            } else {
              const existing = fact.readingParts || []
              setReadingDraft(Array.from({ length: fact.arity + 1 }, (_, i) => existing[i] ?? ''))
            }
            setEditingReadingIsReverse(isReverse)
          }
          setEditingReading(true)
        }}>
        {text}
        {dmark && (text ? ' ' : '')}
        {/* + sits on the baseline, so raise it to match the * of a derived fact type. */}
        {dmark === '+' ? <tspan baselineShift="super" fontSize={LABEL_SIZE * 0.75}>+</tspan> : dmark}
      </text>
    )
  }

  // ── VR annotation helpers ─────────────────────────────────────────────────
  // A role's value range sits READING_GAP beyond what is drawn on the side
  // above the roles (left of a vertical fact type), a cardinality range below
  // (right): bars, rakes and a reading in its default place.
  const readingDrawn = [fact.readingParts, ...(fact.alternativeReadings ?? []).map(r => r.parts)]
    .some(parts => parts?.some(p => p?.trim()))
  const roleRangeOffset = (text, cardinality) => {
    if (isVertical) {
      const tw = measureVrText(text)
      return cardinality
        ? { dx: ROLE_H / 2 + inkOn.R + READING_GAP + tw / 2, dy: 0 }
        : { dx: -(ROLE_H / 2 + inkOn.L + READING_GAP + tw / 2), dy: 0 }
    }
    if (cardinality) {
      const reading = readingDrawn && !fact.readingAbove && !fact.readingOffsetBelow
      const ink = inkOn.B + (reading ? READING_Y_BELOW + READING_DESC_BELOW + READING_GAP : 0)
      return { dx: 0, dy: ROLE_H / 2 + ink + READING_GAP + RANGE_ABOVE }
    }
    const reading = readingDrawn && fact.readingAbove && !fact.readingOffsetAbove
    const ink = inkOn.T + (reading ? READING_Y_ABOVE + READING_CAP_ABOVE + READING_GAP : 0)
    return { dx: 0, dy: -(ROLE_H / 2 + ink + READING_GAP + RANGE_BELOW) }
  }
  // Inside an objectified fact type's outline the old places stay.
  const VR_DEFAULT = isVertical ? { dx: -50, dy: 0 } : VR_DEFAULT_OFFSET
  const CR_DEFAULT = isVertical ? { dx: 50, dy: 0 } : { dx: 0, dy: 50 }

  // Arrow keys move a selected range or frequency marker of this fact type
  // from where it is drawn (useLabelNudge).
  const nudgeRef = useRef(null)
  nudgeRef.current = (s, dx, dy) => {
    if (fact._implicit) return
    const by = (off) => ({ dx: off.dx + dx, dy: off.dy + dy })
    const si = s.selectedInternalFrequency
    if (si?.factId === fact.id) {
      const item = ifItems.find(i => i.id === si.ifId)
      if (item && item.x != null && item.y != null) s.updateInternalFrequency(fact.id, item.id, { x: item.x + dx, y: item.y + dy })
    }
    const sv = s.selectedValueRange, sc = s.selectedCardinalityRange
    if (sv?.factId === fact.id && sv.roleIndex != null) {
      const ri = sv.roleIndex, role = fact.roles[ri], vr = formatValueRange(role?.valueRange)
      if (vr) s.updateValueRangeOffset(fact.id, ri, by(fact.valueRangeOffsets?.[ri] ?? role.valueRangeOffset ?? (fact.objectified ? VR_DEFAULT : roleRangeOffset(vr, false))))
    }
    if (sc?.factId === fact.id && sc.roleIndex != null) {
      const ri = sc.roleIndex, role = fact.roles[ri], cr = formatCardinalityRange(role?.cardinalityRange)
      if (cr) s.updateCardinalityRangeOffset(fact.id, ri, by(fact.cardinalityRangeOffsets?.[ri] ?? role.cardinalityRangeOffset ?? (fact.objectified ? CR_DEFAULT : roleRangeOffset(cr, true))))
    }
    if (fact.objectified && (sv?.nestedFactId === fact.id || sc?.nestedFactId === fact.id)) {
      const nb = nestedFactBounds(fact, nestedRakePad)
      const W = nb.right - nb.left, H = nb.bottom - nb.top
      const vr = sv?.nestedFactId === fact.id && fact.objectifiedRefMode && fact.objectifiedRefMode !== 'none' && formatValueRange(fact.valueRange)
      if (vr) s.updateFact(fact.id, { valueRangeOffset: by(fact.valueRangeOffset ?? defaultRangeOffset(W, H, vr)) })
      const cr = sc?.nestedFactId === fact.id && formatCardinalityRange(fact.cardinalityRange)
      if (cr) s.updateFact(fact.id, { cardinalityRangeOffset: by(fact.cardinalityRangeOffset ?? defaultRangeOffset(W, H, cr, true)) })
    }
  }
  useLabelNudge(nudgeRef)

  function vrConnPoint(ri, textX, textY) {
    const dro = displayRoleOrder(fact)
    const pi = dro.indexOf(ri)
    if (isVertical) {
      const roleTopY = startY_v + pi * (ROLE_W + ROLE_GAP)
      const roleCY   = roleTopY + ROLE_W / 2
      const dxT = textX - fact.x, dyT = textY - roleCY
      const angle = Math.atan2(dyT, dxT), abs = Math.abs(angle)
      if (abs < Math.PI / 4)              return { x: leftX_v + ROLE_H, y: roleCY }  // E
      if (abs > 3 * Math.PI / 4)          return { x: leftX_v,          y: roleCY }  // W
      if (angle < 0)                       return { x: fact.x,           y: roleTopY }         // N
      return                                      { x: fact.x,           y: roleTopY + ROLE_W } // S
    }
    const roleCX = startX + pi * (ROLE_W + ROLE_GAP) + ROLE_W / 2
    const rx = startX + pi * (ROLE_W + ROLE_GAP)
    const dxT = textX - roleCX, dyT = textY - fact.y
    const angle = Math.atan2(dyT, dxT), abs = Math.abs(angle)
    if (abs < Math.PI / 4)              return { x: rx + ROLE_W, y: fact.y }  // E
    if (abs > 3 * Math.PI / 4)          return { x: rx,          y: fact.y }  // W
    if (angle < 0)                       return { x: roleCX,      y: topY }           // N
    return                                      { x: roleCX,      y: topY + ROLE_H }  // S
  }

  // ── Rake padding for objectified facts ────────────────────────────────────────
  // When external-constraint connectors form rake heads next to the role boxes of an
  // objectified fact the outer entity box must be large enough to contain them.
  const nestedRakePad = nestedRakePadOf(fact, rakeCounts)

  // The stub from a bar that identifies the objectified fact type to the
  // frame on the bars' side: at the middle of the bar's solid runs, from the
  // bar's outer edge (a double bar's outer line) to the frame's edge.
  const identifierStub = (runs, at, isPreferred, sw, stroke) => {
    if (objectifiedKey == null) return null
    const solid = runs.filter(r => r.solid)
    if (!solid.length) return null
    const nb = nestedFactBounds(fact, nestedRakePad)
    const reach = (isPreferred ? PREF_OFFSET : 0) + sw / 2
    const common = { stroke, strokeWidth: STUB_W, 'data-look': 'identifier-stub', 'data-occ': occurrenceId }
    if (isVertical) {
      const y = (Math.min(...solid.map(r => r.y1)) + Math.max(...solid.map(r => r.y2))) / 2
      const x1 = barsBelow ? at - reach : at + reach
      const x2 = barsBelow ? nb.left : nb.right
      return <line {...common} x1={x1} y1={y} x2={x2} y2={y}/>
    }
    const x = (Math.min(...solid.map(r => r.x1)) + Math.max(...solid.map(r => r.x2))) / 2
    const y1 = barsBelow ? at + reach : at - reach
    const y2 = barsBelow ? nb.bottom : nb.top
    return <line {...common} x1={x} y1={y1} x2={x} y2={y2}/>
  }

  // ── Nested fact VR/CR annotations (computed here so they render outside the glow group) ──
  const nestedVrAnnotation = !fact.objectified ? null : (() => {
    const canHaveVr = !!fact.objectifiedRefMode && fact.objectifiedRefMode !== 'none'
    if (!canHaveVr) return null
    const vr = formatValueRange(fact.valueRange)
    if (!vr) return null
    const nb = nestedFactBounds(fact, nestedRakePad)
    const nbCx = (nb.left + nb.right) / 2
    const nbCy = (nb.top + nb.bottom) / 2
    const nbHW = (nb.right - nb.left) / 2
    const nbHH = (nb.bottom - nb.top) / 2
    const defaultOff = defaultRangeOffset(2 * nbHW, 2 * nbHH, vr)
    const off = nestedVrLive ?? (fact.valueRangeOffset ?? defaultOff)
    const tx = nbCx + off.dx
    const ty = nbCy + off.dy
    const dxL = tx - nbCx, dyL = ty - nbCy
    const tBox = (dxL === 0 && dyL === 0) ? 0
      : (Math.abs(dxL) * nbHH > Math.abs(dyL) * nbHW)
        ? nbHW / Math.abs(dxL) : nbHH / Math.abs(dyL)
    const connX = nbCx + dxL * tBox
    const connY = nbCy + dyL * tBox
    const halfW = measureVrText(vr) / 2 + VR_PAD_X
    const halfH = VR_FONT_SIZE / 2 + VR_PAD_Y
    const lineEnd = vrBoxEdge(tx, ty, halfW, halfH, connX, connY)
    return (() => {
        const nvDesc = { nestedFactId: fact.id }
        const isNvSelected = store.selectedValueRange?.nestedFactId === fact.id
        const nvFill = isNvSelected ? 'var(--accent)' : fact.valueRangeDeontic ? 'var(--col-deontic)' : 'var(--col-constraint)'
        return (
          <g key="nested-vr" className="selectable-group" style={{ filter: isNvSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined, pointerEvents: inQueryEdit ? 'none' : undefined }}>
            <line x1={connX} y1={connY} x2={lineEnd.x} y2={lineEnd.y}
              stroke={nvFill} strokeWidth={1.5}
              strokeDasharray="5 3" style={{ pointerEvents: 'none' }}/>
            <text x={tx} y={ty}
              textAnchor="middle" dominantBaseline="middle"
              fill={nvFill} fontSize={VR_FONT_SIZE} fontFamily={VR_FONT}
              style={{ cursor: nestedVrLive ? 'grabbing' : isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab', userSelect: 'none' }}
              onMouseDown={e => {
                e.stopPropagation()
                nestedVrWasDragged.current = false
                nestedVrDragRef.current = { startX: e.clientX, startY: e.clientY, origDx: off.dx, origDy: off.dy }
                setNestedVrLive({ dx: off.dx, dy: off.dy })
              }}
              onClick={e => {
                e.stopPropagation()
                if (nestedVrWasDragged.current) { nestedVrWasDragged.current = false; return }
                if (isNvSelected) store.deselectValueRange()
                else store.selectValueRange(nvDesc)
              }}
              onContextMenu={e => {
                e.preventDefault(); e.stopPropagation()
                store.selectValueRange(nvDesc)
                onNestedVrContextMenu?.(e)
              }}>
              {vr}
            </text>
            <rect className="hover-ring"
              x={tx - halfW - 3} y={ty - halfH - 3}
              width={halfW * 2 + 6} height={halfH * 2 + 6} rx={3}/>
          </g>
        )
      })()
  })()

  const nestedCrAnnotation = !fact.objectified ? null : (() => {
    const cr = formatCardinalityRange(fact.cardinalityRange)
    if (!cr) return null
    const nb = nestedFactBounds(fact, nestedRakePad)
    const nbCx = (nb.left + nb.right) / 2
    const nbCy = (nb.top + nb.bottom) / 2
    const nbHW = (nb.right - nb.left) / 2
    const nbHH = (nb.bottom - nb.top) / 2
    const defaultOff = defaultRangeOffset(2 * nbHW, 2 * nbHH, cr, true)
    const off = nestedCrLive ?? (fact.cardinalityRangeOffset ?? defaultOff)
    const tx = nbCx + off.dx
    const ty = nbCy + off.dy
    const dxL = tx - nbCx, dyL = ty - nbCy
    const tBox = (dxL === 0 && dyL === 0) ? 0
      : (Math.abs(dxL) * nbHH > Math.abs(dyL) * nbHW)
        ? nbHW / Math.abs(dxL) : nbHH / Math.abs(dyL)
    const connX = nbCx + dxL * tBox
    const connY = nbCy + dyL * tBox
    const halfW = measureVrText(cr) / 2 + VR_PAD_X
    const halfH = VR_FONT_SIZE / 2 + VR_PAD_Y
    const lineEnd = vrBoxEdge(tx, ty, halfW, halfH, connX, connY)
    return (() => {
        const ncDesc = { nestedFactId: fact.id }
        const isNcSelected = store.selectedCardinalityRange?.nestedFactId === fact.id
        const ncFill = isNcSelected ? 'var(--accent)' : fact.cardinalityRangeDeontic ? 'var(--col-deontic)' : 'var(--col-constraint)'
        return (
          <g key="nested-cr" className="selectable-group" style={{ filter: isNcSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined, pointerEvents: inQueryEdit ? 'none' : undefined }}>
            <line x1={connX} y1={connY} x2={lineEnd.x} y2={lineEnd.y}
              stroke={ncFill} strokeWidth={1.5}
              strokeDasharray="5 3" style={{ pointerEvents: 'none' }}/>
            <text x={tx} y={ty}
              textAnchor="middle" dominantBaseline="middle"
              fill={ncFill} fontSize={VR_FONT_SIZE} fontFamily={VR_FONT}
              style={{ cursor: nestedCrLive ? 'grabbing' : isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab', userSelect: 'none' }}
              onMouseDown={e => {
                e.stopPropagation()
                nestedCrWasDragged.current = false
                nestedCrDragRef.current = { startX: e.clientX, startY: e.clientY, origDx: off.dx, origDy: off.dy }
                setNestedCrLive({ dx: off.dx, dy: off.dy })
              }}
              onClick={e => {
                e.stopPropagation()
                if (nestedCrWasDragged.current) { nestedCrWasDragged.current = false; return }
                if (isNcSelected) store.deselectCardinalityRange()
                else store.selectCardinalityRange(ncDesc)
              }}
              onContextMenu={e => {
                e.preventDefault(); e.stopPropagation()
                store.selectCardinalityRange(ncDesc)
                onNestedCrContextMenu?.(e)
              }}>
              {cr}
            </text>
            <rect className="hover-ring"
              x={tx - halfW - 3} y={ty - halfH - 3}
              width={halfW * 2 + 6} height={halfH * 2 + 6} rx={3}/>
          </g>
        )
      })()
  })()

  // Drawn as an object type (NORMA's Display As Object Type): only the box
  // with the objectified name; its roles are not shown on this diagram.
  if (fact.objectified && fact.displayAsObjectType) {
    const { w, h } = collapsedObjectificationBox(fact)
    const col = isFactSelected ? 'var(--accent)' : isDraftFrom ? 'var(--col-subtype)' : gs?.outline ?? 'var(--col-entity)'
    const refText = store.showReferenceMode && fact.objectifiedRefMode && fact.objectifiedRefMode !== 'none' ? `(${fact.objectifiedRefMode})` : null
    const left = fact.x - w / 2
    const glyph = collapsedGlyphLayout(fact, w)
    const textX = left + glyph.textCx
    return (
      <g className="selectable-group" onMouseDown={handleMouseDown} onContextMenu={e => onContextMenu(e, occurrenceId ?? null)}
        style={{ cursor: 'grab' }} filter={isFactSelected || isDraftFrom ? 'url(#selectGlow)' : undefined}>
        <rect className="hover-ring" x={fact.x - w / 2 - 3} y={fact.y - h / 2 - 3} width={w + 6} height={h + 6}/>
        <rect data-look="outline" data-occ={occurrenceId} x={fact.x - w / 2} y={fact.y - h / 2} width={w} height={h} rx={OT_RADIUS}
          fill={gs?.fill ?? nsFill ?? '#ffffff'} stroke={col} strokeWidth={isFactSelected ? OT_STROKE + 1 : OT_STROKE}
          filter={isShared ? 'url(#sharedGlow)' : undefined}/>
        <g data-look="glyph" style={{ pointerEvents: 'none' }} stroke={gs?.text ?? 'var(--dg-text)'} strokeWidth={ROLE_STROKE} fill="none">
          <rect x={left + glyph.x} y={fact.y - glyph.h / 2} width={glyph.w} height={glyph.h}/>
          {Array.from({ length: glyph.n - 1 }, (_, i) => {
            const gx = left + glyph.x + (i + 1) * glyph.w / glyph.n
            return <line key={i} x1={gx} y1={fact.y - glyph.h / 2} x2={gx} y2={fact.y + glyph.h / 2}/>
          })}
        </g>
        <text data-look="name" data-occ={occurrenceId} x={textX} y={refText ? fact.y - NAME_LINE / 2 : fact.y}
          textAnchor="middle" dominantBaseline="middle" fontSize={OT_SIZE_NAME} fontWeight={700} fontFamily={DIAGRAM_FONT}
          fill={isFactSelected ? 'var(--accent)' : gs?.text ?? 'var(--dg-text)'} style={{ userSelect: 'none' }}>
          {fact.objectifiedName}
        </text>
        {refText && (
          <text x={textX} y={fact.y + NAME_LINE / 2} textAnchor="middle" dominantBaseline="middle" fontSize={OT_SIZE_NAME} fontWeight={700}
            fontFamily={DIAGRAM_FONT} fill={gs?.text ?? 'var(--dg-text)'} style={{ userSelect: 'none' }}>{refText}</text>
        )}
      </g>
    )
  }

  return (
  <>
    {/* Shared-across-diagrams shadow — role boxes footprint only (non-objectified) */}
    {isShared && !fact.objectified && (
      <rect
        x={isVertical ? leftX_v : fact.x - totalW / 2}
        y={isVertical ? startY_v : topY}
        width={isVertical ? ROLE_H : totalW}
        height={isVertical ? totalH_v : ROLE_H}
        fill="white" stroke="none"
        filter="url(#sharedGlow)"
        style={{ pointerEvents: 'none' }}/>
    )}
      {/* ── Main fact-type group (role boxes + bars + reading) ───────────────── */}
      <g className={inQueryEdit && fact.objectified ? 'selectable-group qe-selectable' : 'selectable-group'}
        onMouseDown={handleMouseDown} onContextMenu={e => onContextMenu(e, occurrenceId ?? null)}
        style={{ cursor: (() => {
          if (fact._implicit) return isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab'
          if (inQueryEdit) return fact.objectified ? 'pointer' : 'default'
          if (store.pendingTargetPick) return fact.objectified ? 'pointer' : 'not-allowed'
          if (inConstruction || inFrequencyConstruction) return 'default'
          if (store.linkDraft?.type === 'constraintEndpointPick') {
            const pick = store.linkDraft.pendingPicks?.[0]
            if (pick?.kind === 'fact') return fact.id === pick.schemaId ? 'pointer' : 'not-allowed'
            return 'not-allowed'
          }
          if (isElementSelecting(store.tool, store.sequenceConstruction)) {
            if (store.sequenceConstruction) return 'not-allowed'
            if (isUniquenessTool || isFrequencyTool) return 'not-allowed'
            if (isCrTool) return fact.objectified ? 'pointer' : 'not-allowed'
            if (isRoleValueTool) return fact.objectified ? 'pointer' : 'not-allowed'
            if (store.tool === 'toggleMandatory') return 'not-allowed'
            if (isSubtypeTool) return fact.objectified ? (subtypeKindMismatch ? 'not-allowed' : 'pointer') : 'not-allowed'
            if (isConnectorTool) return fact.objectified ? 'pointer' : 'not-allowed'
            if (isAssignTool) return fact.objectified && store.linkDraft?.factId != null ? 'pointer' : 'not-allowed'
            return 'not-allowed'
          }
          if (isSubtypeTool && fact.objectified) return subtypeKindMismatch ? 'not-allowed' : 'cell'
          if (isAssignTool && isAssigning && fact.objectified) return 'cell'
          return 'grab'
        })() }}
       filter={isFactSelected || isDraftFrom ? 'url(#selectGlow)' : undefined}>

      {/* Hover ring for the whole fact type */}
      {isVertical
        ? <rect className="hover-ring" x={leftX_v - 3} y={startY_v - 3} width={ROLE_H + 6} height={totalH_v + 6}/>
        : <rect className="hover-ring" x={startX - 3} y={topY - 3} width={totalW + 6} height={ROLE_H + 6}/>
      }

      {/* Objectified (nested) fact type — outer entity/value border + name */}
      {fact.objectified && (() => {
        const isConstraintTarget = !store.queryEditDraft && !store.queryIndexHighlight && store.selectedKind === 'constraint' &&
          store.constraints.find(c => c.id === store.selectedId)?.targetObjectTypeId === fact.id
        const nestedCol  = isFactSelected      ? 'var(--accent)'
          : isDraftFrom                       ? 'var(--col-subtype)'
          : isConstraintTarget                ? '#1a7fd4'
          : gs?.outline                       ? gs.outline
          :                                     'var(--col-entity)'
        const nestedTextCol = isFactSelected ? 'var(--accent)'
          : isDraftFrom                       ? 'var(--col-subtype)'
          : gs?.text                          ? gs.text
          :                                     'var(--dg-text)'
        const nestedDash    = 'none'
        const nestedFill    = isConstraintTarget ? '#1a7fd4' : nestedInQueryHighlight ? 'var(--fill-query-in)' : gs?.fill ?? nsFill ?? '#ffffff'
        const nestedStrokeW = (isFactSelected || isDraftFrom || isConstraintTarget) ? OT_STROKE + 1 : OT_STROKE
        const nestedRefText = (store.showReferenceMode
          && fact.objectifiedRefMode && fact.objectifiedRefMode !== 'none')
          ? `(${fact.objectifiedRefMode})` : null
        const PAD_X = OBJ_MARGIN_X, PAD_Y = OBJ_MARGIN_Y   // NORMA's margins of an objectified fact type
        const hasAnyBar = fact.uniqueness.length > 0 || impliedRoles.length > 0
        const rakeZone  = isVertical ? rakeZone_v : rakeZone_h
        const barSpace  = hasAnyBar
          ? barMarginWith(rakeZone) + rakeZone + BAR_SPACING * (multiCount + 1) + BAR_BAND_END + PAD_Y
          : 0
        const barPad = Math.max(PAD_Y, Math.ceil(barSpace))

        const readingText  = fact.nestedReading ? getDisplayReading(fact) : ''
        const readingTextW = readingText ? measureNestedReadingText(readingText) : 0

        if (isVertical) {
          const padLeft   = Math.max(barsBelow ? barPad : PAD_Y, nestedRakePad.left)
          const padRight  = Math.max(barsBelow ? PAD_Y    : barPad, nestedRakePad.right)
          // Reading sits at a fixed gap below the outermost rake (or role box if none)
          const rakeExtentBottomV = rakeCounts.B > 0
            ? RAKE_TOOTH + (rakeCounts.B - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT : 0
          const outermostBottomV = fact.y + totalH_v / 2 + rakeExtentBottomV
          const padBottom = fact.nestedReading
            ? Math.max(PAD_X, Math.ceil(rakeExtentBottomV + nestedInk(false, rakeExtentBottomV) + NESTED_BELOW_SPAN))
            : PAD_X
          const ow = ROLE_H + padLeft + padRight
          const oh = totalH_v + PAD_X + padBottom
          const boxTop = fact.y - totalH_v / 2 - PAD_X
          const nameY  = boxTop - NAME_LINE * (nestedRefText ? 1.5 : 0.5)
          const readingY = outermostBottomV + nestedInk(false, rakeExtentBottomV) + READING_Y_BELOW
          const nameOff  = nameLive ?? (fact.nameOffset ?? { dx: 0, dy: 0 })
          const nameTx   = fact.x + nameOff.dx
          const nameTy   = nameY  + nameOff.dy
          return (
            <g className="selectable-group">
              <g opacity={dimObjectification ? 0.35 : 1}>
              <rect data-look="outline" data-occ={occurrenceId}
                x={fact.x - ROLE_H / 2 - padLeft} y={boxTop}
                width={ow} height={oh} rx={6}
                fill={nestedFill} stroke={nestedCol} strokeWidth={nestedStrokeW}
                strokeDasharray={nestedDash}
                filter={isShared ? 'url(#sharedGlow)' : undefined}/>
              {(fact.objectifiedName || isSelected) && (
                editingName ? (
                  <foreignObject
                    x={nameTx - Math.max(ow, 120) / 2} y={nameTy - 13}
                    width={Math.max(ow, 120)} height={26}
                    style={{ overflow: 'visible' }}>
                    <input ref={nameInputRef}
                      value={nameDraft}
                      placeholder={fact._fb?.name}
                      onChange={e => setNameDraft(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter')  { e.preventDefault(); commitNameEdit() }
                        if (e.key === 'Escape') { e.preventDefault(); setEditingName(false) }
                      }}
                      onBlur={commitNameEdit}
                      style={{
                        width: '100%', textAlign: 'center', border: 'none',
                        borderBottom: '1.5px solid var(--col-entity)',
                        background: 'transparent', outline: 'none',
                        fontSize: OT_SIZE_NAME, fontWeight: 700, fontFamily: FONT, color: 'var(--dg-text)',
                        cursor: 'text',
                      }}/>
                  </foreignObject>
                ) : (
                  <text data-look="name" data-occ={occurrenceId} x={nameTx} y={nameTy}
                    textAnchor="middle" dominantBaseline="middle"
                    fontSize={OT_SIZE_NAME} fontWeight={700} fontFamily={FONT}
                    fill={nestedTextCol}
                    style={{ cursor: nameLive ? 'grabbing' : isElementSelecting(useOrmStore.getState().tool, useOrmStore.getState().sequenceConstruction) ? 'not-allowed' : 'grab', userSelect: 'none', pointerEvents: inQueryEdit || isElementSelecting(useOrmStore.getState().tool, useOrmStore.getState().sequenceConstruction) ? 'none' : 'auto' }}
                    onMouseDown={e => {
                      e.stopPropagation()
                      nameWasDragged.current = false
                      nameDragRef.current = { startX: e.clientX, startY: e.clientY,
                        origDx: nameOff.dx, origDy: nameOff.dy }
                      setNameLive({ dx: nameOff.dx, dy: nameOff.dy })
                    }}
                    onClick={e => {
                      e.stopPropagation()
                      if (nameWasDragged.current) { nameWasDragged.current = false; return }
                      useOrmStore.getState().select(fact.id, 'fact')
                    }}
                    onDoubleClick={e => {
                      e.stopPropagation()
                      setNameDraft(fact._fb?.name != null ? '' : (fact.objectifiedName || ''))
                      setEditingName(true)
                    }}>
                    {fact._fb?.name != null
                      ? <tspan fill="var(--ink-muted)" fontStyle="italic">{`\u201c${fact.objectifiedName}${fact.isIndependent ? ' !' : ''}\u201d`}</tspan>
                      : `\u201c${fact.objectifiedName}${fact.isIndependent ? ' !' : ''}\u201d`}
                  </text>
                )
              )}
              {nestedRefText && (
                editingRefMode ? (
                  <foreignObject x={nameTx - 60} y={nameTy + NAME_LINE / 2} width={120} height={NAME_LINE}>
                    <input ref={refModeInputRef}
                      value={refModeDraft}
                      onChange={e => setRefModeDraft(e.target.value)}
                      onBlur={commitRefModeEdit}
                      onKeyDown={e => {
                        if (e.key === 'Enter')  { e.preventDefault(); commitRefModeEdit() }
                        if (e.key === 'Escape') { e.preventDefault(); setEditingRefMode(false) }
                      }}
                      onMouseDown={e => e.stopPropagation()}
                      style={{
                        width: '100%', height: '100%', textAlign: 'center',
                        border: 'none', borderBottom: `1px solid ${nestedCol}`,
                        background: 'transparent', outline: 'none',
                        fontSize: OT_SIZE_NAME, fontWeight: 700, fontFamily: FONT, color: nestedCol,
                      }}/>
                  </foreignObject>
                ) : (
                  <>
                    <text x={nameTx} y={nameTy + NAME_LINE}
                      textAnchor="middle" dominantBaseline="middle"
                      fontSize={OT_SIZE_NAME} fontWeight={700} fontFamily={FONT}
                      fill={nestedTextCol}
                      style={{ pointerEvents: 'none', userSelect: 'none' }}>
                      {nestedRefText}
                    </text>
                    <rect
                      x={nameTx - 60} y={nameTy + 5}
                      width={120} height={18}
                      fill="transparent"
                      style={{ cursor: 'text' }}
                      onDoubleClick={e => {
                        e.stopPropagation()
                        setRefModeDraft(fact.objectifiedRefMode || '')
                        setEditingRefMode(true)
                      }}
                    />
                  </>
                )
              )}
              </g>
              <g opacity={dimInnerFact ? 0.35 : 1}>
              {readingText && (
                editingReading
                  ? (() => {
                      const subscriptNums = ['₀','₁','₂','₃','₄','₅','₆','₇','₈','₉']
                      const nameOccurrences = new Map()
                      const defaultOrder = Array.from({ length: fact.arity }, (_, k) => k)
                      for (const ri of defaultOrder) {
                        const oid = fact.roles?.[ri]?.objectTypeId
                        const ot  = otMap?.[oid]
                        const nf  = nestedMap?.[oid]
                        const name = ot?.name ?? nf?.objectifiedName ?? '?'
                        const prev = nameOccurrences.get(name) ?? []
                        prev.push({ ri, idx: prev.length })
                        nameOccurrences.set(name, prev)
                      }
                      const roleNamesW = Array.from({ length: fact.arity }, (_, i) => {
                        const oid = fact.roles[i]?.objectTypeId
                        const name = otMap?.[oid]?.name ?? nestedMap?.[oid]?.objectifiedName ?? '?'
                        return measureDiagramText(name + '₉', NESTED_READING_FONT_SIZE, 700) + 4
                      }).reduce((a, b) => a + b, 0)
                      const W = Math.max(120,
                        readingDraft.reduce((s, seg) => s + segmentInputWidth(seg, NESTED_READING_FONT_SIZE), 0)
                        + roleNamesW + 10)
                      const H = Math.ceil(NESTED_READING_FONT_SIZE * 1.5)
                      return (
                        <foreignObject x={fact.x - W / 2} y={readingY - H / 2} width={W} height={H}>
                          <div style={{ display:'flex', alignItems:'center', height:'100%', background:'#fff',
                            border:`1px solid ${nestedCol}`, borderRadius:3, padding:'0 4px', boxSizing:'border-box' }}>
                            {readingDraft.map((seg, i) => (
                              <React.Fragment key={i}>
                                <input
                                  autoFocus={i === 0} // eslint-disable-line jsx-a11y/no-autofocus
                                  value={seg}
                                  onChange={e => { const v = e.target.value; setReadingDraft(prev => { const next = [...prev]; next[i] = v; return next }) }}
                                  onBlur={() => { setTimeout(() => { if (!document.activeElement?.closest?.('foreignObject')) commitReadingEdit() }, 0) }}
                                  onKeyDown={e => { e.stopPropagation(); if(e.key==='Enter'){e.preventDefault();commitReadingEdit()} if(e.key==='Escape'){e.stopPropagation();setEditingReading(false)} }}
                                  onMouseDown={e => e.stopPropagation()}
                                  style={{ width:segmentInputWidth(seg, NESTED_READING_FONT_SIZE), minWidth:0, flexShrink:0, border:'none', outline:'1px dotted var(--border)',
                                    background:'#fef6ec', color:nestedCol, fontSize:NESTED_READING_FONT_SIZE,
                                    fontFamily:FONT, textAlign:'center', padding:'0', boxSizing:'border-box' }}
                                />
                                {i < fact.arity && (() => {
                                  const oid = fact.roles[i]?.objectTypeId
                                  const ot  = otMap?.[oid]
                                  const nf  = nestedMap?.[oid]
                                  const name = ot?.name ?? nf?.objectifiedName ?? '?'
                                  let displayName = name
                                  const occ = nameOccurrences.get(name)
                                  if (occ && occ.length > 1) {
                                    const occIdx = occ.find(o => o.ri === i)?.idx ?? 0
                                    const subscript = occIdx + 1 < 10 ? subscriptNums[occIdx + 1] : `(${occIdx + 1})`
                                    displayName = `${name}${subscript}`
                                  }
                                  return (
                                    <span style={{ userSelect:'none', pointerEvents:'none', color:'var(--col-constraint)',
                                      fontWeight:700, fontSize:NESTED_READING_FONT_SIZE, fontFamily:FONT, padding:'0 2px', flexShrink:0 }}>{displayName}</span>
                                  )
                                })()}
                              </React.Fragment>
                            ))}
                          </div>
                        </foreignObject>
                      )
                    })()
                  : (
                    <text data-look="nested-reading" data-occ={occurrenceId} x={fact.x} y={readingY}
                      textAnchor="middle" dominantBaseline="middle"
                      fontSize={NESTED_READING_FONT_SIZE} fontFamily={FONT}
                      fill={nestedTextCol}
                      style={{ cursor: 'pointer', userSelect: 'none' }}
                      onDoubleClick={e => { e.stopPropagation(); const ex=fact.readingParts||[]; setReadingDraft(Array.from({length:fact.arity+1},(_,i)=>ex[i]??'')); setEditingReading(true) }}>
                      {readingText}
                    </text>
                  )
              )}
              </g>
              <rect className="hover-ring"
                x={fact.x - ROLE_H / 2 - padLeft - 3} y={boxTop - 3}
                width={ow + 6} height={oh + 6} rx={8}/>
            </g>
          )
        }

        const readingAboveActive = fact.nestedReading && !!fact.readingAbove
        const barsAbove = hasAnyBar && !barsBelow

        // Outermost bar/rake extent on each horizontal side, for anchoring the reading.
        // On the bar side we reuse rakeZone_h; on the other side compute separately.
        const rakeZoneBelowH = barsBelow
          ? rakeZone_h
          : (rakeCounts.B > 0 ? RAKE_TOOTH + (rakeCounts.B - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT : 0)
        const rakeZoneAboveH = !barsBelow
          ? rakeZone_h
          : (rakeCounts.T > 0 ? RAKE_TOOTH + (rakeCounts.T - 1) * RAKE_STAGGER + BAR_SIDE_COMFORT : 0)
        const outermostBelowH = hasAnyBar && barsBelow
          ? fact.y + ROLE_H / 2 + effBarMargin_h + rakeZone_h + BAR_SPACING * (multiCount + 1)
          : fact.y + ROLE_H / 2 + rakeZoneBelowH
        const outermostAboveH = hasAnyBar && !barsBelow
          ? fact.y - ROLE_H / 2 - effBarMargin_h - rakeZone_h - BAR_SPACING * (multiCount + 1)
          : fact.y - ROLE_H / 2 - rakeZoneAboveH

        // Reading sits at a fixed gap from the outermost bar/rake on its side
        const readingY = readingAboveActive
          ? outermostAboveH - nestedInk(hasAnyBar && !barsBelow, rakeZoneAboveH) - READING_Y_ABOVE
          : outermostBelowH + nestedInk(hasAnyBar && barsBelow, rakeZoneBelowH) + READING_Y_BELOW

        // Outer box must contain bars/rakes and reading on each side
        const baseBottom = barsBelow ? barPad : PAD_Y
        const readingPadAbove = readingAboveActive
          ? Math.ceil(fact.y - ROLE_H / 2 - outermostAboveH + nestedInk(hasAnyBar && !barsBelow, rakeZoneAboveH) + NESTED_ABOVE_SPAN)
          : 0
        const readingPadBelow = (fact.nestedReading && !readingAboveActive)
          ? Math.ceil(outermostBelowH - fact.y - ROLE_H / 2 + nestedInk(hasAnyBar && barsBelow, rakeZoneBelowH) + NESTED_BELOW_SPAN)
          : 0
        const padTop = Math.max(barsAbove ? barPad : PAD_Y, readingPadAbove, nestedRakePad.top)
        const padBottom = Math.max(baseBottom, readingPadBelow, nestedRakePad.bottom)
        const ow = Math.max(totalW + PAD_X * 2, readingTextW + PAD_X * 2)
        const oh = ROLE_H + padTop + padBottom
        const nameY    = fact.y - ROLE_H / 2 - padTop - NAME_LINE * (nestedRefText ? 1.5 : 0.5)
        const nameOff  = nameLive ?? (fact.nameOffset ?? { dx: 0, dy: 0 })
        const nameTx   = fact.x + nameOff.dx
        const nameTy   = nameY  + nameOff.dy
        return (
          <g className="selectable-group">
            <g opacity={dimObjectification ? 0.35 : 1}>
            <rect data-look="outline" data-occ={occurrenceId}
              x={fact.x - ow / 2} y={fact.y - ROLE_H / 2 - padTop}
              width={ow} height={oh} rx={6}
              fill={nestedFill} stroke={nestedCol} strokeWidth={nestedStrokeW}
              strokeDasharray={nestedDash}
              filter={isShared ? 'url(#sharedGlow)' : undefined}/>
            {(fact.objectifiedName || isSelected) && (
              editingName ? (
                <foreignObject
                  x={nameTx - Math.max(ow, 120) / 2} y={nameTy - 13}
                  width={Math.max(ow, 120)} height={26}
                  style={{ overflow: 'visible' }}>
                  <input ref={nameInputRef}
                    value={nameDraft}
                    placeholder={fact._fb?.name}
                    onChange={e => setNameDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter')  { e.preventDefault(); commitNameEdit() }
                      if (e.key === 'Escape') { e.preventDefault(); setEditingName(false) }
                    }}
                    onBlur={commitNameEdit}
                    style={{
                      width: '100%', textAlign: 'center', border: 'none',
                      borderBottom: `1.5px solid ${nestedCol}`,
                      background: 'transparent', outline: 'none',
                      fontSize: OT_SIZE_NAME, fontWeight: 700, fontFamily: FONT, color: nestedCol,
                      cursor: 'text',
                    }}/>
                </foreignObject>
              ) : (
                <text data-look="name" data-occ={occurrenceId} x={nameTx} y={nameTy}
                  textAnchor="middle" dominantBaseline="middle"
                  fontSize={OT_SIZE_NAME} fontWeight={700} fontFamily={FONT}
                  fill={nestedTextCol}
                  style={{ cursor: nameLive ? 'grabbing' : isElementSelecting(useOrmStore.getState().tool, useOrmStore.getState().sequenceConstruction) ? 'not-allowed' : 'grab', userSelect: 'none', pointerEvents: inQueryEdit || isElementSelecting(useOrmStore.getState().tool, useOrmStore.getState().sequenceConstruction) ? 'none' : 'auto' }}
                  onMouseDown={e => {
                    e.stopPropagation()
                    nameWasDragged.current = false
                    nameDragRef.current = { startX: e.clientX, startY: e.clientY,
                      origDx: nameOff.dx, origDy: nameOff.dy }
                    setNameLive({ dx: nameOff.dx, dy: nameOff.dy })
                  }}
                  onClick={e => {
                    e.stopPropagation()
                    if (nameWasDragged.current) { nameWasDragged.current = false; return }
                    useOrmStore.getState().select(fact.id, 'fact')
                  }}
                  onDoubleClick={e => {
                    e.stopPropagation()
                    setNameDraft(fact._fb?.name != null ? '' : (fact.objectifiedName || ''))
                    setEditingName(true)
                  }}>
                  {fact._fb?.name != null
                    ? <tspan fill="var(--ink-muted)" fontStyle="italic">{`\u201c${fact.objectifiedName}${fact.isIndependent ? ' !' : ''}\u201d`}</tspan>
                    : `\u201c${fact.objectifiedName}${fact.isIndependent ? ' !' : ''}\u201d`}
                </text>
              )
            )}
            {nestedRefText && (
              editingRefMode ? (
                <foreignObject x={nameTx - 60} y={nameTy + NAME_LINE / 2} width={120} height={NAME_LINE}>
                  <input ref={refModeInputRef}
                    value={refModeDraft}
                    onChange={e => setRefModeDraft(e.target.value)}
                    onBlur={commitRefModeEdit}
                    onKeyDown={e => {
                      if (e.key === 'Enter')  { e.preventDefault(); commitRefModeEdit() }
                      if (e.key === 'Escape') { e.preventDefault(); setEditingRefMode(false) }
                    }}
                    onMouseDown={e => e.stopPropagation()}
                    style={{
                      width: '100%', height: '100%', textAlign: 'center',
                      border: 'none', borderBottom: `1px solid ${nestedCol}`,
                      background: 'transparent', outline: 'none',
                      fontSize: OT_SIZE_NAME, fontWeight: 700, fontFamily: FONT, color: nestedCol,
                    }}/>
                </foreignObject>
              ) : (
                <text x={nameTx} y={nameTy + NAME_LINE}
                  textAnchor="middle" dominantBaseline="middle"
                  fontSize={OT_SIZE_NAME} fontWeight={700} fontFamily={FONT}
                  fill={nestedTextCol}
                  style={{ cursor: 'text', userSelect: 'none' }}
                  onDoubleClick={e => {
                    e.stopPropagation()
                    setRefModeDraft(fact.objectifiedRefMode || '')
                    setEditingRefMode(true)
                  }}>
                  {nestedRefText}
                </text>
              )
            )}
            </g>
            <g opacity={dimInnerFact ? 0.35 : 1}>
            {readingText && (
              editingReading
                ? (() => {
                    const subscriptNums = ['₀','₁','₂','₃','₄','₅','₆','₇','₈','₉']
                    const nameOccurrences = new Map()
                    const defaultOrder = Array.from({ length: fact.arity }, (_, k) => k)
                    for (const ri of defaultOrder) {
                      const oid = fact.roles?.[ri]?.objectTypeId
                      const ot  = otMap?.[oid]
                      const nf  = nestedMap?.[oid]
                      const name = ot?.name ?? nf?.objectifiedName ?? '?'
                      const prev = nameOccurrences.get(name) ?? []
                      prev.push({ ri, idx: prev.length })
                      nameOccurrences.set(name, prev)
                    }
                      const roleNamesW = (() => {
                        let total = 0
                        for (let i = 0; i < fact.arity; i++) {
                          const oid = fact.roles[i]?.objectTypeId
                          const ot  = otMap?.[oid]
                          const nf  = nestedMap?.[oid]
                          const name = ot?.name ?? nf?.objectifiedName ?? '?'
                          total += Math.max(16, name.length * 7.5 + 6)
                        }
                        return total
                      })()
                      const W = Math.max(100,
                        readingDraft.reduce((s, seg) => s + Math.max(10, seg.length * 7.5 + 4), 0)
                        + roleNamesW)
                      return (
                        <foreignObject x={fact.x - W / 2} y={readingY - 14} width={W} height={28}>
                          <div style={{ display:'flex', alignItems:'center', height:'100%', background:'#fff',
                            border:`1px solid ${nestedCol}`, borderRadius:3, padding:'0 4px', boxSizing:'border-box' }}>
                            {readingDraft.map((seg, i) => (
                              <React.Fragment key={i}>
                                <input
                                  autoFocus={i === 0} // eslint-disable-line jsx-a11y/no-autofocus
                                  value={seg}
                                  onChange={e => { const v = e.target.value; setReadingDraft(prev => { const next = [...prev]; next[i] = v; return next }) }}
                                  onBlur={() => { setTimeout(() => { if (!document.activeElement?.closest?.('foreignObject')) commitReadingEdit() }, 0) }}
                                  onKeyDown={e => { e.stopPropagation(); if(e.key==='Enter'){e.preventDefault();commitReadingEdit()} if(e.key==='Escape'){e.stopPropagation();setEditingReading(false)} }}
                                  onMouseDown={e => e.stopPropagation()}
                                  style={{ width:Math.max(10, seg.length * 7.5 + 4), minWidth:0, border:'none', outline:'1px dotted var(--border)',
                                    background:'#fef6ec', color:nestedCol, fontSize:NESTED_READING_FONT_SIZE,
                                    fontFamily:FONT, textAlign:'center', padding:'0', boxSizing:'border-box' }}
                                />
                                {i < fact.arity && (() => {
                                  const oid = fact.roles[i]?.objectTypeId
                                  const ot  = otMap?.[oid]
                                  const nf  = nestedMap?.[oid]
                                  const name = ot?.name ?? nf?.objectifiedName ?? '?'
                                  let displayName = name
                                  const occ = nameOccurrences.get(name)
                                  if (occ && occ.length > 1) {
                                    const occIdx = occ.find(o => o.ri === i)?.idx ?? 0
                                    const subscript = occIdx + 1 < 10 ? subscriptNums[occIdx + 1] : `(${occIdx + 1})`
                                    displayName = `${name}${subscript}`
                                  }
                                  return (
                                    <span style={{ userSelect:'none', pointerEvents:'none', color:'var(--col-constraint)',
                                      fontWeight:700, fontSize:NESTED_READING_FONT_SIZE, fontFamily:FONT, padding:'0 3px', flexShrink:0 }}>{displayName}</span>
                                  )
                                })()}
                              </React.Fragment>
                            ))}
                          </div>
                        </foreignObject>
                      )
                    })()
                  : (
                    <text data-look="nested-reading" data-occ={occurrenceId} x={fact.x} y={readingY}
                      textAnchor="middle" dominantBaseline="middle"
                      fontSize={NESTED_READING_FONT_SIZE} fontFamily={FONT}
                      fill={nestedTextCol}
                      style={{ cursor: 'pointer', userSelect: 'none' }}
                      onDoubleClick={e => { e.stopPropagation(); const ex=fact.readingParts||[]; setReadingDraft(Array.from({length:fact.arity+1},(_,i)=>ex[i]??'')); setEditingReading(true) }}>
                      {readingText}
                    </text>
                   )
               )}
            </g>
             <rect className="hover-ring"
               x={fact.x - ow / 2 - 3} y={fact.y - ROLE_H / 2 - padTop - 3}
               width={ow + 6} height={oh + 6} rx={8}/>
           </g>
         )
       })()}

      <g opacity={dimInnerFact ? 0.35 : 1}>
      {isVertical ? (
        <>
          {/* White background */}
          <rect data-look="roles" data-occ={occurrenceId} x={leftX_v} y={startY_v} width={ROLE_H} height={totalH_v}
            fill="#ffffff" stroke="none" opacity={isAdjFact ? 0.35 : 1} style={{ pointerEvents: 'none' }}/>

          {/* Unary cap (north) */}
          {fact.arity === 1 && (
            <path d={`M ${leftX_v} ${startY_v} a ${ROLE_H/2} ${UNARY_CAP_R} 0 0 0 ${ROLE_H} 0`}
              fill="#ffffff" stroke={roleStroke} strokeWidth={roleStrokeW}
              opacity={isAdjFact ? 0.35 : 1} style={{ pointerEvents: 'none' }}/>
          )}

           {/* Role boxes */}
            {displayRoleOrder(fact).map((ri, pi) => {
             const role = fact.roles[ri]
             const ry = startY_v + pi * (ROLE_W + ROLE_GAP)
              const roleSelected = isRoleSelected(ri) || isImplicitLinkRoleSelected(ri)
              const baseRoleOfIL = isBaseRoleOfSelectedImplicitLink(ri)
              const isSimpleSelect = store.tool === 'select' && !store.sequenceConstruction && !inConstruction && !inFrequencyConstruction && !isAssignTool
              return (
                  <g key={role.id} className={pickCandidateRole(ri) ? 'role-box-group pick-candidate' : 'role-box-group'} filter={roleSelected ? 'url(#selectGlow)' : undefined}
                     opacity={querySelectableRoles !== null && !querySelectableRoles.has(ri) ? 0.2 : isVcConstruction && !vcEligibleRoles.has(ri) ? 0.35 : 1}>
                   <rect x={leftX_v} y={ry} width={ROLE_H} height={ROLE_W}
                     fill={
                       roleInQueryPattern(ri) || nestedInQueryHighlight ? 'var(--fill-query-in)'
                       : roleFirstDraft && store.linkDraft.roleIndex === ri ? '#e8e0f8'
                       : inConstruction && ucRoles.includes(ri) ? 'var(--pick-chosen)'
                       : inFrequencyConstruction && fcRoles.includes(ri) ? 'var(--pick-chosen)'
                       : baseRoleOfIL ? '#dde8f5'
                       : roleSelected ? '#ffffff'
                       : highlightedRoles?.has(ri) ? '#fde3c8'
                       : pickCandidateRole(ri) ? 'var(--pick-candidate)'
                       : roleGs(ri)?.fill ?? '#ffffff'
                     }
                     stroke={roleInQueryPattern(ri) ? 'var(--col-query-in)' : roleSelected ? 'var(--accent)' : baseRoleOfIL ? '#7a9bb5' : isFactSelected || isDraftFrom ? roleStroke : roleGs(ri)?.graphics ?? roleGs(ri)?.outline ?? roleStroke}
                     strokeWidth={roleInQueryPattern(ri) ? 2 : roleSelected ? 2 : baseRoleOfIL ? 2 : roleStrokeW}
                    strokeDasharray={fact._implicit ? '4 3' : undefined}
                    onMouseDown={(e)   => handleRoleMouseDown(ri, e)}
                    onDoubleClick={(e) => handleRoleDoubleClick(ri, e)}
                    onContextMenu={(e) => handleRoleContextMenu(ri, e)}
                    onMouseMove={isSimpleSelect ? handleRoleMouseMove : undefined}
                    onMouseLeave={isSimpleSelect ? handleRoleMouseLeave : undefined}
                     style={{ cursor: inQueryEdit ? 'pointer' : getRoleCursor(ri, roleSelected) }}
                  />
                <rect className="hover-ring" x={leftX_v - 3} y={ry - 3} width={ROLE_H + 6} height={ROLE_W + 6}/>
                {isAssignTool && !role.objectTypeId && (
                  <text x={fact.x} y={ry + ROLE_W / 2}
                    textAnchor="middle" dominantBaseline="middle"
                    fontSize={pt(NORMA.smallFontSizePt)} fill="var(--col-fact)" fontFamily={FONT}
                    fontWeight={700} opacity={0.5} style={{ pointerEvents: 'none' }}>
                    {ri + 1}
                  </text>
                )}
              </g>
            )
          })}

          {/* Uniqueness bars (right side) */}
          <g opacity={dimInternalConstraints ? 0.15 : isAdjFact ? 0.35 : 1} style={(isAdjFact || inQueryEdit) ? { pointerEvents: 'none' } : undefined}>
          {fact.uniqueness.map(({ id: ucId, roles: uRoles }, ui) => {
            const isEditing = inConstruction && store.uniquenessConstruction?.uIndex === ui
            const displayRoles = isEditing ? ucRoles : uRoles
            const isUSelected = ((store.selectedUniqueness?.factId === fact.id && store.selectedUniqueness?.uIndex === ui &&
              (!occurrenceId || !store.selectedUniqueness?.occurrenceId || store.selectedUniqueness?.occurrenceId === occurrenceId)) ||
              (fact._implicit && store.selectedUniqueness?.factId === fact._parentFactId && store.selectedUniqueness?.roleIndex === fact._implicitRoleIndex && store.selectedUniqueness?.uIndex === ui)) || isEditing
            const deontic = !isEditing && isDeonticUC(uRoles)
            const ucGs = groupStyle(store.groups, ucId)
            const barStroke = isUSelected ? 'var(--accent)' : deontic ? ucGs?.deontic ?? 'var(--col-deontic)' : ucGs?.constraint ?? 'var(--col-mandatory)'
            const isEditingUnary = isEditing && uRoles.length === 1
            const displayLevel = isEditingUnary ? multiCount + 1 : levels[ui]

            if (isEditing && displayRoles.length === 0) {
              const barX = barX_v(displayLevel)
              return (
                <g key={ui} className={isEditing ? 'selectable-group pick-target' : 'selectable-group'} style={{ cursor: isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'pointer', filter: isUSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined }}
                  onMouseDown={e => e.stopPropagation()} onClick={barClickHandler(ui)}
                  onDoubleClick={barDoubleClickHandler(ui)}>
                  <line x1={barX} y1={startY_v + INSET} x2={barX} y2={startY_v + totalH_v - INSET}
                    stroke={barStroke} strokeWidth={BAR_H + 1} strokeLinecap="butt"
                    strokeDasharray="3 3" strokeOpacity={0.6}/>
                  <rect className="hover-ring" x={barX - 3} y={startY_v - 3} width={6} height={totalH_v + 6}/>
                </g>
              )
            }

            const { barX: rawBarX, runs, dot } = buildRunsV(displayRoles, displayLevel, ui, deontic)
            const drov = displayRoleOrder(fact)
            const vPositions = displayRoles.map(ri => drov.indexOf(ri))
            const minPos_v = Math.min(...vPositions), maxPos_v = Math.max(...vPositions)
            const hitY1 = startY_v + minPos_v * (ROLE_W + ROLE_GAP)
            const hitY2 = startY_v + maxPos_v * (ROLE_W + ROLE_GAP) + ROLE_W
            const isPreferred = preferredKeys.has(JSON.stringify([...uRoles].sort((a, b) => a - b)))
            const barX = adjustedBarX(displayLevel, isPreferred)
            const sw = isUSelected ? BAR_H + 1 : BAR_H
            return (
              <g key={ui} className={isEditing ? 'selectable-group pick-target' : 'selectable-group'} style={{ cursor: isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'pointer', filter: isUSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined }}
                onMouseDown={e => e.stopPropagation()} onClick={barClickHandler(ui)}
                onDoubleClick={barDoubleClickHandler(ui)}
                onContextMenu={e => { e.preventDefault(); e.stopPropagation(); onBarContextMenu?.(ui, e) }}>
                <line x1={barX} y1={hitY1} x2={barX} y2={hitY2} stroke="transparent" strokeWidth={10}/>
                <rect className="hover-ring" x={barX - 3} y={hitY1 - 3} width={6} height={hitY2 - hitY1 + 6}/>
                {isPreferred ? (
                  <>
                    {/* Solid runs: two lines at ±PREF_OFFSET */}
                    {[-PREF_OFFSET, PREF_OFFSET].map(dx =>
                      runs.filter(r => r.solid).map(({ y1, y2, key }) => (
                        <line data-look="bar" data-occ={occurrenceId} key={`${key}-${dx}`} x1={barX + dx} y1={y1} x2={barX + dx} y2={y2}
                          stroke={barStroke} strokeWidth={sw} strokeLinecap="butt"/>
                      ))
                    )}
                    {/* Dashed runs: single line at midpoint between the two bars */}
                    {runs.filter(r => !r.solid).map(({ y1, y2, key }) => (
                      <line data-look="bar" data-occ={occurrenceId} key={`${key}-mid`} x1={barX} y1={y1} x2={barX} y2={y2}
                        stroke={barStroke} strokeWidth={sw} strokeLinecap="butt"
                        strokeDasharray="3 3" strokeOpacity={0.6}/>
                    ))}
                  </>
                ) : (
                  runs.map(({ y1, y2, solid, key }) => (
                    <line data-look="bar" data-occ={occurrenceId} key={`${key}-0`} x1={barX} y1={y1} x2={barX} y2={y2}
                      stroke={barStroke} strokeWidth={sw} strokeLinecap="butt"
                      strokeDasharray={solid ? 'none' : '3 3'}
                      strokeOpacity={solid ? 1 : 0.6}/>
                  ))
                )}
                {dot && <circle cx={barX} cy={dot.cy} r={DEONTIC_R} fill="var(--bg-diagram)" stroke={barStroke} strokeWidth={1.3}/>}
                {!isEditing && identifiesObjectification(uRoles) && identifierStub(runs, barX, isPreferred, sw, barStroke)}
              </g>
            )
          })}

          {/* Implied unary uniqueness bars (vertical) — derived from preferred identifier */}
          {impliedRoles.map(roleIndex => {
            const isImplSelected = store.selectedUniqueness?.factId === fact.id &&
              (!occurrenceId || !store.selectedUniqueness?.occurrenceId || store.selectedUniqueness?.occurrenceId === occurrenceId) &&
              store.selectedUniqueness?.implied === true &&
              store.selectedUniqueness?.impliedRoleIndex === roleIndex
            const barStroke = isImplSelected ? 'var(--accent)' : 'var(--col-mandatory)'
            const sw = isImplSelected ? BAR_H + 1 : BAR_H
            const { runs } = buildRunsV([roleIndex], 0, `impl-${roleIndex}`)
            const drov = displayRoleOrder(fact)
            const pos_v = drov.indexOf(roleIndex)
            const hitY1 = startY_v + pos_v * (ROLE_W + ROLE_GAP)
            const hitY2 = hitY1 + ROLE_W
            const barX = adjustedBarX(0, false)
            return (
              <g key={`impl-uc-${roleIndex}`} className="selectable-group" opacity={0.5}
                style={{ cursor: isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'pointer', filter: isImplSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined }}
                onMouseDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation()
                  store.selectImpliedUniqueness(fact.id, roleIndex)
                }}>
                <line x1={barX} y1={hitY1} x2={barX} y2={hitY2} stroke="transparent" strokeWidth={10}/>
                <rect className="hover-ring" x={barX - 3} y={hitY1 - 3} width={6} height={hitY2 - hitY1 + 6}/>
                {runs.map(({ y1, y2, key }) => (
                  <line data-look="bar" data-occ={occurrenceId} key={`${key}-impl`} x1={barX} y1={y1} x2={barX} y2={y2}
                    stroke={barStroke} strokeWidth={sw} strokeLinecap="butt"/>
                ))}
              </g>
            )
          })}

          {/* Construction preview bar (vertical) */}
          {inConstruction && store.uniquenessConstruction?.uIndex == null && (() => {
            const previewLevel = multiCount + 1
            const barX = adjustedBarX(previewLevel, false)
            if (ucRoles.length === 0) {
              return (
                <g className="selectable-group pick-target" style={{ cursor: 'pointer' }} onMouseDown={e => e.stopPropagation()}
                  onClick={() => store.commitUniquenessConstruction()}>
                  <rect className="hover-ring" x={barX - 3} y={startY_v - 3} width={6} height={totalH_v + 6}/>
                  <line x1={barX} y1={startY_v + INSET} x2={barX} y2={startY_v + totalH_v - INSET}
                    stroke="var(--accent)" strokeWidth={BAR_H + 1} strokeLinecap="butt"
                    strokeDasharray="3 3" strokeOpacity={0.6}/>
                </g>
              )
            }
            const { runs } = buildRunsV(ucRoles, previewLevel, 'preview')
            return (
              <g className="selectable-group pick-target" style={{ cursor: 'pointer' }} onMouseDown={e => e.stopPropagation()}
                onClick={() => store.commitUniquenessConstruction()}>
                <line x1={barX} y1={startY_v} x2={barX} y2={startY_v + totalH_v} stroke="transparent" strokeWidth={10}/>
                <rect className="hover-ring" x={barX - 3} y={startY_v - 3} width={6} height={totalH_v + 6}/>
                {runs.map(({ y1, y2, solid, key }) => (
                  <line key={key} x1={barX} y1={y1} x2={barX} y2={y2}
                    stroke="var(--accent)" strokeWidth={BAR_H + 1} strokeLinecap="butt"
                    strokeDasharray={solid ? 'none' : '3 3'}
                    strokeOpacity={solid ? 1 : 0.6}/>
                ))}
              </g>
            )
          })()}
          </g>{/* end isAdjFact bars wrapper */}

        </>
      ) : (
        <>
          {/* White background covering all role boxes and gaps */}
          <rect data-look="roles" data-occ={occurrenceId} x={startX} y={topY} width={totalW} height={ROLE_H} fill="#ffffff" stroke="none"
            opacity={isAdjFact ? 0.35 : 1} style={{ pointerEvents: 'none' }}/>

          {/* Unary cap */}
          {fact.arity === 1 && (
            <path
              d={`M ${startX} ${topY + ROLE_H} a ${UNARY_CAP_R} ${ROLE_H/2} 0 0 0 0 ${-ROLE_H}`}
              fill="#ffffff" stroke={roleStroke} strokeWidth={roleStrokeW}
              opacity={isAdjFact ? 0.35 : 1} style={{ pointerEvents: 'none' }}/>
          )}

          {/* Role boxes */}
            {displayRoleOrder(fact).map((ri, pi) => {
             const role = fact.roles[ri]
             const rx = startX + pi * (ROLE_W + ROLE_GAP)
              const roleSelected = isRoleSelected(ri) || isImplicitLinkRoleSelected(ri)
              const baseRoleOfIL = isBaseRoleOfSelectedImplicitLink(ri)
              const isSimpleSelect = store.tool === 'select' && !store.sequenceConstruction && !inConstruction && !inFrequencyConstruction && !isAssignTool
              return (
                  <g key={role.id} className={pickCandidateRole(ri) ? 'role-box-group pick-candidate' : 'role-box-group'} filter={roleSelected ? 'url(#selectGlow)' : undefined}
                     opacity={querySelectableRoles !== null && !querySelectableRoles.has(ri) ? 0.2 : isVcConstruction && !vcEligibleRoles.has(ri) ? 0.35 : 1}>
                   <rect
                     x={rx} y={topY} width={ROLE_W} height={ROLE_H}
                     fill={
                       roleInQueryPattern(ri) || nestedInQueryHighlight ? 'var(--fill-query-in)'
                       : roleFirstDraft && store.linkDraft.roleIndex === ri ? '#e8e0f8'
                       : inConstruction && ucRoles.includes(ri) ? 'var(--pick-chosen)'
                       : inFrequencyConstruction && fcRoles.includes(ri) ? 'var(--pick-chosen)'
                       : baseRoleOfIL ? '#dde8f5'
                       : roleSelected ? '#ffffff'
                       : highlightedRoles?.has(ri) ? '#fde3c8'
                       : pickCandidateRole(ri) ? 'var(--pick-candidate)'
                       : roleGs(ri)?.fill ?? '#ffffff'
                     }
                     stroke={roleInQueryPattern(ri) ? 'var(--col-query-in)' : roleSelected ? 'var(--accent)' : baseRoleOfIL ? '#7a9bb5' : isFactSelected || isDraftFrom ? roleStroke : roleGs(ri)?.graphics ?? roleGs(ri)?.outline ?? roleStroke}
                     strokeWidth={roleInQueryPattern(ri) ? 2 : roleSelected ? 2 : baseRoleOfIL ? 2 : roleStrokeW}
                    strokeDasharray={fact._implicit ? '4 3' : undefined}
                    onMouseDown={(e)   => handleRoleMouseDown(ri, e)}
                    onDoubleClick={(e) => handleRoleDoubleClick(ri, e)}
                    onContextMenu={(e) => handleRoleContextMenu(ri, e)}
                    onMouseMove={isSimpleSelect ? handleRoleMouseMove : undefined}
                    onMouseLeave={isSimpleSelect ? handleRoleMouseLeave : undefined}
                     style={{ cursor: inQueryEdit ? 'pointer' : getRoleCursor(ri, roleSelected) }}
                  />
                <rect className="hover-ring" x={rx - 3} y={topY - 3} width={ROLE_W + 6} height={ROLE_H + 6}/>
                {isAssignTool && !role.objectTypeId && (
                  <text x={rx + ROLE_W/2} y={fact.y}
                    textAnchor="middle" dominantBaseline="middle"
                    fontSize={pt(NORMA.smallFontSizePt)} fill="var(--col-fact)" fontFamily={FONT}
                    fontWeight={700} opacity={0.5} style={{ pointerEvents: 'none' }}>
                    {ri + 1}
                  </text>
                )}
              </g>
            )
          })}

          {/* Uniqueness bars (above) */}
          <g opacity={dimInternalConstraints ? 0.15 : isAdjFact ? 0.35 : 1} style={(isAdjFact || inQueryEdit) ? { pointerEvents: 'none' } : undefined}>
          {fact.uniqueness.map(({ id: ucId, roles: uRoles }, ui) => {
            const isEditing = inConstruction && store.uniquenessConstruction?.uIndex === ui
            const displayRoles = isEditing ? ucRoles : uRoles
            const isUSelected = ((store.selectedUniqueness?.factId === fact.id && store.selectedUniqueness?.uIndex === ui &&
              (!occurrenceId || !store.selectedUniqueness?.occurrenceId || store.selectedUniqueness?.occurrenceId === occurrenceId)) ||
              (fact._implicit && store.selectedUniqueness?.factId === fact._parentFactId && store.selectedUniqueness?.roleIndex === fact._implicitRoleIndex && store.selectedUniqueness?.uIndex === ui)) || isEditing
            const deontic = !isEditing && isDeonticUC(uRoles)
            const ucGs = groupStyle(store.groups, ucId)
            const barStroke = isUSelected ? 'var(--accent)' : deontic ? ucGs?.deontic ?? 'var(--col-deontic)' : ucGs?.constraint ?? 'var(--col-mandatory)'
            const isEditingUnary = isEditing && uRoles.length === 1
            const displayLevel = isEditingUnary ? multiCount + 1 : levels[ui]

            if (isEditing && displayRoles.length === 0) {
              const barY = barY_h(displayLevel)
              return (
                <g key={ui} className={isEditing ? 'selectable-group pick-target' : 'selectable-group'} style={{ cursor: 'pointer', filter: isUSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined }}
                  onMouseDown={e => e.stopPropagation()} onClick={barClickHandler(ui)}
                  onDoubleClick={barDoubleClickHandler(ui)}>
                  <line x1={startX + INSET} y1={barY} x2={startX + totalW - INSET} y2={barY}
                    stroke={barStroke} strokeWidth={BAR_H + 1} strokeLinecap="butt"
                    strokeDasharray="3 3" strokeOpacity={0.6}/>
                  <rect className="hover-ring" x={startX - 3} y={barY - 3} width={totalW + 6} height={6}/>
                </g>
              )
            }

            const { barY: rawBarY, runs, dot } = buildRuns(displayRoles, displayLevel, ui, deontic)
            const droh = displayRoleOrder(fact)
            const hPositions = displayRoles.map(ri => droh.indexOf(ri))
            const minPos_h = Math.min(...hPositions), maxPos_h = Math.max(...hPositions)
            const hitX1 = startX + minPos_h * (ROLE_W + ROLE_GAP)
            const hitX2 = startX + maxPos_h * (ROLE_W + ROLE_GAP) + ROLE_W
            const isPreferred = preferredKeys.has(JSON.stringify([...uRoles].sort((a, b) => a - b)))
            const barY = adjustedBarY(displayLevel, isPreferred)
            const sw = isUSelected ? BAR_H + 1 : BAR_H
            return (
              <g key={ui} className={isEditing ? 'selectable-group pick-target' : 'selectable-group'} style={{ cursor: isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'pointer', filter: isUSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined }}
                onMouseDown={e => e.stopPropagation()} onClick={barClickHandler(ui)}
                onDoubleClick={barDoubleClickHandler(ui)}
                onContextMenu={e => { e.preventDefault(); e.stopPropagation(); onBarContextMenu?.(ui, e) }}>
                <line x1={hitX1} y1={barY} x2={hitX2} y2={barY} stroke="transparent" strokeWidth={10}/>
                <rect className="hover-ring" x={hitX1 - 3} y={barY - 3} width={hitX2 - hitX1 + 6} height={6}/>
                {isPreferred ? (
                  <>
                    {/* Solid runs: two lines at ±PREF_OFFSET */}
                    {[-PREF_OFFSET, PREF_OFFSET].map(dy =>
                      runs.filter(r => r.solid).map(({ x1, x2, key }) => (
                        <line data-look="bar" data-occ={occurrenceId} key={`${key}-${dy}`} x1={x1} y1={barY + dy} x2={x2} y2={barY + dy}
                          stroke={barStroke} strokeWidth={sw} strokeLinecap="butt"/>
                      ))
                    )}
                    {/* Dashed runs: single line at midpoint between the two bars */}
                    {runs.filter(r => !r.solid).map(({ x1, x2, key }) => (
                      <line data-look="bar" data-occ={occurrenceId} key={`${key}-mid`} x1={x1} y1={barY} x2={x2} y2={barY}
                        stroke={barStroke} strokeWidth={sw} strokeLinecap="butt"
                        strokeDasharray="3 3" strokeOpacity={0.6}/>
                    ))}
                  </>
                ) : (
                  runs.map(({ x1, x2, solid, key }) => (
                    <line data-look="bar" data-occ={occurrenceId} key={`${key}-0`} x1={x1} y1={barY} x2={x2} y2={barY}
                      stroke={barStroke} strokeWidth={sw} strokeLinecap="butt"
                      strokeDasharray={solid ? 'none' : '3 3'}
                      strokeOpacity={solid ? 1 : 0.6}/>
                  ))
                )}
                {dot && <circle cx={dot.cx} cy={barY} r={DEONTIC_R} fill="var(--bg-diagram)" stroke={barStroke} strokeWidth={1.3}/>}
                {!isEditing && identifiesObjectification(uRoles) && identifierStub(runs, barY, isPreferred, sw, barStroke)}
              </g>
            )
          })}

          {/* Implied unary uniqueness bars (horizontal) — derived from preferred identifier */}
          {impliedRoles.map(roleIndex => {
            const isImplSelected = store.selectedUniqueness?.factId === fact.id &&
              (!occurrenceId || !store.selectedUniqueness?.occurrenceId || store.selectedUniqueness?.occurrenceId === occurrenceId) &&
              store.selectedUniqueness?.implied === true &&
              store.selectedUniqueness?.impliedRoleIndex === roleIndex
            const barStroke = isImplSelected ? 'var(--accent)' : 'var(--col-mandatory)'
            const sw = isImplSelected ? BAR_H + 1 : BAR_H
            const { runs } = buildRuns([roleIndex], 0, `impl-${roleIndex}`)
            const droh = displayRoleOrder(fact)
            const pos_h = droh.indexOf(roleIndex)
            const hitX1 = startX + pos_h * (ROLE_W + ROLE_GAP)
            const hitX2 = hitX1 + ROLE_W
            const barY = adjustedBarY(0, false)
            return (
              <g key={`impl-uc-${roleIndex}`} className="selectable-group" opacity={0.5}
                style={{ cursor: isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'pointer', filter: isImplSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined }}
                onMouseDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation()
                  store.selectImpliedUniqueness(fact.id, roleIndex)
                }}>
                <line x1={hitX1} y1={barY} x2={hitX2} y2={barY} stroke="transparent" strokeWidth={10}/>
                <rect className="hover-ring" x={hitX1 - 3} y={barY - 3} width={hitX2 - hitX1 + 6} height={6}/>
                {runs.map(({ x1, x2, key }) => (
                  <line data-look="bar" data-occ={occurrenceId} key={`${key}-impl`} x1={x1} y1={barY} x2={x2} y2={barY}
                    stroke={barStroke} strokeWidth={sw} strokeLinecap="butt"/>
                ))}
              </g>
            )
          })}

          {/* Construction preview bar (horizontal) */}
          {inConstruction && store.uniquenessConstruction?.uIndex == null && (() => {
            const previewLevel = multiCount + 1
            const barY = adjustedBarY(previewLevel, false)
            if (ucRoles.length === 0) {
              return (
                <g className="selectable-group pick-target" style={{ cursor: 'pointer' }} onMouseDown={e => e.stopPropagation()}
                  onClick={() => store.commitUniquenessConstruction()}>
                  <rect className="hover-ring" x={startX - 3} y={barY - 3} width={totalW + 6} height={6}/>
                  <line x1={startX + INSET} y1={barY} x2={startX + totalW - INSET} y2={barY}
                    stroke="var(--accent)" strokeWidth={BAR_H + 1} strokeLinecap="butt"
                    strokeDasharray="3 3" strokeOpacity={0.6}/>
                </g>
              )
            }
            const { runs } = buildRuns(ucRoles, previewLevel, 'preview')
            return (
              <g className="selectable-group pick-target" style={{ cursor: 'pointer' }} onMouseDown={e => e.stopPropagation()}
                onClick={() => store.commitUniquenessConstruction()}>
                <line x1={startX} y1={barY} x2={startX + totalW} y2={barY} stroke="transparent" strokeWidth={10}/>
                <rect className="hover-ring" x={startX - 3} y={barY - 3} width={totalW + 6} height={6}/>
                {runs.map(({ x1, x2, solid, key }) => (
                  <line key={key} x1={x1} y1={barY} x2={x2} y2={barY}
                    stroke="var(--accent)" strokeWidth={BAR_H + 1} strokeLinecap="butt"
                    strokeDasharray={solid ? 'none' : '3 3'}
                    strokeOpacity={solid ? 1 : 0.6}/>
                ))}
              </g>
            )
          })()}
          </g>{/* end isAdjFact bars wrapper */}

        </>
      )}

      <g opacity={isAdjFact ? 0.35 : 1} style={isAdjFact ? { pointerEvents: 'none' } : undefined}>
        {!(fact.objectified && fact.nestedReading) && renderReading()}
      </g>
      </g>
    </g>

    {/* Constraint annotations (VR, CR, frequency) — siblings of the main group.
        Wrapped together so dimInternalConstraints can reach them in one shot. */}
    <g opacity={dimInternalConstraints ? 0.15 : 1} style={dimInternalConstraints ? { pointerEvents: 'none' } : undefined}>

    {/* ── Value range annotations ─────────────────────────────────────────────
        Rendered as siblings (outside the fact type's glow group) so they
        keep their own visual identity regardless of fact-type selection.    */}
    {!fact._implicit && fact.roles.map((role, ri) => {
      const vr = formatValueRange(role.valueRange)
      if (!vr) return null

      const rc = roleCenter(fact, ri)
      const off = vrLive?.roleIndex === ri
        ? { dx: vrLive.dx, dy: vrLive.dy }
        : (fact.valueRangeOffsets?.[ri] ?? role.valueRangeOffset ?? (fact.objectified ? VR_DEFAULT : roleRangeOffset(vr, false)))
      const textX = rc.x + off.dx
      const textY = rc.y + off.dy

      const { x: connX, y: connY } = vrConnPoint(ri, textX, textY)
      const dragging = vrLive?.roleIndex === ri
      const halfW = measureVrText(vr) / 2 + VR_PAD_X
      const halfH = VR_FONT_SIZE / 2 + VR_PAD_Y
      const lineEnd = vrBoxEdge(textX, textY, halfW, halfH, connX, connY)

      const vrDesc = { factId: fact.id, roleIndex: ri }
      const isVrSelected = store.selectedValueRange?.factId === fact.id && store.selectedValueRange?.roleIndex === ri
      const vrFill = isVrSelected ? 'var(--accent)' : role.valueRangeDeontic ? 'var(--col-deontic)' : 'var(--col-constraint)'
      return (
        <g key={`vr-${role.id}`} className="selectable-group" style={{ filter: isVrSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined, pointerEvents: inQueryEdit ? 'none' : undefined }}>
          <line x1={connX} y1={connY} x2={lineEnd.x} y2={lineEnd.y}
            stroke={vrFill} strokeWidth={1.5}
            strokeDasharray="5 3" style={{ pointerEvents: 'none' }}/>
          <text data-look="role-value-range" data-occ={occurrenceId} data-role={ri} x={textX} y={textY}
            textAnchor="middle" dominantBaseline="middle"
            fill={vrFill} fontSize={VR_FONT_SIZE} fontFamily={VR_FONT}
            style={{ cursor: dragging ? 'grabbing' : isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab', userSelect: 'none' }}
            onMouseDown={e => {
              e.stopPropagation()
              vrWasDragged.current = false
              vrDragRef.current = { roleIndex: ri, startX: e.clientX, startY: e.clientY,
                                    origDx: off.dx, origDy: off.dy }
              setVrLive({ roleIndex: ri, dx: off.dx, dy: off.dy })
            }}
            onClick={e => {
              e.stopPropagation()
              if (vrWasDragged.current) { vrWasDragged.current = false; return }
              if (isVrSelected) store.deselectValueRange()
              else store.selectValueRange(vrDesc)
            }}
            onContextMenu={e => {
              e.preventDefault(); e.stopPropagation()
              store.selectValueRange(vrDesc)
              onRoleValueContextMenu?.(ri, e)
            }}>
            {vr}
          </text>
          <rect className="hover-ring"
            x={textX - halfW - 3} y={textY - halfH - 3}
            width={halfW * 2 + 6} height={halfH * 2 + 6} rx={3}/>
        </g>
      )
    })}

    {/* ── Cardinality range annotations ───────────────────────────────────────
        Rendered as siblings (outside the fact type's glow group) so they
        keep their own visual identity regardless of fact-type selection.    */}
    {!fact._implicit && fact.roles.map((role, ri) => {
      const cr = formatCardinalityRange(role.cardinalityRange)
      if (!cr) return null

      const rc = roleCenter(fact, ri)
      const off = crLive?.roleIndex === ri
        ? { dx: crLive.dx, dy: crLive.dy }
        : (fact.cardinalityRangeOffsets?.[ri] ?? role.cardinalityRangeOffset ?? (fact.objectified ? CR_DEFAULT : roleRangeOffset(cr, true)))
      const textX = rc.x + off.dx
      const textY = rc.y + off.dy

      const { x: connX, y: connY } = vrConnPoint(ri, textX, textY)
      const dragging = crLive?.roleIndex === ri
      const halfW = measureVrText(cr) / 2 + VR_PAD_X
      const halfH = VR_FONT_SIZE / 2 + VR_PAD_Y
      const lineEnd = vrBoxEdge(textX, textY, halfW, halfH, connX, connY)

      const crDesc = { factId: fact.id, roleIndex: ri }
      const isCrSelected = store.selectedCardinalityRange?.factId === fact.id && store.selectedCardinalityRange?.roleIndex === ri
      const crFill = isCrSelected ? 'var(--accent)' : role.cardinalityRangeDeontic ? 'var(--col-deontic)' : 'var(--col-constraint)'
      return (
        <g key={`cr-${role.id}`} className="selectable-group" style={{ filter: isCrSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined, pointerEvents: inQueryEdit ? 'none' : undefined }}>
          <line x1={connX} y1={connY} x2={lineEnd.x} y2={lineEnd.y}
            stroke={crFill} strokeWidth={1.5}
            strokeDasharray="5 3" style={{ pointerEvents: 'none' }}/>
          <text data-look="role-cardinality-range" data-occ={occurrenceId} data-role={ri} x={textX} y={textY}
            textAnchor="middle" dominantBaseline="middle"
            fill={crFill} fontSize={VR_FONT_SIZE} fontFamily={VR_FONT}
            style={{ cursor: dragging ? 'grabbing' : isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab', userSelect: 'none' }}
            onMouseDown={e => {
              e.stopPropagation()
              crWasDragged.current = false
              crDragRef.current = { roleIndex: ri, startX: e.clientX, startY: e.clientY,
                                    origDx: off.dx, origDy: off.dy }
              setCrLive({ roleIndex: ri, dx: off.dx, dy: off.dy })
            }}
            onClick={e => {
              e.stopPropagation()
              if (crWasDragged.current) { crWasDragged.current = false; return }
              if (isCrSelected) store.deselectCardinalityRange()
              else store.selectCardinalityRange(crDesc)
            }}
            onContextMenu={e => {
              e.preventDefault(); e.stopPropagation()
              store.selectCardinalityRange(crDesc)
              onRoleCrContextMenu?.(ri, e)
            }}>
            {cr}
          </text>
          <rect className="hover-ring"
            x={textX - halfW - 3} y={textY - halfH - 3}
            width={halfW * 2 + 6} height={halfH * 2 + 6} rx={3}/>
        </g>
      )
    })}

    {nestedVrAnnotation}
    {nestedCrAnnotation}

    {/* ── Internal frequency circles ───────────────────────────────────────────
        Dashed circles rendered as siblings (outside glow group), each with
        connectors to its associated roles.                                   */}
    {ifItems.map(ifItem => {
      const isEditing = inFrequencyConstruction && store.frequencyConstruction?.ifId === ifItem.id
      const isIfSelected = !isEditing && store.selectedInternalFrequency?.ifId === ifItem.id
      const cx = (ifLive?.ifId === ifItem.id) ? ifLive.x : ifItem.x
      const cy = (ifLive?.ifId === ifItem.id) ? ifLive.y : ifItem.y
      const fr = formatFrequencyRange(isEditing ? (store.frequencyConstruction.range ?? ifItem.range) : ifItem.range)
      const ifGs = groupStyle(store.groups, ifItem._origIfId ?? ifItem.id)
      const col = isEditing ? 'var(--accent)' : isIfSelected ? 'var(--accent)' : ifItem.deontic ? ifGs?.deontic ?? 'var(--col-deontic)' : ifGs?.constraint ?? 'var(--col-constraint)'
      const hw = ifShapeHalfW(fr)
      const isDragging = ifLive?.ifId === ifItem.id
      const handlers = {
        onMouseDown: e => {
          e.stopPropagation()
          ifWasDragged.current = false
          ifDragRef.current = { ifId: ifItem.id, startX: e.clientX, startY: e.clientY, origX: cx, origY: cy, origIfId: ifItem._origIfId ?? ifItem.id }
          setIfLive({ ifId: ifItem.id, x: cx, y: cy })
        },
        onClick: e => {
          e.stopPropagation()
          if (ifWasDragged.current) { ifWasDragged.current = false; return }
          if (isEditing) { store.finishFrequencyConstruction(); return }
          if (isIfSelected) store.deselectInternalFrequency()
          else store.selectInternalFrequency(fact.id, ifItem.id)
        },
        onDoubleClick: e => { e.stopPropagation(); store.startFrequencyEdit(fact.id, ifItem.id) },
        onContextMenu: e => { e.preventDefault(); e.stopPropagation(); onIfContextMenu?.(ifItem.id, e) },
      }
      return (
        <g key={`if-${ifItem.id}`} className={isEditing ? 'selectable-group pick-target' : 'selectable-group'} style={{ filter: isIfSelected ? 'drop-shadow(0 0 3px var(--accent))' : undefined, pointerEvents: inQueryEdit ? 'none' : undefined }}>
          {(() => {
            const roles = isEditing ? fcRoles : ifItem.roles
            if (roles.length === 2) {
              const mid = ifConsecutiveMidpoint(fact, roles[0], roles[1], cx, cy)
              if (mid) {
                const edge = stadiumEdge(cx, cy, hw, IF_CIRCLE_R, mid.x, mid.y)
                return <line x1={edge.x} y1={edge.y} x2={mid.x} y2={mid.y}
                  stroke={col} strokeWidth={1.2} strokeDasharray="4 2" opacity={0.75}
                  style={{ pointerEvents: 'none' }}/>
              }
            }
            return roles.map(ri => {
              const anchor = roleAnchor(fact, ri, cx, cy)
              const edge   = stadiumEdge(cx, cy, hw, IF_CIRCLE_R, anchor.x, anchor.y)
              return <line key={ri} x1={edge.x} y1={edge.y} x2={anchor.x} y2={anchor.y}
                stroke={col} strokeWidth={1.2} strokeDasharray="4 2" opacity={0.75}
                style={{ pointerEvents: 'none' }}/>
            })
          })()}
          {fr ? (
            // Range defined: show only the text label (no border)
            <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central"
              fontSize={IF_FONT_SIZE} fill={col} fontFamily={VR_FONT}
              style={{ cursor: isDragging ? 'grabbing' : isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab', userSelect: 'none' }}
              {...handlers}>
              {fr}
            </text>
          ) : (
            // No range yet: dashed circle with 'F'
            <>
              <circle cx={cx} cy={cy} r={IF_CIRCLE_R}
                fill="#ffffff" stroke={col} strokeWidth={1.5} strokeDasharray="3 2"
                style={{ cursor: isDragging ? 'grabbing' : isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab' }}
                {...handlers}/>
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central"
                fontSize={9} fill={col} fontFamily="var(--font-mono)" fontWeight={600}
                style={{ pointerEvents: 'none', userSelect: 'none' }}>
                F
              </text>
            </>
          )}
          <rect className="hover-ring" x={cx - hw - 4} y={cy - IF_CIRCLE_R - 4} width={(hw + 4) * 2} height={(IF_CIRCLE_R + 4) * 2} rx={IF_CIRCLE_R + 4}/>
        </g>
      )
    })}

    {/* ── Internal frequency construction circle (stage 2, new constraints only) */}
    {inFrequencyConstruction && store.frequencyConstruction?.stage === 2 && !store.frequencyConstruction?.ifId && (() => {
      const fc = store.frequencyConstruction
      const cx = ifConstrLive?.x ?? fc.x
      const cy = ifConstrLive?.y ?? fc.y
      return (
        <g className="selectable-group pick-target">
          {(() => {
            const roles = fc.roleIndices
            if (roles.length === 2) {
              const mid = ifConsecutiveMidpoint(fact, roles[0], roles[1], cx, cy)
              if (mid) {
                const edge = stadiumEdge(cx, cy, IF_CIRCLE_R, IF_CIRCLE_R, mid.x, mid.y)
                return <line x1={edge.x} y1={edge.y} x2={mid.x} y2={mid.y}
                  stroke="var(--accent)" strokeWidth={1.2} strokeDasharray="4 2" opacity={0.75}
                  style={{ pointerEvents: 'none' }}/>
              }
            }
            return roles.map(ri => {
              const anchor = roleAnchor(fact, ri, cx, cy)
              const edge   = stadiumEdge(cx, cy, IF_CIRCLE_R, IF_CIRCLE_R, anchor.x, anchor.y)
              return <line key={ri} x1={edge.x} y1={edge.y} x2={anchor.x} y2={anchor.y}
                stroke="var(--accent)" strokeWidth={1.2} strokeDasharray="4 2" opacity={0.75}
                style={{ pointerEvents: 'none' }}/>
            })
          })()}
          <circle cx={cx} cy={cy} r={IF_CIRCLE_R}
            fill="#ffffff" stroke="var(--accent)" strokeWidth={1.5} strokeDasharray="3 2"
            style={{ cursor: ifConstrLive ? 'grabbing' : isElementSelecting(store.tool, store.sequenceConstruction) ? 'not-allowed' : 'grab' }}
            onMouseDown={e => {
              e.stopPropagation()
              ifConstrWasDragged.current = false
              ifConstrDragRef.current = { startX: e.clientX, startY: e.clientY, origX: cx, origY: cy }
              setIfConstrLive({ x: cx, y: cy })
            }}
            onClick={e => {
              e.stopPropagation()
              if (ifConstrWasDragged.current) { ifConstrWasDragged.current = false; return }
              store.finishFrequencyConstruction()
            }}
          />
          <rect className="hover-ring" x={cx - IF_CIRCLE_R - 4} y={cy - IF_CIRCLE_R - 4} width={(IF_CIRCLE_R + 4) * 2} height={(IF_CIRCLE_R + 4) * 2} rx={IF_CIRCLE_R + 4}/>
          <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central"
            fontSize={9} fill="var(--accent)" fontFamily="var(--font-mono)" fontWeight={600}
            style={{ pointerEvents: 'none', userSelect: 'none' }}>
            {formatFrequencyRange(fc.range) || 'F'}
          </text>
        </g>
      )
    })()}

    </g>{/* end dimInternalConstraints wrapper */}
  </>
  )
}
