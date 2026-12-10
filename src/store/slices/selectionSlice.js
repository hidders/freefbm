import { findRefMode } from '../../utils/refMode.js'
import { isErdDiagram } from '../../relational/erdBoxes.js'
import { isClassDiagram } from '../../rdf/classLayout.js'
import { boxSchemasOfDiagram } from '../../relational/face.js'
import {
  uid, occOf, inDiag, cInDiag, diagramRuleIds, mappingOfDiagram,
  computeConnectedIds, withSequences,
  mkUniqueness, withMandatoryId,
} from '../storeHelpers'
import { factAsDrawn, defaultFrequencyPos } from '../../utils/frequencyPlacement.js'
import { isDeonticUniqueness } from '../../logic/modality.js'

// The ORM2 element an object of the relational face is selected through.
function rmPrimary(o) {
  if (o.kind === 'table' || o.kind === 'view') return [o.entityId, 'entity']
  if (o.kind === 'column') return [o.factId, 'fact']
  if (o.kind === 'notNull') return [o.rmId.slice(3), 'fact']
  if (o.kind === 'check' && /^ck:[^:]+:(type|role)$/.test(o.rmId)) return [o.rmId.split(':')[1], 'fact']
  const m = o.members?.[0]
  return m ? [m, 'constraint'] : [null, null]
}

// Clears every selection field (without abandoning a construction, as
// clearSelection does).
const NO_SELECTION = {
  selectedId: null, selectedKind: null, selectedRole: null, selectedImplicitLink: null, selectedImplicitLinkRole: null,
  selectedUniqueness: null, selectedMandatoryDot: null, selectedInternalFrequency: null,
  selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [],
  selectedOccurrenceId: null, multiSelectedOccurrenceIds: [],
}

