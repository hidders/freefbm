// Guess ORM2 with a type column: a nullable column filled only for one value
// moves to that value's (fully derived) subtype. Checks that constraint
// accounting sees what that says: without a CHECK tying the column to the
// value the membership of the subtype's role is lost (and its translation is
// that CHECK), with one the mapping is equivalent.
//   node scripts/guess-subtypes-check.mjs
import { createServer } from 'vite'

const TABLE = (checks) => `CREATE TABLE employee (
  emp_nr integer PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('salaried', 'hourly')),
  salary numeric,
  rate numeric${checks ? `,
  CHECK (salary IS NULL OR kind = 'salaried'),
  CHECK (rate IS NULL OR kind = 'hourly')` : ''}
);
INSERT INTO employee VALUES (1, 'Ann', 'salaried', 5000, NULL);
INSERT INTO employee VALUES (2, 'Bob', 'hourly', NULL, 20);
INSERT INTO employee VALUES (3, 'Cy', 'salaried', 6000, NULL);
`

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { accountingSteps } = await load('/src/mapping/accounting.js')
const { equivalence } = await load('/src/mapping/equivalence.js')
const { proposeTranslation } = await load('/src/mapping/translate.js')
const { formulaToString } = await load('/src/logic/renderFormula.js')
const { makeContext } = await load('/src/logic/constraintFormulas.js')
const s = () => useOrmStore.getState()
const initial = s()

let failed = 0
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++ }

for (const checks of [false, true]) {
  useOrmStore.setState(initial, true)
  const { schemaId } = s().importPostgresDdl(TABLE(checks), 'employee')
  s().guessOrmFromRelational(schemaId)
  const st = s()
  const m = st.mappings.at(-1)
  const subs = st.objectTypes.filter(o => o.schemaId === m.targetSchemaId && o.derivation === 'derived').map(o => o.name).sort()
  check(subs.join() === 'HourlyEmployee,SalariedEmployee', `${checks ? 'with' : 'without'} CHECKs: subtypes ${subs.join(', ')}`)
  const g = accountingSteps(st, m)
  let r
  do r = g.next(); while (!r.done)
  const member = r.value.sides.target.filter(x => x.key.includes(':member:'))
  check(member.length === 2, `${member.length} membership entries`)
  const want = checks ? ['implied', 'native'] : ['lost']
  check(member.every(x => want.includes(x.status)), `memberships ${member.map(x => x.status).join(', ')}`)
  if (!checks) {
    const p = proposeTranslation(st, m, member[0], 'target')
    const text = p.entry?.formula ? formulaToString(p.entry.formula, p.ctx) : String(p.error)
    check(['native', 'implied'].includes(p.status) && /salaried|hourly/.test(JSON.stringify(p.rule)), `translation ${p.status}: ${text}`)
  }
  const eq = equivalence(st, m)
  check(eq.verdict === (checks ? 'equivalent' : 'not'), `equivalence ${eq.verdict}`)
}
await server.close()
process.exit(failed ? 1 : 0)
