// OWL 2 export of an ORM2 schema, stage 1 (docs/logic/owl-export.tex).
//
// exportOwl(state, { schemaId, name, base }) writes one ORM2 schema as an
// OWL 2 ontology in Turtle and returns { ttl, report, base }: report lists
// what the export left out or adapted ({ level: 'note' | 'warn', text }), in
// the style of the import log.
//
// The ontology is split as in the note: O_s, the structure that identity and
// the subtype closure need (subclass links between FBM types, preferred
// identifiers as HasKey, the all-roles key of a reified fact type), and O_c,
// the constraints. Every O_s axiom carries the annotation ffbm:part "O_s"
// (an owl:Axiom with annotatedSource, annotatedProperty, annotatedTarget);
// every other logical axiom belongs to O_c. Validity of a graph is model
// checking of O_c and the residual constraints on the canonical
// interpretation that O_s gives (Section "Validity" of the note), not OWL
// consistency.
//
// Vocabulary (Table "Vocabulary and structural axioms"):
//   entity type E                 class E
//   value type V                  datatype D_V = its sort's XML Schema type
//   subtype link A ⊑ B            SubClassOf(A B)                       O_s
//   unary f of E                  class U_f, SubClassOf(U_f E)          O_c
//   binary with an entity role    object or data property p_f from the
//                                 first entity role in role order, with
//                                 domain and range                      O_c
//   other fact types (n ≥ 3,      class R_f with a functional role
//   value–value binaries) and     property ρ_{f,i} per role, mandatory on
//   objectified fact types        R_f, with domain and range            O_c;
//                                 HasKey(R_f) over all roles            O_s
//                                 (O_c when an objectified fact type has
//                                 an identifier of its own, which is O_s)
//   preferred identifier          HasKey(E …) over the properties from E O_s;
//                                 those properties functional and
//                                 mandatory on E                        O_c
//   root types                    owl:Thing ⊑ ⊔ roots, roots disjoint   O_c
//
// Constraints of stage 1 (Table "Constraints that OWL 2 expresses exactly"):
// internal uniqueness (functional, inverse functional, or HasKey for a data
// property or a reified fact type), external uniqueness over binaries from
// one entity type (HasKey; an alternate reference scheme, Jan's choice 3),
// and mandatory roles. Other constraints are listed in the report as left
// for a later stage; mandatory roles of value types are residual (FBM
// formulas or SHACL-SPARQL, not written yet).
//
// Derived elements: fully derived types and fact types are left out (the
// note's stored part only); semi-derived ones are written as stored.
//
// Datatypes outside the OWL 2 datatype map (date, time, partial dates,
// durations): PROVISIONAL, pending Jan's choice between the note's two
// workarounds. The datatype is defined as rdfs:Literal, which keeps the
// ontology in OWL 2 DL, and the XML Schema datatype it stands for is kept as
// ffbm:intendedDatatype, for a SHACL sh:datatype check later.

import { findRefMode, findCompositePI } from '../utils/refMode.js'
import { valueKindName } from '../utils/datatypeValues.js'
import { isDeonticUniqueness, isDeonticMandatory } from '../logic/modality.js'

export const FFBM_NS = 'https://freefbm.org/ns/owl#'

// Sorts of FBM (value kinds of datatypeValues.js) as OWL 2 datatypes.
const DATATYPE = {
  string: 'xsd:string', text: 'xsd:string', integer: 'xsd:integer', decimal: 'xsd:decimal',
  float: 'xsd:double', boolean: 'xsd:boolean', yesNo: 'xsd:boolean', datetime: 'xsd:dateTime',
  language: 'xsd:language', binary: 'xsd:hexBinary', hexBinary: 'xsd:hexBinary', base64Binary: 'xsd:base64Binary',
}
// Sorts whose XML Schema datatype is not in the OWL 2 datatype map.
const OUTSIDE_OWL = {
  date: 'xsd:date', time: 'xsd:time', gYear: 'xsd:gYear', gYearMonth: 'xsd:gYearMonth', gMonth: 'xsd:gMonth',
  gMonthDay: 'xsd:gMonthDay', gDay: 'xsd:gDay', duration: 'xsd:duration',
  dayTimeDuration: 'xsd:dayTimeDuration', yearMonthDuration: 'xsd:yearMonthDuration',
}

// ── names ───────────────────────────────────────────────────────────────────

