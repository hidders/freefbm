import React, { useEffect, useState } from 'react'
import { isClassDiagram } from './rdf/classLayout'
import Toolbar from './components/Toolbar'
import ToolPanel from './components/ToolPanel'
import Canvas from './components/Canvas'
import Inspector from './components/Inspector'
import BottomPanel from './components/BottomPanel'
import { RuleEditorPanel } from './components/DerivationRuleEditor'
import { MappingRuleEditorPanel } from './components/MappingRuleEditor'
import NeighbourPicker from './components/NeighbourPicker'
import ImportLogPanel from './components/ImportLogPanel'
import GuessOrmDialog from './components/GuessOrmDialog'
import DeriveOrmDialog from './components/DeriveOrmDialog'
import GenerateRelationalDialog from './components/GenerateRelationalDialog'
import FoldDialog from './components/FoldDialog'
import SuggestDiagramsDialog from './components/SuggestDiagramsDialog'
import TransformDialog from './components/TransformDialog'
import DdlExportDialog from './components/DdlExportDialog'
import OwlExportDialog from './components/OwlExportDialog'
import NamespacesDialog from './components/NamespacesDialog'
import OwlImportDialog from './components/OwlImportDialog'
import StatusBar from './components/StatusBar'
import WelcomeScreen from './components/WelcomeScreen'
import DiagramTabs from './components/DiagramTabs'
import SchemaStrip from './components/SchemaStrip'
import Sidebar from './components/Sidebar'
import ShortcutsDialog from './components/ShortcutsDialog'
import AboutDialog from './components/AboutDialog'
import { ErrorBoundary } from './components/ErrorBoundary'
import { useElectronMenu } from './hooks/useElectronMenu'
import { useWorkbenchBridge } from './hooks/useWorkbenchBridge'
import { useUndoRedo } from './hooks/useUndoRedo'
import { textPanelOf, handleTextPanelKey, pageTextSelected, clearTextSelectionOnCanvas } from './utils/textPanel'
import { useOrmStore, useOrmStoreIgnoring } from './store/ormStore'
import { getDiagramElements } from './hooks/useDiagramElements'
import { isErdDiagram } from './components/ErdView'
import { removeSelectionFromDiagram } from './utils/deleteSelection'
import DeleteFromSchemaDialog from './components/DeleteFromSchemaDialog'
import { useDocumentState } from './hooks/useDocumentState'

