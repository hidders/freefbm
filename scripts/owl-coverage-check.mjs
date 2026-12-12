// Checks the SHACL shapes of the OWL export against FreeFBM's own reading of
// the constraints: for a schema's population and many mutated ones, each
// population is exported as a data graph (exportOwl's `data` option), the
// graph is validated with pySHACL against the exported shapes, read as it is
// (no inference), and every constraint that a shape checks (its ffbm:checks
// keys, the Constraints tab's entry keys) must be reported by SHACL exactly
// when its formula is false on the population (closedFormula; that the
// formulas agree with population validation is what
// population-coverage-check.mjs checks).
//
//   node scripts/owl-coverage-check.mjs [--runs N] [--seed S] [--out DIR] [--verbose] [file.ffbm|file.orm …]
//
// Without files it checks the sample and its variants (coverage-fixtures.mjs).
// Each population is value-reduced to the values its data graph holds (values
// are literals, written where a fact or an identifier uses them: condition F3
// of the design note), and formulas are evaluated as FreeFBM's formula checks
// do (on the copy in which subtypes with an identifier of their own inherit
// their supertype's). Derived elements are materialised (a valid graph holds
// their facts) and read as stored, so that mutations change derived facts
// too and each rule's formula is a constraint like the others; and the
// .derive.rq queries, run on the stored population's graph without derived
// facts, must give the graph with them (scripts/lib/construct_check.py,
// rdflib). The constraints the shapes check are those of stage 1
// (OWL and Core) and those written from their formulas (formulaSparql.js).
// Mutations and their repair are those of population-coverage-check.mjs
// (scripts/lib/populationMutations.mjs). Needs pySHACL (pip install pyshacl).
//
// Reported, with exit code 1:
//   missed       the formula is false and SHACL reports nothing about it;
//   false alarm  SHACL reports it (and no other constraint the result may be
//                about) while its formula holds;
//   structural   a result of a shape that checks no constraint (domains,
//                ranges, closed shapes, subtype membership, one value per role
//                of a reified fact): the data graph of a well-formed
//                population must always meet those.
// Constraints the shapes do not check yet are listed as "not exported".

