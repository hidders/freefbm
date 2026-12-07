import { useEffect, useRef, useCallback } from 'react'
import { useOrmStore } from '../store/ormStore'

const MAX_HISTORY = 60

function snapshot(state) {
  return JSON.stringify({
    schemas:        state.schemas,
    namespaces:     state.namespaces,
    objectTypes:    state.objectTypes,
    facts:          state.facts,
    subtypes:       state.subtypes,
    constraints:    state.constraints,
    groups:         state.groups,
    propertyDefinitions: state.propertyDefinitions,
    mappings:       state.mappings,
    views:          state.views,
    exchanges:      state.exchanges,
    diagrams:       state.diagrams,
    activeDiagramId: state.activeDiagramId,
    queryEditDraft: state.queryEditDraft,
    populations:    state.populations,
    factPopulations: state.factPopulations,
    viewLanguage:   state.viewLanguage,
    baseLanguage:   state.baseLanguage,
    languages:      state.languages,
  })
}

// Undo and redo for the application menu (useElectronMenu.js), set while
// App is mounted.
export const undoRedo = { undo: () => {}, redo: () => {} }

export function useUndoRedo() {
  const past      = useRef([])
  const future    = useRef([])
  const restoring = useRef(false)
  const lastSnap  = useRef(null)
  // Taken once, not on every render: a snapshot of a large model costs tens of ms.
  if (lastSnap.current === null) lastSnap.current = snapshot(useOrmStore.getState())

  useEffect(() => {
    const unsub = useOrmStore.subscribe((state, prev) => {
      if (restoring.current) return
      // Changes made while a batch is open (store.historyBatch > 0) become one
      // undo step, recorded when the batch closes.
      if (state.historyBatch > 0) return
      const batchClosed = prev.historyBatch > 0
      if (!batchClosed &&
        state.schemas        === prev.schemas        &&
        state.objectTypes    === prev.objectTypes    &&
        state.facts          === prev.facts          &&
        state.subtypes       === prev.subtypes       &&
        state.constraints    === prev.constraints    &&
        state.groups         === prev.groups         &&
        state.propertyDefinitions === prev.propertyDefinitions &&
        state.mappings       === prev.mappings       &&
        state.views          === prev.views          &&
        state.exchanges      === prev.exchanges      &&
        state.diagrams       === prev.diagrams       &&
        state.activeDiagramId === prev.activeDiagramId &&
        state.queryEditDraft  === prev.queryEditDraft &&
        state.populations    === prev.populations &&
        state.factPopulations === prev.factPopulations &&
        state.viewLanguage   === prev.viewLanguage &&
        state.baseLanguage   === prev.baseLanguage &&
        state.languages      === prev.languages
      ) return
      const snap = snapshot(state)
      if (snap === lastSnap.current) return
      past.current = [...past.current, lastSnap.current].slice(-MAX_HISTORY)
      future.current = []
      lastSnap.current = snap
    })
    return unsub
  }, [])

  const undo = useCallback(() => {
    if (!past.current.length) return
    const prev = past.current[past.current.length - 1]
    past.current = past.current.slice(0, -1)
    future.current = [lastSnap.current, ...future.current]
    lastSnap.current = prev
    restoring.current = true
    useOrmStore.setState(JSON.parse(prev))
    restoring.current = false
  }, [])

  const redo = useCallback(() => {
    if (!future.current.length) return
    const next = future.current[0]
    future.current = future.current.slice(1)
    past.current = [...past.current, lastSnap.current]
    lastSnap.current = next
    restoring.current = true
    useOrmStore.setState(JSON.parse(next))
    restoring.current = false
  }, [])

  useEffect(() => {
    const handler = (e) => {
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'z') {
        e.preventDefault(); undo()
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.shiftKey && e.key === 'z'))) {
        e.preventDefault(); redo()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [undo, redo])

  undoRedo.undo = undo
  undoRedo.redo = redo

  return {
    undo, redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
  }
}
