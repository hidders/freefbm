// The Inspector's parts for ontology-bound schemas (stage 6a of
// docs/logic/owl-profile.tex, sec:ontomode; src/export/owlSettings.js): the
// schema's setting, each element's names in the ontology, and each
// constraint's placement (OWL axiom, SHACL shape or both).
import React, { useState, useEffect } from 'react'
import { useOrmStore } from '../store/ormStore'
import { isOntologyBound, placementOf, owlNames, elementNames, localOf, validLocalName, PLACEMENTS } from '../export/owlSettings.js'
import { ALIGN_RELATIONS, expandTerm, alignmentsOf } from '../export/vocabularies.js'

const head = { fontSize: 10, color: 'var(--accent)', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase',
  borderBottom: '1px solid var(--border-soft)', paddingBottom: 5, marginBottom: 10 }
const lbl = { fontSize: 10, color: 'var(--ink-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', display: 'block', marginBottom: 4 }
const input = { width: '100%', boxSizing: 'border-box', fontSize: 12, padding: '3px 6px', fontFamily: 'var(--font-mono)',
  border: '1px solid var(--border)', borderRadius: 3, background: 'var(--bg-raised)', color: 'var(--ink-2)' }
const hint = { fontSize: 10, color: 'var(--ink-muted)', marginTop: 3 }

// the whole state, re-read when elements, schemas or namespaces change
function useOwlState() {
  useOrmStore(s => s.facts); useOrmStore(s => s.objectTypes); useOrmStore(s => s.schemas); useOrmStore(s => s.namespaces)
  return useOrmStore.getState()
}

// Schema settings: Designed as an ontology (ORM2 schemas only)
export function OntologySchemaSetting({ schemaId }) {
  const schema = useOrmStore(s => (s.schemas ?? []).find(x => x.id === schemaId))
  const setOwl = useOrmStore(s => s.setSchemaOwl)
  if (!schema || (schema.profile ?? 'orm2') !== 'orm2') return null
  const on = !!schema.owl?.bound
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ink-2)', cursor: 'pointer' }}
        title="An ontology-bound schema says its own names in the ontology, which way each property goes, inverse properties, and where each constraint goes; the OWL export and Generate ontology follow them">
        <input type="checkbox" checked={on} onChange={e => setOwl(schemaId, { bound: e.target.checked })}/>
        Designed as an ontology
      </label>
      <div style={hint}>
        {on ? 'Each element\'s Inspector has an Ontology section, and each constraint a choice of OWL, SHACL or both.'
          : 'Turn on to choose the names, property directions and constraint placement of the OWL export.'}
      </div>
    </div>
  )
}

// a name field that commits on blur or Enter, and refuses names an IRI can't end in
function NameField({ label, value, placeholder, onCommit, title }) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  const t = text.trim()
  const bad = t && !validLocalName(t)
  const commit = () => { if (!bad && t !== (value ?? '')) onCommit(t || null) }
  return (
    <div style={{ marginBottom: 8 }} title={title}>
      <label style={lbl}>{label}</label>
      <input value={text} placeholder={placeholder} spellCheck={false}
        onChange={e => setText(e.target.value)} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setText(value ?? ''); e.currentTarget.blur() } }}
        style={{ ...input, ...(bad && { borderColor: 'var(--danger)' }) }}/>
      {bad && <div style={{ ...hint, color: 'var(--danger)' }}>A name in an IRI starts with a letter or _ and has letters, digits, _, - and . only.</div>}
    </div>
  )
}

// the names the export would give the element without its own
function defaultsOf(state, schemaId, el) {
  const plain = (x) => x.id === el.id ? (({ owl: _, ...rest }) => rest)(x) : x
  const st = { ...state, objectTypes: state.objectTypes.map(plain), facts: state.facts.map(plain) }
  return elementNames(st, schemaId, plain(el))
}

