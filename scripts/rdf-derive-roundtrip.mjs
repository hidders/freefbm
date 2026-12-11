// Round trip of FreeFBM's own files through an RDF schema (stage 4b of
// docs/logic/owl-profile.tex): each ORM2 schema is exported with its sample
// population, imported as an RDF schema (rdf/encodingG.js), and Derive ORM2
// schema reads it back from the ffbm: annotations (rdf/deriveAnnotated.js)
// and carries the population over by running its mapping; exported again, the
// ontology, shapes and data graph must come back the same (but for the date
// line), and every rule of the mapping must check.
//
//   node scripts/rdf-derive-roundtrip.mjs [--out DIR] [--variants] [--verbose] [file.ffbm|file.orm …]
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
const out = opt('--out') ?? path.join(os.tmpdir(), 'rdf-derive-roundtrip')
const variants = flag('--variants')
const verbose = flag('--verbose')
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

let failed = 0
const norm = (t) => (t ?? '').split('\n').slice(1).filter(l => !/ffbm:id "/.test(l))
function diff (a, b) {
  const A = norm(a), B = norm(b), out = []
  const sa = new Set(A), sb = new Set(B)
  for (const l of A) if (!sb.has(l)) out.push(`- ${l}`)
  for (const l of B) if (!sa.has(l)) out.push(`+ ${l}`)
  return out
}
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
  const s0 = useOrmStore.getState()
  for (const schema of s0.schemas.filter(x => x.profile === 'orm2')) {
    const stem = `${path.basename(file).replace(/\.[^.]+$/, '')}-${schema.name.replace(/[^\p{L}\p{N}]+/gu, '-')}`
    // the import keeps the order the ontology writes elements in, so the
    // original is put in that order first (as owl-roundtrip-check.mjs does)
    const draft = exportOwl(useOrmStore.getState(), { schemaId: schema.id, name: schema.name })
    const at = (x) => { const i = draft.ttl.indexOf(`ffbm:id ${JSON.stringify(x.id)}`); return i < 0 ? Infinity : i }
    const byAt = (a, b) => at(a) - at(b)
    useOrmStore.setState(st => ({ objectTypes: [...st.objectTypes].sort(byAt), facts: [...st.facts].sort(byAt) }))
    const first = exportOwl(useOrmStore.getState(), { schemaId: schema.id, name: schema.name, data: true })
    let rdf
    try { rdf = importRdf({ ontology: first.ttl, shapes: first.shacl, data: first.data }) } catch (e) { console.log(`✗ ${stem}: RDF import failed: ${e.stack}`); failed++; await open(file, text); continue }
    useOrmStore.getState().loadModel(rdf.data, null)
    const rdfId = useOrmStore.getState().schemas[0].id
    let res
    try { res = useOrmStore.getState().deriveOrmFromRdf(rdfId, { assertions: false, diagrams: false, layout: null, name: schema.name }) } catch (e) { console.log(`✗ ${stem}: Derive failed: ${e.stack}`); failed++; await open(file, text); continue }
    const s1 = useOrmStore.getState()
    const second = exportOwl(s1, { schemaId: res.schemaId, name: schema.name, data: true })
    const mapping = s1.mappings.find(m => m.id === res.mappingId)
    const ruleErrors = mapping.rules.flatMap(r => checkRule(r, mapping, s1).filter(m => m.level === 'error').map(m => `${r.name}: ${m.text ?? m.message}`))
    for (const [k, t] of [['1.ttl', first.ttl], ['1.shacl.ttl', first.shacl], ['1.data.ttl', first.data], ['2.ttl', second.ttl], ['2.shacl.ttl', second.shacl], ['2.data.ttl', second.data]])
      fs.writeFileSync(path.join(out, `${stem}.${k}`), t ?? '')
    const d1 = diff(first.ttl, second.ttl), d2 = diff(first.shacl, second.shacl), d3 = diff(first.data, second.data)
    const ok = !d1.length && !d2.length && !d3.length && !ruleErrors.length
    if (!ok) failed++
    console.log(`${ok ? '✓' : '✗'} ${stem}: ontology ${d1.length ? `${d1.length} lines differ` : 'the same'}, shapes ${d2.length ? `${d2.length} lines differ` : 'the same'}, data ${d3.length ? `${d3.length} lines differ` : 'the same'}, ${mapping.rules.length} rules${ruleErrors.length ? `, ${ruleErrors.length} with errors` : ''}`)
    const log = s1.importLog?.entries ?? []
    for (const l of log) if (verbose || l.level === 'warn') console.log(`   ${l.level === 'warn' ? '!' : '·'} ${l.text}`)
    const show = verbose ? Infinity : 20
    for (const l of [...ruleErrors, ...d1, ...d2, ...d3].slice(0, show)) console.log(`   ${l.slice(0, 220)}`)
    await open(file, text)
  }
}
await server.close()
console.log(failed ? `\n${failed} schema${failed === 1 ? '' : 's'} did not come back the same` : '\nevery schema came back the same')
process.exit(failed ? 1 : 0)
