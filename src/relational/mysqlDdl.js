// MySQL (8.4 or later) DDL: the types, then the shared writer for DBMSs whose
// assertions are row triggers (rowTriggerDdl.js).
//
// exportMySqlDdl(state, schemaId, { assertions, overrides })
//   → { sql, warnings, queries, assertions, plan }

import { valueKindName } from '../utils/datatypeValues.js'
import { withDialect, nativeType } from './sqlNames.js'
import { planEnforcement, sqlSettings } from './enforcement.js'
import { relationalView } from './relationalView.js'
import { writeRowTriggerDdl } from './rowTriggerDdl.js'

// SQL types in MySQL, and other profiles by their value kind. auto: an
// AUTO_INCREMENT column. → { type, warning?, auto? } | null
export function mysqlType(assignment, generated) {
  // (A UUID default is no AUTO_INCREMENT.)
  const auto = !!generated && generated !== 'uuid'
  if (generated === 'serial') return { type: 'INT', auto }
  if (generated === 'smallserial') return { type: 'SMALLINT', auto }
  if (generated === 'bigserial') return { type: 'BIGINT', auto }
  if (!assignment?.datatypeId) return null
  const own = nativeType(assignment, 'mysql')
  if (own) return { type: own, auto }
  const p = assignment.params ?? {}
  const id = assignment.datatypeId
  let type = null, warning = null
  if (assignment.profileId === 'postgresql') {
    const map = {
      smallint: 'SMALLINT', integer: 'INT', bigint: 'BIGINT', smallserial: 'SMALLINT', serial: 'INT', bigserial: 'BIGINT',
      real: 'FLOAT', 'double precision': 'DOUBLE', money: 'DECIMAL(19, 2)', text: 'LONGTEXT', bytea: 'LONGBLOB', boolean: 'BOOLEAN',
      date: 'DATE', uuid: 'CHAR(36)', xml: 'LONGTEXT', json: 'JSON', jsonb: 'JSON', inet: 'VARCHAR(45)', cidr: 'VARCHAR(45)', macaddr: 'VARCHAR(17)', macaddr8: 'VARCHAR(23)',
    }
    if (id === 'numeric') {
      if (p.precision == null) { type = 'DECIMAL(65, 10)'; warning = 'MySQL has no DECIMAL without a precision; written as DECIMAL(65, 10)' }
      else type = `DECIMAL(${Math.min(p.precision, 65)}${p.scale != null ? `, ${Math.min(p.scale, 30)}` : ''})`
    }
    else if (id === 'character varying') type = p.length == null || p.length > 16383 ? 'LONGTEXT' : `VARCHAR(${p.length})`
    else if (id === 'character') type = p.length > 255 ? `VARCHAR(${p.length})` : `CHAR(${p.length ?? 1})`
    else if (id === 'timestamp') { type = `DATETIME(${Math.min(p.precision ?? 6, 6)})`; if (p.withTimeZone) warning = 'MySQL\'s DATETIME has no time zone' }
    else if (id === 'time') { type = `TIME(${Math.min(p.precision ?? 6, 6)})`; if (p.withTimeZone) warning = 'MySQL\'s TIME has no time zone' }
    else if (id === 'interval') { type = 'VARCHAR(100)'; warning = 'MySQL has no interval type; written as VARCHAR(100)' }
    else if (map[id]) type = map[id]
    else { type = 'LONGTEXT'; warning = `MySQL has no ${id === 'user-defined' ? p.sql || 'user-defined' : id} type; written as LONGTEXT` }
  } else {
    const byKind = { integer: 'BIGINT', decimal: 'DECIMAL(65, 10)', float: 'DOUBLE', boolean: 'BOOLEAN', date: 'DATE',
      datetime: 'DATETIME(6)', string: 'LONGTEXT', hexBinary: 'LONGBLOB' }
    type = byKind[valueKindName(assignment)] ?? null
    if (!type) return null
  }
  return { type, warning, auto }
}

const literalFor = (kind) => (v) => {
  const s = String(v).trim()
  if ((kind === 'integer' || kind === 'decimal' || kind === 'float') && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return s
  if (kind === 'boolean' && /^(true|false)$/i.test(s)) return s.toUpperCase()
  return `'${String(v).replace(/'/g, "''")}'`
}

export function exportMySqlDdl(state, schemaId, options = {}) {
  relationalView(state, schemaId)   // (cached with PostgreSQL text, before switching)
  const own = sqlSettings((state.schemas ?? []).find(x => x.id === schemaId))
  const settings = { ...own, target: 'mysql',
    ...(options.assertions && { assertions: options.assertions === 'triggers' ? 'triggers' : 'audit' }),
    ...(options.overrides && { overrides: options.overrides }) }
  const plan = planEnforcement(state, schemaId, settings)
  return withDialect('mysql', () => writeRowTriggerDdl(state, schemaId, plan, { dialect: 'mysql', typeOf: mysqlType, literalFor }))
}
