// Writes a relational schema as MySQL (8.4 or later) or SQLite (3.35 or
// later) DDL (constraint enforcement, stage 4). The same reading of the schema
// as the other exports (ddlExport.js, oracleDdl.js, mssqlDdl.js), in the
// dialect sqlNames.js withDialect sets: datatypes mapped to the DBMS's,
// CHECKs written from their formulas, and assertions as planned by
// planEnforcement (enforcement.js). Neither DBMS has CREATE ASSERTION or
// deferred triggers, so an assertion is
//
//   trigger  three triggers per table the query reads (AFTER INSERT, UPDATE
//            and DELETE, for each row: neither has statement triggers) that
//            fail when the query finds a row breaking it (MySQL: SIGNAL
//            SQLSTATE '45000'; SQLite: RAISE(ABORT, …)), so the statement is
//            undone; checked after each row, so rows must go in an order
//            that keeps it true;
//   audit    the query as a comment.
//
// MySQL: tables are InnoDB with the binary collation utf8mb4_0900_bin, so
// text compares as in standard SQL (case and trailing spaces count); text
// columns in keys are VARCHAR (TEXT can't be indexed whole); a script sets
// NO_BACKSLASH_ESCAPES, so a backslash in a string is itself; triggers are
// written between DELIMITER lines (the mysql client's). SQLite: foreign
// keys are declared in their tables (ALTER TABLE can't add them), deferred
// to the end of the transaction, and checked only with PRAGMA foreign_keys
// on; a one-column generated key is INTEGER PRIMARY KEY AUTOINCREMENT.
//
// writeRowTriggerDdl(state, schemaId, plan, spec) → { sql, warnings, queries,
//   assertions, plan }, spec: { dialect, typeOf(assignment, generated) →
//   { type, warning?, auto? }, literalFor(kind) }

import { tableViews, viewOrder, storedTablesOf } from './viewSql.js'
import { valueKindName } from '../utils/datatypeValues.js'
import { relationalModel } from './relationalModel.js'
import { quoteIdent } from './sqlNames.js'
import { constraintsAsSql } from './formulaSql.js'
import { rangeSql } from './ddlExport.js'
import { impliedComment, DEFER_TABLE } from './enforcement.js'

const snakeName = (name) => String(name ?? '').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase()

