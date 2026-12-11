// node scripts/rdf-derive-compare.mjs [--verbose] [--carry] file.ttl[,shapes.ttl[,data.ttl]] …
//
// Stage 4 of docs/logic/owl-profile.tex: compares the ORM2 schema that Derive
// ORM2 schema gives (with its defaults) on the RDF schema of a file with the
// one the one-step OWL import gives today. One JSON line per file: per side
// the counts of entity types, value types, fact types by arity, unaries,
// objectified fact types, subtype links, derived and semi-derived elements,
// constraints by kind; and the names of entity types and fact types only one
// side has. --carry also carries lost constraints (slow on large files).
import { createServer } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const verbose = args.includes('--verbose')
const carry = args.includes('--carry')
const specs = args.filter(a => !a.startsWith('--'))
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.alert = () => {}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const server = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
const load = (p) => server.ssrLoadModule(p)
const { openRdfFiles } = await load('/src/rdf/openRdfFiles.js')
const { importOwl } = await load('/src/import/owl.js')
const { useOrmStore } = await load('/src/store/ormStore.js')
const { runValidation, VALIDATION_CATEGORIES } = await load('/src/utils/validation.js')
const { checkRule } = await load('/src/mapping/mapping.js')

const summary = (m, schemaId) => {
  // (the old import gives a saved model, Derive the store's state)
  if (m.schema) m = { objectTypes: m.schema.objectTypes, facts: m.schema.factTypes, constraints: m.schema.externalConstraints, subtypes: m.schema.subtypes }
  const mine = (x) => !schemaId || x.schemaId === schemaId
  const ots = (m.objectTypes ?? []).filter(mine), facts = (m.facts ?? []).filter(mine)
  const cons = (m.constraints ?? []).filter(mine), subs = (m.subtypes ?? []).filter(mine)
  const byKind = {}
  for (const c of cons) { const k = c.constraintType === 'formula' ? 'formula' : (c.constraintType ?? c.type); byKind[k] = (byKind[k] ?? 0) + 1 }
  const arity = {}
  for (const f of facts) arity[f.roles.length] = (arity[f.roles.length] ?? 0) + 1
  for (const f of facts) for (const u of f.internalFrequency ?? []) byKind.internalFrequency = (byKind.internalFrequency ?? 0) + 1
  for (const f of facts) for (const r of f.roles) if (r.mandatory) byKind.mandatory = (byKind.mandatory ?? 0) + 1
  for (const f of facts) for (const u of f.uniqueness ?? []) if (u.roles.length < f.roles.length) byKind.uc = (byKind.uc ?? 0) + 1
  return {
    entityTypes: ots.filter(o => o.kind === 'entity').length, valueTypes: ots.filter(o => o.kind !== 'entity').length,
    facts: arity, objectified: facts.filter(f => f.objectified).length,
    subtypeLinks: subs.length, derivedTypes: ots.filter(o => o.derivation === 'derived').length, semiTypes: ots.filter(o => o.derivation === 'semiDerived').length,
    derivedFacts: facts.filter(f => f.derivation === 'derived').length, semiFacts: facts.filter(f => f.derivation === 'semiDerived').length,
    constraints: byKind,
    entityNames: ots.filter(o => o.kind === 'entity').map(o => o.name).sort(),
    linkNames: subs.map(st => `${ots.find(o => o.id === st.subId)?.name ?? (facts.find(f => f.id === st.subId) ? 'fact' : '?')}<${ots.find(o => o.id === st.superId)?.name ?? '?'}`).sort(),
    factNames: facts.map(f => `${f.roles.map(r => ots.find(o => o.id === r.objectTypeId)?.name ?? '?').join('·')}:${(f.readingParts ?? []).join('_')}`).sort(),
  }
}
const diff = (a, b) => ({ onlyOld: a.filter(x => !b.includes(x)), onlyNew: b.filter(x => !a.includes(x)) })

for (const spec of specs) {
  const [file, shapesFile, dataFile] = spec.split(',')
  const read = (f) => f && f !== '-' ? fs.readFileSync(f, 'utf8') : null
  const out = { file: path.basename(file) }
  try {
    let t = Date.now()
    const old = importOwl({ ontology: read(file), shapes: read(shapesFile), data: read(dataFile) })
    out.oldMs = Date.now() - t
    const o = summary(old.data)
    t = Date.now()
    openRdfFiles({ path: file, content: read(file), shapes: read(shapesFile), data: read(dataFile) })
    const rdfId = useOrmStore.getState().schemas[0].id
    const before = {}
    for (const i of runValidation(useOrmStore.getState(), new Set(Object.keys(VALIDATION_CATEGORIES)))) if (i.severity === 'error') before[i.category] = (before[i.category] ?? 0) + 1
    const r = useOrmStore.getState().deriveOrmFromRdf(rdfId, { assertions: carry, diagrams: false, layout: null })
    out.newMs = Date.now() - t
    const n = summary(useOrmStore.getState(), r.schemaId)
    // problems of the new schema (errors by category) and of the mapping's rules
    {
      const st = useOrmStore.getState()
      const issues = runValidation(st, new Set(Object.keys(VALIDATION_CATEGORIES))).filter(i => i.severity === 'error')
      const by = {}
      for (const i of issues) by[i.category] = (by[i.category] ?? 0) + 1
      for (const k of Object.keys(by)) { by[k] -= before[k] ?? 0; if (!by[k]) delete by[k] }
      out.newErrors = by
      if (verbose) out.errorSamples = issues.filter(i => by[i.category]).slice(0, 8).map(i => i.message)
      const m = st.mappings.find(x => x.id === r.mappingId)
      const bad = m.rules.map(rr => ({ rr, errs: checkRule(rr, m, st).filter(x => x.severity === 'error') })).filter(x => x.errs.length)
      out.ruleErrors = bad.length
      if (verbose && bad.length) out.ruleErrorSamples = bad.slice(0, 4).map(x => `${x.rr.name}: ${x.errs[0].text}`)
    }
    const strip = ({ entityNames, factNames, linkNames, ...rest }) => rest
    out.old = strip(o); out.new = strip(n)
    const de = diff(o.entityNames, n.entityNames), df = diff(o.factNames, n.factNames)
    out.entities = { onlyOld: de.onlyOld.length, onlyNew: de.onlyNew.length }
    out.factsDiff = { onlyOld: df.onlyOld.length, onlyNew: df.onlyNew.length }
    const dl = diff(o.linkNames, n.linkNames)
    if (verbose) out.linkDiff = { onlyOld: dl.onlyOld.slice(0, 30), onlyNew: dl.onlyNew.slice(0, 30) }
    if (verbose) out.deriveLog = (useOrmStore.getState().importLog?.entries ?? []).map(e => `[${e.level}] ${e.text}`).slice(0, 40)
    if (verbose) { out.entityDiff = { onlyOld: de.onlyOld.slice(0, 30), onlyNew: de.onlyNew.slice(0, 30) }; out.factDiff = { onlyOld: df.onlyOld.slice(0, 30), onlyNew: df.onlyNew.slice(0, 30) } }
  } catch (e) { out.error = String(e?.stack ?? e).split('\n').slice(0, 5).join(' | ') }
  process.stdout.write(JSON.stringify(out) + '\n')
}
await server.close()
process.exit(0)
