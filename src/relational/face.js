// Which face a relational schema shows (RM schemas first-class, step 2).
//
// A relational schema shows its relational face (tables, columns, keys, CHECKs:
// relationalView.js) in the schema browser, the Inspector, the tool panel and
// its diagrams (drawn as ERDs), unless its logical view is on: its stored
// ORM2 form (encoding B), which only Advanced mode shows (store.logicalViews,
// a session setting per schema id: store.setSchemaLogicalView). Mapping
// diagrams are drawn in ORM2, with such a schema's tables as ERD boxes.

import { activeSchemaIdOf, mappingOfDiagram, isViewMapping } from '../store/storeHelpers.js'
import { lockedSchemas } from '../mapping/pairLock.js'

export function isRelationalFace(state, schemaId) {
  const s = state.schemas?.find(x => x.id === schemaId)
  return s?.profile === 'relational' && !(state.advancedMode && state.logicalViews?.[schemaId])
}

// The schemas of a mapping diagram drawn as ERD tables: its relational ones
// that show their relational face (RM step 7). Their elements are left out of
// the ORM2 drawing (getDiagramElements), and ErdView draws their tables.
export function erdSchemasOfDiagram(state, diagram) {
  const m = mappingOfDiagram(state, diagram)
  // A view's diagram is drawn in ORM2.
  if (!m || isViewMapping(state, m)) return []
  return [...new Set([m.sourceSchemaId, m.targetSchemaId])].filter(sid => isRelationalFace(state, sid))
}

// The schemas of a mapping diagram drawn as class boxes: its RDF sides that
// show their RDF face (stage 3b of owl-profile.tex). Like ERD sides, their
// elements are left out of the ORM2 drawing, and RdfView draws their classes.
export function classSchemasOfDiagram(state, diagram) {
  const m = mappingOfDiagram(state, diagram)
  if (!m || isViewMapping(state, m)) return []
  return [...new Set([m.sourceSchemaId, m.targetSchemaId])].filter(sid => isRdfFace(state, sid))
}

// The schemas of a mapping diagram drawn as boxes (ERD tables or classes).
export const boxSchemasOfDiagram = (state, diagram) => [...erdSchemasOfDiagram(state, diagram), ...classSchemasOfDiagram(state, diagram)]

// The face of the active schema, unless the active diagram draws a mapping.
export function activeRelationalFace(state) {
  const d = state.diagrams?.find(x => x.id === state.activeDiagramId)
  if (d?.mappingId) return false
  return isRelationalFace(state, activeSchemaIdOf(state))
}

// A relational schema is read-only in both faces: only transformations (and
// the other operations that run as one undo step, store.historyBatch) change
// it. Diagrams may still show or hide its tables, whole (tableUnits.js). An
// RDF schema (src/rdf/encodingG.js) is read-only too: it is the face of its
// files, and changes belong on an ORM2 schema derived from it.
export const READ_ONLY_PROFILES = ['relational', 'rdf']
export function isReadOnlySchema(state, schemaId) {
  return READ_ONLY_PROFILES.includes(state.schemas?.find(x => x.id === schemaId)?.profile)
}
export const isRdfSchema = (state, schemaId) => state.schemas?.find(x => x.id === schemaId)?.profile === 'rdf'

// An RDF schema shows its RDF face (class diagrams, the RDF Browser,
// Inspector and record grid: src/rdf/vocabulary.js) unless its logical view
// is on (Advanced mode), as a relational schema shows its tables.
export function isRdfFace(state, schemaId) {
  return isRdfSchema(state, schemaId) && !(state.advancedMode && state.logicalViews?.[schemaId])
}
export function activeRdfFace(state) {
  const d = state.diagrams?.find(x => x.id === state.activeDiagramId)
  if (d?.mappingId) return false
  return isRdfFace(state, activeSchemaIdOf(state))
}

// The active diagram shows a read-only schema (mapping diagrams excepted).
// In its logical view, a relational schema that a mapping locks to
// constraints only (mapping/pairLock.js) takes new constraints, so it shows
// the usual tools there.
export function activeReadOnly(state) {
  const d = state.diagrams?.find(x => x.id === state.activeDiagramId)
  if (d?.mappingId) return false
  const sid = activeSchemaIdOf(state)
  if (!isReadOnlySchema(state, sid)) return false
  return isRelationalFace(state, sid) || !lockedSchemas(state).has(sid)
}
