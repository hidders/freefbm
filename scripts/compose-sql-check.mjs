// Composed SQL for an exchange over composite keys: a relational schema is
// guessed as ORM2 and tables are generated back, and the chain of the two
// mappings is written as one script (src/mapping/composeSql.js). Checks that
// no rule is left out and, with --pg, that PostgreSQL 16 running the script
// on the first schema's rows fills the last schema's tables with exactly the
// rows FreeFBM's own run of the chain gives.
// Generate tables makes surrogates as SURR says (never, composite or always;
// default never); generated keys are compared as the natural keys of the
// rows they name.
// With --transforms, each named transformation of the last schema (PER
// options of each, default 3, or those --only names) is added to the chain
// as a further step. With --views, a view from the last schema to a copy of
// it (each table's rows and columns by a rule, some tables only the rows
// with a column filled in) is added as a further step.
// With --mssql and --oracle, the same in SQL Server 2022 and Oracle 23 (the
// script composed for that DBMS, the first schema's tables and rows exported
// for it), in Docker containers named mssql and oracle (MSSQL_SA_PASSWORD,
// ORACLE_PASSWORD; see the --help text).
//   SURR=always PER=1 node scripts/compose-sql-check.mjs [--pg] [--mssql] [--oracle] [--transforms] [--views] [--only id,…] [--out DIR] [file.sql …]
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

// Tables the transformations apply to: a column with a list of values
// (partition, subtype tables), subtype tables (absorb, type column), tables
// with the same columns (merge).
const SAMPLE2 = `CREATE TABLE person (
  email text PRIMARY KEY,
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'retired'))
);
CREATE TABLE employee (email text PRIMARY KEY REFERENCES person, salary numeric NOT NULL);
CREATE TABLE home_address (email text PRIMARY KEY REFERENCES person, street text NOT NULL, city text NOT NULL);
CREATE TABLE work_address (email text PRIMARY KEY REFERENCES person, street text NOT NULL, city text NOT NULL);
INSERT INTO person VALUES ('a@x', 'Ann', 'active'), ('b@x', 'Bob', 'retired'), ('c@x', 'Cy', 'active');
INSERT INTO employee VALUES ('a@x', 5000), ('c@x', 4000);
INSERT INTO home_address VALUES ('a@x', 'Elm 1', 'York'), ('b@x', 'Oak 2', 'Leeds');
INSERT INTO work_address VALUES ('a@x', 'Main 3', 'York');
`

// Tables the optional parts of hand-written rules fill (--opt, over SAMPLE):
// a section with its course's title and, where it has one, its room and the
// room's capacity; a student's grades with the grade where there is one.
const OPT_TARGET = `CREATE TABLE section_info (
  code text NOT NULL,
  term text NOT NULL,
  year integer NOT NULL,
  title text NOT NULL,
  building text,
  number integer,
  capacity integer,
  PRIMARY KEY (code, term, year)
);
CREATE TABLE student_grade (
  id integer NOT NULL,
  code text NOT NULL,
  term text NOT NULL,
  year integer NOT NULL,
  name text NOT NULL,
  grade text,
  PRIMARY KEY (id, code, term, year)
);
`
// A table of aggregates over SAMPLE's tables (--agg): per course its
// number of sections, the sum and largest capacity of their rooms (none for
// a course without rooms: a sum of nothing is 0), its first year and how
// many students take it.
const AGG_TARGET = `CREATE TABLE course_stats (
  code text PRIMARY KEY,
  n_sections integer NOT NULL,
  total_capacity integer,
  max_capacity integer,
  first_year integer,
  n_students integer NOT NULL
);
`

const args = process.argv.slice(2)
const pg = args.includes('--pg')
const dbms = ['mssql', 'oracle'].filter(d => args.includes(`--${d}`))
if (args.includes('--help')) {
  console.log(`--mssql: docker run -d --name mssql -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD=… mcr.microsoft.com/mssql/server:2022-latest
--oracle: docker run -d --name oracle -e ORACLE_PASSWORD=… gvenzl/oracle-free:23-slim
(the passwords in MSSQL_SA_PASSWORD and ORACLE_PASSWORD here too)`)
  process.exit(0)
}
const outAt = args.indexOf('--out')
const outDir = outAt >= 0 ? args[outAt + 1] : null
const transforms = args.includes('--transforms')
const withViews = args.includes('--views')
const withOpt = args.includes('--opt')
const withAgg = args.includes('--agg')
const ormTransforms = args.includes('--orm-transforms')
const perTransform = Number(process.env.PER ?? 3)
const onlyAt = args.indexOf('--only')
const only = onlyAt >= 0 ? args[onlyAt + 1].split(',') : []
const files = args.filter((a, i) => !a.startsWith('--') && (outAt < 0 || i !== outAt + 1) && (onlyAt < 0 || i !== onlyAt + 1))
const inputs = files.length ? files.map(f => ({ name: path.basename(f, '.sql'), sql: fs.readFileSync(f, 'utf8') })) : [{ name: 'sample', sql: SAMPLE }, { name: 'sample2', sql: SAMPLE2 }]

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { composeExchangeSql } = await load('/src/mapping/composeSql.js')
const { runExchange, issueLines } = await load('/src/mapping/exchanges.js')
const { exportPostgresDdl } = await load('/src/relational/ddlExport.js')
const { populationSql } = await load('/src/relational/populationSql.js')
const { exportSqlDdl } = await load('/src/relational/sqlExport.js')
const { withDialect, quoteIdent } = await load('/src/relational/sqlNames.js')
const { stepEnds } = await load('/src/mapping/exchanges.js')
const { relationalModel } = await load('/src/relational/relationalModel.js')
const { sideContext } = await load('/src/mapping/mapping.js')
const { TRANSFORMATIONS } = await load('/src/mapping/transformations.js')
const { cloneSchema } = await load('/src/mapping/refactor.js')
const { referenceParts } = await load('/src/logic/derivationRule.js')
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

