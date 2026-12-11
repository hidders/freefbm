// Generate ontology (stage 5 of docs/logic/owl-profile.tex, sec:generate): an
// ORM2 schema written as an RDF schema of the same file, with a mapping from
// it, in the way Generate tables writes a relational schema. The RDF schema is
// what the OWL export writes, read back by the RDF import (encodingG.js): one
// class per entity type, unary and reified fact type, one property per
// binary or role, every axiom and shape a constraint keeping its text, and
// the export's files kept on the schema (ffbmSource), so File › Export schema
// writes them again and Derive ORM2 schema reads them back exactly. The
// mapping is the export's naming as rules (exportRules in deriveAnnotated.js,
// turned round): the choices the export makes alone (unaries as classes,
// reified fact types, keys) become rules that can be read, run and accounted
// for.
//
// generateOntology(state, ormSchemaId, { schemaId, name, mappingName })
// → { schemaRecord, namespaces, objectTypes, facts, subtypes, constraints,
//     populations, factPopulations, diagram, mapping, files, log, stats }

import { exportOwl } from '../export/owl.js'
import { importRdf } from './encodingG.js'
import { exportRules } from './deriveAnnotated.js'
import { normaliseFacts, normaliseConstraints } from '../store/normalise.js'
import { cloneSchema } from '../mapping/refactor.js'
import { mkMapping } from '../mapping/mapping.js'
import { uid, mkDiagram, mkOcc } from '../store/storeHelpers.js'

const TMP = '__ffbm_generate__'

export function generateOntology(state, ormSchemaId, { schemaId, name, mappingName = null } = {}) {
  const orm = state.schemas.find(s => s.id === ormSchemaId)
  if (!orm) return null
  const log = []
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })

  // ── the files the export writes, and the RDF schema they read as ─────────
  const hasPop = [...state.objectTypes, ...state.facts].some(x => x.schemaId === ormSchemaId &&
    (state.populations?.[x.id]?.length || state.factPopulations?.[x.id]?.length))
  const files = exportOwl(state, { schemaId: ormSchemaId, name: orm.name, data: hasPop })
  const { data, log: rdfLog } = importRdf({ ontology: files.ttl, shapes: files.shacl, data: hasPop ? files.data : null })
  const merged = mergeRdfSchema(state, data, { schemaId, name })
  const { schemaRecord, namespaces, objectTypes, facts, subtypes, constraints, part } = merged

  // ── the mapping: the export's naming, ORM2 → RDF ─────────────────────────
  const st = {
    ...state,
    schemas: [...state.schemas, schemaRecord],
    namespaces: [...(state.namespaces ?? []), ...namespaces],
    objectTypes: [...state.objectTypes, ...objectTypes], facts: [...state.facts, ...facts],
    subtypes: [...state.subtypes, ...subtypes], constraints: [...state.constraints, ...constraints],
  }
  const { rules, skipped } = exportRules(st, ormSchemaId, schemaId, { name: orm.name, base: files.base })
  const mapping = { ...mkMapping(mappingName ?? `${orm.name} to ${name}`, ormSchemaId, schemaId),
    rules: rules.map(r => ({ ...r, source: r.target, target: r.source })),
    // the export writes derived elements as stored: the mapping reads them so
    // (mapping/materialised.js), each rule a constraint of the ORM2 side
    materialised: [ormSchemaId] }

  // ── one class diagram of every class (RdfView draws it) ──────────────────
  const diagram = classDiagram(objectTypes, schemaId)

  const classes = objectTypes.filter(o => o.kind === 'entity').length - 1
  note(`Schema ${name}: ${classes} class${classes === 1 ? '' : 'es'} below Resource, ${facts.length - 1} propert${facts.length === 2 ? 'y' : 'ies'} and ${constraints.length} axioms and shapes, as the OWL export writes ${orm.name} (File › Export schema › OWL ontology and SHACL shapes… writes them; Derive ORM2 schema reads them back).`)
  note(`Mapping ${mapping.name}: ${mapping.rules.length} rules, one per entity type and per fact type that identifies nothing.`)
  if (skipped.length) warn(`No mapping rule for ${skipped.length} element${skipped.length === 1 ? '' : 's'}: ${skipped.slice(0, 8).join('; ')}${skipped.length > 8 ? '; …' : ''}`)
  for (const l of rdfLog) if (l.level === 'warn') log.push(l)
  for (const t of files.report?.notChecked ?? []) warn(t)
  return {
    schemaRecord, namespaces, objectTypes, facts, subtypes, constraints,
    populations: part.populations, factPopulations: part.factPopulations,
    diagram, mapping, files, log,
    stats: { classes, properties: facts.length - 1, constraints: constraints.length, rules: mapping.rules.length, skipped: skipped.length },
  }
}

