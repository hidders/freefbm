// Carrying a closure over a type with a composite identifier through Rmap:
// the sample's Term (Season, AcademicYear) gets a ring fact type "Term
// precedes Term" with an acyclic ring constraint; Generate tables with "Keep
// every constraint" must carry it as a closure over (season, year) tuples
// and write it as SQL.
//   node scripts/tuple-closure-check.mjs
import fs from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { exportPostgresDdl } = await load('/src/relational/ddlExport.js')
const { exportSqlDdl } = await load('/src/relational/sqlExport.js')
const { tcArity } = await load('/src/logic/formula.js')
const store = () => useOrmStore.getState()

const model = JSON.parse(fs.readFileSync(new URL('../src/data/sample.ffbm', import.meta.url), 'utf8'))
const S = model.schema.schemas.find(s => s.profile === 'orm2').id
const term = model.schema.objectTypes.find(o => o.name === 'Term').id
const prereq = model.schema.factTypes.find(f => f.id === 'f_prereq')
const ring = model.schema.externalConstraints.find(c => c.id === 'c_prereqRing')
model.schema.factTypes.push({
  ...prereq, id: 'f_precedes', readingParts: ['', 'precedes', ''],
  roles: prereq.roles.map((r, i) => ({ ...r, id: `prec${i}`, objectTypeId: term })),
  uniqueness: [{ id: 'prec_u', roles: [0, 1] }], internalFrequency: [], implicitLinks: [],
})
model.schema.externalConstraints.push({
  ...ring, id: 'c_precedesRing', ringTypes: ['acyclic'],
  sequences: [[{ kind: 'role', factId: 'f_precedes', roleIndex: 0 }, { kind: 'role', factId: 'f_precedes', roleIndex: 1 }]],
  queries: [],
})
model.factPopulations.f_precedes = [[['Autumn', '2025'], ['Winter', '2025']], [['Winter', '2025'], ['Spring', '2026']]]

let failed = 0
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++ }

store().loadModel(model, null)
store().generateRelationalFromOrm(S, { diagrams: false, assertions: true })
const st = store()
const T = st.mappings.at(-1).targetSchemaId
const carried = st.constraints.filter(c => c.schemaId === T && c.carriedFrom?.key?.includes('c_precedesRing'))
const tcs = []
const walk = (n) => { if (!n || typeof n !== 'object') return; if (n.t === 'tc') tcs.push(n); Object.values(n).forEach(walk) }
carried.forEach(c => walk(c.rule))
check(carried.length > 0, `the acyclic ring is carried (${carried.length} constraint${carried.length === 1 ? '' : 's'})`)
check(tcs.some(n => tcArity(n) === 2), `as a closure over (season, year) tuples (${tcs.map(n => tcArity(n)).join(', ') || 'none'})`)
const unc = (st.schemas.find(s => s.id === T)?.uncarried ?? []).filter(u => u.key?.includes('c_precedesRing'))
check(!unc.length, `nothing left uncarried${unc.length ? `: ${unc.map(u => u.reason).join('; ')}` : ''}`)
const { sql } = exportPostgresDdl(st, T)
const rec = sql.split('\n').filter(l => /WITH RECURSIVE/.test(l))
check(rec.some(l => /tc\d+\(r1, r2\)/.test(l)), 'the SQL closes over two columns')
// SQL Server hoists the recursive CTE to the top of its trigger's query;
// Oracle cannot correlate a recursive WITH, so it says so and keeps an audit.
const ms = exportSqlDdl(st, T, { target: 'sqlserver' }).sql
check(/tc\d+\(s1, s2, r1, r2, tc\d+_path\)/.test(ms), 'SQL Server closes over two columns, with a path column')
const ora = exportSqlDdl(st, T, { target: 'oracle' })
check(typeof ora.sql === 'string', 'Oracle writes its script')
if (process.argv.includes('--verbose')) { for (const c of carried) console.log(JSON.stringify(c.rule)); console.log(rec.join('\n')) }
await server.close()
process.exit(failed ? 1 : 0)