const words = (t) => String(t ?? '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const upper1 = (w) => w ? w[0].toUpperCase() + w.slice(1) : ''
const lower1 = (w) => w ? w[0].toLowerCase() + w.slice(1) : ''
export const pascalName = (t) => words(t).map(upper1).join('')
export const camelName = (t) => lower1(pascalName(t))

// A Turtle string literal.
export function turtleString(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + '"'
}
const langTag = (l) => /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(l ?? '') ? `@${l}` : ''

// The default base IRI for a schema name.
export function defaultOwlBase(name) {
  const slug = String(name ?? 'model').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'model'
  return `http://example.org/freefbm/${slug}#`
}

// ── the export ──────────────────────────────────────────────────────────────

export function exportOwl(state, { schemaId = null, name = null, base = null } = {}) {
  const report = []
  const note = (text) => report.push({ level: 'note', text })
  const warn = (text) => report.push({ level: 'warn', text })
  // remarks of one kind about many elements, reported as one line each
  const lists = new Map()
  const listed = (key, item) => { if (!lists.has(key)) lists.set(key, []); if (!lists.get(key).includes(item)) lists.get(key).push(item) }

  const schemas = state.schemas ?? []
  const schema = schemas.find(s => s.id === schemaId) ?? schemas.find(s => s.profile !== 'relational') ?? null
  const sid = schema?.id ?? null
  const inSchema = (x) => !sid || schemas.length <= 1 || x.schemaId === sid || x.schemaId == null
  const allOts = (state.objectTypes ?? []).filter(inSchema)
  const allFacts = (state.facts ?? []).filter(inSchema)
  const allSubtypes = (state.subtypes ?? []).filter(inSchema)
  const constraints = (state.constraints ?? []).filter(inSchema)
  const modelName = name || schema?.name || 'Model'
  base = base || defaultOwlBase(modelName)

  const baseLang = state.baseLanguage ?? schema?.language ?? 'en'
  const viewLang = state.viewLanguage ?? baseLang
  // An element's name in the base language (IRIs are minted from it, so that
  // they do not depend on the view language), and its labels per language.
  const baseName = (el, key = 'name') => (viewLang === baseLang ? el[key] : el.lexicon?.[baseLang]?.[key] ?? el[key]) ?? ''
  const labelsOf = (el, key = 'name') => {
    const out = new Map()
    if (el[key]) out.set(viewLang, el[key])
    for (const [l, lex] of Object.entries(el.lexicon ?? {})) if (lex?.[key] && !out.has(l)) out.set(l, lex[key])
    return [...out].map(([l, t]) => turtleString(t) + langTag(l))
  }

  // ── what is exported ──────────────────────────────────────────────────────
  const fullyDerived = (x) => x.derivation === 'derived'
  const ots = allOts.filter(o => !fullyDerived(o))
  const leftOutTypes = allOts.filter(fullyDerived)
  const otById = new Map(ots.map(o => [o.id, o]))
  const objectified = new Map(allFacts.filter(f => f.objectified && !fullyDerived(f)).map(f => [f.id, f]))
  const isClassId = (id) => otById.get(id)?.kind === 'entity' || objectified.has(id)
  const isValueId = (id) => otById.get(id)?.kind === 'value'
  const nameOfPlayer = (id) => otById.has(id) ? baseName(otById.get(id)) : objectified.has(id) ? baseName(objectified.get(id), 'objectifiedName') || 'Fact' : '?'
  for (const t of leftOutTypes) listed('derivedType', t.name)

  // A fully derived type is left out; a role it plays in a stored fact type,
  // or a subtype link to it, goes to its nearest exported supertype, and that
  // its players are its members is a residual constraint (its rule).
  const derivedIds = new Set([...leftOutTypes.map(t => t.id), ...allFacts.filter(f => f.objectified && fullyDerived(f)).map(f => f.id)])
  const lift = (id, seen = new Set()) => {
    if (!derivedIds.has(id)) return isClassId(id) || isValueId(id) ? id : null
    seen.add(id)
    for (const st of allSubtypes) if (st.subId === id && !seen.has(st.superId)) { const r = lift(st.superId, seen); if (r) return r }
    return null
  }
  const facts = []
  for (const f of allFacts) {
    if (fullyDerived(f)) { listed('derivedFact', factLabel(f)); continue }
    const roles = f.roles.map(r => { const to = lift(r.objectTypeId); return to && { ...r, objectTypeId: to, liftedFrom: to !== r.objectTypeId ? r.objectTypeId : undefined } })
    if (roles.some(r => !r)) { warn(`${factLabel(f)} is left out: a role's player is not exported and has no exported supertype.`); continue }
    for (const r of roles) if (r.liftedFrom) listed('lifted', `${nameOfAny(r.liftedFrom)} (as ${nameOfPlayer(r.objectTypeId)})`)
    facts.push(roles.some(r => r.liftedFrom) ? { ...f, roles, orig: f } : f)
  }
  function nameOfAny(id) { return allOts.find(o => o.id === id)?.name ?? allFacts.find(x => x.id === id)?.objectifiedName ?? '?' }
  const semi = [...ots, ...facts].filter(x => x.derivation === 'semiDerived')
  if (semi.length) note(`${semi.length} semi-derived element${semi.length > 1 ? 's are' : ' is'} written as stored; ${semi.length > 1 ? 'their' : 'its'} derivation rule${semi.length > 1 ? 's are' : ' is'} not exported yet.`)

  function factLabel(f) {
    f = f.orig ?? f
    if (f.objectifiedName) return f.objectifiedName
    const rd = readingsOf(f)[0]
    return rd ? readingText(f, rd, nameOfAny) : f.id
  }

  // ── IRIs ──────────────────────────────────────────────────────────────────
  const usedLocals = new Set()
  const mint = (want, fallback) => {
    let l = want || fallback
    if (/^[0-9]/.test(l)) l = `_${l}`
    let out = l, n = 2
    while (usedLocals.has(out)) out = `${l}${n++}`
    usedLocals.add(out)
    return out
  }
  const iri = (local) => `:${local}`

  // classes and datatypes first, so they get the plain names
  const iriOf = new Map()   // element id → IRI
  for (const o of ots) iriOf.set(o.id, iri(mint(pascalName(baseName(o)), o.kind === 'value' ? 'Value' : 'Entity')))
  for (const f of objectified.values()) iriOf.set(f.id, iri(mint(pascalName(baseName(f, 'objectifiedName')), 'Fact')))

  // how each fact type is written
  const info = new Map()   // fact id → { mode, subj, obj, data, p, cls, rho[] }
  for (const f of facts) {
    const n = f.roles.length
    const players = f.roles.map(r => r.objectTypeId)
    if (n === 1 && !objectified.has(f.id)) {
      if (!isClassId(players[0])) { listed('valueUnary', factLabel(f)); continue }
      const rd = readingsOf(f)[0]
      const cls = iri(mint(pascalName(`${nameOfPlayer(players[0])} ${rd ? rd.parts.join(' ') : ''}`), 'Unary'))
      info.set(f.id, { mode: 'unary', cls, f })
    } else if (n === 2 && !objectified.has(f.id) && players.some(isClassId)) {
      const subj = isClassId(players[0]) ? 0 : 1, obj = 1 - subj
      const rd = readingsOf(f).find(r => r.roleOrder[0] === subj)
      const objName = nameOfPlayer(players[obj])
      const want = rd ? camelName(`${rd.parts[1]} ${objName} ${rd.parts[2]}`) : camelName(`has ${objName}`)
      const label = (rd ? `${rd.parts[1]} ${nameOfPlayer(players[obj])} ${rd.parts[2]}` : `has ${nameOfPlayer(players[obj])}`).replace(/\s+/g, ' ').trim()
      info.set(f.id, { mode: 'property', subj, obj, data: !isClassId(players[obj]), p: iri(mint(want, 'relates')), label, f })
    } else {
      let clsName
      if (objectified.has(f.id)) clsName = iriOf.get(f.id)
      else {
        const rd = readingsOf(f)[0]
        clsName = iri(mint(pascalName(rd ? readingText(f, rd, nameOfPlayer) : players.map(nameOfPlayer).join(' ')), 'Fact'))
      }
      const stem = lower1(clsName.slice(1))
      const labels = f.roles.map(r => r.roleName || nameOfPlayer(r.objectTypeId))
      const rho = f.roles.map((r, i) => {
        const dup = !r.roleName && labels.filter(l => l === labels[i]).length > 1
        return iri(mint(`${stem}${pascalName(labels[i])}${dup ? i + 1 : ''}`, `${stem}Role${i + 1}`))
      })
      info.set(f.id, { mode: 'reified', cls: clsName, rho, f, objectified: objectified.has(f.id) })
    }
  }

  // ── Turtle ────────────────────────────────────────────────────────────────
  const sections = { classes: [], datatypes: [], properties: [], structure: [], constraints: [] }
  const block = (sink, subject, pairs, comment) => {
    const ps = pairs.filter(p => p && p[1] != null && p[1] !== '')
    if (comment) sink.push(`# ${comment}`)
    sink.push(`${subject}${ps.map(([p, o], i) => `${i ? ' ;\n    ' : ' '}${p} ${Array.isArray(o) ? o.join(', ') : o}`).join('')} .`)
    sink.push('')
  }
  let blankNo = 0
  const blank = () => `_:k${++blankNo}`
  // an RDF list with labelled nodes, so that an axiom annotation can name it
  const labelledList = (items, sink) => {
    const nodes = items.map(blank)
    items.forEach((it, i) => sink.push(`${nodes[i]} rdf:first ${it} ; rdf:rest ${nodes[i + 1] ?? 'rdf:nil'} .`))
    return nodes[0] ?? 'rdf:nil'
  }
  const list = (items) => `( ${items.join(' ')} )`

  // O_s axioms, with their annotation
  const osAxiom = (s, p, o, comment, pre = []) => {
    const sink = sections.structure
    if (comment) sink.push(`# ${comment}`)
    sink.push(...pre, `${s} ${p} ${o} .`)
    sink.push(`[] a owl:Axiom ; owl:annotatedSource ${s} ; owl:annotatedProperty ${p} ; owl:annotatedTarget ${o} ; ffbm:part "O_s" .`, '')
  }
  // O_c axioms, once each
  const ocSeen = new Set()
  let ocCount = 0
  const ocAxiom = (text, comment) => {
    if (ocSeen.has(text)) return
    ocSeen.add(text); ocCount++
    if (comment) sections.constraints.push(`# ${comment}`)
    sections.constraints.push(text, '')
  }

  // property expressions: { p, inv, data }
  const expr = (e) => e.inv ? `[ owl:inverseOf ${e.p} ]` : e.p
  const some = (e, filler) => `[ a owl:Restriction ; owl:onProperty ${expr(e)} ; owl:someValuesFrom ${filler ?? (e.data ? 'rdfs:Literal' : 'owl:Thing')} ]`
  const keyAxiomText = (cls, exprs, listOf) => `${cls} owl:hasKey ${listOf(exprs.map(expr))}`
  // the property expression from role `from` of a binary written as a property
  const along = (fi, from) => fi.subj === from ? { p: fi.p, inv: false, data: fi.data } : { p: fi.p, inv: true, data: false }

  // ── classes ─────────────────────────────────────────────────────────────
  const docPairs = (el) => [['rdfs:comment', el.definition ? turtleString(el.definition) : null], ['skos:note', el.note ? turtleString(el.note) : null]]
  for (const o of ots) {
    if (o.kind !== 'entity') continue
    block(sections.classes, iriOf.get(o.id), [['a', 'owl:Class'], ['rdfs:label', labelsOf(o)], ...docPairs(o)])
  }
  for (const f of objectified.values()) {
    if (!info.has(f.id)) continue
    block(sections.classes, iriOf.get(f.id), [['a', 'owl:Class'], ['rdfs:label', labelsOf(f, 'objectifiedName')],
      ['ffbm:reading', readingLiterals(f)], ...docPairs(f)], `objectified fact type, reified (one node per fact)`)
    if (f.objectifiedKind === 'value') listed('objectifiedValue', f.objectifiedName)
  }
  for (const fi of info.values()) {
    if (fi.mode === 'unary') {
      block(sections.classes, fi.cls, [['a', 'owl:Class'], ['rdfs:label', turtleString(readingText(fi.f, readingsOf(fi.f)[0], nameOfPlayer))],
        ['ffbm:reading', readingLiterals(fi.f)], ...docPairs(fi.f)], 'unary fact type')
    } else if (fi.mode === 'reified' && !fi.objectified) {
      block(sections.classes, fi.cls, [['a', 'owl:Class'], ['ffbm:reading', readingLiterals(fi.f)], ...docPairs(fi.f)],
        `fact type of ${fi.f.roles.length} roles${fi.f.roles.length === 2 ? ' between value types' : ''}, reified (one node per fact)`)
    }
  }

  // ── datatypes ─────────────────────────────────────────────────────────────
  const provisional = []
  for (const o of ots) {
    if (o.kind !== 'value') continue
    const kind = valueKindName(o.datatypeAssignment)
    let dt = DATATYPE[kind], intended = null
    if (!dt && OUTSIDE_OWL[kind]) { dt = 'rdfs:Literal'; intended = OUTSIDE_OWL[kind]; provisional.push(o.name) }
    if (!dt) {
      dt = 'rdfs:Literal'
      listed(kind ? 'otherDatatype' : 'noDatatype', kind ? `${o.name} (${o.datatypeAssignment?.datatypeId})` : o.name)
    }
    block(sections.datatypes, iriOf.get(o.id), [['a', 'rdfs:Datatype'], ['rdfs:label', labelsOf(o)], ['owl:equivalentClass', dt],
      ['ffbm:intendedDatatype', intended], ...docPairs(o)],
      intended ? `PROVISIONAL: ${intended} is not in the OWL 2 datatype map; rdfs:Literal keeps the ontology in OWL 2 DL` : null)
    if (o.valueRange?.length) listed('valueRange', o.name)
  }
  if (provisional.length) warn(`Provisional: ${provisional.join(', ')} ${provisional.length > 1 ? 'have' : 'has'} a date, time or duration datatype, which OWL 2 DL lacks; written as rdfs:Literal with ffbm:intendedDatatype until the choice between the design note's two workarounds is made.`)

  // ── properties ────────────────────────────────────────────────────────────
  for (const fi of info.values()) {
    const f = fi.f
    if (fi.mode === 'property') {
      const players = f.roles.map(r => r.objectTypeId)
      block(sections.properties, fi.p, [['a', fi.data ? 'owl:DatatypeProperty' : 'owl:ObjectProperty'],
        ['rdfs:label', turtleString(fi.label)],
        ['ffbm:reading', readingLiterals(f)], ...docPairs(f),
        ['rdfs:domain', iriOf.get(players[fi.subj])], ['rdfs:range', iriOf.get(players[fi.obj])]])
    } else if (fi.mode === 'reified') {
      f.roles.forEach((r, i) => {
        const data = !isClassId(r.objectTypeId)
        block(sections.properties, fi.rho[i], [['a', data ? 'owl:DatatypeProperty' : 'owl:ObjectProperty'],
          ['a', 'owl:FunctionalProperty'],
          ['rdfs:label', turtleString(`role ${i + 1} (${r.roleName || nameOfPlayer(r.objectTypeId)}) of ${fi.cls.slice(1)}`)],
          ['rdfs:domain', fi.cls], ['rdfs:range', iriOf.get(r.objectTypeId)]])
        ocAxiom(`${fi.cls} rdfs:subClassOf ${some({ p: fi.rho[i], data })} .`, `every ${fi.cls.slice(1)} node has role ${i + 1}`)
      })
    } else if (fi.mode === 'unary') {
      ocAxiom(`${fi.cls} rdfs:subClassOf ${iriOf.get(f.roles[0].objectTypeId)} .`, `the player of ${fi.cls.slice(1)}`)
    }
  }

  // ── O_s: subtype links ────────────────────────────────────────────────────
  const supersOf = new Map()
  for (const st of allSubtypes) {
    if (isValueId(st.subId) || isValueId(st.superId)) { listed('valueSubtype', `${nameOfPlayer(st.subId)} ⊑ ${nameOfPlayer(st.superId)}`); continue }
    if (derivedIds.has(st.subId) || !isClassId(st.subId)) continue   // the link of a derived type is part of its rule
    const sup = lift(st.superId)
    if (!sup || !isClassId(sup) || (supersOf.get(st.subId) ?? []).includes(sup)) continue
    if (sup !== st.superId) listed('liftedLink', `${nameOfPlayer(st.subId)} ⊑ ${nameOfAny(st.superId)} (as ⊑ ${nameOfPlayer(sup)})`)
    supersOf.set(st.subId, [...(supersOf.get(st.subId) ?? []), sup])
    osAxiom(iriOf.get(st.subId), 'rdfs:subClassOf', iriOf.get(sup), `subtype link ${nameOfPlayer(st.subId)} ⊑ ${nameOfAny(st.superId)}`)
    if (st.inheritsPreferredIdentifier === false) listed('ownId', nameOfPlayer(st.subId))
  }

  // ── preferred identifiers (O_s) ───────────────────────────────────────────
  const keyed = new Set()      // HasKey texts already written (O_s), so O_c does not repeat them
  const keyText = (cls, exprs) => `${cls}|${exprs.map(expr).join(' ')}`
  const writeOsKey = (cls, exprs, comment) => {
    keyed.add(keyText(cls, exprs))
    const pre = []
    const head = labelledList(exprs.map(expr), pre)
    osAxiom(cls, 'owl:hasKey', head, comment, pre)
  }
  const writeOcKey = (cls, exprs, comment) => {
    if (keyed.has(keyText(cls, exprs))) return
    ocAxiom(`${keyAxiomText(cls, exprs, list)} .`, comment)
  }
  // functional and mandatory on E, which a preferred identifier implies
  const implied = (cls, e, what) => {
    ocAxiom(e.inv ? `${e.p} a owl:InverseFunctionalProperty .` : `${e.p} a owl:FunctionalProperty .`, `${what}: one value per instance`)
    ocAxiom(`${cls} rdfs:subClassOf ${some(e)} .`, `${what}: every instance has a value`)
  }

  // the property expressions from E of an identifier over roles of binaries
  // ({ factId, from }: the role E plays), or null when one is not a property
  const exprsOf = (parts) => {
    const out = []
    for (const { factId, from } of parts) {
      const fi = info.get(factId)
      if (fi?.mode !== 'property') return null
      out.push(along(fi, from))
    }
    return out
  }
  const identified = new Set()
  const entityKinds = [...ots.filter(o => o.kind === 'entity'), ...objectified.values()]
  for (const e of entityKinds) {
    if (!info.has(e.id) && objectified.has(e.id)) continue
    const cls = iriOf.get(e.id)
    const rm = findRefMode(e, allFacts, allOts)
    const cp = !rm && findCompositePI(e, allFacts, allOts, constraints)
    let parts = null
    if (rm) parts = [{ factId: rm.factId, from: 1 - rm.vtRoleIndex }]
    else if (cp?.factIds) parts = cp.factIds.map((fid, k) => ({ factId: fid, from: cp.entityRoleIndices[k] }))
    else if (cp && cp.factId && (allFacts.find(f => f.id === cp.factId)?.roles.length === 2)) parts = [{ factId: cp.factId, from: cp.entityRoleIndex }]
    if (parts) {
      const exprs = exprsOf(parts)
      if (!exprs) { listed('reifiedId', nameOfPlayer(e.id)); identified.add(e.id); continue }
      writeOsKey(cls, exprs, `preferred identifier of ${nameOfPlayer(e.id)}`)
      exprs.forEach(x => implied(cls, x, `identifier of ${nameOfPlayer(e.id)}`))
      identified.add(e.id)
    } else if (cp) {
      listed('reifiedId', nameOfPlayer(e.id))
      identified.add(e.id)
    }
  }
  // reified fact types: one node per tuple
  for (const fi of info.values()) {
    if (fi.mode !== 'reified') continue
    const exprs = fi.rho.map((p, i) => ({ p, data: !isClassId(fi.f.roles[i].objectTypeId) }))
    if (fi.objectified && identified.has(fi.f.id)) writeOcKey(fi.cls, exprs, `${fi.cls.slice(1)}: one node per fact (it has an identifier of its own)`)
    else { writeOsKey(fi.cls, exprs, `${fi.cls.slice(1)}: one node per fact`); identified.add(fi.f.id) }
  }
  // entity types that inherit an identifier need nothing; the others have none
  const ownPI = (id) => identified.has(id) || (() => { const t = allOts.find(o => o.id === id); return !!t && !!(findRefMode(t, allFacts, allOts) || findCompositePI(t, allFacts, allOts, constraints)) })()
  const inherits = (id, seen = new Set()) => (allSubtypes.some(st => st.subId === id && st.inheritsPreferredIdentifier !== false
    && (ownPI(st.superId) || (!seen.has(st.superId) && inherits(st.superId, new Set([...seen, id]))))))
  for (const o of ots) if (o.kind === 'entity' && !identified.has(o.id) && !inherits(o.id)) listed('noId', o.name)

  // ── roots (O_c) ───────────────────────────────────────────────────────────
  const roots = [
    ...ots.filter(o => o.kind === 'entity' && !supersOf.has(o.id)).map(o => iriOf.get(o.id)),
    ...[...info.values()].filter(fi => fi.mode === 'reified' && !supersOf.has(fi.f.id)).map(fi => fi.cls),
  ]
  if (roots.length) {
    ocAxiom(`owl:Thing rdfs:subClassOf ${roots.length === 1 ? roots[0] : `[ a owl:Class ; owl:unionOf ${list(roots)} ]`} .`, 'every individual is an instance of a root type (closed vocabulary)')
    if (roots.length > 1) ocAxiom(`[] a owl:AllDisjointClasses ; owl:members ${list(roots)} .`, 'the root types are disjoint')
  }

  // ── internal uniqueness ───────────────────────────────────────────────────
  for (const fi of info.values()) {
    const f = fi.f
    for (const u of f.uniqueness ?? []) {
      const roles = [...u.roles].sort((a, b) => a - b)
      if (isDeonticUniqueness(f, u.roles)) { listed('deontic', `uniqueness on ${factLabel(f)}`); continue }
      const what = `uniqueness on ${factLabel(f)}`
      if (fi.mode === 'unary') continue
      if (fi.mode === 'property') {
        if (roles.length === 2) continue   // spanning: set semantics
        const r = roles[0]
        const players = f.roles.map(x => x.objectTypeId)
        if (r === fi.subj) ocAxiom(`${fi.p} a owl:FunctionalProperty .`, `${what}: each ${nameOfPlayer(players[fi.subj])} has at most one`)
        else if (!fi.data) ocAxiom(`${fi.p} a owl:InverseFunctionalProperty .`, `${what}: each ${nameOfPlayer(players[fi.obj])} for at most one`)
        else writeOcKey(iriOf.get(players[fi.subj]), [{ p: fi.p, data: true }], `${what}: each ${nameOfPlayer(players[fi.obj])} for at most one (no inverse functional data properties)`)
      } else {
        if (roles.length === f.roles.length) {
          // spanning: the all-roles key, in O_s or O_c already
          continue
        }
        writeOcKey(fi.cls, roles.map(i => ({ p: fi.rho[i], data: !isClassId(f.roles[i].objectTypeId) })), what)
      }
    }
    if ((f.internalFrequency ?? []).length) listed('frequency', factLabel(f))
    if (f.roles.some(r => r.valueRange?.length)) listed('roleRange', factLabel(f))
  }

  // ── mandatory roles ───────────────────────────────────────────────────────
  for (const fi of info.values()) {
    const f = fi.f
    f.roles.forEach((r, i) => {
      if (!r.mandatory) return
      if (isDeonticMandatory(r)) { listed('deontic', `mandatory role of ${nameOfPlayer(r.objectTypeId)} in ${factLabel(f)}`); return }
      if (r.liftedFrom) { listed('liftedMandatory', `${nameOfAny(r.liftedFrom)} in ${factLabel(f)}`); return }
      const what = `mandatory role of ${nameOfPlayer(r.objectTypeId)} in ${factLabel(f)}`
      if (!isClassId(r.objectTypeId)) {
        listed('valueMandatory', `${nameOfPlayer(r.objectTypeId)} in ${factLabel(f)}`)
        return
      }
      const cls = iriOf.get(r.objectTypeId)
      if (fi.mode === 'unary') ocAxiom(`${cls} rdfs:subClassOf ${fi.cls} .`, what)
      else if (fi.mode === 'property') ocAxiom(`${cls} rdfs:subClassOf ${some(along(fi, i))} .`, what)
      else ocAxiom(`${cls} rdfs:subClassOf ${some({ p: fi.rho[i], inv: true }, fi.cls)} .`, what)
    })
  }

  // ── external constraints ──────────────────────────────────────────────────
  const later = {}
  for (const c of constraints) {
    if (c.constraintType !== 'uniqueness') { later[c.constraintType ?? 'other'] = (later[c.constraintType ?? 'other'] ?? 0) + 1; continue }
    if (c.isPreferredIdentifier) continue   // written with the identifiers
    if (c.deontic) { listed('deontic', `external uniqueness${c.name ? ` ${c.name}` : ''}`); continue }
    // over the far roles of binaries from one entity type: HasKey (O_c)
    const seq = (c.sequences ?? [])[0] ?? []
    const parts = []
    let owner = null, ok = seq.length > 0 && !c.untranslatedJoin
    const used = new Set()
    for (const m of seq) {
      const fi = m.kind === 'role' && info.get(m.factId)
      if (!fi || fi.mode !== 'property' || used.has(m.factId)) { ok = false; break }
      used.add(m.factId)
      const from = 1 - m.roleIndex
      const player = fi.f.roles[from].objectTypeId
      if (owner == null) owner = player
      if (owner !== player || !isClassId(player)) { ok = false; break }
      parts.push(along(fi, from))
    }
    if (c.targetObjectTypeId && owner && c.targetObjectTypeId !== owner) ok = false
    if (!ok) { listed('externalUniqueness', c.name || c.normaName || c.id); continue }
    writeOcKey(iriOf.get(owner), parts, `external uniqueness over the roles of ${nameOfPlayer(owner)}: an alternate reference scheme`)
  }
  const laterKinds = Object.entries(later)
  if (laterKinds.length) note(`Left for a later stage: ${laterKinds.map(([k, n]) => `${n} ${k} constraint${n > 1 ? 's' : ''}`).join(', ')}.`)
  const cards = [...ots, ...objectified.values()].filter(t => t.cardinalityRange?.length)
  if (cards.length) note(`Left for a later stage: the cardinality ranges of ${cards.map(t => t.name ?? t.objectifiedName).join(', ')}.`)
  const dependent = ots.filter(o => o.kind === 'entity' && !o.isIndependent).length
  if (dependent) note('Implicit participation (an instance of a type that is not independent plays some role) is left for a later stage.')

  // ── grouped remarks ───────────────────────────────────────────────────────
  const TEMPLATES = [
    ['derivedType', 'note', (l) => `Fully derived, left out (the export writes the stored part only): ${l}.`],
    ['derivedFact', 'note', (l) => `Fully derived fact types left out: ${l}.`],
    ['lifted', 'note', (l) => `Roles of fully derived types are written as roles of their nearest exported supertype; that their players are members is a residual constraint: ${l}.`],
    ['liftedLink', 'note', (l) => `Subtype links to fully derived types go to their nearest exported supertype: ${l}.`],
    ['liftedMandatory', 'warn', (l) => `Mandatory roles of fully derived types are residual constraints, not exported yet: ${l}.`],
    ['valueSubtype', 'warn', (l) => `Subtype links between value types are left out (OWL has no such subdatatypes): ${l}.`],
    ['ownId', 'note', (l) => `Subtypes with an identifier of their own (an open point of the design note; their own identifier is written as for any entity type): ${l}.`],
    ['reifiedId', 'warn', (l) => `Preferred identifiers that go through a reified fact type, which HasKey cannot express (residual constraints, not exported yet): ${l}.`],
    ['noId', 'warn', (l) => `No preferred identifier, so no HasKey (fragment condition F1 of the design note): ${l}.`],
    ['noDatatype', 'note', (l) => `Value types without a datatype, written as rdfs:Literal: ${l}.`],
    ['otherDatatype', 'note', (l) => `Datatypes without an OWL counterpart, written as rdfs:Literal: ${l}.`],
    ['valueMandatory', 'warn', (l) => `Mandatory roles of value types are residual constraints (values are not subjects in OWL), not exported yet: ${l}.`],
    ['externalUniqueness', 'warn', (l) => `External uniqueness constraints that are not over the roles of binaries from one entity type are residual constraints, not exported yet: ${l}.`],
    ['valueUnary', 'warn', (l) => `Unaries played by value types are left out: ${l}.`],
    ['objectifiedValue', 'note', (l) => `Objectified as value types, written as classes of reified facts like the others: ${l}.`],
    ['valueRange', 'note', (l) => `Left for a later stage, the value ranges of ${l}.`],
    ['roleRange', 'note', (l) => `Left for a later stage, the role value ranges of ${l}.`],
    ['frequency', 'note', (l) => `Left for a later stage, the frequency constraints on ${l}.`],
    ['deontic', 'note', (l) => `Deontic constraints are not part of validity; left for a later stage (SHACL warnings): ${l}.`],
  ]
  for (const [key, level, text] of TEMPLATES) {
    const items = lists.get(key)
    if (!items?.length) continue
    const shown = items.length > 12 ? `${items.slice(0, 12).join(', ')} and ${items.length - 12} more` : items.join(', ')
    report.push({ level, text: text(shown) })
  }

  // ── the document ──────────────────────────────────────────────────────────
  const date = new Date().toISOString().slice(0, 10)
  const header = [
    `# ${modelName}: an OWL 2 ontology written by FreeFBM (OWL export, stage 1), ${date}.`,
    '#',
    '# The split follows docs/logic/owl-export.tex: axioms annotated ffbm:part "O_s" are',
    '# the structure (subclass links between FBM types, the HasKey axioms that identify',
    '# instances); every other logical axiom is a constraint (O_c). A graph is valid when',
    '# it uses only this vocabulary and its canonical interpretation satisfies O_c (model',
    '# checking, not OWL consistency).',
    '',
    `@prefix : <${base}> .`,
    '@prefix owl: <http://www.w3.org/2002/07/owl#> .',
    '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
    '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
    '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
    '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .',
    `@prefix ffbm: <${FFBM_NS}> .`,
    '',
    `<${base.replace(/#$/, '')}> a owl:Ontology ;`,
    `    rdfs:label ${turtleString(modelName)} ;`,
    `    rdfs:comment ${turtleString('Exported from FreeFBM (OWL export, stage 1).')} .`,
    '',
    'ffbm:part a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('"O_s" on an axiom of the structure: subclass links and identifying keys. Unannotated logical axioms are constraints (O_c).')} .`,
    'ffbm:reading a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('A reading of the fact type the element stands for.')} .`,
    'ffbm:intendedDatatype a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('The XML Schema datatype a value type stands for when OWL 2 DL lacks it (provisional).')} .`,
    'skos:note a owl:AnnotationProperty .',
    '',
  ]
  const part = (title, lines) => lines.length ? [`# ── ${title} ${'─'.repeat(Math.max(3, 70 - title.length))}`, '', ...lines] : []
  const ttl = [
    ...header,
    ...part('Classes: entity types, objectified and reified fact types, unaries', sections.classes),
    ...part('Datatypes: value types', sections.datatypes),
    ...part('Properties: binary fact types and the roles of reified ones', sections.properties),
    ...part('Structure (O_s): subtype links and identifiers', sections.structure),
    ...part('Constraints (O_c)', sections.constraints),
  ].join('\n').replace(/\n{3,}/g, '\n\n')

  report.unshift({ level: 'note', text: `${ots.filter(o => o.kind === 'entity').length + objectified.size} entity types and objectified fact types, ${ots.filter(o => o.kind === 'value').length} value types and ${info.size} fact types written; ${ocCount} constraint axioms. Base IRI ${base}` })
  return { ttl, report, base }

  // ── readings ──────────────────────────────────────────────────────────────
  function readingsOf(f) {
    const n = f.roles.length
    const id = Array.from({ length: n }, (_, i) => i)
    const pick = (el) => viewLang === baseLang ? el : { ...el, ...(el.lexicon?.[baseLang]?.readings ? { readingParts: null, alternativeReadings: el.lexicon[baseLang].readings } : {}) }
    const g = pick(f)
    return [
      ...(g.readingParts ? [{ roleOrder: id, parts: g.readingParts }] : []),
      ...(g.alternativeReadings ?? []).filter(r => r?.parts && r?.roleOrder),
    ].filter(r => r.parts.length === n + 1)
  }
  function readingText(f, rd, nameOf) {
    let s = rd.parts[0] ?? ''
    rd.roleOrder.forEach((ri, k) => { s += ` ${nameOf(f.roles[ri]?.objectTypeId)} ${rd.parts[k + 1] ?? ''}` })
    return s.replace(/\s+/g, ' ').trim()
  }
  function readingLiterals(f) {
    const out = []
    const n = f.roles.length
    const id = Array.from({ length: n }, (_, i) => i)
    const live = [
      ...(f.readingParts ? [{ roleOrder: id, parts: f.readingParts }] : []),
      ...(f.alternativeReadings ?? []).filter(r => r?.parts && r?.roleOrder),
    ]
    const liveName = (oid) => otById.get(oid)?.name ?? objectified.get(oid)?.objectifiedName ?? '?'
    for (const rd of live) if (rd.parts.length === n + 1) out.push(turtleString(readingText(f, rd, liveName)) + langTag(viewLang))
    for (const [l, lex] of Object.entries(f.lexicon ?? {})) {
      if (l === viewLang) continue
      const nm = (oid) => (otById.get(oid) ?? objectified.get(oid))?.lexicon?.[l]?.[otById.has(oid) ? 'name' : 'objectifiedName'] ?? liveName(oid)
      for (const rd of lex?.readings ?? []) if (rd?.parts?.length === n + 1 && rd.roleOrder) out.push(turtleString(readingText(f, rd, nm)) + langTag(l))
    }
    return out.length ? out : null
  }
}
