// Import of an OWL ontology with its SHACL shapes (and a data graph) into a
// new ORM2 schema: stage 5 of the OWL and SHACL plan (docs/logic/owl-export.tex,
// section sec:import). Stage 5a reads FreeFBM's own exports back: the
// ontology's ffbm: annotations (ids, readings as {i} templates, the subject
// role of a property, datatypes, derivations) and O_s marks give the
// vocabulary, subtype links and identifiers, and each shape's ffbm:checks
// names the constraint it checks (`<fact>:uc:<roles>`, `<fact>:mand:<i>`,
// `<fact>:pi:<roles>`, a constraint's id), so internal constraints come back
// from their keys.
//
// importOwl({ ontology, shapes, data }) → { data, log, name }: `data` is a
// model in the file format, as importNorma gives one.

import { Parser, DataFactory } from 'n3'
import { parseFormulaText } from '../logic/formulaText.js'
import { formulaToRule } from '../logic/formulaToRule.js'
import { asGraphical } from '../mapping/recognise.js'
import { languageForm } from '../logic/languageForms.js'
import { sparqlFormula, coreFormula, tidyCounts, canon, Unreadable } from './shapeFormulas.js'
import { exportOwl, defaultOwlBase, namespaceIriBelow } from '../export/owl.js'
import { readPopulationGraph } from '../export/owlData.js'
import { HEADER_FIELDS } from '../export/iriTemplates.js'
import { importPlainOwl, isPlainOntology } from './owlPlain.js'
import { importPlainShacl, importPlainBoth, isShapesGraph, declaresVocabulary } from './shaclPlain.js'
import { RdfXmlParser } from 'rdfxml-streaming-parser'
import { DataFactory as RdfDataFactory } from 'rdf-data-factory'

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
const OWL = 'http://www.w3.org/2002/07/owl#'
const XSD = 'http://www.w3.org/2001/XMLSchema#'
const SH = 'http://www.w3.org/ns/shacl#'
const SKOS = 'http://www.w3.org/2004/02/skos/core#'
const FFBM = 'https://freefbm.org/ns/owl#'
const DCTERMS = 'http://purl.org/dc/terms/'

const TYPE = `${RDF}type`
const LABEL = `${RDFS}label`

// XML Schema datatypes back to FreeFBM's abstract datatypes, when a value
// type has no ffbm:datatype
const ABSTRACT = {
  string: 'text', integer: 'integer', decimal: 'decimal', double: 'float', float: 'float', boolean: 'boolean',
  dateTime: 'datetime', date: 'date', time: 'time', duration: 'duration', hexBinary: 'binary', base64Binary: 'binary',
  gYear: 'gYear', gYearMonth: 'gYearMonth', language: 'language',
}

// ── an RDF graph with indexes ───────────────────────────────────────────────
export function parseTurtle(text, baseIRI) {
  const prefixes = {}
  const quads = new Parser({ baseIRI }).parse(text ?? '', null, (p, iri) => { prefixes[p] = iri.value ?? iri })
  return { quads, prefixes }
}

