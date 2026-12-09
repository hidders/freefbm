import React from 'react'
import { useOrmStore, useOrmStoreIgnoring } from '../store/ormStore'
import { openDeleteFromSchema } from '../utils/deleteSelection'
import { scopeToSchema, activeSchemaIdOf } from '../store/storeHelpers'
import { activeRelationalFace, activeReadOnly, isRdfSchema } from '../relational/face'

const NOTICE_MS = 4000
const ORPHAN_NOTICE_MS = 8000
import { relationalCounts } from '../relational/relationalView'
import { visibleIssues } from './ValidationPanel'
import { zoomPercent } from '../utils/viewScale.js'

// ── Tier 1: Tool hints — workflow guidance while a tool is active ─────────────
const TOOL_HINTS = {
  select:             'Click to select · Drag to move · Drag canvas to rubber-band select · Shift+click to multi-select · Scroll to zoom · Space+drag or middle-click to pan',
  addEntity:          'Click canvas to place an Entity Type',
  addValue:           'Click canvas to place a Value Type',
  addFact2:           'Click canvas to place a Binary Fact Type',
  addNestedFact:      'Click canvas to place an objectified fact type',
  assignRole:         'Click a role box to set the source role · Then click an object type to complete the assignment',
  toggleMandatory:    'Click a role box to toggle its mandatory constraint on/off',
  addInternalUniqueness: 'Click a role box to start the uniqueness constraint with it',
  addInternalFrequency:  'Click a role box to start the frequency constraint with it',
  addSubtype:         'Click the subtype object type, then the supertype object type to draw a subtype link',
  connectConstraint:  'Click an external constraint to add a role sequence to it',
  'addConstraint:uniqueness':      'Click canvas to place an External Uniqueness constraint · Double-click the constraint to add a role sequence',
  'addConstraint:inclusiveOr':     'Click canvas to place an Inclusive Or constraint · Double-click the constraint to add a role sequence',
  'addConstraint:exclusion':       'Click canvas to place an Exclusion constraint · Double-click the constraint to add a role sequence',
  'addConstraint:exclusiveOr':     'Click canvas to place an Exclusive Or constraint · Double-click the constraint to add a role sequence',
  'addConstraint:equality':        'Click canvas to place an Equality constraint · Double-click the constraint to add a role sequence',
  'addConstraint:subset':          'Click canvas to place a Subset constraint · Double-click the constraint to add a role sequence',
  'addConstraint:ring':            'Click canvas to place a Ring constraint · Double-click the constraint to add a role sequence',
  'addConstraint:valueComparison': 'Click canvas to place a Value Comparison constraint · Double-click the constraint to add a role sequence',
  'addConstraint:frequency':       'Click canvas to place an External Frequency constraint · Double-click the constraint to add a role sequence',
  'addConstraint:valueRange':      'Click a role box or object type to set a value range',
  'addConstraint:cardinality':     'Click a role box or object type to set a cardinality range',
}

