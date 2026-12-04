// Enforcing a relational schema's constraints in a target SQL DBMS (the plan
// in the Claude doc "Enforcing constraints per SQL DBMS"; stage 1, PostgreSQL).
//
// A relational schema is DBMS-neutral: any constraint over its tables is
// fine. Which of them a DBMS enforces, and how, is decided here, per target,
// by going down a ladder of techniques for each constraint and taking the
// first one the target has:
//
//   table      the table form: NOT NULL, PRIMARY KEY, UNIQUE, FOREIGN KEY, CHECK
//   check      a constraint about one row, written as a CHECK (formulaSql.js)
//   foreignKey an assertion that is a foreign key (foreignKeyRewrite.js),
//              written as one; with a UNIQUE first when its columns are more
//              than a key
//   indexedView an assertion whose violations are a join of different tables,
//              as a SQL Server indexed view that can hold no rows (or no two
//              for one key: uniqueness over a join)
//   trigger    an assertion, as a trigger that runs its violation query
//              (PostgreSQL: a constraint trigger, deferred to the end of the
//              transaction)
//   audit      an assertion, as a commented query that returns the rows
//              breaking it (run it to check the data)
//   implied    a constraint over views or derived columns that the other
//              constraints and the views' rules imply (mapping/implied.js):
//              not enforced, written as a comment
//   none       not written: no SQL form
//
// Whether an assertion becomes a trigger or an audit query is the user's
// choice (schema.sql.assertions, default triggers), per constraint too
// (schema.sql.overrides[rmId]); deontic constraints are always audit queries.
//
// planEnforcement(state, schemaId, settings?) → { target, items, counts }
//   item: { rmId | null, label, kind, technique, status ('enforced' | 'partly'
//           | 'not'), note, choice ('trigger' | 'audit' | null: the user's
//           choice applies), entry (assertions: the export's query entry) }
//   counts: { enforced, partly, not }

import { relationalView } from './relationalView.js'
import { constraintsAsSql, entryAsSql, sqlContext } from './formulaSql.js'
import { rmObjectOfKey } from './relationalView.js'
import { impliedEntries } from '../mapping/implied.js'
import { entriesOf } from '../mapping/accounting.js'
import { isKey, relationalModel } from './relationalModel.js'
import { withDialect, quoteIdent } from './sqlNames.js'
import { oracleAssertion } from './oracleAssertions.js'
import { assertionTables } from './erdAssertions.js'
import { tableViews, storedTablesOf } from './viewSql.js'
import { asForeignKey } from './foreignKeyRewrite.js'
import { typeSql } from './ddlExport.js'

// The SQL DBMSs a schema can be written for.
export const SQL_TARGETS = [
  { id: 'postgresql', name: 'PostgreSQL', ready: true, deferredTriggers: true, assertions: false },
  { id: 'oracle', name: 'Oracle (23.26.1 or later)', ready: true, deferredTriggers: false, assertions: true },
  { id: 'sqlserver', name: 'SQL Server (2022 or later)', ready: true, deferredTriggers: false, assertions: false },
  { id: 'mysql', name: 'MySQL (8.4 or later)', ready: true, deferredTriggers: false, assertions: false },
  { id: 'sqlite', name: 'SQLite (3.35 or later)', ready: true, deferredTriggers: false, assertions: false },
]
export const targetOf = (id) => SQL_TARGETS.find(t => t.id === id && t.ready) ?? SQL_TARGETS[0]

// A schema's SQL settings (saved with the schema), with their defaults.
export function sqlSettings(schema) {
  const s = schema?.sql ?? {}
  return {
    target: targetOf(s.target).id,
    assertions: s.assertions === 'audit' ? 'audit' : 'triggers',
    overrides: s.overrides && typeof s.overrides === 'object' ? s.overrides : {},
  }
}

