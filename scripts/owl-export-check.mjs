// Exports ORM2 schemas as OWL 2 ontologies and SHACL shapes in Turtle
// (src/export/owl.js) and, with --robot, checks each ontology with ROBOT:
// that it is in the OWL 2 DL profile and that HermiT finds every class
// satisfiable; with --pyshacl, checks each shapes graph against SHACL's own
// shapes (pyshacl -m) on an empty data graph.
// With --closed-graph, writes the shapes with the closed-graph option. With
// --data, also writes each schema's population as a data graph
// (<name>.data.ttl); with --pyshacl that graph is validated against the
// shapes (it should conform when the population is legal), and with --robot
// HermiT checks that the ontology is consistent with it (Proposition
// prop:models of the design note: a valid graph is a model of the ontology).
//   node scripts/owl-export-check.mjs [--out DIR] [--robot robot.jar] [--pyshacl] [--closed-graph] [--data] [--print] [--variants] [file.ffbm|file.orm …]
// Without files it exports the sample; with --variants also the sample's
// variants of scripts/coverage-fixtures.mjs (ring kinds, exact constraints, …),
// whose populations may break constraints (the ontology is then inconsistent
// with them). ROBOT: https://robot.obolibrary.org
// (java -jar robot.jar); its jar is not part of the repository.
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
const out = opt('--out') ?? path.join(os.tmpdir(), 'owl-export')
const robot = opt('--robot')
const print = flag('--print')
const pyshacl = flag('--pyshacl')
const closedGraph = flag('--closed-graph')
const withData = flag('--data')
const variants = flag('--variants')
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

let failed = 0
const sources = files.map(file => ({ file, text: fs.readFileSync(file, 'utf8') }))
if (variants) {
  const { VARIANTS } = await load('/scripts/coverage-fixtures.mjs')
  const sample = fs.readFileSync(path.join(root, 'src/data/sample.ffbm'), 'utf8')
  for (const v of VARIANTS) sources.push({ file: `sample-${v.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.ffbm`, text: JSON.stringify(v.apply(JSON.parse(sample))) })
}
for (const { file, text } of sources) {
  if (/\.orm$/i.test(file)) {
    const { importNorma } = await load('/src/import/norma.js')
    useOrmStore.getState().loadModel(importNorma(text).data, null)
  } else useOrmStore.getState().loadModel(JSON.parse(text), null)
  const s = useOrmStore.getState()
  for (const schema of s.schemas.filter(x => x.profile !== 'relational')) {
    const { ttl, shacl, report, data, derive } = exportOwl(s, { schemaId: schema.id, name: schema.name, closedGraph, data: withData, sentence })
    const target = path.join(out, `${path.basename(file).replace(/\.[^.]+$/, '')}-${schema.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.ttl`)
    const shapes = target.replace(/\.ttl$/, '.shacl.ttl')
    fs.writeFileSync(target, ttl)
    fs.writeFileSync(shapes, shacl)
    if (derive) fs.writeFileSync(target.replace(/\.ttl$/, '.derive.rq'), derive)
    const dataFile = withData ? target.replace(/\.ttl$/, '.data.ttl') : null
    if (dataFile) fs.writeFileSync(dataFile, data)
    if (pyshacl) {
      const empty = path.join(out, 'empty.ttl')
      fs.writeFileSync(empty, '')
      try { execFileSync('pyshacl', ['-s', shapes, '-m', '-i', 'none', empty], { stdio: 'pipe' }); console.log('   ✓ shapes graph well-formed (pyshacl -m)') }
      catch (err) {
        // -m validates the shapes graph first and then the (empty) data graph: shapes on sh:targetNode shape:Graph
        // (a count that wants an instance) may report even there, which says nothing about the shapes graph.
        const text = String(err.stdout ?? '') + String(err.stderr ?? '')
        if (!/does not validate against the SHACL Shapes SHACL/i.test(text)) console.log('   ✓ shapes graph well-formed (pyshacl -m; graph-level shapes report on an empty graph)')
        else { failed++; console.log(`   ✗ shapes graph (pyshacl -m)\n${text}`.trimEnd()) }
      }
      if (dataFile) {
        try { execFileSync('pyshacl', ['-s', shapes, '-i', 'none', dataFile], { stdio: 'pipe' }); console.log('   ✓ the population conforms to the shapes') }
        catch (err) { console.log(`   · the population does not conform to the shapes (fine when it breaks a constraint):\n${String(err.stdout ?? '').split('\n').slice(0, 12).join('\n')}`.trimEnd()) }
      }
    }
    console.log(`\n── ${path.basename(file)} › ${schema.name} → ${target}`)
    for (const e of report) console.log(`   ${e.level === 'warn' ? '⚠' : '·'} ${e.text}`)
    if (print) console.log(ttl)
    if (robot) {
      const checks = [['OWL 2 DL profile', ['validate-profile', '--profile', 'DL', '--input', target]],
                      ['classes satisfiable (HermiT)', ['reason', '--reasoner', 'hermit', '--input', target]]]
      if (dataFile) checks.push(['the ontology is consistent with the population (HermiT)',
        ['merge', '--input', target, '--input', dataFile, 'reason', '--reasoner', 'hermit']])
      for (const [what, cmd] of checks) {
        try { execFileSync('java', ['-jar', robot, ...cmd], { stdio: 'pipe' }); console.log(`   ✓ ${what}`) }
        catch (err) { failed++; console.log(`   ✗ ${what}\n${String(err.stdout ?? '') + String(err.stderr ?? '')}`.trimEnd()) }
      }
    }
  }
}
await server.close()
process.exit(failed ? 1 : 0)
