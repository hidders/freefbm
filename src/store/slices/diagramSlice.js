import { findRefMode } from '../../utils/refMode.js'
import { isClassDiagram, classDiagramBounds, classDiagramParts, mappingClassBounds, mappingClassParts, propertyPlace, ROW_H as CLASS_ROW_H } from '../../rdf/classLayout.js'
import { nodeReads } from '../../rdf/classModel.js'
import {
  mkDiagram, occOf, inDiag, cInDiag, cOccOf,
  addOccIfAbsent, addOwnedRefModeOccsIfAbsent, mkOcc,
  normalizeStEps, syncConstraints, rmCOcc,
  mkUniqueness, withMandatoryId, mappingOfDiagram, makeUniqueName, eligibleConstraints, mkConstraintOcc,
} from '../storeHelpers'
import { erdPartsOfDiagram, erdTargetOf } from '../../relational/erdBoxes.js'
import { diagramUnits, tableCompanions, tableRemoval, completeTables, withTableConstraints } from '../../relational/tableUnits.js'
import { isErdDiagram, erdLayout } from '../../relational/erdBoxes.js'
import { boxSchemasOfDiagram } from '../../relational/face.js'
import { relationalModel } from '../../relational/relationalModel.js'
import { neighbourUnits, connectPath } from '../../utils/neighbourhood.js'
import { carriedDiagrams } from '../../mapping/carryDiagrams.js'
import { BASE_ZOOM } from '../../utils/viewScale.js'
import { occurrenceRoleLinks } from '../../diagram/roleLinks.js'

// Module-level variable for pan animation — only used by centerOnElement/centerOnOccurrence
let _panAnimId = null

// A diagram with the external constraints added that all its elements now
// allow and that are about one of `touched` (elements just added by hand
// growing), so that adding neighbours brings the constraints among them.
function withTouchedConstraints(s, d, touched) {
  if (!touched.size) return d
  const shown = new Set((d.occurrences ?? []).map(o => o.schemaElementId))
  const have = new Set((d.constraintOccurrences ?? []).map(co => co.schemaConstraintId))
  const about = (c) => {
    const ids = []
    for (const seq of c.sequences ?? []) for (const m of seq) {
      if (m.factId) ids.push(m.factId.split('_il_')[0])
      if (m.subtypeId) { const st = s.subtypes.find(x => x.id === m.subtypeId); if (st) ids.push(st.subId, st.superId) }
    }
    for (const seq of c.roleSequences ?? []) for (const m of seq) if (m.factId) ids.push(m.factId.split('_il_')[0])
    if (c.targetObjectTypeId) ids.push(c.targetObjectTypeId)
    return ids
  }
  const add = eligibleConstraints(s.constraints.filter(c => c.schemaId === d.schemaId && !have.has(c.id)), s.subtypes, shown, s.facts, d.shownImplicitLinks ?? [])
    .filter(c => about(c).some(id => touched.has(id)))
  if (!add.length) return d
  return { ...d, constraintOccurrences: [...(d.constraintOccurrences ?? []), ...add.map(c => mkConstraintOcc(c.id, c.x ?? 0, c.y ?? 0))] }
}

const ERD_MARGIN = 40
// Add all ready selects what it added up to this many elements.
const SELECT_ADDED_LIMIT = 60

// The extent of the ERD table boxes a diagram draws, or null.
function erdBounds(state, diagram) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  try {
    for (const part of erdPartsOfDiagram(state, diagram))
      for (const b of part.boxes.values()) {
        if (b.x == null) continue
        minX = Math.min(minX, b.x); minY = Math.min(minY, b.y)
        maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h)
      }
  } catch { return null }
  return minX < Infinity ? { minX, minY, maxX, maxY } : null
}