// RDF/XML (an .owl or .rdf file, as Protégé saves by default) or Turtle,
// told apart by the text: RDF/XML starts with an XML declaration, a comment
// or doctype, or an element with namespaces (Turtle may start with <iri>)
export function isRdfXml(text) {
  const t = text ?? ''
  return /^\s*(?:\uFEFF)?<[?!]/.test(t) || (/^\s*(?:\uFEFF)?<[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?[\s>]/.test(t) && /xmlns/.test(t.slice(0, 4000)))
}
export function parseRdf(text, baseIRI) {
  return isRdfXml(text) ? parseRdfXml(text, baseIRI) : parseTurtle(text, baseIRI)
}
// one factory for every RDF/XML file, so blank nodes of two files stay apart
const rdfXmlFactory = new RdfDataFactory()
export function parseRdfXml(text, baseIRI) {
  const quads = [], prefixes = {}
  const parser = new RdfXmlParser({ baseIRI, dataFactory: rdfXmlFactory })
  let error = null
  // the parser is a stream; read synchronously by taking what it pushes
  parser.push = (q) => { if (q) quads.push(q); return true }
  parser.on('error', (e) => { error ??= e })
  // namespace declarations as prefixes (saxes takes one handler per event, the parser's)
  for (const m of (text ?? '').matchAll(/\sxmlns(?::([\w.-]+))?\s*=\s*["']([^"']*)["']/g)) prefixes[m[1] ?? ''] ??= m[2]
  try { parser.saxParser.write(text ?? '').close() } catch (e) { error ??= e }
  if (error) throw new Error(`Not readable as RDF/XML: ${error.message ?? error}`)
  return { quads, prefixes }
}

// Terms of existing vocabularies that an ontology-bound schema reuses
// (stage 6b of owl-profile.tex): the export writes the schema's labels,
// comments, notes, domains and ranges of them as ffbm:label … ffbm:range,
// and axioms with them on the left as Turtle in ffbm:unasserted, so as not
// to change what the vocabulary says. Read back, they are what they stand for.
const MOVED_BACK = { label: `${RDFS}label`, comment: `${RDFS}comment`, note: `${SKOS}note`, domain: `${RDFS}domain`, range: `${RDFS}range` }
export function withReusedTerms({ quads, prefixes }) {
  if (!quads.some(q => q.predicate.value.startsWith(FFBM) && (q.predicate.value === `${FFBM}unasserted` || q.predicate.value === `${FFBM}reused`))) return { quads, prefixes }
  const reused = new Set(quads.filter(q => q.predicate.value === `${FFBM}reused`).map(q => q.subject.value))
  const out = []
  const head = Object.entries(prefixes ?? {}).map(([p, i]) => `@prefix ${p}: <${i}> .`).join('\n')
  let n = 0
  for (const q of quads) {
    const p = q.predicate.value
    const moved = p.startsWith(FFBM) && reused.has(q.subject.value) ? MOVED_BACK[p.slice(FFBM.length)] : null
    if (moved) { out.push(DataFactory.quad(q.subject, DataFactory.namedNode(moved), q.object)); continue }
    if (p === `${FFBM}unasserted` && q.object.termType === 'Literal') {
      try { out.push(...new Parser({ blankNodePrefix: `un${n++}_` }).parse(`${head}\n${q.object.value}`)) } catch { out.push(q) }
      continue
    }
    out.push(q)
  }
  return { quads: out, prefixes }
}

export class Graph {
  constructor(quads) {
    this.sp = new Map(); this.po = new Map(); this.quads = quads
    for (const q of quads) {
      const s = key(q.subject), p = q.predicate.value, o = q.object
      const k1 = `${s} ${p}`
      if (!this.sp.has(k1)) this.sp.set(k1, [])
      this.sp.get(k1).push(o)
      const k2 = `${p} ${key(o)}`
      if (!this.po.has(k2)) this.po.set(k2, [])
      this.po.get(k2).push(q.subject)
    }
  }
  objects(s, p) { return this.sp.get(`${typeof s === 'string' ? s : key(s)} ${p}`) ?? [] }
  object(s, p) { return this.objects(s, p)[0] ?? null }
  value(s, p) { return this.object(s, p)?.value ?? null }
  subjects(p, o) { return this.po.get(`${p} ${typeof o === 'string' ? o : key(o)}`) ?? [] }
  has(s, p, o) { return this.objects(s, p).some(x => key(x) === (typeof o === 'string' ? o : key(o))) }
  list(head) {
    const out = []
    let n = head, guard = 0
    while (n && n.value !== `${RDF}nil` && guard++ < 10000) {
      const first = this.object(n, `${RDF}first`)
      if (!first) break
      out.push(first)
      n = this.object(n, `${RDF}rest`)
    }
    return out
  }
}
// a node's key: an IRI is itself, a blank node _:label, a literal its text
function key(t) {
  if (typeof t === 'string') return t
  if (t.termType === 'BlankNode') return `_:${t.value}`
  if (t.termType === 'Literal') return `"${t.value}"@${t.language}^^${t.datatype?.value ?? ''}`
  return t.value
}

// ── reading templates ───────────────────────────────────────────────────────
// "{0} has {1}" → { roleOrder: [0, 1], parts: ['', 'has', ''] }; {i:case}
// gives the case of the slot (Polish, German)
export function parseReadingTemplate(text, arity) {
  const re = /\{(\d+)(?::([A-Za-z]+))?\}/g
  const roleOrder = [], cases = [], parts = []
  let last = 0, m
  while ((m = re.exec(text))) {
    parts.push(text.slice(last, m.index).trim())
    roleOrder.push(Number(m[1])); cases.push(m[2] ?? null)
    last = re.lastIndex
  }
  parts.push(text.slice(last).trim())
  if (roleOrder.length !== arity || new Set(roleOrder).size !== arity || roleOrder.some(i => i >= arity)) return null
  return { roleOrder, parts, ...(cases.some(Boolean) ? { cases: cases.map(c => c ?? 'nom') } : {}) }
}

// ── the import ──────────────────────────────────────────────────────────────
// asConstraints: keys of axioms (the result's choices) to read as constraints
// rather than rules, the import dialog's choice
export function importOwl({ ontology, shapes = null, data = null, asConstraints = null }) {
  const log = []
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })

  const ont = withReusedTerms(parseRdf(ontology))
  const shp = shapes ? parseRdf(shapes) : { quads: [], prefixes: {} }
  // an ontology FreeFBM did not write: read at face value (owlPlain.js)
  if (isPlainOntology(ont.quads)) {
    const dataQuads = () => data ? parseRdf(data).quads : []
    // a shapes graph on its own (shaclPlain.js)
    if (isShapesGraph(ont.quads) && !declaresVocabulary(ont.quads)) return importPlainShacl({ quads: ont.quads, data: dataQuads(), asConstraints })
    // an ontology and shapes, in two files or in one (stage 5d)
    if (shp.quads.length && isPlainOntology(shp.quads)) return importPlainBoth({ ontology: ont.quads, shapes: shp.quads, data: dataQuads(), prefixes: ont.prefixes, asConstraints })
    if (isShapesGraph(ont.quads)) return importPlainBoth({ ontology: ont.quads, shapes: ont.quads, data: dataQuads(), prefixes: ont.prefixes, asConstraints })
    // an ontology (owlPlain.js)
    return importPlainOwl({ quads: ont.quads, prefixes: ont.prefixes, asConstraints })
  }
  const g = new Graph([...ont.quads, ...shp.quads])

  const ontIri = g.subjects(TYPE, `${OWL}Ontology`)[0]?.value ?? null
  const ns = ont.prefixes[''] ?? (ontIri ? `${ontIri}#` : null)
  const localOf = (t) => t.value.replace(/^.*[#/]/, '')
  const lang = (ontIri && g.value(ontIri, `${FFBM}language`)) || 'en'
  const str = (s, p) => g.value(s, p)
  const literals = (s, p) => g.objects(s, p).filter(o => o.termType === 'Literal')
  const name = (ontIri && str(ontIri, LABEL)) || ''
  // the model's namespaces (written when it has more than one, or its
  // default has an IRI or a description): an element is in the one whose
  // IRI its own IRI starts with (the longest)
  const nsRecords = ont.quads.filter(q => q.predicate.value === `${FFBM}namespacePrefix`).map(q => q.subject).map(r => ({
    id: str(r, `${FFBM}id`) ?? `ns_${localOf(r)}`,
    prefix: str(r, `${FFBM}namespacePrefix`),
    label: str(r, LABEL) ?? str(r, `${FFBM}namespacePrefix`),
    iri: str(r, `${FFBM}namespaceIri`),
    colour: str(r, `${FFBM}colour`),
    description: str(r, `${RDFS}comment`),
    isDefault: str(r, `${FFBM}defaultNamespace`) === 'true',
    vocabulary: str(r, `${FFBM}vocabulary`) === 'true',
  })).filter(n => n.prefix && n.iri)
  const nsOfIri = (v) => nsRecords.filter(n => v.startsWith(n.iri)).sort((a, b) => b.iri.length - a.iri.length)[0] ?? null
  const inNs = (t) => t?.termType === 'NamedNode' && (!ns || t.value.startsWith(ns) || !!nsOfIri(t.value))

  // labels per language: the model's language gives the name, the others its lexicon
  const labelsOf = (s) => {
    const out = new Map()
    for (const l of literals(s, LABEL)) if (!out.has(l.language || lang)) out.set(l.language || lang, l.value)
    return out
  }
  const nameAndLexicon = (s, key = 'name') => {
    const labels = labelsOf(s)
    const own = labels.get(lang) ?? [...labels.values()][0] ?? localOf(s)
    const lexicon = {}
    for (const [l, t] of labels) if (l !== lang) lexicon[l] = { [key]: t }
    return { own, lexicon }
  }

  // ── axiom annotations: O_s marks, ids and metadata of axioms ─────────────
  const axioms = new Map()   // `${s} ${p} ${o}` → annotation node
  for (const a of g.subjects(TYPE, `${OWL}Axiom`)) {
    const s = g.object(a, `${OWL}annotatedSource`), p = g.object(a, `${OWL}annotatedProperty`), o = g.object(a, `${OWL}annotatedTarget`)
    if (s && p && o) axioms.set(`${key(s)} ${p.value} ${key(o)}`, a)
  }
  const axiomOf = (s, p, o) => axioms.get(`${key(s)} ${p} ${key(o)}`) ?? null
  const isOs = (s, p, o) => { const a = axiomOf(s, p, o); return !!a && str(a, `${FFBM}part`) === 'O_s' }
  // alignments with other ontologies (stage 6b): axioms marked
  // ffbm:alignment, the term as the schema wrote it; IRI → [{ rel, iri }]
  const isAlignment = (s, p, o) => { const a = axiomOf(s, p, o); return !!a && str(a, `${FFBM}alignment`) != null }
  const ALIGN_REL = { [`${OWL}equivalentClass`]: 'equivalent', [`${OWL}equivalentProperty`]: 'equivalent', [`${RDFS}subClassOf`]: 'sub', [`${RDFS}subPropertyOf`]: 'sub', [`${OWL}inverseOf`]: 'inverse' }
  const alignmentsBy = new Map()
  for (const a of g.subjects(TYPE, `${OWL}Axiom`)) {
    const t = str(a, `${FFBM}alignment`), s = g.object(a, `${OWL}annotatedSource`), rel = ALIGN_REL[g.value(a, `${OWL}annotatedProperty`)]
    if (t == null || !s || !rel) continue
    if (!alignmentsBy.has(s.value)) alignmentsBy.set(s.value, [])
    alignmentsBy.get(s.value).push({ rel, iri: t })
  }

  // ── metadata ──────────────────────────────────────────────────────────────
  const propertyDefinitions = []
  const propOfIri = new Map()   // annotation property IRI → definition
  for (const d of g.subjects(TYPE, `${OWL}AnnotationProperty`)) {
    if (!inNs(d)) continue
    const id = str(d, `${FFBM}id`) ?? `prop_${localOf(d)}`
    const def = {
      id, name: str(d, LABEL) ?? localOf(d), category: str(d, `${FFBM}category`) ?? '',
      description: str(d, `${RDFS}comment`) ?? '', type: str(d, `${FFBM}valueType`) ?? 'string',
      options: literals(d, `${FFBM}choice`).map(l => l.value), default: str(d, `${FFBM}default`) ?? '',
    }
    propertyDefinitions.push(def)
    propOfIri.set(d.value, def)
  }
  const groupOfIri = new Map()
  const groups = []
  const groupFor = (gi) => {
    if (groupOfIri.has(gi.value)) return groupOfIri.get(gi.value)
    const grp = { id: str(gi, `${FFBM}id`) ?? `group_${localOf(gi)}`, name: str(gi, LABEL) ?? localOf(gi), members: [] }
    Object.assign(grp, docOf(gi, false))
    groupOfIri.set(gi.value, grp)
    groups.push(grp)
    return grp
  }
  // definition, note and custom property values of a node; its groups get it as a member
  function docOf(s, withGroups = true, memberId = null) {
    const out = {}
    const def = str(s, `${RDFS}comment`), nt = str(s, `${SKOS}note`)
    if (def) out.definition = def
    if (nt) out.note = nt
    const props = {}
    for (const [iri, d] of propOfIri) { const v = str(s, iri); if (v != null) props[d.id] = v }
    if (Object.keys(props).length) out.properties = props
    if (withGroups && memberId) for (const gi of g.objects(s, `${FFBM}inGroup`)) groupFor(gi).members.push(memberId)
    return out
  }

  // ── value types ───────────────────────────────────────────────────────────
  const objectTypes = [], facts = [], subtypes = [], constraints = []
  const otOfIri = new Map()   // class or datatype IRI → object type (or objectified fact type)
  // where each element's IRI first stands in the ontology, so the elements
  // keep the order they were written in
  const firstAt = new Map()
  ont.quads.forEach((q, i) => { if (q.subject.termType === 'NamedNode' && !firstAt.has(q.subject.value)) firstAt.set(q.subject.value, i) })
  const atOf = new Map()   // element id → place
  const idOf = (s, prefix) => {
    const id = str(s, `${FFBM}id`) ?? `${prefix}_${localOf(s)}`
    if (!atOf.has(id)) atOf.set(id, firstAt.get(s.value) ?? Infinity)
    return id
  }
  for (const d of g.subjects(TYPE, `${RDFS}Datatype`)) {
    if (!inNs(d)) continue
    const { own, lexicon } = nameAndLexicon(d)
    const ot = { id: idOf(d, 'vt'), kind: 'value', name: own, datatypeAssignment: datatypeOf(d), ...(Object.keys(lexicon).length && { lexicon }) }
    const range = valueRangeOf(d)
    if (range) ot.valueRange = range
    Object.assign(ot, docOf(d, true, ot.id))
    objectTypes.push(ot)
    otOfIri.set(d.value, ot)
  }
  // value types written without a datatype of their own (feature 5): their
  // value range is on the range of the properties into them (ffbm:rangeType)
  for (const d of [...new Set(g.quads.filter(q => q.predicate.value === `${FFBM}plainDatatype`).map(q => q.subject))]) {
    if (!inNs(d) || otOfIri.has(d.value)) continue
    const { own, lexicon } = nameAndLexicon(d)
    const ot = { id: idOf(d, 'vt'), kind: 'value', name: own, datatypeAssignment: datatypeOf(d), ...(Object.keys(lexicon).length && { lexicon }) }
    const into = g.quads.find(q => q.predicate.value === `${FFBM}rangeType` && q.object.value === d.value)
    const rng = into && g.object(into.subject, `${RDFS}range`)
    const range = rng?.termType === 'BlankNode' ? dataRangeToValueRange(rng) : null
    if (range) ot.valueRange = range
    Object.assign(ot, docOf(d, true, ot.id))
    ot._plain = true
    objectTypes.push(ot)
    otOfIri.set(d.value, ot)
  }
  // the player a property's range stands for: ffbm:rangeType first
  const rangeOfProp = (p) => g.value(p, `${FFBM}rangeType`) ?? g.value(p, `${RDFS}range`)
  function datatypeOf(d) {
    const own = str(d, `${FFBM}datatype`)
    if (own) {
      const [profileId, datatypeId] = own.includes('/') ? own.split('/') : ['abstract', own]
      let params = {}
      try { params = JSON.parse(str(d, `${FFBM}datatypeParams`) ?? '{}') } catch { /* keep none */ }
      return { profileId: profileId || 'abstract', datatypeId, params }
    }
    let eq = g.object(d, `${OWL}equivalentClass`)
    if (eq?.termType === 'BlankNode') eq = g.object(eq, `${OWL}onDatatype`)
    const x = eq?.value?.startsWith(XSD) ? eq.value.slice(XSD.length) : null
    return x && ABSTRACT[x] ? { profileId: 'abstract', datatypeId: ABSTRACT[x], params: {} } : null
  }
  // a value range from the datatype restriction (facets) or enumeration
  function valueRangeOf(d) {
    const eq = g.object(d, `${OWL}equivalentClass`)
    if (eq?.termType !== 'BlankNode') return null
    return dataRangeToValueRange(eq)
  }
  function dataRangeToValueRange(r) {
    const one = g.object(r, `${OWL}oneOf`)
    if (one) return g.list(one).map(l => ({ type: 'single', value: l.value }))
    const union = g.object(r, `${OWL}unionOf`)
    if (union) return g.list(union).flatMap(x => dataRangeToValueRange(x) ?? [])
    const facets = g.object(r, `${OWL}withRestrictions`)
    if (!facets) return null
    const out = { type: 'range', lower: '', upper: '' }
    for (const f of g.list(facets)) {
      for (const [fp, side, open] of [['minInclusive', 'lower', false], ['minExclusive', 'lower', true], ['maxInclusive', 'upper', false], ['maxExclusive', 'upper', true]]) {
        const v = g.value(f, `${XSD}${fp}`)
        if (v != null) { out[side] = v; if (open) out[side === 'lower' ? 'lowerOpen' : 'upperOpen'] = true }
      }
    }
    return [out]
  }

  // ── classes: entity types, objectified and reified fact types, unaries ───
  const roleProps = new Map()   // class IRI → [{ p, number, range, data }]
  for (const p of [...g.subjects(TYPE, `${OWL}ObjectProperty`), ...g.subjects(TYPE, `${OWL}DatatypeProperty`)]) {
    const n = str(p, `${FFBM}roleNumber`)
    if (n == null) continue
    const dom = g.object(p, `${RDFS}domain`)
    if (!dom) continue
    if (!roleProps.has(dom.value)) roleProps.set(dom.value, [])
    roleProps.get(dom.value).push({ p, number: Number(n), range: g.object(p, `${FFBM}rangeType`) ?? g.object(p, `${RDFS}range`), label: str(p, LABEL) })
  }
  for (const list of roleProps.values()) list.sort((a, b) => a.number - b.number)
  const factClasses = []
  for (const c of g.subjects(TYPE, `${OWL}Class`)) {
    if (!inNs(c)) continue
    const isFact = literals(c, `${FFBM}reading`).length > 0 || roleProps.has(c.value)
    if (isFact) { factClasses.push(c); continue }
    const { own, lexicon } = nameAndLexicon(c)
    const ot = { id: idOf(c, 'ot'), kind: 'entity', name: own, ...(Object.keys(lexicon).length && { lexicon }) }
    Object.assign(ot, docOf(c, true, ot.id), derivationOf(c))
    if (str(c, `${FFBM}independent`) === 'true') ot.isIndependent = true
    objectTypes.push(ot)
    otOfIri.set(c.value, ot)
  }
  // objectified fact types are players too: give them their ids first
  for (const c of factClasses) {
    if (roleProps.has(c.value) && literals(c, LABEL).length) otOfIri.set(c.value, { id: idOf(c, 'f'), objectified: true })
  }
  function derivationOf(s) {
    const d = str(s, `${FFBM}derived`)
    if (d !== 'full' && d !== 'semi') return {}
    return { derivation: d === 'full' ? 'derived' : 'semiDerived', _derivationText: literals(s, `${FFBM}derivation`).map(l => l.value) }
  }

  // readings of a fact type: the model language's first is the primary one
  function readingsOf(s, arity, f) {
    const own = [], other = {}
    for (const l of literals(s, `${FFBM}reading`)) {
      const rd = parseReadingTemplate(l.value, arity)
      if (!rd) { warn(`A reading of ${f.id} could not be read: "${l.value}".`); continue }
      const lg = l.language || lang
      if (lg === lang) own.push(rd)
      else (other[lg] ??= []).push(rd)
    }
    const identity = (rd) => rd.roleOrder.every((r, i) => r === i)
    if (own.length && identity(own[0])) {
      f.readingParts = own[0].parts
      f.alternativeReadings = own.slice(1).map(({ roleOrder, parts }) => ({ roleOrder, parts }))
    } else {
      f.readingParts = null
      f.alternativeReadings = own.map(({ roleOrder, parts }) => ({ roleOrder, parts }))
    }
    for (const [lg, rds] of Object.entries(other)) (f.lexicon ??= {})[lg] = { ...(f.lexicon?.[lg] ?? {}), readings: rds }
  }
  // the roles' metadata, from ffbm:role individuals
  function roleMeta(s, roles) {
    for (const r of g.objects(s, `${FFBM}role`)) {
      const i = Number(str(r, `${FFBM}roleNumber`)) - 1
      if (!roles[i]) continue
      const rn = str(r, LABEL)
      if (rn) roles[i].roleName = rn
      Object.assign(roles[i], docOf(r, true, roles[i].id))
    }
  }
  const newFact = (id, roles) => ({ id, kind: 'fact', arity: roles.length, roles, readingParts: null, alternativeReadings: [], uniqueness: [], preferredUniqueness: [], internalFrequency: [] })
  const role = (factId, i, objectTypeId) => ({ id: `${factId}_r${i + 1}`, objectTypeId, roleName: '', mandatory: false })
  const factOfHome = new Map()   // property or class IRI → fact type

  for (const c of factClasses) {
    const id = idOf(c, 'f')
    const rps = roleProps.get(c.value) ?? []
    let f
    if (rps.length) {
      f = newFact(id, rps.map((rp, i) => {
        const r = role(id, i, otOfIri.get(rp.range?.value)?.id ?? null)
        const player = otOfIri.get(rp.range?.value)
        const m = /^role \d+ \((.*)\) of /.exec(rp.label ?? '')
        const playerName = player?.name ?? (player?.objectified ? labelsOf(rp.range).get(lang) : null)
        if (m && m[1] !== playerName) r.roleName = m[1]
        Object.assign(r, docOf(rp.p, true, r.id))
        return r
      }))
      f.rolePropIris = rps.map(rp => rp.p.value)
      if (literals(c, LABEL).length) {
        const { own, lexicon } = nameAndLexicon(c, 'objectifiedName')
        f.objectified = true
        f.objectifiedKind = 'entity'
        f.objectifiedName = own
        if (str(c, `${FFBM}independent`) === 'true') f.isIndependent = true
        for (const [l, x] of Object.entries(lexicon)) (f.lexicon ??= {})[l] = { ...(f.lexicon?.[l] ?? {}), ...x }
      }
    } else {
      // a unary: its player is the class it is a subclass of (O_c)
      const player = g.objects(c, `${RDFS}subClassOf`).find(o => o.termType === 'NamedNode' && !isOs(c, `${RDFS}subClassOf`, o) && !isAlignment(c, `${RDFS}subClassOf`, o))
      f = newFact(id, [role(id, 0, otOfIri.get(player?.value)?.id ?? null)])
    }
    readingsOf(c, f.roles.length, f)
    roleMeta(c, f.roles)
    Object.assign(f, docOf(c, true, f.id), derivationOf(c))
    facts.push(f)
    factOfHome.set(c.value, f)
  }

  // ── properties: binaries written as one property ──────────────────────────
  // the inverse properties an ontology-bound schema names (ffbm:inverse):
  // definitions of their fact type, not fact types of their own
  const inverseProps = new Set(g.quads.filter(q => q.predicate.value === `${FFBM}inverse`).map(q => q.object.value))
  for (const p of [...g.subjects(TYPE, `${OWL}ObjectProperty`), ...g.subjects(TYPE, `${OWL}DatatypeProperty`)]) {
    if (!inNs(p) || str(p, `${FFBM}roleNumber`) != null || inverseProps.has(p.value)) continue
    const id = idOf(p, 'f')
    // a unary written as a boolean property (feature 5): its player is the domain
    if (str(p, `${FFBM}encoding`) === 'boolean') {
      const f = newFact(id, [role(id, 0, otOfIri.get(g.value(p, `${RDFS}domain`))?.id ?? null)])
      f.flagProperty = p.value
      readingsOf(p, 1, f)
      roleMeta(p, f.roles)
      Object.assign(f, docOf(p, true, f.id), derivationOf(p))
      facts.push(f)
      factOfHome.set(p.value, f)
      continue
    }
    const dom = otOfIri.get(g.value(p, `${RDFS}domain`)), rng = otOfIri.get(rangeOfProp(p))
    const subj = Number(str(p, `${FFBM}subjectRole`) ?? 1) - 1
    const players = subj === 0 ? [dom, rng] : [rng, dom]
    const f = newFact(id, players.map((pl, i) => role(id, i, pl?.id ?? null)))
    f.property = p.value
    f.subjectRole = subj
    readingsOf(p, 2, f)
    roleMeta(p, f.roles)
    Object.assign(f, docOf(p, true, f.id), derivationOf(p))
    facts.push(f)
    factOfHome.set(p.value, f)
  }
  const factById = new Map(facts.map(f => [f.id, f]))
  const otById = new Map(objectTypes.map(o => [o.id, o]))

  // ── subtype links (O_s) ───────────────────────────────────────────────────
  for (const q of g.quads) {
    if (q.predicate.value !== `${RDFS}subClassOf` || q.object.termType !== 'NamedNode') continue
    if (!isOs(q.subject, `${RDFS}subClassOf`, q.object)) continue
    const sub = otOfIri.get(q.subject.value), sup = otOfIri.get(q.object.value)
    if (!sub || !sup) continue
    const a = axiomOf(q.subject, `${RDFS}subClassOf`, q.object)
    const st = { id: str(a, `${FFBM}id`) ?? `st_${sub.id}_${sup.id}`, kind: 'subtype', subId: sub.id, superId: sup.id, inheritsPreferredIdentifier: str(a, `${FFBM}ownIdentifier`) !== 'true' }
    const nm = str(a, LABEL)
    if (nm) st.name = nm
    Object.assign(st, docOf(a, true, st.id))
    subtypes.push(st)
  }

  // ── preferred identifiers (O_s HasKey on an entity class) ────────────────
  // a key over one property: that fact type's far role is the preferred
  // uniqueness; over several: an external uniqueness constraint, preferred
  const factOfProp = (t) => factOfHome.get(t.value) ?? null
  const farRole = (f, cls) => f.subjectRole != null ? 1 - f.subjectRole : f.roles.findIndex(r => r.objectTypeId !== cls.id)
  for (const q of g.quads) {
    if (q.predicate.value !== `${OWL}hasKey` || !isOs(q.subject, `${OWL}hasKey`, q.object)) continue
    const cls = otOfIri.get(q.subject.value)
    if (!cls || factOfHome.has(q.subject.value) && !cls.objectified) continue
    const parts = g.list(q.object).map(t => {
      if (t.termType === 'BlankNode') { const inv = g.object(t, `${OWL}inverseOf`); const f = inv && factOfProp(inv); return f && { f, ri: f.subjectRole ?? 0 } }
      const f = factOfProp(t)
      return f && { f, ri: farRole(f, cls) }
    })
    if (factOfHome.get(q.subject.value)?.objectified && !otById.has(cls.id)) continue   // a reified fact type's all-roles key
    if (parts.some(x => !x)) { warn(`The identifier of ${cls.name ?? cls.id} names a property that is not a fact type here; it is left out.`); continue }
    const a = axiomOf(q.subject, `${OWL}hasKey`, q.object)
    const sts = subtypes.filter(st => st.subId === cls.id)
    for (const st of sts) st.inheritsPreferredIdentifier = false
    if (parts.length === 1) {
      const { f, ri } = parts[0]
      if (!f.uniqueness.some(u => u.roles.length === 1 && u.roles[0] === ri)) f.uniqueness.push({ id: `${f.id}_uc${ri + 1}`, roles: [ri] })
      f.preferredUniqueness.push([ri])
    } else {
      const c = { id: str(a, `${FFBM}id`) ?? `pi_${cls.id}`, kind: 'constraint', constraintType: 'uniqueness',
        sequences: [parts.map(({ f, ri }) => ({ kind: 'role', factId: f.id, roleIndex: ri }))],
        targetObjectTypeId: cls.id, isPreferredIdentifier: true, frequency: null, exhaustive: true, exclusive: false, subtypeIds: [] }
      const nm = a && str(a, LABEL)
      if (nm) c.name = nm
      if (a) Object.assign(c, docOf(a, true, c.id))
      constraints.push(c)
    }
  }

  // ── internal constraints from the shapes' keys ────────────────────────────
  // deontic: the shape, or the node shape whose SPARQL constraint it is, is a warning
  const deonticShape = (s) => g.has(s, `${SH}severity`, `${SH}Warning`) || g.subjects(`${SH}sparql`, s).some(o => g.has(o, `${SH}severity`, `${SH}Warning`))
  const checked = new Map()   // key → { deontic, shapes }
  for (const q of shp.quads) {
    if (q.predicate.value !== `${FFBM}checks`) continue
    const k = q.object.value
    if (!checked.has(k)) checked.set(k, { deontic: false, shapes: [] })
    const e = checked.get(k)
    e.shapes.push(q.subject)
    if (deonticShape(q.subject)) e.deontic = true
  }
  const unread = []
  // a formula's names: prefixed names of the files' prefixes
  const prefixOf = { ...shp.prefixes, ...ont.prefixes }
  const resolve = (tok, want) => {
    const pm = /^([A-Za-z][\w-]*)?:(.*)$/.exec(tok)
    const nsi = pm ? (pm[1] ? prefixOf[pm[1]] : ns) : null
    if (!nsi) return null
    const m = /^(.*)!il_(\d+)$/.exec(pm[2])
    const iri = nsi + (m ? m[1] : pm[2])
    if (m) { const f = factOfHome.get(iri); return f ? { kind: 'fact', id: `${f.id}_il_${m[2]}` } : null }
    const t = otOfIri.get(iri), f = factOfHome.get(iri)
    if (want === 'fact' && f) return { kind: 'fact', id: f.id }
    if (t) return { kind: 'type', id: t.id }
    return f ? { kind: 'fact', id: f.id } : null
  }
  // each constraint's formula, read from the shapes that check it: SPARQL
  // queries (shapeFormulas.js sparqlFormula), the export's SHACL Core forms
  // (coreFormula), or, for a deactivated shape of a constraint no shape can
  // check, the formula text it keeps (ffbm:formula)
  const vocab = shapeVocab()
  const fromFormula = new Map()   // key → { formula, deontic, shape }
  const hintUsed = new Set()      // OWL axioms pairHint has given to a constraint
  const sparqlOf = new Map(), coresOf = new Map()
  const push = (m, k, x) => { if (!m.has(k)) m.set(k, []); m.get(k).push(x) }
  for (const q of shp.quads) {
    if (q.predicate.value !== `${FFBM}checks`) continue
    const k = q.object.value, s = q.subject
    if (IMPLICIT_KEY.test(k) || /:(uc|mand|pi):[\d,]+$/.test(k)) continue
    // the named individuals of reference data (feature 8): the class's sh:in
    // says the value range of its reference values again
    if (g.object(s, `${SH}in`) && g.objects(s, `${SH}targetClass`).some(c => str(c, `${FFBM}namedIndividuals`) === 'true')) continue
    if (g.has(s, TYPE, `${SH}SPARQLConstraint`)) push(sparqlOf, k, s)
    else if (g.has(s, TYPE, `${SH}NodeShape`) && !g.objects(s, `${SH}sparql`).length) push(coresOf, k, s)
  }
  const focusOf = (owner) => {
    const c = owner && g.object(owner, `${SH}targetClass`)
    return c ? vocab.cls(c.value)?.typeId ?? null : null
  }
  // a value range of a value type that has no values: its variable's type
  const emptyOf = (k) => { const m = /^(.+):vr$/.exec(k); return m && otById.get(m[1])?.kind === 'value' ? m[1] : null }
  for (const [k, nodes] of sparqlOf) {
    const owner = g.subjects(`${SH}sparql`, nodes[0])[0]
    try {
      const fs = []
      for (const n of nodes) {
        const select = str(n, `${SH}select`) ?? ''
        if (/^\s*SELECT \$this \?other\b/.test(select)) { fs.length = 0; break }   // a key: read from its HasKey axiom
        const o = g.subjects(`${SH}sparql`, n)[0]
        fs.push(tidyCounts(sparqlFormula(select, { focus: focusOf(o), vocab, empty: emptyOf(k) })))
      }
      if (!fs.length) continue
      const formula = combineParts(fs, k)
      fromFormula.set(k, { formula, deontic: deonticShape(owner ?? nodes[0]) || nodes.some(n => g.has(n, `${SH}severity`, `${SH}Warning`)), shape: owner ?? nodes[0] })
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e
      warn(`The shape that checks ${k} could not be read (${e.message}).`)
    }
  }
  for (const [k, shapesK] of coresOf) {
    if (fromFormula.has(k)) continue
    const formula = coreFormula(shapesK, g, vocab, pairHint(k, shapesK))
    if (formula) fromFormula.set(k, { formula: tidyCounts(formula), deontic: shapesK.some(deonticShape), shape: shapesK[0] })
  }
  for (const q of shp.quads) {
    if (q.predicate.value !== `${FFBM}formula`) continue
    for (const k of g.objects(q.subject, `${FFBM}notChecked`).map(o => o.value)) {
      if (fromFormula.has(k)) continue
      try { fromFormula.set(k, { formula: parseFormulaText(q.object.value, resolve), deontic: deonticShape(q.subject), shape: q.subject }) }
      catch (e) { warn(`The formula of ${k} could not be read (${e.message}).`) }
    }
  }
  for (const k of fromFormula.keys()) if (!checked.has(k)) checked.set(k, { deontic: false, shapes: [] })

  // the properties of a constraint between role pairs, as its OWL axiom names
  // them (SHACL's sh:equals and sh:disjoint lose the order and direction)
  function pairHint(k, shapesK) {
    const expr = (t) => t?.termType === 'NamedNode' ? { p: t.value, inv: false } : t && g.object(t, `${OWL}inverseOf`) ? { p: g.object(t, `${OWL}inverseOf`).value, inv: true } : null
    // the properties the shapes compare
    const props = new Set()
    for (const s of shapesK) for (const pn of g.objects(s, `${SH}property`)) {
      for (const pr of [`${SH}equals`, `${SH}disjoint`]) { const o = g.object(pn, pr); if (o) props.add(o.value) }
      const path = g.object(pn, `${SH}path`)
      const e = path && (path.termType === 'NamedNode' ? path : g.object(path, `${SH}inversePath`))
      if (e) props.add(e.value)
    }
    if (props.size < 1) return null
    const fits = (es) => es.every(Boolean) && es.every(e => props.has(e.p)) && [...props].every(p => es.some(e => e.p === p))
    // the first axiom another constraint has not taken: two constraints may
    // say the same in either direction, and the axioms come in their order
    for (const q of g.quads) {
      if (hintUsed.has(q)) continue
      const pr = q.predicate.value
      let es = null
      if (pr === `${OWL}propertyDisjointWith` || pr === `${OWL}equivalentProperty`) es = [expr(q.subject), expr(q.object)]
      else if (pr === `${OWL}members` && g.has(q.subject, TYPE, `${OWL}AllDisjointProperties`)) es = g.list(q.object).map(expr)
      if (es && fits(es) && es.length >= props.size) { hintUsed.add(q); return es }
    }
    return null
  }

  // the vocabulary the shapes are read with
  function shapeVocab() {
    const fid = new Map(facts.map(f => [f.id, f]))
    const rho = new Map()
    for (const f of facts) (f.rolePropIris ?? []).forEach((p, i) => rho.set(p, { factId: f.id, i }))
    const into = new Map()   // value type → properties whose objects are its values
    const add = (v, p) => { if (v && otById.get(v)?.kind === 'value') { if (!into.has(v)) into.set(v, []); into.get(v).push(p) } }
    for (const f of facts) {
      if (f.property) add(f.roles[1 - f.subjectRole]?.objectTypeId, f.property)
      ;(f.rolePropIris ?? []).forEach((p, i) => add(f.roles[i]?.objectTypeId, p))
    }
    const sups = (t) => subtypes.filter(st => st.subId === t).map(st => st.superId)
    const below = (a, b) => { const seen = new Set(); const go = (t) => t === b || (!seen.has(t) && (seen.add(t), sups(t).some(go))); return a != null && go(a) }
    return {
      cls(iri) {
        const f = factOfHome.get(iri)
        if (f && f.roles.length === 1 && !f.rolePropIris) return { unary: f.id }
        if (f?.objectified) return { typeId: f.id }
        const t = otOfIri.get(iri)
        return t ? { typeId: t.id } : null
      },
      prop(iri) { const f = factOfHome.get(iri); return f?.property ? { factId: f.id, subj: f.subjectRole, obj: 1 - f.subjectRole } : null },
      flag(iri) { const f = factOfHome.get(iri); return f?.flagProperty ? f.id : null },
      rho: (iri) => rho.get(iri) ?? null,
      players: (id) => fid.get(id)?.roles.map(r => r.objectTypeId) ?? [],
      valueTypeOf(iris) {
        for (const [v, ps] of into) if (ps.length === iris.length && iris.every(p => ps.includes(p))) return v
        if (iris.length === 1) for (const [v, ps] of into) if (ps.includes(iris[0])) return v
        return null
      },
      valuePropsOf: (v) => into.get(v) ?? [],
      superOf: sups,
      langString: (id) => otById.get(id)?.datatypeAssignment?.datatypeId === 'rdf:langString',
      below,
    }
  }
  for (const [k, { deontic }] of checked) {
    let m
    if ((m = /^(.+):uc:([\d,]+)$/.exec(k)) && factById.has(m[1])) {
      const f = factById.get(m[1]), roles = m[2].split(',').map(Number)
      if (!f.uniqueness.some(u => u.roles.join(',') === roles.join(','))) f.uniqueness.push({ id: `${f.id}_uc${roles.map(r => r + 1).join('')}`, roles })
      if (deontic) (f.deonticUniqueness ??= []).push(roles)
    } else if ((m = /^(.+):mand:(\d+)$/.exec(k)) && factById.has(m[1])) {
      const r = factById.get(m[1]).roles[Number(m[2])]
      if (r) { r.mandatory = true; if (deontic) r.mandatoryDeontic = true }
    } else if ((m = /^(.+):pi:([\d,]+)$/.exec(k)) && factById.has(m[1])) {
      const f = factById.get(m[1]), roles = m[2].split(',').map(Number)
      if (!f.preferredUniqueness.some(u => u.join(',') === roles.join(','))) f.preferredUniqueness.push(roles)
      if (!f.uniqueness.some(u => u.roles.join(',') === roles.join(','))) f.uniqueness.push({ id: `${f.id}_uc${roles.map(r => r + 1).join('')}`, roles })
    } else if (!fromFormula.has(k) && !IMPLICIT_KEY.test(k) && !constraints.some(c => c.id === k)) unread.push(k)
  }
  const rebuilt = rebuildConstraints({ fromFormula, allKeys: new Set(checked.keys()), resolve, facts, objectTypes, subtypes, constraints, warn, metaOf: (k, shape) => constraintMeta(k, shape) })
  unread.push(...rebuilt.unread)
  // alternate keys (HasKey in O_c over two or more properties) that no
  // formula gave back: external uniqueness over the far roles; the id is the
  // one its key shape checks (the shape whose query names those properties)
  for (const q of g.quads) {
    if (q.predicate.value !== `${OWL}hasKey` || isOs(q.subject, `${OWL}hasKey`, q.object)) continue
    const cls = otOfIri.get(q.subject.value)
    if (!cls || cls.objectified) continue
    const list = g.list(q.object)
    if (list.length < 2) continue
    const parts = list.map(t => {
      if (t.termType === 'BlankNode') { const inv = g.object(t, `${OWL}inverseOf`); const f = inv && factOfHome.get(inv.value); return f && { f, ri: f.subjectRole ?? 0, iri: inv.value } }
      const f = factOfHome.get(t.value)
      return f && { f, ri: farRole(f, cls), iri: t.value }
    })
    if (parts.some(x => !x)) continue
    const seq = parts.map(({ f, ri }) => ({ kind: 'role', factId: f.id, roleIndex: ri }))
    const same = (c) => c.constraintType === 'uniqueness' && JSON.stringify((c.sequences?.[0] ?? []).map(m => [m.factId, m.roleIndex])) === JSON.stringify(seq.map(m => [m.factId, m.roleIndex]))
    if (constraints.some(same)) continue
    const a = axiomOf(q.subject, `${OWL}hasKey`, q.object)
    let id = a && str(a, `${FFBM}id`)
    if (!id) {
      id = unread.find(k => !k.includes(':') && shp.quads.some(x => x.predicate.value === `${FFBM}checks` && x.object.value === k
        && parts.every(pt => (g.value(x.subject, `${SH}select`) ?? '').includes(`<${pt.iri}>`))))
      if (id) unread.splice(unread.indexOf(id), 1)
    }
    const c = { id: id ?? `key_${cls.id}_${constraints.length + 1}`, kind: 'constraint', constraintType: 'uniqueness', sequences: [seq],
      targetObjectTypeId: cls.id, frequency: null, exhaustive: true, exclusive: false, subtypeIds: [] }
    if (a) { const nm = str(a, LABEL); if (nm) c.name = nm; Object.assign(c, docOf(a, true, c.id)) }
    constraints.push(c)
  }
  // a stored fact type with no uniqueness constraint on fewer roles has the
  // spanning one (FreeFBM asks for one; RDF's set semantics says it already)
  for (const f of facts) if (f.roles.length > 1 && !f.uniqueness.length && f.derivation !== 'derived') f.uniqueness.push({ id: `${f.id}_uc${f.roles.map((_, i) => i + 1).join('')}`, roles: f.roles.map((_, i) => i) })
  // a constraint's metadata: its name and definition from its shape, its
  // notes, properties and groups from its axioms (ffbm:id)
  function constraintMeta(id, shape) {
    const out = {}
    const nodes = [shape, ...g.objects(shape, `${SH}sparql`)]
    const nm = nodes.map(n => str(n, LABEL)).find(Boolean), def = nodes.map(n => str(n, `${RDFS}comment`)).find(Boolean)
    if (nm) out.name = nm
    if (def) out.definition = def
    const ax = [...axioms.values()].find(a => str(a, `${FFBM}id`) === id)
    if (ax) {
      const axName = str(ax, LABEL)
      if (axName) out.name = axName
      Object.assign(out, docOf(ax, true, id))
    }
    return out
  }
  // a mandatory role's id and name come with its axiom's annotations
  // (C ⊑ ∃e.⊤ with e a property, its inverse, or a reified fact's role property)
  const roleOfProp = new Map()
  for (const f of facts) (f.rolePropIris ?? []).forEach((p, i) => roleOfProp.set(p, { f, i }))
  const roleOfExpr = (e) => {
    if (!e) return null
    if (e.termType === 'NamedNode') { const f = factOfHome.get(e.value); return f?.flagProperty ? { f, i: 0 } : f?.subjectRole != null ? { f, i: f.subjectRole } : null }
    const p = g.object(e, `${OWL}inverseOf`)
    if (!p) return null
    const f = factOfHome.get(p.value)
    if (f?.subjectRole != null) return { f, i: 1 - f.subjectRole }
    return roleOfProp.get(p.value) ?? null
  }
  for (const a of axioms.values()) {
    const id = str(a, `${FFBM}id`)
    if (!id || g.value(a, `${OWL}annotatedProperty`) !== `${RDFS}subClassOf`) continue
    const target = g.object(a, `${OWL}annotatedTarget`)
    if (target?.termType !== 'BlankNode' || !g.has(target, TYPE, `${OWL}Restriction`) || !(g.object(target, `${OWL}someValuesFrom`) || g.object(target, `${OWL}hasValue`))) continue
    const at = roleOfExpr(g.object(target, `${OWL}onProperty`))
    const r = at?.f.roles[at.i]
    if (!r?.mandatory) continue
    r.mandatoryId = id
    const nm = str(a, LABEL)
    if (nm) r.mandatoryName = nm
    for (const gi of g.objects(a, `${FFBM}inGroup`)) groupFor(gi).members.push(id)
  }

  // internal uniqueness constraints with metadata: the id, name, definition,
  // note, properties and groups on their axiom (functional, inverse
  // functional, or a key over a data property or a reified fact's roles)
  const freqById = new Map(facts.flatMap(f => (f.internalFrequency ?? []).map(fr => [fr.id, fr])))
  for (const a of axioms.values()) {
    const id = str(a, `${FFBM}id`)
    if (!id) continue
    if (freqById.has(id)) {
      const fr = freqById.get(id), nm = str(a, LABEL)
      if (nm) fr.name = nm
      Object.assign(fr, docOf(a, true, id))
      continue
    }
    const ap = g.value(a, `${OWL}annotatedProperty`), src = g.object(a, `${OWL}annotatedSource`), target = g.object(a, `${OWL}annotatedTarget`)
    let f = null, roles = null
    if (ap === TYPE && target?.value === `${OWL}FunctionalProperty`) { f = factOfHome.get(src.value); roles = f?.subjectRole != null ? [f.subjectRole] : null }
    else if (ap === TYPE && target?.value === `${OWL}InverseFunctionalProperty`) { f = factOfHome.get(src.value); roles = f?.subjectRole != null ? [1 - f.subjectRole] : null }
    else if (ap === `${OWL}hasKey`) {
      const list = g.list(target)
      const own = factOfHome.get(src.value)
      if (own?.rolePropIris) { f = own; roles = list.map(t => own.rolePropIris.indexOf(t.value)) }
      else if (list.length === 1) {
        const t = list[0]
        if (t.termType === 'NamedNode') { f = factOfHome.get(t.value); roles = f?.subjectRole != null ? [1 - f.subjectRole] : null }
        else { const inv = g.object(t, `${OWL}inverseOf`); f = inv && factOfHome.get(inv.value); roles = f?.subjectRole != null ? [f.subjectRole] : null }
      }
    }
    if (!f || !roles || roles.some(i => i < 0)) continue
    const key = [...roles].sort((x, y) => x - y).join(',')
    const u = f.uniqueness?.find(x => [...x.roles].sort((p, q) => p - q).join(',') === key)
    if (!u) continue
    u.id = id
    const nm = str(a, LABEL)
    if (nm) u.name = nm
    Object.assign(u, docOf(a, true, id))
  }

  // ── groups: keep members of known elements only ───────────────────────────
  const known = new Set([...objectTypes, ...facts, ...subtypes, ...constraints].map(x => x.id))
  for (const f of facts) for (const r of f.roles) { known.add(r.id); if (r.mandatoryId) known.add(r.mandatoryId) }
  for (const f of facts) for (const u of [...(f.uniqueness ?? []), ...(f.internalFrequency ?? [])]) known.add(u.id)
  for (const grp of groups) grp.members = grp.members.filter((m, i, a) => known.has(m) && a.indexOf(m) === i)

  // ── tidy and report ───────────────────────────────────────────────────────
  const byPlace = (a, b) => (atOf.get(a.id) ?? Infinity) - (atOf.get(b.id) ?? Infinity)
  objectTypes.sort(byPlace)
  facts.sort(byPlace)
  // an ontology-bound schema's own names, property directions and inverse
  // properties (el.owl, stage 6a of owl-profile.tex)
  for (const [iri, el] of [...otOfIri, ...factOfHome]) {
    if (!el?.id || !(objectTypes.includes(el) || facts.includes(el))) continue
    const own = {}
    if (str(iri, `${FFBM}ownName`) === 'true') own[el.property || el.flagProperty ? 'property' : 'local'] = iri.replace(/^.*[#/]/, '')
    if (el.flagProperty) own.encoding = 'property'
    if (el._plain) own.datatype = 'plain'
    const inv = g.object(iri, `${FFBM}inverse`)
    if (inv?.termType === 'NamedNode') own.inverse = localOf(inv)
    if (el.property && el.subjectRole === 1 && el.roles.every(r => otById.get(r.objectTypeId)?.kind === 'entity' || factById.get(r.objectTypeId)?.objectified)) own.subject = 1
    // its alignments with other ontologies (stage 6b): axioms marked ffbm:alignment
    // the IRI template of its data nodes (feature 3)
    const tpl = str(iri, `${FFBM}iriTemplate`)
    if (tpl) own.iriTemplate = tpl
    // reference data: its instances are named individuals (feature 8)
    if (str(iri, `${FFBM}namedIndividuals`) === 'true') own.individuals = true
    // its role properties' own names (feature 5)
    if (el.rolePropIris?.some(p => str(p, `${FFBM}ownName`) === 'true')) own.roles = el.rolePropIris.map(p => str(p, `${FFBM}ownName`) === 'true' ? p.replace(/^.*[#/]/, '') : null)
    const align = alignmentsBy.get(iri.value ?? iri) ?? []
    if (align.length) own.align = align
    if (Object.keys(own).length) el.owl = own
  }
  for (const f of facts) { delete f.property; delete f.subjectRole; delete f.rolePropIris; delete f.flagProperty }
  for (const o of objectTypes) delete o._plain
  const derived = derivationRules({ fromFormula, resolve, objectTypes, facts, subtypes, warn })
  for (const x of [...objectTypes, ...facts]) delete x._derivationText
  for (const f of facts) for (const r of f.roles) if (!r.objectTypeId) warn(`A role of ${f.id} has a player that is not a type of this ontology.`)
  note(`Imported ${objectTypes.length} object types, ${facts.length} fact types (${facts.filter(f => f.objectified).length} objectified), ${subtypes.length} subtype links and ${constraints.length} external constraints from the ontology${shapes ? ' and its shapes' : ''}.`)
  note('The ORM2 schema is a closed, finite reading of the ontology: what it does not say is read as not holding.')
  if (unread.length) warn(`${unread.length} constraint${unread.length === 1 ? ' is' : 's are'} checked by the shapes but not yet read back: ${unread.slice(0, 12).join(', ')}${unread.length > 12 ? ', …' : ''}.`)
  if (derived.length) warn(`The rules of ${derived.length} derived element${derived.length === 1 ? '' : 's'} could not be read back (their text is in the element's note): ${derived.map(x => x.name ?? x.objectifiedName ?? x.id).join(', ')}.`)

  // each element in its namespace; the default namespace is the schema's
  const namespaces = nsRecords.map(n => {
    // an IRI the export made up (below the base) is not kept as the namespace's own
    const made = n.isDefault ? n.iri === defaultOwlBase(name || 'Model') : n.iri === namespaceIriBelow(ns ?? '', n.prefix)
    return { id: n.id, prefix: n.prefix, label: n.label, ...(n.colour && { colour: n.colour }), ...(!made && { iri: n.iri }),
      ...(n.description && { description: n.description }), ...(n.vocabulary && { vocabulary: true }), source: { kind: 'owl' } }
  })
  const defaultNs = nsRecords.find(n => n.isDefault) ?? null
  if (nsRecords.length) {
    for (const [iri, el] of [...otOfIri, ...factOfHome]) {
      const n = nsOfIri(iri)
      if (n && n !== defaultNs) el.namespaceId = n.id
    }
  }
  // an ontology-bound schema: the setting and where each constraint goes
  let owlSettings = null
  if (ontIri && str(ontIri, `${FFBM}ontologyBound`) === 'true') {
    const placement = {}
    for (const l of literals(ontIri, `${FFBM}owlOnly`)) placement[l.value] = 'owl'
    for (const l of literals(ontIri, `${FFBM}shaclOnly`)) placement[l.value] = 'shacl'
    // the data namespace (feature 3) and the ontology header (feature 7)
    const dataNs = g.object(ontIri, `${FFBM}dataNamespace`)?.value
    const header = {}
    for (const [k, , p, kind] of HEADER_FIELDS) {
      const full = p.replace(/^owl:/, OWL).replace(/^dcterms:/, DCTERMS)
      const vs = g.objects(ontIri, full).map(o => o.value)
      if (!vs.length) continue
      header[k] = kind === 'list' || kind === 'iris' ? vs : vs[0]
    }
    owlSettings = { bound: true, ...(Object.keys(placement).length && { placement }), ...(dataNs && { dataNs }), ...(Object.keys(header).length && { header }) }
  }
  const model = {
    version: 2,
    schema: {
      language: lang,
      schemas: [{ id: 'schema_owl', name: name || 'Schema', profile: 'orm2', ...(defaultNs && { namespaceId: defaultNs.id }), ...(owlSettings && { owl: owlSettings }) }],
      ...(namespaces.length && { namespaces }),
      objectTypes, factTypes: facts, subtypes, externalConstraints: constraints,
      ...(groups.length && { groups }),
      ...(propertyDefinitions.length && { propertyDefinitions }),
    },
  }
  return { data: model, log, name }
}

// ── constraints from their formulas ─────────────────────────────────────────
// Each key a shape names with a formula (ffbm:formula) gives its constraint
// back: value and cardinality ranges and internal frequencies by their keys,
// rings by their kinds, subtype constraints, set comparisons, or-constraints,
// value comparisons and external uniqueness and frequency by the shape of
// their formula (recognise.js), anything else as a formula constraint.
const RING_KEYS = new Set(['irreflexive', 'reflexive', 'symmetric', 'asymmetric', 'antisymmetric', 'transitive', 'intransitive', 'strongly-intransitive', 'acyclic', 'locally-reflexive', 'purely-reflexive'])

function rebuildConstraints({ fromFormula, allKeys = new Set(), resolve, facts, objectTypes, subtypes, constraints, warn, metaOf }) {
  const unread = []
  const factById = new Map(facts.map(f => [f.id, f]))
  const typeById = new Map([...objectTypes.map(o => [o.id, o]), ...facts.filter(f => f.objectified).map(f => [f.id, f])])
  const conById = new Map(constraints.map(c => [c.id, c]))
  const rings = new Map()   // constraint id → { types, formula, deontic, shape }
  for (const [key, { formula: given, deontic: shapeDeontic, shape }] of fromFormula) {
    if (IMPLICIT_KEY.test(key)) continue
    let formula = given
    let deontic = shapeDeontic
    if (formula.t === 'obligatory') { deontic = true; formula = formula.arg }
    let m
    if ((m = /^(.+):vr$/.exec(key)) && typeById.has(m[1])) {
      const range = rangeOf(formula)
      const t = typeById.get(m[1])
      if (range) { t.valueRange = range; if (deontic) t.valueRangeDeontic = true } else unread.push(key)
    } else if ((m = /^(.+):vr:(\d+)$/.exec(key)) && factById.has(m[1])) {
      const r = factById.get(m[1]).roles[Number(m[2])], range = rangeOf(formula)
      if (r && range) { r.valueRange = range; if (deontic) r.valueRangeDeontic = true } else unread.push(key)
    } else if ((m = /^(.+):card$/.exec(key)) && typeById.has(m[1])) {
      const range = countRange(formula, 0)
      const t = typeById.get(m[1])
      if (range) { t.cardinalityRange = range; if (deontic) t.cardinalityRangeDeontic = true } else unread.push(key)
    } else if ((m = /^(.+):card:(\d+)$/.exec(key)) && factById.has(m[1])) {
      const r = factById.get(m[1]).roles[Number(m[2])], range = countRange(formula, 0)
      if (r && range) { r.cardinalityRange = range; if (deontic) r.cardinalityRangeDeontic = true } else unread.push(key)
    } else if ((m = /^(.+):freq:(.+)$/.exec(key)) && factById.has(m[1])) {
      const f = factById.get(m[1])
      const fr = internalFrequencyOf(formula, f.id)
      if (fr) f.internalFrequency.push({ id: m[2], ...fr, ...(deontic ? { deontic: true } : {}) })
      else unread.push(key)
    } else if (/:derivation(:\d+)?$/.test(key)) {
      continue   // derivation rules: derivationRules
    } else if ((m = /^(.+):([a-z-]+)$/.exec(key)) && RING_KEYS.has(m[2])) {
      if (!rings.has(m[1])) rings.set(m[1], { types: [], formula, deontic, shape })
      rings.get(m[1]).types.push(m[2])
    } else if (!key.includes(':')) {
      if (conById.has(key)) { Object.assign(conById.get(key), metaOf(key, shape)); continue }   // a preferred identifier, from its key
      const c = constraintOf(formula, { typeById, subtypes, kind: shape?.value?.replace(/^.*[#/]/, '').replace(/\d+$/, '') })
      // a preferred identifier the ontology could not write as a key: its "exactly one" shape tells
      if (c.constraintType === 'uniqueness' && allKeys.has(`${key}:exactlyOne`)) c.isPreferredIdentifier = true
      const out = { id: key, kind: 'constraint', ...c, ...(deontic ? { deontic: true } : {}), ...metaOf(key, shape) }
      constraints.push(out)
      conById.set(key, out)
    } else unread.push(key)
  }
  for (const [id, { types, formula, deontic, shape }] of rings) {
    const roles = ringRoles(formula)
    if (!roles) { unread.push(`${id} (ring)`); continue }
    const c = { id, kind: 'constraint', constraintType: 'ring', sequences: [roles], ringTypes: types, frequency: null, exhaustive: true, exclusive: false, subtypeIds: [],
      ...(deontic ? { deontic: true } : {}), ...metaOf(id, shape) }
    constraints.push(c)
  }
  return { unread }
}

// keys of constraints FreeFBM adds itself (implicit participation, the roots'
// disjointness, link fact types, exactly-one parts of preferred identifiers)
const IMPLICIT_KEY = /^(part|disj):|:il(:|$)|:possible:|:exactlyOne$/
// derivation rules from the formulas of their ':derivation' shapes, the
// inverse of derivationEntry and factDerivationEntries; returns the derived
// elements whose rule could not be read (their rules' text goes to the note)
function derivationRules({ fromFormula, resolve, objectTypes, facts, subtypes, warn }) {
  const failed = []
  const read = (key) => {
    const e = fromFormula.get(key)
    if (!e) return null
    let f = e.formula
    if (f.t === 'obligatory') f = f.arg
    return f
  }
  const foralls = (n) => { const vs = []; while (n?.t === 'forall') { vs.push(...n.vars); n = n.body } return { vs, body: n } }
  // the extra variables: one ∃ node's (a rule's own ∃ are single and nested)
  const exists = (n) => n?.t === 'exists' ? { vs: n.vars, body: n.body } : { vs: [], body: n }
  const andOf = (ps) => ps.length === 0 ? { t: 'true' } : ps.length === 1 ? ps[0] : { t: 'and', args: ps }
  const giveUp = (x) => {
    if (!x._derivationText?.length) return   // a derived element without a rule yet
    failed.push(x)
    if (x._derivationText?.length) x.note = [x.note, ...x._derivationText.map(t => `Derivation rule: ${t}`)].filter(Boolean).join('\n\n')
  }
  for (const ot of objectTypes) {
    if (!ot.derivation) continue
    try {
      const f = read(`${ot.id}:derivation`)
      if (!f) { giveUp(ot); continue }
      const { vs, body } = foralls(f)
      const semi = ot.derivation === 'semiDerived'
      const phi = semi ? (body.t === 'implies' ? body.left : null) : (body.t === 'iff' ? body.right : null)
      if (!phi) { giveUp(ot); continue }
      const hasSupers = subtypes.some(st => st.subId === ot.id)
      const names = hasSupers ? [[vs[0], 'subject']] : vs.map((v, i) => [v, `ref:${i}`])
      ot.derivationRule = formulaToRule(phi, names)
    } catch (e) { warn(`The derivation rule of ${ot.name ?? ot.id} could not be read (${e.message}).`); giveUp(ot) }
  }
  for (const fact of facts) {
    if (!fact.derivation) continue
    try {
      const semi = fact.derivation === 'semiDerived'
      const whole = read(`${fact.id}:derivation`), f1 = read(`${fact.id}:derivation:1`), f2 = read(`${fact.id}:derivation:2`)
      const roleVar = (r) => `role:${r.id}`
      const namesOf = (p, extra = []) => [...p.args.map((a, i) => [a, roleVar(fact.roles[i])]), ...extra.map((z, k) => [z, `z${k + 1}`])]
      const isP = (n) => n?.t === 'fact' && n.factId === fact.id
      let rule = null
      if (whole) {
        // ∀x̄ (F(x̄) ↔ φ)
        const { body } = foralls(whole)
        if (body.t === 'iff' && isP(body.left)) {
          const { vs: z, body: phi } = exists(body.right)
          rule = { extraVars: z.map((v, k) => ({ id: `z${k + 1}`, typeId: v.typeId })), terms: {}, body: formulaToRule(phi, namesOf(body.left, z)) }
        }
      } else if (f1 && !f2 && semi) {
        // ∀x̄z̄ (φ → F(x̄)), or ∀x̄z̄ (φ → ∃ȳ (F(x̄ȳ) ∧ ȳ ≈ t̄)) with computed roles
        let { vs, body } = foralls(f1)
        // ∀x̄ (∃z̄ φ → …), as the shape reads, is the rule's ∀x̄z̄ (φ → …)
        if (body.t === 'implies' && body.left.t === 'exists') { vs = [...vs, ...body.left.vars]; body = { ...body, left: body.left.body } }
        const top = body.t !== 'implies'
        const head = top ? body : body.right
        const { body: inner } = exists(head)
        const parts = conj(inner)
        const p = parts.find(isP)
        if (p) {
          const z = vs.filter(v => !p.args.includes(v))
          const names = namesOf(p, z)
          const terms = {}
          for (const eq of parts.filter(q => q !== p)) {
            const i = p.args.indexOf(eq.left)
            if (eq.t !== 'vcmp' || eq.op !== '≈' || i < 0) throw new Error('an unexpected part')
            terms[fact.roles[i].id] = formulaToRule(eq, names).right
          }
          rule = { extraVars: z.map((v, k) => ({ id: `z${k + 1}`, typeId: v.typeId })), terms, body: top ? { t: 'true' } : formulaToRule(body.left, names) }
        }
      } else if (f2) {
        // ∀x̄ȳ (F(x̄ȳ) → ∃z̄ (φ ∧ ȳ ≈ t̄))
        const { body } = foralls(f2)
        if (body.t === 'implies' && isP(body.left)) {
          const p = body.left
          const { vs: z, body: inner } = exists(body.right)
          const names = namesOf(p, z)
          const parts = conj(inner), terms = {}
          const eqs = parts.filter(q => q.t === 'vcmp' && q.op === '≈' && p.args.includes(q.left))
          for (const eq of eqs) terms[fact.roles[p.args.indexOf(eq.left)].id] = formulaToRule(eq, names).right
          const rest = parts.filter(q => !eqs.includes(q))
          rule = { extraVars: z.map((v, k) => ({ id: `z${k + 1}`, typeId: v.typeId })), terms, body: formulaToRule(andOf(rest), names) }
        }
      }
      if (rule) fact.derivationRule = rule
      else giveUp(fact)
    } catch (e) { warn(`The derivation rule of ${fact.id} could not be read (${e.message}).`); giveUp(fact) }
  }
  return failed
}

// the formulas of one constraint's queries as one formula: ∀x̄ (A → B) and
// ∀x̄ (B → A) are ∀x̄ (A ↔ B) (a derivation rule's two shapes; the element's
// own atom on the left), others their conjunction
function combineParts(fs, key) {
  if (fs.length === 1) return fs[0]
  if (fs.length === 2 && fs.every(f => f.t === 'forall' && f.body.t === 'implies') && fs[0].vars.length === fs[1].vars.length) {
    const [a, b] = fs
    const perms = (xs) => xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map(p => [x, ...p]))
    for (const p of perms(b.vars)) {
      if (p.some((v, i) => v.typeId !== a.vars[i].typeId)) continue
      const m = new Map(p.map((v, i) => [v, a.vars[i]]))
      const ren = (f) => Array.isArray(f) ? f.map(ren) : f && typeof f === 'object' ? (m.has(f) ? m.get(f) : !f.t && 'typeId' in f ? f : Object.fromEntries(Object.entries(f).map(([k, v]) => [k, ren(v)]))) : f
      const bl = ren(b.body.left), br = ren(b.body.right)
      // compared without type atoms T(x) of a variable of type T (the focus
      // class's pattern, read as the variable's type), which hold anyway
      const bare = (f) => {
        if (Array.isArray(f)) return f.map(bare)
        if (!f || typeof f !== 'object' || (!f.t && 'typeId' in f)) return f
        if (f.t === 'and') { const xs = f.args.map(bare).filter(x => !(x.t === 'type' && x.arg?.typeId === x.typeId)); return xs.length === 1 ? xs[0] : { ...f, args: xs } }
        return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, bare(v)]))
      }
      const same = (x, y) => canon({ x: bare(x), vars: a.vars }) === canon({ x: bare(y), vars: a.vars })
      if (!same(a.body.left, br) || !same(a.body.right, bl)) continue
      const id = key.replace(/:derivation(:\d+)?$/, '')
      // the element's own atom: F(x̄), T(x), or ∃e ident(e, ā) of a type derived through its reference values
      const own = (f) => (f.t === 'fact' && f.factId === id) || (f.t === 'type' && f.typeId === id) || (f.t === 'exists' && f.vars.some(v => v.typeId === id))
      const size = (f) => JSON.stringify(f).length
      const richer = (x, y) => size(y) > size(x) ? y : x
      const [l, r] = own(a.body.right) && !own(a.body.left) ? [richer(a.body.right, bl), richer(a.body.left, br)] : [richer(a.body.left, br), richer(a.body.right, bl)]
      return { t: 'forall', vars: a.vars, body: { t: 'iff', left: l, right: r } }
    }
  }
  return { t: 'and', args: fs }
}

const conj = (n) => n.t === 'and' ? n.args.flatMap(conj) : [n]
const disj = (n) => n.t === 'or' ? n.args.flatMap(disj) : [n]
const isVarTerm = (t) => t && !t.t && 'typeId' in t

// a value range: the disjunction of comparisons of a value with constants
function rangeOf(n) {
  const part = (p) => {
    const cs = conj(p)
    if (!cs.every(c => c.t === 'vcmp' && c.right?.t === 'const')) return null
    if (cs.length === 1) {
      const { op, right } = cs[0]
      if (op === '≈') return { type: 'single', value: right.text }
      if (op === '≥' || op === '>') return { type: 'lower', lower: right.text, ...(op === '>' ? { lowerOpen: true } : {}) }
      if (op === '≤' || op === '<') return { type: 'upper', upper: right.text, ...(op === '<' ? { upperOpen: true } : {}) }
      return null
    }
    if (cs.length === 2) {
      const lo = cs.find(c => c.op === '≥' || c.op === '>'), hi = cs.find(c => c.op === '≤' || c.op === '<')
      if (!lo || !hi) return null
      return { type: 'range', lower: lo.right.text, upper: hi.right.text, ...(lo.op === '>' ? { lowerOpen: true } : {}), ...(hi.op === '<' ? { upperOpen: true } : {}) }
    }
    return null
  }
  const find = (n) => {
    if (!n || typeof n !== 'object') return null
    const parts = disj(n).map(part)
    if (parts.every(Boolean)) return parts
    for (const k of ['body', 'right', 'arg']) { const r = find(n[k]); if (r) return r }
    if (n.t === 'and' || n.t === 'or') for (const a of n.args) { const r = find(a); if (r) return r }
    return null
  }
  return find(n)
}

// count bounds back to range specs: ∃=n, ∃n..m, ∃≥lo ∧ ∃≤hi, ∃≥lo, ∃≤hi
function boundsOf(n) {
  const spec = (b) => {
    const cs = conj(b)
    if (!cs.every(c => c.t === 'count')) return null
    if (cs.length === 1) {
      const c = cs[0]
      if (c.op === '=') return { type: 'single', value: String(c.n) }
      if (c.op === '..') return { type: 'range', lower: String(c.n), upper: String(c.m) }
      if (c.op === '≥') return { type: 'lower', lower: String(c.n) }
      if (c.op === '≤') return { type: 'upper', upper: String(c.n) }
      return null
    }
    const lo = cs.find(c => c.op === '≥'), hi = cs.find(c => c.op === '≤')
    return lo && hi && cs.length === 2 ? { type: 'range', lower: String(lo.n), upper: String(hi.n) } : null
  }
  const specs = disj(n).map(spec)
  return specs.every(Boolean) ? specs : null
}
const countRange = (formula) => boundsOf(formula)

// an internal frequency ∀x̄ (∃ȳ F(…) → bounds): its roles are where x̄ sit
function internalFrequencyOf(formula, factId) {
  let n = formula
  const xs = []
  while (n.t === 'forall') { xs.push(...n.vars); n = n.body }
  if (n.t !== 'implies') return null
  const range = boundsOf(n.right)
  let atom = n.left
  while (atom?.t === 'exists') atom = atom.body
  if (!range || atom?.t !== 'fact' || atom.factId !== factId) return null
  const roles = xs.map(x => atom.args.indexOf(x))
  if (roles.some(i => i < 0)) return null
  return { roles: [...roles].sort((a, b) => a - b), range }
}

// the two roles of a ring constraint: where the closure's or the formula's
// first two variables sit in the first fact atom
function ringRoles(formula) {
  let tcNode = null, atom = null
  const walk = (n) => {
    if (!n || typeof n !== 'object' || (tcNode && atom)) return
    if (n.t === 'tc' && !tcNode) tcNode = n
    if (n.t === 'fact' && !atom) atom = n
    for (const k of ['body', 'arg', 'left', 'right', 'cond']) walk(n[k])
    for (const a of n.args ?? []) if (a && typeof a === 'object' && a.t) walk(a)
  }
  walk(formula)
  if (tcNode) { atom = null; const t = tcNode; tcNode = null; walk(t.body); tcNode = t }
  if (!atom) return null
  if (atom.args.length === 2 && atom.args[0] === atom.args[1]) return [0, 1].map(i => ({ kind: 'role', factId: atom.factId, roleIndex: i }))
  let vs
  if (tcNode) vs = tcNode.vars.slice(0, 2)
  else { vs = []; let n = formula; while ((n.t === 'forall' || n.t === 'exists') && vs.length < 2) { vs.push(...n.vars); n = n.body } vs = vs.slice(0, 2) }
  let at = vs.map(v => atom.args.indexOf(v))
  // the first variable's role, then the other one (∀x (∃y R(x, y) → …))
  if (atom.args.length === 2 && at[0] >= 0 && !(at[1] >= 0 && at[1] !== at[0])) at = [at[0], 1 - at[0]]
  if (at.some(i => i < 0) || at[0] === at[1]) return null
  return at.map(i => ({ kind: 'role', factId: atom.factId, roleIndex: i }))
}

// an external constraint from the shape of its formula
export function constraintOfFormula(formula, opts) { return constraintOf(formula, opts) }
function constraintOf(formula, { typeById, subtypes, kind, playerOf = null }) {
  // a frequency of at most 1 reads as uniqueness: its shape's name tells them apart
  const asFrequency = (c) => kind === 'ExternalFrequency' && c.constraintType === 'uniqueness'
    ? { ...c, constraintType: 'frequency', frequency: [{ type: 'upper', upper: '1' }] } : c
  const base = { frequency: null, exhaustive: true, exclusive: false, subtypeIds: [] }
  // or-constraints and exclusion over subtypes: ∀x (A(x) ∨ B(x)) [∧ ¬(A(x) ∧ B(x))], ∀x ¬(A(x) ∧ B(x))
  if (formula.t === 'forall' && formula.vars.length === 1) {
    const x = formula.vars[0], body = formula.body
    // each part a type atom of a subtype of x's type, or (mixed with those)
    // one fact atom of x under ∃: the plain query of a role
    const isType = (p) => p.t === 'type' && p.arg === x
    const typeAtoms = (ps) => ps.some(isType) && ps.every(p => isType(p) || roleSeq(p))
    // the subtype link of a type atom's subtype: to x's type, else its only one
    const link = (t) => subtypes.find(st => st.subId === t.typeId && st.superId === x.typeId)
      ?? (subtypes.filter(st => st.subId === t.typeId).length === 1 ? subtypes.find(st => st.subId === t.typeId) : null)
    function roleSeq(p) {
      let n = p
      while (n?.t === 'exists') n = n.body
      if (n?.t !== 'fact' || n.factId.includes('_il_') || n.args.filter(a => a === x).length !== 1) return null
      return { kind: 'role', factId: n.factId, roleIndex: n.args.indexOf(x) }
    }
    const seqs = (ps) => {
      const out = ps.map(p => { if (isType(p)) { const l = link(p); return l && [{ kind: 'subtype', subtypeId: l.id }] } const r = roleSeq(p); return r && [r] })
      return out.every(Boolean) ? out : null
    }
    if (body.t === 'or' && typeAtoms(body.args)) { const s = seqs(body.args); if (s) return { ...base, constraintType: 'inclusiveOr', sequences: s, targetObjectTypeId: x.typeId } }
    if (body.t === 'and' && body.args[0]?.t === 'or' && typeAtoms(body.args[0].args) && body.args.slice(1).every(p => p.t === 'not')) {
      const s = seqs(body.args[0].args); if (s) return { ...base, constraintType: 'exclusiveOr', sequences: s, targetObjectTypeId: x.typeId }
    }
    if ((body.t === 'implies' || body.t === 'iff') && typeAtoms([body.left, body.right])) {
      const s = seqs([body.left, body.right]); if (s) return { ...base, constraintType: body.t === 'iff' ? 'equality' : 'subset', sequences: s, targetObjectTypeId: x.typeId }
    }
    if (body.t === 'not' && body.arg.t === 'and' && typeAtoms(body.arg.args)) { const s = seqs(body.arg.args); if (s) return { ...base, constraintType: 'exclusion', sequences: s, targetObjectTypeId: x.typeId } }
    // exclusion of more than two: ¬(A ∧ B) ∧ ¬(A ∧ C) ∧ ¬(B ∧ C), one per pair
    if (body.t === 'and' && body.args.every(p => p.t === 'not' && p.arg?.t === 'and' && p.arg.args.length === 2)) {
      const parts = [], keys = []
      for (const p of body.args) for (const a of p.arg.args) { const k = JSON.stringify(a, (key, v) => v === x ? '$x' : v); if (!keys.includes(k)) { keys.push(k); parts.push(a) } }
      const pairs = new Set(body.args.map(p => p.arg.args.map(a => keys.indexOf(JSON.stringify(a, (key, v) => v === x ? '$x' : v))).sort((i, j) => i - j).join(',')))
      if (parts.length > 2 && typeAtoms(parts) && pairs.size === body.args.length && body.args.length === parts.length * (parts.length - 1) / 2) {
        const s = seqs(parts); if (s) return { ...base, constraintType: 'exclusion', sequences: s, targetObjectTypeId: x.typeId }
      }
    }
  }
  const rule = formulaToRule(formula)
  // external uniqueness ∀ȳ ∃≤1 t ψ
  {
    const vars = []
    let n = rule
    while (n?.t === 'forall') { vars.push(n.v); n = n.body }
    if (n?.t === 'count' && n.op === '≤' && n.n === 1 && vars.length) {
      const seq = vars.map(v => roleIn(n.body, v.id))
      const t = n.v ?? n.vars?.[0]
      if (seq.every(Boolean) && t) return asFrequency({ ...base, constraintType: 'uniqueness', sequences: [seq], targetObjectTypeId: t.typeId, ...queriesOf([{ free: vars, body: n.body, target: t }], seq.map(s => [s]), playerOf) })
    }
  }
  // what SHACL's language components say stays a formula constraint
  if (languageForm(formula)) return { constraintType: 'formula', rule }
  let gr = null
  try { gr = asGraphical(rule) } catch { gr = null }
  if (gr) {
    const out = { ...base, constraintType: gr.constraintType, sequences: gr.sequences,
      ...(gr.operator ? { operator: gr.operator } : {}), ...(gr.frequency ? { frequency: gr.frequency } : {}),
      ...(gr.targetObjectTypeId ? { targetObjectTypeId: gr.targetObjectTypeId } : {}) }
    if (gr.constraintType === 'exclusiveOr') out.exclusive = true
    const plain = (gr.queries ?? []).every((q, i) => plainQuery(q.body, gr.sequences[i], q.free, playerOf))
    if (!plain) out.queries = gr.queries
    return asFrequency(out)
  }
  return { constraintType: 'formula', rule }
}

// whether a sequence's query is the one FreeFBM infers: one fact atom of the
// members' fact type (its other roles under ∃), its free variables of the
// types playing their roles (a variable of a subtype is a condition the
// inferred query would drop: ∀x:Gamay ∃≤1 y madeFromGrape(x, y))
function plainQuery(body, seq, free = [], playerOf = null) {
  let n = body
  while (n?.t === 'exists') n = n.body
  if (n?.t !== 'fact' || n.factId.includes('_il_')) return false
  if (!seq.every(m => m.kind === 'role' && m.factId === n.factId)) return false
  if (playerOf) for (const v of free ?? []) {
    const i = n.args.indexOf(v.id)
    if (i >= 0 && v.typeId && playerOf(n.factId, i) && playerOf(n.factId, i) !== v.typeId) return false
  }
  return true
}
function queriesOf(qs, seqs, playerOf = null) {
  const plain = qs.every((q, i) => plainQuery(q.body, seqs[i].flat(), q.free, playerOf))
  return plain ? {} : { queries: qs.map(q => ({ free: q.free.map(v => ({ id: v.id, typeId: v.typeId })), target: q.target ? { id: q.target.id, typeId: q.target.typeId } : null, body: q.body })) }
}
// the role where variable id occurs in a fact atom of a rule tree
function roleIn(n, id) {
  if (!n || typeof n !== 'object') return null
  if (n.t === 'fact') { const i = n.args.indexOf(id); return i >= 0 && !n.factId.includes('_il_') ? { kind: 'role', factId: n.factId, roleIndex: i } : null }
  for (const k of ['body', 'arg', 'left', 'right']) { const r = roleIn(n[k], id); if (r) return r }
  for (const a of n.args ?? []) if (a && typeof a === 'object') { const r = roleIn(a, id); if (r) return r }
  return null
}

// The population of a data graph (<name>.data.ttl) for a schema already in
// the store: the export's own naming (graphContext) read backwards. Returns
// { populations, factPopulations, subtypeMappings, nestedEntityMappings, notes }.
export function owlDataPopulation(state, schemaId, ttl, name) {
  const { graphContext } = exportOwl(state, { schemaId, name })
  return readPopulationGraph(graphContext, parseRdf(ttl).quads)
}
