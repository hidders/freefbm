// The schema browser's sections for an RDF schema showing its RDF face
// (relational/face.js isRdfFace; stage 2b of docs/logic/owl-profile.tex):
// classes (unfolding into the properties their box shows), object
// properties, data properties, axioms and shapes, from src/rdf/vocabulary.js.
// An RDF schema is read-only, so rows have no delete button; classes can be
// added to the active diagram, where the class diagram draws them.

import React from 'react'
import { useOrmStore } from '../store/ormStore'
import { Highlight } from '../utils/nameFilter.jsx'
import { Row, AddButton } from './RelationalBrowser.jsx'

const ICON = { width: 14, height: 14, viewBox: '0 0 14 14', style: { display: 'block', flexShrink: 0 } }
export function ClassIcon() {
  return (
    <svg {...ICON}>
      <rect x="1.5" y="2" width="11" height="10" rx="1" fill="none" stroke="var(--col-schema-rdf)" strokeWidth="1.2"/>
      <line x1="1.5" y1="5.5" x2="12.5" y2="5.5" stroke="var(--col-schema-rdf)" strokeWidth="1.2"/>
    </svg>
  )
}
function Mark({ text }) {
  return (
    <span style={{ width: 18, flexShrink: 0, fontSize: 8, fontWeight: 700, color: 'var(--ink-3)', fontFamily: 'var(--font-mono)', textAlign: 'center' }}>
      {text}
    </span>
  )
}
// where a property comes from or what a constraint is: ontology, shapes, both
export const SRC_MARK = { axiom: 'OWL', shape: 'SH', both: 'OWL SH' }

const placeText = (vocab, pl) => {
  const t = vocab.classes.get(pl.target)?.name ?? pl.type ?? (vocab.model.objectTypes.find(o => o.id === pl.target)?.name) ?? ''
  return [`→ ${t}`, pl.mult && `[${pl.mult}]`, pl.values, pl.key && 'key'].filter(Boolean).join(' ')
}

// The sections, in SchemaBrowser's format: [{ title, items, renderRow, total? }].
export function rdfSections({ vocab, diagram, diagrams, expanded, toggle, selectedId, showOrphans, filter, onMenu = null }) {
  const st = () => useOrmStore.getState()
  const inDiag = (id) => diagram?.occurrences?.some(o => o.schemaElementId === id) ?? false
  const orphan = (id) => !diagrams.some(d => !d.mappingId && d.occurrences?.some(o => o.schemaElementId === id))
  const select = (id, kind) => {
    st().select(id, kind)
    if (kind !== 'constraint') { if (inDiag(id) || kind === 'fact') st().centerOnElement(id) }
  }
  const byName = (a, b) => a.name.localeCompare(b.name)
  const hit = (s) => !filter || filter.test(s)
  const partsOf = (c) => [
    ...c.rows.filter(Boolean).map(r => ({ factId: r.factId, name: r.name, detail: [r.type && `: ${r.type}`, r.mult && `[${r.mult}]`, r.values, r.key && 'key'].filter(Boolean).join(' ') })),
    ...c.out.map(l => ({ factId: l.factId, name: l.name, detail: [`→ ${vocab.classes.get(l.to)?.name ?? 'Resource'}`, l.multTo && `[${l.multTo}]`].filter(Boolean).join(' ') })),
  ]
  const classRow = (c) => {
    const parts = partsOf(c)
    const byPart = filter && !hit(c.name)
    const shown = byPart ? parts.filter(p => hit(p.name)) : parts
    const open = byPart || expanded.has(c.id)
    const n = st().populations?.[c.id]?.length ?? 0
    return (
      <React.Fragment key={c.id}>
        <Row icon={<ClassIcon />} label={<Highlight text={c.name} filter={filter} />}
          detail={[c.supers.length ? `⊑ ${c.supers.map(s => vocab.classes.get(s)?.name ?? s).join(', ')}` : '', n ? `${n} individual${n === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || null}
          selected={selectedId === c.id} onSelect={() => select(c.id, 'entity')}
          toggle={byPart || !parts.length ? undefined : () => toggle(c.id)} open={open}
          add={diagram ? <AddButton disabled={inDiag(c.id)} onAdd={() => st().addElementToDiagram(c.id, diagram.id)} /> : null}
          orphan={orphan(c.id)} onMenu={onMenu ? (e => onMenu(e, c.id)) : undefined} />
        {open && shown.map(p => (
          <Row key={`${c.id}/${p.factId}`} depth={1} icon={<Mark text="·" />} label={<Highlight text={p.name} filter={filter} />}
            detail={p.detail} selected={selectedId === p.factId} onSelect={() => select(p.factId, 'fact')} />
        ))}
      </React.Fragment>
    )
  }
  const propRow = (p) => (
    <Row key={p.id} icon={<Mark text={p.data ? 'D' : 'O'} />} label={<Highlight text={p.name} filter={filter} />}
      detail={p.places.map(pl => `${vocab.classes.get(pl.cls)?.name ?? 'Resource'} ${placeText(vocab, pl)}`).join('; ')}
      selected={selectedId === p.id} onSelect={() => select(p.id, 'fact')} />
  )
  const conRow = (a) => (
    <Row key={a.id} icon={<Mark text={a.c.deontic ? '!' : a.kind === 'both' ? '≡' : a.kind === 'shape' ? 'SH' : '∀'} />}
      label={<Highlight text={a.label} filter={filter} />}
      selected={selectedId === a.id} onSelect={() => select(a.id, 'constraint')} />
  )
  const classes = [...vocab.classes.values()].filter(c => !showOrphans || orphan(c.id)).sort(byName)
  const props = [...vocab.props.values()].sort(byName)
  const narrow = (items, match) => filter ? { total: items.length, items: items.filter(match) } : { items }
  const classHit = (c) => hit(c.name) || partsOf(c).some(p => hit(p.name))
  if (showOrphans) return [{ title: 'Classes', ...narrow(classes, classHit), renderRow: classRow }].filter(s => s.items.length)
  return [
    { title: 'Classes', ...narrow(classes, classHit), renderRow: classRow },
    { title: 'Object properties', ...narrow(props.filter(p => !p.data), p => hit(p.name)), renderRow: propRow },
    { title: 'Data properties', ...narrow(props.filter(p => p.data), p => hit(p.name)), renderRow: propRow },
    { title: 'Axioms', ...narrow(vocab.axioms, a => hit(a.label)), renderRow: conRow },
    { title: 'Shapes', ...narrow(vocab.shapes.filter(s => s.kind === 'shape'), a => hit(a.label)), renderRow: conRow },
  ].filter(s => s.items.length)
}

// Classes on no diagram of their schema.
export function rdfOrphanCount(vocab, diagrams) {
  return [...vocab.classes.keys()].filter(id => !diagrams.some(d => !d.mappingId && d.occurrences?.some(o => o.schemaElementId === id))).length
}
