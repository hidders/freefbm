// The Population tab of an RDF schema showing its RDF face (stage 2b of
// docs/logic/owl-profile.tex): the individuals of one class as records, one
// row per individual (the class's population: the data graph closed under
// the ontology's rules) and one column per property its box shows (the
// class's and its superclasses'), then the other properties these
// individuals have values for. A cell holds every value, as an RDF property
// may have several. Read-only, as the schema is (src/rdf/vocabulary.js
// classRecords).

import React, { useMemo, useState, useEffect } from 'react'
import { useOrmStore } from '../store/ormStore'
import { activeSchemaIdOf } from '../store/storeHelpers'
import { rdfVocabulary, classRecords } from '../rdf/vocabulary.js'
import { shortIri } from '../rdf/sourceLabel.js'
import { ClassIcon } from './RdfBrowser.jsx'

const PAGE = 200
const FONT = 'var(--font-ui)'

export default function RdfPopulation() {
  const schemaId = useOrmStore(s => activeSchemaIdOf(s))
  const vocab = useOrmStore(s => rdfVocabulary(s, schemaId))
  const selected = useOrmStore(s => {
    if (vocab.classes.has(s.selectedId)) return s.selectedId
    // a property: the class its first place is at
    const p = vocab.props.get(s.selectedId)
    return p ? p.places.map(pl => pl.cls).find(c => vocab.classes.has(c)) ?? null : null
  })
  const [classId, setClassId] = useState(selected)
  useEffect(() => { if (selected) setClassId(selected) }, [selected])
  const classes = useMemo(() => [...vocab.classes.values()].sort((a, b) => a.name.localeCompare(b.name)), [vocab])
  const current = vocab.classes.has(classId) ? classId : null
  const populations = useOrmStore(s => s.populations)
  return (
    <div style={{ fontFamily: FONT, fontSize: 11 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <ClassIcon />
        <select value={current ?? ''} onChange={e => setClassId(e.target.value || null)}
          style={{ fontSize: 11, padding: '2px 4px', background: 'var(--bg-surface)', color: 'var(--ink)', border: '1px solid var(--border)', borderRadius: 3 }}>
          <option value="">Choose a class…</option>
          {classes.map(c => <option key={c.id} value={c.id}>{c.name} ({populations?.[c.id]?.length ?? 0})</option>)}
        </select>
        {!current && <span style={{ color: 'var(--ink-3)' }}>or select one in the Browser or the diagram.</span>}
      </div>
      {current && <Records key={current} schemaId={schemaId} vocab={vocab} classId={current} />}
    </div>
  )
}

function Records({ schemaId, vocab, classId }) {
  const populations = useOrmStore(s => s.populations)
  const factPopulations = useOrmStore(s => s.factPopulations)
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(0)
  const { columns, rows } = useMemo(() => classRecords(useOrmStore.getState(), vocab, classId), [vocab, classId, populations, factPopulations])
  const short = (v) => {
    const s = String(v)
    return /^[a-z][\w+.-]*:/i.test(s) && !s.startsWith('_:') ? shortIri(s, vocab.nss, vocab.dflt) : s
  }
  const text = (vs) => vs.map(short).join(', ')
  const q = filter.trim().toLowerCase()
  const shown = q ? rows.filter(r => short(r.node).toLowerCase().includes(q) || r.values.some(vs => text(vs).toLowerCase().includes(q))) : rows
  const pages = Math.max(1, Math.ceil(shown.length / PAGE))
  const pg = Math.min(page, pages - 1)
  const visible = shown.slice(pg * PAGE, pg * PAGE + PAGE)
  const th = { padding: '3px 8px', textAlign: 'left', fontWeight: 600, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', verticalAlign: 'top',
    position: 'sticky', top: -12, background: 'var(--bg-surface)', zIndex: 1 }
  const td = { padding: '2px 8px', borderBottom: '1px solid var(--border-soft)', verticalAlign: 'top', maxWidth: 320, wordBreak: 'break-word' }
  const c = vocab.classes.get(classId)
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, color: 'var(--ink-muted)' }}>
        <span><b style={{ color: 'var(--ink)' }}>{c.name}</b> · {rows.length} {rows.length === 1 ? 'individual' : 'individuals'}</span>
        <span style={{ color: 'var(--ink-3)' }}>Read-only: the data graph closed under the ontology's rules.</span>
        <div style={{ flex: 1 }} />
        <input value={filter} onChange={e => { setFilter(e.target.value); setPage(0) }} placeholder="Filter individuals…"
          style={{ fontSize: 11, padding: '2px 6px', width: 160, background: 'var(--bg-surface)', color: 'var(--ink)', border: '1px solid var(--border)', borderRadius: 3 }} />
        {pages > 1 && <span>
          <button className="rg-page" disabled={pg === 0} onClick={() => setPage(pg - 1)}>‹</button>
          {' '}{pg + 1} / {pages}{' '}
          <button className="rg-page" disabled={pg >= pages - 1} onClick={() => setPage(pg + 1)}>›</button>
        </span>}
      </div>
      {rows.length === 0 ? <div style={{ color: 'var(--ink-3)' }}>The data has no individuals of this class.</div> : (
        <table className="copyable rdf-records" style={{ borderCollapse: 'collapse', fontSize: 11 }}>
          <thead>
            <tr>
              <th style={th}>Individual</th>
              {columns.map(col => (
                <th key={col.factId} style={th} title={col.placed ? undefined : 'Not a property of this class: these individuals have values for it'}>
                  <div style={{ color: col.placed ? undefined : 'var(--ink-3)' }}>{col.name}</div>
                  <div style={{ fontWeight: 400, color: 'var(--ink-3)', fontFamily: 'var(--font-mono)', fontSize: 9 }}>{col.data ? 'data' : 'object'}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map(r => (
              <tr key={String(r.node)}>
                <td style={{ ...td, fontFamily: 'var(--font-mono)' }} title={String(r.node)}>{short(r.node)}</td>
                {r.values.map((vs, i) => (
                  <td key={columns[i].factId} style={{ ...td, fontFamily: columns[i].data ? undefined : 'var(--font-mono)' }}>
                    {vs.length ? text(vs) : <span style={{ color: 'var(--border)' }}>—</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