// An RDF schema read by importRdf put into a state beside its schemas: its
// namespaces get ids of their own, and its elements keep the import's ids
// when none is taken (a first Generate or import), else fresh ones
// (cloneSchema). Used by Generate ontology and by importing an ontology into
// the open file (importRdfInto).
export function mergeRdfSchema(state0, data, { schemaId, name }) {
  const state = { schemas: [], namespaces: [], objectTypes: [], facts: [], subtypes: [], constraints: [], ...state0 }
  const S = data.schema
  const ffbmSource = S.schemas[0].ffbmSource

  // namespaces of their own, apart from the ORM2 schema's
  const takenNs = new Set((state.namespaces ?? []).map(n => n.id))
  const nsMap = new Map(), namespaces = []
  for (const n of S.namespaces ?? []) {
    const id = takenNs.has(n.id) ? `ns_${uid()}` : n.id
    nsMap.set(n.id, id)
    namespaces.push({ ...n, id })
  }
  const withNs = (x) => (x.namespaceId ? { ...x, namespaceId: nsMap.get(x.namespaceId) ?? x.namespaceId } : x)
  const tag = (x) => withNs({ ...x, schemaId: TMP })
  const tmp = {
    ...state,
    schemas: [...state.schemas, { id: TMP, name, profile: 'rdf' }],
    objectTypes: [...state.objectTypes, ...S.objectTypes.map(tag)],
    facts: [...state.facts, ...normaliseFacts(S.factTypes).map(tag)],
    subtypes: [...state.subtypes, ...(S.subtypes ?? []).map(tag)],
    constraints: [...state.constraints, ...normaliseConstraints(S.externalConstraints).map(tag)],
    populations: { ...state.populations, ...(data.populations ?? {}) },
    factPopulations: { ...state.factPopulations, ...(data.factPopulations ?? {}) },
    diagrams: state.diagrams ?? [],
  }
  // the import's ids when none is taken (a first Generate), else fresh ones
  const taken = new Set()
  for (const x of [...state.objectTypes, ...state.facts, ...state.subtypes, ...state.constraints]) {
    taken.add(x.id)
    for (const r of x.roles ?? []) taken.add(r.id)
  }
  const own = (list) => list.filter(x => x.schemaId === TMP)
  const clash = [...own(tmp.objectTypes), ...own(tmp.facts), ...own(tmp.subtypes), ...own(tmp.constraints)]
    .some(x => taken.has(x.id) || (x.roles ?? []).some(r => taken.has(r.id)))
  const into = (x) => ({ ...x, schemaId })
  let part
  if (clash) {
    const c = cloneSchema(tmp, TMP, name)
    part = { objectTypes: c.objectTypes, facts: c.facts, subtypes: c.subtypes, constraints: c.constraints, populations: c.populations, factPopulations: c.factPopulations }
  } else {
    const ids = new Set([...own(tmp.objectTypes), ...own(tmp.facts)].map(x => x.id))
    const pick = (m) => Object.fromEntries(Object.entries(m ?? {}).filter(([k]) => ids.has(k)))
    part = { objectTypes: own(tmp.objectTypes), facts: own(tmp.facts), subtypes: own(tmp.subtypes), constraints: own(tmp.constraints),
      populations: pick(data.populations), factPopulations: pick(data.factPopulations) }
  }
  const objectTypes = part.objectTypes.map(into), facts = part.facts.map(into)
  const subtypes = part.subtypes.map(into), constraints = part.constraints.map(into)
  const rdfDefault = S.schemas[0].namespaceId ? nsMap.get(S.schemas[0].namespaceId) : null
  const schemaRecord = { id: schemaId, name, profile: 'rdf', ...(rdfDefault && { namespaceId: rdfDefault }), ...(ffbmSource && { ffbmSource }) }

  return { schemaRecord, namespaces, objectTypes, facts, subtypes, constraints, part }
}

// A diagram of every class of an RDF schema (RdfView draws it as a class
// diagram and lays it out)
export function classDiagram(objectTypes, schemaId, name = 'Classes') {
  const diagram = mkDiagram(name, schemaId)
  let i = 0
  for (const o of objectTypes.filter(x => x.kind === 'entity')) {
    diagram.occurrences.push(mkOcc(o.id, 120 + (i % 8) * 220, 100 + Math.floor(i / 8) * 140))
    i++
  }
  return diagram
}

// An ontology (with shapes and data) imported into the open file as a new
// RDF schema, beside the schemas it holds: for checking alignments
// (alignments.js), where the ontology aligned with must be in the same file.
export function importRdfInto(state, files, { schemaId, name = null }) {
  const { data, log } = importRdf(files)
  const sname = name ?? data.schema.schemas[0]?.name ?? 'Ontology'
  const m = mergeRdfSchema(state, data, { schemaId, name: sname })
  return { ...m, populations: m.part.populations, factPopulations: m.part.factPopulations, diagram: classDiagram(m.objectTypes, schemaId), log, name: sname }
}
