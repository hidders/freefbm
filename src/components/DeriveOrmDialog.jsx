import React, { useMemo, useState } from 'react'
import { useOrmStore } from '../store/ormStore'
import { layoutOrmDiagram } from '../layout/ormLayout'
import { plainDiagramsOf } from '../mapping/carryDiagrams.js'
import { analyseRdf } from '../rdf/deriveOrm.js'
import { annotatedSourceOf } from '../rdf/deriveAnnotated.js'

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
  // choices that change the analysis (stage 4: inverse pairs, reified
  // classes, unaries, axioms as rules or constraints)
  const [merge, setMerge] = useState({})
  const [reify, setReify] = useState({})
  const [unaries, setUnaries] = useState({})
  const [asConstraints, setAsConstraints] = useState({})
  const opts = { merge, reify, unaries, asConstraints }
  const an = useMemo(() => analyseRdf(useOrmStore.getState(), rdfSchemaId, opts), [rdfSchemaId, merge, reify, unaries, asConstraints])
  const [identSet, setIdent] = useState({})
  const ident = { ...Object.fromEntries(an.classes.filter(c => c.root).map(c => [c.id, c.ident])), ...identSet }
  const nConstraints = useOrmStore(s => s.constraints.filter(c => c.schemaId === rdfSchemaId).length)
  // (carrying runs accounting per axiom: minutes past a few hundred, so off by default there)
  // from FreeFBM's own files (stage 4b): read as their ffbm: annotations say,
  // which gives back the exported schema; the constraints are then exact, so
  // nothing is carried
  const hasSource = useOrmStore(s => !!annotatedSourceOf(s, rdfSchemaId))
  const [annotated, setAnnotated] = useState(true)
  const asWritten = hasSource && annotated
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
        useOrmStore.getState().deriveOrmFromRdf(rdfSchemaId, { ident, ...opts, annotated: asWritten, assertions: carry && !asWritten, diagrams: keepDiagrams, layout: layoutOrmDiagram })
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
          {hasSource && (
            <div style={{ margin: '4px 0 8px', lineHeight: 1.45, color: 'var(--ink-2)' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                <div style={{ fontWeight: 600, color: 'var(--ink-1)' }}>Written by FreeFBM</div>
                <Choice value={annotated} onChange={setAnnotated} labels={['Read as FreeFBM wrote it', 'Read the axioms']} />
              </div>
              {annotated
                ? <>These files were exported by FreeFBM, and their annotations describe the ORM2 schema they came from: its names, readings,
                    reference schemes, constraints, derivation rules and sample population. The new schema is that schema, and the mapping says
                    how the classes and properties write it.</>
                : <>The annotations are left aside, and the schema is derived from the classes, properties, axioms and shapes as for any ontology.</>}
            </div>
          )}
          {!asWritten && <>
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
              then drops the IRI. A key is chosen where one qualifies.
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
          {an.pairs.length > 0 && (
            <Section title="Inverse and equivalent properties" n={an.pairs.length}
              hint="A property and its inverse (or an equivalent property) are read as one fact type with a reading each way, or as two fact types with the axiom kept as a constraint."
              all={[() => setMerge({}), () => setMerge(Object.fromEntries(an.pairs.map(p => [p.key, false])))]} allLabels={['One fact type each', 'Two fact types each']}>
              {an.pairs.map(p => (
                <Row key={p.key} label={p.text}>
                  <Choice value={p.merge} onChange={v => setMerge(m => ({ ...m, [p.key]: v }))} labels={['One fact type', 'Two']} />
                </Row>
              ))}
            </Section>
          )}
          {an.reifiable.length > 0 && (
            <Section title="Classes read as fact types" n={an.reifiable.length}
              hint="A class with a key of two or more functional, mandatory properties of its own and nothing else is a reified relationship: it can be read as a fact type with a role per key property.">
              {an.reifiable.map(r => (
                <Row key={r.id} label={`${r.name} (key ${r.key.label})`}>
                  <Choice value={r.on} onChange={v => setReify(m => ({ ...m, [r.id]: v }))} labels={['Fact type', 'Entity type']} />
                </Row>
              ))}
            </Section>
          )}
          {an.rules.length > 0 && (
            <Section title="Axioms as rules or constraints" n={an.rules.length}
              hint="An axiom that defines a class or a property can derive it (a derived subtype, a semi-derived fact type) or stay a constraint on stored elements."
              all={[() => setAsConstraints({}), () => setAsConstraints(Object.fromEntries(an.rules.map(r => [r.key, true])))]} allLabels={['All rules', 'All constraints']}>
              {an.rules.map(r => (
                <Row key={r.key} label={r.text} title={r.why.join('; ')}>
                  {r.ok
                    ? <Choice value={r.rule} onChange={v => setAsConstraints(m => ({ ...m, [r.key]: !v }))} labels={['Rule', 'Constraint']} />
                    : <span style={{ color: 'var(--ink-3)' }} title={r.why.join('; ')}>Constraint ({r.why[0]})</span>}
                </Row>
              ))}
            </Section>
          )}
          {an.unaries.length > 0 && (
            <Section title="Classes read as unary fact types" n={an.unaries.length}
              hint="A leaf class with one superclass and no properties of its own can be a subtype or a unary fact type of its superclass (Student or Person is a student)."
              all={[() => setUnaries(Object.fromEntries(an.unaries.map(u => [u.id, true]))), () => setUnaries({})]} allLabels={['All unaries', 'All subtypes']}>
              {an.unaries.map(u => (
                <Row key={u.id} label={`${u.name} (below ${an.nameOf(u.super)})`}>
                  <Choice value={!u.on} onChange={v => setUnaries(m => ({ ...m, [u.id]: !v }))} labels={['Subtype', 'Unary']} />
                </Row>
              ))}
            </Section>
          )}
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
          </>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid var(--border-soft)', flexWrap: 'wrap' }}>
          {asWritten ? <span style={{ marginRight: 'auto' }} /> : <label title={`Constraint accounting finds the axioms and shapes the ORM2 schema doesn't keep, and each is added to it as its translation (a graphical constraint where one fits, else a formula). With ${nConstraints} axioms and shapes this can take a while.`}
            style={{ marginRight: 'auto', display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--ink-2)', cursor: 'pointer' }}>
            <input type="checkbox" checked={carry} onChange={e => setCarry(e.target.checked)} />
            Keep every constraint{nConstraints > CARRY_BY_DEFAULT ? ` (${nConstraints} axioms and shapes: may take minutes)` : ''}
          </label>}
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

// a folding section of choices, open when it is short
function Section({ title, n, hint, all, allLabels, children }) {
  return (
    <details open={n <= 8} style={{ margin: '8px 0' }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--ink-1)' }}>
        {title} <span style={{ fontWeight: 400, color: 'var(--ink-3)' }}>({n})</span>
      </summary>
      <div style={{ color: 'var(--ink-2)', margin: '4px 0 6px', lineHeight: 1.45 }}>{hint}</div>
      {all && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 4 }}>
          {all.map((f, i) => <button key={i} className="ui-btn" onClick={f} style={{ fontSize: 11 }}>{allLabels[i]}</button>)}
        </div>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse' }}><tbody>{children}</tbody></table>
    </details>
  )
}

function Row({ label, title, children }) {
  return (
    <tr style={{ borderTop: '1px solid var(--border-soft)' }} title={title}>
      <td style={{ padding: '3px 6px 3px 0', color: 'var(--ink-1)' }}>{label}</td>
      <td style={{ padding: '3px 0', textAlign: 'right', whiteSpace: 'nowrap' }}>{children}</td>
    </tr>
  )
}

// a two-way segmented control: true is the first label
function Choice({ value, onChange, labels }) {
  return (
    <span style={{ display: 'inline-flex' }}>
      {[true, false].map((v, i) => (
        <button key={i} className="ui-btn" aria-pressed={value === v} onClick={() => onChange(v)}
          style={{ fontSize: 11, borderRadius: i ? '0 4px 4px 0' : '4px 0 0 4px', marginLeft: i ? -1 : 0 }}>{labels[i]}</button>
      ))}
    </span>
  )
}

const btn = (primary) => ({
  fontFamily: FONT, fontSize: 12, padding: '5px 12px', borderRadius: 4, cursor: 'pointer',
  border: `1px solid ${primary ? 'var(--accent)' : 'var(--border)'}`,
  background: primary ? 'var(--accent)' : 'var(--bg-surface)', color: primary ? '#fff' : 'var(--ink-1)',
})
