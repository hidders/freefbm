// File › Import schema › OWL ontology and SHACL shapes…: an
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
  // the way on to ORM2 (there is no one-step import into ORM2)
  const rdfSchemaId = useOrmStore.getState().schemas.find(s => s.profile === 'rdf')?.id
  if (rdfSchemaId) log.push({ level: 'note', text: 'Schema › Derive ORM2 schema… makes an ORM2 schema and a mapping to it.', action: { label: 'Derive ORM2 schema…', run: 'deriveOrm', schemaId: rdfSchemaId } })
  finishImport(path, log, 'rdf')
}
