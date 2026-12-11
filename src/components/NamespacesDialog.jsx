import React, { useEffect, useRef, useState } from 'react'
import { useOrmStore } from '../store/ormStore'
import { activeSchemaIdOf } from '../store/storeHelpers'
import { NAMESPACE_PALETTE, namespaceUsage, inkOn } from '../utils/namespaces'

const FONT = 'var(--font-ui)'

// Schema › Namespaces… (docs/logic/namespaces.tex, Section 7): the file's
// namespaces on the left, the chosen one's settings on the right (prefix,
// label, colour, IRI, description, where it came from, what uses it), with
// New namespace, Merge into… and Delete. Every change is one undo step.
// Opened with store.namespacesDialog = { namespaceId } (schemaActions.js, the
// Inspector's Edit namespace…).
export default function NamespacesDialog() {
  const dlg = useOrmStore(s => s.namespacesDialog ?? null)
  if (!dlg) return null
  return <Dialog first={dlg.namespaceId} />
}

export const SOURCE_TEXT = {
  created: 'Made in FreeFBM',
  owl: 'Imported from an OWL ontology',
  shacl: 'Imported from SHACL shapes',
  sql: 'Imported from a SQL schema of a DDL script',
  norma: 'Imported from a NORMA model',
}

export function sourceText(source) {
  const base = SOURCE_TEXT[source?.kind] ?? SOURCE_TEXT.created
  const parts = [base]
  if (source?.file) parts.push(source.file)
  if (source?.name) parts.push(`(${source.name})`)
  let text = parts.join(', ').replace(', (', ' (')
  if (source?.at) text += ` · ${String(source.at).slice(0, 10)}`
  return text
}

export function NamespaceSwatch({ ns, size = 10, withPrefix = false }) {
  if (!ns) return null
  const style = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none',
    background: ns.colour, color: inkOn(ns.colour), borderRadius: 3,
    border: '1px solid rgba(0,0,0,0.15)', fontSize: 10, fontWeight: 600, fontFamily: FONT, lineHeight: 1 }
  return withPrefix
    ? <span style={{ ...style, padding: '2px 5px' }}>{ns.prefix}</span>
    : <span style={{ ...style, width: size, height: size }} />
}