// SQL Server and Oracle in Docker containers: three databases (SQL Server)
// or users (Oracle) for the source, the composed script's target and the
// rows FreeFBM expects.
const DBMS = {
  mssql: {
    dialect: 'sqlserver', target: 'sqlserver', src: 'cs_src.dbo', dst: '',
    run(db, sql, opts0 = []) {
      const opts = Array.isArray(opts0) ? opts0 : []
      const res = spawnSync('docker', ['exec', '-i', 'mssql', '/opt/mssql-tools18/bin/sqlcmd', '-S', 'localhost', '-U', 'sa', '-P', process.env.MSSQL_SA_PASSWORD ?? '', '-C', '-I', '-b', '-d', db, '-i', '/dev/stdin', ...opts],
        { input: `SET NOCOUNT ON;\n${sql}`, encoding: 'utf8', maxBuffer: 1 << 28 })
      const msgs = (res.stdout + res.stderr).split('\n').filter(l => /^Msg \d+/.test(l) || /^\s*\S/.test(l) && res.status !== 0)
      return { ok: res.status === 0, out: res.stdout, err: msgs.slice(0, 4).join(' | ') }
    },
    reset() {
      const r = this.run('master', ['cs_src', 'cs_dst', 'cs_exp'].map(d => `IF DB_ID(N'${d}') IS NOT NULL BEGIN ALTER DATABASE ${d} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${d}; END;\nCREATE DATABASE ${d};`).join('\n'))
      if (!r.ok) throw new Error(`SQL Server: ${r.err}`)
    },
    db: { src: 'cs_src', dst: 'cs_dst', exp: 'cs_exp' },
    table: (sch, name) => `cs_${sch}.dbo.${name}`,
    text: (x) => `CAST(${x} AS NVARCHAR(MAX))`,
    join: (xs) => (xs.length > 1 ? `CONCAT_WS('|', ${xs.map(x => `COALESCE(${x}, '<null>')`).join(', ')})` : xs.length ? `COALESCE(${xs[0]}, '<null>')` : "''"),
    rows(sch, query) {
      const r = this.run(this.db[sch], query, ['-h', '-1', '-y', '8000'])
      return r.ok ? { ok: true, rows: r.out.split('\n').map(l => l.trimEnd()).filter(l => l !== '') } : r
    },
  },
  oracle: {
    dialect: 'oracle', target: 'oracle', src: 'src', dst: '',
    // (The composed script runs as dst itself: a private temporary table
    // belongs to the user who makes it.)
    run(user, sql, { login = false } = {}) {
      const head = `SET DEFINE OFF\nSET SQLBLANKLINES ON\nSET HEADING OFF\nSET PAGESIZE 0\nSET FEEDBACK OFF\nSET LINESIZE 32767\nSET TRIMOUT ON\nSET LONG 1000000\nSET SERVEROUTPUT ON\nWHENEVER SQLERROR EXIT FAILURE ROLLBACK\n${user && !login ? `ALTER SESSION SET CURRENT_SCHEMA = ${user};\n` : ''}`
      const who = login ? `${user}/"Cs_${user}_1"` : `system/${process.env.ORACLE_PASSWORD ?? ''}`
      const res = spawnSync('docker', ['exec', '-i', 'oracle', 'sqlplus', '-s', '-L', `${who}@//localhost/FREEPDB1`],
        { input: `${head}${sql}\nEXIT SUCCESS\n`, encoding: 'utf8', maxBuffer: 1 << 28 })
      const msgs = res.stdout.split('\n').filter(l => /^(ORA|SP2|PLS)-\d+/.test(l.trim()) || /^ERROR/.test(l))
      return { ok: res.status === 0, out: res.stdout, err: msgs.slice(0, 4).join(' | ') || res.stdout.trim().split('\n').slice(-3).join(' | ') }
    },
    reset() {
      const r = this.run(null, ['src', 'dst', 'exp'].map(u => `BEGIN EXECUTE IMMEDIATE 'DROP USER ${u} CASCADE'; EXCEPTION WHEN OTHERS THEN NULL; END;\n/\nCREATE USER ${u} IDENTIFIED BY "Cs_${u}_1" QUOTA UNLIMITED ON USERS;\nGRANT CREATE SESSION, CREATE TABLE, SELECT ANY TABLE TO ${u};`).join('\n'))
      if (!r.ok) throw new Error(`Oracle: ${r.err}`)
    },
    db: { src: 'src', dst: 'dst', exp: 'exp' },
    table: (sch, name) => `${sch}.${name}`,
    text: (x) => `TO_CHAR(${x})`,
    join: (xs) => xs.map(x => `NVL(${x}, '<null>')`).join(` || '|' || `),
    rows(sch, query) {
      const r = this.run(null, `${query};`)
      return r.ok ? { ok: true, rows: r.out.split('\n').map(l => l.trimEnd()).filter(l => l !== '') } : r
    },
  },
}
let dbmsReady = {}

