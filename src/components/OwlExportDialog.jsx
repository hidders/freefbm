import React, { useState } from 'react'
import { useOrmStore } from '../store/ormStore'
import { exportOwl } from '../export/owl'

const FONT = 'var(--font-ui)'
const CLOSED_KEY = 'freefbm.owlExport.closedGraph'

// File › Export OWL ontology and SHACL shapes…: the active ORM2 schema as an
// OWL 2 ontology and SHACL shapes (export/owl.js, docs/logic/owl-export.tex).
// The one choice is the closed graph (off by default): the shapes then also
// refuse every triple outside the schema's vocabulary, so a graph that
// conforms says nothing else and the ontology is consistent with all of it.
// What the export left out is shown in the import log panel. Opened with
// store.owlExportDialog = { schemaId, name } (useElectronMenu.js).
export default function OwlExportDialog() {
  const dlg = useOrmStore(s => s.owlExportDialog ?? null)
  if (!dlg) return null
  return <Dialog {...dlg} />
}

const stored = () => { try { return localStorage.getItem(CLOSED_KEY) === 'true' } catch { return false } }

function Dialog({ schemaId, name }) {
  const close = () => useOrmStore.setState({ owlExportDialog: null })
  const schema = useOrmStore(s => s.schemas.find(x => x.id === schemaId))
  const [closedGraph, setClosedGraph] = useState(stored)
  const choose = (v) => { setClosedGraph(v); try { localStorage.setItem(CLOSED_KEY, String(v)) } catch { /* ignore */ } }
  const save = async () => {
    close()
    const s = useOrmStore.getState()
    let result
    try { result = exportOwl(s, { schemaId, name, closedGraph }) }
    catch (err) { alert(`The export failed.${err?.message ? `\n${err.message}` : ''}`); return }
    const api = window.electronAPI
    if (!api?.saveOwl) return
    const saved = await api.saveOwl({ defaultPath: `${name.replace(/[^\p{L}\p{N}_ -]+/gu, '_')}.ttl`, content: result.ttl, shapes: result.shacl })
    if (saved) {
      const file = (x) => x.split(/[\\/]/).pop()
      s.setImportLog({ kind: 'export', source: `${file(saved.path)} and ${file(saved.shapesPath)}`, entries: result.report })
    }
  }
  const text = { fontSize: 12, color: 'var(--ink-2)', lineHeight: 1.45, margin: '6px 0 0' }
  return (
    <div onMouseDown={e => { if (e.target === e.currentTarget) close() }}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close() }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: FONT }}>
      <div className="owl-export-dialog" style={{ width: 520, maxWidth: 'calc(100vw - 32px)',
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow-lg)' }}>
        <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid var(--border-soft)' }}>
          <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-1)' }}>Export {schema?.name ?? name} as OWL ontology and SHACL shapes</div>
          <p style={text}>
            Writes two Turtle files: the ontology (<code>{name}.ttl</code>), which says what the terms mean, and the
            shapes (<code>{name}.shacl.ttl</code>). A data graph is valid for the schema when it conforms to the shapes,
            read as it is: every instance states all its types, and no OWL inference is applied first.
          </p>
        </div>
        <div style={{ padding: '10px 14px' }}>
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12, color: 'var(--ink-1)', cursor: 'pointer' }}>
            <input type="checkbox" checked={closedGraph} onChange={e => choose(e.target.checked)} style={{ marginTop: 2 }} />
            <span>
              <span style={{ fontWeight: 600 }}>Closed graph</span>
              <span style={{ display: 'block', color: 'var(--ink-2)', lineHeight: 1.45, marginTop: 2 }}>
                The shapes also refuse every triple outside the schema's vocabulary: other properties (owl:sameAs,
                provenance, metadata) and types that are not classes of the schema. Labels and comments
                (rdfs:label, rdfs:comment) stay allowed. A graph that conforms then says exactly a population of
                the schema, and the ontology is consistent with the whole graph. Leave it off
                when the data may say more than the schema, as is usual for RDF.
              </span>
            </span>
          </label>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid var(--border-soft)' }}>
          <button onClick={close} style={btn(false)}>Cancel</button>
          <button onClick={save} autoFocus style={btn(true)}>Save…</button>
        </div>
      </div>
    </div>
  )
}

const btn = (primary) => ({
  fontFamily: FONT, fontSize: 12, padding: '5px 12px', borderRadius: 4, cursor: 'pointer',
  border: `1px solid ${primary ? 'var(--accent)' : 'var(--border)'}`,
  background: primary ? 'var(--accent)' : 'var(--bg-surface)', color: primary ? '#fff' : 'var(--ink-1)',
})
