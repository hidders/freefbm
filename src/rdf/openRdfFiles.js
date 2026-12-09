// File › Import schema › OWL ontology and SHACL shapes as an RDF schema…: an
// ontology, a shapes graph or both (with a data graph beside them) imported
// into an RDF schema (encoding G, encodingG.js) as a new, unsaved model with
// an import log, laid out as the OWL import lays out its schema.

import { importRdf } from './encodingG'
import { useOrmStore } from '../store/ormStore'
import { finishImport } from '../import/openOwlFiles'

export function openRdfFiles({ path, content, shapes = null, data = null }) {
  const { data: model, log } = importRdf({ ontology: content, shapes, data })
  const file = String(path ?? '').split(/[\\/]/).pop()
  const at = new Date().toISOString()
  for (const n of model.schema?.namespaces ?? []) n.source = { ...(n.source ?? { kind: 'owl' }), ...(file && { file }), at }
  useOrmStore.getState().loadModel(model, null)
  finishImport(path, log, 'rdf')
}
