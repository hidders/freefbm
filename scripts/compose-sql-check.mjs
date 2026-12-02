// Composed SQL for an exchange over composite keys: a relational schema is
// guessed as ORM2 and tables are generated back, and the chain of the two
// mappings is written as one script (src/mapping/composeSql.js). Checks that
// no rule is left out and, with --pg, that PostgreSQL 16 running the script
// on the first schema's rows fills the last schema's tables with exactly the
// rows FreeFBM's own run of the chain gives.
// Generate tables makes surrogates as SURR says (never, composite or always;
// default never); generated keys are compared as the natural keys of the
// rows they name.
//   SURR=always node scripts/compose-sql-check.mjs [--pg] [--out DIR] [file.sql …]
import { createServer } from 'vite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

const SAMPLE = `CREATE TABLE building (name text PRIMARY KEY);
CREATE TABLE room (
  building text NOT NULL REFERENCES building,
  number integer NOT NULL,
  capacity integer,
  PRIMARY KEY (building, number)
);
CREATE TABLE course (code text PRIMARY KEY, title text NOT NULL);
CREATE TABLE section (
  code text NOT NULL REFERENCES course,
  term text NOT NULL,
  year integer NOT NULL,
  building text,
  number integer,
  PRIMARY KEY (code, term, year),
  FOREIGN KEY (building, number) REFERENCES room
);
CREATE TABLE student (id integer PRIMARY KEY, name text NOT NULL, active boolean NOT NULL);
CREATE TABLE takes (
  id integer NOT NULL REFERENCES student,
  code text NOT NULL,
  term text NOT NULL,
  year integer NOT NULL,
  grade text,
  PRIMARY KEY (id, code, term, year),
  FOREIGN KEY (code, term, year) REFERENCES section
);
INSERT INTO building VALUES ('Main'), ('Annex');
INSERT INTO room VALUES ('Main', 1, 30), ('Main', 2, NULL), ('Annex', 1, 12);
INSERT INTO course VALUES ('DB', 'Databases'), ('LO', 'Logic');
INSERT INTO section VALUES ('DB', 'Fall', 2026, 'Main', 1), ('DB', 'Spring', 2027, 'Annex', 1), ('LO', 'Fall', 2026, NULL, NULL);
INSERT INTO student VALUES (1, 'Ann', true), (2, 'Bob', false);
INSERT INTO takes VALUES (1, 'DB', 'Fall', 2026, 'A'), (2, 'DB', 'Fall', 2026, NULL), (1, 'LO', 'Fall', 2026, 'B');
`

const args = process.argv.slice(2)
const pg = args.includes('--pg')
const outAt = args.indexOf('--out')
const outDir = outAt >= 0 ? args[outAt + 1] : null
const files = args.filter((a, i) => !a.startsWith('--') && (outAt < 0 || i !== outAt + 1))
const inputs = files.length ? files.map(f => ({ name: path.basename(f, '.sql'), sql: fs.readFileSync(f, 'utf8') })) : [{ name: 'sample', sql: SAMPLE }]

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { composeExchangeSql } = await load('/src/mapping/composeSql.js')
const { runExchange } = await load('/src/mapping/exchanges.js')
const { exportPostgresDdl } = await load('/src/relational/ddlExport.js')
const { populationSql } = await load('/src/relational/populationSql.js')
const { relationalModel } = await load('/src/relational/relationalModel.js')
const s = () => useOrmStore.getState()
const initial = s()

let failed = 0
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++ }

