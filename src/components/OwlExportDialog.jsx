import React, { useState } from 'react'
import { useOrmStore } from '../store/ormStore'
import { exportOwl } from '../export/owl'
import { verbalise } from '../verbalisation/engine.js'
import { LANGUAGES } from '../verbalisation/languages/index.js'

const FONT = 'var(--font-ui)'
const CLOSED_KEY = 'freefbm.owlExport.closedGraph'
const DATA_KEY = 'freefbm.owlExport.population'

// File › Export schema › OWL ontology and SHACL shapes…: the active ORM2 schema as an
// OWL 2 ontology and SHACL shapes (export/owl.js, docs/logic/owl-export.tex).
// Two choices, both off by default and remembered: the closed graph (the
// shapes then also refuse every triple outside the schema's vocabulary, so a
// graph that conforms says nothing else and the ontology is consistent with
// all of it), and the sample population as a data graph (<name>.data.ttl).
// What the export left out is shown in the import log panel. Opened with
// store.owlExportDialog = { schemaId, name } (useElectronMenu.js).
export default function OwlExportDialog() {
  const dlg = useOrmStore(s => s.owlExportDialog ?? null)
  if (!dlg) return null
  return <Dialog {...dlg} />
}

const stored = (key) => () => { try { return localStorage.getItem(key) === 'true' } catch { return false } }

function Dialog({ schemaId, name }) {
  const close = () => useOrmStore.setState({ owlExportDialog: null })
  const schema = useOrmStore(s => s.schemas.find(x => x.id === schemaId))
  const [closedGraph, setClosedGraph] = useState(stored(CLOSED_KEY))
  const [withData, setWithData] = useState(stored(DATA_KEY))
  const remember = (key, set) => (v) => { set(v); try { localStorage.setItem(key, String(v)) } catch { /* ignore */ } }
  const choose = remember(CLOSED_KEY, setClosedGraph)
  const chooseData = remember(DATA_KEY, setWithData)
  const save = async () => {
    close()
    const s = useOrmStore.getState()
    let result
    // the message of a shape written from a formula: its sentence, in the language the model is shown in
    const language = (LANGUAGES.find(l => l.id === (s.viewLanguage ?? s.baseLanguage ?? 'en')) ?? LANGUAGES[0]).language
    const sentence = (formula, ctx) => verbalise(formula, ctx, language).text
    try { result = exportOwl(s, { schemaId, name, closedGraph, data: withData, sentence }) }
    catch (err) { alert(`The export failed.${err?.message ? `\n${err.message}` : ''}`); return }
    const api = window.electronAPI
    if (!api?.saveOwl) return
    const saved = await api.saveOwl({ defaultPath: `${name.replace(/[^\p{L}\p{N}_ -]+/gu, '_')}.ttl`, content: result.ttl, shapes: result.shacl, data: withData ? result.data : null, derive: result.derive ?? null })
    if (saved) {
      const file = (x) => x.split(/[\\/]/).pop()
      const files = [saved.path, saved.shapesPath, saved.dataPath, saved.derivePath].filter(Boolean).map(file)
      s.setImportLog({ kind: 'export', source: `${files.slice(0, -1).join(', ')} and ${files[files.length - 1]}`, entries: result.report })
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
            Writes two Turtle files (three with the sample population): the ontology (<code>{name}.ttl</code>), which says what the terms mean, and the
            shapes (<code>{name}.shacl.ttl</code>). A data graph is valid for the schema when it conforms to the shapes,
            read as it is: every instance states all its types, the facts of derived elements included, and no OWL inference is applied first.
            When the schema has derivation rules, <code>{name}.derive.rq</code> holds them as SPARQL CONSTRUCT queries that add those facts.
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
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12, color: 'var(--ink-1)', cursor: 'pointer', marginTop: 10 }}>
            <input type="checkbox" checked={withData} onChange={e => chooseData(e.target.checked)} style={{ marginTop: 2 }} />
            <span>
              <span style={{ fontWeight: 600 }}>Sample population</span>
              <span style={{ display: 'block', color: 'var(--ink-2)', lineHeight: 1.45, marginTop: 2 }}>
                Also writes the schema's population as a data graph (<code>{name}.data.ttl</code>), one node per
                object with all its types, so that you can try the shapes on it. Values that no fact uses are
                left out, since a data graph holds values only as the objects of facts.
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
