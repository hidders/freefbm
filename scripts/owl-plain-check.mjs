// Import of plain OWL ontologies (stage 5b of the OWL plan): each Turtle file
// is imported as FreeFBM would (src/import/owl.js, which hands an ontology
// without ffbm: annotations to src/import/owlPlain.js), with its individuals
// as the sample population, and the result is reported: the import log, the
// schema's elements, its constraints as sentences, the validation problems
// and the population problems. With --strip, each .ffbm or .orm file is first
// exported and stripped of everything FreeFBM writes for itself (ffbm:
// annotations, axiom annotations, shapes), so that its plain reading is tested.
//
//   node scripts/owl-plain-check.mjs [--strip] [--data] [--quiet] file.ttl|file.ffbm …
import { createServer } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? (args.splice(i, 1), true) : false }
const strip = flag('--strip'), withData = flag('--data'), quiet = flag('--quiet')
const files = args.length ? args : [path.join(root, 'tests/export/fixtures/university-plain.ttl')]
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
const server = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { importOwl, parseTurtle } = await load('/src/import/owl.js')
const { plainDataPopulation, withEntailedFacts } = await load('/src/import/owlPlain.js')
const { exportOwl } = await load('/src/export/owl.js')
const { formalise } = await load('/src/logic/constraintFormulas.js')
const { verbalise } = await load('/src/verbalisation/engine.js')
const { english } = await load('/src/verbalisation/languages/index.js')
const { runValidation } = await load('/src/utils/validation.js')
const { computePopulationIssues } = await load('/src/utils/populationValidation.js')
const { withDerivedPopulations, semiDerivedPopulationIssues, derivedFactPopulationIssues, formulaConstraintPopulationIssues } = await load('/src/logic/derivedPopulation.js')
const { openModelFile } = await load('/src/import/openModelFile.js').catch(() => ({}))

// a Turtle text without what FreeFBM writes for itself
async function stripped(file) {
  const { Writer } = await import('n3')
  const FFBM = 'https://freefbm.org/ns/owl#', OWL = 'http://www.w3.org/2002/07/owl#'
  const strip = (quads) => {
    const axiomNodes = new Set(quads.filter(q => q.predicate.value.endsWith('#type') && q.object.value === `${OWL}Axiom`).map(q => q.subject.value))
    const keep = quads.filter(q => !q.predicate.value.startsWith(FFBM) && !q.subject.value.startsWith(FFBM) && !q.object.value?.startsWith?.(FFBM) && !axiomNodes.has(q.subject.value)
      && !q.predicate.value.endsWith('#imports'))
    return new Promise((res, rej) => { const w = new Writer(); w.addQuads(keep); w.end((e, t) => e ? rej(e) : res(t)) })
  }
  if (file.endsWith('.ttl')) return strip(parseTurtle(fs.readFileSync(file, 'utf8')).quads)
  const store = useOrmStore.getState()
  const text = fs.readFileSync(file, 'utf8')
  store.loadModel(JSON.parse(text), file)
  const s = useOrmStore.getState()
  const r = exportOwl(s, { schemaId: s.schemas[0].id, name: path.basename(file).replace(/\.\w+$/, ''), data: withData })
  return strip([...parseTurtle(r.ttl).quads, ...(withData && r.data ? parseTurtle(r.data).quads : [])])
}

const allIssues = (s) => [...computePopulationIssues(withDerivedPopulations(s)), ...semiDerivedPopulationIssues(s), ...derivedFactPopulationIssues(s), ...formulaConstraintPopulationIssues(s)]
let failures = 0
for (const file of files) {
  const ttl = strip ? await stripped(file) : fs.readFileSync(file, 'utf8')
  const name = path.basename(file)
  const res = importOwl({ ontology: ttl })
  if (!res.plain) { console.log(`${name}: not read as a plain ontology`); failures++; continue }
  const store = useOrmStore.getState()
  store.loadModel(res.data, null)
  let s = useOrmStore.getState()
  const pop = plainDataPopulation(s, s.schemas[0].id, parseTurtle(ttl).quads, res.plain, res.name)
  store.loadModel({ ...res.data, populations: pop.populations, factPopulations: pop.factPopulations, subtypeMappings: pop.subtypeMappings, nestedEntityMappings: pop.nestedEntityMappings }, null)
  s = useOrmStore.getState()
  const ent = withEntailedFacts(s)
  if (ent.added) { useOrmStore.setState({ factPopulations: ent.factPopulations }); s = useOrmStore.getState(); pop.notes.push(`${ent.added} facts added as the rules entail them.`) }
  console.log(`\n══ ${name}`)
  for (const e of [...res.log, ...pop.notes.map(text => ({ level: 'warn', text }))]) console.log(`  ${e.level === 'warn' ? '!' : '·'} ${e.text}`)
  const ots = s.objectTypes, facts = s.facts
  if (!quiet) {
    console.log(`  types: ${ots.map(o => `${o.name}${o.kind === 'value' ? '(v)' : ''}${o.derivation ? '*' : ''}`).join(', ')}`)
    console.log(`  subtype links: ${s.subtypes.map(st => `${ots.find(o => o.id === st.subId)?.name} ⊑ ${ots.find(o => o.id === st.superId)?.name ?? facts.find(f => f.id === st.superId)?.objectifiedName}`).join(', ')}`)
  }
  const f = formalise(s, { wholeSchema: true })
  let unverbalised = 0
  if (!quiet) console.log('  constraints:')
  for (const e of f.entries) {
    let text
    try { text = e.formula ? verbalise(e.formula, f.ctx, english).text : `(${e.kind}, no formula)` } catch (err) { text = `(not verbalised: ${err.message})`; unverbalised++ }
    if (!quiet) console.log(`    - ${text}`)
  }
  const all = new Set(['constraintStructure', 'derivationRules', 'factTypeDefinition', 'identification', 'naming', 'rangeSequences', 'subtypeHierarchy'])
  const problems = runValidation(s, all).filter(p => p.severity === 'error')
  for (const p of problems) console.log(`  ✗ ${p.message}`)
  const popIssues = allIssues(s)
  const n = Object.values(s.populations ?? {}).reduce((a, c) => a + c.length, 0) + Object.values(s.factPopulations ?? {}).reduce((a, c) => a + c.length, 0)
  console.log(`  ${ots.length} types, ${facts.length} fact types, ${s.constraints.length} external constraints, ${f.entries.length} entries; ${n} instances and facts, ${popIssues.length} population problems, ${problems.length} schema errors${unverbalised ? `, ${unverbalised} not verbalised` : ''}`)
  if (!quiet) for (const i of popIssues.slice(0, 15)) console.log(`    · ${i.message}`)
  if (problems.length || unverbalised) failures++
}
await server.close()
process.exit(failures ? 1 : 0)