import { createServer } from 'vite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v }
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? (args.splice(i, 1), true) : false }
const runs = Number(opt('--runs', 100))
const seed = Number(opt('--seed', 1))
const outDir = opt('--out', path.join(os.tmpdir(), 'owl-coverage'))
const verbose = flag('--verbose')
const only = opt('--only', null)   // variant names, comma-separated
const files = args

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
if (!globalThis.DOMParser) {
  const { DOMParser } = await import('@xmldom/xmldom')
  const d = new DOMParser().parseFromString('<a><b/></a>', 'application/xml')
  for (const l of [d.getElementsByTagName('*'), d.documentElement.childNodes]) {
    const proto = Object.getPrototypeOf(l)
    if (!proto[Symbol.iterator]) proto[Symbol.iterator] = Array.prototype[Symbol.iterator]
  }
  const elProto = Object.getPrototypeOf(d.documentElement)
  if (!('children' in elProto)) Object.defineProperty(elProto, 'children', { get() { return [...this.childNodes].filter(n => n.nodeType === 1) } })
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
const { computePopulationIssues, canonicalizePopulationData } = await load('/src/utils/populationValidation.js')
const { makePopulationEvaluator, withDerivedPopulations } = await load('/src/logic/derivedPopulation.js')
const { withInheritedIdentifiers } = await load('/src/mapping/inheritedIdentifiers.js')
// Formulas are evaluated as FreeFBM's formula checks do: when a subtype has an
// identifier of its own, on the copy in which it inherits its supertype's
// (derivedPopulation.js, ownIdentified), so that its cells and the
// supertype's are the same instances.
const evaluatorOf = (s) => makePopulationEvaluator((s.subtypes ?? []).some(x => x.inheritsPreferredIdentifier === false)
  ? withInheritedIdentifiers(s, [...new Set((s.objectTypes ?? []).map(o => o.schemaId))]).state : s)
const { formalise } = await load('/src/logic/constraintFormulas.js')
const { formulaToRule } = await load('/src/logic/formulaToRule.js')
const { checkFormulaConstraint } = await load('/src/logic/formulaConstraint.js')
const { upgradeRule } = await load('/src/logic/derivationRule.js')
const { makeContext } = await load('/src/logic/constraintFormulas.js')
const { valueKindOf, VALUE_KINDS } = await load('/src/utils/datatypeValues.js')
const { identifyingFactIds, findRefMode } = await load('/src/utils/refMode.js')
const { VARIANTS } = await load('/scripts/coverage-fixtures.mjs')
const { createMutator, popsOf } = await load('/scripts/lib/populationMutations.mjs')

const mutator = createMutator({ seed, computePopulationIssues, valueKindOf, VALUE_KINDS, identifyingFactIds, findRefMode })
const clone = (x) => JSON.parse(JSON.stringify(x ?? {}))

// ── value reduction: values nothing uses are not in a data graph ────────────
// A population and its data graph: the population canonicalised, its graph
// γ(P), and the population value-reduced to the values the graph holds
// (condition F3 of the design note: values are literals, written where a
// fact or an identifier uses them).
function withGraph(state, stored, schema, s) {
  const canon = canonicalizePopulationData({ ...s })
  const r = exportOwl({ ...state, ...canon }, { schemaId: schema.id, name: schema.name, data: canon })
  const populations = { ...canon.populations }
  for (const o of state.objectTypes) if (o.kind === 'value' && populations[o.id]) populations[o.id] = populations[o.id].filter(v => r.dataUsed?.get(o.id)?.has(String(v)))
  return { s: { ...stored, ...canon, populations }, data: r.data }
}

// ── derived elements, materialised ──────────────────────────────────────────
// A valid graph holds the facts of derived elements (stage 4 of the export):
// the schema is read with every derived element stored, its population the
// one its rule gives on the stored population (semi-derived ones as stored,
// which already hold their rules' facts), so that mutations change derived
// facts too, and each rule's formula, ∀x̄ (D ↔ φ), is then a constraint that
// the shapes check like any other.
function materialised(state) {
  const derived = (x) => x.derivation === 'derived' || x.derivation === 'semiDerived'
  if (![...state.objectTypes, ...state.facts].some(derived)) return state
  const pops = withDerivedPopulations({ ...state, ...canonicalizePopulationData(state) })
  const strip = (x) => derived(x) ? { ...x, derivation: undefined, derivationRule: undefined } : x
  return { ...state, populations: pops.populations, factPopulations: pops.factPopulations, subtypeMappings: pops.subtypeMappings ?? state.subtypeMappings,
    nestedEntityMappings: pops.nestedEntityMappings ?? state.nestedEntityMappings,
    objectTypes: state.objectTypes.map(strip), facts: state.facts.map(strip) }
}

// ── which constraint keys a result may be about ─────────────────────────────
// (a constraint's id, without a colon, or a frequency: the SHACL Core shapes
// of external constraints and frequencies, each a node shape of its own)
const own = (k) => /^[^:]+$/.test(k) || /:freq:/.test(k)
const COMPONENT_KEYS = {
  MinCountConstraintComponent: (k) => /:(mand|pi):|:exactlyOne$/.test(k) || own(k),
  MaxCountConstraintComponent: (k) => /:(uc|pi):|:exactlyOne$/.test(k) || own(k),
  ClassConstraintComponent: (k) => /:mand:/.test(k) || own(k),
}
const candidatesOf = (r) => {
  const comp = (r.component ?? '').replace(/^.*#/, '')
  const ok = COMPONENT_KEYS[comp] ?? (() => true)
  return r.checks.filter(ok)
}

function checkCase(name, state, schema) {
  const base = exportOwl(state, { schemaId: schema.id, name: schema.name })
  const exportedKeys = new Set()
  for (const m of base.shacl.matchAll(/ffbm:checks ((?:"[^"]*"(?:, )?)+)/g)) for (const k of m[1].matchAll(/"([^"]*)"/g)) exportedKeys.add(k[1])
  const stored = materialised(state)
  const ctx = formalise(state, { wholeSchema: true })
  const all = [...ctx.entries, ...(ctx.implicit?.participation ?? [])]
  const entries = []
  const notExported = []
  const inSchema = new Set([...state.objectTypes, ...state.facts, ...state.constraints].filter(x => x.schemaId == null || x.schemaId === schema.id || state.schemas.length <= 1).map(x => x.id))
  for (const e of all) {
    if (!e.formula) continue
    if (!exportedKeys.has(e.key)) { if (inSchema.has(e.elementId ?? e.key.split(':')[0]) && !/^disj:|:il(:|$)|:possible:/.test(e.key) && e.kind !== 'Subtype') notExported.push(e); continue }
    let rule
    try { rule = formulaToRule(e.formula.t === 'obligatory' ? e.formula.arg : e.formula) } catch { continue }
    entries.push({ ...e, rule })
  }
  // the sorts of a formula's data terms (as a formula constraint's check
  // gives them), which the evaluator needs for arithmetic
  const fctx = makeContext(stored)
  const typings = new Map()
  const typingOf = (e) => {
    if (!typings.has(e.key)) {
      const typing = { sorts: new Map(), params: new Map() }
      try { checkFormulaConstraint({ id: 'owl-coverage', constraintType: 'formula', rule: e.rule }, stored, fctx, typing) } catch {}
      e.rule = upgradeRule(e.rule)
      typings.set(e.key, typing)
    }
    return typings.get(e.key)
  }
  const tally = new Map(entries.map(e => [e.key, { entry: e, caught: 0, held: 0, missed: 0, falseAlarm: 0, undecided: 0 }]))
  const structural = new Map()

  // populations: the stored one and mutated ones, value-reduced, with the
  // derived elements materialised
  mutator.forState(stored)
  const pops = []
  pops.push({ label: 'the stored population', s: { ...stored, ...popsOf(stored) } })
  let skipped = 0
  for (let n = 0; n < runs; n++) {
    const s = { ...stored, ...popsOf(stored) }
    const log = []
    const steps = 1 + Math.floor(mutator.rand() * 4)
    for (let k = 0; k < steps; k++) mutator.mutate(s, log)
    if (!mutator.repair(s)) { skipped++; continue }
    pops.push({ label: log.join('; '), s })
  }

  const dir = path.join(outDir, name.replace(/[^\p{L}\p{N}_-]+/gu, '_'))
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const shapesFile = path.join(dir, 'model.shacl.ttl')
  fs.writeFileSync(path.join(dir, 'model.ttl'), base.ttl)
  fs.writeFileSync(shapesFile, base.shacl)
  const dataFiles = pops.map((p, i) => {
    const g = withGraph(state, stored, schema, p.s)
    p.s = g.s
    const data = g.data
    const f = path.join(dir, `pop${i}.data.ttl`)
    fs.writeFileSync(f, data)
    return f
  })
  // the CONSTRUCT queries: run on the stored population's graph without its
  // derived elements, they give the graph with them
  let constructBad = null
  if (base.derive) {
    const deriveFile = path.join(dir, 'model.derive.rq')
    fs.writeFileSync(deriveFile, base.derive)
    const derivedIds = new Set(base.constructed.filter(id => [...state.objectTypes, ...state.facts].find(x => x.id === id)?.derivation === 'derived'))
    const canon = canonicalizePopulationData({ ...pops[0].s })
    const without = { ...canon,
      populations: Object.fromEntries(Object.entries(canon.populations ?? {}).filter(([k]) => !derivedIds.has(k))),
      factPopulations: Object.fromEntries(Object.entries(canon.factPopulations ?? {}).filter(([k]) => !derivedIds.has(k))) }
    const baseFile = path.join(dir, 'base.data.ttl')
    fs.writeFileSync(baseFile, exportOwl({ ...state, ...without }, { schemaId: schema.id, name: schema.name, data: without }).data)
    try { execFileSync('python3', [path.join(root, 'scripts/lib/construct_check.py'), deriveFile, baseFile, dataFiles[0]], { encoding: 'utf8', stdio: 'pipe' }) }
    catch (err) { constructBad = String(err.stdout ?? '') + String(err.stderr ?? '') }
  }
  const outText = execFileSync('python3', [path.join(root, 'scripts/lib/shacl_validate.py'), shapesFile, ...dataFiles], { maxBuffer: 1 << 28, encoding: 'utf8' })
  const reports = outText.trim().split('\n').map(l => JSON.parse(l))

  reports.forEach((rep, i) => {
    const { s, label } = pops[i]
    const ev = evaluatorOf(s)
    const truth = new Map()
    for (const e of entries) {
      try { const typing = typingOf(e); const r = ev.closedFormula(e.rule, typing); truth.set(e.key, r.error ? null : r.holds) } catch { truth.set(e.key, null) }
    }
    const flagged = new Set()
    for (const r of rep.results) {
      if (!r.checks.length) {
        const k = `${r.component} ${r.shape ?? ''} ${r.path ?? ''}`
        if (!structural.has(k)) structural.set(k, { n: 0, example: `${label}: ${r.focus} ${r.message ?? ''} (data: ${dataFiles[i]})` })
        structural.get(k).n++
        continue
      }
      const cands = candidatesOf(r)
      cands.forEach(k => flagged.add(k))
      if (cands.length && cands.every(k => truth.get(k) === true)) {
        for (const k of cands) {
          const t = tally.get(k)
          if (!t) continue
          t.falseAlarm++
          if (!t.alarmExample) t.alarmExample = `${label}: ${r.focus} ${r.message ?? ''} (data: ${dataFiles[i]})`
        }
      }
    }
    for (const e of entries) {
      const t = tally.get(e.key)
      const holds = truth.get(e.key)
      if (holds == null) { t.undecided++; continue }
      if (!holds && !flagged.has(e.key)) { t.missed++; if (!t.missedExample) t.missedExample = `${label} (data: ${dataFiles[i]})` }
      else if (!holds) t.caught++
      else t.held++
    }
  })

  console.log(`\n${name}: ${entries.length} constraints checked by shapes, on ${pops.length} populations${skipped ? ` (${skipped} left out, not repairable)` : ''}; files in ${dir}`)
  let bad = 0
  for (const t of tally.values()) {
    const what = `${t.entry.kind} — ${t.entry.subject || t.entry.key}`
    if (t.missed) { bad++; console.log(`  missed       ${what}: ${t.missed}× (e.g. after: ${t.missedExample})`) }
    if (t.falseAlarm) { bad++; console.log(`  false alarm  ${what}: ${t.falseAlarm}× (e.g. after: ${t.alarmExample})`) }
    if (verbose || (!t.caught && !t.missed)) console.log(`  ${t.caught ? 'ok' : 'never broken'}${' '.repeat(t.caught ? 11 : 1)}${what}: ${t.caught} caught, ${t.held} held${t.undecided ? `, ${t.undecided} undecided` : ''}`)
  }
  for (const [k, v] of structural) { bad++; console.log(`  structural   ${k}: ${v.n}× (e.g. after: ${v.example})`) }
  if (constructBad) { bad++; console.log(`  construct    the .derive.rq queries do not give the derived facts:\n${constructBad.trim().replace(/^/gm, '               ')}`) }
  else if (base.derive) console.log('  construct    the .derive.rq queries give the derived facts of the stored population')
  const kinds = new Map()
  for (const e of notExported) kinds.set(e.kind, (kinds.get(e.kind) ?? 0) + 1)
  if (kinds.size) console.log(`  not exported ${[...kinds].map(([k, n]) => `${n} ${k}`).join(', ')}`)
  return bad
}

function loadFile(file) {
  const text = fs.readFileSync(file, 'utf8')
  if (/\.orm$/i.test(file)) return load('/src/import/norma.js').then(({ importNorma }) => importNorma(text).data)
  return JSON.parse(text)
}

const cases = []
if (files.length) for (const f of files) cases.push([path.basename(f), await loadFile(f)])
else {
  const sample = JSON.parse(fs.readFileSync(path.join(root, 'src/data/sample.ffbm'), 'utf8'))
  cases.push(['sample', sample])
  for (const v of VARIANTS) if (!only || only.split(',').includes(v.name)) cases.push([`sample + ${v.name}`, v.apply(clone(sample))])
}
let bad = 0
for (const [name, content] of cases) {
  useOrmStore.getState().loadModel(content, null)
  const state = { ...useOrmStore.getState() }
  for (const schema of state.schemas.filter(x => x.profile !== 'relational')) {
    const label = state.schemas.length > 1 ? `${name} › ${schema.name}` : name
    try { bad += checkCase(label, state, schema) } catch (err) { bad++; console.log(`\n${label}: ${err.stack}`) }
  }
}
await server.close()
console.log(bad ? `\n${bad} problem${bad === 1 ? '' : 's'}` : '\nthe shapes agree with the constraint formulas')
process.exit(bad ? 1 : 0)