function Dialog({ first }) {
  const close = () => useOrmStore.setState({ namespacesDialog: null })
  const namespaces = useOrmStore(s => s.namespaces ?? [])
  const state = useOrmStore()
  const [sel, setSel] = useState(first ?? namespaces[0]?.id ?? null)
  const [error, setError] = useState(null)
  const current = namespaces.find(n => n.id === sel) ?? namespaces[0] ?? null
  useEffect(() => { setError(null) }, [sel])

  const update = (patch) => {
    const err = state.updateNamespace(current.id, patch)
    setError(err)
    return !err
  }
  const add = () => setSel(state.addNamespace({ label: 'Namespace' }))
  const usage = current ? namespaceUsage(state, current.id) : null
  const schemaName = new Map(state.schemas.map(x => [x.id, x.name]))
  const activeSchema = state.schemas.find(x => x.id === activeSchemaIdOf(state))

  return (
    <div onMouseDown={e => { if (e.target === e.currentTarget) close() }}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close() }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.25)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: FONT }}>
      <div className="namespaces-dialog" style={{ width: 680, maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 64px)',
        display: 'flex', flexDirection: 'column',
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow-lg)' }}>
        <div style={{ padding: '12px 14px 10px', borderBottom: '1px solid var(--border-soft)' }}>
          <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink-1)' }}>Namespaces</div>
          <p style={{ fontSize: 12, color: 'var(--ink-2)', lineHeight: 1.45, margin: '6px 0 0' }}>
            A namespace owns names: within it a name always means the same thing, and the same name in another
            namespace means something else. Every object type and fact type is in one namespace, by default its
            schema's.
          </p>
        </div>
        <div style={{ display: 'flex', minHeight: 300, flex: 1, overflow: 'hidden' }}>
          <div style={{ width: 220, borderRight: '1px solid var(--border-soft)', overflowY: 'auto', padding: '6px 0' }}>
            {namespaces.map(n => {
              const u = namespaceUsage(state, n.id)
              return (
                <div key={n.id} onClick={() => setSel(n.id)} className="ns-row"
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 12px', cursor: 'pointer',
                    background: n.id === current?.id ? 'var(--selection)' : 'transparent' }}>
                  <NamespaceSwatch ns={n} withPrefix />
                  <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--ink-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.label}</span>
                  <span style={{ fontSize: 10, color: 'var(--ink-muted)' }}>{u.used ? u.elements : 'unused'}</span>
                </div>
              )
            })}
            <div style={{ padding: '8px 12px' }}>
              <button onClick={add} style={btn(false)}>New namespace</button>
            </div>
          </div>
          {current && (
            <div key={current.id} style={{ flex: 1, padding: '10px 14px', overflowY: 'auto' }}>
              <Field label="Prefix" hint="Used in qualified names (prefix:name) and as the Turtle prefix">
                <Text value={current.prefix} onCommit={v => update({ prefix: v })} mono />
              </Field>
              <Field label="Label">
                <Text value={current.label} onCommit={v => update({ label: v })} />
              </Field>
              <Field label="Colour" hint="Marks the namespace's names on diagrams">
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  {NAMESPACE_PALETTE.map(c => (
                    <button key={c} title={c} aria-pressed={current.colour === c} onClick={() => update({ colour: c })}
                      style={{ width: 20, height: 20, borderRadius: 4, background: c, cursor: 'pointer', padding: 0,
                        border: current.colour === c ? '2px solid var(--ink-1)' : '1px solid rgba(0,0,0,0.2)' }} />
                  ))}
                  <input type="color" value={current.colour} title="Another colour"
                    onChange={e => update({ colour: e.target.value })}
                    style={{ width: 28, height: 22, padding: 0, border: '1px solid var(--border)', background: 'none' }} />
                </div>
              </Field>
              <Field label="IRI" hint="The namespace IRI of its terms in OWL and RDF; filled in by an OWL or SHACL import">
                <Text value={current.iri ?? ''} placeholder="http://example.org/vocabulary#" onCommit={v => update({ iri: v.trim() })} mono />
              </Field>
              <Field label="Existing vocabulary" hint="In a schema designed as an ontology, its elements are the vocabulary's own terms: the OWL export writes no definition for them, only what the schema adds">
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ink-2)' }}>
                  <input type="checkbox" checked={!!current.vocabulary} onChange={e => update({ vocabulary: e.target.checked })} />
                  Reuse its terms (foaf:, schema:, …)
                </label>
              </Field>
              <Field label="Description">
                <Text value={current.description ?? ''} onCommit={v => update({ description: v })} multiline />
              </Field>
              <Field label="Source">
                <div style={{ fontSize: 12, color: 'var(--ink-2)' }}>{sourceText(current.source)}</div>
              </Field>
              <Field label="Used by">
                {usage.perSchema.size === 0 && usage.defaultOf.length === 0 && (
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>Nothing</div>
                )}
                {[...new Set([...usage.perSchema.keys(), ...usage.defaultOf])].map(sid => (
                  <div key={sid} style={{ fontSize: 12, color: 'var(--ink-2)', marginBottom: 2 }}>
                    {schemaName.get(sid) ?? '?'}: {usage.perSchema.get(sid) ?? 0} element{(usage.perSchema.get(sid) ?? 0) === 1 ? '' : 's'}
                    {usage.defaultOf.includes(sid) && <span style={{ color: 'var(--ink-muted)' }}> · default namespace</span>}
                  </div>
                ))}
                {activeSchema && activeSchema.namespaceId !== current.id && (
                  <button onClick={() => state.setSchemaNamespace(activeSchema.id, current.id)} style={{ ...btn(false), marginTop: 4 }}
                    title={`New elements of ${activeSchema.name} go into this namespace; its elements stay where they are`}>
                    Make it {activeSchema.name}'s default namespace
                  </button>
                )}
              </Field>
              {error && <div style={{ fontSize: 12, color: 'var(--danger)', marginBottom: 8 }}>{error}</div>}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', borderTop: '1px solid var(--border-soft)', paddingTop: 10, marginTop: 4 }}>
                <MergeInto current={current} namespaces={namespaces} onDone={(err, into) => { setError(err); if (!err) setSel(into) }} />
                <button disabled={usage.used} onClick={() => { if (state.deleteNamespace(current.id)) setSel(null) }}
                  title={usage.used ? 'Only a namespace that nothing uses can be deleted: merge it into another instead' : 'Delete this namespace'}
                  style={{ ...btn(false), opacity: usage.used ? 0.5 : 1, cursor: usage.used ? 'not-allowed' : 'pointer' }}>
                  Delete
                </button>
              </div>
            </div>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '10px 14px', borderTop: '1px solid var(--border-soft)' }}>
          <button onClick={close} autoFocus style={btn(true)}>Close</button>
        </div>
      </div>
    </div>
  )
}

