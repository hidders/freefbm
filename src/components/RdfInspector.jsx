// The Inspector for an RDF schema showing its RDF face (stage 2b of
// docs/logic/owl-profile.tex): a class, an object or data property, an axiom
// or a shape, as src/rdf/vocabulary.js reads them, read-only. For a class and
// a property it lists the axioms and shapes that say something of it (each a
// link to that constraint); for a constraint, its source text, its
// description logic form, the formula FreeFBM checks and what it reads.

import React from 'react'
import { useOrmStore } from '../store/ormStore'
import { rdfVocabulary, vocabularyItem } from '../rdf/vocabulary.js'
import { shortIris } from '../rdf/sourceLabel.js'
import { RESOURCE_ID } from '../rdf/encodingG.js'

const TITLE = { class: 'Class', objectProperty: 'Object property', dataProperty: 'Data property', axiom: 'Axiom', shape: 'Shape', axiomShape: 'Axiom and shape' }

// The vocabulary item the Inspector shows for the selection, or null.
export function selectedRdfItem(state, schemaId) {
  if (!state.selectedId) return null
  return vocabularyItem(rdfVocabulary(state, schemaId), state.selectedId)
}

export default function RdfInspector({ schemaId, sel, renderFormula, problems }) {
  const state = useOrmStore.getState()
  const vocab = rdfVocabulary(state, schemaId)
  const go = (id, kind) => { const s = useOrmStore.getState(); s.select(id, kind); if (kind !== 'constraint') s.centerOnElement(id) }
  const clsName = (id) => id === RESOURCE_ID ? 'Resource' : vocab.classes.get(id)?.name ?? state.objectTypes.find(o => o.id === id)?.name ?? id
  const cls = (id) => vocab.classes.has(id)
    ? <Link key={id} onClick={() => go(id, 'entity')}>{clsName(id)}</Link>
    : <span key={id}>{clsName(id)}</span>
  const prop = (id) => <Link key={id} onClick={() => go(id, 'fact')}>{vocab.props.get(id)?.name ?? id}</Link>
  const { kind, item } = sel
  const name = kind === 'axiom' || kind === 'shape' || kind === 'axiomShape' ? (item.c.name || item.label) : item.name
  return (
    <div className="rdf-inspector" style={{ marginBottom: 18, fontSize: 12 }}>
      <div style={{ fontSize: 10, color: 'var(--col-schema-rdf)', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 2 }}>
        {TITLE[kind]}{item.c?.deontic ? ' (warning)' : ''}
      </div>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)', borderBottom: '1px solid var(--border)', paddingBottom: 6, marginBottom: 10, wordBreak: 'break-word' }}>
        {name}
      </div>
      {problems}
      {item.iri && <Line><Code>{item.iri}</Code></Line>}
      {kind === 'class' && <ClassBody c={item} vocab={vocab} cls={cls} prop={prop} state={state} />}
      {(kind === 'objectProperty' || kind === 'dataProperty') && <PropBody p={item} vocab={vocab} cls={cls} prop={prop} state={state} />}
      {(kind === 'axiom' || kind === 'shape' || kind === 'axiomShape') && <ConstraintBody a={item} vocab={vocab} cls={cls} prop={prop} renderFormula={renderFormula} />}
      {kind !== 'axiom' && kind !== 'shape' && kind !== 'axiomShape' && <Sources ids={item.sources} vocab={vocab} go={go} />}
      <Note>An RDF schema is read-only: it is the ontology and shapes it was imported from.</Note>
    </div>
  )
}

function ClassBody({ c, vocab, cls, prop, state }) {
  const n = state.populations?.[c.id]?.length ?? 0
  const doc = c.ot?.definition
  return <>
    {doc && <Note>{doc}</Note>}
    {c.supers.length > 0 && <Line>Subclass of {join(c.supers.map(cls))}</Line>}
    {c.subs.length > 0 && <Line>Superclass of {join(c.subs.map(cls))}</Line>}
    {c.equiv.length > 0 && <Line>Equivalent to {join(c.equiv.map(cls))}</Line>}
    <Line muted>{n ? `${n} individual${n === 1 ? '' : 's'} (the Population tab lists them)` : 'No individuals'}</Line>
    {c.rows.filter(Boolean).length > 0 && (
      <Section title="Data properties">
        {c.rows.filter(Boolean).map(r => (
          <Line key={r.factId}>{prop(r.factId)} <Code>{[r.type && `: ${r.type}`, r.mult && `[${r.mult}]`, r.values, r.key && 'key'].filter(Boolean).join(' ')}</Code>{r.shapeOnly && <Muted> (shapes only)</Muted>}</Line>
        ))}
      </Section>
    )}
    {c.out.length > 0 && (
      <Section title="Object properties">
        {c.out.map(l => <Line key={l.key}>{prop(l.factId)} → {cls(l.to)} <Code>{l.multTo && `[${l.multTo}]`}</Code>{l.shapeOnly && <Muted> (shapes only)</Muted>}</Line>)}
      </Section>
    )}
    {c.in.length > 0 && (
      <Section title="Referenced by">
        {c.in.map(l => <Line key={l.key}>{cls(l.from)} {prop(l.factId)}</Line>)}
      </Section>
    )}
  </>
}