// The chain composed for SQL Server or Oracle, run on the first schema's
// tables and rows exported for it, gives the rows FreeFBM's run gives.
function verifyIn(key, name, ex, last) {
  const D = DBMS[key]
  const label = `${name} [${key}]`
  const first = stepEnds(s(), ex.steps[0]).from
  const out = composeExchangeSql(s(), ex, { dialect: D.dialect, sourceSchema: D.src, targetSchema: D.dst })
  if (out.error) { check(false, `${label}: composed: ${out.error}`); return }
  if (outDir) fs.writeFileSync(path.join(outDir, `${name.replace(/\W+/g, '-')}.compose.${key}.sql`), out.sql)
  const ddlOf = (id) => { const r = exportSqlDdl(s(), id, { target: D.target }); return r.sql ?? r }
  const srcSql = `${ddlOf(first)}\n${populationSql(s(), first, { dialect: D.dialect }).sql}`
  const before = s()
  const run = runExchange(s(), ex)
  if (!run.ok) return
  const broken = (run.steps.at(-1)?.issues ?? []).filter(i => i.severity !== 'warning')
  s().applyExchangeRun(run.result)
  const ddl = ddlOf(last)
  const rows = populationSql(s(), last, { dialect: D.dialect }).sql
  const model = relationalModel(s(), last)
  useOrmStore.setState(before, true)
  if (!dbmsReady[key]) dbmsReady[key] = true
  D.reset()
  const steps = [['source', 'src', srcSql], ['target tables', 'dst', ddl], ['expected rows', 'exp', `${ddl}\n${rows}`], ['composed script', 'dst', out.sql]]
  for (const [what, db, sql] of steps) {
    if (outDir && what !== 'composed script') fs.writeFileSync(path.join(outDir, `${name.replace(/\W+/g, '-')}.${db}${what === 'target tables' ? '-ddl' : ''}.${key}.sql`), sql)
    const r = D.run(D.db[db], sql, { login: what === 'composed script' })
    if (!r.ok && (what === 'expected rows' || what === 'composed script') && broken.length) { console.log(`--   ${label}: the sample rows break the last schema: ${r.err}`); return }
    if (!r.ok) { check(false, `${label}: ${key} refuses the ${what}: ${r.err}`); return }
  }
  const qi = (n) => withDialect(D.dialect, () => quoteIdent(n))
  const generatedKey = (t) => t.pk?.length === 1 && t.pk[0].generated
  const natural = (t) => (generatedKey(t) ? t.uniques.find(u => u.every(c => !c.generated && c.notNull)) : null)
  const valueOf = (sch, c, ref, depth = 0) => {
    const fk = model.fks.find(f => f.from.length === 1 && f.from[0] === c && generatedKey(f.toTable) && f.to[0] === f.toTable.pk[0])
      ?? (() => { const to = model.tables.find(t => generatedKey(t) && t.pk[0] !== c && c.vt && t.pk[0].vt === c.vt); return to && { toTable: to, to: to.pk } })()
    if (!fk || depth > 6) return D.text(ref)
    const nat = natural(fk.toTable)
    const a = `n${depth}`
    if (nat) return `(SELECT ${D.join(nat.map(n => valueOf(sch, n, `${a}.${qi(n.name)}`, depth + 1)))} FROM ${D.table(sch, qi(fk.toTable.name))} ${a} WHERE ${a}.${qi(fk.to[0].name)} = ${ref})`
    return `(${signature(sch, fk.toTable, ref, depth + 1)})`
  }
  const signature = (sch, t, ref, depth) => {
    const a = `s${depth}`
    const own = t.columns.filter(c => c !== t.pk[0]).map(c => valueOf(sch, c, `${a}.${qi(c.name)}`, depth + 1))
    const ext = model.tables.filter(u => u !== t && u.pk?.length === 1 && model.fks.some(f => f.from.length === 1 && f.from[0] === u.pk[0] && f.toTable === t))
      .flatMap(u => u.columns.filter(c => c !== u.pk[0]).map(c => `(SELECT ${valueOf(sch, c, `e.${qi(c.name)}`, depth + 1)} FROM ${D.table(sch, qi(u.name))} e WHERE e.${qi(u.pk[0].name)} = ${ref})`))
    return `SELECT ${[...own, ...ext].length ? D.join([...own, ...ext]) : "''"} FROM ${D.table(sch, qi(t.name))} ${a} WHERE ${a}.${qi(t.pk[0].name)} = ${ref}`
  }
  let bad = 0, total = 0
  for (const t of model.tables) {
    const cols = t.columns.filter(c => !(generatedKey(t) && c === t.pk[0]))
    const own = generatedKey(t) && !natural(t) ? [`(${signature('SCH', t, `r.${qi(t.pk[0].name)}`, 0)})`] : []
    const q = (sch) => `SELECT ${D.join([...own.map(x => x.replace(/\b(cs_)?SCH\b/g, (m) => (m.startsWith('cs_') ? `cs_${sch}` : sch))), ...cols.map(c => valueOf(sch, c, `r.${qi(c.name)}`))]) || "'1'"} FROM ${D.table(sch, qi(t.name))} r`
    const got = D.rows('dst', q('dst')), want = D.rows('exp', q('exp'))
    if (!got.ok || !want.ok) { check(false, `${label}: ${t.name}: ${(got.ok ? want : got).err}`); bad++; continue }
    const count = (xs) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())
    const g = count(got.rows), w = count(want.rows)
    const extra = [...g].flatMap(([x, n]) => Array(Math.max(0, n - (w.get(x) ?? 0))).fill(x))
    const missing = [...w].flatMap(([x, n]) => Array(Math.max(0, n - (g.get(x) ?? 0))).fill(x))
    total += got.rows.length
    if (extra.length || missing.length) {
      check(false, `${label}: ${t.name}: ${got.rows.length} rows, ${extra.length + missing.length} differ from FreeFBM's run`); bad++
      if (args.includes('--verbose')) console.log(`  script:  ${extra.join('\n           ')}\n  FreeFBM: ${missing.join('\n           ')}`)
    }
  }
  if (!bad) check(true, `${label}: ${model.tables.length} tables, ${total} rows, as FreeFBM runs it`)
}

