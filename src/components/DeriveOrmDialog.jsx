import React, { useMemo, useState } from 'react'
import { useOrmStore } from '../store/ormStore'
import { layoutOrmDiagram } from '../layout/ormLayout'
import { plainDiagramsOf } from '../mapping/carryDiagrams.js'
import { analyseRdf } from '../rdf/deriveOrm.js'

const FONT = 'var(--font-ui)'
const CARRY_BY_DEFAULT = 400

// Derive ORM2 schema (stage 3 of docs/logic/owl-profile.tex, sec:derive): how
// each class of an RDF schema will be read, with the choice per root class of
// keeping its IRI or identifying it by a key, and whether to carry the axioms
// and shapes the ORM2 schema does not keep. Opened with
// store.deriveOrmDialog = { rdfSchemaId }.
export default function DeriveOrmDialog() {
  const rdfSchemaId = useOrmStore(s => s.deriveOrmDialog?.rdfSchemaId ?? null)
  if (!rdfSchemaId) return null
  return <Dialog rdfSchemaId={rdfSchemaId} />
}

function Dialog({ rdfSchemaId }) {
  const close = () => useOrmStore.setState({ deriveOrmDialog: null })
  const schema = useOrmStore(s => s.schemas.find(x => x.id === rdfSchemaId))
  const an = useMemo(() => analyseRdf(useOrmStore.getState(), rdfSchemaId), [rdfSchemaId])
  const [ident, setIdent] = useState(() => Object.fromEntries(an.classes.filter(c => c.root).map(c => [c.id, c.ident])))
  const nConstraints = useOrmStore(s => s.constraints.filter(c => c.schemaId === rdfSchemaId).length)
  // (carrying runs accounting per axiom: minutes past a few hundred, so off by default there)
  const [carry, setCarry] = useState(() => nConstraints <= CARRY_BY_DEFAULT)
  const diagramNames = useOrmStore(s => plainDiagramsOf(s, rdfSchemaId).map(d => d.name).join('\u0000'))
  const nDiagrams = diagramNames ? diagramNames.split('\u0000').length : 0
  const [keepDiagrams, setKeepDiagrams] = useState(true)
  const [busy, setBusy] = useState(false)
  const go = () => {
    setBusy(true)
    // (let the dialog show that it is working before the derivation blocks)
    setTimeout(() => {
      try {
        useOrmStore.getState().deriveOrmFromRdf(rdfSchemaId, { ident, assertions: carry, diagrams: keepDiagrams, layout: layoutOrmDiagram })
      } finally { close() }
    }, 30)
  }
  const keyed = an.classes.filter(c => c.root && c.keys.length)
  const allKeys = () => setIdent(m => ({ ...m, ...Object.fromEntries(keyed.filter(c => c.bestKey).map(c => [c.id, c.bestKey])) }))
  const allIris = () => setIdent(m => ({ ...m, ...Object.fromEntries(keyed.map(c => [c.id, 'iri'])) }))
  const sub = (c) => c.supers.map(id => an.classes.find(x => x.id === id)?.name ?? '?').join(', ')

  return (
    <div onMouseDown={e => { if (e.target === e.currentTarget && !busy) close() }}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape' && !busy) close() }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: FONT }}>
      <div className="derive-orm-dialog" style={{ width: 600, maxWidth: 'calc(100vw - 32px)', maxHeight: '80vh', display: 'flex', flexDirection: 'column',
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow-lg)' }}>
        <div style={{ padding: '12px 14px 8px', borderBottom: '1px solid var(--border-soft)' }}>
          <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-1)' }}>Derive an ORM2 schema from {schema?.name ?? 'this schema'}</div>
          <div style={{ fontSize: 12, color: 'var(--ink-2)', marginTop: 4, lineHeight: 1.45 }}>
            Makes a new ORM2 schema and a mapping to it. Classes become entity types and subclasses subtypes; object and data
            properties become fact types, with a uniqueness constraint where a property is functional and a mandatory role where
            every instance must have a value. Each mapping rule can be read in the Mappings tab. The axioms and shapes stay
            constraints of {schema?.name ?? 'the RDF schema'}: constraint accounting says which the ORM2 schema keeps.
          </div>
        </div>
        <div style={{ overflowY: 'auto', padding: '8px 14px', fontSize: 12 }}>
          <div style={{ color: 'var(--ink-2)', marginBottom: 6 }}>
            {an.classes.length} classes, {an.props.filter(p => !p.data).length} object properties, {an.props.filter(p => p.data).length} data properties.
          </div>
          {an.thing.needed && (
            <div style={{ color: 'var(--ink-2)', margin: '6px 0', lineHeight: 1.45 }}>
              <b style={{ color: 'var(--ink-1)' }}>Thing.</b> An entity type Thing stands for any resource, and every root type is below it, because{' '}
              {an.thing.reasons.slice(0, 3).join('; ')}{an.thing.reasons.length > 3 ? `; and ${an.thing.reasons.length - 3} more` : ''}.
              All types are then referred to by IRI.
            </div>
          )}
          {keyed.length > 0 && <>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '8px 0 4px' }}>
              <div style={{ fontWeight: 600, color: 'var(--ink-1)' }}>Identification</div>
              {keyed.some(c => c.bestKey) && <>
                <button className="ui-btn" onClick={allKeys} style={{ fontSize: 11 }}>Keys where possible</button>
                <button className="ui-btn" onClick={allIris} style={{ fontSize: 11 }}>IRIs everywhere</button>
              </>}
            </div>
            <div style={{ color: 'var(--ink-2)', marginBottom: 6, lineHeight: 1.45 }}>
              A class is referred to by its IRI, or by a key (HasKey, or a key shape) of functional, mandatory properties it plays, which
              then drops the IRI. Axioms and shapes about a class identified by a key are not carried over yet.
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {keyed.map(c => (
                  <tr key={c.id} style={{ borderTop: '1px solid var(--border-soft)' }}>
                    <td style={{ padding: '4px 6px 4px 0', color: 'var(--ink-1)' }}>{c.name}</td>
                    <td style={{ padding: '4px 0', textAlign: 'right' }}>
                      <select value={ident[c.id] ?? 'iri'} onChange={e => setIdent(m => ({ ...m, [c.id]: e.target.value }))}
                        style={{ fontSize: 12, fontFamily: FONT, maxWidth: 360 }}>
                        <option value="iri">Its IRI (reference mode)</option>
                        {c.keys.map(k => (
                          <option key={k.id} value={k.id} disabled={!k.ok} title={k.why.join('; ')}>
                            Key {k.label}{k.ok ? '' : ` (not: ${k.why[0]})`}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>}
          <div style={{ fontWeight: 600, color: 'var(--ink-1)', margin: '10px 0 4px' }}>Classes</div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              {an.classes.map(c => (
                <tr key={c.id} style={{ borderTop: '1px solid var(--border-soft)' }}>
                  <td style={{ padding: '3px 6px 3px 0', color: 'var(--ink-1)' }}>{c.name}</td>
                  <td style={{ padding: '3px 0', color: 'var(--ink-2)' }}>
                    {c.supers.length ? `subtype of ${sub(c)}` : an.thing.needed ? 'subtype of Thing' : 'entity type'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid var(--border-soft)', flexWrap: 'wrap' }}>
          <label title={`Constraint accounting finds the axioms and shapes the ORM2 schema doesn't keep, and each is added to it as its translation (a graphical constraint where one fits, else a formula). With ${nConstraints} axioms and shapes this can take a while.`}
            style={{ marginRight: 'auto', display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--ink-2)', cursor: 'pointer' }}>
            <input type="checkbox" checked={carry} onChange={e => setCarry(e.target.checked)} />
            Keep every constraint{nConstraints > CARRY_BY_DEFAULT ? ` (${nConstraints} axioms and shapes: slow)` : ''}
          </label>
          {nDiagrams > 1 && (
            <label title={`One diagram in the new schema per diagram of ${schema?.name ?? 'this schema'}, with what the mapping makes of its classes`}
              style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--ink-2)', cursor: 'pointer' }}>
              <input type="checkbox" checked={keepDiagrams} onChange={e => setKeepDiagrams(e.target.checked)} />
              Keep the {nDiagrams} diagrams
            </label>
          )}
          <button onClick={close} disabled={busy} style={btn(false)}>Cancel</button>
          <button onClick={go} disabled={busy} autoFocus style={btn(true)}>{busy ? 'Deriving…' : 'Derive schema'}</button>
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
