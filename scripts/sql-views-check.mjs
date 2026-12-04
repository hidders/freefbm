// Runs Generate tables' SQL in a DBMS: for each ORM2 model (.ffbm, e.g. the
// seeds rmap-property-check.mjs --save writes), Generate tables with "Keep
// every constraint", the DDL for the target (views, CHECKs, assertions as
// triggers), the image's rows (populationSql), and then
//   - the DBMS accepts the rows, and each view gives the rows FreeFBM
//     derives (tableRecords, values compared as numbers and truth values);
//   - each of --mutations K changed images (a row deleted, a column's value
//     changed to another row's or NULL) is accepted exactly when FreeFBM
//     finds it legal (resultIssues). An illegal one the DBMS accepts is
//     listed as a note when the export says some constraint is not (fully)
//     enforced, else as a failure.
//
//   node scripts/sql-views-check.mjs --mysql|--sqlite|--mssql|--oracle
//        [--surrogates never|composite|always] [--mutations K] [--out DIR] [--verbose]
//        file.ffbm …
// (The DBMSs as in compose-sql-check.mjs: scripts/lib/dbms.mjs.)
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'vite'
import { DBMS, DOCKER_HELP } from './lib/dbms.mjs'

const args = process.argv.slice(2)
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt }
if (args.includes('--help') || !args.length) {
  console.log(`node scripts/sql-views-check.mjs --mysql|--sqlite|--mssql|--oracle [--surrogates never|composite|always] [--mutations K] [--verbose] file.ffbm …\n${DOCKER_HELP}`)
  process.exit(0)
}
const keys = ['mysql', 'sqlite', 'mssql', 'oracle'].filter(k => args.includes(`--${k}`))
if (!keys.length) { console.error('name a DBMS: --mysql, --sqlite, --mssql or --oracle'); process.exit(2) }
const SUR = opt('surrogates', 'never')
const MUT = Number(opt('mutations', 6))
const verbose = args.includes('--verbose')
const outDir = opt('out', null)
const valued = new Set(['surrogates', 'mutations', 'out'])
const files = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && valued.has(args[i - 1].slice(2))))

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { resultIssues } = await load('/src/mapping/exchanges.js')
const { exportSqlDdl } = await load('/src/relational/sqlExport.js')
const { populationSql } = await load('/src/relational/populationSql.js')
const { relationalModel } = await load('/src/relational/relationalModel.js')
const { withDialect, quoteIdent } = await load('/src/relational/sqlNames.js')
const { tableShape, tableRecords, withRecord, withoutRecord } = await load('/src/relational/records.js')
const store = () => useOrmStore.getState()

// Reproducible choices.
function rng(seed) {
  let s = (seed * 2654435761) % 2147483648 || 1
  const r = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
  r.pick = (xs) => xs[Math.floor(r() * xs.length)]
  return r
}
const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i
const norm = (v, bool) => {
  if (v == null || v === '' || v === '<null>') return ''
  const s = String(v)
  // (Oracle 23's BOOLEAN reads as TRUE/FALSE.)
  const b = s.toLowerCase()
  if (bool || b === 'true' || b === 'false') return ['true', 't', '1'].includes(b) ? 't' : ['false', 'f', '0'].includes(b) ? 'f' : s
  return NUMERIC.test(s) ? String(Number(s)) : s
}
const sqlOf = (r) => (typeof r === 'string' ? r : r.sql)
// (As P5 of rmap-property-check.mjs: a semi-derived view adds its rule's
// rows itself, and a computed column without a value is NULL.)
const issuesOf = (st, T) => {
  const k = (x) => JSON.stringify(x)
  const contradicts = (i) => {
    const f = st.facts.find(x => x.id === i.factId)
    const stored = st.factPopulations?.[i.factId] ?? []
    return (f?.uniqueness ?? []).some(u => u.roles.length === 1 && stored.some(t => k(t[u.roles[0]]) === k(i.tuple?.[u.roles[0]]) && k(t) !== k(i.tuple)))
  }
  // (Nor is a value left over in its value type when its row goes.)
  const vt = (id) => st.objectTypes.find(o => o.id === id)?.kind === 'value'
  return resultIssues(st, T).filter(i => i.kind !== 'derivedFactUndefined' && (i.kind !== 'semiDerivedMissing' || contradicts(i)) && !(i.kind === 'nonIndependentNotPlaying' && vt(i.otId)))
}

let fails = 0, notes = 0, oks = 0
const say = (kind, text) => { if (kind === 'FAIL') fails++; else if (kind === 'note') notes++; else oks++; if (kind !== 'ok' || verbose) console.log(`${kind === 'ok' ? 'ok  ' : kind} ${text}`) }