export function writeRowTriggerDdl(state, schemaId, plan, spec) {
  const my = spec.dialect === 'mysql'
  const q = quoteIdent
  const inSchema = (x) => !schemaId || x.schemaId === schemaId
  const model = relationalModel(state, schemaId)
  const { tables, fks, notColumns } = model
  const warnings = []
  const tableById = new Map(tables.map(t => [t.id, t]))
  const unwrittenNotes = []
  constraintsAsSql(state, model).forEach(({ c, entries }, i) => {
    for (const e of entries)
      if (e.check) tableById.get(e.check.tableId).checks.push({ name: entries.length === 1 ? c.name || null : null, text: e.check.text })
    const bad = entries.filter(e => !e.check && !e.query)
    if (bad.length) unwrittenNotes.push(`${model.notExported[i]}: ${bad.map(e => e.error).join('; ')}`)
  })
  for (const f of notColumns) warnings.push(`Fact type ${(f.readingParts ?? []).join(' ').trim() || f.id} is not a column and is not exported`)
  for (const t of tables) for (const col of t.columns)
    if (!col.singleValued) warnings.push(`${t.name}.${col.name} has no uniqueness constraint on the table's role; it is exported as an ordinary column`)

  const planned = plan.items.filter(x => x.kind === 'assertion' && x.entry?.query)
  const queries = planned.map(x => ({ ...x.entry, technique: x.technique, viewsOnly: !!x.viewsOnly }))
  const badFks = new Set([...planned, ...plan.items.filter(x => x.technique === 'implied')].filter(x => x.rmId?.startsWith('fk:')).map(x => x.entry.constraintId))

  // Names of constraints and triggers: one name space per database (MySQL
  // at most 64 characters).
  const max = my ? 64 : 128
  const used = new Set(tables.map(t => t.name.toLowerCase()))
  const fresh = (base) => {
    let name = base.slice(0, max)
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, max - 4)}_${i}`
    used.add(name.toLowerCase())
    return name
  }
  const named = (n) => (n?.explicit ? `CONSTRAINT ${q(fresh(n.name))} ` : '')

  // Columns in a key or a foreign key: MySQL can't index TEXT and BLOB whole.
  // (An index holds at most 3072 bytes, 4 a character: each key's text
  // columns share 750 characters.)
  const keyCols = new Map()   // fact id → characters
  const inKey = (cs) => { for (const c of cs) keyCols.set(c.fact.id, Math.min(keyCols.get(c.fact.id) ?? 255, Math.max(32, Math.floor(750 / cs.length)))) }
  for (const t of tables) {
    inKey(t.pk ?? [])
    for (const u of t.uniques) inKey(u)
  }
  for (const fk of fks) { inKey(fk.from); inKey(fk.to) }
  const typeOf = (a, g) => spec.typeOf(a, g)?.type ?? null

  const lines = my
    ? ['-- MySQL DDL (8.4 or later) written by FreeFBM', '-- Run it with the mysql client (triggers are written between DELIMITER lines).', '',
      "SET SESSION sql_mode = CONCAT(@@SESSION.sql_mode, ',NO_BACKSLASH_ESCAPES');", '']
    : ['-- SQLite DDL (3.35 or later) written by FreeFBM', '-- Foreign keys are checked only with PRAGMA foreign_keys = ON, in each connection.', '',
      'PRAGMA foreign_keys = ON;', '']
  const views = tableViews(state, model, typeOf)
  const storedName = (t) => { const v = views.get(t.id); return v?.kind === 'base' ? v.baseName : t.name }
  const isStored = (t, cols) => views.get(t.id)?.kind !== 'view' && cols.every(c => !views.get(t.id)?.derivedCols?.has(c.fact.id))
  const storedFks = fks.filter(fk => !badFks.has(fk.constraintId) && isStored(fk.fromTable, fk.from) && isStored(fk.toTable, fk.to))
  for (const fk of fks) if (!storedFks.includes(fk) && !badFks.has(fk.constraintId))
    warnings.push(`FOREIGN KEY ${fk.fromTable.name}(${fk.from.map(c => c.name).join(', ')}) → ${fk.toTable.name}(${fk.to.map(c => c.name).join(', ')}) is about a view or a derived column and is not enforced`)
  const cols = (cs) => cs.map(c => q(c.name)).join(', ')
  const asFks = queries.filter(x => x.technique === 'foreignKey' && !x.fk.existing)
  // SQLite: foreign keys (and UNIQUEs they need) inside their tables.
  const inner = new Map()   // table → [line]
  const innerOf = (t) => { if (!inner.has(t.id)) inner.set(t.id, []); return inner.get(t.id) }   // (by id: a rewritten foreign key has tables of its own model)
  const fkText = (fk, name) => `${name}FOREIGN KEY (${cols(fk.from)}) REFERENCES ${q(storedName(fk.toTable))} (${cols(fk.to)})${my ? '' : ' DEFERRABLE INITIALLY DEFERRED'}`
  if (!my) {
    for (const fk of storedFks) innerOf(fk.fromTable).push(`  ${fkText(fk, named(fk.name))}`)
    for (const x of asFks) {
      if (x.fk.addUnique) innerOf(x.fk.toTable).push(`  UNIQUE (${cols(x.fk.to)})`)
      innerOf(x.fk.fromTable).push(`  ${fkText(x.fk, x.name ? `CONSTRAINT ${q(fresh(snakeName(x.name)))} ` : '')}`)
    }
  }
  const shortened = []
  for (const t of tables) {
    const view = views.get(t.id)
    if (view?.kind === 'table') warnings.push(`${t.name}: its table rules are not written as a view (${view.error})`)
    if (view?.kind === 'view') {
      if (t.uniques.length || t.checks.length) warnings.push(`${t.name} is a view: its UNIQUE and CHECK constraints are not enforced`)
      continue
    }
    const skip = view?.kind === 'base' ? view.derivedCols : new Set()
    const items = []
    let autoPk = false
    const autoCols = []
    for (const col of t.columns) {
      if (skip.has(col.fact.id)) continue
      const role = col.fact.roles[col.v]
      const ty = spec.typeOf(col.vt.datatypeAssignment, col.generated)
      if (ty?.warning) warnings.push(`${t.name}.${col.name}: ${ty.warning}`)
      let type = ty?.type
      if (!type) { type = my ? 'LONGTEXT' : 'TEXT'; warnings.push(`${t.name}.${col.name}: ${col.vt.name} has no datatype ${my ? 'MySQL' : 'SQLite'} knows; written as ${type}`) }
      if (my && keyCols.has(col.fact.id) && /^(LONG|MEDIUM)?(TEXT|BLOB)$/i.test(type)) {
        type = /BLOB/i.test(type) ? `VARBINARY(${keyCols.get(col.fact.id)})` : `VARCHAR(${keyCols.get(col.fact.id)})`
        shortened.push(`${t.name}.${col.name}`)
      }
      let line = `  ${q(col.name)} ${type}`
      // SQLite: a one-column generated key is its rowid.
      if (!my && ty?.auto) {
        if (t.pk?.length === 1 && t.pk[0] === col) { line = `  ${q(col.name)} INTEGER ${named(t.pkName)}PRIMARY KEY AUTOINCREMENT`; autoPk = true }
        else {
          warnings.push(`${t.name}.${col.name}: SQLite generates only a one-column INTEGER primary key; it is an ordinary column`)
          if (col.notNull && !view?.semiCols?.has(col.fact.id)) line += ' NOT NULL'
        }
      } else if (col.notNull && !view?.semiCols?.has(col.fact.id)) line += ' NOT NULL'
      if (my && ty?.auto) { line += ' AUTO_INCREMENT'; autoCols.push(col) }
      const kind = valueKindName(col.vt.datatypeAssignment) ?? ''
      for (const specs of [col.vt.valueRange, role.valueRange]) {
        const cond = specs?.length ? rangeSql(q(col.name), specs, false, spec.literalFor(kind)) : null
        // (MySQL: no CHECK on an AUTO_INCREMENT column.)
        if (cond && !(my && ty?.auto)) line += ` CHECK (${cond})`
      }
      items.push(line)
    }
    if (t.pk && !autoPk) items.push(`  ${named(t.pkName)}PRIMARY KEY (${cols(t.pk)})`)
    const kept = (cs) => cs.every(c => !skip.has(c.fact.id))
    t.uniques.forEach((u, i) => { if (kept(u)) items.push(`  ${named(t.uniqueNames?.[i])}UNIQUE (${cols(u)})`) })
    // MySQL: an AUTO_INCREMENT column must start an index.
    for (const col of autoCols)
      if (t.pk?.[0] !== col && !t.uniques.some(u => kept(u) && u[0] === col)) items.push(`  KEY (${q(col.name)})`)
    for (const ch of t.checks) items.push(`  ${ch.name ? `CONSTRAINT ${q(fresh(ch.name))} ` : ''}CHECK (${ch.text})`)
    items.push(...(inner.get(t.id) ?? []))
    if (!t.columns.length) warnings.push(`Table ${t.name} has no columns`)
    if (view?.kind === 'base') lines.push(`-- ${t.name} is a view (below) over its stored part ${storedName(t)}.`)
    lines.push(`CREATE TABLE ${q(storedName(t))} (`, items.join(',\n'), my ? ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;' : ');', '')
  }
  if (shortened.length) warnings.push(`MySQL can't index TEXT or BLOB whole, so these key columns are VARCHAR or VARBINARY (at most 255 characters, fewer in keys of several columns): ${shortened.length > 12 ? `${shortened.slice(0, 12).join(', ')} and ${shortened.length - 12} more` : shortened.join(', ')}`)
  if (my) {
    for (const fk of storedFks) lines.push(`ALTER TABLE ${q(storedName(fk.fromTable))} ADD ${fkText(fk, named(fk.name))};`)
    if (storedFks.length) lines.push('')
    if (asFks.length) lines.push('-- Assertions that are foreign keys:', '')
    for (const x of asFks) {
      lines.push(`-- ${x.label}`, `--   ${x.text}`)
      if (x.fk.addUnique) lines.push(`ALTER TABLE ${q(storedName(x.fk.toTable))} ADD UNIQUE (${cols(x.fk.to)});`)
      lines.push(`ALTER TABLE ${q(storedName(x.fk.fromTable))} ADD ${fkText(x.fk, x.name ? `CONSTRAINT ${q(fresh(snakeName(x.name)))} ` : '')};`, '')
    }
  }
  const order = viewOrder(views)
  if (order.length) {
    lines.push('-- Tables with derived rows or columns (table rules), as views:', '')
    for (const id of order) lines.push(`${views.get(id).view}`.replace(/;?\s*$/, ';'), '')
  }

  // Assertions: triggers and audit queries (unnamed ones numbered).
  const unnamed = new Map(queries.filter(x => x.technique === 'trigger' && !snakeName(x.name)).map((x, i) => [x, `assertion_${i + 1}`]))
  const indent = (text, pad) => text.split('\n').map(l => `${pad}${l}`)
  const str = (s) => `'${String(s).replace(/'/g, "''")}'`
  const events = [['INSERT', 'ins'], ['UPDATE', 'upd'], ['DELETE', 'del']]
  // (One that asks for rows waits while the transaction holds a row of
  // DEFER_TABLE, and is checked when that row is deleted.)
  const what = (x) => `assertion ${x.name ? `${x.name} (${x.kind})` : x.kind} is violated`.slice(0, 128)
  const deferred = (x) => x.mustHave ? `NOT EXISTS (SELECT 1 FROM ${q(DEFER_TABLE)}) AND ` : ''
  const check = (x, pad, wait) => (my
    ? [`${pad}IF ${wait ? deferred(x) : ''}EXISTS (`, ...indent(x.query, `${pad}  `), `${pad}) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = ${str(what(x))}; END IF;`]
    : [`${pad}SELECT RAISE(ABORT, ${str(what(x))}) WHERE ${wait ? deferred(x) : ''}EXISTS (`, ...indent(x.query, `${pad}  `), `${pad});`])
  const triggerSql = (x, base, table) => events.map(([ev, short]) => {
    const name = q(fresh(`${base}_${short}_${table}`))
    return [`CREATE TRIGGER ${name} AFTER ${ev} ON ${q(table)}${my ? ' FOR EACH ROW' : ''}`, 'BEGIN', ...check(x, '  ', true), my ? 'END//' : 'END;'].join('\n')
  }).join('\n')
  const onTables = (x) => [...new Set(storedTablesOf(x.tables, views).map(id => tableById.get(id)).filter(Boolean).map(storedName))]
  const triggered = queries.filter(x => x.technique === 'trigger')
  const commented = queries.filter(x => x.technique === 'audit')
  if (triggered.length) {
    lines.push('-- Assertions, enforced by triggers: each row changed in a table an assertion',
      `-- reads runs its query and fails (${my ? 'SIGNAL' : 'RAISE(ABORT)'}, undoing the statement) when it finds`,
      `-- a row breaking it. ${my ? 'MySQL' : 'SQLite'} has no deferred triggers, so the check is after each`,
      '-- row.', '')
    const waiting = triggered.filter(x => x.mustHave)
    if (waiting.length) {
      lines.push(`-- Assertions that ask for rows wait while the transaction holds a row of ${DEFER_TABLE}`,
        '-- (other transactions do not see it), and deleting that row checks them, so a load can',
        `-- put rows in any order: INSERT INTO ${DEFER_TABLE} VALUES (1); … DELETE FROM ${DEFER_TABLE};`,
        `CREATE TABLE ${q(DEFER_TABLE)} (${q('deferred')} INTEGER PRIMARY KEY)${my ? ' ENGINE=InnoDB' : ''};`, '')
    }
    if (my) lines.push('DELIMITER //', '')
    if (waiting.length) {
      lines.push(`CREATE TRIGGER ${q(fresh(`${DEFER_TABLE}_check`))} AFTER DELETE ON ${q(DEFER_TABLE)}${my ? ' FOR EACH ROW' : ''}`, 'BEGIN',
        ...waiting.flatMap(x => check(x, '  ', false)), my ? 'END//' : 'END;', '')
    }
    triggered.forEach((x) => {
      const base = snakeName(x.name) || unnamed.get(x)
      lines.push(...[`-- ${x.label}`, `--   ${x.text}`].map(l => l.replace(/\/\//g, '/ /')))
      for (const t of onTables(x)) lines.push(triggerSql(x, base, t))
      lines.push('')
    })
    if (my) lines.push('DELIMITER ;', '')
  }
  lines.push(...impliedComment(plan))
  if (commented.length) {
    lines.push(`-- Constraints that ${my ? 'MySQL' : 'SQLite'} does not enforce here, as queries that return`,
      '-- the rows breaking them (none when the data satisfies them):', '')
    for (const x of commented) {
      lines.push(`-- ${x.label}${x.deontic ? ' (deontic: ought to hold)' : ''}`, `--   ${x.text}`,
        ...`${x.query};`.split('\n').map(l => `-- ${l}`), '')
      if (x.viewsOnly) warnings.push(`${x.label}: it reads only views, so it gets no trigger`)
    }
  }
  const otById = new Map((state.objectTypes ?? []).map(o => [o.id, o]))
  const notes = [...unwrittenNotes]
  for (const s of (state.subtypes ?? []).filter(inSchema)) notes.push(`subtype ${otById.get(s.subId)?.name} of ${otById.get(s.superId)?.name}`)
  for (const t of tables) for (const col of t.columns)
    if ((col.fact.internalFrequency ?? []).length) notes.push(`frequency constraint on ${t.name}.${col.name}`)
  for (const o of (state.objectTypes ?? []).filter(inSchema))
    if (o.cardinalityRange?.length) notes.push(`cardinality range of ${o.name}`)
  for (const t of tables) for (const col of t.columns)
    if (col.fact.roles.some(r => r.cardinalityRange?.length)) notes.push(`cardinality range on ${t.name}.${col.name}`)
  for (const n of notes) warnings.push(`Not exported: ${n}`)
  if (warnings.length) lines.push('-- Not written as SQL:', ...warnings.map(w => `--   ${w}`), '')
  return {
    sql: lines.join('\n'), warnings, queries: queries.length, plan,
    assertions: queries.map(x => ({ label: x.label, text: x.text, deontic: !!x.deontic, technique: x.technique })),
  }
}