// Composes the chain ex ending at schema last, and with --pg checks it.
function verify(input, label, ex, last) {
  const name = `${input.name}${label ? ` ${label}` : ''}`
  const out = composeExchangeSql(s(), ex, { sourceSchema: 'src', targetSchema: 'dst' })
  check(!out.error, `${name}: composed${out.error ? `: ${out.error}` : ''}`)
  if (out.error) return
  const left = out.notes.filter(n => /left out/.test(n))
  // A key the chain invents is found by its row's natural key: a schema
  // that drops the natural key of such a table can't be composed.
  if (left.length && left.every(n => /has no natural key to find its rows by/.test(n))) {
    console.log(`--   ${name}: not composed: ${left[0].replace(/^.*left out: /, '').replace(/\.$/, '')} (a key the chain invents)`)
    return
  }
  check(!left.length, `${name}: ${out.tables.length} tables written, ${left.length} rules left out${left.length ? `\n  ${left.join('\n  ')}` : ''}`)
  const composite = relationalModel(s(), last).tables.filter(t => t.pk?.length > 1).map(t => t.name)
  check(composite.every(n => out.tables.some(t => t.name === n)), `${name}: tables with a composite key written: ${composite.join(', ') || 'none'}`)
  if (outDir) { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, `${name.replace(/\W+/g, '-')}.compose.sql`), out.sql) }
  for (const key of dbms) verifyIn(key, name, ex, last)
  if (!pg) return
  cluster ??= startPg()
  // What FreeFBM's run of the chain gives the last schema.
  const before = s()
  const run = runExchange(s(), ex)
  check(run.ok, `${name}: FreeFBM runs the chain${run.ok ? '' : `: ${run.steps.find(x => x.error)?.error ?? run.problems?.[0]?.message ?? ''}`}`)
  if (!run.ok) return
  const broken = (run.steps.at(-1)?.issues ?? []).filter(i => i.severity !== 'warning')
  s().applyExchangeRun(run.result)
  const ddl = exportPostgresDdl(s(), last).sql ?? exportPostgresDdl(s(), last)
  const rows = populationSql(s(), last, { format: 'insert' }).sql
  const model = relationalModel(s(), last)
  useOrmStore.setState(before, true)
  const steps = [
    // (A script that makes its own database runs in this one.)
    ['source', inSchema('src', input.sql.replace(/^\s*(DROP|CREATE) DATABASE\b[^;]*;|^\\c\b.*$/gm, ''))],
    ['target tables', inSchema('dst', ddl)],
    ['expected rows', inSchema('exp', `${ddl}\n${rows}`)],
    // (Triggers of the target's assertions name its tables unqualified.)
    ['composed script', `SET search_path TO dst;\n${out.sql}`],
  ]
  for (const [what, sql] of steps) {
    const r = psql(sql)
    const err = () => r.err.trim().split('\n').filter(l => !/^(NOTICE|DETAIL|drop cascades)/.test(l.trim())).slice(0, 3).join(' | ')
    // Sample rows the last schema's constraints refuse (a transformation
    // whose assumption they break) can't be loaded, by FreeFBM or the script.
    if (!r.ok && (what === 'expected rows' || what === 'composed script') && broken.length) { console.log(`--   ${name}: the sample rows break the last schema (${issueLines(s(), broken, last)[0]?.text ?? broken[0].kind}): ${err()}`); return }
    if (!r.ok) { check(false, `${name}: PostgreSQL refuses the ${what}: ${err()}`); return }
  }
  // Rows compared with generated keys read as the natural keys of the rows
  // they name (the database numbers them its own way).
  const generatedKey = (t) => t.pk?.length === 1 && t.pk[0].generated
  const natural = (t) => (generatedKey(t) ? t.uniques.find(u => u.every(c => !c.generated && c.notNull)) : null)
  const qi = (n) => `"${n}"`
  const valueOf = (sch, c, ref, depth = 0) => {
    // (A column of a generated key's value type without a foreign key holds
    // that key too.)
    const fk = model.fks.find(f => f.from.length === 1 && f.from[0] === c && generatedKey(f.toTable) && f.to[0] === f.toTable.pk[0])
      ?? (() => { const to = model.tables.find(t => generatedKey(t) && t.pk[0] !== c && c.vt && t.pk[0].vt === c.vt); return to && { toTable: to, to: to.pk } })()
    if (!fk || depth > 6) return `${ref}::text`
    const nat = natural(fk.toTable)
    const a = `n${depth}`
    if (nat) return `(SELECT concat_ws('|', ${nat.map(n => valueOf(sch, n, `${a}.${qi(n.name)}`, depth + 1)).join(', ')}) FROM ${sch}.${qi(fk.toTable.name)} ${a} WHERE ${a}.${qi(fk.to[0].name)} = ${ref})`
    // Without a natural key, a row is what it and the rows keyed by its key
    // say (its other columns, and those of tables whose key refers to it).
    return `(${signature(sch, fk.toTable, ref, depth + 1)})`
  }
  const signature = (sch, t, ref, depth) => {
    const a = `s${depth}`
    const own = t.columns.filter(c => c !== t.pk[0]).map(c => valueOf(sch, c, `${a}.${qi(c.name)}`, depth + 1))
    const ext = model.tables.filter(u => u !== t && u.pk?.length === 1 && model.fks.some(f => f.from.length === 1 && f.from[0] === u.pk[0] && f.toTable === t))
      .flatMap(u => u.columns.filter(c => c !== u.pk[0]).map(c => `(SELECT ${valueOf(sch, c, `e.${qi(c.name)}`, depth + 1)} FROM ${sch}.${qi(u.name)} e WHERE e.${qi(u.pk[0].name)} = ${ref})`))
    return `SELECT concat_ws('|', ${[...own, ...ext].join(', ') || "''"}) FROM ${sch}.${qi(t.name)} ${a} WHERE ${a}.${qi(t.pk[0].name)} = ${ref}`
  }
  let bad = 0, total = 0
  for (const t of model.tables) {
    const cols = t.columns.filter(c => !(generatedKey(t) && c === t.pk[0]))
    // (A generated key that no natural key finds is read through the rows
    // keyed by it, the tables split off from this one.)
    const own = generatedKey(t) && !natural(t) ? [`(${signature('SCH', t, `r.${qi(t.pk[0].name)}`, 0)})`] : []
    const q = (sch) => `SELECT ${[...own.map(x => x.replaceAll('SCH', sch)), ...cols.map(c => valueOf(sch, c, `r.${qi(c.name)}`))].join(', ') || '1'} FROM ${sch}.${qi(t.name)} r`
    const diff = psql(`SELECT count(*) FROM ((${q('dst')} EXCEPT ALL ${q('exp')}) UNION ALL (${q('exp')} EXCEPT ALL ${q('dst')})) d; SELECT count(*) FROM dst.${qi(t.name)};`, ['-A', '-t'])
    if (!diff.ok) { check(false, `${name}: ${t.name}: ${diff.err.trim()}`); bad++; continue }
    const [d, n] = diff.out.trim().split('\n')
    total += Number(n)
    if (d !== '0') {
      check(false, `${name}: ${t.name}: ${n} rows, ${d} differ from FreeFBM's run`); bad++
      if (args.includes('--verbose')) console.log(`  script:  ${psql(`${q('dst')} EXCEPT ALL ${q('exp')};`, ['-A', '-t']).out.trim().split('\n').join('\n           ')}\n  FreeFBM: ${psql(`${q('exp')} EXCEPT ALL ${q('dst')};`, ['-A', '-t']).out.trim().split('\n').join('\n           ')}`)
    }
  }
  if (!bad) check(true, `${name}: ${model.tables.length} tables, ${total} rows, as FreeFBM runs it`)
}