for (const file of files) {
  const name = path.basename(file, '.ffbm')
  store().loadModel(JSON.parse(fs.readFileSync(file, 'utf8')), null)
  const S = store().schemas.find(s => s.profile !== 'relational')?.id
  if (!S) { say('--', `${name}: no ORM2 schema`); continue }
  try {
    store().generateRelationalFromOrm(S, { diagrams: false, assertions: true, surrogates: SUR, overrides: {} })
  } catch (e) { say('FAIL', `${name}: Generate tables: ${e.message}`); continue }
  const st = store()
  const T = st.mappings.at(-1)?.targetSchemaId
  if (!T || T === S) { say('FAIL', `${name}: Generate tables made no schema`); continue }
  const model = relationalModel(st, T)
  for (const key of keys) {
    const D = DBMS[key]
    const tag = `${name} [${key}]`
    const exp = exportSqlDdl(st, T, { target: D.target })
    const ddl = sqlOf(exp)
    const loose = (exp.plan?.items ?? exp.plan ?? []).filter?.(p => p.status && p.status !== 'enforced') ?? []
    const rowsOf = (state) => sqlOf(populationSql(state, T, { format: 'insert', dialect: D.dialect }))
    const fresh = (state) => {
      D.reset()
      const made = D.run(D.db.dst, ddl)
      if (!made.ok) return { stage: 'DDL', ...made }
      return { stage: 'rows', ...D.run(D.db.dst, rowsOf(state)) }
    }
    if (outDir) save(name, key, ddl, rowsOf(st))
    const first = fresh(st)
    if (!first.ok) {
      say('FAIL', `${tag}: ${first.stage === 'DDL' ? 'the DDL is refused' : "the image's rows are refused"}: ${first.err}`)
      continue
    }
    // Each view's rows.
    let views = 0
    for (const t of model.tables) {
      const shape = tableShape(st, T, t.id)
      if (!shape || !(shape.derivedRows || shape.columns.some(c => c.derived))) continue
      views++
      const cols = shape.columns
      const bools = cols.map(c => c.type === 'boolean')
      const want = tableRecords(st, shape).map(rec => JSON.stringify(cols.map((c, i) => norm(rec.values[c.factId], bools[i])))).sort()
      const query = withDialect(D.dialect, () => `SELECT ${D.join(cols.map(c => D.text(quoteIdent(c.name))))} FROM ${quoteIdent(t.name)}`)
      const res = D.rows('dst', query)
      if (!res.ok) { say('FAIL', `${tag}: the view ${t.name} can't be read: ${res.err}`); continue }
      const got = res.rows.map(l => JSON.stringify(l.split('|').map((v, i) => norm(v, bools[i])))).sort()
      const missing = want.filter(x => !got.includes(x)), extra = got.filter(x => !want.includes(x))
      if (missing.length || extra.length) say('FAIL', `${tag}: the view ${t.name} gives other rows than FreeFBM derives (${cols.map(c => c.name).join(', ')}):${missing.length ? ` missing ${missing.slice(0, 2).join(' ')}` : ''}${extra.length ? ` extra ${extra.slice(0, 2).join(' ')}` : ''}`)
    }
    // Changed images.
    const r = rng([...name].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 100000)
    const stored = model.tables.map(t => tableShape(st, T, t.id)).filter(s => s && !s.readOnly)
    let legal = 0, illegal = 0
    for (let k = 0; k < MUT && stored.length; k++) {
      const shape = r.pick(stored)
      const recs = tableRecords(st, shape)
      if (!recs.length) continue
      const rec = r.pick(recs)
      const cols = shape.columns.filter(c => !c.pk && !c.derived)
      let change, desc
      if (!cols.length || r() < 0.4) { change = withoutRecord(st, shape, rec.cell); desc = `row ${rec.id} of ${shape.table.name} deleted` } else {
        const c = r.pick(cols)
        const others = [...new Set(recs.map(x => x.values[c.factId]).filter(v => v != null && v !== rec.values[c.factId]))]
        const v = others.length && r() < 0.7 ? r.pick(others) : null
        change = withRecord(st, shape, rec.cell, { ...rec.values, [c.factId]: v })
        desc = `${shape.table.name}.${c.name} of row ${rec.id} set to ${v ?? 'NULL'}`
      }
      if (change.error) continue
      const st2 = { ...st, populations: change.populations, factPopulations: change.factPopulations }
      const iss = issuesOf(st2, T)
      const res = fresh(st2)
      if (res.stage === 'DDL') { say('FAIL', `${tag}: the DDL is refused: ${res.err}`); break }
      if (!iss.length) {
        legal++
        if (!res.ok && outDir) fs.writeFileSync(path.join(outDir, `${name}.${key}.change${k}.rows.sql`), rowsOf(st2))
        if (!res.ok) say('FAIL', `${tag}: a legal image is refused (${desc}): ${res.err}`)
      } else {
        illegal++
        const why = iss.slice(0, 2).map(i => i.message ?? i.kind).join('; ')
        if (res.ok && outDir) fs.writeFileSync(path.join(outDir, `${name}.${key}.change${k}.rows.sql`), rowsOf(st2))
        if (res.ok) say(loose.length ? 'note' : 'FAIL', `${tag}: an illegal image is accepted (${desc}: ${why})${loose.length ? ` (${loose.length} constraints not fully enforced)` : ''}`)
      }
    }
    say('ok', `${tag}: ${model.tables.length} tables, ${views} views, ${legal} legal and ${illegal} illegal changes`)
  }
}
function save(name, key, ddl, rows) {
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, `${name}.${key}.ddl.sql`), ddl)
  fs.writeFileSync(path.join(outDir, `${name}.${key}.rows.sql`), rows)
}
console.log(`${oks} ok, ${notes} notes, ${fails} failures`)
await server.close()
process.exit(fails ? 1 : 0)