// A temporary PostgreSQL 16 cluster.
let cluster = null
function startPg() {
  const bin = ['/usr/lib/postgresql/16/bin', '/opt/homebrew/opt/postgresql@16/bin', '/usr/local/opt/postgresql@16/bin'].find(b => fs.existsSync(path.join(b, 'initdb')))
  if (!bin) throw new Error('--pg: initdb not found (PostgreSQL 16)')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-pg-'))
  const asUser = process.getuid?.() === 0 ? ['runuser', '-u', 'postgres', '--'] : []
  if (asUser.length) execFileSync('chown', ['postgres', dir])
  const run = (cmd, a) => execFileSync(asUser[0] ?? path.join(bin, cmd), asUser.length ? [...asUser.slice(1), path.join(bin, cmd), ...a] : a, { stdio: 'pipe' })
  const port = String(5500 + Math.floor(Math.random() * 400))
  run('initdb', ['-D', dir, '-A', 'trust', '-U', 'postgres'])
  run('pg_ctl', ['-D', dir, '-o', `-p ${port} -k ${dir}`, '-l', path.join(dir, 'log'), '-w', 'start'])
  process.on('exit', () => { try { run('pg_ctl', ['-D', dir, '-m', 'immediate', 'stop']) } catch { /* gone */ } try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* gone */ } })
  return { bin, dir, port }
}
const psql = (sql, opts = []) => {
  const res = spawnSync(path.join(cluster.bin, 'psql'), ['-h', cluster.dir, '-p', cluster.port, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-X', ...opts], { input: sql, encoding: 'utf8' })
  return { ok: res.status === 0, out: res.stdout, err: res.stderr }
}
const inSchema = (name, sql) => `DROP SCHEMA IF EXISTS ${name} CASCADE; CREATE SCHEMA ${name}; SET search_path TO ${name};\n${sql}`

for (const input of inputs) {
  useOrmStore.setState(initial, true)
  const { schemaId: first } = s().importPostgresDdl(input.sql, input.name)
  s().guessOrmFromRelational(first)
  const guess = s().mappings.at(-1)
  s().generateRelationalFromOrm(guess.targetSchemaId, { surrogates: process.env.SURR ?? 'never' })
  const gen = s().mappings.at(-1)
  const last = gen.targetSchemaId
  const ex = { id: 'ex', name: 'there and back', steps: [{ mappingId: guess.id, direction: 'forward' }, { mappingId: gen.id, direction: 'forward' }] }
  const out = composeExchangeSql(s(), ex, { sourceSchema: 'src', targetSchema: 'dst' })
  check(!out.error, `${input.name}: composed${out.error ? `: ${out.error}` : ''}`)
  if (out.error) continue
  const left = out.notes.filter(n => /left out/.test(n))
  check(!left.length, `${input.name}: ${out.tables.length} tables written, ${left.length} rules left out${left.length ? `\n  ${left.join('\n  ')}` : ''}`)
  const composite = relationalModel(s(), last).tables.filter(t => t.pk?.length > 1).map(t => t.name)
  check(composite.every(n => out.tables.some(t => t.name === n)), `${input.name}: tables with a composite key written: ${composite.join(', ') || 'none'}`)
  if (outDir) { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, `${input.name}.compose.sql`), out.sql) }
  if (!pg) continue
  cluster ??= startPg()
  // What FreeFBM's run of the chain gives the last schema.
  const run = runExchange(s(), ex, { check: false })
  check(run.ok, `${input.name}: FreeFBM runs the chain`)
  if (!run.ok) continue
  s().applyExchangeRun(run.result)
  const ddl = exportPostgresDdl(s(), last).sql ?? exportPostgresDdl(s(), last)
  const rows = populationSql(s(), last, { format: 'insert' }).sql
  const steps = [
    // (A script that makes its own database runs in this one.)
    ['source', inSchema('src', input.sql.replace(/^\s*(DROP|CREATE) DATABASE\b[^;]*;|^\\c\b.*$/gm, ''))],
    ['target tables', inSchema('dst', ddl)],
    ['expected rows', inSchema('exp', `${ddl}\n${rows}`)],
    ['composed script', out.sql],
  ]
  let ok = true
  for (const [what, sql] of steps) {
    const r = psql(sql)
    if (!r.ok) { check(false, `${input.name}: PostgreSQL refuses the ${what}: ${r.err.trim().split('\n').slice(0, 3).join(' | ')}`); ok = false; break }
  }
  if (!ok) continue
  // Rows compared with generated keys read as the natural keys of the rows
  // they name (the database numbers them its own way).
  const model = relationalModel(s(), last)
  const generatedKey = (t) => t.pk?.length === 1 && t.pk[0].generated
  const natural = (t) => (generatedKey(t) ? t.uniques.find(u => u.every(c => !c.generated && c.notNull)) : null)
  const qi = (n) => `"${n}"`
  const valueOf = (sch, c, ref, depth = 0) => {
    const fk = model.fks.find(f => f.from.length === 1 && f.from[0] === c && generatedKey(f.toTable) && f.to[0] === f.toTable.pk[0])
    const nat = fk && natural(fk.toTable)
    if (!nat || depth > 6) return `${ref}::text`
    const a = `n${depth}`
    return `(SELECT concat_ws('|', ${nat.map(n => valueOf(sch, n, `${a}.${qi(n.name)}`, depth + 1)).join(', ')}) FROM ${sch}.${qi(fk.toTable.name)} ${a} WHERE ${a}.${qi(fk.to[0].name)} = ${ref})`
  }
  for (const t of model.tables) {
    const cols = t.columns.filter(c => !(generatedKey(t) && c === t.pk[0]))
    const q = (sch) => `SELECT ${cols.map(c => valueOf(sch, c, `r.${qi(c.name)}`)).join(', ') || '1'} FROM ${sch}.${qi(t.name)} r`
    const diff = psql(`SELECT count(*) FROM ((${q('dst')} EXCEPT ALL ${q('exp')}) UNION ALL (${q('exp')} EXCEPT ALL ${q('dst')})) d; SELECT count(*) FROM dst.${qi(t.name)};`, ['-A', '-t'])
    if (!diff.ok) { check(false, `${input.name}: ${t.name}: ${diff.err.trim()}`); continue }
    const [d, n] = diff.out.trim().split('\n')
    check(d === '0', `${input.name}: ${t.name}: ${n} rows${d === '0' ? ', as FreeFBM runs it' : `, ${d} differ from FreeFBM's run`}`)
  }
}
await server.close()
process.exit(failed ? 1 : 0)