// Ways of applying each named transformation to the relational schema: its
// options (split and absorb: each table and column they apply to).
function transformOptions(schemaId, profile = 'relational') {
  const ctx = sideContext(s(), schemaId)
  const out = []
  for (const tr of TRANSFORMATIONS.filter(x => x.profile === profile)) {
    if (only.length && !only.includes(tr.id)) continue
    let ps = []
    if (tr.options) { try { ps = tr.options(ctx).map(o => ({ ...o.params, ...(o.name ? { name: o.name } : {}) })) } catch { ps = [] } }
    else if (tr.id === 'split') {
      for (const t of ctx.tables.filter(x => x.pk?.length)) for (const c of t.columns.filter(c => !c.pk)) ps.push({ tableId: t.id, columnIds: [c.fact.id], name: `${t.name}_${c.name}`, required: false })
    } else if (tr.id === 'absorb') {
      for (const t of ctx.tables) for (const into of tr.targets(ctx, t.id)) ps.push({ fromId: t.id, intoId: into.id })
    }
    out.push({ id: tr.id, ps: ps.filter(p => { try { return !tr.check(p, ctx).length } catch { return false } }) })
  }
  return out
}

// A view from schema S to a copy of it: each table's rows by a rule over
// S's table (in every other table nothing refers to, only the rows whose
// first nullable column is filled in), and each column by a rule that finds
// the row of S by key.
function copyView(S) {
  const c = cloneSchema(s(), S, `${s().schemas.find(x => x.id === S).name} (view)`)
  useOrmStore.setState(st => ({
    schemas: [...st.schemas, c.schema],
    objectTypes: [...st.objectTypes, ...c.objectTypes], facts: [...st.facts, ...c.facts],
    subtypes: [...st.subtypes, ...c.subtypes], constraints: [...st.constraints, ...c.constraints],
  }))
  const T = c.schema.id, to = (id) => c.idMap.get(id)
  const viewId = s().addView(S, T, 'Copy')
  const model = relationalModel(s(), S)
  let n = 0
  const v = (typeId) => ({ id: `x${++n}`, typeId })
  const ex = (vs, body) => vs.reduceRight((b, x) => ({ t: 'exists', v: x, body: b }), body)
  const and = (...args) => ({ t: 'and', args })
  const fact = (col, row, val) => { const args = []; args[col.t] = row; args[col.v] = val; return { t: 'fact', factId: col.fact.id, args } }
  const eq = (a, b) => ({ t: 'vcmp', op: '≈', left: { t: 'var', id: a }, right: { t: 'var', id: b } })
  model.tables.forEach((t, ti) => {
    if (!t.pk?.length) return
    const parts = referenceParts(to(t.id), s())
    if (!parts) return
    const keyOf = (p) => model.columnByFact.get([...c.idMap].find(([, b]) => b === p.factId)?.[0])
    const r = v(t.id)
    const keys = parts.map(p => ({ p, col: keyOf(p), x: v(keyOf(p).vt.id) }))
    // (Not in a table other tables refer to: their rows would refer to rows
    // left out.)
    const filled = ti % 2 && !model.fks.some(f => f.toTable === t) ? t.columns.find(col => !col.notNull && !col.pk) : null
    const w0 = filled && v(filled.vt.id)
    const rowBody = ex([r, ...keys.map(k => k.x), ...(w0 ? [w0] : [])], and(...keys.flatMap(k => [fact(k.col, r.id, k.x.id), eq(k.x.id, k.p.id)]), ...(w0 ? [fact(filled, r.id, w0.id)] : [])))
    const tr = s().addViewRule(viewId, { typeId: to(t.id) }, { open: false })
    s().updateViewRule(viewId, tr, { name: t.name, rule: rowBody })
    for (const col of t.columns.filter(x => !t.pk.includes(x))) {
      const f2 = s().facts.find(f => f.id === to(col.fact.id))
      const rowRole = `role:${f2.roles[col.t].id}`, valRole = `role:${f2.roles[col.v].id}`
      const r2 = v(t.id), w = v(col.vt.id)
      const ks = parts.map(p => ({ p, col: keyOf(p), x: v(keyOf(p).vt.id), y: v(p.typeId) }))
      const kp = (k) => { const args = []; args[k.p.entityRoleIndex] = rowRole; args[k.p.roleIndex] = k.y.id; return { t: 'fact', factId: k.p.factId, args } }
      // (Its variables are the rule's extra variables, solved with the
      // roles; an entity with a reference mode is the value it is
      // identified by.)
      const one = ks.length === 1 && ks[0].p.refMode
      const extraVars = one ? [r2, w, ks[0].x] : [r2, w, ...ks.flatMap(k => [k.x, k.y])]
      const body = one
        ? and(fact(col, r2.id, w.id), eq(w.id, valRole), fact(ks[0].col, r2.id, ks[0].x.id), eq(ks[0].x.id, rowRole))
        : and(fact(col, r2.id, w.id), eq(w.id, valRole), ...ks.flatMap(k => [kp(k), fact(k.col, r2.id, k.x.id), eq(k.x.id, k.y.id)]))
      const fr = s().addViewRule(viewId, { factId: f2.id }, { open: false })
      s().updateViewRule(viewId, fr, { name: `${t.name}.${col.name}`, rule: { body, extraVars, terms: {} } })
    }
  })
  return { viewId, schemaId: T }
}