function PropBody({ p, vocab, cls, prop, state }) {
  const n = state.factPopulations?.[p.id]?.length ?? 0
  return <>
    {p.fact.definition && <Note>{p.fact.definition}</Note>}
    <Section title={p.places.length > 1 ? 'Domains and ranges' : 'Domain and range'}>
      {p.places.map((pl, i) => (
        <Line key={i}>{cls(pl.cls)} → {p.data ? <Code>{pl.type || clsNameOf(state, pl.target)}</Code> : cls(pl.target)} <Code>{[pl.mult && `[${pl.mult}]`, pl.multInv && `(inverse [${pl.multInv}])`, pl.values, pl.key && 'key'].filter(Boolean).join(' ')}</Code></Line>
      ))}
    </Section>
    {p.inverse && <Line>Inverse of {prop(p.inverse)}</Line>}
    <Line muted>{n ? `${n} statement${n === 1 ? '' : 's'} in the data` : 'No statements in the data'}</Line>
  </>
}
const clsNameOf = (state, id) => state.objectTypes.find(o => o.id === id)?.name ?? id

function ConstraintBody({ a, vocab, cls, prop, renderFormula }) {
  const src = a.c.owlSource
  const reads = vocab.sourcesOf.get(a.id) ?? { types: [], facts: [] }
  const texts = String(src.text ?? '').split(/\n(?=\S)/).filter(t => t.trim())
  return <>
    <Line muted>{src.kind === 'both' ? 'Said by the ontology and by the shapes.' : src.kind === 'shape' ? 'Said by the shapes.' : 'Said by the ontology.'}{a.c.deontic ? ' A warning (sh:Warning or sh:Info), not a violation.' : ''}</Line>
    {src.dl && <Section title="Description logic"><Pre>{shortIris(src.dl, vocab.nss, vocab.dflt)}</Pre></Section>}
    {texts.length > 0 && <Section title={src.kind === 'shape' ? 'Shape' : src.kind === 'both' ? 'Sources' : 'Axiom'}>{texts.map((t, i) => <Pre key={i}>{t}</Pre>)}</Section>}
    {renderFormula && <Section title="Formula">{renderFormula(a.c)}</Section>}
    {(reads.types.length > 0 || reads.facts.length > 0) && (
      <Section title="Reads">
        {reads.types.length > 0 && <Line>Classes: {join(reads.types.filter(t => vocab.classes.has(t)).map(cls))}</Line>}
        {reads.facts.length > 0 && <Line>Properties: {join(reads.facts.filter(f => vocab.props.has(f)).map(prop))}</Line>}
      </Section>
    )}
  </>
}

function Sources({ ids, vocab, go }) {
  if (!ids?.length) return null
  const items = ids.map(id => vocab.axioms.find(x => x.id === id) ?? vocab.shapes.find(x => x.id === id)).filter(Boolean)
  const ax = items.filter(x => x.kind !== 'shape'), sh = items.filter(x => x.kind === 'shape')
  const list = (xs) => xs.map(x => (
    <Line key={x.id}><Link onClick={() => go(x.id, 'constraint')}>{x.label}</Link>{x.kind === 'both' && <Muted> (also a shape)</Muted>}{x.c.deontic && <Muted> (warning)</Muted>}</Line>
  ))
  return <>
    {ax.length > 0 && <Section title={`Axioms (${ax.length})`}>{list(ax)}</Section>}
    {sh.length > 0 && <Section title={`Shapes (${sh.length})`}>{list(sh)}</Section>}
  </>
}

const join = (xs) => xs.flatMap((x, i) => i ? [', ', x] : [x])
function Section({ title, children }) {
  return (
    <div style={{ margin: '10px 0 12px' }}>
      <div style={{ fontSize: 10, color: 'var(--accent)', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase',
        borderBottom: '1px solid var(--border-soft)', paddingBottom: 3, marginBottom: 6 }}>{title}</div>
      {children}
    </div>
  )
}
const Link = ({ onClick, children }) => (
  <span className="rm-link" onClick={onClick} style={{ cursor: 'pointer', textDecoration: 'underline', textDecorationColor: 'var(--border)' }}>{children}</span>
)
const Note = ({ children }) => <div style={{ color: 'var(--ink-3)', margin: '6px 0 10px', lineHeight: 1.4 }}>{children}</div>
const Line = ({ children, muted }) => <div style={{ margin: '2px 0', lineHeight: 1.4, color: muted ? 'var(--ink-3)' : 'var(--ink-1)', wordBreak: 'break-word' }}>{children}</div>
const Muted = ({ children }) => <span style={{ color: 'var(--ink-3)' }}>{children}</span>
const Code = ({ children }) => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>{children}</span>
const Pre = ({ children }) => (
  <pre className="copyable" style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    background: 'var(--bg-raised)', border: '1px solid var(--border-soft)', borderRadius: 4, padding: 6, margin: '0 0 4px', userSelect: 'text' }}>{children}</pre>
)
