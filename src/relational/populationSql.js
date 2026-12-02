// The population of a relational schema as a SQL data script (data exchange
// plan, step 3): INSERT statements or COPY blocks, one per stored table,
// parents before children (by foreign key), so the script loads into a
// database made from the schema's DDL (ddlExport.js). Views and fully
// derived columns are not written; a table with derived columns is stored as
// <name>_base, as in the DDL. Generated columns (serial, identity) get their
// values written and their sequences moved past the largest one.

import { relationalModel, isKey } from './relationalModel.js'
import { tableShape, tableRecords } from './records.js'
import { tableViews } from './viewSql.js'
import { typeSql } from './ddlExport.js'
import { sqlServerType } from './mssqlDdl.js'
import { oracleType } from './oracleDdl.js'
import { relationalView } from './relationalView.js'
import { quoteIdent as q, withDialect, sqlDialect } from './sqlNames.js'
import { valueKindName } from '../utils/datatypeValues.js'

const NUMERIC = new Set(['integer', 'decimal', 'float'])

// Tables in an order where every table comes after the tables its foreign
// keys refer to (a cycle is broken where it is met; such scripts need
// deferred constraints, which the result's notes say). With views
// (tableViews), a foreign key from or to a view or a derived column is left
// out: it is no SQL foreign key, and the rows it names are not inserted.
export function fkOrder(tables, views = null) {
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
  return `'${s.replace(/'/g, "''")}'`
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
  return withDialect(dialect, () => write(state, schemaId, { ...opts, format: 'insert' }))
}

function write(state, schemaId, { format = 'insert', header = null } = {}) {
  const tsql = sqlDialect() === 'sqlserver', ora = sqlDialect() === 'oracle'
  const model = relationalModel(state, schemaId)
  const views = tableViews(state, model, tsql ? (a, g) => sqlServerType(a, g)?.type ?? null : ora ? (a, g) => oracleType(a, g)?.type ?? null : typeSql)
  const { order, cyclic } = fkOrder(model.tables, views)
  const notes = []
  const lines = []
  if (header) lines.push(...header.split('\n').map(l => `-- ${l}`), '')
  // One transaction, so assertions exported as deferred constraint triggers
  // (ddlExport.js) are checked once, on all the rows.
  // (SQL Server checks assertion triggers after each statement; Oracle
  // starts a transaction by itself, and reads dates and times as written.)
  if (tsql) lines.push('SET XACT_ABORT ON;', 'BEGIN TRANSACTION;')
  else if (ora) lines.push(`ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS';`, `ALTER SESSION SET NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF';`)
  else lines.push('BEGIN;')
  if (cyclic) {
    notes.push('Some foreign keys form a cycle: load the script with the foreign keys deferred (or added after the data).')
    if (tsql) lines.push('-- Foreign keys form a cycle, which SQL Server cannot defer: turn them off (ALTER TABLE … NOCHECK CONSTRAINT) and check them again afterwards.')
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
    const records = tableRecords(state, shape)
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
  if (sequences.length && (tsql || ora)) {
    // SQL Server moves an identity past the values given by itself; Oracle's
    // is DDL, so after the COMMIT.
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
  lines.push(tsql ? 'COMMIT TRANSACTION;' : 'COMMIT;', '')
  if (invented) notes.push(`${invented} values were invented by a run (⟨…⟩) for columns that are not generated; they are written as text.`)
  if (!written.length) notes.push('The schema has no rows to write.')
  return { sql: lines.join('\n'), tables: written, notes }
}
