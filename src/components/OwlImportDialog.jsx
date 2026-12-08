import React, { useState } from 'react'
import { useOrmStore } from '../store/ormStore'
import { openOwlFiles } from '../import/openOwlFiles'

const FONT = 'var(--font-ui)'

// File › Import schema › OWL ontology and SHACL shapes…, for a plain ontology with
// axioms that may be read as rules or as constraints (docs/logic/owl-export.tex,
// section sec:rules): EquivalentClasses with a class expression, property
// chains, transitivity and sub-properties. Read as a rule, the element is
// derived (a fully derived subtype, a semi-derived fact type) and FreeFBM
// computes what OWL would infer; read as a constraint, the element is stored
// and the population must already meet the axiom. Rules are the default.
// Opened with store.owlImportDialog = { files, first }: the files from
// dialog:openOwl and the import with the defaults (importOwl's choices).
export default function OwlImportDialog() {
  const dlg = useOrmStore(s => s.owlImportDialog ?? null)
  if (!dlg) return null
  return <Dialog {...dlg} />
}

const KIND = {
  definition: 'Definitions (EquivalentClasses)',
  transitive: 'Transitive properties',
  subProperty: 'Sub-properties',
  chain: 'Property chains',
}
const RULE = {
  definition: 'a fully derived subtype, its members computed',
  transitive: 'a semi-derived fact type, its closure computed',
  subProperty: 'a semi-derived fact type, the sub-property\'s facts added',
  chain: 'a semi-derived fact type, the chain\'s facts added',
}
const CONSTRAINT = {
  definition: 'a stored subtype, its members must be exactly those the expression gives',
  transitive: 'a transitive ring constraint on the stored facts',
  subProperty: 'a subset constraint on the stored facts',
  chain: 'a constraint that the chain\'s facts are stored',
}

function Dialog({ files, first }) {
  const close = () => useOrmStore.setState({ owlImportDialog: null })
  const [rule, setRule] = useState(() => Object.fromEntries(first.choices.map(c => [c.key, c.rule])))
  const setAll = (v) => setRule(Object.fromEntries(first.choices.map(c => [c.key, v])))
  const run = () => {
    close()
    const asConstraints = new Set(first.choices.filter(c => !rule[c.key]).map(c => c.key))
    try { openOwlFiles(files, asConstraints.size ? { asConstraints } : { imported: first }) }
    catch (err) { alert(`Failed to import the ontology.${err?.message ? `\n${err.message}` : ''}`) }
  }
  const kinds = Object.keys(KIND).filter(k => first.choices.some(c => c.kind === k))
  const text = { fontSize: 12, color: 'var(--ink-2)', lineHeight: 1.45, margin: '6px 0 0' }
  const file = files.path.split(/[\\/]/).pop()
  return (
    <div onMouseDown={e => { if (e.target === e.currentTarget) close() }}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close(); if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') run() }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: FONT }}>
      <div className="owl-import-dialog" style={{ width: 600, maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 64px)', display: 'flex', flexDirection: 'column',
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow-lg)' }}>
        <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid var(--border-soft)' }}>
          <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-1)' }}>Import {first.name || file}</div>
          <p style={text}>
            Some axioms of this ontology let OWL infer new facts. Read as a <b>rule</b>, the element is derived and
            FreeFBM computes those facts; read as a <b>constraint</b>, the element is stored and its population must
            already hold them. Everything else is read as constraints.
          </p>
        </div>
        <div style={{ padding: '8px 14px', overflowY: 'auto' }}>
          {kinds.map(k => (
            <div key={k} style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-1)' }}>{KIND[k]}</div>
              <div style={{ fontSize: 11, color: 'var(--ink-3)', marginBottom: 4 }}>Rule: {RULE[k]}. Constraint: {CONSTRAINT[k]}.</div>
              {first.choices.filter(c => c.kind === k).map(c => (
                <div key={c.key} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', fontSize: 12, color: 'var(--ink-1)' }}>
                  <span style={{ flex: 1 }}>{c.text}</span>
                  <span role="group" aria-label={c.text} style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden' }}>
                    {[[true, 'Rule'], [false, 'Constraint']].map(([v, label]) => (
                      <button key={label} aria-pressed={rule[c.key] === v} onClick={() => setRule(r => ({ ...r, [c.key]: v }))}
                        style={{ fontFamily: FONT, fontSize: 11, padding: '2px 8px', border: 'none', cursor: 'pointer',
                          background: rule[c.key] === v ? 'var(--accent)' : 'var(--bg-surface)', color: rule[c.key] === v ? '#fff' : 'var(--ink-1)' }}>{label}</button>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid var(--border-soft)' }}>
          <button onClick={() => setAll(true)} style={btn(false)}>All rules</button>
          <button onClick={() => setAll(false)} style={btn(false)}>All constraints</button>
          <span style={{ flex: 1 }} />
          <button onClick={close} style={btn(false)}>Cancel</button>
          <button onClick={run} autoFocus style={btn(true)}>Import</button>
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
