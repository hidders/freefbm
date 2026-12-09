// node scripts/rdf-import-check.mjs [--verbose] file.ttl[,shapes.ttl[,data.ttl]] …
//
// Imports each ontology, shapes graph or both into an RDF schema (encoding G,
// src/rdf/encodingG.js) as File › Import schema › … as an RDF schema does, and
// prints one JSON line per file: the schema's size, constraints by kind, the
// population (the closed graph), the problems validation finds (the RDF
// Profile category among them) and the population problems, with timings.
// --verbose adds sample messages and constraint source texts.
import { createServer } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const verbose = args.includes('--verbose')
const specs = args.filter(a => !a.startsWith('--'))
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.alert = () => {}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const server = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
const load = (p) => server.ssrLoadModule(p)
const { openRdfFiles } = await load('/src/rdf/openRdfFiles.js')
const { useOrmStore } = await load('/src/store/ormStore.js')
const { runValidation, VALIDATION_CATEGORIES } = await load('/src/utils/validation.js')
const { computePopulationIssues } = await load('/src/utils/populationValidation.js')
const { formulaConstraintPopulationIssues } = await load('/src/logic/derivedPopulation.js')
for (const spec of specs) {
  const [file, shapesFile, dataFile] = spec.split(',')
  const out = { file: path.basename(file) }
  const t0 = Date.now()
  try {
    const read = (f) => f && f !== '-' ? fs.readFileSync(f, 'utf8') : null
    openRdfFiles({ path: file, content: read(file), shapes: read(shapesFile), data: read(dataFile) })
    out.ms = Date.now() - t0
    const s = useOrmStore.getState()
    out.profile = s.schemas[0]?.profile
    out.classes = s.objectTypes.filter(o => o.kind === 'entity').length - 1
    out.valueTypes = s.objectTypes.filter(o => o.kind !== 'entity').length
    out.properties = s.facts.length - 1
    out.subtypeLinks = s.subtypes.length
    out.constraints = s.constraints.length
    out.fromShapes = s.constraints.filter(c => c.owlSource?.kind !== 'axiom').length
    out.instances = Object.values(s.populations ?? {}).reduce((a, c) => a + c.length, 0)
    out.facts = Object.values(s.factPopulations ?? {}).reduce((a, c) => a + c.length, 0)
    const log = s.importLog?.entries ?? []
    out.log = { warn: log.filter(e => e.level === 'warn').length, note: log.filter(e => e.level !== 'warn').length }
    if (verbose) out.logText = log.map(e => `[${e.level}] ${e.text}`)
    const t1 = Date.now()
    const issues = runValidation(s, new Set(Object.keys(VALIDATION_CATEGORIES)))
    out.validationMs = Date.now() - t1
    const by = {}
    for (const i of issues) { const k = `${i.severity}:${i.category}`; by[k] = (by[k] ?? 0) + 1 }
    out.problems = by
    out.problemSamples = issues.filter(i => i.severity === 'error').slice(0, verbose ? 20 : 4).map(i => i.message)
    const t2 = Date.now()
    const pop = [...computePopulationIssues(s), ...formulaConstraintPopulationIssues(s)]
    out.populationMs = Date.now() - t2
    out.populationProblems = pop.length
    out.populationSamples = pop.slice(0, verbose ? 12 : 3).map(i => i.message)
    if (verbose) out.sources = s.constraints.slice(0, 6).map(c => c.owlSource?.text)
  } catch (e) { out.error = String(e?.stack ?? e).split('\n').slice(0, 5).join(' | ') }
  process.stdout.write(JSON.stringify(out) + '\n')
}
await server.close()
process.exit(0)
