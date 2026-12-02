import React, { useEffect, useMemo, useState } from 'react'
import { useOrmStore } from '../store/ormStore'
import { layoutOrmDiagram } from '../layout/ormLayout'
import { plainDiagramsOf } from '../mapping/carryDiagrams.js'
import { planRelational, viewFailures, withViewChoices } from '../relational/rmap.js'

const FONT = 'var(--font-ui)'

const MODE_TEXT = {
  never: 'Never: natural keys only',
  composite: 'For composite identifiers',
  always: 'Always',
}

// Generate tables (workbench step 13): the tables Rmap makes of an ORM2
// schema, with the choice of surrogate keys (decision Q4: never, composite
// identifiers only, or always, overridable per entity type). Opened with
// store.generateRelationalDialog = { ormSchemaId }.
export default function GenerateRelationalDialog() {
  const ormSchemaId = useOrmStore(s => s.generateRelationalDialog?.ormSchemaId ?? null)
  if (!ormSchemaId) return null
  return <Dialog ormSchemaId={ormSchemaId} />
}

function Dialog({ ormSchemaId }) {
  const close = () => useOrmStore.setState({ generateRelationalDialog: null })
  const schema = useOrmStore(s => s.schemas.find(x => x.id === ormSchemaId))
  const [mode, setMode] = useState('never')
  const [overrides, setOverrides] = useState({})
  // Views per derived element ({ id: true | false }), over the elements'
  // own choices (Inspector › Derivation); put on the elements on Generate.
  const [views, setViews] = useState({})
  const first = useMemo(() => {
    try { return { plan: planRelational(withViewChoices(useOrmStore.getState(), views), ormSchemaId, { surrogates: mode, overrides }) }
    } catch (err) { return { error: `The tables could not be planned: ${err?.message ?? err}` } }
  }, [ormSchemaId, mode, overrides, views])
  // Which rules can't be written as views is found by generating, as
  // Generate does; the preview then plans with them (no view, as if asked).
  const key = JSON.stringify([ormSchemaId, mode, overrides, views])
  const [failures, setFailures] = useState({ key: null, cant: new Map() })
  const wantsViews = !!first.plan?.derivedEls?.some(x => x.asView && !first.plan.notViews.has(x.id))
  useEffect(() => {
    if (!wantsViews) { setFailures({ key, cant: new Map() }); return }
    const t = setTimeout(() => {
      let cant = new Map()
      try { cant = viewFailures(withViewChoices(useOrmStore.getState(), views), ormSchemaId, { surrogates: mode, overrides }) } catch { /* the plan's own error shows */ }
      setFailures({ key, cant })
    }, 30)
    return () => clearTimeout(t)
  }, [key, wantsViews])
  const checking = wantsViews && failures.key !== key
  const { plan, error } = useMemo(() => {
    if (checking || !failures.cant.size || !first.plan) return first
    try { return { plan: planRelational(withViewChoices(useOrmStore.getState(), views), ormSchemaId, { surrogates: mode, overrides, cant: failures.cant }) }
    } catch (err) { return { error: `The tables could not be planned: ${err?.message ?? err}` } }
  }, [first, failures, checking])
  const diagramNames = useOrmStore(s => plainDiagramsOf(s, ormSchemaId).map(d => d.name).join('\u0000'))
  const nDiagrams = diagramNames ? diagramNames.split('\u0000').length : 0
  const [keepDiagrams, setKeepDiagrams] = useState(true)
  const [assertions, setAssertions] = useState(true)
  const go = () => {
    close()
    useOrmStore.getState().generateRelationalFromOrm(ormSchemaId, { surrogates: mode, overrides, diagrams: keepDiagrams, assertions, views, layout: layoutOrmDiagram })
  }
  const typeName = (id) => plan?.ctx.otById.get(id)?.name ?? plan?.ctx.factById.get(id)?.objectifiedName ?? '?'
  const entityOf = (t) => (t.typeId ? plan.entities.get(t.typeId) : null)
  const describe = (t) => {
    if (t.kind === 'fact') return 'fact type'
    const e = entityOf(t)
    const nested = plan.ctx.factById.get(t.typeId)?.objectified
    if (t.kind === 'subtype') {
      const supers = plan.ctx.subtypes.filter(s => s.subId === t.typeId && plan.entities.has(s.superId)).map(s => typeName(s.superId))
      return `subtype ${typeName(t.typeId)} of ${supers.join(' and ')}${e.ownKey ? ', keyed by its own identifier' : ''}`
    }
    return `${nested ? 'objectified fact type' : 'entity type'} ${typeName(t.typeId)}`
  }
  const notes = (plan?.log ?? []).filter(l => !/^\d+ tables:/.test(l.text))
  const counts = plan ? plan.tables.reduce((m, t) => ({ ...m, [t.kind]: (m[t.kind] ?? 0) + 1 }), {}) : {}

  return (
    <div onMouseDown={e => { if (e.target === e.currentTarget) close() }}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close() }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: FONT }}>
      <div className="generate-relational-dialog" style={{ width: 640, maxWidth: 'calc(100vw - 32px)', maxHeight: '80vh', display: 'flex', flexDirection: 'column',
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow-lg)' }}>
        <div style={{ padding: '12px 14px 8px', borderBottom: '1px solid var(--border-soft)' }}>
          <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-1)' }}>Generate tables from {schema?.name ?? 'this schema'}</div>
          <div style={{ fontSize: 12, color: 'var(--ink-2)', marginTop: 4, lineHeight: 1.45 }}>
            Makes a new relational schema and a mapping to it, the way Rmap does: functional fact types go into the table of
            the entity type they describe, other fact types get tables of their own, and a subtype's table shares its supertype's key.
            The population, if any, is carried over.
          </div>
        </div>
        <div style={{ overflowY: 'auto', padding: '8px 14px', fontSize: 12 }}>
          {error && <div style={{ color: 'var(--danger)' }}>{error}</div>}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '2px 0 8px' }}>
            <span style={{ fontWeight: 600, color: 'var(--ink-1)' }}>Surrogate keys</span>
            <select value={mode} onChange={e => { setMode(e.target.value); setOverrides({}) }} style={{ fontSize: 12, fontFamily: FONT }}>
              {Object.entries(MODE_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div style={{ color: 'var(--ink-2)', marginBottom: 6, lineHeight: 1.45 }}>
            A surrogate is an integer identity column; the natural key stays as UNIQUE NOT NULL and references go through the surrogate.
            Tick or untick a table to override the choice for its entity type.
          </div>
          {plan && <>
            <div style={{ fontWeight: 600, color: 'var(--ink-1)', margin: '10px 0 4px' }}>
              {plan.tables.length} tables{plan.tables.length ? `: ${['entity', 'subtype', 'fact'].filter(k => counts[k]).map(k => `${counts[k]} for ${k === 'entity' ? 'entity types' : k === 'subtype' ? 'subtypes' : 'fact types'}`).join(', ')}` : ''}
            </div>
            <div style={{ color: 'var(--ink-3)', fontSize: 11, marginBottom: 4 }}>Each table with its columns and their types: the primary key underlined, columns that may be NULL in italics.</div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {plan.tables.map(t => {
                  const e = entityOf(t)
                  const canSurrogate = (t.kind === 'entity' || e?.ownKey) && e && !plan.ctx.factById.get(t.typeId)?.objectified
                  return (
                    <tr key={t.name} style={{ borderTop: '1px solid var(--border-soft)', verticalAlign: 'top' }}>
                      <td style={{ padding: '3px 6px 3px 0', width: 18 }}>
                        {canSurrogate && (
                          <input type="checkbox" title="Surrogate key" checked={!!e.surrogate} style={{ width: 'auto', margin: 0 }}
                            onChange={() => setOverrides(o => ({ ...o, [t.typeId]: !e.surrogate }))}/>
                        )}
                      </td>
                      <td style={{ padding: '3px 6px 3px 0', color: 'var(--ink-1)', whiteSpace: 'nowrap' }}>{t.name}</td>
                      <td style={{ padding: '3px 0', color: 'var(--ink-2)' }}>
                        <div>{describe(t)}</div>
                        <div style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 11, color: 'var(--ink-3)' }}>
                          {t.columns.map((c, i) => (
                            <span key={c.name}>{i ? ', ' : ''}<span title={c.notNull ? 'NOT NULL' : 'may be NULL'}
                              style={{ ...(t.pk.includes(c.name) ? { textDecoration: 'underline', color: 'var(--ink-2)' } : null), ...(!c.notNull ? { fontStyle: 'italic' } : null) }}>{c.name}</span>
                              {c.sql && <span style={{ opacity: 0.75 }}> {c.sql}</span>}</span>
                          ))}
                        </div>
                        {t.fks.length > 0 && <div style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 11, color: 'var(--ink-3)' }}>
                          {t.fks.map((fk, i) => <span key={i}>{i ? ', ' : ''}FOREIGN KEY ({fk.cols.join(', ')}) → {fk.refTable ?? plan.entities.get(fk.refTypeId)?.table ?? typeName(fk.refTypeId)}</span>)}
                        </div>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {plan.derivedEls?.length > 0 && <>
              <div style={{ fontWeight: 600, color: 'var(--ink-1)', margin: '10px 0 4px' }}>Derived elements{checking && <span style={{ fontWeight: 400, color: 'var(--ink-3)' }}> (checking which rules can be written as views…)</span>}</div>
              <div style={{ color: 'var(--ink-3)', fontSize: 11, marginBottom: 4 }}>
                Ticked: written as a view (or a computed column), so the tables show it. Unticked: a fully derived element is left out and
                constraints over it are carried with its rule unfolded; a semi-derived one is stored whole and its rule kept as a constraint.
                The choice is kept on the element (Inspector › Derivation).
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <tbody>
                  {plan.derivedEls.map(x => {
                    const on = x.asView
                    const written = !plan.notViews.has(x.id)
                    const by = x.forcedBy && plan.derivedEls.find(y => y.id === x.forcedBy)
                    const semi = x.kind === 'semiDerived'
                    const status = by ? `no view, since ${by.label} has none (see the notes)`
                      : on && written ? (semi ? 'stored, with a view that adds what its rule derives' : 'written as a view')
                      : on && x.cant ? `can't be written as a view (${x.cant}), so ${semi ? 'stored whole; its rule kept as a constraint' : 'left out; constraints over it carried with its rule unfolded'}`
                      : on ? (semi ? 'stored without its rule (see the notes)' : 'can\'t be written as a view (see the notes)')
                      : semi ? 'stored whole; its rule kept as a constraint' : 'left out; constraints over it carried with its rule unfolded'
                    return (
                      <tr key={x.id} style={{ borderTop: '1px solid var(--border-soft)', verticalAlign: 'top' }}>
                        <td style={{ padding: '3px 6px 3px 0', width: 18 }}>
                          <input type="checkbox" title={by ? `Not a view while ${by.label} has none` : 'Write as a view'} checked={on && !by} disabled={!!by}
                            style={{ width: 'auto', margin: 0 }} onChange={() => setViews(v => ({ ...v, [x.id]: !on }))}/>
                        </td>
                        <td style={{ padding: '3px 6px 3px 0', color: 'var(--ink-1)' }}>{x.label}</td>
                        <td style={{ padding: '3px 0', color: 'var(--ink-2)' }}>{semi ? 'semi-derived' : 'derived'} {x.fact ? 'fact type' : 'type'}: {status}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </>}
            {notes.length > 0 && <>
              <div style={{ fontWeight: 600, color: 'var(--ink-1)', margin: '10px 0 4px' }}>Notes</div>
              <ul className="copyable" style={{ margin: 0, paddingLeft: 18, color: 'var(--ink-2)', lineHeight: 1.45 }}>
                {notes.map((l, i) => <li key={i} style={{ listStyle: l.level === 'warn' ? '"⚠  "' : 'disc' }}>{l.text}</li>)}
              </ul>
            </>}
          </>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid var(--border-soft)' }}>
          <div style={{ marginRight: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
            <label title={`Constraints of ${schema?.name ?? 'this schema'} that the tables, keys and foreign keys don't keep are added to the new schema as CHECKs, constraints over columns or assertions (found by constraint accounting), so both schemas say the same. What PostgreSQL can't enforce is reported when the DDL is exported.`}
              style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--ink-2)', cursor: 'pointer' }}>
              <input type="checkbox" checked={assertions} onChange={e => setAssertions(e.target.checked)} />
              Keep every constraint (add assertions)
            </label>
            {nDiagrams > 1 && (
              <label title={`One diagram in the new schema per diagram of ${schema?.name ?? 'this schema'} (${diagramNames.split('\u0000').join(', ')}), with what the mapping makes of its elements, laid out afresh`}
                style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--ink-2)', cursor: 'pointer' }}>
                <input type="checkbox" checked={keepDiagrams} onChange={e => setKeepDiagrams(e.target.checked)} />
                Keep the {nDiagrams} diagrams
              </label>
            )}
          </div>
          <button onClick={close} style={btn(false)}>Cancel</button>
          <button onClick={go} disabled={!plan?.tables.length} autoFocus style={{ ...btn(true), opacity: plan?.tables.length ? 1 : 0.5 }}>Generate tables</button>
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
