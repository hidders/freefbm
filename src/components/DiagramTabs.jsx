import React, { useState, useRef, useEffect, useMemo } from 'react'
import { classSchemasOfDiagram } from '../relational/face'
import { useOrmStore, useOrmStoreIgnoring } from '../store/ormStore'
import { activeSchemaIdOf, mappingOfDiagram, isViewMapping } from '../store/storeHelpers'
import { NewSchemaMenu } from './SchemaStrip'
import { isErdDiagram } from './ErdView'
import { isClassDiagram, rdfViewOf } from '../rdf/classLayout'
import { relationalView } from '../relational/relationalView'
import { layoutOrmDiagram } from '../layout/ormLayout'
import { layoutMappingDiagram } from '../layout/mappingLayout'
import { diagramCoverage } from '../utils/neighbourhood.js'
import StartingPoints from './StartingPoints'
import { createPortal } from 'react-dom'
import { diagramNamespaceMarks } from '../utils/namespaces.js'

export default function DiagramTabs() {
  const store = useOrmStoreIgnoring('pan', 'zoom')
  // Only the active schema's diagrams are shown; indices below are into this
  // list and are mapped back to store.diagrams for reordering.
  const allDiagrams     = store.diagrams ?? []
  // A mapping diagram's tabs are its mapping's diagrams instead.
  const activeSchemaId  = activeSchemaIdOf(store)
  const activeDiagramId = store.activeDiagramId
  const activeDiagram   = allDiagrams.find(d => d.id === activeDiagramId)
  const mapping         = mappingOfDiagram(store, activeDiagram)
  const isView          = isViewMapping(store, mapping)
  const diagrams        = mapping
    ? allDiagrams.filter(d => d.mappingId === mapping.id)
    : allDiagrams.filter(d => (!activeSchemaId || d.schemaId === activeSchemaId) && !d.mappingId)
  const singleSchema    = (store.schemas?.length ?? 1) <= 1 && !(store.mappings?.length) && !(store.views?.length)
  const isRelational    = !mapping && store.schemas?.find(x => x.id === activeDiagram?.schemaId)?.profile === 'relational'
  const isRdf           = !mapping && store.schemas?.find(x => x.id === activeDiagram?.schemaId)?.profile === 'rdf'
  const classes         = isClassDiagram(store, activeDiagram)
  const schemaName      = (id) => store.schemas?.find(x => x.id === id)?.name ?? '?'

  const [editingId, setEditingId] = useState(null)
  const [draft,     setDraft]     = useState('')
  const inputRef     = useRef(null)
  const containerRef = useRef(null)

  // dragRef: { fromIndex, startX, startY, dragging, currentDrop, tabWidth }
  const dragRef = useRef(null)
  const [dragIndex,   setDragIndex]   = useState(null)
  const [dropIndex,   setDropIndex]   = useState(null)
  const [dragOffsetX, setDragOffsetX] = useState(0)
  const [dragWidth,   setDragWidth]   = useState(0)

  const isDragging = dragIndex !== null

  useEffect(() => {
    if (editingId && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [editingId])

  // Keep the active tab in view in the scrolling tab list (a new diagram's tab is added at the end).
  const activeIndex = diagrams.findIndex(d => d.id === activeDiagramId)
  useEffect(() => {
    const list = containerRef.current?.querySelector('.diagram-tab-list')
    const tab = list?.querySelector(`[data-tab-idx="${activeIndex}"]`)
    if (!tab) return
    const l = list.getBoundingClientRect(), t = tab.getBoundingClientRect()
    if (t.left < l.left) list.scrollLeft -= l.left - t.left + 8
    else if (t.right > l.right) list.scrollLeft += t.right - l.right + 8
  }, [activeIndex, diagrams.length])

  useEffect(() => {
    if (!editingId) return
    const onDown = (e) => {
      if (!inputRef.current?.contains(e.target)) commitRename()
    }
    window.addEventListener('mousedown', onDown, true)
    return () => window.removeEventListener('mousedown', onDown, true)
  }, [editingId])

  const commitRename = () => {
    if (editingId && draft.trim()) store.renameDiagram(editingId, draft.trim())
    setEditingId(null)
  }

  const startRename = (d) => {
    setDraft(d.name)
    setEditingId(d.id)
  }

  const handleDelete = (e, id) => {
    e.stopPropagation()
    if (diagrams.length <= 1 && !mapping) return
    store.deleteDiagram(id)
  }

  const handleTabMouseDown = (e, tabIndex) => {
    if (e.button !== 0) return
    if (editingId === diagrams[tabIndex]?.id) return
    e.preventDefault()

    dragRef.current = { fromIndex: tabIndex, startX: e.clientX, startY: e.clientY,
                        dragging: false, currentDrop: tabIndex, tabWidth: 0 }

    const computeDrop = (clientX) => {
      if (!containerRef.current) return tabIndex
      const tabs = containerRef.current.querySelectorAll('[data-tab-idx]')
      for (const tab of tabs) {
        const idx = parseInt(tab.dataset.tabIdx)
        if (idx === dragRef.current?.fromIndex) continue  // skip dragged tab
        const rect = tab.getBoundingClientRect()
        if (clientX < rect.left + rect.width / 2) return idx
      }
      return diagrams.length
    }

    const onMove = (me) => {
      const dr = dragRef.current
      if (!dr) return
      if (!dr.dragging) {
        if (Math.hypot(me.clientX - dr.startX, me.clientY - dr.startY) < 5) return
        // Measure the tab width once at drag start
        const tabEl = containerRef.current?.querySelector(`[data-tab-idx="${tabIndex}"]`)
        dr.tabWidth = tabEl ? tabEl.getBoundingClientRect().width + 2 : 80  // +2 for gap
        dr.dragging = true
        setDragIndex(tabIndex)
        setDragWidth(dr.tabWidth)
        setDropIndex(tabIndex)
        setDragOffsetX(0)
      }
      const offsetX = me.clientX - dr.startX
      setDragOffsetX(offsetX)
      const drop = computeDrop(me.clientX)
      dr.currentDrop = drop
      setDropIndex(drop)
    }

    const onUp = () => {
      const dr = dragRef.current
      dragRef.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup',   onUp)
      if (!dr) return
      if (dr.dragging) {
        const from = dr.fromIndex, to = dr.currentDrop
        if (to !== from && to !== from + 1) {
          const gFrom = allDiagrams.indexOf(diagrams[from])
          const gTo = to < diagrams.length ? allDiagrams.indexOf(diagrams[to]) : allDiagrams.indexOf(diagrams[diagrams.length - 1]) + 1
          store.reorderDiagram(gFrom, gTo)
        }
        setDragIndex(null)
        setDropIndex(null)
        setDragOffsetX(0)
        setDragWidth(0)
      }
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup',   onUp)
  }

  // Compute per-tab horizontal shift during drag
  const tabShift = (i) => {
    if (!isDragging || i === dragIndex) return 0
    if (i < dragIndex && dropIndex <= i) return  dragWidth
    if (i > dragIndex && dropIndex >  i) return -dragWidth
    return 0
  }

  if (!diagrams.length) return null

  return (
    <div
      id="diagram-tabs"
      ref={containerRef}
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        background: 'var(--bg-raised)',
        borderBottom: '1px solid var(--border)',
        flexShrink: 0,
      }}
    >
      {/* Only the tabs scroll sideways; the controls on the right stay put. */}
      <div
        className="diagram-tab-list"
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          paddingLeft: 8,
          paddingTop: 5,
          gap: 2,
          flex: '1 1 auto',
          minWidth: 0,
          overflowX: 'auto',
          overflowY: 'hidden',
          alignSelf: 'stretch',
        }}
      >
      {diagrams.map((d, i) => {
        const isActive  = d.id === activeDiagramId
        const isEditing = editingId === d.id
        const isBeingDragged = isDragging && dragIndex === i
        const shift = tabShift(i)

        return (
          <div
            key={d.id}
            data-tab-idx={i}
            onClick={() => { if (!isEditing && !isDragging) store.setActiveDiagram(d.id) }}
            onDoubleClick={() => { if (!isDragging) startRename(d) }}
            onMouseDown={(e) => handleTabMouseDown(e, i)}
            style={{
              display: 'flex', alignItems: 'center', gap: 4,
              paddingLeft: 10,
              paddingRight: (diagrams.length > 1 || mapping) ? 28 : 10,
              height: isActive ? 28 : 25,
              marginBottom: isActive ? -1 : 0,
              border: '1px solid var(--border)',
              borderBottom: isActive ? '1px solid var(--bg-canvas)' : '1px solid var(--border)',
              borderRadius: '5px 5px 0 0',
              background: isActive ? 'var(--bg-canvas)' : 'var(--bg-surface)',
              cursor: isBeingDragged ? 'grabbing' : isDragging ? 'default' : 'pointer',
              color: isActive ? 'var(--ink-1)' : 'var(--ink-muted)',
              fontSize: 12,
              fontFamily: 'var(--font-ui)',
              whiteSpace: 'nowrap',
              userSelect: 'none',
              minWidth: 60,
              boxSizing: 'border-box',
              flexShrink: 0,
              fontWeight: isActive ? 500 : 400,
              position: 'relative',
              zIndex: isBeingDragged ? 10 : 1,
              opacity: isBeingDragged ? 0.85 : 1,
              transform: isBeingDragged
                ? `translateX(${dragOffsetX}px)`
                : shift ? `translateX(${shift}px)` : 'none',
              transition: isBeingDragged ? 'none' : 'transform 0.15s ease',
              boxShadow: isBeingDragged ? 'var(--shadow-md)' : 'none',
            }}
          >
            {isEditing ? (
              <input
                ref={inputRef}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={e => {
                  e.stopPropagation()
                  if (e.key === 'Enter') { e.preventDefault(); commitRename() }
                  if (e.key === 'Escape') { e.stopPropagation(); setEditingId(null) }
                }}
                onMouseDown={e => e.stopPropagation()}
                style={{
                  border: 'none', outline: 'none',
                  background: 'transparent',
                  color: 'var(--ink-1)',
                  fontSize: 12,
                  fontFamily: 'var(--font-ui)',
                  width: Math.max(60, draft.length * 8),
                }}
              />
            ) : (
              <span>{d.name}</span>
            )}

            {(diagrams.length > 1 || mapping) && (
              <span
                title={mapping && diagrams.length === 1 ? 'Remove this mapping diagram (the mapping and its rules stay)' : 'Remove diagram'}
                onClick={e => handleDelete(e, d.id)}
                style={{
                  position: 'absolute', right: 6,
                  top: '50%', transform: 'translateY(-50%)',
                  width: 15, height: 15,
                  borderRadius: '50%',
                  border: '1.5px solid #e0b0a8',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: 'var(--danger)',
                  fontSize: 9, fontWeight: 700, lineHeight: 1,
                  cursor: 'pointer', userSelect: 'none', flexShrink: 0,
                  boxSizing: 'border-box',
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.background = 'var(--danger)'
                  e.currentTarget.style.borderColor = 'var(--danger)'
                  e.currentTarget.style.color = '#fff'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.background = 'transparent'
                  e.currentTarget.style.borderColor = '#e0b0a8'
                  e.currentTarget.style.color = 'var(--danger)'
                }}
              >
                ✕
              </span>
            )}
          </div>
        )
      })}

      {/* Add new diagram */}
      <div
        onClick={() => {
          const used = new Set(
            diagrams.map(d => d.name.match(/^Diagram (\d+)$/)?.[1]).filter(Boolean).map(Number)
          )
          let n = 1
          while (used.has(n)) n++
          store.addDiagram(`Diagram ${n}`)
        }}
        title="Add diagram"
        style={{
          display: 'flex', alignItems: 'center',
          padding: '0 10px',
          height: 25,
          cursor: 'pointer',
          color: 'var(--ink-muted)',
          fontSize: 16, lineHeight: 1,
          userSelect: 'none',
          borderRadius: '5px 5px 0 0',
        }}
        onMouseEnter={e => { e.currentTarget.style.color = 'var(--ink-1)' }}
        onMouseLeave={e => { e.currentTarget.style.color = 'var(--ink-muted)' }}
      >
        +
      </div>
      </div>

      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, alignSelf: 'center', paddingLeft: 8, paddingRight: 8, flexShrink: 0 }}>
        {/* A mapping diagram names its mapping and can fetch its rules' elements. */}
        {mapping && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--ink-3)', whiteSpace: 'nowrap', marginRight: 8 }}>
            <span title="This diagram draws a mapping: elements of both schemas, and each rule as a node linked to the elements its patterns name">
              {isView ? 'View' : 'Mapping'} <b style={{ color: 'var(--ink-1)', fontWeight: 600 }}>{mapping.name}</b>:{' '}
              <span style={{ color: 'var(--map-source)', fontWeight: 600 }}>{schemaName(mapping.sourceSchemaId)}</span>
              {isView ? ' ⇒ ' : ' ⟺ '}
              <span style={{ color: 'var(--map-target)', fontWeight: 600 }}>{schemaName(mapping.targetSchemaId)}</span>
            </span>
            <button title="Add the elements the rules name that this diagram doesn't show yet"
              className="ui-btn mapping-add-elements"
              onClick={() => useOrmStore.getState().addMappingRuleElements(activeDiagram.id)}
            >Add rule elements</button>
            <button title="Lay the diagram out afresh: source side left, the rules in a column in the middle level with their elements, target side right"
              className="ui-btn mapping-auto-layout"
              onClick={() => {
                const s = useOrmStore.getState()
                const res = layoutMappingDiagram(s, activeDiagram.id)
                if (res) s.applyDiagramLayout(activeDiagram.id, res)
              }}
            >Auto layout</button>
          </div>
        )}
        {/* Growing mode: "+n" badges where neighbours are not shown, and how much of the schema is on a diagram. */}
        {activeDiagram && !mapping && !classes && <GrowSwitch diagram={activeDiagram} />}
        {/* Namespace tabs or fills and their legend (NamespaceLayer.jsx). */}
        {activeDiagram && !isErdDiagram(store, activeDiagram) && !classes && (store.namespaces?.length ?? 0) > 1 && <NamespacesSwitch diagram={activeDiagram} />}
        {/* An RDF schema's class diagram: Both | Ontology | Shapes, and a fresh layout. */}
        {activeDiagram && (classes || (mapping && classSchemasOfDiagram(store, activeDiagram).length > 0)) && <RdfViewSwitch diagram={activeDiagram} />}
        {activeDiagram && classes && (
          <button title="Lay the classes out afresh (forgets the positions of moved boxes and nodes)" className="ui-btn"
            onClick={() => useOrmStore.getState().resetErdPositions(activeDiagram.id)}
          >Auto layout</button>
        )}
        {/* A relational schema shows tables (an ERD), or in Advanced mode its logical (ORM2) view. */}
        {activeDiagram && isRelational && isErdDiagram(store, activeDiagram) && (
          <button title="Lay the tables out afresh (forgets the positions of moved tables)" className="ui-btn"
            onClick={() => useOrmStore.getState().resetErdPositions(activeDiagram.id)}
          >Auto layout</button>
        )}
        {activeDiagram && isRelational && isErdDiagram(store, activeDiagram) && <ErdLinesSwitch diagram={activeDiagram} />}
        {activeDiagram && isRelational && isErdDiagram(store, activeDiagram) && <ErdAssertionsSwitch diagram={activeDiagram} />}
        {/* An ORM2 diagram (not a mapping diagram): lay out everything afresh. */}
        {activeDiagram && !mapping && !isErdDiagram(store, activeDiagram) && !classes && (activeDiagram.occurrences?.length ?? 0) > 0 && (
          <button title="Lay the whole diagram out afresh: moves every element, collapses reference modes, and draws each attribute's value type next to its entity type"
            className="ui-btn orm-auto-layout"
            onClick={() => {
              const s = useOrmStore.getState()
              const result = layoutOrmDiagram(s, activeDiagram.id)
              if (result) s.applyDiagramLayout(activeDiagram.id, result)
            }}
          >Auto layout</button>
        )}
        {activeDiagram && (isRelational || isRdf) && store.advancedMode && <FaceSwitch schemaId={activeDiagram.schemaId} logical={!!store.logicalViews?.[activeDiagram.schemaId]} rdf={isRdf} />}
        {/* With one schema the schema strip is hidden; a new schema starts here. */}
        {singleSchema && <NewSchemaMenu variant="tab" />}
      </div>
    </div>
  )
}


