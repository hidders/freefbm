// The population of a relational schema as a SQL data script (data exchange
// plan, step 3): INSERT statements or COPY blocks, one per stored table,
// parents before children (by foreign key), so the script loads into a
// database made from the schema's DDL (ddlExport.js). Views and fully
// derived columns are not written; a table with derived columns is stored as
// <name>_base, as in the DDL. Generated columns (serial, identity) get their
// values written and their sequences moved past the largest one.

import { relationalModel, isKey } from './relationalModel.js'
import { tableShape, tableRecords } from './records.js'
import { tableViews, storedTablesOf } from './viewSql.js'
import { typeSql } from './ddlExport.js'
import { sqlServerType } from './mssqlDdl.js'
import { mysqlType } from './mysqlDdl.js'
import { sqliteType } from './sqliteDdl.js'
import { oracleType } from './oracleDdl.js'
import { relationalView } from './relationalView.js'
import { assertionTables } from './erdAssertions.js'
import { deferLines } from './enforcement.js'
import { quoteIdent as q, withDialect, sqlDialect } from './sqlNames.js'
import { valueKindName } from '../utils/datatypeValues.js'

const NUMERIC = new Set(['integer', 'decimal', 'float'])

// Tables in an order where every table comes after the tables its foreign
// keys refer to (a cycle is broken where it is met; such scripts need
// deferred constraints, which the result's notes say). With views
// (tableViews), a foreign key from or to a view or a derived column is left
// out: it is no SQL foreign key, and the rows it names are not inserted.
// after: Map(table id → [table ids]) of tables to write first if they can
// (an assertion's rows asked for before the rows it constrains, for DBMSs
// that check assertions before the end of the transaction); no cycle.
export function fkOrder(tables, views = null, after = null) {
  const stored = (t, cols) => views?.get(t.id)?.kind !== 'view' && cols.every(c => !views?.get(t.id)?.derivedCols?.has(c.fact.id))
  const out = [], state = new Map()
  let cyclic = false
  const visit = (t) => {
    if (state.get(t) === 2) return
    if (state.get(t) === 1) { cyclic = true; return }
    state.set(t, 1)
    // (A subset into columns that are no key is an assertion, checked at
    // the end of the transaction, not a foreign key.)
    for (const fk of t.fks) if (fk.toTable !== t && isKey(fk.toTable, fk.to) && stored(t, fk.from) && stored(fk.toTable, fk.to)) visit(fk.toTable)
    for (const id of after?.get(t.id) ?? []) {
      const u = tables.find(x => x.id === id)
      if (u && u !== t && !state.has(u)) visit(u)
    }
    state.set(t, 2)
    out.push(t)
  }
  for (const t of tables) visit(t)
  return { order: out, cyclic }
}

const literal = (v, col) => {
  if (v == null) return 'NULL'
  const s = String(v)
  if (col.kind === 'boolean') return (b => (sqlDialect() === 'sqlserver' ? (b ? '1' : '0') : String(b)))(/^(true|1|t|yes)$/i.test(s))
  if (NUMERIC.has(col.kind) && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s.trim())) return s.trim()
  // (Binary strings as PostgreSQL's hex text '\x…': SQL Server 0x…, Oracle
  // HEXTORAW.)
  const hex = (col.kind === 'hexBinary' || col.kind === 'binary') && /^\\x([0-9a-fA-F]*)$/.exec(s)
  if (hex && sqlDialect() === 'sqlserver') return `0x${hex[1]}`
  if (hex && sqlDialect() === 'oracle') return hex[1] ? `HEXTORAW('${hex[1]}')` : 'NULL'
  if (hex && (sqlDialect() === 'mysql' || sqlDialect() === 'sqlite')) return `X'${hex[1]}'`
  return `'${s.replace(/'/g, "''")}'`
}