// Ontology section of an object type or fact type
export function OntologyNamesSection({ el, kind }) {
  const state = useOwlState()
  const schemaId = el.schemaId ?? state.schemas?.[0]?.id
  if (!isOntologyBound(state, schemaId)) return null
  const update = kind === 'fact' ? state.updateFact : state.updateObjectType
  const own = el.owl ?? {}
  const set = (patch) => {
    const next = { ...own, ...patch }
    for (const k of Object.keys(next)) if (next[k] == null || next[k] === '') delete next[k]
    update(el.id, { owl: Object.keys(next).length ? next : undefined })
  }
  const cur = elementNames(state, schemaId, el)
  if (!cur) return null
  const dflt = defaultsOf(state, schemaId, el)
  const { base } = owlNames(state, schemaId)
  const full = (iri) => iri?.startsWith(':') ? `${base}${iri.slice(1)}` : iri
  const players = kind === 'fact' ? el.roles.map(r => state.objectTypes.find(o => o.id === r.objectTypeId)?.name
    ?? state.facts.find(f => f.id === r.objectTypeId)?.objectifiedName ?? '?') : []
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={head}>Ontology</div>
      {cur.kind === 'property' ? <>
        <NameField label={cur.data ? 'Data property' : 'Object property'} value={own.property} placeholder={localOf(dflt?.iri)}
          onCommit={v => set({ property: v })} title={full(cur.iri)}/>
        {!cur.data && el.roles.every(r => state.objectTypes.find(o => o.id === r.objectTypeId)?.kind === 'entity' || state.facts.find(f => f.id === r.objectTypeId)?.objectified) && (
          <div style={{ marginBottom: 8 }}>
            <label style={lbl}>Subject</label>
            <select value={cur.subj} onChange={e => set({ subject: Number(e.target.value) === 0 ? null : 1 })}
              style={{ ...input, fontFamily: 'var(--font-ui)' }}
              title="The player whose instances are the property's subjects: rdfs:domain">
              {players.map((p, i) => <option key={i} value={i}>{p} (role {i + 1}){i === 0 ? ', the default' : ''}</option>)}
            </select>
          </div>
        )}
        {!cur.data && (
          <NameField label="Inverse property" value={own.inverse} placeholder="none"
            onCommit={v => set({ inverse: v })}
            title="Declared with owl:inverseOf; a graph may say the facts either way"/>
        )}
      </> : (
        <NameField label={cur.kind === 'unaryClass' ? 'Class (unary)' : cur.kind === 'factClass' ? 'Class (reified fact type)' : 'Class'}
          value={own.local} placeholder={localOf(dflt?.iri)} onCommit={v => set({ local: v })} title={full(cur.iri)}/>
      )}
      <div style={{ ...hint, fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>{full(cur.iri)}</div>
      {cur.reused ? (
        <div style={{ ...hint, marginTop: 6 }}>
          A term of an existing vocabulary: the export declares it by its type only, and keeps what the schema says of it
          that would change its meaning (labels, domain and range, axioms) in FreeFBM's own annotations; the shapes check it.
        </div>
      ) : (
        <Alignments el={el} kind={cur.kind === 'property' ? (cur.data ? 'data' : 'object') : 'class'} namespaces={state.namespaces ?? []}
          onChange={align => set({ align: align.length ? align : null })}/>
      )}
    </div>
  )
}

// Alignments with terms of other ontologies (stage 6b): equivalent to, a
// subclass or sub-property of, or the inverse of an IRI; exported as OWL
// axioms, not checked
function Alignments({ el, kind, namespaces, onChange }) {
  const list = alignmentsOf(el)
  const rels = ALIGN_RELATIONS[kind === 'class' ? 'class' : 'property'].filter(([r]) => !(kind === 'data' && r === 'inverse'))
  const put = (i, patch) => onChange(list.map((a, j) => j === i ? { ...a, ...patch } : a).filter(a => a.iri?.trim()))
  return (
    <div style={{ marginTop: 10 }}>
      <label style={lbl}>Aligned with</label>
      {list.map((a, i) => (
        <AlignmentRow key={i} a={a} rels={rels} namespaces={namespaces}
          onRel={rel => put(i, { rel })} onIri={iri => put(i, { iri })} onRemove={() => onChange(list.filter((_, j) => j !== i))}/>
      ))}
      <NewAlignment rels={rels} namespaces={namespaces} onAdd={(rel, iri) => onChange([...list, { rel, iri }])}/>
      <div style={hint}>Written as OWL axioms and not checked, until that ontology is imported into the file.</div>
    </div>
  )
}

function TermInput({ value, namespaces, onCommit, placeholder }) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  const t = text.trim()
  const full = t ? expandTerm(t, namespaces) : null
  const bad = t && !full
  const commit = () => { if (!bad && t !== (value ?? '')) onCommit(t) }
  return (
    <div style={{ minWidth: 0 }}>
      <input value={text} placeholder={placeholder} spellCheck={false}
        onChange={e => setText(e.target.value)} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setText(value ?? ''); e.currentTarget.blur() } }}
        title={full ?? 'A full IRI, or prefix:name with a prefix of the model\'s namespaces or a well-known one (foaf, schema, dcterms, skos, prov, …)'}
        style={{ ...input, ...(bad && { borderColor: 'var(--danger)' }) }}/>
      {bad && <div style={{ ...hint, color: 'var(--danger)' }}>Not an IRI: write a full IRI or prefix:name with a known prefix.</div>}
    </div>
  )
}