// A view from schema S (SAMPLE's tables) to AGG_TARGET with aggregates.
function aggView(S) {
  const { schemaId: T } = s().importPostgresDdl(AGG_TARGET, 'agg target')
  const ms = relationalModel(s(), S), mt = relationalModel(s(), T)
  const col = (m, t, c) => m.tables.find(x => x.name === t).columns.find(x => x.name === c)
  const viewId = s().addView(S, T, 'Aggregates')
  let n = 0
  const v = (typeId) => ({ id: `a${++n}`, typeId })
  const ex = (vs, body) => vs.reduceRight((b, x) => ({ t: 'exists', v: x, body: b }), body)
  const and = (...args) => ({ t: 'and', args })
  const fact = (c, row, val) => { const args = []; args[c.t] = row; args[c.v] = val; return { t: 'fact', factId: c.fact.id, args } }
  const eq = (a, b) => ({ t: 'vcmp', op: '≈', left: { t: 'var', id: a }, right: { t: 'var', id: b } })
  const vt = (t, c) => col(ms, t, c).vt.id
  const stats = mt.tables.find(t => t.name === 'course_stats')
  const parts = referenceParts(stats.id, s())
  // The rows: one per course.
  const cr = v(ms.tables.find(t => t.name === 'course').id), cx = v(vt('course', 'code'))
  const tr = s().addViewRule(viewId, { typeId: stats.id }, { open: false })
  s().updateViewRule(viewId, tr, { name: 'course_stats', rule: ex([cr, cx], and(fact(col(ms, 'course', 'code'), cr.id, cx.id), eq(cx.id, parts[0].id))) })
  const sectionT = ms.tables.find(t => t.name === 'section').id, roomT = ms.tables.find(t => t.name === 'room').id
  // A section of the course (row sr) and, for capacities, its room's.
  const sectionOf = (sr, code) => fact(col(ms, 'section', 'code'), sr.id, code)
  const capacityOf = (sr, cap) => {
    const b = v(vt('section', 'building')), nn = v(vt('section', 'number')), rr = v(roomT), b2 = v(vt('room', 'building')), n2 = v(vt('room', 'number'))
    return ex([b, nn, rr, b2, n2], and(fact(col(ms, 'section', 'building'), sr.id, b.id), fact(col(ms, 'section', 'number'), sr.id, nn.id),
      fact(col(ms, 'room', 'building'), rr.id, b2.id), eq(b2.id, b.id), fact(col(ms, 'room', 'number'), rr.id, n2.id), eq(n2.id, nn.id),
      fact(col(ms, 'room', 'capacity'), rr.id, cap.id)))
  }
  const aggs = {
    n_sections: (code) => { const sr = v(sectionT), c = v(vt('section', 'code')); return { t: 'agg', fn: 'count', distinct: false, vars: [sr], cond: ex([c], and(sectionOf(sr, c.id), eq(c.id, code))) } },
    total_capacity: (code) => { const sr = v(sectionT), c = v(vt('section', 'code')), cap = v(vt('room', 'capacity')); return { t: 'agg', fn: 'sum', distinct: false, vars: [sr, cap], cond: and(ex([c], and(sectionOf(sr, c.id), eq(c.id, code))), capacityOf(sr, cap)), term: { t: 'var', id: cap.id } } },
    max_capacity: (code) => { const sr = v(sectionT), c = v(vt('section', 'code')), cap = v(vt('room', 'capacity')); return { t: 'agg', fn: 'max', distinct: false, vars: [sr, cap], cond: and(ex([c], and(sectionOf(sr, c.id), eq(c.id, code))), capacityOf(sr, cap)), term: { t: 'var', id: cap.id } } },
    first_year: (code) => { const sr = v(sectionT), c = v(vt('section', 'code')), y = v(vt('section', 'year')); return { t: 'agg', fn: 'min', distinct: false, vars: [sr, y], cond: and(ex([c], and(sectionOf(sr, c.id), eq(c.id, code))), fact(col(ms, 'section', 'year'), sr.id, y.id)), term: { t: 'var', id: y.id } } },
    n_students: (code) => { const i = v(vt('takes', 'id')), tk = v(ms.tables.find(t => t.name === 'takes').id), c = v(vt('takes', 'code')); return { t: 'agg', fn: 'count', distinct: false, vars: [i], cond: ex([tk, c], and(fact(col(ms, 'takes', 'id'), tk.id, i.id), fact(col(ms, 'takes', 'code'), tk.id, c.id), eq(c.id, code))) } },
  }
  for (const [name, mk] of Object.entries(aggs)) {
    const c = col(mt, 'course_stats', name), f = s().facts.find(x => x.id === c.fact.id)
    const rowRole = `role:${f.roles[c.t].id}`
    const r2 = v(ms.tables.find(t => t.name === 'course').id), x = v(vt('course', 'code'))
    const body = and(fact(col(ms, 'course', 'code'), r2.id, x.id), eq(x.id, rowRole))
    const fr = s().addViewRule(viewId, { factId: f.id }, { open: false })
    s().updateViewRule(viewId, fr, { name: `course_stats.${name}`, rule: { body, extraVars: [r2, x], terms: { [f.roles[c.v].id]: mk(x.id) } } })
  }
  return { viewId, schemaId: T }
}

