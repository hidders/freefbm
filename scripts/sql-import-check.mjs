// Checks the SQL DDL import on every dialect FreeFBM writes: each script is
// imported as a relational schema, exported for PostgreSQL, Oracle, SQL
// Server, MySQL and SQLite, and each export imported again. The dialect must
// be detected as the one written, and the schema read back must have the
// same tables, views, columns, keys, foreign keys, CHECKs, NOT NULLs and
// assertions (compared by kind and label, not SQL text, as types differ).
//
//   node scripts/sql-import-check.mjs [--only mysql,sqlite] [--verbose] file.sql …   exit 1 on a difference
//
// The test schemas (Chinook, Northwind, Pagila, AdventureWorks, University)
// are in the project files, test-schemas/postgres/.

import fs from 'fs'
import { importPostgresDdl } from '../src/relational/ddlImport.js'
import { detectDialect } from '../src/relational/ddlParse.js'
import { exportSqlDdl } from '../src/relational/sqlExport.js'
import { buildView } from '../src/relational/relationalView.js'

const args = process.argv.slice(2)
const flag = (f) => { const i = args.indexOf(f); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v }
const verbose = args.includes('--verbose') && !!args.splice(args.indexOf('--verbose'), 1)
const only = flag('--only')?.split(',')
const targets = only ?? ['postgresql', 'oracle', 'sqlserver', 'mysql', 'sqlite']
const files = args
if (!files.length) { console.error('usage: node scripts/sql-import-check.mjs [--only mysql,sqlite] [--verbose] file.sql …'); process.exit(2) }

const stateOf = (built) => ({
  objectTypes: built.objectTypes, facts: built.facts, constraints: built.constraints, subtypes: [],
  schemas: [{ id: null, name: 'S', profile: 'relational' }],
})
const signature = (view) => [...view.objects.values()]
  .filter(o => o.kind !== 'assertion')
  .map(o => `${o.kind} ${o.label}`.toLowerCase()).sort()

let failed = false
for (const file of files) {
  const sql = fs.readFileSync(file, 'utf8')
  const state = stateOf(importPostgresDdl(sql, { schemaId: null }))
  const view = buildView(state, null)
  const a = signature(view)
  const line = []
  for (const target of targets) {
    const t0 = Date.now()
    const out = exportSqlDdl(state, null, { target }).sql
    if (verbose) fs.writeFileSync(`/tmp/${file.split('/').pop()}.${target}.sql`, out)
    const problems = []
    const got = detectDialect(out)
    if (got !== target) problems.push(`detected as ${got}`)
    let again
    try { again = buildView(stateOf(importPostgresDdl(out, { schemaId: null })), null) }
    catch (e) { problems.push(`import failed: ${e.stack}`) }
    if (again) {
      const b = signature(again)
      const onlyA = a.filter(x => !b.includes(x)), onlyB = b.filter(x => !a.includes(x))
      if (onlyA.length || onlyB.length) problems.push(`differs (${onlyA.length} ⇄ ${onlyB.length}): ${onlyA.slice(0, verbose ? 20 : 3).join(' | ')} ⇄ ${onlyB.slice(0, verbose ? 20 : 3).join(' | ')}`)
      if (again.assertions.length !== view.assertions.length) problems.push(`assertions: ${view.assertions.length} → ${again.assertions.length}`)
    }
    line.push(`${target} ${problems.length ? '✗' : '✓'} ${Date.now() - t0} ms`)
    for (const p of problems) line.push(`  ✗ ${target}: ${p}`)
    if (problems.length) failed = true
  }
  console.log(`${file.split('/').pop()}: ${view.model.tables.length} tables, ${view.assertions.length} assertions`)
  for (const l of line) console.log(`  ${l}`)
}
process.exit(failed ? 1 : 0)