function RelSelect({ value, rels, onChange }) {
  return (
    <select value={value} onChange={e => onChange(e.target.value)} style={{ ...input, flex: 1, fontFamily: 'var(--font-ui)' }}>
      {rels.map(([r, label]) => <option key={r} value={r}>{label}</option>)}
    </select>
  )
}

function AlignmentRow({ a, rels, namespaces, onRel, onIri, onRemove }) {
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: 'flex', gap: 4, marginBottom: 3 }}>
        <RelSelect value={a.rel} rels={rels} onChange={onRel}/>
        <button className="ui-btn" title="Remove this alignment" onClick={onRemove} style={{ flex: 'none' }}>×</button>
      </div>
      <TermInput value={a.iri} namespaces={namespaces} onCommit={v => v ? onIri(v) : onRemove()}/>
    </div>
  )
}

function NewAlignment({ rels, namespaces, onAdd }) {
  const [rel, setRel] = useState(rels[0][0])
  const [n, setN] = useState(0)
  return (
    <div style={{ marginBottom: 4 }}>
      <div style={{ display: 'flex', marginBottom: 3 }}><RelSelect value={rel} rels={rels} onChange={setRel}/></div>
      <TermInput key={n} value="" namespaces={namespaces} placeholder={rels.some(([r, l]) => l === 'Subclass of') ? 'foaf:Person' : 'schema:member'}
        onCommit={v => { if (v) { onAdd(rel, v); setN(n + 1) } }}/>
    </div>
  )
}

// Where a constraint goes: Both | OWL | SHACL (entryKey: its key in the
// Constraints tab, which the export's shapes name in ffbm:checks)
export function PlacementRow({ schemaId, entryKey }) {
  const state = useOwlState()
  const setOwl = useOrmStore(s => s.setSchemaOwl)
  if (!schemaId || !isOntologyBound(state, schemaId)) return null
  const cur = placementOf(state, schemaId, entryKey)
  return (
    <div style={{ marginBottom: 12 }}>
      <label style={lbl}>In the ontology</label>
      <div style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden', height: 22, boxSizing: 'border-box', background: 'var(--bg-raised)' }}>
        {PLACEMENTS.map(([id, label, title]) => (
          <div key={id} title={title} role="button" aria-pressed={cur === id}
            onClick={() => { if (id !== cur) setOwl(schemaId, { placement: { [entryKey]: id === 'both' ? null : id } }) }}
            style={{ padding: '0 10px', display: 'flex', alignItems: 'center', fontSize: 11, cursor: 'pointer', userSelect: 'none',
              fontWeight: id === cur ? 600 : 400, background: id === cur ? 'var(--accent)' : 'transparent', color: id === cur ? '#fff' : 'var(--ink-3)' }}>
            {label}
          </div>
        ))}
      </div>
      <div style={hint}>The export's report says when OWL can't say a constraint, so its shape stays.</div>
    </div>
  )
}