function useKeyboardShortcuts() {
  const store = useOrmStoreIgnoring('pan', 'zoom')

  useEffect(() => {
    const handler = (e) => {
      const tag = document.activeElement?.tagName
      // Read-only text panels (Constraints, validation messages) behave
      // like a document (see utils/textPanel.js), and single-key canvas
      // shortcuts are suppressed while they have focus.
      const textPanel = textPanelOf(document.activeElement)
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!textPanel
      if (handleTextPanelKey(e)) return

      if (e.key === 'Escape') {
        if (store.pendingTargetPick) { store.cancelTargetPick(); return }
        if (store.queryEditDraft) { store.cancelQueryEdit(); return }
        if (store.noteConnectorDraft)     { store.cancelNoteConnector(); return }
        if (store.noteRemoveSubjectDraft) { store.cancelNoteRemoveSubject(); return }
        store.abandonSequenceConstruction()
        store.clearLinkDraft()
        store.clearSelection()
        store.setTool('select')
        return
      }

      if (e.key === 'Enter' && store.queryEditDraft) {
        const v = store.getQueryEditValidation()
        if (v.valid) store.commitQueryEdit()
        return
      }

      if (e.key === 'Enter' && store.sequenceConstruction) {
        const constraintId = store.sequenceConstruction.constraintId
        store.commitSequenceConstruction()
        store.select(constraintId, 'constraint')
        return
      }

      if (e.key === 'Enter' && store.uniquenessConstruction) {
        store.commitUniquenessConstruction()
        return
      }

      if (e.key === 'Enter' && store.frequencyConstruction?.stage === 2) {
        store.finishFrequencyConstruction()
        return
      }

      if (e.key === 'Enter' && store.frequencyConstruction?.stage === 3) {
        const factId = store.frequencyConstruction.factId
        store.commitFrequencyConstruction()
        store.select(factId, 'fact')
        return
      }

      if (isTyping) return

      // Delete and Backspace take the selection off the diagram (on an ERD, whole tables); deleting
      // from the schema is Edit › Delete from Schema… (utils/deleteSelection.js).
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (removeSelectionFromDiagram()) e.preventDefault()
        return
      }

      // The ERD view is read-only: no moving, pasting or tool keys; ⌘A selects its tables.
      {
        const st = useOrmStore.getState()
        const ad = st.diagrams?.find(d => d.id === st.activeDiagramId)
        if (isErdDiagram(st, ad) || isClassDiagram(st, ad)) {
          if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); store.selectAll() }
          return
        }
      }


      // Selected text (an Inspector note, …) is copied as text, natively.
      if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'x') && pageTextSelected()) return
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); store.selectAll(); return }
      if ((e.ctrlKey || e.metaKey) && e.key === 'c') { e.preventDefault(); store.copySelection(); return }
      if ((e.ctrlKey || e.metaKey) && e.key === 'x') { e.preventDefault(); store.cutSelection();  return }
      if ((e.ctrlKey || e.metaKey) && e.key === 'v') { e.preventDefault(); store.pasteClipboard();    return }
      if ((e.ctrlKey || e.metaKey) && e.key === 'd') { e.preventDefault(); store.duplicateClipboard(); return }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const step = e.shiftKey ? 50 : 10
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp'   ? -step : e.key === 'ArrowDown'  ? step : 0
        // A selected range or frequency marker: the node drawing it moves it
        // (useLabelNudge), since only it knows where a label in its default place is.
        if (store.selectedValueRange || store.selectedCardinalityRange || store.selectedInternalFrequency) {
          e.preventDefault()
          useOrmStore.setState(s => ({ labelNudge: { dx, dy, n: (s.labelNudge?.n ?? 0) + 1 } }))
          return
        }
        const ids = store.multiSelectedIds.length > 0
          ? store.multiSelectedIds
          : store.selectedId ? [store.selectedId] : []
        if (ids.length === 0) return
        e.preventDefault()
        const st = useOrmStore.getState()
        const activeDiag = st.diagrams?.find(d => d.id === st.activeDiagramId)
        const occurrences  = activeDiag?.occurrences ?? []
        const cOccurrences = activeDiag?.constraintOccurrences ?? []

        // Constraint positions live in constraintOccurrences, separate from the
        // object type and fact type occurrences, so both lists are checked.
        const moveOccById = (occId) => {
          const occ = occurrences.find(o => o.id === occId)
          if (occ) { st.moveOccurrence(occId, occ.x + dx, occ.y + dy); return }
          const cocc = cOccurrences.find(co => co.id === occId)
          if (cocc) st.moveConstraintOccurrence(occId, cocc.x + dx, cocc.y + dy)
        }
        const moveImplicitLink = (synthId) => {
          const [factId, roleIndex] = synthId.split('_il_').map((v, i) => i === 0 ? v : Number(v))
          const { objectTypes: visibleOts, facts: visibleFacts } = getDiagramElements(st)
          const parentFact = visibleFacts.find(f => f.id === factId)
          const il = parentFact?.implicitLinks?.find(l => l.roleIndex === roleIndex)
          if (!parentFact || !il) return
          const ilPos = activeDiag?.implicitLinkPositions?.[`${factId}:il:${roleIndex}`]
          const associatedId = parentFact.roles[roleIndex]?.objectTypeId
          const assoc = visibleOts.find(o => o.id === associatedId)
                     ?? visibleFacts.find(f => f.id === associatedId && f.objectified)
          const x = ilPos?.x ?? il.x ?? (assoc ? Math.round((parentFact.x + assoc.x) / 2) : parentFact.x)
          const y = ilPos?.y ?? il.y ?? (assoc ? Math.round((parentFact.y + assoc.y) / 2) : parentFact.y)
          st.updateImplicitLink(factId, roleIndex, { x: x + dx, y: y + dy }, { x, y })
        }

        // When occurrence IDs are tracked, use them for precise positioning
        const multiOccIds = st.multiSelectedOccurrenceIds
        const singleOccId = st.selectedOccurrenceId
        if (multiOccIds.length > 0) {
          for (const occId of multiOccIds) moveOccById(occId)
          // Implicit links have no occurrence and are only tracked in multiSelectedIds
          for (const id of ids) if (id.includes('_il_')) moveImplicitLink(id)
          return
        }
        if (singleOccId && st.multiSelectedIds.length === 0) {
          moveOccById(singleOccId)
          return
        }

        // Schema-ID selection (e.g. Cmd+A): move every occurrence of each selected element
        // by its own position, so multiple occurrences keep their relative layout.
        const idSet = new Set(ids)
        for (const o  of occurrences)  if (idSet.has(o.schemaElementId))      st.moveOccurrence(o.id, o.x + dx, o.y + dy)
        for (const co of cOccurrences) if (idSet.has(co.schemaConstraintId)) st.moveConstraintOccurrence(co.id, co.x + dx, co.y + dy)
        for (const id of ids) if (id.includes('_il_')) moveImplicitLink(id)
        return
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return

      if (e.key === '?') { useOrmStore.setState({ shortcutsDialog: true }); return }
      if (e.key === 's' || e.key === 'S') { store.setTool('select'); return }
      if (e.key === 'n' || e.key === 'N') { store.setTool('addNote'); return }
      if (e.key === 'e' || e.key === 'E') { store.setTool('addEntity'); return }
      if (e.key === 'v' || e.key === 'V') { store.setTool('addValue'); return }
      if (e.key === 'f' || e.key === 'F') { store.setTool('addFact2'); return }
      if (e.key === 'u' || e.key === 'U') { store.setTool('addSubtype'); return }
      if (e.key === 'a' || e.key === 'A') { store.setTool('assignRole'); return }
      if (e.key === 'm' || e.key === 'M') { store.setTool('toggleMandatory'); return }
      if (e.key === 'i' || e.key === 'I') { store.setTool('addInternalUniqueness'); return }
      if (e.key === 'q' || e.key === 'Q') { store.setTool('addInternalFrequency'); return }
      if (e.key === 'r' || e.key === 'R') { store.setTool('addConstraint:valueRange'); return }
      if (e.key === 'c' || e.key === 'C') { store.setTool('addConstraint:cardinality'); return }

      if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault(); store.zoomBy(0.1); return
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        e.preventDefault(); store.zoomBy(-0.1); return
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault(); store.resetView(); return
      }
    }

    window.addEventListener('keydown', handler)
    window.addEventListener('mousedown', clearTextSelectionOnCanvas, true)
    return () => {
      window.removeEventListener('keydown', handler)
      window.removeEventListener('mousedown', clearTextSelectionOnCanvas, true)
    }
  }, [store])
}

