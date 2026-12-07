// Import of plain OWL ontologies (stage 5b of the OWL plan): each Turtle file
// is imported as FreeFBM would (src/import/owl.js, which hands an ontology
// without ffbm: annotations to src/import/owlPlain.js), with its individuals
// as the sample population, and the result is reported: the import log, the
// schema's elements, its constraints as sentences, the validation problems
// and the population problems. With --strip, each .ffbm or .orm file is first
// exported and stripped of everything FreeFBM writes for itself (ffbm:
// annotations, axiom annotations, shapes), so that its plain reading is tested.
// With --shapes, the stripped shapes graph is imported instead of the ontology
// (stage 5c, src/import/shaclPlain.js), with the data graph beside it (--data);
// With --constraints, the axioms the import dialog offers as rules or
// constraints (EquivalentClasses, chains, transitivity, sub-properties) are all
// read as constraints. With --both (and --strip) the stripped ontology and shapes are read together
// (stage 5d), and with --rdfxml every graph is first written as RDF/XML.
// a .ttl file given with --shapes is read as a shapes graph (a .data.ttl beside
// it as its data graph).
//
//   node scripts/owl-plain-check.mjs [--strip] [--shapes|--both] [--rdfxml] [--constraints] [--data] [--quiet] [--dump DIR] [--variants] file.ttl|file.ffbm …
import { createServer } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? (args.splice(i, 1), true) : false }
const dumpAt = args.indexOf('--dump'), dump = dumpAt >= 0 ? args.splice(dumpAt, 2)[1] : null
const variants = flag('--variants')
const both = flag('--both'), rdfxml = flag('--rdfxml'), allConstraints = flag('--constraints')
const strip = flag('--strip'), shapesOnly = flag('--shapes'), withData = flag('--data'), quiet = flag('--quiet')
const files = args.length ? args : [path.join(root, 'tests/export/fixtures/university-plain.ttl')]
// NORMA files: xmldom stands in for the browser's DOMParser, with iterable node lists
if (!globalThis.DOMParser) {
  const { DOMParser } = await import('@xmldom/xmldom')
  const d = new DOMParser().parseFromString('<a><b/></a>', 'application/xml')
  for (const l of [d.getElementsByTagName('*'), d.documentElement.childNodes]) {
    const proto = Object.getPrototypeOf(l)
    if (!proto[Symbol.iterator]) proto[Symbol.iterator] = Array.prototype[Symbol.iterator]
  }
  const elProto = Object.getPrototypeOf(d.documentElement)
  if (!('children' in elProto)) Object.defineProperty(elProto, 'children', { get() { return [...this.childNodes].filter(n => n.nodeType === 1) } })
  // closest('[Attr]') only, which is all the importer asks
  elProto.closest ??= function (sel) {
    const a = /^\[([\w:-]+)\]$/.exec(sel)?.[1]
    for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (a && n.hasAttribute(a)) return n
    return null
  }
  globalThis.DOMParser = DOMParser
}
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
const server = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { importOwl, parseTurtle, parseRdf } = await load('/src/import/owl.js')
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
  if (file.endsWith('.ttl')) return { ttl: await strip(parseTurtle(fs.readFileSync(file, 'utf8')).quads) }
  const store = useOrmStore.getState()
  const text = fs.readFileSync(file, 'utf8')
  store.loadModel(/\.orm$/i.test(file) ? (await load('/src/import/norma.js')).importNorma(text).data : JSON.parse(text), file)
  const s = useOrmStore.getState()
  const r = exportOwl(s, { schemaId: s.schemas[0].id, name: path.basename(file).replace(/\.\w+$/, ''), data: withData })
  if (shapesOnly) return { ttl: await strip(parseTurtle(r.shacl).quads), data: withData && r.data ? r.data : null }
  if (both) return { ttl: await strip(parseTurtle(r.ttl).quads), shapes: await strip(parseTurtle(r.shacl).quads), data: withData && r.data ? r.data : null }
  return { ttl: await strip([...parseTurtle(r.ttl).quads, ...(withData && r.data ? parseTurtle(r.data).quads : [])]) }
}

const allIssues = (s) => [...computePopulationIssues(withDerivedPopulations(s)), ...semiDerivedPopulationIssues(s), ...derivedFactPopulationIssues(s), ...formulaConstraintPopulationIssues(s)]
// --variants (with --strip): the sample's coverage-fixture variants as well
if (variants) {
  const { VARIANTS } = await load('/scripts/coverage-fixtures.mjs')
  const os = await import('node:os')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owl-plain-'))
  const sample = fs.readFileSync(path.join(root, 'src/data/sample.ffbm'), 'utf8')
  for (const v of VARIANTS) {
    const f = path.join(dir, `sample-${v.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.ffbm`)
    fs.writeFileSync(f, JSON.stringify(v.apply(JSON.parse(sample))))
    files.push(f)
  }
}
let failures = 0
for (const file of files) {
  const dataBeside = file.replace(/\.ttl$/, '.data.ttl')
  let { ttl, shapes = null, data } = strip ? await stripped(file) : { ttl: fs.readFileSync(file, 'utf8'), data: shapesOnly && dataBeside !== file && fs.existsSync(dataBeside) ? fs.readFileSync(dataBeside, 'utf8') : null }
  const name = path.basename(file)
  if (dump) { fs.mkdirSync(dump, { recursive: true }); fs.writeFileSync(path.join(dump, name.replace(/\.\w+$/, '') + (shapesOnly ? '.shacl.ttl' : '.ttl')), ttl); if (shapes) fs.writeFileSync(path.join(dump, name.replace(/\.\w+$/, '') + '.shacl.ttl'), shapes) }
  if (rdfxml) {
    // the same graphs as RDF/XML
    const { toRdfXml } = await import('./lib/rdfxmlWrite.mjs')
    ttl = toRdfXml(parseTurtle(ttl).quads)
    if (shapes) shapes = toRdfXml(parseTurtle(shapes).quads)
    if (data) data = toRdfXml(parseTurtle(data).quads)
  }
  let res = importOwl({ ontology: ttl, shapes, data })
  // --constraints: every axiom the import dialog offers read as a constraint
  if (allConstraints && res.choices?.length) res = importOwl({ ontology: ttl, shapes, data, asConstraints: new Set(res.choices.map(c => c.key)) })
  if (!res.plain) { console.log(`${name}: not read as a plain ontology`); failures++; continue }
  const store = useOrmStore.getState()
  store.loadModel(res.data, null)
  let s = useOrmStore.getState()
  const pop = plainDataPopulation(s, s.schemas[0].id, [...parseRdf(ttl).quads, ...(data ? parseRdf(data).quads : [])], res.plain, res.name)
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