// MySQL checks no foreign key while FOREIGN_KEY_CHECKS is off (a cycle of
// them), not even afterwards: a statement per foreign key that fails
// (error 1242, a subquery with more than one row) when a row refers to no
// row. nameOf(table): the table as the script writes it.
export function mysqlForeignKeyChecks(tables, nameOf, views = null) {
  const stored = (t, cols) => views?.get(t.id)?.kind !== 'view' && cols.every(c => !views?.get(t.id)?.derivedCols?.has(c.fact.id))
  const out = []
  for (const t of tables) for (const fk of t.fks) {
    if (!isKey(fk.toTable, fk.to) || !stored(t, fk.from) || !stored(fk.toTable, fk.to)) continue
    const label = `${t.name}(${fk.from.map(c => c.name).join(', ')}) → ${fk.toTable.name}`.replace(/'/g, "''")
    out.push(`SELECT IF(EXISTS (SELECT 1 FROM ${nameOf(t)} r WHERE ${fk.from.map(c => `r.${q(c.name)} IS NOT NULL`).join(' AND ')}`
      + ` AND NOT EXISTS (SELECT 1 FROM ${nameOf(fk.toTable)} p WHERE ${fk.from.map((c, i) => `p.${q(fk.to[i].name)} = r.${q(c.name)}`).join(' AND ')})),`
      + ` (SELECT 1 UNION SELECT 2), 0) AS ${q(`foreign key ${label}`.slice(0, 64))};`)
  }
  return out.length ? ['-- The foreign keys, checked: each statement fails when a row refers to no row.', ...out, ''] : []
}

// SQL Server: the foreign keys of the tables that have them off (NOCHECK)
// or on again and checked (WITH CHECK CHECK, which fails when a row breaks
// one). name(table): the table as the script writes it.
export function sqlServerConstraints(tables, views, on, name = (t) => q(views?.get(t.id)?.kind === 'base' ? views.get(t.id).baseName : t.name)) {
  return tables.filter(t => views?.get(t.id)?.kind !== 'view' && t.fks.some(fk => isKey(fk.toTable, fk.to) && views?.get(fk.toTable.id)?.kind !== 'view'))
    .map(t => `ALTER TABLE ${name(t)} ${on ? 'WITH CHECK CHECK' : 'NOCHECK'} CONSTRAINT ALL;`)
}

// The rows of a table with a foreign key to itself, each after the row it
// refers to where they can (MySQL checks foreign keys row by row).
function selfOrdered(t, records) {
  const fks = t.fks.filter(fk => fk.toTable === t && isKey(t, fk.to))
  if (!fks.length) return records
  const keyOf = (r, cols) => (cols.some(c => r.values[c.fact.id] == null) ? null : JSON.stringify(cols.map(c => String(r.values[c.fact.id]))))
  const by = fks.map(fk => new Map(records.map(r => [keyOf(r, fk.to), r])))
  const out = [], seen = new Set()
  const visit = (r) => {
    if (seen.has(r)) return
    seen.add(r)
    fks.forEach((fk, i) => { const k = keyOf(r, fk.from); const u = k && by[i].get(k); if (u && u !== r) visit(u) })
    out.push(r)
  }
  records.forEach(visit)
  return out
}

// COPY text format: \N for NULL, backslash escapes for \, tab, newline, CR.
const copyCell = (v, col) => {
  if (v == null) return '\\N'
  const s = col.kind === 'boolean' ? (/^(true|1|t|yes)$/i.test(String(v)) ? 't' : 'f') : String(v)
  return s.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r')
}

// { sql, tables: [{ name, rows }], notes: [text] }. format: 'insert' | 'copy'
// (PostgreSQL only); dialect: 'postgresql' (default), 'sqlserver' or 'oracle'.
export function populationSql(state, schemaId, opts = {}) {
  const dialect = opts.dialect ?? 'postgresql'
  if (dialect === 'postgresql') return write(state, schemaId, opts)
  relationalView(state, schemaId)   // (cached with PostgreSQL text)
  const defer = deferLines(state, schemaId, dialect)
  return withDialect(dialect, () => write(state, schemaId, { ...opts, format: 'insert', defer }))
}

function write(state, schemaId, { format = 'insert', header = null, defer = null } = {}) {
  const tsql = sqlDialect() === 'sqlserver', ora = sqlDialect() === 'oracle', my = sqlDialect() === 'mysql', lite = sqlDialect() === 'sqlite'
  const model = relationalModel(state, schemaId)
  const typer = { sqlserver: sqlServerType, oracle: oracleType, mysql: mysqlType, sqlite: sqliteType }[sqlDialect()]
  const views = tableViews(state, model, typer ? (a, g) => typer(a, g)?.type ?? null : typeSql)
  // (Tables whose rows an assertion asks for before those it constrains:
  // SQL Server, Oracle, MySQL and SQLite check assertions after each
  // statement or row.)
  const after = new Map()
  for (const a of relationalView(state, schemaId).assertions ?? []) {
    if (!a.tree) continue
    // (Views by the stored tables they read.)
    const { tables, positive } = assertionTables(a.tree, model)
    const asked = storedTablesOf(positive, views)
    for (const t of tables) if (t.role === 'constrained') for (const id of storedTablesOf([t.id], views)) after.set(id, [...(after.get(id) ?? []), ...asked.filter(x => x !== id)])
  }
  // (Only where that keeps the foreign keys' order; not when the load
  // defers them, MySQL and SQLite.)
  const plain = fkOrder(model.tables, views)
  const ordered = defer ? plain : fkOrder(model.tables, views, after)
  // (A cycle breaks the foreign keys' order somewhere; the order with the
  // assertions' wishes is taken only when it breaks no foreign key that the
  // plain order keeps, as a foreign key off the cycle is not deferred.)
  const broken = ({ order }) => {
    const at = new Map(order.map((t, i) => [t, i]))
    const out = new Set()
    for (const t of order) for (const fk of t.fks) if (fk.toTable !== t && at.has(fk.toTable) && at.get(fk.toTable) > at.get(t)) out.add(fk)
    return out
  }
  const plainBroken = broken(plain)
  const { order, cyclic } = (ordered.cyclic && !plain.cyclic) || [...broken(ordered)].some(fk => !plainBroken.has(fk)) ? plain : ordered
  const notes = []
  const lines = []
  if (header) lines.push(...header.split('\n').map(l => `-- ${l}`), '')
  // One transaction, so assertions exported as deferred constraint triggers
  // (ddlExport.js) are checked once, on all the rows.
  // (SQL Server checks assertion triggers after each statement; Oracle
  // starts a transaction by itself, and reads dates and times as written.)
  // (MySQL: a backslash in a string is itself; SQLite checks foreign keys
  // only when asked, at the end of the transaction as they are deferred.)
  if (tsql) lines.push('SET XACT_ABORT ON;', 'BEGIN TRANSACTION;')
  else if (my) lines.push("SET SESSION sql_mode = CONCAT(@@SESSION.sql_mode, ',NO_BACKSLASH_ESCAPES');", 'START TRANSACTION;')
  else if (lite) lines.push('PRAGMA foreign_keys = ON;', 'BEGIN;')
  else if (ora) lines.push(`ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS';`, `ALTER SESSION SET NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF';`)
  else lines.push('BEGIN;')
  if (defer) lines.push(...defer[0])
  if (cyclic) {
    notes.push('Some foreign keys form a cycle: load the script with the foreign keys deferred (or added after the data).')
    if (tsql) lines.push('-- Foreign keys form a cycle, which SQL Server cannot defer: they are off while the rows go in, and checked again at the end.', ...sqlServerConstraints(model.tables, views, false))
    else if (my) lines.push('-- Foreign keys form a cycle, which MySQL cannot defer: they are not checked while loading.', 'SET FOREIGN_KEY_CHECKS = 0;')
    else if (lite) lines.push('-- Foreign keys form a cycle: SQLite checks them at the end of the transaction.')
    else lines.push('-- Foreign keys form a cycle: run with deferred constraints, or add the foreign keys afterwards.', 'SET CONSTRAINTS ALL DEFERRED;')
  }
  lines.push('')
  const written = []
  const sequences = []
  let invented = 0
  for (const t of order) {
    const view = views.get(t.id)
    if (view?.kind === 'view') continue
    const shape = tableShape(state, schemaId, t.id)
    if (!shape) continue
    if (!shape.keyFacts.length) { notes.push(`${t.name} has no primary key, so its rows are not stored and not written.`); continue }
    const skip = view?.kind === 'base' ? view.derivedCols : new Set()
    const cols = shape.columns.filter(c => !skip.has(c.factId)).map(c => {
      const mc = model.columnByFact.get(c.factId)
      return { ...c, kind: valueKindName(mc?.vt?.datatypeAssignment) ?? null, generated: mc?.generated ?? null }
    })
    const records = selfOrdered(t, tableRecords(state, shape))
    if (!records.length) continue
    const name = view?.kind === 'base' ? view.baseName : t.name
    written.push({ name, rows: records.length })
    const colList = cols.map(c => q(c.name)).join(', ')
    for (const r of records) for (const c of cols) if (typeof r.values[c.factId] === 'string' && r.values[c.factId].startsWith('⟨')) invented++
    if (format === 'copy') {
      lines.push(`COPY ${q(name)} (${colList}) FROM stdin;`)
      for (const r of records) lines.push(cols.map(c => copyCell(r.values[c.factId], c)).join('\t'))
      lines.push('\\.', '')
    } else {
      // (SQL Server: at most 1000 rows per VALUES; an identity column is
      // given values only with IDENTITY_INSERT on.)
      const identity = tsql && cols.some(c => c.generated)
      // (MySQL and SQLite move an AUTO_INCREMENT past the values given.)
      if (identity) lines.push(`SET IDENTITY_INSERT ${q(name)} ON;`)
      for (let i = 0; i < records.length; i += 1000) {
        lines.push(`INSERT INTO ${q(name)} (${colList}) VALUES`)
        lines.push(records.slice(i, i + 1000).map(r => `  (${cols.map(c => literal(r.values[c.factId], c)).join(', ')})`).join(',\n') + ';')
      }
      if (identity) lines.push(`SET IDENTITY_INSERT ${q(name)} OFF;`)
      lines.push('')
    }
    for (const c of cols) if (c.generated) sequences.push({ table: name, col: c.name })
  }
  const nameOf = (t) => q(views.get(t.id)?.kind === 'base' ? views.get(t.id).baseName : t.name)
  if (my && cyclic) lines.push(...mysqlForeignKeyChecks(model.tables, nameOf, views), 'SET FOREIGN_KEY_CHECKS = 1;')
  if (tsql && cyclic) lines.push(...sqlServerConstraints(model.tables, views, true), '')
  if (sequences.length && (tsql || ora || my || lite)) {
    // SQL Server moves an identity past the values given by itself; Oracle's
    // is DDL, so after the COMMIT.
    if (defer) lines.push(...defer[1])
    lines.push(tsql ? 'COMMIT TRANSACTION;' : 'COMMIT;', '')
    if (ora) {
      lines.push('-- Move the identity columns past the values written.')
      for (const s of sequences) lines.push(`ALTER TABLE ${q(s.table)} MODIFY (${q(s.col)} GENERATED BY DEFAULT AS IDENTITY (START WITH LIMIT VALUE));`)
      lines.push('')
    }
    if (invented) notes.push(`${invented} values were invented by a run (⟨…⟩) for columns that are not generated; they are written as text.`)
    if (!written.length) notes.push('The schema has no rows to write.')
    return { sql: lines.join('\n'), tables: written, notes }
  }
  if (sequences.length) {
    lines.push('-- Move the sequences of generated columns past the values written.')
    for (const s of sequences) {
      const tl = `'${q(s.table).replace(/'/g, "''")}'`
      lines.push(`SELECT setval(pg_get_serial_sequence(${tl}, '${s.col.replace(/'/g, "''")}'), COALESCE(MAX(${q(s.col)}), 0) + 1, false) FROM ${q(s.table)};`)
    }
    lines.push('')
  }
  if (defer) lines.push(...defer[1])
  lines.push(tsql ? 'COMMIT TRANSACTION;' : 'COMMIT;', '')
  if (invented) notes.push(`${invented} values were invented by a run (⟨…⟩) for columns that are not generated; they are written as text.`)
  if (!written.length) notes.push('The schema has no rows to write.')
  return { sql: lines.join('\n'), tables: written, notes }
}