// A mapping from schema S (SAMPLE's tables) to OPT_TARGET by hand-written
// rules with optional parts on both sides.
function optMapping(S) {
  const { schemaId: T } = s().importPostgresDdl(OPT_TARGET, 'opt target')
  const cs = sideContext(s(), S), ct = sideContext(s(), T)
  const tab = (ctx, name) => ctx.tables.find(t => t.name === name)
  const col = (t, name) => t.columns.find(c => c.name === name).fact.id
  const row = (ctx, name, args) => {
    const t = tab(ctx, name)
    return { t: 'rel', tableId: t.id, args: Object.fromEntries(Object.entries(args).map(([c, a]) => [col(t, c), typeof a === 'string' ? { k: 'fv', y: a } : a])) }
  }
  const opt = (y) => ({ k: 'opt', y })
  const and = (...args) => ({ t: 'and', args })
  const id = s().addMapping(S, T, 'Optional parts')
  const rules = [
    { name: 'section_info', source: and(
      row(cs, 'section', { code: 'c', term: 't', year: 'y', building: opt('b'), number: opt('n') }),
      row(cs, 'course', { code: 'c', title: 'ti' }),
      { t: 'opt', y: 'cap', body: row(cs, 'room', { building: 'b', number: 'n', capacity: 'cap' }) }),
    target: row(ct, 'section_info', { code: 'c', term: 't', year: 'y', title: 'ti', building: opt('b'), number: opt('n'), capacity: opt('cap') }) },
    { name: 'student_grade', source: and(
      row(cs, 'takes', { id: 'i', code: 'c', term: 't', year: 'y', grade: opt('g') }),
      row(cs, 'student', { id: 'i', name: 'nm' })),
    target: row(ct, 'student_grade', { id: 'i', code: 'c', term: 't', year: 'y', name: 'nm', grade: opt('g') }) },
  ]
  for (const r of rules) {
    const rid = s().addMappingRule(id)
    s().updateMappingRule(id, rid, r)
  }
  return { mappingId: id, schemaId: T }
}