export function createDiagramSlice(set, get) {
  return {
    // ── view ─────────────────────────────────────────────────────────────────

    centerOnElement(id) {
      const { objectTypes, facts, constraints, subtypes, diagrams, activeDiagramId, zoom } = get()
      const diagram = diagrams.find(d => d.id === activeDiagramId)
      const getElemPos = el => {
        const occ = occOf(diagram, el.id)
        return { x: occ?.x ?? el.x, y: occ?.y ?? el.y }
      }

      let wx, wy
      // Tables drawn as an ERD (the diagram of a relational schema, or the
      // relational side of a mapping diagram) are not where the occurrences
      // of their elements are: the table's box, or its column's row.
      const erdParts = erdPartsOfDiagram(get(), diagram)
      const erdAt = erdParts.length ? erdTargetOf(get(), erdParts, id) : null
      if (erdAt) { wx = erdAt.x + erdAt.w / 2; wy = erdAt.y + erdAt.h / 2 }
      // A class diagram (src/rdf/classLayout.js): a class's box, a property's
      // row or the box its line leaves, a constraint node where it was
      // dragged, else the first box it reads.
      if (wx == null && isClassDiagram(get(), diagram)) {
        const parts = classDiagramParts(get(), diagram)
        const at = (b) => { wx = b.x + b.w / 2; wy = b.y + b.h / 2 }
        const c = constraints.find(x => x.id === id)
        const pos = diagram.erdAssertionPositions?.[id]
        if (parts.boxes.has(id)) at(parts.boxes.get(id))
        else if (c && pos) { wx = pos.x; wy = pos.y }
        else if (c?.rule) { const t = nodeReads(c.rule).types.find(t => parts.boxes.has(t.id)); if (t) at(parts.boxes.get(t.id)) }
        else {
          const b = [...parts.boxes.values()].find(b => b.box.rows.some(r => r?.factId === id))
            ?? parts.boxes.get(parts.cv.lines.find(l => l.factId === id)?.from)
          if (b) at(b)
        }
        if (wx == null) return
      }
      // The class side of a mapping diagram: a class's box, a property's row
      // or the box its line leaves.
      if (wx == null && diagram?.mappingId) {
        for (const parts of mappingClassParts(get(), diagram)) {
          const q = parts.boxes.has(id) ? { box: id, row: -1 } : propertyPlace(parts, id)
          const b = q && parts.boxes.get(q.box)
          if (!b) continue
          wx = b.x + b.w / 2
          wy = q.row < 0 ? b.y + b.h / 2 : b.y + b.head + 3 + q.row * CLASS_ROW_H + CLASS_ROW_H / 2
          break
        }
      }
      const ot = wx == null ? objectTypes.find(o => o.id === id) : null
      if (ot) { const p = getElemPos(ot); wx = p.x; wy = p.y }
      if (wx == null) {
        const f = facts.find(f => f.id === id)
        if (f) { const p = getElemPos(f); wx = p.x; wy = p.y }
      }
      if (wx == null) {
        const c = constraints.find(c => c.id === id)
        if (c) {
          const cocc = cOccOf(diagram, id)
          wx = cocc?.x ?? c.x; wy = cocc?.y ?? c.y
        }
      }
      if (wx == null) {
        const st = subtypes.find(s => s.id === id)
        if (st) {
          const sub = objectTypes.find(o => o.id === st.subId) || facts.find(f => f.id === st.subId)
          const sup = objectTypes.find(o => o.id === st.superId) || facts.find(f => f.id === st.superId)
          if (sub && sup) {
            const sp = getElemPos(sub), tp = getElemPos(sup)
            wx = (sp.x + tp.x) / 2; wy = (sp.y + tp.y) / 2
          }
        }
      }
      if (wx == null) {
        const note = (diagram?.notes ?? []).find(n => n.id === id)
        if (note) { wx = note.x; wy = note.y }
      }
      if (wx == null) return
      const svg = document.getElementById('orm2-canvas-svg')
      if (!svg) return
      const rect = svg.getBoundingClientRect()
      const targetX = rect.width  / 2 - wx * zoom
      const targetY = rect.height / 2 - wy * zoom
      const { pan: startPan } = get()
      const fromX = startPan.x, fromY = startPan.y
      const DURATION = 750
      const easeInOut = t => t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t
      const startTime = performance.now()
      if (_panAnimId) cancelAnimationFrame(_panAnimId)
      const step = (now) => {
        const t = Math.min((now - startTime) / DURATION, 1)
        const e = easeInOut(t)
        set({ pan: { x: fromX + (targetX - fromX) * e, y: fromY + (targetY - fromY) * e } })
        if (t < 1) _panAnimId = requestAnimationFrame(step)
        else _panAnimId = null
      }
      _panAnimId = requestAnimationFrame(step)
    },

    // Pans so that the diagram point (wx, wy) is at the canvas centre.
    centerOnPoint(wx, wy) {
      const svg = document.getElementById('orm2-canvas-svg')
      if (!svg || wx == null || wy == null) return
      const { zoom, pan: startPan } = get()
      const rect = svg.getBoundingClientRect()
      const targetX = rect.width / 2 - wx * zoom, targetY = rect.height / 2 - wy * zoom
      const fromX = startPan.x, fromY = startPan.y
      const easeInOut = t => t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t
      const startTime = performance.now()
      if (_panAnimId) cancelAnimationFrame(_panAnimId)
      const step = (now) => {
        const t = Math.min((now - startTime) / 750, 1)
        const e = easeInOut(t)
        set({ pan: { x: fromX + (targetX - fromX) * e, y: fromY + (targetY - fromY) * e } })
        _panAnimId = t < 1 ? requestAnimationFrame(step) : null
      }
      _panAnimId = requestAnimationFrame(step)
    },

    centerOnOccurrence(occurrenceId) {
      const { diagrams, activeDiagramId, zoom } = get()
      const diagram = diagrams.find(d => d.id === activeDiagramId)
      const occ = diagram?.occurrences?.find(o => o.id === occurrenceId)
      if (!occ) return
      const wx = occ.x, wy = occ.y
      const svg = document.getElementById('orm2-canvas-svg')
      if (!svg) return
      const rect = svg.getBoundingClientRect()
      const targetX = rect.width  / 2 - wx * zoom
      const targetY = rect.height / 2 - wy * zoom
      const { pan: startPan } = get()
      const fromX = startPan.x, fromY = startPan.y
      const DURATION = 750
      const easeInOut = t => t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t
      const startTime = performance.now()
      if (_panAnimId) cancelAnimationFrame(_panAnimId)
      const step = (now) => {
        const t = Math.min((now - startTime) / DURATION, 1)
        const e = easeInOut(t)
        set({ pan: { x: fromX + (targetX - fromX) * e, y: fromY + (targetY - fromY) * e } })
        if (t < 1) _panAnimId = requestAnimationFrame(step)
        else _panAnimId = null
      }
      _panAnimId = requestAnimationFrame(step)
    },

    navigateToElement(elementId, elementKind) {
      const { diagrams, activeDiagramId, objectTypes, constraints } = get()
      const isConstraint = constraints.some(c => c.id === elementId)

      // Switch to a diagram that contains the element (prefer active, then any)
      const active = diagrams.find(d => d.id === activeDiagramId)
      const inActive = isConstraint ? cInDiag(active, elementId) : inDiag(active, elementId)
      if (!inActive) {
        const target = diagrams.find(d =>
          d.id !== activeDiagramId && (isConstraint ? cInDiag(d, elementId) : inDiag(d, elementId))
        )
        if (target) get().setActiveDiagram(target.id)
      }

      // Resolve kind for select()
      const kind = elementKind === 'objectType'
        ? (objectTypes.find(o => o.id === elementId)?.kind ?? 'entity')
        : elementKind

      // Allow the diagram switch to settle before selecting and centering
      setTimeout(() => {
        get().select(elementId, kind)
        get().centerOnElement(elementId)
      }, 0)
    },

    setPan(x, y)  { set({ pan: { x, y } }) },
    setZoom(z)    { set({ zoom: Math.min(3, Math.max(0.15, z)) }) },
    zoomBy(delta) { set(s => ({ zoom: Math.min(3, Math.max(0.15, s.zoom + delta * BASE_ZOOM)) })) },
    // An ERD is shown at 100% with its top-left table a margin away from the
    // canvas corner; other diagrams at the origin.
    resetView() {
      const s = get()
      const diagram = s.diagrams?.find(d => d.id === s.activeDiagramId)
      const b = isErdDiagram(s, diagram) ? erdBounds(s, diagram)
        : isClassDiagram(s, diagram) ? classDiagramBounds(s, diagram) : null
      set({ pan: b ? { x: ERD_MARGIN - b.minX, y: ERD_MARGIN - b.minY } : { x: 0, y: 0 }, zoom: BASE_ZOOM })
    },
    fitToContent(vpW = 1200, vpH = 700) {
      const { objectTypes, facts, constraints, diagrams, activeDiagramId } = get()
      const diagram = diagrams?.find(d => d.id === activeDiagramId)
      // An ERD: its table boxes, at most 100%, top-left a margin from the
      // corner (the ORM2 occurrences of its elements are not drawn).
      const classes = isClassDiagram(get(), diagram)
      if (classes || isErdDiagram(get(), diagram)) {
        const b = classes ? classDiagramBounds(get(), diagram) : erdBounds(get(), diagram)
        if (!b) return
        const zoom = Math.max(0.15, Math.min(BASE_ZOOM, (vpW - 2 * ERD_MARGIN) / (b.maxX - b.minX), (vpH - 2 * ERD_MARGIN) / (b.maxY - b.minY)))
        set({ zoom, pan: { x: ERD_MARGIN - b.minX * zoom, y: ERD_MARGIN - b.minY * zoom } })
        return
      }
      const getPos = (el) => {
        const occ = occOf(diagram, el.id)
        return occ ? { x: occ.x, y: occ.y } : { x: el.x, y: el.y }
      }
      // On a mapping diagram the elements of a side drawn as ERD tables keep
      // occurrences that are not drawn; they don't count.
      const erdSides = new Set(diagram?.mappingId ? boxSchemasOfDiagram(get(), diagram) : [])
      const drawn = (el) => inDiag(diagram, el.id) && !erdSides.has(el.schemaId)
      const pts = [
        ...objectTypes.filter(drawn).map(ot => ({ ...getPos(ot), hw: 70, hh: 28 })),
        ...facts.filter(drawn).map(f => ({ ...getPos(f), hw: f.arity * 16, hh: 16 })),
        ...constraints.filter(drawn).map(c => ({ ...getPos(c), hw: 16, hh: 16 })),
        // Rule nodes.
        ...Object.values(diagram?.mappingRulePositions ?? {}).filter(p => p && p.x != null).map(p => ({ x: p.x, y: p.y, hw: 50, hh: 14 })),
      ]
      // The ERD tables of a mapping diagram's relational sides.
      const eb = diagram?.mappingId ? erdBounds(get(), diagram) : null
      if (eb) pts.push({ x: (eb.minX + eb.maxX) / 2, y: (eb.minY + eb.maxY) / 2, hw: (eb.maxX - eb.minX) / 2, hh: (eb.maxY - eb.minY) / 2 })
      // and the class boxes of its RDF sides.
      const cb = diagram?.mappingId ? mappingClassBounds(get(), diagram) : null
      if (cb) pts.push({ x: (cb.minX + cb.maxX) / 2, y: (cb.minY + cb.maxY) / 2, hw: (cb.maxX - cb.minX) / 2, hh: (cb.maxY - cb.minY) / 2 })
      if (!pts.length) return
      const PAD = 40
      const minX = Math.min(...pts.map(p => p.x - p.hw)) - PAD
      const minY = Math.min(...pts.map(p => p.y - p.hh)) - PAD
      const maxX = Math.max(...pts.map(p => p.x + p.hw)) + PAD
      const maxY = Math.max(...pts.map(p => p.y + p.hh)) + PAD
      const worldW = maxX - minX || 800
      const worldH = maxY - minY || 600
      // A mapping diagram is shown as Reset View shows a diagram: at most
      // 100% (at least 50%, where its labels stay readable), with its top-left
      // corner near the canvas corner, so a wide diagram doesn't shrink to a
      // strip in the middle.
      if (diagram?.mappingId) {
        const z = Math.max(0.5 * BASE_ZOOM, Math.min(BASE_ZOOM, vpW / worldW, vpH / worldH))
        set({ zoom: z, pan: { x: -minX * z, y: -minY * z } })
        return
      }
      const zoom = Math.min(vpW / worldW, vpH / worldH, 2 * BASE_ZOOM)
      set({
        zoom,
        pan: {
          x: (vpW - worldW * zoom) / 2 - minX * zoom,
          y: (vpH - worldH * zoom) / 2 - minY * zoom,
        },
      })
    },

    // ── diagram management ───────────────────────────────────────────────────

    addDiagram(name = 'Diagram') {
      const d = mkDiagram(name)   // starts with empty occurrences
      // A diagram of a relational schema starts with PostgreSQL datatypes.
      {
        const s0 = get()
        const active = s0.diagrams.find(x => x.id === s0.activeDiagramId)
        const schema = s0.schemas?.find(x => x.id === active?.schemaId)
        if (schema?.profile === 'relational') d.profileId = active?.profileId ?? 'postgresql'
        // A new diagram next to a mapping diagram draws the same mapping.
        // It starts with no rules (the schema browser lists them to add).
        if (active?.mappingId) { d.mappingId = active.mappingId; d.schemaId = active.schemaId; d.profileId = active.profileId ?? null; d.mappingRuleIds = []; d.mappingRulePositions = {} }
      }
      set(s => {
        // In v2 all diagrams already have explicit occurrences lists (no show-all concept).
        // No migration needed — just add the new empty diagram.
        return { diagrams: [...s.diagrams, d], activeDiagramId: d.id, pan: { x: 0, y: 0 }, zoom: BASE_ZOOM, isDirty: true }
      })
      return d.id
    },

    // A relational schema's diagram can be drawn as an ORM2 diagram or as an
    // entity-relationship diagram (crow's foot, read-only); see ErdView.jsx.
    setDiagramNotation(id, notation) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? { ...d, notation } : d),
        isDirty: true,
      }))
    },

    // How an ERD draws its foreign key lines: 'direct' (straight lines that bend
    // at box corners, the default) or 'orthogonal' (right-angled).
    setErdLines(id, erdLines) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? { ...d, erdLines } : d),
        isDirty: true,
      }))
    },

    // Which sources an RDF class diagram shows (classLayout.js): 'both', the
    // ontology alone, or the shapes alone. The layout is Both's in every view.
    setRdfView(id, rdfView) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? { ...d, rdfView } : d),
        isDirty: true,
      }))
    },

    // Whether an ERD draws the schema's assertions as constraint nodes
    // (ErdAssertions.jsx), and where (centres by assertion RM id).
    setErdAssertions(id, on) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? { ...d, erdAssertions: !!on } : d),
        isDirty: true,
      }))
    },
    setErdAssertionPositions(id, positions) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? { ...d, erdAssertionPositions: { ...(d.erdAssertionPositions ?? {}), ...positions } } : d),
        isDirty: true,
      }))
    },

    // Forgets the ERD box positions (and those of assertion nodes), so the
    // tables are laid out afresh.
    resetErdPositions(id) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? { ...d, erdPositions: {}, erdAssertionPositions: {} } : d),
        isDirty: true,
      }))
    },

    // Puts the result of the ORM2 auto layout (src/layout/ormLayout.js) into a
    // diagram as one undo step: its occurrences and constraint occurrences, and
    // the internal frequency markers of its fact types (stored on the facts).
    applyDiagramLayout(id, { diagram, internalFrequency }) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? diagram : d),
        facts: Object.keys(internalFrequency ?? {}).length
          ? s.facts.map(f => internalFrequency[f.id] ? { ...f, internalFrequency: internalFrequency[f.id] } : f)
          : s.facts,
        isDirty: true,
      }))
    },

    // Top-left corners of ERD table boxes, per diagram: { [entityId]: {x, y} }.
    setErdPositions(id, positions) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? { ...d, erdPositions: { ...(d.erdPositions ?? {}), ...positions } } : d),
        isDirty: true,
      }))
    },

    renameDiagram(id, name) {
      set(s => ({
        diagrams: s.diagrams.map(d => d.id === id ? { ...d, name } : d),
        isDirty: true,
      }))
    },

    deleteDiagram(id) {
      set(s => {
        // Every schema keeps at least one diagram (its active diagram makes it
        // the active schema), so a schema's last diagram can't be deleted.
        const gone = s.diagrams.find(d => d.id === id)
        if (!gone) return {}
        // A mapping diagram can always go; the schema's own diagrams remain.
        const kin = d => d.id !== id && d.schemaId === gone.schemaId && !d.mappingId
        const siblings = gone.mappingId
          ? [...s.diagrams.filter(d => d.id !== id && d.mappingId === gone.mappingId), ...s.diagrams.filter(kin)]
          : s.diagrams.filter(kin)
        if (!siblings.length) return {}
        const newDiagrams = s.diagrams.filter(d => d.id !== id)
        const newActiveId = s.activeDiagramId === id ? siblings[0].id : s.activeDiagramId
        // Schema elements are never deleted when a diagram is removed —
        // they persist as orphaned elements accessible via the schema browser.
        return {
          diagrams:        newDiagrams,
          activeDiagramId: newActiveId,
          isDirty: true,
        }
      })
    },

    setActiveDiagram(id) {
      const { activeDiagramId, multiSelectedIds, diagrams, pan, zoom } = get()
      if (id === activeDiagramId) return

      // Save the current multi-selection and pan/zoom into the outgoing diagram,
      // then restore the incoming diagram's own selection and viewport.
      const savedDiagrams = diagrams.map(d =>
        d.id === activeDiagramId ? { ...d, multiSelectedIds, pan, zoom } : d
      )
      const incoming = savedDiagrams.find(d => d.id === id)
      const restoredSelection = (incoming?.multiSelectedIds ?? []).filter(selId =>
        inDiag(incoming, selId)
      )

      // Rebuild occurrence IDs for the restored selection so the occurrence-aware
      // drag path is taken on the first drag after returning to this diagram.
      const restoredOccIds = restoredSelection.flatMap(selId => {
        const occs = (incoming?.occurrences ?? []).filter(o => o.schemaElementId === selId)
        if (occs.length > 0) return occs.map(o => o.id)
        const cocc = (incoming?.constraintOccurrences ?? []).find(co => co.schemaConstraintId === selId)
        return cocc ? [cocc.id] : []
      })

      set({
        diagrams:        savedDiagrams,
        activeDiagramId: id,
        pan:             incoming?.pan  ?? { x: 0, y: 0 },
        zoom:            incoming?.zoom ?? BASE_ZOOM,
        multiSelectedIds: restoredSelection,
        multiSelectedOccurrenceIds: restoredOccIds,
        selectedRuleIds: [],
        selectedId:       null,
        selectedKind:     null,
        selectedRole:     null,
        selectedUniqueness: null,
        queryEditDraft:  null,
      })
    },

    reorderDiagram(fromIndex, toIndex) {
      set(s => {
        const diagrams = [...s.diagrams]
        const [removed] = diagrams.splice(fromIndex, 1)
        const insertAt  = toIndex > fromIndex ? toIndex - 1 : toIndex
        diagrams.splice(insertAt, 0, removed)
        return { diagrams, isDirty: true }
      })
    },

    // ── growing diagrams by hand (utils/neighbourhood.js) ────────────────────

    // The Add neighbours… picker (NeighbourPicker.jsx) at an occurrence of an
    // object type or objectified fact type, or at a table of an ERD.
    openNeighbourPicker(elementId, occurrenceId = null) {
      const d = get().diagrams.find(x => x.id === get().activeDiagramId)
      if (!d || d.mappingId) return
      set({ neighbourPicker: { diagramId: d.id, elementId, occurrenceId } })
    },
    closeNeighbourPicker() { set({ neighbourPicker: null }) },
    // Growing mode: "+n" badges at elements with neighbours not shown (GrowBadges.jsx).
    setGrowMode(on) { set({ growMode: !!on }) },

    // Adds the chosen neighbourhood units of an element to a diagram as one
    // undo step, placed around the anchor without moving what is there
    // (layout/growPlacement.js). With oneMoreStep, the pre-ticked units of the
    // elements they lead to come too.
    // The placement functions are passed in (layout/growPlacement.js reads the
    // components' geometry, which the store must not import).
    // Connect: adds the shortest chain of fact types / foreign keys between
    // two elements (connectPath), each unit placed beside the element before
    // it, as one undo step. Returns the number of units added, or null when
    // the two are not connected.
    connectElements(diagramId, fromId, toId, { place } = {}) {
      const s0 = get()
      const d0 = s0.diagrams.find(d => d.id === diagramId)
      if (!d0) return null
      const path = connectPath(s0, d0.schemaId, fromId, toId)
      if (!path) {
        set({ readOnlyNotice: 'These two are not connected by fact types or foreign keys' })
        return null
      }
      if (!path.length) return 0
      get().addNeighbours(diagramId, fromId, null, [], { place, given: path })
      return path.length
    },

    // given: [{ unit, anchorId, step }] instead of units around one anchor
    // (Connect: a path, each unit placed around the element before it).
    addNeighbours(diagramId, anchorId, anchorOccId, units, { oneMoreStep = false, place, given = null } = {}) {
      if (given) units = given.map(p => p.unit)
      const s0 = get()
      const d0 = s0.diagrams.find(d => d.id === diagramId)
      if (!d0 || !units.length) return
      const erd = isErdDiagram(s0, d0)
      const beforeOccIds = new Set((d0.occurrences ?? []).map(o => o.id))
      const beforeCoccIds = (d0.constraintOccurrences ?? []).map(o => o.id)
      // An ERD's tables without a stored position are fixed where they are drawn now.
      const frozen = {}
      if (erd) for (const [id, b] of erdLayout(relationalModel(s0, d0.schemaId), d0)) frozen[id] = { x: b.x, y: b.y }
      const shownBefore = new Set((d0.occurrences ?? []).map(o => o.schemaElementId))
      set(st => ({ historyBatch: (st.historyBatch ?? 0) + 1 }))
      try {
        if (erd && Object.keys(frozen).length) get().setErdPositions(diagramId, frozen)
        const plans = given ? given.map(p => ({ ...p, anchorOccId: null })) : units.map(u => ({ unit: u, anchorId, anchorOccId, step: 0 }))
        const planned = new Set(units.map(u => u.ids.join('|')))
        for (const u of units) for (const id of u.ids) get().addElementToDiagram(id, diagramId)
        if (given) {
          const d1 = get().diagrams.find(d => d.id === diagramId)
          for (const p of plans) p.anchorOccId = (d1.occurrences ?? []).find(o => o.schemaElementId === p.anchorId && !o.refModeOwnerOccId)?.id ?? null
        }
        if (oneMoreStep) {
          const d1 = get().diagrams.find(d => d.id === diagramId)
          const more = []
          for (const u of units) for (const far of u.far) {
            if (shownBefore.has(far)) continue
            const farOcc = (d1.occurrences ?? []).find(o => o.schemaElementId === far && !o.refModeOwnerOccId)
            for (const v of neighbourUnits(get(), d1, far)) {
              const k = v.ids.join('|')
              if (!v.defaultOn || v.shown || planned.has(k)) continue
              planned.add(k)
              more.push({ unit: v, anchorId: far, anchorOccId: farOcc?.id ?? null, step: 1 })
            }
          }
          for (const p of more) for (const id of p.unit.ids) get().addElementToDiagram(id, diagramId)
          plans.push(...more)
        }
        if (!erd) {
          const touched = new Set(plans.flatMap(p => [...p.unit.ids, ...p.unit.far]).filter(x => !shownBefore.has(x)))
          set(st => ({ diagrams: st.diagrams.map(d => (d.id === diagramId ? withTouchedConstraints(st, d, touched) : d)) }))
        }
        const s1 = get()
        const d1 = s1.diagrams.find(d => d.id === diagramId)
        if (erd) {
          const boxes = erdLayout(relationalModel(s1, d1.schemaId), d1)
          const pos = place.erd(boxes, new Set(Object.keys(frozen)), plans)
          if (Object.keys(pos).length) get().setErdPositions(diagramId, pos)
        } else {
          const { occ, cocc, freq } = place.orm(s1, diagramId, beforeOccIds, plans, beforeCoccIds)
          set(st => ({
            diagrams: st.diagrams.map(d => d.id !== diagramId ? d : {
              ...d,
              occurrences: d.occurrences.map(o => occ[o.id] ? { ...o, ...occ[o.id] } : o),
              constraintOccurrences: (d.constraintOccurrences ?? []).map(o => cocc[o.id] ? { ...o, ...cocc[o.id] } : o),
            }),
            facts: Object.keys(freq).length ? st.facts.map(f => freq[f.id] ? { ...f, internalFrequency: freq[f.id] } : f) : st.facts,
          }))
        }
        const added = [...new Set(plans.flatMap(p => p.unit.ids))].filter(id => !shownBefore.has(id))
        set({ multiSelectedIds: added, selectedId: null, selectedKind: null, selectedRole: null, selectedUniqueness: null, isDirty: true })
      } finally {
        set(st => ({ historyBatch: Math.max(0, (st.historyBatch ?? 1) - 1) }))
      }
    },

    // Reveal player and Add with players: an occurrence of the player of each
    // of the roles (indexes) of fact type occurrence factOccId, near its role
    // box and outward from the fact type (place: placeRevealed in
    // layout/growPlacement.js, passed in). A role whose connector is drawn
    // already is skipped, and with onlyMissing also a role whose player is
    // shown anywhere on the diagram; a player is added once (a ring fact type).
    // Nothing about the link is stored: it follows from where the new
    // occurrence is (src/diagram/roleLinks.js). One undo step; the new
    // occurrence is selected. Returns the new occurrence ids.
    revealPlayers(diagramId, factOccId, roleIndexes, { place = null, onlyMissing = false } = {}) {
      const s0 = get()
      const d0 = s0.diagrams.find(d => d.id === diagramId)
      const factOcc = d0?.occurrences?.find(o => o.id === factOccId)
      const fact = factOcc && s0.facts.find(f => f.id === factOcc.schemaElementId)
      if (!fact || isErdDiagram(s0, d0)) return []
      const links = occurrenceRoleLinks(d0, s0.facts, s0.objectTypes)
      const expanded = new Set(d0.expandedRefModeOccs ?? [])
      const shown = new Set((d0.occurrences ?? []).filter(o => o.refModeOwnerOccId == null || expanded.has(o.refModeOwnerOccId)).map(o => o.schemaElementId))
      const todo = []
      for (const ri of roleIndexes) {
        const pid = fact.roles[ri]?.objectTypeId
        if (!pid || links.linkOf(factOcc, ri) || (onlyMissing && shown.has(pid)) || todo.some(t => t.pid === pid)) continue
        if (!s0.objectTypes.some(o => o.id === pid) && !s0.facts.some(f => f.id === pid && f.objectified)) continue
        todo.push({ ri, pid })
      }
      if (!todo.length) return []
      const added = []
      set(st => ({ historyBatch: (st.historyBatch ?? 0) + 1 }))
      try {
        for (const { ri, pid } of todo) {
          const occ = mkOcc(pid, factOcc.x, factOcc.y)
          set(st => {
            const ot = st.objectTypes.find(o => o.id === pid && o.kind === 'entity')
              ?? st.facts.find(f => f.id === pid && f.objectified && f.objectifiedKind !== 'value')
            const rm = ot ? findRefMode(ot, st.facts, st.objectTypes) : null
            return { diagrams: st.diagrams.map(d => {
              if (d.id !== diagramId) return d
              let nd = { ...d, occurrences: [...(d.occurrences ?? []), occ] }
              // The player of a reference mode's own fact type is shown with
              // the mode expanded, that fact type occurrence as its own (a
              // collapsed one would take no link from it, roleLinks.js).
              if (rm?.factId === fact.id) nd = {
                ...nd,
                occurrences: nd.occurrences.map(o => o.id === factOccId && !o.refModeOwnerOccId ? { ...o, refModeOwnerOccId: occ.id } : o),
                expandedRefModeOccs: [...(nd.expandedRefModeOccs ?? []), occ.id],
              }
              // Else the mode's own (hidden) occurrences, as addElementToDiagram gives them.
              else if (rm) nd = addOwnedRefModeOccsIfAbsent(nd, pid, rm.vtId, occ.x, occ.y, rm.factId, occ.x, occ.y, rm.vtRoleIndex)
              return nd
            }), isDirty: true }
          })
          const at = place?.(get(), diagramId, factOccId, ri, occ.id)
          if (at) {
            const dx = Math.round(at.x) - occ.x, dy = Math.round(at.y) - occ.y
            set(st => ({ diagrams: st.diagrams.map(d => d.id !== diagramId ? d : {
              ...d,
              occurrences: d.occurrences.map(o => (o.id === occ.id || o.refModeOwnerOccId === occ.id) ? { ...o, x: o.x + dx, y: o.y + dy } : o),
            }) }))
          }
          added.push({ occId: occ.id, pid })
        }
        get().expandBlockedRefModes()
      } finally {
        set(st => ({ historyBatch: Math.max(0, (st.historyBatch ?? 1) - 1) }))
      }
      const last = added[added.length - 1]
      const s1 = get()
      const kind = s1.objectTypes.find(o => o.id === last.pid)?.kind ?? 'fact'
      if (added.length === 1) get().select(last.pid, kind, last.occId)
      else set({ multiSelectedIds: added.map(a => a.pid), multiSelectedOccurrenceIds: added.map(a => a.occId), selectedId: null, selectedKind: null, selectedRole: null, selectedUniqueness: null })
      return added.map(a => a.occId)
    },

    // The Schema Browser's + on a fact type (or objectified fact type): it alone,
    // placed by place (placeOrmUnits in layout/growPlacement.js, passed in)
    // between the shown players it will connect to, or beside the one shown;
    // at its schema position when none is shown. One undo step.
    addFactAlone(factId, diagramId, { place = null } = {}) {
      const s0 = get()
      const d0 = s0.diagrams.find(d => d.id === diagramId)
      const fact = s0.facts.find(f => f.id === factId)
      if (!d0 || !fact) return
      if (!place || diagramUnits(s0, d0)) { get().addElementToDiagram(factId, diagramId, { withPlayers: false }); return }
      const beforeOccIds = new Set((d0.occurrences ?? []).map(o => o.id))
      const beforeCoccIds = (d0.constraintOccurrences ?? []).map(o => o.id)
      const occOfEl = (id) => (d0.occurrences ?? []).find(o => o.schemaElementId === id && !o.refModeOwnerOccId)
      const shownPlayers = [...new Set(fact.roles.map(r => r.objectTypeId).filter(id => id && occOfEl(id)))]
      set(st => ({ historyBatch: (st.historyBatch ?? 0) + 1 }))
      try {
        get().addElementToDiagram(factId, diagramId, { withPlayers: false })
        if (!shownPlayers.length) return
        const plans = [{ unit: { ids: [factId], far: shownPlayers, group: 'relationships' }, anchorId: shownPlayers[0], anchorOccId: occOfEl(shownPlayers[0]).id, step: 0 }]
        const { occ, freq } = place(get(), diagramId, beforeOccIds, plans, beforeCoccIds)
        set(st => ({
          diagrams: st.diagrams.map(d => d.id !== diagramId ? d : { ...d, occurrences: d.occurrences.map(o => occ[o.id] ? { ...o, ...occ[o.id] } : o) }),
          facts: Object.keys(freq).length ? st.facts.map(f => freq[f.id] ? { ...f, internalFrequency: freq[f.id] } : f) : st.facts,
        }))
      } finally {
        set(st => ({ historyBatch: Math.max(0, (st.historyBatch ?? 1) - 1) }))
      }
    },

    // Add with players: the fact type (if not shown) and an occurrence of each
    // role player not shown on the diagram, next to it (revealPlayers).
    // placeFact: as addFactAlone's place.
    addWithPlayers(factId, diagramId, { place = null, placeFact = null } = {}) {
      set(st => ({ historyBatch: (st.historyBatch ?? 0) + 1 }))
      try {
        const shown = (get().diagrams.find(d => d.id === diagramId)?.occurrences ?? []).some(o => o.schemaElementId === factId)
        if (!shown) get().addFactAlone(factId, diagramId, { place: placeFact })
        const s1 = get()
        const d1 = s1.diagrams.find(d => d.id === diagramId)
        const fact = s1.facts.find(f => f.id === factId)
        const occ = (d1?.occurrences ?? []).find(o => o.schemaElementId === factId && !o.refModeOwnerOccId)
        if (!fact || !occ) return
        const added = get().revealPlayers(diagramId, occ.id, fact.roles.map((_, i) => i), { place, onlyMissing: true })
        if (!added.length) get().select(factId, 'fact', occ.id)
      } finally {
        set(st => ({ historyBatch: Math.max(0, (st.historyBatch ?? 1) - 1) }))
      }
    },

    // After Generate tables or Guess ORM2 (inside their undo batch): a twin in
    // the new schema of each diagram of the schema the mapping was made from
    // (mapping/carryDiagrams.js), named alike, after mainDiagramId (the new
    // schema's diagram of everything). A diagram that all rules are about
    // gives its name to mainDiagramId instead. Each twin is laid out by
    // layout(state, diagramId) when given (layout/ormLayout.js, passed in);
    // ERD tables are placed by the ERD's own auto layout. Returns the ids.
    carrySchemaDiagrams(mappingId, fromSchemaId, mainDiagramId, { layout = null } = {}) {
      const s0 = get()
      const m = (s0.mappings ?? []).find(x => x.id === mappingId)
      const main = s0.diagrams.find(d => d.id === mainDiagramId)
      if (!m || !main) return []
      const twins = carriedDiagrams(s0, m, fromSchemaId)
      const ids = []
      let renamed = false
      for (const t of twins) {
        if (t.all && !renamed) { get().renameDiagram(mainDiagramId, t.name); renamed = true; continue }
        get().setActiveDiagram(mainDiagramId)
        const used = new Set(get().diagrams.filter(d => d.schemaId === main.schemaId).map(d => d.name))
        const name = used.has(t.name) ? makeUniqueName(`${t.name} `, used) : t.name
        const id = get().addDiagram(name)
        for (const x of t.elementIds) get().addElementToDiagram(x, id)
        // The subtype links between the types shown.
        {
          const s1 = get()
          const shown = new Set((s1.diagrams.find(x => x.id === id)?.occurrences ?? []).map(o => o.schemaElementId))
          for (const st of s1.subtypes) if (st.schemaId === main.schemaId && shown.has(st.subId) && shown.has(st.superId)) get().addElementToDiagram(st.id, id)
        }
        const d = get().diagrams.find(x => x.id === id)
        if (!(d?.occurrences?.length)) { get().setActiveDiagram(mainDiagramId); get().deleteDiagram(id); continue }
        if (!isErdDiagram(get(), d)) set(st => ({ diagrams: st.diagrams.map(x => (x.id === id
          ? withTouchedConstraints(st, x, new Set((x.occurrences ?? []).map(o => o.schemaElementId))) : x)) }))
        if (layout) { const res = layout(get(), id); if (res) get().applyDiagramLayout(id, res) }
        ids.push(id)
      }
      get().setActiveDiagram(mainDiagramId)
      return ids
    },

    // The selected elements in a new diagram of the same schema, where they
    // are on this one (top-down splitting of a large diagram), and nothing
    // else (a fact type whose players are not selected keeps its roles
    // unconnected there). With move, they leave this diagram, except object
    // types that a fact type left here still needs (the boundary is shown on
    // both). One undo step.
    selectionToNewDiagram(move = false) {
      const s0 = get()
      const src = s0.diagrams.find(d => d.id === s0.activeDiagramId)
      if (!src || src.mappingId) return null
      const known = (id) => s0.objectTypes.some(o => o.id === id) || s0.facts.some(f => f.id === id)
        || s0.subtypes.some(x => x.id === id) || s0.constraints.some(c => c.id === id)
      const ids = [...new Set([...s0.multiSelectedIds, ...(s0.selectedId ? [s0.selectedId] : [])])].filter(known)
      if (!ids.length) return null
      const used = new Set(s0.diagrams.filter(d => d.schemaId === src.schemaId).map(d => d.name))
      const name = makeUniqueName(`${src.name} part `, used)
      const { pan, zoom } = s0
      const erd = isErdDiagram(s0, src)
      const srcBoxes = erd ? erdLayout(relationalModel(s0, src.schemaId), src) : null
      set(st => ({ historyBatch: (st.historyBatch ?? 0) + 1 }))
      let id
      try {
        id = get().addDiagram(name)
        // Exactly the selection: a fact type's players come only when selected.
        for (const x of ids) if (!s0.constraints.some(c => c.id === x)) get().addElementToDiagram(x, id, { withPlayers: false })
        if (move) {
          const s1 = get()
          const sel = new Set(ids)
          const shownHere = new Set((src.occurrences ?? []).map(o => o.schemaElementId))
          const units = diagramUnits(s1, src)
          // An object type stays when a fact type it plays stays on the source.
          const staysFor = (otId) => s1.facts.some(f => shownHere.has(f.id) && !sel.has(f.id) && !(units && sel.has(units.tableOf.get(f.id)))
            && f.roles.some(r => r.objectTypeId === otId) && !f.roles.every(r => sel.has(r.objectTypeId)))
          const removable = ids.filter(x => !s1.objectTypes.some(o => o.id === x) || units || !staysFor(x))
          get().removeMultiSelectionFromDiagram(src.id, removable)
        }
        // The external constraints among the elements, as on the source.
        if (!erd) set(st => ({ diagrams: st.diagrams.map(d => (d.id === id
          ? withTouchedConstraints(st, d, new Set((d.occurrences ?? []).map(o => o.schemaElementId))) : d)) }))
        set(st => ({
          diagrams: st.diagrams.map(d => {
            if (d.id !== id) return d
            // Each new occurrence where its element's (first) occurrence is on the source.
            const map = new Map()
            const taken = new Set()
            const occurrences = d.occurrences.map(o => {
              const owner = o.refModeOwnerOccId ? d.occurrences.find(x => x.id === o.refModeOwnerOccId)?.schemaElementId : null
              const from = (src.occurrences ?? []).find(x => !taken.has(x.id) && x.schemaElementId === o.schemaElementId
                && (owner ? src.occurrences.find(y => y.id === x.refModeOwnerOccId)?.schemaElementId === owner : !x.refModeOwnerOccId))
              if (!from) return o
              taken.add(from.id)
              map.set(from.id, o.id)
              const { id: _i, schemaElementId: _s, refModeOwnerOccId: _r, ...rest } = from
              return { ...o, ...rest }
            })
            const constraintOccurrences = (d.constraintOccurrences ?? []).map(co => {
              const from = (src.constraintOccurrences ?? []).find(x => x.schemaConstraintId === co.schemaConstraintId)
              if (from) return { ...co, x: from.x, y: from.y }
              // Not on the source: between the facts it is about.
              const c = st.constraints.find(x => x.id === co.schemaConstraintId)
              const fids = new Set([...(c?.sequences ?? []), ...(c?.roleSequences ?? [])].flat().map(m => m?.factId?.split('_il_')[0]).filter(Boolean))
              const pts = occurrences.filter(o => fids.has(o.schemaElementId) && !o.refModeOwnerOccId)
              return pts.length ? { ...co, x: Math.round(pts.reduce((a, o) => a + o.x, 0) / pts.length), y: Math.round(pts.reduce((a, o) => a + o.y, 0) / pts.length) - 30 } : co
            })
            const expandedRefModeOccs = [...new Set([...(d.expandedRefModeOccs ?? []),
              ...(src.expandedRefModeOccs ?? []).map(o => map.get(o)).filter(Boolean)])]
            const erdPositions = srcBoxes ? Object.fromEntries([...srcBoxes].filter(([t]) => inDiag(d, t)).map(([t, b]) => [t, { x: b.x, y: b.y }])) : d.erdPositions
            return { ...d, occurrences, constraintOccurrences, expandedRefModeOccs, ...(erdPositions ? { erdPositions } : {}) }
          }),
        }))
        set({ pan, zoom, multiSelectedIds: ids, selectedId: null, selectedKind: null })
      } finally {
        set(st => ({ historyBatch: Math.max(0, (st.historyBatch ?? 1) - 1) }))
      }
      return id
    },

    // A new diagram of the element's schema with just that element, centred,
    // and the Add neighbours… picker open on it.
    newDiagramFrom(elementId) {
      const s0 = get()
      const el = s0.objectTypes.find(o => o.id === elementId) ?? s0.facts.find(f => f.id === elementId)
      const active = s0.diagrams.find(d => d.id === s0.activeDiagramId)
      if (!el || !active || (el.schemaId && active.schemaId && el.schemaId !== active.schemaId)) return
      const base = (el.objectified ? el.objectifiedName : el.name) || 'Diagram'
      const used = new Set(s0.diagrams.filter(d => d.schemaId === active.schemaId).map(d => d.name))
      const name = used.has(base) ? makeUniqueName(`${base} `, used) : base
      set(st => ({ historyBatch: (st.historyBatch ?? 0) + 1 }))
      let id
      try {
        // A new diagram from a mapping diagram would draw the mapping too.
        if (active.mappingId) {
          const back = s0.diagrams.find(d => !d.mappingId && d.schemaId === el.schemaId)
          if (back) get().setActiveDiagram(back.id)
        }
        id = get().addDiagram(name)
        get().addElementToDiagram(elementId, id)
        set({ multiSelectedIds: [], selectedId: elementId, selectedKind: el.kind === 'fact' ? 'fact' : el.kind })
      } finally {
        set(st => ({ historyBatch: Math.max(0, (st.historyBatch ?? 1) - 1) }))
      }
      const s1 = get()
      const d = s1.diagrams.find(x => x.id === id)
      const occ = (d?.occurrences ?? []).find(o => o.schemaElementId === elementId && !o.refModeOwnerOccId)
      // Centred at once (no animation), so the picker opens next to it.
      let wx = occ?.x ?? 0, wy = occ?.y ?? 0
      const parts = erdPartsOfDiagram(s1, d)
      const at = parts.length ? erdTargetOf(s1, parts, elementId) : null
      if (at) { wx = at.x + at.w / 2; wy = at.y + at.h / 2 }
      const svg = typeof document !== 'undefined' ? document.getElementById('orm2-canvas-svg') : null
      const rect = svg?.getBoundingClientRect()
      if (rect) set({ zoom: BASE_ZOOM, pan: { x: rect.width * 0.4 - BASE_ZOOM * wx, y: rect.height / 2 - BASE_ZOOM * wy } })
      set({ neighbourPicker: { diagramId: id, elementId, occurrenceId: occ?.id ?? null } })
      return id
    },

    // The Browser's Add all ready: the fact types (objectified ones included)
    // whose players are all shown, the subtype links between shown types and
    // the external constraints whose elements are all shown, given by id as the
    // Browser lists them. Fact types are placed as the Browser's + places one
    // (place.orm: placeOrmUnits), each constraint near what it constrains
    // (place.constraints: placeConstraintOccs), nothing else moves; with
    // touched, also the constraints the new fact types make ready. One undo
    // step; the new elements are selected when there are at most
    // SELECT_ADDED_LIMIT. Returns how many were added.
    addReadyElements(diagramId, { facts = [], subtypes = [], constraints = [] }, { place, touched = false } = {}) {
      const s0 = get()
      const d0 = s0.diagrams.find(d => d.id === diagramId)
      if (!d0) return 0
      const beforeOccIds = new Set((d0.occurrences ?? []).map(o => o.id))
      const beforeCoccIds = (d0.constraintOccurrences ?? []).map(o => o.id)
      const shownBefore = new Set((d0.occurrences ?? []).map(o => o.schemaElementId))
      const occOfEl = (id) => (d0.occurrences ?? []).find(o => o.schemaElementId === id && !o.refModeOwnerOccId)
      set(st => ({ historyBatch: (st.historyBatch ?? 0) + 1 }))
      try {
        const plans = []
        for (const id of facts) {
          const fact = s0.facts.find(f => f.id === id)
          if (!fact || shownBefore.has(id)) continue
          get().addElementToDiagram(id, diagramId, { withPlayers: false })
          const shownPlayers = [...new Set(fact.roles.map(r => r.objectTypeId).filter(p => p && occOfEl(p)))]
          if (shownPlayers.length)
            plans.push({ unit: { ids: [id], far: shownPlayers, group: 'relationships' }, anchorId: shownPlayers[0], anchorOccId: occOfEl(shownPlayers[0]).id, step: 0 })
        }
        for (const id of subtypes) get().addElementToDiagram(id, diagramId)
        const have = new Set(beforeCoccIds.map(id => d0.constraintOccurrences.find(co => co.id === id)?.schemaConstraintId))
        const newCons = constraints.filter(id => !have.has(id) && s0.constraints.some(c => c.id === id))
        if (newCons.length)
          set(st => ({ diagrams: st.diagrams.map(d => d.id !== diagramId ? d
            : { ...d, constraintOccurrences: [...(d.constraintOccurrences ?? []), ...newCons.map(id => mkConstraintOcc(id, 0, 0))] }) }))
        if (touched && facts.length)
          set(st => ({ diagrams: st.diagrams.map(d => (d.id === diagramId ? withTouchedConstraints(st, d, new Set(facts)) : d)) }))
        if (plans.length && place?.orm) {
          const { occ, freq } = place.orm(get(), diagramId, beforeOccIds, plans, beforeCoccIds)
          set(st => ({
            diagrams: st.diagrams.map(d => d.id !== diagramId ? d : { ...d, occurrences: d.occurrences.map(o => occ[o.id] ? { ...o, ...occ[o.id] } : o) }),
            facts: Object.keys(freq).length ? st.facts.map(f => freq[f.id] ? { ...f, internalFrequency: freq[f.id] } : f) : st.facts,
          }))
        }
        const before = new Set(beforeCoccIds)
        const d1 = get().diagrams.find(d => d.id === diagramId)
        const newCoccIds = (d1.constraintOccurrences ?? []).filter(co => !before.has(co.id)).map(co => co.id)
        if (newCoccIds.length && place?.constraints) {
          const pos = place.constraints(get(), diagramId, newCoccIds)
          set(st => ({ diagrams: st.diagrams.map(d => d.id !== diagramId ? d
            : { ...d, constraintOccurrences: d.constraintOccurrences.map(co => pos[co.id] ? { ...co, ...pos[co.id] } : co) }) }))
        }
        const d2 = get().diagrams.find(d => d.id === diagramId)
        const addedEls = (d2.occurrences ?? []).filter(o => !beforeOccIds.has(o.id) && !o.refModeOwnerOccId).map(o => o.schemaElementId)
        const addedCons = (d2.constraintOccurrences ?? []).filter(co => !before.has(co.id)).map(co => co.schemaConstraintId)
        const n = new Set([...addedEls, ...addedCons]).size + subtypes.filter(id => !(d0.subtypeOccurrences ?? []).includes(id) && (d2.subtypeOccurrences ?? []).includes(id)).length
        // A few are selected, to show what came; hundreds would only weigh on drawing.
        const added = [...new Set([...addedEls, ...addedCons])]
        set({ multiSelectedIds: added.length <= SELECT_ADDED_LIMIT ? added : [], selectedId: null, selectedKind: null, selectedRole: null, selectedUniqueness: null, isDirty: true })
        return n
      } finally {
        set(st => ({ historyBatch: Math.max(0, (st.historyBatch ?? 1) - 1) }))
      }
    },

    // A request to show the Browser's ready elements (the import log's link):
    // the Browser opens on its tab and turns its ready filter on.
    showBrowserReady() {
      get().showSidebarTab('browser', { toggle: false })
      set(st => ({ browserReadyRequest: (st.browserReadyRequest ?? 0) + 1 }))
    },

    // withPlayers: false adds a fact type without its role players (the
    // Schema Browser's +); its roles connect to players shown already, by the
    // nearest-occurrence rule (src/diagram/roleLinks.js).
    addElementToDiagram(elementId, diagramId, { withPlayers = true } = {}) {
      // A diagram shows only elements of its own schema.
      {
        const s = get()
        const target = s.diagrams.find(d => d.id === diagramId)
        const baseId = elementId.includes('_il_') ? elementId.split('_il_')[0] : elementId
        const el = s.objectTypes.find(o => o.id === baseId) ?? s.facts.find(f => f.id === baseId)
          ?? s.subtypes.find(st => st.id === baseId) ?? s.constraints.find(c => c.id === baseId)
        // A mapping diagram shows both schemas of its mapping.
        const m = mappingOfDiagram(s, target)
        const allowed = m ? [m.sourceSchemaId, m.targetSchemaId] : [target?.schemaId]
        if (target && el && el.schemaId && target.schemaId && !allowed.includes(el.schemaId)) return
      }
      set(s => {
        // BFS to collect all OT/fact IDs that must accompany elementId in the diagram.
        // Also tracks implied links that need to be shown.
        //
        // • OT / fact           → add it; for facts also queue all role-player OTs (principle 3)
        // • Subtype             → queue both endpoint OTs (subtype itself is implicit in diagrams)
        // • Constraint          → queue all referenced facts (including implied link parent facts),
        //                         subtype endpoints, target OT; constraint itself added by syncConstraints
        // • Implied link factId → parse "factId_il_roleIndex", queue parent fact, mark implied link shown
        // A relational schema's diagram shows tables whole (tableUnits.js).
        const units = diagramUnits(s, s.diagrams.find(d => d.id === diagramId))
        const idsToAdd = new Set()
        const subtypeIdsToAdd = new Set()
        const impliedLinksToShow = new Set() // "factId:roleIndex"
        const visited  = new Set()
        const queue    = [elementId]

        while (queue.length > 0) {
          const id = queue.shift()
          if (visited.has(id)) continue
          visited.add(id)

          const st = s.subtypes.find(x => x.id === id)
          if (st) {
            subtypeIdsToAdd.add(id)
            if (!visited.has(st.subId))   queue.push(st.subId)
            if (!visited.has(st.superId)) queue.push(st.superId)
            continue
          }

          const con = s.constraints.find(x => x.id === id)
          if (con) {
            if (con.roleSequences)
              for (const seq of con.roleSequences)
                for (const ref of seq)
                  if (ref.factId && !visited.has(ref.factId)) queue.push(ref.factId)
            if (con.sequences)
              for (const seq of con.sequences)
                for (const m of seq) {
                  if (m.kind === 'role' && m.factId) {
                    if (!visited.has(m.factId)) queue.push(m.factId)
                  }
                  if (m.kind === 'subtype' && m.subtypeId && !visited.has(m.subtypeId)) queue.push(m.subtypeId)
                }
            if (con.targetObjectTypeId && !visited.has(con.targetObjectTypeId))
              queue.push(con.targetObjectTypeId)
            continue
          }

          // Check if this is an implied link fact ID (e.g. "abc_il_0")
          if (typeof id === 'string' && id.includes('_il_')) {
            const parts = id.split('_il_')
            if (parts.length === 2) {
              const parentFactId = parts[0]
              const roleIndex = Number(parts[1])
              impliedLinksToShow.add(`${parentFactId}:${roleIndex}`)
              // Queue the parent fact so it gets added to the diagram
              if (!visited.has(parentFactId)) queue.push(parentFactId)
              // Queue the associated object type (role 1 of the implied link = the OT from the parent fact's role)
              const parentFact = s.facts.find(f => f.id === parentFactId)
              if (parentFact && parentFact.roles[roleIndex]?.objectTypeId) {
                const assocId = parentFact.roles[roleIndex].objectTypeId
                if (!visited.has(assocId)) queue.push(assocId)
              }
              continue
            }
          }

          // OT or fact
          const fact = s.facts.find(f => f.id === id)
          const el   = fact ?? s.objectTypes.find(o => o.id === id)
          if (el) {
            idsToAdd.add(id)
            for (const p of tableCompanions(units, id)) if (!visited.has(p)) queue.push(p)
            if (fact && (withPlayers || units))
              for (const r of fact.roles)
                if (r.objectTypeId && !visited.has(r.objectTypeId)) queue.push(r.objectTypeId)
          }
        }

        const targetDiagram = s.diagrams.find(d => d.id === diagramId)
        const existingIds = new Set((targetDiagram?.occurrences ?? []).map(o => o.schemaElementId))

        const updatedDiagrams = s.diagrams.map(d => {
          if (d.id !== diagramId) return d

          let nd = d
          for (const id of idsToAdd) {
            const el = s.objectTypes.find(o => o.id === id) ?? s.facts.find(f => f.id === id)
            if (!el) continue
            // A value type whose only occurrences belong to collapsed reference
            // modes (hidden) gets one of its own, so the fact types added with
            // it don't point at nothing.
            const occsOf = (nd.occurrences ?? []).filter(o => o.schemaElementId === id)
            const expanded = new Set(nd.expandedRefModeOccs ?? [])
            if (occsOf.length && el.kind === 'value' && occsOf.every(o => o.refModeOwnerOccId != null && !expanded.has(o.refModeOwnerOccId)))
              nd = { ...nd, occurrences: [...nd.occurrences, mkOcc(id, el.x ?? 0, el.y ?? 0)] }
            else nd = addOccIfAbsent(nd, id, el.x ?? 0, el.y ?? 0)
            // If this element has a ref mode, also create its owned VT/FT occurrences now
            // so each entity gets its own VT occurrence immediately (not only upon expansion).
            const ownerEl = s.objectTypes.find(o => o.id === id && o.kind === 'entity')
              ?? s.facts.find(f => f.id === id && f.objectified && f.objectifiedKind !== 'value')
            if (ownerEl) {
              const rm = findRefMode(ownerEl, s.facts, s.objectTypes)
              if (rm) {
                const vtEl = s.objectTypes.find(o => o.id === rm.vtId)
                const ftEl = s.facts.find(f => f.id === rm.factId)
                if (vtEl && ftEl) {
                  nd = addOwnedRefModeOccsIfAbsent(nd, id, rm.vtId, vtEl.x ?? 0, vtEl.y ?? 0, rm.factId, ftEl.x ?? 0, ftEl.y ?? 0, rm.vtRoleIndex)
                }
              }
            }
          }

          // Add subtype occurrences with endpoint occurrence IDs (array format)
          if (subtypeIdsToAdd.size > 0) {
            const currentStOccs = new Set(nd.subtypeOccurrences ?? [])
            const newStIds = [...subtypeIdsToAdd].filter(id => !currentStOccs.has(id))
            if (newStIds.length > 0) {
              const newEndpoints = {}
              for (const stId of newStIds) {
                const st = s.subtypes.find(x => x.id === stId)
                if (!st) continue
                const subOcc  = (nd.occurrences ?? []).find(o => o.schemaElementId === st.subId)
                const superOcc = (nd.occurrences ?? []).find(o => o.schemaElementId === st.superId)
                if (subOcc && superOcc) newEndpoints[stId] = [{ subOccId: subOcc.id, superOccId: superOcc.id }]
              }
              nd = {
                ...nd,
                subtypeOccurrences: [...(nd.subtypeOccurrences ?? []), ...newStIds],
                subtypeEndpointOccs: { ...(nd.subtypeEndpointOccs ?? {}), ...newEndpoints },
              }
            }
          }

          // Add implied links to shownImplicitLinks
          const shown = d.shownImplicitLinks || []
          const newShown = new Set(shown)
          for (const ilKey of impliedLinksToShow) newShown.add(ilKey)
          const shownChanged = newShown.size !== shown.length || [...newShown].some(k => !shown.includes(k))

          return {
            ...nd,
            shownImplicitLinks: shownChanged ? [...newShown] : shown,
          }
        })

        // Select all newly added OT/fact IDs as multi-selection (including synced constraints)
        const newlyAdded = [...idsToAdd].filter(id => !existingIds.has(id))
        let syncedDiagrams = syncConstraints(updatedDiagrams, s.constraints, s.subtypes, s.facts)
        // A table comes with its keys and CHECKs, and foreign keys between shown tables.
        if (units) syncedDiagrams = syncedDiagrams.map(d => (d.id === diagramId ? withTableConstraints(s, d) : d))
        const syncedTarget = syncedDiagrams.find(d => d.id === diagramId)
        const existingConstraintIds = new Set((s.diagrams.find(d => d.id === diagramId)?.constraintOccurrences ?? []).map(co => co.schemaConstraintId))
        const newConstraintIds = (syncedTarget?.constraintOccurrences ?? [])
          .map(co => co.schemaConstraintId)
          .filter(id => !existingConstraintIds.has(id))
        const addedIds = newlyAdded.length > 0 ? newlyAdded : [...idsToAdd]
        const multiSelectedIds = [...new Set([...addedIds, ...newConstraintIds])]

        return {
          diagrams: syncedDiagrams,
          multiSelectedIds,
          selectedId: null, selectedKind: null, selectedRole: null, selectedUniqueness: null,
          isDirty: true,
        }
      })
      get().expandBlockedRefModes()
    },

    // Tables shown in part on diagrams of relational schemas completed, e.g.
    // after a transformation gave a table new columns (tableUnits.js).
    completeTableDiagrams() {
      set(s => {
        const c = completeTables(s, s.diagrams)
        return c === s.diagrams ? {} : { diagrams: syncConstraints(c, s.constraints, s.subtypes, s.facts) }
      })
    },

    removeElementFromDiagram(elementId, diagramId) {
      set(s => {
        // If removing a constraint directly, remove it from constraintOccurrences
        const isConstraint = s.constraints.some(c => c.id === elementId)
        if (isConstraint) {
          const updatedDiagrams = s.diagrams.map(d => d.id !== diagramId ? d : rmCOcc(d, elementId))
          return { diagrams: updatedDiagrams, isDirty: true }
        }

        // If removing a subtype directly, remove it from subtypeOccurrences and subtypeEndpointOccs
        const isSubtype = s.subtypes.some(st => st.id === elementId)
        if (isSubtype) {
          const updatedDiagrams = s.diagrams.map(d => {
            if (d.id !== diagramId) return d
            const { [elementId]: _dropped, ...restEndpoints } = d.subtypeEndpointOccs ?? {}
            return {
              ...d,
              subtypeOccurrences: (d.subtypeOccurrences ?? []).filter(id => id !== elementId),
              subtypeEndpointOccs: restEndpoints,
            }
          })
          return { diagrams: updatedDiagrams, isDirty: true }
        }

        // Only the element goes: the roles it played reconnect to another
        // occurrence or are left unconnected (src/diagram/roleLinks.js). In a
        // relational schema's diagram a table goes whole (tableUnits.js).
        const diag = s.diagrams.find(d => d.id === diagramId)
        const units = diagramUnits(s, diag)
        const toRemove = units ? tableRemoval(s, diag, units, [elementId]) : new Set([elementId])

        const updatedDiagrams = s.diagrams.map(d => {
          if (d.id !== diagramId) return d
          // Occurrences drawn as part of a removed one (a collapsed reference
          // mode's value type) go with it.
          const goneOccIds = new Set((d.occurrences ?? []).filter(o => toRemove.has(o.schemaElementId)).map(o => o.id))
          const remainingOccs = (d.occurrences ?? []).filter(o => !toRemove.has(o.schemaElementId) && !goneOccIds.has(o.refModeOwnerOccId))
          const remainingOccIds = new Set(remainingOccs.map(o => o.id))
          const remainingElIds  = new Set(remainingOccs.map(o => o.schemaElementId))
          const newSubtypeEndpointOccs = {}
          const keptStIds = []
          for (const stId of (d.subtypeOccurrences ?? [])) {
            const st = s.subtypes.find(x => x.id === stId)
            if (!st || !remainingElIds.has(st.subId) || !remainingElIds.has(st.superId)) continue
            const remainingPairs = normalizeStEps((d.subtypeEndpointOccs ?? {})[stId])
              .filter(ep => remainingOccIds.has(ep.subOccId) && remainingOccIds.has(ep.superOccId))
            if (remainingPairs.length === 0) continue
            keptStIds.push(stId)
            newSubtypeEndpointOccs[stId] = remainingPairs
          }
          return {
            ...d,
            occurrences: remainingOccs,
            expandedRefModes:    (d.expandedRefModes    ?? []).filter(id => !toRemove.has(id)),
            expandedRefModeOccs: (d.expandedRefModeOccs ?? []).filter(id => remainingOccIds.has(id)),
            subtypeOccurrences:  keptStIds,
            subtypeEndpointOccs: newSubtypeEndpointOccs,
          }
        })
        const syncedDiagrams = syncConstraints(updatedDiagrams, s.constraints, s.subtypes, s.facts)
        return { diagrams: syncedDiagrams, isDirty: true }
      })
    },

    removeOccurrenceFromDiagram(occurrenceId, diagramId) {
      set(s => {
        const diag = s.diagrams.find(d => d.id === diagramId)
        if (!diag) return {}
        const occ = (diag.occurrences ?? []).find(o => o.id === occurrenceId)
        if (!occ) return {}
        const schemaElementId = occ.schemaElementId
        // Remove the occurrence itself and any owned ref-mode occurrences
        let remainingOccs = (diag.occurrences ?? []).filter(o => o.id !== occurrenceId && o.refModeOwnerOccId !== occurrenceId)
        const stillPresent = remainingOccs.some(o => o.schemaElementId === schemaElementId)

        let finalOccs = remainingOccs
        if (!stillPresent) {
          // Last occurrence of this element: in a relational schema's diagram
          // the rest of its table goes too; in ORM2 nothing else does.
          const units = diagramUnits(s, diag)
          if (units) {
            const toRemove = tableRemoval(s, diag, units, [schemaElementId])
            toRemove.delete(schemaElementId)
            finalOccs = remainingOccs.filter(o => !toRemove.has(o.schemaElementId))
          }
        }

        const finalOccIds  = new Set(finalOccs.map(o => o.id))
        const finalElIds   = new Set(finalOccs.map(o => o.schemaElementId))
        const updatedDiagrams = s.diagrams.map(d => {
          if (d.id !== diagramId) return d
          // Remove subtype pairs that pin to the removed occurrence; drop the schema subtype
          // entirely if all its pairs are gone or its schema endpoints are no longer present.
          const newSubtypeEndpointOccs = {}
          const keptStIds = []
          for (const stId of (d.subtypeOccurrences ?? [])) {
            const st = s.subtypes.find(x => x.id === stId)
            if (!st || !finalElIds.has(st.subId) || !finalElIds.has(st.superId)) continue
            const remainingPairs = normalizeStEps((d.subtypeEndpointOccs ?? {})[stId])
              .filter(ep => ep.subOccId !== occurrenceId && ep.superOccId !== occurrenceId)
            if (remainingPairs.length === 0) continue
            keptStIds.push(stId)
            newSubtypeEndpointOccs[stId] = remainingPairs
          }
          return {
            ...d,
            occurrences: finalOccs,
            expandedRefModeOccs: (d.expandedRefModeOccs ?? []).filter(id => id !== occurrenceId && finalOccIds.has(id)),
            subtypeOccurrences:  keptStIds,
            subtypeEndpointOccs: newSubtypeEndpointOccs,
          }
        })
        const syncedDiagrams = syncConstraints(updatedDiagrams, s.constraints, s.subtypes, s.facts)
        return {
          diagrams: syncedDiagrams,
          selectedId:             s.selectedOccurrenceId === occurrenceId ? null : s.selectedId,
          selectedKind:           s.selectedOccurrenceId === occurrenceId ? null : s.selectedKind,
          selectedOccurrenceId:   s.selectedOccurrenceId === occurrenceId ? null : s.selectedOccurrenceId,
          multiSelectedIds:        s.multiSelectedIds.filter(id => id !== schemaElementId || remainingOccs.some(o => o.schemaElementId === id)),
          multiSelectedOccurrenceIds: s.multiSelectedOccurrenceIds.filter(oid => oid !== occurrenceId),
          isDirty: true,
        }
      })
    },

    removeConstraintOccurrenceFromDiagram(cOccId, diagramId) {
      set(s => ({
        diagrams: s.diagrams.map(d =>
          d.id !== diagramId ? d : {
            ...d,
            constraintOccurrences: (d.constraintOccurrences ?? []).filter(co => co.id !== cOccId),
          }
        ),
        selectedId:           s.selectedOccurrenceId === cOccId ? null : s.selectedId,
        selectedOccurrenceId: s.selectedOccurrenceId === cOccId ? null : s.selectedOccurrenceId,
        multiSelectedOccurrenceIds: s.multiSelectedOccurrenceIds.filter(id => id !== cOccId),
        isDirty: true,
      }))
    },

    removeMultiSelectionFromDiagram(diagramId, idsOverride = null) {
      const multiSelectedIds = idsOverride ?? get().multiSelectedIds
      if (multiSelectedIds.length === 0) return
      // Parse implicit link IDs
      const implicitLinkIds = multiSelectedIds.filter(id => id.includes('_il_'))
      const ilKeysToRemove = new Set(implicitLinkIds.map(id => {
        const [factId, roleIndex] = id.split('_il_').map((v, i) => i === 0 ? v : Number(v))
        return `${factId}:${roleIndex}`
      }))
      const ilPosKeysToRemove = new Set(implicitLinkIds.map(id => {
        const [factId, roleIndex] = id.split('_il_').map((v, i) => i === 0 ? v : Number(v))
        return `${factId}:il:${roleIndex}`
      }))
      set(s => {
        // Collect all IDs to remove, including cascade for each selected element
        const cascaded = new Set()
        const constraintIdSetLocal = new Set(s.constraints.map(c => c.id))
        const subtypeIdSetLocal    = new Set(s.subtypes.map(st => st.id))
        // Directly selected constraint IDs (to remove from constraintOccurrences)
        const directConstraintIds = new Set(multiSelectedIds.filter(id => constraintIdSetLocal.has(id)))
        // Directly selected subtype IDs (to remove from subtypeOccurrences)
        const directSubtypeIds = new Set(multiSelectedIds.filter(id => subtypeIdSetLocal.has(id)))
        const diag = s.diagrams.find(d => d.id === diagramId)
        const units = diagramUnits(s, diag)
        const elementIds = multiSelectedIds.filter(id => !constraintIdSetLocal.has(id) && !subtypeIdSetLocal.has(id))
        if (units) tableRemoval(s, diag, units, elementIds).forEach(cid => cascaded.add(cid))
        else for (const id of elementIds) cascaded.add(id)

        const updatedDiagrams = s.diagrams.map(d => {
          if (d.id !== diagramId) return d
          // Remove occurrences for cascaded IDs
          const newOccs = (d.occurrences ?? []).filter(o => !cascaded.has(o.schemaElementId))
          // Remove directly selected constraints from constraintOccurrences
          const newCOccs = (d.constraintOccurrences ?? []).filter(co => !directConstraintIds.has(co.schemaConstraintId))
          // Clean up implicit link positions for removed links
          const newILP = Object.fromEntries(Object.entries(d.implicitLinkPositions ?? {}).filter(([k]) => {
            if (ilPosKeysToRemove.has(k)) return false
            for (const ilKey of ilKeysToRemove) {
              if (k.startsWith(`${ilKey}:if:`)) return false
            }
            return true
          }))
          const remainingElIds = new Set(newOccs.map(o => o.schemaElementId))
          const newOccIds      = new Set(newOccs.map(o => o.id))
          const newSubtypeEndpointOccs2 = {}
          const keptStIds = []
          for (const stId of (d.subtypeOccurrences ?? [])) {
            if (directSubtypeIds.has(stId)) continue
            const st = s.subtypes.find(x => x.id === stId)
            if (!st || !remainingElIds.has(st.subId) || !remainingElIds.has(st.superId)) continue
            const remainingPairs = normalizeStEps((d.subtypeEndpointOccs ?? {})[stId])
              .filter(ep => newOccIds.has(ep.subOccId) && newOccIds.has(ep.superOccId))
            if (remainingPairs.length === 0) continue
            keptStIds.push(stId)
            newSubtypeEndpointOccs2[stId] = remainingPairs
          }
          return {
            ...d,
            occurrences: newOccs,
            constraintOccurrences: newCOccs,
            implicitLinkPositions: newILP,
            shownImplicitLinks: (d.shownImplicitLinks || []).filter(ilKey => !ilKeysToRemove.has(ilKey)),
            expandedRefModes:    (d.expandedRefModes    ?? []).filter(id => !cascaded.has(id)),
            expandedRefModeOccs: (() => { const occSet = new Set(newOccs.map(o => o.id)); return (d.expandedRefModeOccs ?? []).filter(id => occSet.has(id)) })(),
            subtypeOccurrences:  keptStIds,
            subtypeEndpointOccs: newSubtypeEndpointOccs2,
          }
        })
        const syncedDiagrams = syncConstraints(updatedDiagrams, s.constraints, s.subtypes, s.facts)
        return {
          diagrams: syncedDiagrams,
          multiSelectedIds: [],
          multiSelectedOccurrenceIds: [],
          selectedId: null, selectedKind: null, selectedOccurrenceId: null,
          selectedRole: null, selectedUniqueness: null,
          isDirty: true,
        }
      })
    },

    // Remove the current selection from the active diagram without touching the schema.
    // Handles single selection (all element kinds) and multi-selection.
    removeSelectedFromDiagram() {
      const { selectedId, selectedKind, selectedOccurrenceId, selectedUniqueness,
              multiSelectedIds, activeDiagramId } = get()
      if (!activeDiagramId) return

      if (multiSelectedIds.length > 0) {
        get().removeMultiSelectionFromDiagram(activeDiagramId)
        return
      }

      // A selected internal uniqueness bar also carries its fact as selectedId,
      // so handle it first: delete only the constraint, never the fact occurrence.
      // Bars being edited and bars on implicit link facts are left to App.jsx.
      if (selectedUniqueness) {
        if (selectedUniqueness.implied || selectedUniqueness.roleIndex != null) return
        if (get().uniquenessConstruction) return
        const fact = get().facts.find(f => f.id === selectedUniqueness.factId)
        const roles = fact?.uniqueness[selectedUniqueness.uIndex]?.roles
        if (roles) get().removeUniqueness(fact.id, roles)
        get().clearSelection()
        return
      }

      if (!selectedId) return

      if (selectedKind === 'constraint') {
        if (selectedOccurrenceId)
          get().removeConstraintOccurrenceFromDiagram(selectedOccurrenceId, activeDiagramId)
        else
          get().removeElementFromDiagram(selectedId, activeDiagramId)
      } else if (selectedKind === 'subtype') {
        if (selectedOccurrenceId) {
          // occurrenceKey format: "${stId}:${subOccId}:${superOccId}"
          const [stId, rawSub, rawSuper] = selectedOccurrenceId.split(':')
          const subOccId   = rawSub   === 'null' ? null : rawSub
          const superOccId = rawSuper === 'null' ? null : rawSuper
          get().removeSubtypeOccurrenceFromDiagram(stId, subOccId, superOccId, activeDiagramId)
        } else {
          get().removeElementFromDiagram(selectedId, activeDiagramId)
        }
      } else if (selectedKind === 'entity' || selectedKind === 'value' || selectedKind === 'fact') {
        if (selectedOccurrenceId)
          get().removeOccurrenceFromDiagram(selectedOccurrenceId, activeDiagramId)
        else
          get().removeElementFromDiagram(selectedId, activeDiagramId)
      }
      // selectedRole: no-op (sub-element selection, not a whole occurrence)
    },

    // Elements drawn more than once (the multi-occurrence shadow), counted
    // within the scope of the given diagram: on a plain diagram the plain
    // diagrams of its schema, on a mapping or view diagram the diagrams of
    // that mapping. An element shown once in its schema and again on a
    // mapping diagram is not duplicated in either.
    getSharedIds(diagramId = get().activeDiagramId) {
      const { diagrams } = get()
      const scopeOf = d => (d.mappingId ? `m:${d.mappingId}` : `s:${d.schemaId ?? ''}`)
      const own = diagrams.find(d => d.id === diagramId)
      if (!own) return new Set()
      const scope = scopeOf(own)
      const counts = {}
      diagrams.forEach(d => {
        if (scopeOf(d) !== scope) return
        ;(d.occurrences ?? []).forEach(o => { counts[o.schemaElementId] = (counts[o.schemaElementId] || 0) + 1 })
      })
      return new Set(Object.keys(counts).filter(id => counts[id] > 1))
    },
  }
}