export function createSelectionSlice(set, get) {
  return {
    // ── selection ────────────────────────────────────────────────────────────

    select(id, kind, occurrenceId = null) {
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      if (get().sequenceConstruction) get().abandonSequenceConstruction()
      if (kind === 'implicitLink') {
        const [, roleIndex] = id.split('_il_').map((v, i) => i === 0 ? v : Number(v))
        set({ selectedId: id, selectedKind: 'implicitLink', selectedImplicitLink: roleIndex, selectedRole: null, selectedUniqueness: null, selectedImplicitLinkRole: null,
              selectedMandatoryDot: null, selectedInternalFrequency: null,
              selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [],
              selectedOccurrenceId: null, multiSelectedOccurrenceIds: [] })
        return
      }
      // The element selected before, for Connect with (growItems).
      const prev = get().selectedId
      set({ selectedId: id, selectedKind: kind, selectedRole: null, selectedImplicitLink: null, selectedImplicitLinkRole: null, selectedUniqueness: null,
            previousSelectedId: prev && prev !== id ? prev : get().previousSelectedId ?? null,
            selectedMandatoryDot: null, selectedInternalFrequency: null,
            selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [],
            selectedOccurrenceId: occurrenceId, multiSelectedOccurrenceIds: [] })
    },

    // Selects an object of a relational schema's relational face
    // (relationalView.js): the ORM2 element it stands on is selected as usual,
    // so the canvas highlights it, and selectedRm says which relational object
    // the Inspector shows (while that element stays selected).
    selectRm(obj) {
      if (!obj) return
      let [id, kind] = rmPrimary(obj)
      // A one-column key is an internal uniqueness constraint: select its column.
      if (kind === 'constraint' && !get().constraints.some(c => c.id === id) && obj.columns?.length)
        [id, kind] = [obj.columns[0].split(':')[1], 'fact']
      if (!id) return
      get().select(id, kind)
      set({ selectedRm: { rmId: obj.rmId, id } })
    },

    clearSelection() {
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      if (get().sequenceConstruction) get().abandonSequenceConstruction()
      set({ selectedId: null, selectedKind: null, selectedRole: null, selectedImplicitLink: null, selectedImplicitLinkRole: null, selectedUniqueness: null,
            selectedMandatoryDot: null, selectedInternalFrequency: null,
            selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [], selectedRuleIds: [],
            selectedOccurrenceId: null, multiSelectedOccurrenceIds: [] })
    },

    selectMandatoryDot(factId, roleIndex) {
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      set({ selectedMandatoryDot: { factId, roleIndex }, selectedId: null, selectedKind: null,
            selectedRole: null, selectedUniqueness: null, selectedInternalFrequency: null,
            selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [], selectedRuleIds: [],
            selectedOccurrenceId: null, multiSelectedOccurrenceIds: [] })
    },
    deselectMandatoryDot() { set({ selectedMandatoryDot: null }) },

    // Implied internal constraints derived from a preferred identifier:
    //   - implied unary uniqueness on the role NOT covered by the preferred UC
    //   - implied mandatory on the same role
    // These are read-only — selecting opens an inspector but no edit/delete is permitted.
    selectImpliedUniqueness(factId, roleIndex) {
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      set({ selectedUniqueness: { factId, impliedRoleIndex: roleIndex, implied: true },
            selectedId: null, selectedKind: null, selectedRole: null,
            selectedMandatoryDot: null, selectedInternalFrequency: null,
            selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [], selectedRuleIds: [],
            selectedOccurrenceId: null, multiSelectedOccurrenceIds: [] })
    },
    selectImpliedMandatoryDot(factId, roleIndex) {
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      set({ selectedMandatoryDot: { factId, roleIndex, implied: true },
            selectedId: null, selectedKind: null, selectedRole: null,
            selectedUniqueness: null, selectedInternalFrequency: null,
            selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [], selectedRuleIds: [],
            selectedOccurrenceId: null, multiSelectedOccurrenceIds: [] })
    },

    selectInternalFrequency(factId, ifId) {
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      set({ selectedInternalFrequency: { factId, ifId }, selectedId: null, selectedKind: null,
            selectedRole: null, selectedUniqueness: null, selectedMandatoryDot: null,
            selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [], selectedRuleIds: [],
            selectedOccurrenceId: null, multiSelectedOccurrenceIds: [] })
    },
    deselectInternalFrequency() { set({ selectedInternalFrequency: null }) },

    selectValueRange(desc) {
      set({ selectedValueRange: desc, selectedId: null, selectedKind: null,
            selectedRole: null, selectedUniqueness: null, selectedMandatoryDot: null,
            selectedInternalFrequency: null, selectedCardinalityRange: null, multiSelectedIds: [], selectedRuleIds: [],
            selectedOccurrenceId: null, multiSelectedOccurrenceIds: [] })
    },
    deselectValueRange() { set({ selectedValueRange: null }) },
    removeValueRange(desc) {
      if (desc.otId)          get().updateObjectType(desc.otId, { valueRange: [], valueRangeDeontic: false })
      else if (desc.factId != null) get().updateRole(desc.factId, desc.roleIndex, { valueRange: [], valueRangeDeontic: false })
      else if (desc.nestedFactId)   get().updateFact(desc.nestedFactId, { valueRange: null, valueRangeDeontic: false })
      set({ selectedValueRange: null })
    },

    selectCardinalityRange(desc) {
      set({ selectedCardinalityRange: desc, selectedId: null, selectedKind: null,
            selectedRole: null, selectedUniqueness: null, selectedMandatoryDot: null,
            selectedInternalFrequency: null, selectedValueRange: null, multiSelectedIds: [], selectedRuleIds: [],
            selectedOccurrenceId: null, multiSelectedOccurrenceIds: [] })
    },
    deselectCardinalityRange() { set({ selectedCardinalityRange: null }) },
    removeCardinalityRange(desc) {
      if (desc.otId)          get().updateObjectType(desc.otId, { cardinalityRange: [], cardinalityRangeDeontic: false })
      else if (desc.factId != null) get().updateRole(desc.factId, desc.roleIndex, { cardinalityRange: [], cardinalityRangeDeontic: false })
      else if (desc.nestedFactId)   get().updateFact(desc.nestedFactId, { cardinalityRange: null, cardinalityRangeDeontic: false })
      set({ selectedCardinalityRange: null })
    },

    removeMandatoryRole(factId, roleIndex) {
      set(s => ({
        facts: s.facts.map(f => {
          if (f.id !== factId) return f
          const roles = f.roles.map((r, i) => i === roleIndex ? withMandatoryId({ ...r, mandatory: false, mandatoryDeontic: false }) : r)
          return { ...f, roles }
        }),
        selectedMandatoryDot: null,
        isDirty: true,
      }))
    },

    selectAll() {
      const { objectTypes, facts, constraints, subtypes, diagrams, activeDiagramId } = get()
      const activeDiagram = diagrams.find(d => d.id === activeDiagramId)

      // Schemas drawn as ERD tables (an ERD, or a mapping diagram's relational
      // sides): of those only the tables are selected, as whole boxes.
      const erdSchemas = new Set(isErdDiagram(get(), activeDiagram) || isClassDiagram(get(), activeDiagram) ? [activeDiagram.schemaId]
        : activeDiagram ? boxSchemasOfDiagram(get(), activeDiagram) : [])
      const onErd = (el) => erdSchemas.has(el.schemaId)
      const visible = (id) => inDiag(activeDiagram, id)

      const shownILKeys = new Set(activeDiagram?.shownImplicitLinks ?? [])
      const impliedLinkIds = facts
        .filter(f => f.objectified && visible(f.id))
        .flatMap(f => (f.implicitLinks || []).map((_, i) => `${f.id}:${i}`))
        .filter(key => shownILKeys.has(key))
        .map(key => { const [fid, ri] = key.split(':'); return `${fid}_il_${ri}` })

      const ids = [
        ...objectTypes.filter(o  => visible(o.id) && (!onErd(o) || o.kind === 'entity')).map(o  => o.id),
        ...facts       .filter(f  => visible(f.id) && !onErd(f)).map(f  => f.id),
        // Constraint positions live in constraintOccurrences, not occurrences
        ...constraints .filter(c  => activeDiagram && cInDiag(activeDiagram, c.id) && !onErd(c)).map(c  => c.id),
        ...subtypes    .filter(st => visible(st.id) && !onErd(st)).map(st => st.id),
        ...impliedLinkIds,
      ]
      // Clear occurrence IDs left by an earlier band selection; otherwise moves would
      // act on that stale subset instead of on everything selected here.
      // On a mapping diagram its rule nodes too.
      const mapping = activeDiagram?.mappingId ? mappingOfDiagram(get(), activeDiagram) : null
      const ruleIds = mapping ? [...diagramRuleIds(activeDiagram, mapping)] : []
      set({ multiSelectedIds: ids, multiSelectedOccurrenceIds: [],
            selectedId: null, selectedKind: null, selectedOccurrenceId: null,
            selectedRole: null, selectedUniqueness: null, selectedRuleIds: ruleIds })
    },

    shiftSelect(id, occurrenceId = null) {
      set(s => {
        const base = s.multiSelectedIds.length > 0
          ? s.multiSelectedIds
          : (s.selectedId ? [s.selectedId] : [])
        const baseOccs = s.multiSelectedOccurrenceIds.length > 0
          ? s.multiSelectedOccurrenceIds
          : (s.selectedOccurrenceId ? [s.selectedOccurrenceId] : [])

        const isRemoving = occurrenceId ? baseOccs.includes(occurrenceId) : base.includes(id)

        let nextBase = isRemoving ? base.filter(i => i !== id) : (base.includes(id) ? base : [...base, id])
        let nextOccs = occurrenceId
          ? (isRemoving ? baseOccs.filter(o => o !== occurrenceId) : [...baseOccs, occurrenceId])
          : baseOccs

        // When adding/removing an entity with a collapsed ref-mode, also add/remove
        // the implied fact type and value type (only for schema-level operations).
        if (!occurrenceId || !isRemoving) {
          const ot = s.objectTypes.find(o => o.id === id)
                 ?? s.facts.find(f => f.id === id && f.objectified)
          if (ot) {
            const rm = findRefMode(ot, s.facts, s.objectTypes)
            if (rm) {
              const activeDiag = s.diagrams.find(d => d.id === s.activeDiagramId)
              const expOccs = new Set(activeDiag?.expandedRefModeOccs ?? [])
              const anyExpanded = (activeDiag?.occurrences ?? []).some(o => o.schemaElementId === id && expOccs.has(o.id))
              if (!anyExpanded) {
                if (isRemoving) {
                  nextBase = nextBase.filter(i => i !== rm.factId && i !== rm.vtId)
                } else {
                  if (!nextBase.includes(rm.factId)) nextBase = [...nextBase, rm.factId]
                  if (!nextBase.includes(rm.vtId))   nextBase = [...nextBase, rm.vtId]
                }
              }
            }
          }
        }
        return { multiSelectedIds: nextBase, multiSelectedOccurrenceIds: nextOccs,
                 selectedId: null, selectedKind: null, selectedOccurrenceId: null,
                 selectedRole: null, selectedUniqueness: null }
      })
    },

    setMultiSelection(ids, occurrenceIds = []) {
      if (ids.length === 0) {
        set({ multiSelectedIds: [], multiSelectedOccurrenceIds: [],
              selectedId: null, selectedKind: null, selectedOccurrenceId: null,
              selectedRole: null, selectedUniqueness: null })
      } else {
        set(s => {
          const activeDiagMulti = s.diagrams.find(d => d.id === s.activeDiagramId)
          const expOccsMulti = new Set(activeDiagMulti?.expandedRefModeOccs ?? [])
          const result = [...ids]
          const idSet = new Set(ids)
          for (const id of ids) {
            const ot = s.objectTypes.find(o => o.id === id)
                   ?? s.facts.find(f => f.id === id && f.objectified)
            const anyExpanded = (activeDiagMulti?.occurrences ?? []).some(o => o.schemaElementId === id && expOccsMulti.has(o.id))
            if (!ot || anyExpanded) continue
            const rm = findRefMode(ot, s.facts, s.objectTypes)
            if (!rm) continue
            if (!idSet.has(rm.factId)) { idSet.add(rm.factId); result.push(rm.factId) }
            if (!idSet.has(rm.vtId))   { idSet.add(rm.vtId);   result.push(rm.vtId) }
          }
          return { multiSelectedIds: result, multiSelectedOccurrenceIds: occurrenceIds,
                   selectedId: null, selectedKind: null, selectedOccurrenceId: null,
                   selectedRole: null, selectedUniqueness: null }
        })
      }
    },

    clearMultiSelection() {
      set({ multiSelectedIds: [], multiSelectedOccurrenceIds: [] })
    },

    alignMultiSelection(axis) {
      const { multiSelectedIds, multiSelectedOccurrenceIds, activeDiagramId, diagrams, objectTypes, facts } = get()
      if (multiSelectedIds.length < 2) return
      const idSet   = new Set(multiSelectedIds)
      const diagram = diagrams.find(d => d.id === activeDiagramId)
      if (!diagram) return

      // Collect ref-mode fact/VT IDs whose parent entity has a collapsed ref-mode
      // in this diagram — these are rendered as part of the entity node and must
      // not participate in alignment as independent elements.
      const expOccsAlign = new Set(diagram.expandedRefModeOccs ?? [])
      const impliedCollapsed = new Set()
      for (const id of multiSelectedIds) {
        const ot = objectTypes.find(o => o.id === id)
               ?? facts.find(f => f.id === id && f.objectified)
        if (!ot) continue
        const rm = findRefMode(ot, facts, objectTypes)
        const anyExpandedAlign = (diagram.occurrences ?? []).some(o => o.schemaElementId === id && expOccsAlign.has(o.id))
        if (!rm || anyExpandedAlign) continue
        impliedCollapsed.add(rm.factId)
        impliedCollapsed.add(rm.vtId)
      }

      // Constraint positions live in constraintOccurrences, separate from the
      // object type and fact type occurrences, so both lists are aligned.
      // Occurrences tracked by the selection (band select, clicks) are used as
      // they are; a selected element without a tracked occurrence (Cmd+A) takes
      // part with every one of its occurrences in this diagram.
      const occs  = diagram.occurrences ?? []
      const coccs = diagram.constraintOccurrences ?? []
      const occIdSet = new Set(multiSelectedOccurrenceIds)
      const tracked  = new Set([
        ...occs.filter(o => occIdSet.has(o.id)).map(o => o.schemaElementId),
        ...coccs.filter(co => occIdSet.has(co.id)).map(co => co.schemaConstraintId),
      ])
      const selOccs = occs.filter(o =>
        !impliedCollapsed.has(o.schemaElementId) &&
        (occIdSet.has(o.id) || (idSet.has(o.schemaElementId) && !tracked.has(o.schemaElementId)))
      )
      const selCoccs = coccs.filter(co =>
        occIdSet.has(co.id) || (idSet.has(co.schemaConstraintId) && !tracked.has(co.schemaConstraintId))
      )
      const all = [...selOccs, ...selCoccs]
      if (all.length < 2) return
      const target = Math.round(all.reduce((sum, o) => sum + o[axis], 0) / all.length)

      const movedOccIds  = new Set(selOccs.map(o => o.id))
      const movedCoccIds = new Set(selCoccs.map(co => co.id))
      set(s => {
        // Internal frequency markers store absolute (schema-level) positions and
        // follow the fact's first occurrence (see moveOccurrence).
        const freqShift = {}
        for (const f of s.facts) {
          if (!f.internalFrequency?.length) continue
          const first = occOf(diagram, f.id)
          if (first && movedOccIds.has(first.id)) freqShift[f.id] = target - first[axis]
        }
        return {
          diagrams: s.diagrams.map(d => d.id !== activeDiagramId ? d : {
            ...d,
            occurrences: (d.occurrences ?? []).map(o =>
              movedOccIds.has(o.id) ? { ...o, [axis]: target } : o),
            constraintOccurrences: (d.constraintOccurrences ?? []).map(co =>
              movedCoccIds.has(co.id) ? { ...co, [axis]: target } : co),
          }),
          facts: Object.keys(freqShift).length === 0 ? s.facts : s.facts.map(f => !freqShift[f.id] ? f : {
            ...f,
            internalFrequency: f.internalFrequency.map(if_ => ({ ...if_, [axis]: if_[axis] + freqShift[f.id] })),
          }),
          isDirty: true,
        }
      })
    },

    deleteMultiSelection() {
      const { multiSelectedIds, linkDraft, sequenceConstruction } = get()
      if (multiSelectedIds.length === 0) return
      const idSet = new Set(multiSelectedIds)
      // Parse implicit link IDs
      const implicitLinkIds = new Set(multiSelectedIds.filter(id => id.includes('_il_')))
      const implicitLinksToDelete = []
      for (const id of implicitLinkIds) {
        const [factId, roleIndex] = id.split('_il_').map((v, i) => i === 0 ? v : Number(v))
        implicitLinksToDelete.push({ factId, roleIndex })
      }
      const ilKeysToRemove = new Set(implicitLinksToDelete.map(il => `${il.factId}:${il.roleIndex}`))
      const ilPosKeysToRemove = new Set(implicitLinksToDelete.map(il => `${il.factId}:il:${il.roleIndex}`))
      const requery = []
      set(s => {
        const otIds   = new Set(s.objectTypes.filter(o => idSet.has(o.id)).map(o => o.id))
        const factIds = new Set(s.facts.filter(f => idSet.has(f.id) &&
          !(linkDraft?.type === 'roleAssign' && linkDraft?.factId === f.id)).map(f => f.id))
        const stIds   = new Set(s.subtypes.filter(st => idSet.has(st.id)).map(st => st.id))
        const conIds  = new Set(s.constraints.filter(c => idSet.has(c.id) &&
          !(sequenceConstruction?.constraintId === c.id)).map(c => c.id))

        // Subtypes removed because their OT endpoint is also being deleted
        const implicitStIds = new Set(s.subtypes
          .filter(st => otIds.has(st.subId) || otIds.has(st.superId))
          .map(st => st.id))
        const allStIds = new Set([...stIds, ...implicitStIds])

        return {
          objectTypes: s.objectTypes.filter(o => !otIds.has(o.id)),
          facts: s.facts
            .filter(f => !factIds.has(f.id))
            .map(f => ({
              ...f,
              roles: f.roles.map(r => otIds.has(r.objectTypeId) ? { ...r, objectTypeId: null } : r),
            })),
          subtypes: s.subtypes.filter(st => !allStIds.has(st.id)),
          constraints: s.constraints
            .filter(c => !conIds.has(c.id))
            .map(c => {
              let updated = c
              // Remove role-sequence refs to deleted facts
              if (updated.roleSequences) {
                updated = { ...updated, roleSequences: updated.roleSequences.map(g => g.filter(r => !factIds.has(r.factId))) }
              }
              // Remove subtype refs from sequences
              if (updated.sequences) {
                const positionsToRemove = new Set()
                updated.sequences.forEach(g => g.forEach((m, i) => {
                  if (m.kind === 'subtype' && allStIds.has(m.subtypeId)) positionsToRemove.add(i)
                }))
                if (positionsToRemove.size > 0) {
                  const { constraint, changed } = withSequences(updated, updated.sequences.map(g => g.filter((_, i) => !positionsToRemove.has(i))))
                  if (changed) requery.push(c.id)
                  updated = constraint
                }
                updated = { ...updated, subtypeIds: (updated.subtypeIds || []).filter(sid => !allStIds.has(sid)) }
              } else {
                updated = { ...updated, subtypeIds: (updated.subtypeIds || []).filter(sid => !allStIds.has(sid)) }
              }
              return updated
            }),
          diagrams: s.diagrams.map(d => {
            // Remove occurrences for deleted elements
            let nd = { ...d, occurrences: (d.occurrences ?? []).filter(o =>
              !otIds.has(o.schemaElementId) && !factIds.has(o.schemaElementId) && !conIds.has(o.schemaElementId)
            )}
            // Clean up implicit link positions
            const newILP = Object.fromEntries(
              Object.entries(nd.implicitLinkPositions ?? {}).filter(([k]) => {
                if (ilPosKeysToRemove.has(k)) return false
                for (const ilKey of ilKeysToRemove) {
                  if (k.startsWith(`${ilKey}:if:`)) return false
                }
                return true
              })
            )
            nd = { ...nd, implicitLinkPositions: newILP, shownImplicitLinks: (d.shownImplicitLinks || []).filter(ilKey => !ilKeysToRemove.has(ilKey)) }
            return nd
          }),
          selectedId: null,
          selectedKind: null,
          selectedRole: null,
          multiSelectedIds: [],
          selectedOccurrenceId: null,
          multiSelectedOccurrenceIds: [],
          isDirty: true,
        }
      })
      requery.forEach(id => get()._refreshInferredQueries(id))
    },

    selectConnected() {
      const s = get()
      const startId = s.multiSelectedIds.length > 0 ? s.multiSelectedIds[0] : s.selectedId
      if (!startId) return
      const ids = computeConnectedIds(startId, s)
      set({ multiSelectedIds: ids, selectedId: null, selectedKind: null,
            selectedRole: null, selectedUniqueness: null })
    },

    // A construction starts from a role box (the Internal uniqueness tool): that
    // role is the first one. The Inspector shows the constraint being built
    // (UniquenessConstructionInspector) with its modality and preferred
    // identifier, applied on Done; Cancel discards everything.
    startUniquenessConstruction(factId, roleIndex = null) {
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      if (get().sequenceConstruction) get().abandonSequenceConstruction()
      set({ uniquenessConstruction: { factId, roleIndices: roleIndex == null ? [] : [roleIndex], deontic: false, preferred: false },
            ...NO_SELECTION })
    },
    setUniquenessConstruction(patch) {
      set(s => s.uniquenessConstruction ? { uniquenessConstruction: { ...s.uniquenessConstruction, ...patch } } : {})
    },
    toggleUniquenessConstructionRole(roleIndex) {
      set(s => {
        const uc = s.uniquenessConstruction
        if (!uc) return {}
        const has = uc.roleIndices.includes(roleIndex)
        return { uniquenessConstruction: {
          ...uc,
          roleIndices: has ? uc.roleIndices.filter(i => i !== roleIndex) : [...uc.roleIndices, roleIndex],
        }}
      })
    },
    abandonUniquenessConstruction() {
      set({ uniquenessConstruction: null })
    },
    commitUniquenessConstruction() {
      const uc = get().uniquenessConstruction
      set({ uniquenessConstruction: null })
      if (!uc) return
      const fact = get().facts.find(f => f.id === uc.factId)
      if (!fact) return

      if (uc.uIndex != null) {
        // Editing an existing constraint: same constraint (id), other roles
        const old = fact.uniqueness[uc.uIndex]
        if (!old) return
        if (uc.roleIndices.length === 0) {
          // All roles removed — bar deleted, return to fact inspector
          get().toggleUniqueness(uc.factId, old.roles)
          get().select(uc.factId, 'fact')
          return
        }
        const newIdx = get().setUniquenessRoles(uc.factId, uc.uIndex, uc.roleIndices)
        // A role set another bar already has leaves everything intact
        if (newIdx < 0) { get().selectUniqueness(uc.factId, uc.uIndex); return }
      } else {
        // New constraint
        if (uc.roleIndices.length === 0) return
        const key = JSON.stringify([...uc.roleIndices].sort((a, b) => a - b))
        const exists = fact.uniqueness.some(u => JSON.stringify([...u.roles].sort((a, b) => a - b)) === key)
        if (!exists) get().toggleUniqueness(uc.factId, uc.roleIndices)
      }
      // The fields set in the Inspector while the roles were chosen
      get()._applyUniquenessFields(uc.factId, uc.roleIndices, uc)
      const after = get().facts.find(f => f.id === uc.factId)
      const sk = rs => JSON.stringify([...rs].sort((a, b) => a - b))
      const idx = after?.uniqueness.findIndex(u => sk(u.roles) === sk(uc.roleIndices)) ?? -1
      if (idx >= 0) get().selectUniqueness(uc.factId, idx)
    },
    _applyUniquenessFields(factId, roles, { deontic, preferred }) {
      const fact = get().facts.find(f => f.id === factId)
      if (!fact || preferred == null) return
      const sk = rs => JSON.stringify([...rs].sort())
      const isOn = (fact.preferredUniqueness || []).some(pu => sk(pu) === sk(roles))
      const want = !!preferred && roles.length === fact.arity - 1
      if (want !== isOn) get().setPreferredUniqueness(factId, roles)
      get().setUniquenessDeontic(factId, roles, !!deontic && !want)
    },
    updateUniquenessRoles(factId, uIndex, newRoles) {
      const newIdx = get().setUniquenessRoles(factId, uIndex, newRoles)
      if (newIdx >= 0) get().selectUniqueness(factId, newIdx)
    },
    addUniquenessBar(factId) {
      const fact = get().facts.find(f => f.id === factId)
      if (!fact) return
      const newRoles = []
      const hasEmpty = fact.uniqueness.some(u => u.roles.length === 0)
      if (hasEmpty) return
      get().toggleUniqueness(factId, newRoles)
      const updated = get().facts.find(f => f.id === factId)
      if (!updated) return
      const newIdx = updated.uniqueness.findIndex(u => u.roles.length === 0)
      if (newIdx >= 0) get().selectUniqueness(factId, newIdx)
    },
    addInternalFrequencyBar(factId) {
      const fact = get().facts.find(f => f.id === factId)
      if (!fact) return
      const ifId = uid()
      const pos = defaultFrequencyPos(factAsDrawn(get(), factId))
      set(s => ({
        facts: s.facts.map(f => f.id !== factId ? f : {
          ...f,
          internalFrequency: [...(f.internalFrequency || []), {
            id: ifId, roles: [], range: [], ...pos,
          }],
        }),
        isDirty: true,
      }))
      get().selectInternalFrequency(factId, ifId)
    },
    startUniquenessEdit(factId, uIndex) {
      const fact = get().facts.find(f => f.id === factId)
      if (!fact) return
      const roleIndices = [...fact.uniqueness[uIndex].roles]
      const sk = rs => JSON.stringify([...rs].sort())
      const preferred = (fact.preferredUniqueness || []).some(pu => sk(pu) === sk(roleIndices))
      const deontic = isDeonticUniqueness(fact, roleIndices)
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      if (get().sequenceConstruction) get().abandonSequenceConstruction()
      set({
        uniquenessConstruction: { factId, roleIndices, uIndex, deontic, preferred },
        selectedId: factId, selectedKind: 'fact',
        selectedUniqueness: { factId, uIndex },
        selectedRole: null, selectedMandatoryDot: null, selectedInternalFrequency: null,
        selectedValueRange: null, selectedCardinalityRange: null, multiSelectedIds: [],
        selectedOccurrenceId: null, multiSelectedOccurrenceIds: [],
      })
    },

    // ── Internal frequency construction ──────────────────────────────────────
    // Starts from a role box (the Internal frequency tool), which is the first
    // role. The Inspector (FrequencyConstructionInspector) holds the range and
    // modality, which may be set at any time; Done commits roles, range (which
    // may stay empty) and modality, Cancel discards them.
    startFrequencyConstruction(factId, roleIndex = null) {
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().sequenceConstruction) get().abandonSequenceConstruction()
      const fact = get().facts.find(f => f.id === factId)
      if (!fact) return
      const roleIndices = roleIndex == null ? [] : [roleIndex]
      const pos = defaultFrequencyPos(factAsDrawn(get(), factId), roleIndices)
      set({ frequencyConstruction: { stage: 2, factId, ...pos, roleIndices, ifId: null, moved: false, range: [], deontic: false },
            ...NO_SELECTION })
    },
    moveFrequencyConstructionCircle(x, y) {
      set(s => s.frequencyConstruction
        ? { frequencyConstruction: { ...s.frequencyConstruction, x, y, moved: true } } : {})
    },
    toggleFrequencyConstructionRole(roleIndex) {
      set(s => {
        const fc = s.frequencyConstruction
        if (!fc || fc.stage !== 2) return {}
        const has = fc.roleIndices.includes(roleIndex)
        const roleIndices = has ? fc.roleIndices.filter(i => i !== roleIndex) : [...fc.roleIndices, roleIndex]
        // A new marker follows the chosen roles until the user drags it
        const pos = fc.ifId == null && !fc.moved ? defaultFrequencyPos(factAsDrawn(s, fc.factId), roleIndices) : {}
        return { frequencyConstruction: { ...fc, roleIndices, ...pos } }
      })
    },
    setFrequencyConstruction(patch) {
      set(s => s.frequencyConstruction ? { frequencyConstruction: { ...s.frequencyConstruction, ...patch } } : {})
    },
    // Done: commit the roles with the range and modality set in the Inspector.
    finishFrequencyConstruction() {
      const fc = get().frequencyConstruction
      if (!fc || fc.stage !== 2) return
      if (fc.ifId == null && fc.roleIndices.length === 0) {
        set({ frequencyConstruction: { ...fc, warning: 'Pick at least one role first' } })
        return
      }
      set({ frequencyConstruction: null, tool: 'select' })
      const range = fc.range ?? []
      if (fc.ifId != null) {
        if (fc.roleIndices.length === 0) {
          get().removeInternalFrequency(fc.factId, fc.ifId)
          get().select(fc.factId, 'fact')
          return
        }
        get().updateInternalFrequency(fc.factId, fc.ifId, {
          roles: fc.roleIndices, x: fc.x, y: fc.y, range, deontic: !!fc.deontic,
        })
        get().selectInternalFrequency(fc.factId, fc.ifId)
        return
      }
      const ifId = uid()
      set(s => ({
        facts: s.facts.map(f => f.id !== fc.factId ? f : {
          ...f,
          internalFrequency: [...(f.internalFrequency || []), {
            id: ifId, roles: [...fc.roleIndices], range, x: fc.x, y: fc.y,
            ...(fc.deontic ? { deontic: true } : {}),
          }],
        }),
        isDirty: true,
      }))
      get().selectInternalFrequency(fc.factId, ifId)
    },
    updateFrequencyConstructionRange(range) {
      set(s => s.frequencyConstruction
        ? { frequencyConstruction: { ...s.frequencyConstruction, range } } : {})
    },
    abandonFrequencyConstruction() {
      set({ frequencyConstruction: null })
    },
    commitFrequencyConstruction() {
      const fc = get().frequencyConstruction
      set({ frequencyConstruction: null, tool: 'select' })
      if (!fc || fc.stage !== 3) return
      if (fc.constraintId != null) {
        // External frequency constraint
        get().updateConstraint(fc.constraintId, { frequency: fc.range ?? [] })
        return
      }
      if (fc.ifId != null) {
        // Editing an existing IF constraint
        const fact = get().facts.find(f => f.id === fc.factId)
        if (!fact) return
        const ifExists = (fact.internalFrequency || []).some(i => i.id === fc.ifId)
        if (!ifExists) return
        if (fc.roleIndices.length === 0) {
          get().removeInternalFrequency(fc.factId, fc.ifId)
        } else {
          get().updateInternalFrequency(fc.factId, fc.ifId, { roles: fc.roleIndices, range: fc.range ?? [], x: fc.x, y: fc.y })
        }
      } else {
        // New IF constraint
        if (fc.roleIndices.length === 0) return
        set(s => ({
          facts: s.facts.map(f => f.id !== fc.factId ? f : {
            ...f,
            internalFrequency: [...(f.internalFrequency || []), {
              id: uid(), roles: [...fc.roleIndices], range: fc.range ?? [], x: fc.x, y: fc.y,
            }],
          }),
          isDirty: true,
        }))
      }
    },
    startExternalFrequencyEdit(constraintId) {
      const c = get().constraints.find(c => c.id === constraintId)
      if (!c) return
      set({ frequencyConstruction: {
        stage: 3, constraintId,
        x: c.x + 40, y: c.y - 30,
        range: c.frequency ?? [],
      }})
    },
    startFrequencyRangeEdit(factId, ifId) {
      const fact = get().facts.find(f => f.id === factId)
      if (!fact) return
      const ifItem = (fact.internalFrequency || []).find(i => i.id === ifId)
      if (!ifItem) return
      set({ frequencyConstruction: {
        stage: 3, factId, ifId,
        x: ifItem.x ?? fact.x + 40,
        y: ifItem.y ?? fact.y - 30,
        roleIndices: [...ifItem.roles],
        range: ifItem.range ?? [],
      }})
    },
    startFrequencyEdit(factId, ifId) {
      const fact = get().facts.find(f => f.id === factId)
      if (!fact) return
      const ifItem = (fact.internalFrequency || []).find(i => i.id === ifId)
      if (!ifItem) return
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().sequenceConstruction) get().abandonSequenceConstruction()
      set({ frequencyConstruction: {
        stage: 2, factId,
        x: ifItem.x ?? fact.x + 40,
        y: ifItem.y ?? fact.y - 30,
        roleIndices: [...ifItem.roles], ifId,
        range: ifItem.range ?? [], deontic: !!ifItem.deontic,
      }, ...NO_SELECTION })
    },
    updateInternalFrequency(factId, ifId, patch) {
      set(s => ({
        facts: s.facts.map(f => f.id !== factId ? f : {
          ...f,
          internalFrequency: (f.internalFrequency || []).map(i => i.id === ifId ? { ...i, ...patch } : i),
        }),
        isDirty: true,
      }))
    },
    // Whether an internal frequency marker sits away from its default place
    // beside the fact type as drawn on the active diagram, and putting it back.
    frequencyLabelMoved(factId, ifId) {
      const s = get()
      const ifItem = s.facts.find(f => f.id === factId)?.internalFrequency?.find(i => i.id === ifId)
      if (!ifItem || ifItem.x == null || ifItem.y == null) return false
      // a marker placed before its range was given sits where the range's width was not known
      const at = (def) => Math.abs(ifItem.x - def.x) <= 0.5 && Math.abs(ifItem.y - def.y) <= 0.5
      const drawn = factAsDrawn(s, factId)
      return !at(defaultFrequencyPos(drawn, ifItem.roles ?? [], ifItem.range)) && !at(defaultFrequencyPos(drawn, ifItem.roles ?? []))
    },
    resetFrequencyLabel(factId, ifId) {
      const s = get()
      const ifItem = s.facts.find(f => f.id === factId)?.internalFrequency?.find(i => i.id === ifId)
      if (!ifItem) return
      get().updateInternalFrequency(factId, ifId, defaultFrequencyPos(factAsDrawn(s, factId), ifItem.roles ?? [], ifItem.range))
    },
    removeInternalFrequency(factId, ifId) {
      set(s => {
        const fact = s.facts.find(f => f.id === factId)
        const ilKeysToRemove = new Set((fact?.implicitLinks || []).map(il => `${factId}:il:${il.roleIndex}:if:${ifId}`))
        return {
          facts: s.facts.map(f => f.id !== factId ? f : {
            ...f,
            internalFrequency: (f.internalFrequency || []).filter(i => i.id !== ifId),
          }),
          diagrams: s.diagrams.map(d => ({
            ...d,
            implicitLinkPositions: Object.fromEntries(Object.entries(d.implicitLinkPositions ?? {}).filter(([k]) => !ilKeysToRemove.has(k))),
          })),
          selectedInternalFrequency: null,
          isDirty: true,
        }
      })
    },

    convertFrequencyToUniqueness(factId, ifId) {
      const fact = get().facts.find(f => f.id === factId)
      if (!fact) return
      const ifItem = (fact.internalFrequency || []).find(i => i.id === ifId)
      if (!ifItem) return
      const roles = [...ifItem.roles]
      const key = JSON.stringify([...roles].sort((a, b) => a - b))
      const alreadyExists = fact.uniqueness.some(u => JSON.stringify([...u.roles].sort((a, b) => a - b)) === key)
      set(s => ({
        facts: s.facts.map(f => {
          if (f.id !== factId) return f
          const internalFrequency = (f.internalFrequency || []).filter(i => i.id !== ifId)
          if (alreadyExists) return { ...f, internalFrequency }
          // The uniqueness constraint keeps the frequency constraint's id
          const uniqueness = [mkUniqueness(roles, ifId), ...f.uniqueness].sort((a, b) => a.roles.length - b.roles.length)
          const deonticUniqueness = ifItem.deontic ? [...(f.deonticUniqueness || []), roles] : f.deonticUniqueness
          return { ...f, internalFrequency, uniqueness, deonticUniqueness }
        }),
        isDirty: true,
      }))
      if (!alreadyExists) {
        const updated = get().facts.find(f => f.id === factId)
        const uIndex = updated.uniqueness.findIndex(u => JSON.stringify([...u.roles].sort((a, b) => a - b)) === key)
        if (uIndex !== -1) get().selectUniqueness(factId, uIndex)
      } else {
        get().select(factId, 'fact')
      }
    },

    convertUniquenessToFrequency(factId, uRoles) {
      const fact = get().facts.find(f => f.id === factId)
      if (!fact) return
      const key = JSON.stringify([...uRoles].sort((a, b) => a - b))
      // The frequency constraint keeps the uniqueness constraint's id
      const ifId = fact.uniqueness.find(u => JSON.stringify([...u.roles].sort((a, b) => a - b)) === key)?.id ?? uid()
      const pos = defaultFrequencyPos(factAsDrawn(get(), factId), uRoles)
      set(s => ({
        facts: s.facts.map(f => {
          if (f.id !== factId) return f
          const uniqueness = f.uniqueness.filter(u => JSON.stringify([...u.roles].sort((a, b) => a - b)) !== key)
          const preferredUniqueness = (f.preferredUniqueness || []).filter(pu =>
            JSON.stringify([...pu].sort((a, b) => a - b)) !== key
          )
          const deontic = isDeonticUniqueness(f, uRoles)
          return {
            ...f,
            uniqueness,
            preferredUniqueness: preferredUniqueness.length > 0 ? preferredUniqueness : [],
            deonticUniqueness: (f.deonticUniqueness || []).filter(du => JSON.stringify([...du].sort((a, b) => a - b)) !== key),
            internalFrequency: [...(f.internalFrequency || []), {
              id: ifId, roles: [...uRoles], range: [{ type: 'upper', upper: 1 }], ...pos, ...(deontic ? { deontic } : {}),
            }],
          }
        }),
        isDirty: true,
      }))
      get().selectInternalFrequency(factId, ifId)
    },

    selectRole(factId, roleIndex, occurrenceId = null) {
      set({ selectedId: factId, selectedKind: 'fact', selectedRole: { factId, roleIndex, occurrenceId },
            selectedOccurrenceId: occurrenceId, multiSelectedOccurrenceIds: [],
            selectedUniqueness: null, selectedMandatoryDot: null, selectedInternalFrequency: null,
            selectedValueRange: null, selectedCardinalityRange: null })
    },
    selectUniqueness(factId, uIndex, occurrenceId = null) {
      if (get().uniquenessConstruction) get().abandonUniquenessConstruction()
      if (get().frequencyConstruction) get().abandonFrequencyConstruction()
      set({ selectedId: factId, selectedKind: 'fact', selectedUniqueness: { factId, uIndex, occurrenceId },
            selectedOccurrenceId: occurrenceId, multiSelectedOccurrenceIds: [],
            selectedRole: null, selectedMandatoryDot: null, selectedInternalFrequency: null,
            selectedValueRange: null, selectedCardinalityRange: null })
    },

    // ── tool & link drafts ───────────────────────────────────────────────────

    setTool(tool) {
      const prev = get().tool
      const clearRoleSelection = (prev === 'assignRole' && tool !== 'assignRole')
      set({ tool, linkDraft: null, ...(clearRoleSelection ? { selectedId: null, selectedKind: null, selectedRole: null, selectedUniqueness: null } : {}) })
    },
    setLinkDraft(d)  { set({ linkDraft: d }) },
    clearLinkDraft() { set({ linkDraft: null }) },
  }
}