function MergeInto({ current, namespaces, onDone }) {
  const others = namespaces.filter(n => n.id !== current.id)
  if (!others.length) return null
  return (
    <select value="" onChange={e => {
      const into = e.target.value
      if (!into) return
      const target = namespaces.find(n => n.id === into)
      if (!window.confirm(`Move every element of “${current.label}” into “${target?.label}” and delete “${current.label}”?`)) return
      const clashes = useOrmStore.getState().mergeNamespace(current.id, into)
      onDone(clashes.length ? `Merging would give two elements the name ${clashes.map(c => `“${c.name}”`).slice(0, 3).join(', ')} in one schema` : null, into)
    }} style={{ fontFamily: FONT, fontSize: 12, padding: '4px 6px', border: '1px solid var(--border)', borderRadius: 4, background: 'var(--bg-surface)', color: 'var(--ink-1)' }}>
      <option value="">Merge into…</option>
      {others.map(n => <option key={n.id} value={n.id}>{n.prefix} · {n.label}</option>)}
    </select>
  )
}

function Field({ label, hint, children }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ fontSize: 10, color: 'var(--ink-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 4 }}>{label}</div>
      {children}
      {hint && <div style={{ fontSize: 10, color: 'var(--ink-muted)', marginTop: 3 }}>{hint}</div>}
    </div>
  )
}

// A text field that commits on Enter or blur and goes back on Esc.
function Text({ value, onCommit, placeholder, mono = false, multiline = false }) {
  const [v, setV] = useState(value)
  const skip = useRef(false)
  useEffect(() => { setV(value) }, [value])
  const commit = () => {
    if (skip.current) { skip.current = false; return }
    if (v !== value && !onCommit(v)) setV(value)
  }
  const style = { width: '100%', boxSizing: 'border-box', fontSize: 12, padding: '4px 6px',
    fontFamily: mono ? 'var(--font-mono)' : FONT,
    border: '1px solid var(--border)', borderRadius: 3, background: 'var(--bg-raised)', color: 'var(--ink-1)' }
  const keys = (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') { skip.current = true; setV(value); e.currentTarget.blur() }
    else if (e.key === 'Enter' && !multiline) e.currentTarget.blur()
  }
  return multiline
    ? <textarea value={v} placeholder={placeholder} rows={3} onChange={e => setV(e.target.value)} onBlur={commit} onKeyDown={keys} style={{ ...style, resize: 'vertical' }} />
    : <input value={v} placeholder={placeholder} onChange={e => setV(e.target.value)} onBlur={commit} onKeyDown={keys} style={style} />
}

const btn = (primary) => ({
  fontFamily: FONT, fontSize: 12, padding: '5px 12px', borderRadius: 4, cursor: 'pointer',
  border: `1px solid ${primary ? 'var(--accent)' : 'var(--border)'}`,
  background: primary ? 'var(--accent)' : 'var(--bg-surface)', color: primary ? '#fff' : 'var(--ink-1)',
})
