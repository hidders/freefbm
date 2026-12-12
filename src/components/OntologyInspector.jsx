// The Inspector's parts for ontology-bound schemas (stage 6a of
// docs/logic/owl-profile.tex, sec:ontomode; src/export/owlSettings.js): the
// schema's setting, each element's names in the ontology, and each
// constraint's placement (OWL axiom, SHACL shape or both).
import React, { useState, useEffect } from 'react'
import { useOrmStore } from '../store/ormStore'
import { isOntologyBound, placementOf, owlNames, elementNames, localOf, validLocalName, PLACEMENTS } from '../export/owlSettings.js'
import { ALIGN_RELATIONS, expandTerm, alignmentsOf } from '../export/vocabularies.js'
import { dataLocal } from '../export/owlData.js'
import { referenceList } from '../export/individuals.js'
import { findRefMode } from '../utils/refMode.js'
import { identifierLeaves, parseTemplate, expandTemplate, namesNodes, isAbsoluteIri, defaultDataNs, HEADER_FIELDS } from '../export/iriTemplates.js'

const head = { fontSize: 10, color: 'var(--accent)', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase',
  borderBottom: '1px solid var(--border-soft)', paddingBottom: 5, marginBottom: 10 }
const lbl = { fontSize: 10, color: 'var(--ink-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', display: 'block', marginBottom: 4 }
const input = { width: '100%', boxSizing: 'border-box', fontSize: 12, padding: '3px 6px', fontFamily: 'var(--font-mono)',
  border: '1px solid var(--border)', borderRadius: 3, background: 'var(--bg-raised)', color: 'var(--ink-2)' }
const hint = { fontSize: 10, color: 'var(--ink-muted)', marginTop: 3 }

// the whole state, re-read when elements, schemas or namespaces change
function useOwlState() {
  useOrmStore(s => s.facts); useOrmStore(s => s.objectTypes); useOrmStore(s => s.schemas); useOrmStore(s => s.namespaces); useOrmStore(s => s.populations)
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
      {on && <OntologyHeader schema={schema} setOwl={setOwl}/>}
    </div>
  )
}

// a text field that commits on blur (or Enter, unless several lines)
function TextField({ label, value, placeholder, onCommit, title, lines = 1, check, mono = true }) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  const problem = check ? check(text.trim()) : null
  const commit = () => { if (!problem && text.trim() !== (value ?? '')) onCommit(text.trim()) }
  const Tag = lines > 1 ? 'textarea' : 'input'
  return (
    <div style={{ marginBottom: 8 }} title={title}>
      <label style={lbl}>{label}</label>
      <Tag value={text} placeholder={placeholder} spellCheck={false} rows={lines > 1 ? lines : undefined}
        onChange={e => setText(e.target.value)} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter' && lines === 1) e.currentTarget.blur(); if (e.key === 'Escape') { setText(value ?? ''); e.currentTarget.blur() } }}
        style={{ ...input, ...(!mono && { fontFamily: 'var(--font-ui)' }), ...(lines > 1 && { resize: 'vertical' }), ...(problem && { borderColor: 'var(--danger)' }) }}/>
      {problem && <div style={{ ...hint, color: 'var(--danger)' }}>{problem}</div>}
    </div>
  )
}

const iriCheck = (t) => t && !isAbsoluteIri(t) ? 'Write an absolute IRI, such as https://example.org/…' : null
const irisCheck = (t) => t.split(/\s+/).filter(Boolean).find(x => !isAbsoluteIri(x)) ? 'One absolute IRI per line.' : null

// the data namespace (feature 3) and the ontology header (feature 7)
function OntologyHeader({ schema, setOwl }) {
  const state = useOwlState()
  const h = schema.owl?.header ?? {}
  const { base } = owlNames(state, schema.id)
  const put = (k, v) => setOwl(schema.id, { header: { ...h, [k]: v } })
  const field = (k) => HEADER_FIELDS.find(f => f[0] === k)
  const tip = (k) => `Written on the ontology as ${field(k)[2]}`
  return (
    <div style={{ marginTop: 12 }}>
      <TextField label="Data namespace" value={schema.owl?.dataNs} placeholder={base ? defaultDataNs(base) : ''} check={iriCheck}
        onCommit={v => setOwl(schema.id, { dataNs: v || null })}
        title="The namespace the data graph names its nodes in; a type's IRI template that is not an absolute IRI is read below it"/>
      <div style={{ ...lbl, marginTop: 12 }}>Ontology header</div>
      <TextField label="Title" value={h.title} mono={false} onCommit={v => put('title', v)} title={tip('title')}/>
      <TextField label="Description" value={h.description} mono={false} lines={3} onCommit={v => put('description', v)} title={tip('description')}/>
      <div style={{ display: 'flex', gap: 6 }}>
        <div style={{ flex: '0 0 30%' }}><TextField label="Version" value={h.versionInfo} placeholder="1.0" onCommit={v => put('versionInfo', v)} title={tip('versionInfo')}/></div>
        <div style={{ flex: 1, minWidth: 0 }}><TextField label="Version IRI" value={h.versionIri} check={iriCheck} onCommit={v => put('versionIri', v)} title={tip('versionIri')}/></div>
      </div>
      <TextField label="Creators" value={(h.creators ?? []).join('\n')} mono={false} lines={2} placeholder="One per line"
        onCommit={v => put('creators', v.split('\n').map(x => x.trim()).filter(Boolean))} title={tip('creators')}/>
      <TextField label="Licence" value={h.licence} placeholder="https://creativecommons.org/licenses/by/4.0/" onCommit={v => put('licence', v)}
        title={`${tip('licence')}: an IRI, or a text when it is not one`}/>
      <TextField label="Imports" value={(h.imports ?? []).join('\n')} lines={2} placeholder="One IRI per line" check={irisCheck}
        onCommit={v => put('imports', v.split(/\s+/).filter(Boolean))} title={`${tip('imports')}: ontologies whose terms this one uses`}/>
    </div>
  )
}

