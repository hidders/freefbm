// Generate ontology (stage 5 of docs/logic/owl-profile.tex): each ORM2 schema
// is written as an RDF schema of the same file with a mapping to it
// (rdf/generateOntology.js). Every rule of the mapping must check, the RDF
// schema must keep the export's files, and the sample population must come
// back the same when the mapping is run there and back.
//
//   node scripts/rdf-generate-check.mjs [--variants] [--accounting] [--verbose] [file.ffbm|file.orm …]
//   node scripts/rdf-generate-check.mjs [--out DIR] [--variants] [--verbose] [file.ffbm|file.orm …]
//   (VONLY=name keeps only the coverage variants whose name contains it)
import { createServer } from 'vite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : null }
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? (args.splice(i, 1), true) : false }
const out = opt('--out') ?? path.join(os.tmpdir(), 'rdf-generate-check')
const variants = flag('--variants')
const verbose = flag('--verbose')
const accounting = flag('--accounting')
const files = args.length ? args : [path.join(root, 'src/data/sample.ffbm')]
fs.mkdirSync(out, { recursive: true })
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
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
const server = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { exportOwl } = await load('/src/export/owl.js')
const { verbalise } = await load('/src/verbalisation/engine.js')
const { english } = await load('/src/verbalisation/languages/index.js')
const sentence = (formula, ctx) => verbalise(formula, ctx, english).text

const { importRdf } = await load('/src/rdf/encodingG.js')
const { checkRule } = await load('/src/mapping/mapping.js')
const { roundTrip, runMapping } = await load('/src/mapping/runMapping.js')
const { IRI_ID } = await load('/src/rdf/encodingG.js')
const { accountingSteps } = await load('/src/mapping/accounting.js')

let failed = 0
const sources = files.map(file => ({ file, text: fs.readFileSync(file, 'utf8') }))
if (variants) {
  const { VARIANTS } = await load('/scripts/coverage-fixtures.mjs')
  const sample = fs.readFileSync(path.join(root, 'src/data/sample.ffbm'), 'utf8')
  for (const v of VARIANTS) if (!process.env.VONLY || v.name.includes(process.env.VONLY)) sources.push({ file: `sample-${v.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.ffbm`, text: JSON.stringify(v.apply(JSON.parse(sample))) })
}
const open = async (file, text) => {
  if (/\.orm$/i.test(file)) useOrmStore.getState().loadModel((await load('/src/import/norma.js')).importNorma(text).data, null)
  else useOrmStore.getState().loadModel(JSON.parse(text), null)
}
for (const { file, text } of sources) {
  await open(file, text)
  for (const schema of useOrmStore.getState().schemas.filter(x => (x.profile ?? 'orm2') === 'orm2')) {
    const stem = `${path.basename(file).replace(/\.[^.]+$/, '')}-${schema.name.replace(/[^\p{L}\p{N}]+/gu, '-')}`
    const t0 = Date.now()
    let res
    try { res = useOrmStore.getState().generateOntologyFromOrm(schema.id) } catch (e) { console.log(`✗ ${stem}: Generate failed: ${e.stack}`); failed++; await open(file, text); continue }
    const s1 = useOrmStore.getState()
    const mapping = s1.mappings.find(m => m.id === res.mappingId)
    const ruleErrors = mapping.rules.flatMap(r => checkRule(r, mapping, s1).filter(m => m.level === 'error').map(m => `${r.name}: ${m.text ?? m.message}`))
    // the RDF schema writes the export's files
    const src = s1.schemas.find(x => x.id === res.schemaId)?.ffbmSource
    const again = exportOwl(s1, { schemaId: schema.id, name: schema.name })
    const sameFiles = src && src.ontology.split('\n').slice(1).join('\n') === again.ttl.split('\n').slice(1).join('\n')
    // the population there and back
    let lost = [], rt
    try {
      rt = roundTrip(s1, mapping, 'forward')
      lost = rt.compare.filter(c => c.lost || c.gained)
    } catch (e) { lost = [{ name: `round trip failed: ${e.message}`, examples: [] }] }
    // a run into the RDF schema names the nodes as the data graph does
    // (rule.node, src/rdf/nodeIris.js): the same IRIs, none invented
    let iriDiff = []
    try {
      const run = runMapping(s1, mapping, 'forward')
      const made = new Set((run.populations[IRI_ID] ?? []).map(String))
      const held = new Set((s1.populations[IRI_ID] ?? []).map(String))
      iriDiff = [...[...made].filter(x => !held.has(x)).map(x => `run only: ${x}`), ...[...held].filter(x => !made.has(x)).map(x => `data graph only: ${x}`)]
    } catch (e) { iriDiff = [`run failed: ${e.message}`] }
    const ok = !ruleErrors.length && sameFiles && !lost.length && !iriDiff.length
    if (!ok) failed++
    console.log(`${ok ? '✓' : '✗'} ${stem}: ${mapping.rules.length} rules${ruleErrors.length ? `, ${ruleErrors.length} with errors` : ''}, files ${sameFiles ? 'the same' : 'differ'}, round trip ${lost.length ? `${lost.length} elements differ` : 'exact'}, node IRIs ${iriDiff.length ? `${iriDiff.length} differ` : 'as in the data graph'}${rt?.uncovered?.length ? `, not read: ${rt.uncovered.join(', ')}` : ''} (${Date.now() - t0} ms)`)
    for (const l of (s1.importLog?.entries ?? [])) if (verbose || l.level === 'warn') console.log(`   ${l.level === 'warn' ? '!' : '·'} ${l.text}`)
    if (accounting) {
      const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
      const it = accountingSteps(s1, mapping, only ? { onlyKeys: only } : {})
      let r = it.next()
      while (!r.done) r = it.next()
      for (const side of ['source', 'target']) {
        const by = {}
        for (const x of r.value.sides[side]) by[x.status] = (by[x.status] ?? 0) + 1
        console.log(`   accounting ${side === 'source' ? 'ORM2' : 'RDF'} constraints: ${Object.entries(by).map(([k, v]) => `${v} ${k}`).join(', ')}`)
        if (verbose) for (const x of r.value.sides[side]) if (x.status === 'lost' || x.status === 'unknown') { console.log(`     ${x.status}: ${x.key} ${x.entry?.kind ?? ''} ${x.reason ?? ''}`.slice(0, 240)); if (process.env.ONLY && x.counterexample) console.log(JSON.stringify(x.counterexample).slice(0, 3000)) }
      }
    }
    const show = verbose ? Infinity : 12
    for (const l of [...ruleErrors, ...iriDiff, ...lost.map(c => `${c.name}: ${c.before} → ${c.after}; ${c.examples.join('; ')}`)].slice(0, show)) console.log(`   ${String(l).slice(0, 240)}`)
    await open(file, text)
  }
}
await server.close()
console.log(failed ? `\n${failed} schema${failed === 1 ? '' : 's'} did not pass` : '\nevery schema passed')
process.exit(failed ? 1 : 0)
