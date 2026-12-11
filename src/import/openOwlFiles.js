// What an import does once its model is loaded: the diagram laid out, the
// model marked unsaved, the import log shown. The OWL import itself always
// gives an RDF schema (src/rdf/openRdfFiles.js; stage 4b of
// docs/logic/owl-profile.tex): Derive ORM2 schema is the one way to ORM2, and
// reads FreeFBM's own files by their ffbm: annotations (src/rdf/deriveAnnotated.js).
// The one-step reader into ORM2 (import/owl.js, importOwl) stays a library:
// Derive and the checks in scripts/ use it.

import { useOrmStore } from '../store/ormStore'
import { layoutOrmDiagram } from '../layout/ormLayout'
import { findRefMode } from '../utils/refMode'

// diagrams with more types and fact types than this start empty (auto layout
// takes long, and so many shapes are hard to read)
const MAX_LAID_OUT = 250
// external constraints are placed one by one by a search, so they get a budget
// of their own: past it the diagram shows the types, fact types and subtype
// links without them (Pizza's 111 types and fact types with 566 constraints
// took over three minutes to lay out)
const MAX_CONSTRAINTS_LAID_OUT = 60

// Lays out the diagram of a model an import just loaded (from the store),
// marks it unsaved and shows the import log. Shared by the RDF profile's
// import (src/rdf/openRdfFiles.js).
export function finishImport(path, log, kind) {
  const s = useOrmStore.getState()
  const diagram = s.diagrams.find(d => d.id === s.activeDiagramId) ?? s.diagrams[0]
  const n = diagram?.occurrences?.length ?? 0
  const c = diagram?.constraintOccurrences?.length ?? 0
  if (kind === 'rdf') {
    // An RDF schema's diagram is a class diagram, which lays itself out
    // (rdf/classLayout.js); its logical view gets Auto layout when asked.
  } else if (n > MAX_LAID_OUT) {
    // too large to lay out at once (and to read): start with an empty diagram
    s.applyDiagramLayout(diagram.id, { diagram: { ...diagram, occurrences: [], constraintOccurrences: [], subtypeOccurrences: [], subtypeEndpointOccs: {} } })
    log.push({ level: 'note', text: `The schema has ${n} types and fact types, too many for one diagram: the diagram starts empty. Grow (right of the diagram tabs) offers starting points and adds neighbours.` })
  } else if (n && c > MAX_CONSTRAINTS_LAID_OUT) {
    // the types and fact types fit, but placing every constraint would take minutes
    s.applyDiagramLayout(diagram.id, { diagram: { ...diagram, constraintOccurrences: [] } })
    log.push({ level: 'note', text: `The schema has ${c} external constraints, too many to place on the diagram: it shows the types, fact types and subtype links without them. The constraints are in the schema (Browser, Constraints tab): the Browser's ready filter lists them, with Add all ready to put them on the diagram.`, action: { label: 'Show ready elements', run: 'browserReady' } })
  }
  if (kind !== 'rdf' && n && n <= MAX_LAID_OUT) {
    try {
      // value types that only give reference modes are drawn in their entity types
      const refFacts = new Set(), refValues = new Set()
      for (const o of s.objectTypes) {
        if (o.kind !== 'entity') continue
        const rm = findRefMode(o, s.facts, s.objectTypes)
        if (rm) { refFacts.add(rm.factId); refValues.add(rm.vtId) }
      }
      const onlyRef = new Set([...refValues].filter(v => s.facts.every(f => refFacts.has(f.id) || !f.roles.some(r => r.objectTypeId === v))))
      const cur = useOrmStore.getState().diagrams.find(d => d.id === diagram.id)
      if (onlyRef.size) s.applyDiagramLayout(diagram.id, { diagram: { ...cur, occurrences: cur.occurrences.filter(o => !onlyRef.has(o.schemaElementId)) } })
      const res = layoutOrmDiagram(useOrmStore.getState(), diagram.id)
      if (res) s.applyDiagramLayout(diagram.id, res)
    } catch (err) { log.push({ level: 'warn', text: `The diagram could not be laid out (${err?.message ?? err}); use Auto layout.` }) }
  }
  const st = useOrmStore.getState()
  st.markDirty()
  st.setImportedFrom(path)
  st.setImportLog({ kind, source: String(path ?? '').split(/[\\/]/).pop(), entries: log })
}