function GrowSwitch({ diagram }) {
  const on = useOrmStore(s => !!s.growMode)
  const objectTypes = useOrmStore(s => s.objectTypes)
  const facts = useOrmStore(s => s.facts)
  const diagrams = useOrmStore(s => s.diagrams)
  const schemas = useOrmStore(s => s.schemas)
  const coverage = useMemo(() => on ? diagramCoverage({ objectTypes, facts, diagrams, schemas }, diagram.schemaId) : null,
    [on, objectTypes, facts, diagrams, schemas, diagram.schemaId])
  return (
    <div className="grow-switch" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, whiteSpace: 'nowrap', userSelect: 'none' }}>
      {on && <StartingPoints diagram={diagram} />}
      {coverage && (
        <span title={`${coverage.kind} of this schema that some diagram shows`} style={{ color: 'var(--ink-3)' }}>
          {coverage.shown} of {coverage.total} {coverage.kind} on a diagram
        </span>
      )}
      <button className="ui-btn" aria-pressed={on}
        title={on ? 'Stop showing +n at elements with neighbours not on this diagram'
          : 'Show +n at each element with neighbours not on this diagram (click one to add them)'}
        onClick={() => useOrmStore.getState().setGrowMode(!on)}
      >Grow</button>
    </div>
  )
}