for (const input of inputs) {
  useOrmStore.setState(initial, true)
  const { schemaId: first } = s().importPostgresDdl(input.sql, input.name)
  if (withOpt && input.name === 'sample') {
    const at = s()
    const { mappingId, schemaId } = optMapping(first)
    verify(input, 'optional parts', { id: 'ex', name: 'opt', steps: [{ mappingId, direction: 'forward' }] }, schemaId)
    useOrmStore.setState(at, true)
  }
  s().guessOrmFromRelational(first)
  const guess = s().mappings.at(-1)
  s().generateRelationalFromOrm(guess.targetSchemaId, { surrogates: process.env.SURR ?? 'never' })
  const gen = s().mappings.at(-1)
  if (withAgg && input.name === 'sample') {
    // A view of aggregates over the tables, and the same behind Guess's
    // mapping there and back, and behind the generated tables (so its
    // queries are rewritten through steps).
    const at = s()
    const { viewId, schemaId } = aggView(first)
    const g = (m, direction) => ({ mappingId: m.id, direction })
    const view = { mappingId: viewId, direction: 'forward' }
    verify(input, 'aggregates', { id: 'ex', name: 'agg', steps: [view] }, schemaId)
    verify(input, 'aggregates through ORM2', { id: 'ex', name: 'agg2', steps: [g(guess, 'forward'), g(guess, 'backward'), view] }, schemaId)
    verify(input, 'aggregates through the generated tables', { id: 'ex', name: 'agg3', steps: [g(guess, 'forward'), g(gen, 'forward'), g(gen, 'backward'), g(guess, 'backward'), view] }, schemaId)
    useOrmStore.setState(at, true)
  }
  const base = [{ mappingId: guess.id, direction: 'forward' }, { mappingId: gen.id, direction: 'forward' }]
  verify(input, '', { id: 'ex', name: 'there and back', steps: base }, gen.targetSchemaId)
  if (withViews) {
    const at = s()
    const { viewId, schemaId } = copyView(gen.targetSchemaId)
    verify(input, '+ view', { id: 'ex', name: 'view', steps: [...base, { mappingId: viewId, direction: 'forward' }] }, schemaId)
    useOrmStore.setState(at, true)
  }
  if (ormTransforms) {
    // Each named transformation of the ORM2 schema Guess makes as a step in
    // between, then Generate tables from the new version.
    const at = s()
    for (const { id, ps } of transformOptions(guess.targetSchemaId, 'orm2')) {
      let done = 0, last = null
      for (const p of ps) {
        if (done >= perTransform) break
        useOrmStore.setState(at, true)
        const r = s().transformSchema(guess.targetSchemaId, id, p)
        if (r?.error) { last = r.error; continue }
        done++
        s().generateRelationalFromOrm(r.schemaId, { surrogates: process.env.SURR ?? 'never' })
        const gen2 = s().mappings.at(-1)
        const what = p.typeId ?? p.factId ?? p.subtypeId ?? ''
        const name = (s().objectTypes.find(o => o.id === what) ?? s().facts.find(f => f.id === what))?.name ?? (s().facts.find(f => f.id === what) ? 'fact type' : '')
        verify(input, `+ ORM2 ${id}${name ? ` ${name}` : ''}`, { id: 'ex', name: id, steps: [{ mappingId: guess.id, direction: 'forward' }, { mappingId: r.mappingId, direction: 'forward' }, { mappingId: gen2.id, direction: 'forward' }] }, gen2.targetSchemaId)
      }
      if (!done) console.log(`--   ${input.name} + ORM2 ${id}: does not apply${last ? ` (${last})` : ''}`)
    }
    useOrmStore.setState(at, true)
  }
  if (!transforms) continue
  // Each named transformation of the last schema as a further step.
  const at = s()
  for (const { id, ps } of transformOptions(gen.targetSchemaId)) {
    let done = 0, last = null
    for (const p of ps) {
      if (done >= perTransform) break
      useOrmStore.setState(at, true)
      const r = s().transformSchema(gen.targetSchemaId, id, p)
      if (r?.error) { last = r.error; continue }
      done++
      const what = p.tableId ? sideContext(at, gen.targetSchemaId).tableById.get(p.tableId)?.name : p.fromId ? sideContext(at, gen.targetSchemaId).tableById.get(p.fromId)?.name : ''
      verify(input, `+ ${id}${what ? ` ${what}` : ''}${(p.columnIds ?? (p.columnId ? [p.columnId] : [])).length ? `.${(p.columnIds ?? [p.columnId]).map(c => sideContext(at, gen.targetSchemaId).tables.flatMap(t => t.columns).find(x => x.fact.id === c)?.name ?? '').join(',')}` : ''}`, { id: 'ex', name: id, steps: [...base, { mappingId: r.mappingId, direction: 'forward' }] }, r.schemaId)
    }
    if (!done) console.log(`--   ${input.name} + ${id}: does not apply${last ? ` (${last})` : ''}`)
  }
}
await server.close()
process.exit(failed ? 1 : 0)
