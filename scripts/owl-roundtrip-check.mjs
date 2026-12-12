// Round trip of the OWL and SHACL export (stage 5a of the OWL plan): each
// ORM2 schema is exported, imported with src/import/owl.js, and exported
// again; the ontology, shapes and data graph must come back the same (but for the date line).
//
//   node scripts/owl-roundtrip-check.mjs [--out DIR] [--variants] [--verbose] [file.ffbm|file.orm …]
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
const out = opt('--out') ?? path.join(os.tmpdir(), 'owl-roundtrip')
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

const { importOwl, owlDataPopulation } = await load('/src/import/owl.js')

// a file without its first line (the date) and with blank node labels numbered afresh
const norm = (t) => (t ?? '').split('\n').slice(1)
function diff(a, b) {
  const A = norm(a), B = norm(b), out = []
  const sa = new Set(A), sb = new Set(B)
  for (const l of A) if (!sb.has(l)) out.push(`- ${l}`)
  for (const l of B) if (!sa.has(l)) out.push(`+ ${l}`)
  return out
}

let failed = 0
const sources = files.map(file => ({ file, text: fs.readFileSync(file, 'utf8') }))
if (variants) {
  const { VARIANTS } = await load('/scripts/coverage-fixtures.mjs')
  const sample = fs.readFileSync(path.join(root, 'src/data/sample.ffbm'), 'utf8')
  for (const v of VARIANTS) if (!process.env.VONLY || v.name.includes(process.env.VONLY)) sources.push({ file: `sample-${v.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.ffbm`, text: JSON.stringify(v.apply(JSON.parse(sample))) })
}
for (const { file, text } of sources) {
  if (/\.orm$/i.test(file)) {
    const { importNorma } = await load('/src/import/norma.js')
    useOrmStore.getState().loadModel(importNorma(text).data, null)
  } else useOrmStore.getState().loadModel(JSON.parse(text), null)
  const s0 = useOrmStore.getState()
  for (const schema of s0.schemas.filter(x => x.profile !== 'relational')) {
    const stem = `${path.basename(file).replace(/\.[^.]+$/, '')}-${schema.name.replace(/[^\p{L}\p{N}]+/gu, '-')}`
    // the import keeps the order the ontology writes elements in (value types,
    // classes, properties), so the original is put in that order first
    const draft = exportOwl(useOrmStore.getState(), { schemaId: schema.id, name: schema.name })
    const at = (x) => { const i = draft.ttl.indexOf(`ffbm:id ${JSON.stringify(x.id)}`); return i < 0 ? Infinity : i }
    const byAt = (a, b) => at(a) - at(b)
    useOrmStore.setState(st => ({ objectTypes: [...st.objectTypes].sort(byAt), facts: [...st.facts].sort(byAt) }))
    const first = exportOwl(useOrmStore.getState(), { schemaId: schema.id, name: schema.name, data: true })
    let imported
    try { imported = importOwl({ ontology: first.ttl, shapes: first.shacl }) } catch (e) { console.log(`✗ ${stem}: import failed: ${e.stack}`); failed++; continue }
    fs.writeFileSync(path.join(out, `${stem}.1.ttl`), first.ttl)
    fs.writeFileSync(path.join(out, `${stem}.1.shacl.ttl`), first.shacl)
    fs.writeFileSync(path.join(out, `${stem}.ffbm`), JSON.stringify(imported.data, null, 1))
    useOrmStore.getState().loadModel(imported.data, null)
    let s1 = useOrmStore.getState()
    // the population from the data graph
    let pop = null
    try { pop = owlDataPopulation(s1, s1.schemas[0]?.id, first.data, schema.name) } catch (e) { console.log(`✗ ${stem}: reading the data graph failed: ${e.stack}`); failed++; continue }
    useOrmStore.getState().loadModel({ ...imported.data, populations: pop.populations, factPopulations: pop.factPopulations, subtypeMappings: pop.subtypeMappings, nestedEntityMappings: pop.nestedEntityMappings }, null)
    s1 = useOrmStore.getState()
    const second = exportOwl(s1, { schemaId: s1.schemas[0]?.id, name: schema.name, data: true })
    fs.writeFileSync(path.join(out, `${stem}.2.ttl`), second.ttl)
    fs.writeFileSync(path.join(out, `${stem}.2.shacl.ttl`), second.shacl)
    fs.writeFileSync(path.join(out, `${stem}.1.data.ttl`), first.data ?? '')
    fs.writeFileSync(path.join(out, `${stem}.2.data.ttl`), second.data ?? '')
    const d1 = diff(first.ttl, second.ttl), d2 = diff(first.shacl, second.shacl), d3 = diff(first.data, second.data)
    const ok = !d1.length && !d2.length && !d3.length
    if (!ok) failed++
    console.log(`${ok ? '✓' : '✗'} ${stem}: ontology ${d1.length ? `${d1.length} lines differ` : 'the same'}, shapes ${d2.length ? `${d2.length} lines differ` : 'the same'}, data ${d3.length ? `${d3.length} lines differ` : 'the same'}`)
    for (const t of pop.notes) console.log(`   · ${t}`)
    for (const l of imported.log) if (verbose || l.level === 'warn') console.log(`   ${l.level === 'warn' ? '!' : '·'} ${l.text}`)
    const show = verbose ? Infinity : 20
    for (const l of [...d1, ...d2, ...d3].slice(0, show)) console.log(`   ${l.slice(0, 220)}`)
    // back to the original for the next schema
    useOrmStore.getState().loadModel(/\.orm$/i.test(file) ? (await load('/src/import/norma.js')).importNorma(text).data : JSON.parse(text), null)
  }
}
await server.close()
console.log(failed ? `\n${failed} schema${failed === 1 ? '' : 's'} did not come back the same` : '\nevery schema came back the same')
process.exit(failed ? 1 : 0)