// SQL Server, MySQL, SQLite and Oracle (when it refuses CREATE ASSERTION and
// triggers take its place) have no deferred triggers: an assertion that asks
// for rows is checked after each statement (SQL Server, Oracle) or row, except
// while the transaction holds a row of this table (other transactions do not
// see it); deleting that row checks them all once (a trigger on it). Scripts
// that load rows (populationSql, composed scripts) do so.
export const DEFER_TABLE = 'freefbm_deferred'
const DEFERRING = new Set(['sqlserver', 'mysql', 'sqlite', 'oracle'])
// (On Oracle also a deferred CREATE ASSERTION whose fallback is triggers, as
// Oracle may refuse it when the script runs.)
export const waitsForDefer = (x) => x.entry?.mustHave && (x.technique === 'trigger' || (x.technique === 'assertion' && x.entry?.fallback === 'trigger'))
export const defersAssertions = (plan) => DEFERRING.has(plan?.target?.id) && (plan.items ?? []).some(waitsForDefer)
// The statements around a load: [after the start of the transaction, before its end].
// (name: the table as the script writes it.)
export function deferLines(state, schemaId, target, name = DEFER_TABLE) {
  if (!DEFERRING.has(target)) return null
  const schema = (state.schemas ?? []).find(x => x.id === schemaId)
  if (!defersAssertions(planEnforcement(state, schemaId, { ...sqlSettings(schema), target }))) return null
  return deferStatements(name)
}
// (The comments on lines of their own: SQL*Plus reads text after a
// statement's ; as part of it.)
export function deferStatements(name) {
  return [['-- Assertions that ask for rows are checked once, at the end.', `INSERT INTO ${name} VALUES (1);`],
    ['-- Checks them:', `DELETE FROM ${name};`]]
}

// The comment the exports write for constraints over views that need no
// enforcement (technique implied).
export function impliedComment(plan) {
  const xs = (plan?.items ?? []).filter(x => x.technique === 'implied')
  if (!xs.length) return []
  const lines = ['-- Constraints over views and derived columns that the other constraints and', '-- the views\' rules imply, so they need no enforcement:', '']
  for (const x of xs) lines.push(`-- ${x.label}${x.note ? ` (${x.note})` : ''}`, ...(x.entry?.text ? [`--   ${x.entry.text}`] : []))
  lines.push('')
  return lines
}

const TECHNIQUE = {
  table: 'table constraint', check: 'CHECK', foreignKey: 'FOREIGN KEY', assertion: 'CREATE ASSERTION', trigger: 'trigger',
  audit: 'audit query', none: 'not written', indexedView: 'indexed view', implied: 'implied (a comment)',
}
export const techniqueName = (t) => TECHNIQUE[t] ?? t