// a choice of how an element is written (feature 5)
function EncodingChoice({ label, value, options, onChange, title }) {
  return (
    <div style={{ marginBottom: 8 }} title={title}>
      <label style={lbl}>{label}</label>
      <select value={value} onChange={e => onChange(e.target.value)} style={{ ...input, fontFamily: 'var(--font-ui)' }}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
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
  // (its encoding choices kept: they decide what kind of name it gets)
  const plain = (x) => {
    if (x.id !== el.id) return x
    const { owl, ...rest } = x
    const keep = owl && { ...(owl.encoding && { encoding: owl.encoding }), ...(owl.datatype && { datatype: owl.datatype }) }
    return keep && Object.keys(keep).length ? { ...rest, owl: keep } : rest
  }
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
  // encoding choices (feature 5): a stored unary of an entity type as a
  // class or a boolean property, a value type as a datatype of its own or a
  // plain XML Schema type
  const isUnary = kind === 'fact' && el.roles.length === 1 && !el.objectified
  const canFlag = isUnary && !el.derivation && state.objectTypes.find(o => o.id === el.roles[0].objectTypeId)?.kind === 'entity'
  const isValue = kind !== 'fact' && el.kind === 'value'
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={head}>Ontology</div>
      {canFlag && (
        <EncodingChoice label="Written as" value={own.encoding === 'property' ? 'property' : 'class'}
          options={[['class', 'A class'], ['property', 'A boolean property']]}
          onChange={v => set({ encoding: v === 'property' ? 'property' : null, ...(v === 'property' ? { local: null } : { property: null }) })}
          title="A class of the instances that play it, or a data property that says true or false of every instance of its player"/>
      )}
      {isValue && (
        <EncodingChoice label="Written as" value={own.datatype === 'plain' ? 'plain' : 'datatype'}
          options={[['datatype', 'A datatype of its own'], ['plain', 'A plain XML Schema type']]}
          onChange={v => set({ datatype: v === 'plain' ? 'plain' : null })}
          title="A named datatype (rdfs:Datatype) restricted to its value range, or the XML Schema type itself as the range of the properties into it, restricted there"/>
      )}
      {cur.kind === 'property' ? <>
        <NameField label={cur.flag ? 'Data property (boolean)' : cur.data ? 'Data property' : 'Object property'} value={own.property} placeholder={localOf(dflt?.iri)}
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
        <NameField label={cur.kind === 'unaryClass' ? 'Class (unary)' : cur.kind === 'factClass' ? 'Class (reified fact type)' : isValue ? (own.datatype === 'plain' ? 'Value type (annotations only)' : 'Datatype') : 'Class'}
          value={own.local} placeholder={localOf(dflt?.iri)} onCommit={v => set({ local: v })} title={full(cur.iri)}/>
      )}
      {cur.kind === 'factClass' && cur.rho && el.roles.map((r, i) => (
        <NameField key={r.id} label={`Role ${i + 1} property (${r.roleName || players[i]})`}
          value={own.roles?.[i]} placeholder={localOf(dflt?.rho?.[i])} title={full(cur.rho[i])}
          onCommit={v => {
            const roles = el.roles.map((_, j) => (j === i ? v : own.roles?.[j]) || null)
            set({ roles: roles.some(Boolean) ? roles : null })
          }}/>
      ))}
      <div style={{ ...hint, fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>{full(cur.iri)}</div>
      <IriTemplate el={el} state={state} schemaId={schemaId} value={own.iriTemplate} onCommit={v => set({ iriTemplate: v })}/>
      {kind !== 'fact' && el.kind === 'entity' && !cur.reused && (
        <NamedIndividuals el={el} state={state} schemaId={schemaId} on={!!own.individuals} onToggle={v => set({ individuals: v || null })}/>
      )}
      {cur.reused ? (
        <div style={{ ...hint, marginTop: 6 }}>
          A term of an existing vocabulary: the export declares it by its type only, and keeps what the schema says of it
          that would change its meaning (labels, domain and range, axioms) in FreeFBM's own annotations; the shapes check it.
        </div>
      ) : isValue ? null : (
        <Alignments el={el} kind={cur.kind === 'property' ? (cur.data ? 'data' : 'object') : 'class'} namespaces={state.namespaces ?? []}
          onChange={align => set({ align: align.length ? align : null })}/>
      )}
    </div>
  )
}

// The IRI template of the data nodes a type names (feature 3)
function IriTemplate({ el, state, schemaId, value, onCommit }) {
  const names = owlNames(state, schemaId)
  if (!names.identification || !namesNodes(el, names)) return null
  const leaves = identifierLeaves(el.id, names)
  if (!leaves?.length) return null
  const dataNs = names.dataNs ?? defaultDataNs(names.base)
  const flat = (c) => Array.isArray(c) ? c.flatMap(flat) : [c]
  // an instance to show the IRI of: the first of the population
  const cell = state.populations?.[el.id]?.[0] ?? state.nestedEntityMappings?.[el.id]?.[0] ?? state.factPopulations?.[el.id]?.[0]
  const values = cell != null ? flat(cell) : leaves.map(l => `‹${l.name}›`)
  const parsed = parseTemplate(value ?? '', leaves)
  const cls = dataLocal(elementNames(state, schemaId, el)?.iri ?? '')
  const example = parsed.pieces ? expandTemplate(parsed.pieces, values, dataNs)
    : `${dataNs}${cls}_${values.map(v => encodeURIComponent(String(v)).replace(/\./g, '%2E')).join('.')}`
  return (
    <div style={{ marginTop: 10 }}>
      <TextField label="IRI template of its data nodes" value={value} placeholder={`${cls}_${leaves.map((_, i) => `{${i + 1}}`).join('.')}`}
        check={t => parseTemplate(t, leaves).error} onCommit={v => onCommit(v || null)}
        title="How the data graph names an instance: {i} is the i-th value of its identifier, {Name} the value of value type Name; read below the data namespace unless an absolute IRI"/>
      <div style={hint}>{leaves.map((l, i) => `{${i + 1}} ${l.name}`).join(' · ')}</div>
      {parsed.warning && <div style={{ ...hint, color: '#a86400' }}>{parsed.warning}</div>}
      <div style={{ ...hint, fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>{cell != null ? 'e.g. ' : ''}{example}</div>
    </div>
  )
}

// Named individuals (feature 8): the type is reference data, the listed
// values of its reference mode named individuals of the ontology
function NamedIndividuals({ el, state, schemaId, on, onToggle }) {
  const inSchema = (x) => (x.schemaId ?? schemaId) === schemaId
  const ctx = { allFacts: state.facts.filter(inSchema), allOts: state.objectTypes.filter(inSchema), allSubtypes: (state.subtypes ?? []).filter(inSchema) }
  if (ctx.allSubtypes.some(st => st.subId === el.id)) return null
  const rm = findRefMode(el, ctx.allFacts, ctx.allOts)
  if (!rm && !on) return null
  const info = on ? referenceList({ ...el, owl: { ...(el.owl ?? {}), individuals: true } }, ctx) : null
  const population = [...new Set((state.populations?.[el.id] ?? []).filter(c => !Array.isArray(c)).map(String))]
  const listed = info?.values ?? []
  const unused = listed.filter(v => !population.includes(v))
  const differs = population.length && (population.length !== listed.length || unused.length)
  // the population's values as the list, where the list is (else on the reference role)
  const takePopulation = () => {
    const range = population.map(value => ({ type: 'single', value }))
    if (info?.on === 'type') { state.updateObjectType(info.vtId, { valueRange: range }); return }
    const f = state.facts.find(x => x.id === rm.factId)
    state.updateFact(f.id, { roles: f.roles.map((r, i) => i === rm.vtRoleIndex ? { ...r, valueRange: range } : r) })
  }
  return (
    <div style={{ marginTop: 10 }}>
      <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}
        title="Reference data: each value its reference mode lists is a named individual of the ontology, and the class is the enumeration of them (owl:oneOf)">
        <input type="checkbox" checked={on} onChange={e => onToggle(e.target.checked)}/>
        Named individuals (reference data)
      </label>
      {on && info?.why && <div style={{ ...hint, color: '#a86400' }}>Not written as named individuals: {info.why}.</div>}
      {on && info?.values && (
        <div style={hint}>
          {listed.length} named individual{listed.length === 1 ? '' : 's'}, the list of values of {info.vtName}
          {info.on === 'role' ? ' on its reference role' : ''}: {listed.join(', ')}
          {unused.length ? `; not in the population: ${unused.join(', ')} (the ontology declares them all)` : ''}
        </div>
      )}
      {on && rm && differs ? (
        <button className="ui-btn" style={{ marginTop: 4, fontSize: 11 }} onClick={takePopulation}
          title="Write the reference values of the instances in the population as the list of values">
          Take the list from the population ({population.length})
        </button>
      ) : null}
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