// Diagonal | Right-angled switch for the foreign key lines of an ERD.
function ErdLinesSwitch({ diagram }) {
  const current = diagram.erdLines === 'orthogonal' ? 'orthogonal' : 'direct'
  const opts = [
    ['direct', 'Diagonal', 'Draw foreign keys as straight lines that bend at table corners, from the row of their column'],
    ['orthogonal', 'Right-angled', 'Draw foreign keys as lines of horizontal and vertical stretches'],
  ]
  return (
    <div style={{ display: 'flex', border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden', height: 22, boxSizing: 'border-box', flexShrink: 0, background: 'var(--bg-raised)' }}>
      {opts.map(([id, label, title]) => (
        <div key={id} title={title}
          onClick={() => { if (id !== current) useOrmStore.getState().setErdLines(diagram.id, id) }}
          style={{
            padding: '0 9px', display: 'flex', alignItems: 'center', fontSize: 11, cursor: 'pointer', userSelect: 'none',
            fontWeight: id === current ? 600 : 400,
            background: id === current ? 'var(--ink-3)' : 'transparent',
            color: id === current ? '#fff' : 'var(--ink-3)',
          }}>{label}</div>
      ))}
    </div>
  )
}

// Assertions switch of an ERD: draws the schema's assertions as constraint
// nodes linked to their tables (ErdAssertions.jsx). Shown when it has any.
function ErdAssertionsSwitch({ diagram }) {
  useOrmStore(s => s.constraints)
  useOrmStore(s => s.facts)
  const n = relationalView(useOrmStore.getState(), diagram.schemaId).assertions.length
  if (!n) return null
  const on = !!diagram.erdAssertions
  return (
    <button className="ui-btn" aria-pressed={on}
      title={on ? 'Stop drawing the assertions' : `Draw the schema's ${n} assertion${n === 1 ? '' : 's'} as constraint nodes linked to the tables they read`}
      onClick={() => useOrmStore.getState().setErdAssertions(diagram.id, !on)}
    >Assertions {n}</button>
  )
}

// Both | Ontology | Shapes switch of an RDF class diagram (classLayout.js):
// which sources it shows. Boxes keep Both's places; what a view lacks is faint.
function RdfViewSwitch({ diagram }) {
  const current = useOrmStore(s => rdfViewOf(s, diagram))
  const opts = [
    ['both', 'Both', 'Show what the ontology and the shapes say (what only the shapes say in green)'],
    ['ontology', 'Ontology', 'Show what the ontology says (OWL and RDFS axioms)'],
    ['shapes', 'Shapes', 'Show what the SHACL shapes say'],
  ]
  return (
    <div style={{ display: 'flex', border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden', height: 22, boxSizing: 'border-box', flexShrink: 0, background: 'var(--bg-raised)' }}>
      {opts.map(([id, label, title]) => (
        <div key={id} title={title}
          onClick={() => { if (id !== current) useOrmStore.getState().setRdfView(diagram.id, id) }}
          style={{
            padding: '0 9px', display: 'flex', alignItems: 'center', fontSize: 11, cursor: 'pointer', userSelect: 'none',
            fontWeight: id === current ? 600 : 400,
            background: id === current ? 'var(--col-schema-rdf)' : 'transparent',
            color: id === current ? '#fff' : 'var(--ink-3)',
          }}>{label}</div>
      ))}
    </div>
  )
}

// Tables | Logical switch for a relational schema (Advanced mode): its
// relational face, or its logical view, the ORM2 schema that stores it, in
// the diagrams, the schema browser, the Inspector and the tool panel.
function FaceSwitch({ schemaId, logical, rdf }) {
  const current = logical ? 'logical' : 'tables'
  const opts = rdf ? [
    ['tables', 'Classes', 'Show this RDF schema as a class diagram: classes with their properties, axioms and shapes as constraint nodes'],
    ['logical', 'Logical', 'Show the ORM2 schema that stores this RDF schema (encoding G: Resource, its subtypes, binary fact types and formula constraints)'],
  ] : [
    ['tables', 'Tables', "Show this schema as tables, keys and constraints (diagrams as crow's foot ERDs)"],
    ['logical', 'Logical', 'Show the ORM2 schema that stores this relational schema (its logical view)'],
  ]
  return (
    <div style={{ display: 'flex', border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden', height: 22, boxSizing: 'border-box', flexShrink: 0, background: 'var(--bg-raised)' }}>
      {opts.map(([id, label, title]) => (
        <div key={id} title={title}
          onClick={() => { if (id !== current) useOrmStore.getState().setSchemaLogicalView(schemaId, id === 'logical') }}
          style={{
            padding: '0 9px', display: 'flex', alignItems: 'center', fontSize: 11, cursor: 'pointer', userSelect: 'none',
            fontWeight: id === current ? 600 : 400,
            background: id === current ? (rdf ? 'var(--col-schema-rdf)' : 'var(--col-schema-relational)') : 'transparent',
            color: id === current ? '#fff' : 'var(--ink-3)',
          }}>{label}</div>
      ))}
    </div>
  )
}


// Namespaces switch: marks each shape's namespace with a tab on its corner or
// a pale fill (docs/logic/namespaces.tex, Section sec:colour), with a legend.
// Shown when the file has two or more namespaces.
function NamespacesSwitch({ diagram }) {
  const [open, setOpen] = useState(null)
  const ref = useRef(null)
  const objectTypes = useOrmStore(s => s.objectTypes)
  const facts = useOrmStore(s => s.facts)
  const namespaces = useOrmStore(s => s.namespaces)
  const schemas = useOrmStore(s => s.schemas)
  const marks = useMemo(() => {
    const ids = new Set((diagram.occurrences ?? []).map(o => o.schemaElementId))
    const els = [...objectTypes, ...facts].filter(e => ids.has(e.id))
    return diagramNamespaceMarks({ namespaces, schemas }, diagram, els)
  }, [objectTypes, facts, namespaces, schemas, diagram])
  useEffect(() => {
    if (!open) return
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(null) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(null) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [open])
  const on = marks.style !== 'off'
  const setC = (patch) => useOrmStore.getState().setNamespaceColours(diagram.id, { style: marks.style, markDefault: marks.markDefault, ...patch })
  const item = (label, checked, onClick, title) => (
    <div role="menuitemcheckbox" aria-checked={checked} title={title} className="namespaces-menu-item"
      onClick={() => { onClick(); setOpen(null) }}
      style={{ display: 'flex', gap: 8, padding: '4px 12px', cursor: 'pointer', whiteSpace: 'nowrap' }}
      onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-raised)' }}
      onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}>
      <span style={{ width: 12, flex: 'none' }}>{checked ? '✓' : ''}</span>{label}
    </div>
  )
  return (
    <div className="namespaces-switch" style={{ display: 'flex', alignItems: 'center', fontSize: 11, userSelect: 'none' }}>
      <button className="ui-btn" aria-pressed={on}
        title={on ? 'Stop marking namespaces on this diagram' : 'Mark the namespace of each shape on this diagram, with a legend'}
        onClick={() => setC({ style: on ? 'off' : 'tab' })}
        style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
      >Namespaces</button>
      <button className="ui-btn namespaces-style" aria-haspopup="menu" aria-expanded={!!open} title="How namespaces are marked"
        onMouseDown={e => e.stopPropagation()}
        onClick={e => { const r = e.currentTarget.getBoundingClientRect(); setOpen(open ? null : { x: r.right, y: r.bottom + 4 }) }}
        style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderLeft: 'none', padding: '0 5px' }}
      ><span className="ui-caret">▾</span></button>
      {open && createPortal(
        <div ref={ref} role="menu" className="namespaces-menu" style={{ position: 'fixed', left: Math.max(8, open.x - 280), top: open.y, width: 280, zIndex: 1000,
          background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 6, boxShadow: '0 6px 24px rgba(0,0,0,0.18)', padding: '4px 0', fontSize: 12, color: 'var(--ink-1)' }}>
          {item('Tab on each shape', marks.style === 'tab', () => setC({ style: 'tab' }), 'A small tab in the namespace colour on the corner of each shape')}
          {item('Fill', marks.style === 'fill', () => setC({ style: 'fill' }), 'A pale fill in the namespace colour (a group fill wins; such shapes get a tab)')}
          {item('Off', marks.style === 'off', () => setC({ style: 'off' }), 'No marks; a name the diagram shows in two namespaces still gets a prefix tab')}
          <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0' }}/>
          {item("Mark the schema's own namespace too", marks.markDefault, () => setC({ markDefault: !marks.markDefault }),
            "Also mark the elements in this schema's default namespace")}
          <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0' }}/>
          {item('Namespaces…', false, () => useOrmStore.getState().openNamespacesDialog(schemas.find(s => s.id === diagram.schemaId)?.namespaceId), 'Edit prefixes, labels and colours')}
        </div>, document.body)}
    </div>
  )
}