const VALIDATION_INPUTS = [
  'objectTypes', 'facts', 'subtypes', 'constraints', 'groups', 'propertyDefinitions', 'diagrams',
  'populations', 'factPopulations', 'subtypeMappings', 'nestedEntityMappings', 'viewLanguage',
  'validationCategories', 'mappings', 'schemas',
]

function useValidation() {
  useEffect(() => {
    let timer = null
    let prev = null
    const schedule = (state) => {
      // Only model edits revalidate, not pan, zoom, selection or the results
      // runValidation itself stores (which used to re-run it every 400 ms).
      const key = VALIDATION_INPUTS.map(k => state[k])
      if (prev && key.every((v, i) => v === prev[i])) return
      prev = key
      clearTimeout(timer)
      timer = setTimeout(() => useOrmStore.getState().runValidation(), 400)
    }
    useOrmStore.getState().runValidation()
    const unsub = useOrmStore.subscribe(schedule)
    return () => { unsub(); clearTimeout(timer) }
  }, [])
}

export default function App() {
  const store = useOrmStoreIgnoring('pan', 'zoom')

  useElectronMenu()
  useDocumentState()
  useWorkbenchBridge()
  useUndoRedo()
  useKeyboardShortcuts()
  useValidation()

  const isEmpty = store.objectTypes.length === 0 && store.facts.length === 0
  const [welcomeDismissed, setWelcomeDismissed] = useState(
    () => localStorage.getItem('hideWelcome') === 'true'
  )

  return (
    <ErrorBoundary>
      <div style={{ display: 'flex', flexDirection: 'column',
        width: '100vw', height: '100vh', overflow: 'hidden',
        background: 'var(--bg-canvas)' }}>

        <div id="app-toolbar" className="no-print"><Toolbar /></div>

        <div id="app-diagram-tabs" className="no-print"><SchemaStrip /><DiagramTabs /></div>

        <div style={{ display: 'flex', flex: 1, overflow: 'hidden', position: 'relative' }}>
          <div id="app-toolpanel" className="no-print" style={{ display: 'contents' }}><ToolPanel /></div>
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
              <Sidebar />
              <Canvas />
              {isEmpty && !welcomeDismissed && (
                <WelcomeScreen onClose={() => setWelcomeDismissed(true)} />
              )}
            </div>
            <BottomPanel />
          </div>
          <div id="app-inspector" className="no-print" style={{ display: 'contents' }}><Inspector /></div>
        </div>

        <div id="app-statusbar" className="no-print"><StatusBar /></div>
        <RuleEditorPanel />
        <MappingRuleEditorPanel />
        <NeighbourPicker />
        <ImportLogPanel />
        <GuessOrmDialog />
        <DeriveOrmDialog />
        <GenerateRelationalDialog />
        <FoldDialog />
        <SuggestDiagramsDialog />
        <TransformDialog />
        <DdlExportDialog />
        <OwlExportDialog />
        <NamespacesDialog />
        <OwlImportDialog />
        <DeleteFromSchemaDialog />
        <ShortcutsDialog />
        <AboutDialog />
      </div>
    </ErrorBoundary>
  )
}
