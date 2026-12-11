// File › New, Open and Save, shared by the toolbar and the application menu.
//
// Save writes to the file the model came from without asking, as long as it
// is a .ffbm file; a new model, a NORMA import or a legacy .orm2/.json file
// asks for a .ffbm path first (Save As always asks).

import { useOrmStore } from '../store/ormStore'
import { openModelFile } from '../import/openModelFile'
import { openRdfFiles } from '../rdf/openRdfFiles'

const api = () => (typeof window !== 'undefined' ? window.electronAPI : null)

// The model may be replaced: ask first when it has unsaved changes.
export function confirmDiscard(action = 'continue') {
  if (!useOrmStore.getState().isDirty) return true
  return window.confirm(`The model has unsaved changes. Discard them and ${action}?`)
}

export function newModel() {
  if (!confirmDiscard('start a new model')) return
  useOrmStore.getState().newModel()
}

export async function openModel() {
  if (!api()) return
  if (!confirmDiscard('open another file')) return
  const result = await api().openFile()
  if (!result) return
  try { openModelFile(result) }
  catch (err) { alert(`Failed to open model file.${err?.message ? `\n${err.message}` : ''}`) }
}

// A file the operating system asked to open ({ path, content }, from the main
// process: a double-click on a .ffbm file, Open With, the Dock icon).
export function openModelPath(file) {
  if (!file) return
  if (!confirmDiscard('open another file')) return
  try { openModelFile(file) }
  catch (err) { alert(`Failed to open model file.${err?.message ? `\n${err.message}` : ''}`) }
}

// File › Import schema › NORMA .orm…: a NORMA model becomes a new, unsaved model with
// an import log (openModelFile); Open still imports a .orm file picked there.
export async function importNormaModel() {
  if (!api()?.openOrm) return
  if (!confirmDiscard('import a NORMA model')) return
  const result = await api().openOrm()
  if (!result) return
  try { openModelFile(result) }
  catch (err) { alert(`Failed to import the NORMA model.${err?.message ? `\n${err.message}` : ''}`) }
}

// File › Import schema › OWL ontology and SHACL shapes…: an ontology, a shapes
// graph or both (and a data graph) read into an RDF schema (encoding G,
// src/rdf/encodingG.js), every axiom and shape a constraint; Schema › Derive
// ORM2 schema… goes on to ORM2 (stage 4b: no one-step import).
export async function importRdfModel() {
  if (!api()?.openOwl) return
  if (!confirmDiscard('import an OWL ontology')) return
  const result = await api().openOwl()
  if (!result) return
  if (result.error) { alert(result.error); return }
  try { openRdfFiles(result) } catch (err) { alert(`Failed to import the ontology.${err?.message ? `\n${err.message}` : ''}`) }
}

// File › Import schema › OWL ontology into this file…: an ontology (with
// its shapes and data) as a new RDF schema of the open model, beside its
// schemas (store.importRdfIntoModel), for checking the alignments of an
// ontology-bound schema with it (Schema › Check alignments).
export async function importRdfIntoFile() {
  if (!api()?.openOwl) return
  const result = await api().openOwl()
  if (!result) return
  if (result.error) { alert(result.error); return }
  try {
    useOrmStore.getState().importRdfIntoModel({ ontology: result.content, shapes: result.shapes ?? null, data: result.data ?? null },
      { file: String(result.path ?? '').split(/[\\/]/).pop() || null })
  } catch (err) { alert(`Failed to import the ontology.${err?.message ? `\n${err.message}` : ''}`) }
}

// Resolves to true when the model was written.
export async function saveModel({ saveAs = false } = {}) {
  if (!api()) return false
  const s = useOrmStore.getState()
  try {
    const content = s.serialize()
    const silent = !saveAs && s.filePath && /\.ffbm$/i.test(s.filePath)
    const fp = await api().saveFile(silent
      ? { path: s.filePath, content }
      : { defaultPath: s.filePath || s.importedFrom || 'model.ffbm', content })
    if (!fp) return false
    useOrmStore.getState().setFilePath(fp)
    useOrmStore.getState().markClean()
    return true
  } catch (err) {
    alert(`Save failed: ${err?.message ?? err}`)
    return false
  }
}

// The name shown in the toolbar and the window title.
export function fileLabel(state) {
  const p = state.filePath || state.importedFrom
  if (!p) return 'Untitled'
  const name = p.split(/[\\/]/).pop()
  return state.filePath ? name : name.replace(/\.[^.]+$/, '') + ' (imported)'
}
