// SQLite (3.35 or later) DDL: the types, then the shared writer for DBMSs
// whose assertions are row triggers (rowTriggerDdl.js). SQLite's types are
// affinities; the type names written say what the column holds.
//
// exportSqliteDdl(state, schemaId, { assertions, overrides })
//   → { sql, warnings, queries, assertions, plan }

import { valueKindName } from '../utils/datatypeValues.js'
import { withDialect, nativeType } from './sqlNames.js'
import { planEnforcement, sqlSettings } from './enforcement.js'
import { relationalView } from './relationalView.js'
import { writeRowTriggerDdl } from './rowTriggerDdl.js'

// → { type, warning?, auto? } | null (auto: a generated key)
export function sqliteType(assignment, generated) {
  if (generated && generated !== 'uuid') return { type: 'INTEGER', auto: true }
  if (!assignment?.datatypeId) return null
  const own = nativeType(assignment, 'sqlite')
  if (own) return { type: own }
  const p = assignment.params ?? {}
  const id = assignment.datatypeId
  if (assignment.profileId === 'postgresql') {
    if (['smallint', 'integer', 'bigint', 'smallserial', 'serial', 'bigserial'].includes(id)) return { type: 'INTEGER' }
    if (id === 'real' || id === 'double precision') return { type: 'REAL' }
    if (id === 'numeric') return { type: p.precision != null ? `NUMERIC(${p.precision}${p.scale != null ? `, ${p.scale}` : ''})` : 'NUMERIC' }
    if (id === 'money') return { type: 'NUMERIC' }
    if (id === 'boolean') return { type: 'BOOLEAN' }
    if (id === 'bytea') return { type: 'BLOB' }
    if (id === 'date') return { type: 'DATE' }
    if (id === 'timestamp') return { type: 'TIMESTAMP' }
    if (id === 'time') return { type: 'TIME' }
    if (id === 'character varying') return { type: p.length ? `VARCHAR(${p.length})` : 'TEXT' }
    if (id === 'character') return { type: `CHAR(${p.length ?? 1})` }
    return { type: 'TEXT' }
  }
  const byKind = { integer: 'INTEGER', decimal: 'NUMERIC', float: 'REAL', boolean: 'BOOLEAN', date: 'DATE',
    datetime: 'TIMESTAMP', string: 'TEXT', hexBinary: 'BLOB' }
  const type = byKind[valueKindName(assignment)] ?? null
  return type ? { type } : null
}

const literalFor = (kind) => (v) => {
  const s = String(v).trim()
  if ((kind === 'integer' || kind === 'decimal' || kind === 'float') && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return s
  if (kind === 'boolean' && /^(true|false)$/i.test(s)) return /^true$/i.test(s) ? '1' : '0'
  return `'${String(v).replace(/'/g, "''")}'`
}

export function exportSqliteDdl(state, schemaId, options = {}) {
  relationalView(state, schemaId)   // (cached with PostgreSQL text, before switching)
  const own = sqlSettings((state.schemas ?? []).find(x => x.id === schemaId))
  const settings = { ...own, target: 'sqlite',
    ...(options.assertions && { assertions: options.assertions === 'triggers' ? 'triggers' : 'audit' }),
    ...(options.overrides && { overrides: options.overrides }) }
  const plan = planEnforcement(state, schemaId, settings)
  return withDialect('sqlite', () => writeRowTriggerDdl(state, schemaId, plan, { dialect: 'sqlite', typeOf: sqliteType, literalFor }))
}