export function planEnforcement(state, schemaId, settings0 = null) {
  const settings = settings0 ?? sqlSettings((state.schemas ?? []).find(s => s.id === schemaId))
  const target = targetOf(settings.target)
  const view = relationalView(state, schemaId)
  // Other dialects read the schema again (a CHECK read from a PostgreSQL
  // script is written from its formula there) and write their own queries.
  const dialect = (fn) => (target.id === 'postgresql' ? fn() : withDialect(target.id, fn))
  const model = target.id === 'postgresql' ? view.model : dialect(() => relationalModel(state, schemaId))
  const items = []
  const item = (x) => { items.push({ rmId: null, note: null, choice: null, entry: null, ...x }); return x }

  // Assertions: constraints with no table form (and foreign keys to columns
  // that are not a key, which SQL refuses), from their formulas.
  const views = tableViews(state, model, typeSql)
  const isView = (id) => views.get(id)?.kind === 'view'
  // A foreign key into a view or a derived column is one too (SQL refuses
  // it; Rmap makes them for the members of a derived subtype).
  const storedCols = (t, cols) => !isView(t.id) && cols.every(c => !views.get(t.id)?.derivedCols?.has(c.fact.id))
  const asAssertion = (fk) => !isKey(fk.toTable, fk.to) || !storedCols(fk.fromTable, fk.from) || !storedCols(fk.toTable, fk.to)
  const badFks = model.fks.filter(asAssertion)
  const fkNote = (c) => {
    const fk = model.fks.find(x => x.constraintId === c.id)
    return fk && !isKey(fk.toTable, fk.to) ? 'its referenced columns are not a key' : 'it is about a view or a derived column'
  }
  const assertionSources = dialect(() => [
    ...constraintsAsSql(state, model).map(x => ({ ...x, prefix: 'as' })),
    ...(badFks.length ? constraintsAsSql(state, { ...model, unwritten: badFks.map(fk => state.constraints.find(c => c.id === fk.constraintId)).filter(Boolean) })
      .map(x => ({ ...x, prefix: 'fk', note: fkNote(x.c) })) : []),
  ])
  // Constraints the relational view has as a CHECK that this dialect can't
  // write as one (they are assertions here).
  const notChecks = new Set(assertionSources.filter(x => x.entries.some(e => !e.check)).map(x => x.c.id))

  // The table form, from the relational view (a view's keys are not enforced).
  const unwrittenIds = new Set(view.model.unwritten.map(c => c.id))
  const viewObjects = []
  for (const o of view.objects.values()) {
    if (!['notNull', 'primaryKey', 'unique', 'foreignKey', 'check'].includes(o.kind)) continue
    if (o.kind === 'check' && notChecks.has(o.members?.[0])) continue
    if (o.kind === 'foreignKey') {
      const fk = model.fks.find(x => `fk:${x.constraintId}` === o.rmId)
      if (fk && asAssertion(fk)) continue   // an assertion, below
    }
    // A CHECK written from a constraint with no table form is a rewrite.
    const rewritten = o.kind === 'check' && unwrittenIds.has(o.members?.[0])
    if (o.enforced) item({ rmId: o.rmId, label: o.label, kind: o.kind, technique: rewritten ? 'check' : 'table', status: 'enforced',
      note: rewritten ? 'a constraint about one row' : null })
    else viewObjects.push(o)
  }

  // Constraints over views and derived columns (Rmap's derived elements):
  // those the other constraints and the views' rules imply need no
  // enforcement (a comment); the others are assertions, written from their
  // formulas over the views.
  const facts = (state.facts ?? []).filter(f => f.schemaId === schemaId)
  const implied = impliedEntries(state, schemaId)
  const byLabel = (k) => rmObjectOfKey(view, facts, k)?.label ?? null
  const impliedNote = (imp) => {
    const by = [...new Set(imp.by.filter(k => !k.startsWith('rule:')).map(byLabel).filter(Boolean))]
    return by.length ? `implied by ${by.join(', ')} and the views' rules` : 'implied by the views\' rules'
  }
  const entryByKey = new Map(implied.size ? entriesOf(state, schemaId).map(e => [e.key, e]) : [])
  const sqlCtx = implied.size ? sqlContext(state) : null
  const viewSources = []
  const impliedItem = (x, imp) => item({ ...x, kind: 'implied', technique: 'implied', status: 'enforced', note: impliedNote(imp) })
  const grouped = new Map()
  const sourceIds = new Set(assertionSources.map(x => x.c.id))
  for (const [k] of implied) {
    if (sourceIds.has(k) || sourceIds.has(String(k).split(':')[0])) continue   // an assertion: below
    const o = rmObjectOfKey(view, facts, k)
    if (o && !viewObjects.includes(o)) continue      // an assertion or a stored table's: below or above
    // A column of a view holds one value per row when the view has one row
    // per key: that is the check (SQL keeps one value in a column).
    const m = !o && String(k).match(/^(.+):uc:(\d+)$/)
    const rowCol = m && model.columnByFact.get(m[1])
    const id = rowCol && rowCol.t === +m[2] && rowCol.table.pk?.length ? `key:${rowCol.table.id}` : o?.rmId ?? `vw:${k}`
    if (!grouped.has(id)) grouped.set(id, { o, keys: [] })
    grouped.get(id).keys.push(k)
  }
  for (const o of viewObjects) if (!grouped.has(o.rmId)) item({ rmId: o.rmId, label: o.label, kind: o.kind, technique: 'none', status: 'not', note: 'about a view or a derived column' })
  for (const [id, { o, keys }] of grouped) {
    const keyOf = id.startsWith('key:') ? model.tables.find(t => `key:${t.id}` === id) : null
    if (keyOf) {
      const label = `${keyOf.name} has one row per key (${keyOf.pk.map(c => c.name).join(', ')})`
      const open = keys.filter(k => implied.get(k)?.status !== 'implied')
      if (!open.length) { impliedItem({ rmId: id, label, entry: { text: label, label } }, { by: keys.flatMap(k => implied.get(k).by) }); continue }
      const query = dialect(() => { const cols = keyOf.pk.map(c => quoteIdent(c.name)).join(', '); return `SELECT ${cols}\nFROM ${quoteIdent(keyOf.name)}\nGROUP BY ${cols}\nHAVING COUNT(*) > 1` })
      viewSources.push({ c: { id, name: null, constraintType: 'one row per key' }, rmId: id, label, note: 'about a view',
        entries: [{ entry: { key: id, kind: 'one row per key', formula: null }, text: label, query, tables: [keyOf.id] }] })
      continue
    }
    const col = !o ? model.columnByFact.get(String(keys[0]).split(':')[0]) : null
    const what = /:uc:/.test(keys[0]) ? 'has one value per row' : /:vr/.test(keys[0]) ? 'keeps its value range' : /:mand:/.test(keys[0]) ? 'is NOT NULL' : 'constraint'
    const label = o?.label ?? (col ? `${col.table.name}.${col.name} ${what}` : keys[0])
    const open = keys.filter(k => implied.get(k)?.status !== 'implied')
    if (!open.length) {
      const text = keys.map(k => entryByKey.get(k)).filter(Boolean).map(e => dialect(() => entryAsSql(e, model, sqlCtx)).text).filter(Boolean).join('; ')
      impliedItem({ rmId: id, label, entry: { text, label } }, { by: keys.flatMap(k => implied.get(k).by) })
      continue
    }
    viewSources.push({ c: { id, name: null, constraintType: o?.kind ?? 'uniqueness' }, rmId: id, label,
      entries: dialect(() => open.map(k => entryAsSql(entryByKey.get(k), model, sqlCtx))), note: 'about a view or a derived column' })
  }
  // A semi-derived column: its stored value and its rule's must agree
  // where both are given (the view shows the stored one). This is part of
  // its one value per row, so it is implied when that is.
  const dialectViews = target.id === 'postgresql' ? views : dialect(() => tableViews(state, model, typeSql))
  for (const v of dialectViews.values()) for (const a of v.agreement ?? []) {
    const col = model.columnByFact.get(a.factId)
    if (!col || v.kind !== 'base') continue
    const k = `${a.factId}:uc:${col.t}`
    const label = `${col.table.name}.${col.name}: the stored value agrees with its rule's`
    const imp = implied.get(k)
    if (imp?.status === 'implied') { impliedItem({ rmId: `agree:${a.factId}`, label, entry: { text: label, label } }, imp); continue }
    viewSources.push({ c: { id: `agree:${a.factId}`, name: null, constraintType: 'agreement' }, rmId: `agree:${a.factId}`, label,
      note: 'a semi-derived column', entries: [{ entry: { key: k, kind: 'agreement', formula: null }, text: label, query: a.query, tables: [...new Set(a.uses)] }] })
  }

  const byRm = new Map(view.assertions.map(a => [a.rmId, a]))
  for (const { c, entries, prefix, note: why, rmId: ownRm, label: ownLabel } of [...assertionSources, ...viewSources]) {
    entries.forEach((e, i) => {
      if (e.check && !ownRm) return            // a CHECK: listed above (relational view)
      const rmId = ownRm ? `${ownRm}${entries.length > 1 ? `:${i}` : ''}` : prefix === 'fk' ? `fk:${c.id}` : `${prefix}:${c.id}${entries.length > 1 ? `:${i}` : ''}`
      const kind = e.entry?.kind ?? c.constraintType
      const label = ownLabel ?? byRm.get(rmId)?.label ?? (c.name ? `${c.name} (${kind})` : kind)
      const exportLabel = `${c.name ? `${c.name}: ` : ''}${entries[0]?.entry.kind ?? c.constraintType}${kind !== entries[0]?.entry.kind ? `, ${kind}` : ''}`
      const entry = { ...e, rmId, label: exportLabel, name: c.name || null, kind, constraintId: c.id }
      const base = { rmId, label, kind: 'assertion', entry }
      const imp = !e.deontic && !ownRm ? implied.get(e.entry?.key) ?? (entries.length === 1 ? implied.get(c.id) : null) : null
      if (imp?.status === 'implied') { impliedItem(base, imp); return }
      if (!e.query) { item({ ...base, technique: 'none', status: 'not', note: e.error ?? 'it has no SQL form' }); return }
      const fk = !e.deontic && prefix === 'as' ? asForeignKey(e.entry?.formula, model) : null
      if (fk && !isView(fk.fromTable.id) && !isView(fk.toTable.id)) {
        item({ ...base, technique: 'foreignKey', status: 'enforced', entry: { ...entry, fk },
          note: fk.existing ? `the same as FOREIGN KEY ${fk.existing.name?.name ?? ''}`.trim()
            : `${fk.fromTable.name} (${fk.from.map(x => x.name).join(', ')}) REFERENCES ${fk.toTable.name} (${fk.to.map(x => x.name).join(', ')})${fk.addUnique ? ', with a UNIQUE on the referenced columns' : ''}` })
        return
      }
      if (e.deontic) { item({ ...base, technique: 'audit', status: 'not', note: 'deontic: it ought to hold, so it is not enforced' }); return }
      const choice = settings.overrides[rmId] === 'trigger' || settings.overrides[rmId] === 'audit' ? settings.overrides[rmId] : null
      const mode = choice ?? (settings.assertions === 'audit' ? 'audit' : 'trigger')
      const read = (e.tables ?? []).filter(id => model.tables.some(t => t.id === id))
      // Triggers go on the stored tables behind what it reads (a view's
      // changes are those of the tables it reads).
      const stored = storedTablesOf(read, views)
      if (target.id === 'oracle' && choice !== 'audit') {
        // CREATE ASSERTION where nothing rules it out; the choice says what
        // replaces it when Oracle can't or won't assert it.
        const ora = dialect(() => oracleAssertion(e.query, model))
        const mustHave = (assertionTables(e.entry?.formula, model).positive ?? []).length > 0
        const fallback = mode === 'audit' || !stored.length ? 'audit' : 'trigger'
        const after = mustHave ? ` (checked after each statement, as Oracle has no deferred triggers, or once at the end of a load that defers it (a row in ${DEFER_TABLE}))` : ''
        if (ora.ok) {
          item({ ...base, technique: 'assertion', choice, entry: { ...entry, oracle: ora, mustHave, fallback },
            status: ora.likely || fallback === 'trigger' ? 'enforced' : 'partly',
            note: [mustHave ? 'checked at commit (deferred)' : null,
              ora.likely ? null : `${ora.reason}; then ${fallback === 'trigger' ? `triggers enforce it${after}` : 'it is not enforced'}`].filter(Boolean).join('; ') || null })
          return
        }
        if (fallback === 'trigger') {
          item({ ...base, technique: 'trigger', choice, entry: { ...entry, mustHave }, status: 'enforced',
            note: `${ora.reason}${after}` })
          return
        }
        item({ ...base, technique: 'audit', status: 'not', choice, viewsOnly: !stored.length, note: ora.reason })
        return
      }
      // SQL Server: an indexed view when the violations are a join of
      // different tables (declarative, so also safe under concurrency).
      const iv = target.id === 'sqlserver' && choice !== 'audit' && !why ? e.view : null
      if (iv && iv.from.every(x => !views.get(x.table.id))) {
        item({ ...base, technique: 'indexedView', choice, status: 'enforced', entry: { ...entry, view: iv },
          note: iv.kind === 'unique' ? 'an indexed view with a unique index on what may occur only once'
            : 'an indexed view of the rows breaking it, which can hold none' })
        return
      }
      if (mode === 'audit') { item({ ...base, technique: 'audit', status: 'not', choice, note: why ?? null }); return }
      if (!stored.length) { item({ ...base, technique: 'audit', status: 'not', choice, viewsOnly: true, note: 'it reads only views, so no trigger can check it' }); return }
      // Without deferred triggers, one that asks for rows is checked after
      // each statement: the rows it asks for must come in the same statement
      // or before.
      const mustHave = !target.deferredTriggers && (assertionTables(e.entry?.formula, model).positive ?? []).length > 0
      const viaViews = read.some(id => views.get(id)?.kind === 'view' || views.get(id)?.kind === 'base')
      item({ ...base, technique: 'trigger', choice, status: 'enforced', entry: { ...entry, mustHave },
        note: [why ?? null, viaViews ? `on the stored tables behind the views it reads (${stored.map(id => views.get(id)?.kind === 'base' ? views.get(id).baseName : model.tables.find(t => t.id === id)?.name).filter(Boolean).join(', ')})` : null,
          mustHave ? `checked after each ${target.id === 'sqlserver' ? 'statement' : 'row'}, as ${target.name.replace(/ \(.*/, '')} has no deferred triggers, or once at the end of a load that defers it (a row in ${DEFER_TABLE})` : null].filter(Boolean).join('; ') || null })
    })
  }

  // What the export has no SQL for at all.
  const inSchema = (x) => !schemaId || x.schemaId === schemaId
  const otById = new Map((state.objectTypes ?? []).map(o => [o.id, o]))
  const none = (label) => item({ label, kind: 'other', technique: 'none', status: 'not' })
  for (const f of model.notColumns) none(`fact type ${(f.readingParts ?? []).join(' ').trim() || f.id}, which is not a column`)
  for (const s of (state.subtypes ?? []).filter(inSchema)) none(`subtype ${otById.get(s.subId)?.name} of ${otById.get(s.superId)?.name}`)
  for (const t of model.tables) for (const col of t.columns) {
    if ((col.fact.internalFrequency ?? []).length) none(`frequency constraint on ${t.name}.${col.name}`)
    if (col.fact.roles.some(r => r.cardinalityRange?.length)) none(`cardinality range on ${t.name}.${col.name}`)
  }
  for (const o of (state.objectTypes ?? []).filter(inSchema)) if (o.cardinalityRange?.length) none(`cardinality range of ${o.name}`)

  const counts = { enforced: 0, partly: 0, not: 0 }
  for (const x of items) counts[x.status]++
  return { target, settings, items, counts }
}