export default function StatusBar() {
  const store = useOrmStoreIgnoring('pan')
  const isSel = store.tool === 'select'
  // An edit of a relational schema was refused (ormStore's set).
  const [, tick] = React.useReducer(x => x + 1, 0)
  const notice = store.readOnlyNotice
  const refused = notice && Date.now() - notice.at < NOTICE_MS
  React.useEffect(() => {
    if (!refused) return
    const t = setTimeout(tick, NOTICE_MS - (Date.now() - notice.at) + 20)
    return () => clearTimeout(t)
  }, [notice, refused])
  // Elements Delete took off their last diagram (utils/deleteSelection.js).
  const orphanNotice = store.orphanNotice
  const orphaned = orphanNotice && Date.now() - orphanNotice.at < ORPHAN_NOTICE_MS
  React.useEffect(() => {
    if (!orphaned) return
    const t = setTimeout(tick, ORPHAN_NOTICE_MS - (Date.now() - orphanNotice.at) + 20)
    return () => clearTimeout(t)
  }, [orphanNotice, orphaned])

  // ── Tier 4a: subtype endpoint-pick mode ──────────────────────────────────
  if (store.linkDraft?.type === 'subtypeEndpointPick') {
    const pickSt = store.subtypes?.find(x => x.id === store.linkDraft.stId)
    const pickingSub = store.linkDraft.subOccId === null
    const targetId = pickingSub ? pickSt?.subId : pickSt?.superId
    const targetEl = store.objectTypes?.find(o => o.id === targetId) ?? store.facts?.find(f => f.id === targetId)
    const targetName = targetEl?.name ?? 'occurrence'
    const role = pickingSub ? 'subtype' : 'supertype'
    return (
      <div style={{ height: 26, display: 'flex', alignItems: 'center',
        padding: '0 14px', gap: 16,
        background: 'var(--bg-surface)', borderTop: '1px solid var(--border-soft)',
        flexShrink: 0 }}>
        <span style={{ fontSize: 11, color: 'var(--accent)', flex: 1, fontWeight: 600 }}>
          Click the {role} occurrence of <em>{targetName}</em> to connect · Esc to cancel
        </span>
        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{zoomPercent(store.zoom)}%</span>
      </div>
    )
  }

  // ── Tier 4b: constraint endpoint-pick mode ──────────────────────────────
  if (store.linkDraft?.type === 'constraintEndpointPick') {
    const pick = store.linkDraft.pendingPicks?.[0]
    const remaining = store.linkDraft.pendingPicks?.length ?? 0
    const targetName = pick?.label ?? 'element'
    const stepHint = remaining > 1 ? ` (${remaining} left)` : ''
    const isQueryAnchor = pick?.targetRef === 'query'
    const verb = isQueryAnchor ? 'anchor the query to' : 'connect the constraint to'
    return (
      <div style={{ height: 26, display: 'flex', alignItems: 'center',
        padding: '0 14px', gap: 16,
        background: 'var(--bg-surface)', borderTop: '1px solid var(--border-soft)',
        flexShrink: 0 }}>
        <span style={{ fontSize: 11, color: 'var(--accent)', flex: 1, fontWeight: 600 }}>
          Click an occurrence of <em>{targetName}</em> to {verb}{stepHint} · Esc to cancel
        </span>
        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{zoomPercent(store.zoom)}%</span>
      </div>
    )
  }

  // ── Tier 4 (highest): target-pick mode ───────────────────────────────────
  if (store.pendingTargetPick) {
    return (
      <div style={{ height: 26, display: 'flex', alignItems: 'center',
        padding: '0 14px', gap: 16,
        background: 'var(--bg-surface)', borderTop: '1px solid var(--border-soft)',
        flexShrink: 0 }}>
        <span style={{ fontSize: 11, color: 'var(--accent)', flex: 1, fontWeight: 600 }}>
          Click an object type or nested object type to set it as the target · Esc to cancel
        </span>
        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{zoomPercent(store.zoom)}%</span>
      </div>
    )
  }

  // ── Tier 3 (highest): construction-in-progress hints ─────────────────────
  const constructionHint = store.uniquenessConstruction
    ? 'Click role boxes to add or remove them · Click the bar or press Enter when done · Esc to cancel'
    : store.frequencyConstruction?.stage === 2
      ? 'Click role boxes to add or remove them · Set the range in the Inspector · Click the constraint or press Enter when done · Esc to cancel'
      : store.frequencyConstruction?.stage === 3
        ? 'Set the frequency range in the popup · Press Enter to commit · Esc to cancel'
        : store.sequenceConstruction
          ? 'Click role boxes or subtype links to add them · Click the constraint or press Enter when done · Esc to cancel'
          : null

  // ── Tier 2: selection hints — affordances for the selected element ────────
  const factHint = isSel && store.selectedKind === 'fact'
    ? 'Click inside a role to select it · Double-click inside a role to start a connector · Click a uniqueness bar to select it · Right-click for more options'
    : null

  const otHint = isSel && (store.selectedKind === 'entity' || store.selectedKind === 'value')
    ? 'Double-click to rename · Right-click for more options'
    : null

  const roleHint = isSel && store.selectedRole
    ? 'Double-click to start a connector · Click inside role again to deselect · Click role border to select fact · Right-click for options'
    : null

  const subtypeHint = isSel && store.selectedKind === 'subtype'
    ? 'Right-click for options'
    : null

  const constraintHint = isSel && store.selectedKind === 'constraint'
    ? 'Double-click to add a role sequence · Right-click for more options'
    : null

  const uniquenessHint = isSel && store.selectedUniqueness
    ? 'Double-click to edit role selection · Click the bar or press Enter to commit · Right-click for options'
    : null

  const internalFrequencyHint = isSel && store.selectedInternalFrequency
    ? 'Double-click to edit role selection · Click the constraint or press Enter to commit · Right-click for options'
    : null

  const selectionHint = uniquenessHint || internalFrequencyHint || factHint || otHint
    || roleHint || subtypeHint || constraintHint

  // ── Tier 1: tool hint ─────────────────────────────────────────────────────
  const toolHint = TOOL_HINTS[store.tool]
    || (store.tool.startsWith('addConstraint:')
        ? `Click canvas to place a ${store.tool.split(':')[1]} external constraint`
        : '')

  const relFace = activeRelationalFace(store)
  const readOnly = activeReadOnly(store)
  if (orphaned && !refused) {
    return (
      <div style={{ height: 26, display: 'flex', alignItems: 'center',
        padding: '0 14px', gap: 16,
        background: 'var(--bg-surface)', borderTop: '1px solid var(--border-soft)',
        flexShrink: 0 }}>
        <span style={{ fontSize: 11, color: 'var(--ink-2)', flex: 1 }}>
          {orphanNotice.text} · it stays in the schema ·{' '}
          <span role="button" style={{ color: 'var(--danger)', textDecoration: 'underline', cursor: 'pointer' }}
            onClick={() => { useOrmStore.setState({ orphanNotice: null }); openDeleteFromSchema(orphanNotice.ids) }}>
            Delete from schema…
          </span>
        </span>
        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{zoomPercent(store.zoom)}%</span>
      </div>
    )
  }
  if (refused) {
    return (
      <div style={{ height: 26, display: 'flex', alignItems: 'center',
        padding: '0 14px', gap: 16,
        background: 'var(--bg-surface)', borderTop: '1px solid var(--border-soft)',
        flexShrink: 0 }}>
        <span style={{ fontSize: 11, color: 'var(--danger)', flex: 1, fontWeight: 600 }}>
          {notice.reason === 'locked'
            ? `The mapping ${notice.mapping} locks this schema to constraints only · add constraints, or unlock it in the Mappings tab`
            : isRdfSchema(store, activeSchemaIdOf(store))
              ? 'An RDF schema is read-only · it is the ontology or shapes graph it was imported from'
              : 'A relational schema is read-only · Transform… changes it, as a new version with a mapping from this one'}
        </span>
        <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{zoomPercent(store.zoom)}%</span>
      </div>
    )
  }
  const hint = relFace
    ? 'Click a table, column or foreign key to inspect it · Drag a table to move it · Drag the canvas or Shift+click to select several · Transform… changes the schema'
    : readOnly && isRdfSchema(store, activeSchemaIdOf(store))
      ? 'An RDF schema, read-only · Drag to move · Its constraints are the axioms and shapes of its files'
    : readOnly
      ? 'The ORM2 schema that stores these tables, read-only · Drag to move · Adding or removing any part of a table adds or removes the whole table'
      : constructionHint || selectionHint || toolHint

  return (
    <div style={{ height: 26, display: 'flex', alignItems: 'center',
      padding: '0 14px', gap: 16,
      background: 'var(--bg-surface)', borderTop: '1px solid var(--border-soft)',
      flexShrink: 0 }}>
      <span style={{ fontSize: 11, color: 'var(--ink-muted)', flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={hint}>{hint}</span>
      <ProblemsLink store={store} />
      <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
        {zoomPercent(store.zoom)}%
      </span>
      {store.isDirty && (
        <span style={{ fontSize: 11, color: 'var(--danger)' }}>● unsaved</span>
      )}
      <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
        {(() => {
          if (relFace) {
            const c = relationalCounts(useOrmStore.getState(), activeSchemaIdOf(store))
            return `${c.tables} tables · ${c.columns} columns · ${c.constraints} constraints`
          }
          const sc = scopeToSchema(store); return `${sc.objectTypes.length} types · ${sc.facts.length} facts · ${sc.constraints.length} constraints`
        })()}
      </span>
    </div>
  )
}

// "⚠ n problems": opens the Problems tab of the sidebar (Sidebar.jsx).
function ProblemsLink({ store }) {
  const { errors } = visibleIssues(store)
  if (!errors.length) return null
  const hasError = errors.some(e => e.severity === 'error')
  return (
    <span role="button" title="Show the problems in the sidebar"
      onClick={() => useOrmStore.getState().showSidebarTab('problems', { toggle: false })}
      style={{ fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap',
        color: hasError ? 'var(--danger)' : '#d97706' }}>
      ⚠ {errors.length} problem{errors.length !== 1 ? 's' : ''}
    </span>
  )
}
