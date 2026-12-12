// Import of an OWL ontology, a SHACL shapes graph or both into an RDF schema:
// an FBM schema in encoding G (docs/logic/owl-profile.tex, Definition
// def:encG; stage 1 of its plan). Unlike the import into ORM2 (owlPlain.js,
// shaclPlain.js), nothing is chosen for the user: the schema is the
// ontology's vocabulary as it is, and every axiom and shape is a constraint.
//
//   Resource         the one root entity type, identified by its IRI (the
//                    reference mode "has IRI", value type IRI of sort anyURI);
//                    a blank node's IRI is its label _:b1
//   classes          entity types below Resource (directly or through their
//                    stated named superclasses: subtype links, inheriting the
//                    identifier, never exclusive); a SubClassOf that would make
//                    a cycle is a constraint instead
//   properties       binary fact types with the spanning uniqueness constraint
//                    only; the first role played by the stated named domain
//                    (the most specific of several), else Resource; an object
//                    property's second role by its stated named range, else
//                    Resource; a data property's by a value type per named
//                    datatype of its range, else Literal
//   axioms, shapes   formula constraints (formula.js syntax through
//                    formulaToRule), each with its source:
//                    owlSource { kind: 'axiom'|'shape', text, iri }, the
//                    Turtle of the axiom or the shape(s) it came from; domains
//                    and ranges are role players and constraints both
//   population       the stated graph (the ontology's individuals and the data
//                    graph) closed under the Horn part of the ontology's
//                    axioms (closure.js), read at face value
//
// Shapes are read through shaclPlain.js's shapesAsOntology (the class
// expressions they say) and its SPARQL reader; they are checks only, so they
// give constraints and no role players, subtype links or closure rules.
//
// importRdf({ ontology, shapes, data }) → { data: model, log, name }

import { DataFactory } from 'n3'
import { Graph, parseRdf } from '../import/owl.js'
import { owl1Definitions, isPlainOntology } from '../import/owlPlain.js'
import { shapesAsOntology, isShapesGraph, declaresVocabulary } from '../import/shaclPlain.js'
import { sparqlFormula, tidyCounts, languageResidual } from '../import/shapeFormulas.js'
import { formulaToRule } from '../logic/formulaToRule.js'
import { dlAxiom } from './dl.js'
import { mkNamespace, prefixFrom } from '../utils/namespaces.js'
import { rlClosure, keyOf } from './closure.js'
import { turtleOf, shapeTurtle } from './turtle.js'
import { RDF, RDFS, OWL, XSD, SH, SKOS, TYPE, SUB, LABEL, builtin } from './vocab.js'

export const RDF_PROFILE = 'rdf'
export const RESOURCE_ID = 'ot_Resource'
export const IRI_ID = 'vt_IRI'
export const IRI_FACT_ID = 'f_Resource_IRI'
const LITERAL = `${RDFS}Literal`
const NUMERIC = new Set(['integer', 'decimal', 'double', 'float', 'int', 'long', 'short', 'byte', 'nonNegativeInteger', 'positiveInteger', 'negativeInteger', 'nonPositiveInteger', 'unsignedInt', 'unsignedLong', 'unsignedShort', 'unsignedByte'].map(x => XSD + x))
const XS_PROFILE = new Set(['string', 'normalizedString', 'token', 'language', 'anyURI', 'Name', 'NCName', 'decimal', 'integer', 'long', 'int', 'short', 'byte',
  'nonNegativeInteger', 'positiveInteger', 'float', 'double', 'boolean', 'dateTime', 'dateTimeStamp', 'date', 'time', 'duration', 'dayTimeDuration',
  'yearMonthDuration', 'gYear', 'gYearMonth', 'gMonth', 'gMonthDay', 'gDay', 'base64Binary', 'hexBinary'])
const LANG_STRING = `${RDF}langString`
// the data ranges RDF and XML Schema give: their datatypes and rdfs:Literal
const builtinRange = (iri) => iri.startsWith(XSD) || iri === LITERAL || iri === LANG_STRING || iri === `${RDF}PlainLiteral`
const xsType = (iri) => {
  if (iri === LANG_STRING) return { profileId: 'xmlschema', datatypeId: 'rdf:langString', params: {} }
  const x = iri?.startsWith(XSD) ? iri.slice(XSD.length) : null
  return { profileId: 'xmlschema', datatypeId: `xs:${x && XS_PROFILE.has(x) ? x : 'string'}`, params: {} }
}
class Unsupported extends Error {}

const words = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_\-.]+/).filter(Boolean)
const idPart = (s) => s.replace(/[^\w]+/g, '_')
const isShapeQuad = (q) => q.predicate.value.startsWith(SH) || (q.predicate.value === TYPE && q.object.value.startsWith(SH))

// The quads of the files: the ontology (without shapes), the shapes, the data.
export function importRdf({ ontology, shapes = null, data = null }) {
  const ont = parseRdf(ontology)
  const shp = shapes ? parseRdf(shapes) : { quads: [], prefixes: {} }
  const dat = data ? parseRdf(data) : { quads: [], prefixes: {} }
  let ontQuads = ont.quads, shapeQuads = shp.quads
  // a shapes graph on its own, or an ontology holding shapes
  if (!shapes && isShapesGraph(ont.quads)) {
    if (!declaresVocabulary(ont.quads)) { shapeQuads = ont.quads; ontQuads = [] }
    else shapeQuads = ont.quads
  }
  if (shapeQuads === ont.quads || shapeQuads.length) {
    const shapeNodes = new Set(shapeQuads.filter(isShapeQuad).map(q => keyOf(q.subject)))
    if (ontQuads.length) ontQuads = ontQuads.filter(q => !isShapeQuad(q) && !shapeNodes.has(keyOf(q.subject)))
  }
  const out = importRdfQuads({ ontQuads, shapeQuads, dataQuads: dat.quads, prefixes: { ...dat.prefixes, ...shp.prefixes, ...ont.prefixes } })
  // FreeFBM's own files: their text is kept, so that Derive can read the
  // ffbm: annotations (rdf/deriveAnnotated.js)
  if (!isPlainOntology(ont.quads) && out.data?.schema?.schemas?.[0]) {
    out.data.schema.schemas[0].ffbmSource = { ontology, shapes, ...(typeof data === 'string' && data.trim() && { data }) }
    out.log.push({ level: 'note', text: 'Written by FreeFBM: Derive ORM2 schema reads its ffbm: annotations, so it gives back the ORM2 schema the files were exported from.' })
  }
  return out
}

export function importRdfQuads({ ontQuads = [], shapeQuads = [], dataQuads = [], prefixes = {} }) {
  const log = []
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })
  const left = new Map()
  const leaveOut = (what) => left.set(what, (left.get(what) ?? 0) + 1)
  const named = (t) => t?.termType === 'NamedNode'
  const local = (iri) => { const s = iri.replace(/^.*[#/]/, ''); try { return decodeURIComponent(s) } catch { return s } }
  const g = new Graph(ontQuads)
  const shapesG = new Graph(shapeQuads)
  // the shapes as the class expressions they say (shaclPlain.js)
  const onto = shapeQuads.length ? shapesAsOntology(shapeQuads, { data: dataQuads, ontology: ontQuads.length ? ontQuads : null }) : null
  const sg = new Graph(onto?.quads ?? [])
  if (onto) for (const e of onto.log) if (!/is read as the ontology it describes/.test(e.text)) log.push(e)
  const graphs = [g, sg]

  // ── namespaces and names ──────────────────────────────────────────────────
  const nsKeyOf = (iri) => { const m = /^([a-z][\w+.-]*:.*[#/])[^#/]*$/i.exec(iri ?? ''); return m ? m[1] : '' }
  const declaredKeys = new Map()
  for (const q of [...ontQuads, ...(onto?.quads ?? [])]) {
    if (q.predicate.value !== TYPE || !named(q.subject)) continue
    if (![`${OWL}Class`, `${RDFS}Class`, `${OWL}ObjectProperty`, `${OWL}DatatypeProperty`, `${RDFS}Datatype`].includes(q.object.value)) continue
    const k = nsKeyOf(q.subject.value)
    if (k && !k.startsWith('urn:freefbm:')) declaredKeys.set(k, (declaredKeys.get(k) ?? 0) + 1)
  }
  const defaultKey = [...declaredKeys].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
  const nsOfIri = (iri) => nsKeyOf(iri) || defaultKey
  const allLabelQuads = [...ontQuads, ...shapeQuads].filter(q => q.predicate.value === LABEL && q.object.termType === 'Literal')
  const langs = allLabelQuads.filter(q => q.object.language).map(q => q.object.language)
  const lang = !langs.length || langs.includes('en') ? 'en' : langs[0]
  const labelsOf = (iri) => allLabelQuads.filter(q => q.subject.value === iri)
  const labelOf = (iri) => { const ls = labelsOf(iri).map(q => q.object); return (ls.find(l => l.language === lang) ?? ls.find(l => !l.language))?.value ?? null }
  const lexiconOf = (iri, k = 'name') => {
    const out = {}
    for (const { object: l } of labelsOf(iri)) if (l.language && l.language !== lang && !out[l.language]) out[l.language] = { [k]: l.value }
    return Object.keys(out).length ? { lexicon: out } : {}
  }
  const docOf = (iri) => {
    const out = {}
    for (const gr of [g, shapesG]) {
      const def = gr.value(iri, `${RDFS}comment`) ?? gr.value(iri, `${SKOS}definition`)
      const nt = gr.value(iri, `${SKOS}note`)
      if (def && !out.definition) out.definition = def
      if (nt && !out.note) out.note = nt
    }
    return out
  }
  const ontIri = g.subjects(TYPE, `${OWL}Ontology`)[0] ?? shapesG.subjects(TYPE, `${OWL}Ontology`)[0] ?? null
  const name = (ontIri && (labelOf(ontIri.value) ?? local(ontIri.value))) || onto?.name || 'Ontology'
  const ids = new Set([RESOURCE_ID, IRI_ID, IRI_FACT_ID])
  const uid = (base) => { let id = idPart(base), n = 2; while (ids.has(id)) id = `${idPart(base)}_${n++}`; ids.add(id); return id }
  const usedNames = new Map()
  const freshName = (n, key = defaultKey) => {
    if (!usedNames.has(key)) usedNames.set(key, new Set())
    const used = usedNames.get(key)
    let x = n, i = 2
    while (used.has(x)) x = `${n}${i++}`
    used.add(x)
    return x
  }

  // ── vocabulary ────────────────────────────────────────────────────────────
  // the stated graph: the ontology's individuals and the data graph
  const stated = [...ontQuads, ...dataQuads]
  const objProps = new Set(), dataProps = new Set(), datatypes = new Set(), classSet = new Set()
  for (const gr of graphs) {
    for (const p of gr.subjects(TYPE, `${OWL}ObjectProperty`)) if (named(p) && !builtin(p.value)) objProps.add(p.value)
    for (const t of ['TransitiveProperty', 'SymmetricProperty', 'AsymmetricProperty', 'ReflexiveProperty', 'IrreflexiveProperty', 'InverseFunctionalProperty'])
      for (const p of gr.subjects(TYPE, OWL + t)) if (named(p) && !builtin(p.value)) objProps.add(p.value)
    for (const p of gr.subjects(TYPE, `${OWL}DatatypeProperty`)) if (named(p) && !builtin(p.value)) dataProps.add(p.value)
    for (const p of gr.subjects(TYPE, `${OWL}FunctionalProperty`)) if (named(p) && !builtin(p.value) && !dataProps.has(p.value)) objProps.add(p.value)
    for (const p of gr.subjects(TYPE, `${RDF}Property`)) if (named(p) && !builtin(p.value) && !dataProps.has(p.value)) objProps.add(p.value)
    for (const d of gr.subjects(TYPE, `${RDFS}Datatype`)) if (named(d) && !builtin(d.value)) datatypes.add(d.value)
  }
  const annProps = new Set(g.subjects(TYPE, `${OWL}AnnotationProperty`).filter(named).map(t => t.value))
  // a super-property of an annotation property that nothing declares is one too
  for (let more = true; more;) {
    more = false
    for (const q of g.quads) if (q.predicate.value === `${RDFS}subPropertyOf` && annProps.has(q.subject.value) && named(q.object) && !annProps.has(q.object.value)
      && !objProps.has(q.object.value) && !dataProps.has(q.object.value)) { annProps.add(q.object.value); more = true }
  }
  // properties that axioms use without declaring them (another ontology's):
  // a data property when a data range is said of their values, else an object
  // property
  {
    const used = new Map()   // IRI → 'data' | 'object'
    const use = (t, kind = 'object') => { if (named(t) && !builtin(t.value) && !annProps.has(t.value) && !objProps.has(t.value) && !dataProps.has(t.value)) used.set(t.value, used.get(t.value) === 'data' ? 'data' : kind) }
    const isData = (gr, t) => !!t && (named(t) ? (builtinRange(t.value) || datatypes.has(t.value)) : !!(gr.object(t, `${OWL}onDatatype`) || gr.object(t, `${OWL}withRestrictions`) || gr.list(gr.object(t, `${OWL}oneOf`) ?? { value: `${RDF}nil` })[0]?.termType === 'Literal'))
    const pe = (gr, t) => (t?.termType === 'BlankNode' && gr.object(t, `${OWL}inverseOf`)) || t
    for (const gr of graphs) for (const q of gr.quads) {
      const p = q.predicate.value
      if (p === `${OWL}onProperty`) {
        const r = q.subject
        const filler = gr.object(r, `${OWL}someValuesFrom`) ?? gr.object(r, `${OWL}allValuesFrom`) ?? gr.object(r, `${OWL}onDataRange`)
        const hv = gr.object(r, `${OWL}hasValue`)
        use(pe(gr, q.object), isData(gr, filler) || hv?.termType === 'Literal' || gr.object(r, `${OWL}onDataRange`) ? 'data' : 'object')
      } else if ([`${RDFS}subPropertyOf`, `${OWL}equivalentProperty`, `${OWL}inverseOf`, `${OWL}propertyDisjointWith`].includes(p)) {
        const kind = [q.subject, q.object].some(t => dataProps.has(t.value)) ? 'data' : 'object'
        use(q.subject, kind); use(q.object, kind)
      } else if (p === `${OWL}propertyChainAxiom`) for (const m of gr.list(q.object)) use(pe(gr, m))
      else if (p === `${OWL}hasKey`) for (const m of gr.list(q.object)) use(pe(gr, m), stated.some(s => s.predicate.value === m.value && s.object.termType === 'Literal') ? 'data' : 'object')
    }
    for (const [p, kind] of used) (kind === 'data' ? dataProps : objProps).add(p)
    if (used.size) note(`${used.size} propert${used.size === 1 ? 'y that axioms use is' : 'ies that axioms use are'} not declared here (another ontology's): ${[...used.keys()].slice(0, 8).map(local).join(', ')}${used.size > 8 ? ', …' : ''}.`)
  }
  for (const p of dataProps) objProps.delete(p)
  // an rdf:Property whose range is a datatype is a data property
  for (const p of [...objProps]) if (graphs.some(gr => gr.objects(p, `${RDFS}range`).some(r => named(r) && (builtinRange(r.value) || datatypes.has(r.value))))) { objProps.delete(p); dataProps.add(p) }
  const isProp = (iri) => objProps.has(iri) || dataProps.has(iri)
  const addClass = (t) => { if (named(t) && !builtin(t.value) && !datatypes.has(t.value) && !isProp(t.value) && !annProps.has(t.value)) classSet.add(t.value) }
  for (const gr of graphs) {
    for (const t of [...gr.subjects(TYPE, `${OWL}Class`), ...gr.subjects(TYPE, `${RDFS}Class`)]) addClass(t)
    for (const q of gr.quads) {
      const p = q.predicate.value
      if (p === SUB || p === `${OWL}equivalentClass` || p === `${OWL}disjointWith`) { addClass(q.subject); addClass(q.object) }
      if (p === `${RDFS}domain` || (p === `${RDFS}range` && objProps.has(q.subject.value))) addClass(q.object)
      if (p === `${OWL}someValuesFrom` || p === `${OWL}allValuesFrom` || p === `${OWL}onClass`) { if (!(named(q.object) && builtinRange(q.object.value))) addClass(q.object) }
      if (p === `${OWL}hasKey` || p === `${OWL}disjointUnionOf`) addClass(q.subject)
    }
  }
  for (const q of stated) if (q.predicate.value === TYPE && q.object.termType === 'NamedNode' && q.object.value !== `${OWL}NamedIndividual` && !builtin(q.object.value)) addClass(q.object)
  // classes in class expressions' lists (unions, intersections)
  for (const gr of graphs) for (const q of gr.quads) if (q.predicate.value === `${OWL}unionOf` || q.predicate.value === `${OWL}intersectionOf`) for (const m of gr.list(q.object)) if (named(m) && !builtinRange(m.value) && !datatypes.has(m.value)) addClass(m)
  // properties used by individuals only
  // (individuals: nodes with a type of their own; a class, a property or the
  // ontology described by an annotation the ontology does not declare is not
  // one: such a property is an annotation, left out as declared ones are)
  const typed = new Set(stated.filter(q => q.predicate.value === TYPE && (!builtin(q.object.value) || q.object.value === `${OWL}NamedIndividual`)).map(q => keyOf(q.subject)))
  for (const q of stated) {
    const p = q.predicate.value
    if (builtin(p) || annProps.has(p) || isProp(p) || classSet.has(p)) continue
    if (!typed.has(keyOf(q.subject)) && !dataQuads.includes(q)) continue
    if (q.object.termType === 'Literal') dataProps.add(p); else objProps.add(p)
    note(`The property ${local(p)} is not declared; it is read as ${q.object.termType === 'Literal' ? 'a data' : 'an object'} property from its use.`)
  }

  // ── Resource, classes and the hierarchy ───────────────────────────────────
  const objectTypes = [], facts = [], subtypes = [], constraints = []
  const resource = { id: RESOURCE_ID, kind: 'entity', name: freshName('Resource'), refModeName: 'IRI', isIndependent: true, spreadOccurrences: true,
    definition: 'Every node of the graph: the one root type of an RDF schema, identified by its IRI (a blank node by its label).' }
  const iriVt = { id: IRI_ID, kind: 'value', name: freshName('IRI'), datatypeAssignment: { profileId: 'xmlschema', datatypeId: 'xs:anyURI', params: {} } }
  objectTypes.push(resource, iriVt)
  const newFact = (id, players) => ({ id, kind: 'fact', arity: players.length, roles: players.map((t, i) => ({ id: `${id}_r${i + 1}`, objectTypeId: t, roleName: '', mandatory: false })),
    readingParts: null, alternativeReadings: [], uniqueness: [], preferredUniqueness: [], internalFrequency: [] })
  const iriFact = newFact(IRI_FACT_ID, [RESOURCE_ID, IRI_ID])
  iriFact.readingParts = ['', 'has', '']
  iriFact.alternativeReadings = [{ roleOrder: [1, 0], parts: ['', 'refers to', ''] }]
  iriFact.uniqueness = [{ id: `${IRI_FACT_ID}_uc2`, roles: [1] }]
  iriFact.preferredUniqueness = [[1]]
  facts.push(iriFact)

  const typeOf = new Map()   // class IRI → entity type id
  for (const c of classSet) {
    const ot = { id: uid(`rdf_c_${local(c)}`), kind: 'entity', name: freshName(labelOf(c) ?? local(c), nsOfIri(c)), _ns: nsOfIri(c), isIndependent: true, iri: c, ...lexiconOf(c), ...docOf(c) }
    objectTypes.push(ot)
    typeOf.set(c, ot.id)
  }
  const otById = new Map(objectTypes.map(o => [o.id, o]))
  // stated named superclasses (the ontology's; a shape's sh:class is a check)
  const supsOf = new Map(), linkSource = new Map()
  for (const q of ontQuads) {
    if (q.predicate.value !== SUB || !named(q.subject) || !named(q.object)) continue
    const a = typeOf.get(q.subject.value), b = typeOf.get(q.object.value)
    if (!a || !b || a === b) continue
    if (!supsOf.has(a)) supsOf.set(a, new Set())
    supsOf.get(a).add(b)
    linkSource.set(`${a}>${b}`, q)
  }
  const reaches = (a, b, seen = new Set()) => a === b || (!seen.has(a) && (seen.add(a), [...(supsOf.get(a) ?? [])].some(x => reaches(x, b, seen))))
  // a cycle (equivalent classes through SubClassOf) keeps the first links
  const cyclic = []
  for (const [a, bs] of supsOf) for (const b of [...bs]) {
    bs.delete(b)
    if (reaches(b, a)) cyclic.push(linkSource.get(`${a}>${b}`))
    else bs.add(b)
  }
  // transitive reduction: a link that another path gives is a constraint
  const redundant = []
  for (const [a, bs] of supsOf) for (const b of [...bs]) {
    bs.delete(b)
    if ([...bs].some(c => reaches(c, b))) redundant.push(linkSource.get(`${a}>${b}`))
    else bs.add(b)
  }
  const prefixesAll = { ...prefixes }
  // alignments an ontology-bound schema wrote (stage 6b of owl-profile.tex):
  // axioms annotated ffbm:alignment, not checked by accounting until the
  // ontology aligned with is imported and mapped
  const FFBM_ALIGN = 'https://freefbm.org/ns/owl#alignment'
  const alignmentAxioms = new Set()
  for (const a of ontQuads.filter(q => q.predicate.value === FFBM_ALIGN).map(q => q.subject)) {
    const v = (p) => ontQuads.find(q => q.subject.equals(a) && q.predicate.value === `${OWL}${p}`)?.object?.value
    alignmentAxioms.add(`${v('annotatedSource')} ${v('annotatedProperty')} ${v('annotatedTarget')}`)
  }
  const srcOfQuad = (gr, q) => {
    const dl = dlAxiom(gr, q)
    const aligned = alignmentAxioms.size && alignmentAxioms.has(`${q.subject.value} ${q.predicate.value} ${q.object.value}`)
    return { kind: 'axiom', text: turtleOf(gr, [q], prefixesAll), ...(dl ? { dl } : {}), ...(named(q.subject) ? { iri: q.subject.value } : {}), ...(aligned ? { alignment: true } : {}) }
  }
  for (const ot of objectTypes) {
    if (ot.kind !== 'entity' || ot.id === RESOURCE_ID) continue
    const bs = [...(supsOf.get(ot.id) ?? [])]
    if (!bs.length) subtypes.push({ id: uid(`st_${ot.id}`), kind: 'subtype', subId: ot.id, superId: RESOURCE_ID, inheritsPreferredIdentifier: true })
    for (const b of bs) subtypes.push({ id: uid(`st_${ot.id}_${b}`), kind: 'subtype', subId: ot.id, superId: b, inheritsPreferredIdentifier: true, owlSource: srcOfQuad(g, linkSource.get(`${ot.id}>${b}`)) })
  }
  const supersOfT = (t) => subtypes.filter(st => st.subId === t).map(st => st.superId)
  const ancestors = (t) => { const out = new Set([t]); const st = [t]; while (st.length) for (const s of supersOfT(st.pop())) if (!out.has(s)) { out.add(s); st.push(s) } return out }
  const below = (a, b) => ancestors(a).has(b)
  const commonSuper = (ts) => {
    if (!ts.length) return RESOURCE_ID
    const sets = ts.map(ancestors)
    const common = [...sets[0]].filter(a => sets.every(s => s.has(a)))
    return common.find(a => common.every(b => below(a, b))) ?? RESOURCE_ID
  }

  // ── value types ───────────────────────────────────────────────────────────
  const vtOf = new Map()   // datatype IRI (or Literal) → value type id
  const builtinDt = (k) => k.startsWith(XSD) || k === LANG_STRING
  const dtKey = (dt) => dt && (builtinDt(dt) || datatypes.has(dt)) ? dt : LITERAL
  // The XML Schema type a named datatype stands for: what it is equivalent
  // to (an XML Schema type, a data range on one, or an enumeration of its
  // literals), followed through other named datatypes.
  const baseXsd = (dt, seen = new Set()) => {
    if (!dt || dt.startsWith(XSD) || dt === LANG_STRING) return dt
    if (seen.has(dt)) return null
    seen.add(dt)
    for (const gr of graphs) for (const e of gr.objects(dt, `${OWL}equivalentClass`)) {
      if (named(e)) { const b = baseXsd(e.value, seen); if (b) return b; continue }
      const on = gr.object(e, `${OWL}onDatatype`)
      if (on && named(on)) { const b = baseXsd(on.value, seen); if (b) return b }
      const one = gr.object(e, `${OWL}oneOf`)
      const lit = one && gr.list(one).find(x => x.termType === 'Literal')
      if (lit?.datatype?.value) return lit.datatype.value
    }
    return null
  }
  const valueType = (dt) => {
    const k = dtKey(dt)
    if (vtOf.has(k)) return vtOf.get(k)
    const n = k === LITERAL ? 'Literal' : labelOf(k) ?? local(k)
    const vt = { id: uid(`vt_${n}`), kind: 'value', name: freshName(n, builtinDt(k) || k === LITERAL ? defaultKey : nsOfIri(k)), _ns: builtinDt(k) || k === LITERAL ? defaultKey : nsOfIri(k), datatypeAssignment: k === LITERAL ? null : xsType(baseXsd(k) ?? k), ...(k !== LITERAL ? { iri: k } : {}) }
    objectTypes.push(vt); otById.set(vt.id, vt)
    vtOf.set(k, vt.id)
    return vt.id
  }

  // ── properties ────────────────────────────────────────────────────────────
  // the role player of one end of a property: the stated named domain or range
  // (the most specific, when one lies below the others), else Resource
  const playerOf = (p, end) => {
    const ends = g.objects(p, end === 0 ? `${RDFS}domain` : `${RDFS}range`).filter(named).map(t => typeOf.get(t.value)).filter(Boolean)
    const most = ends.find(t => ends.every(u => below(t, u)))
    return most ?? RESOURCE_ID
  }
  // a data property's values: the named datatype of its range, else the one
  // its shapes check (sh:datatype), else Literal
  const dataPlayer = (p) => {
    for (const gr of graphs) {
      const dts = [...new Set(gr.objects(p, `${RDFS}range`).filter(named).map(r => r.value))]
      if (dts.length === 1) return valueType(dts[0])
      if (dts.length > 1) break
    }
    return valueType(null)
  }
  const VERBISH = /^(has|have|is|are|was|were|can|may|must|does|do)$/
  const readingText = (p) => {
    const l = labelOf(p)
    if (l) return l
    const ws = words(local(p)).map(w => /^[A-Z0-9]+$/.test(w) && w.length > 1 ? w : w.toLowerCase())
    if (ws.length === 1) return /s$/.test(ws[0]) ? ws[0] : `has ${ws[0]}`
    if (VERBISH.test(ws[0]) || /s$/.test(ws[0])) return ws.join(' ')
    return `is ${ws.join(' ')}`
  }
  const factOf = new Map()   // property IRI → fact type
  const seenReadings = new Set()
  for (const p of [...objProps, ...dataProps]) {
    const f = newFact(uid(`rdf_p_${local(p)}`), [playerOf(p, 0), dataProps.has(p) ? dataPlayer(p) : playerOf(p, 1)])
    f._ns = nsOfIri(p)
    f.iri = p
    f.readingParts = ['', readingText(p), '']
    const k = () => `${f.roles.map(r => r.objectTypeId).join(',')}|${f.readingParts[1]}`
    if (seenReadings.has(k())) f.readingParts = ['', `${f.readingParts[1]} (${local(p)})`, '']
    seenReadings.add(k())
    f.uniqueness = [{ id: `${f.id}_uc12`, roles: [0, 1] }]
    const lx = lexiconOf(p, 'reading')
    if (lx.lexicon) for (const [l, x] of Object.entries(lx.lexicon)) (f.lexicon ??= {})[l] = { readings: [{ roleOrder: [0, 1], parts: ['', x.reading, ''] }] }
    Object.assign(f, docOf(p))
    facts.push(f)
    factOf.set(p, f)
  }

  // ── formulas of class expressions ─────────────────────────────────────────
  const and = (xs) => { xs = xs.filter(x => x.t !== 'true'); return xs.length === 0 ? { t: 'true' } : xs.length === 1 ? xs[0] : { t: 'and', args: xs } }
  const constOf = (l) => ({ t: 'const', text: l.language ? `${l.value}@${l.language}` : l.value, quoted: !(NUMERIC.has(l.datatype?.value) || l.datatype?.value === `${XSD}boolean`) })
  const FALSE = { t: 'not', arg: { t: 'true' } }
  const typeAtom = (iri, x) => {
    if (iri === `${OWL}Thing` || iri === `${RDFS}Resource`) return { t: 'true' }
    if (iri === `${OWL}Nothing`) return FALSE
    const t = typeOf.get(iri)
    if (!t) throw new Unsupported(`the class ${local(iri)}`)
    return t === x.typeId ? { t: 'true' } : { t: 'type', typeId: t, arg: x }
  }
  // x is the individual a: ∃v (x has IRI v ∧ v ≈ 'a')
  const nominal = (x, ind) => {
    if (!named(ind)) throw new Unsupported('an anonymous individual in a class expression')
    const v = { typeId: IRI_ID }
    return { t: 'exists', vars: [v], body: { t: 'and', args: [{ t: 'fact', factId: IRI_FACT_ID, args: [x, v] }, { t: 'vcmp', op: '≈', left: v, right: { t: 'const', text: ind.value, quoted: true } }] } }
  }
  const isDataRange = (gr, t) => named(t) ? (builtinRange(t.value) || datatypes.has(t.value))
    : !!(gr.object(t, `${OWL}onDatatype`) || gr.object(t, `${OWL}withRestrictions`) || (gr.object(t, `${OWL}oneOf`) && gr.list(gr.object(t, `${OWL}oneOf`))[0]?.termType === 'Literal'))
  function dataCond(gr, r, y) {
    if (!r || named(r)) return { t: 'true' }
    const one = gr.object(r, `${OWL}oneOf`)
    if (one) { const vs = gr.list(one).map(l => ({ t: 'vcmp', op: '≈', left: y, right: constOf(l) })); return vs.length === 1 ? vs[0] : vs.length ? { t: 'or', args: vs } : FALSE }
    const facets = gr.object(r, `${OWL}withRestrictions`)
    if (!facets) throw new Unsupported('a data range')
    const cs = []
    for (const f of gr.list(facets)) {
      let found = false
      for (const [fp, op] of [['minInclusive', '≥'], ['minExclusive', '>'], ['maxInclusive', '≤'], ['maxExclusive', '<']]) {
        const v = gr.object(f, XSD + fp)
        if (v) { cs.push({ t: 'vcmp', op, left: y, right: constOf(v) }); found = true }
      }
      if (!found) throw new Unsupported('a facet other than a bound')
    }
    return and(cs)
  }
  // the fact atom of property expression e between x and a new variable y
  function stepOf(gr, e, x) {
    let p = e, inv = false
    if (e?.termType === 'BlankNode' && gr.object(e, `${OWL}inverseOf`)) { p = gr.object(e, `${OWL}inverseOf`); inv = true }
    if (!named(p) || !factOf.has(p.value)) throw new Unsupported(`the property ${named(p) ? local(p.value) : 'expression'}`)
    const f = factOf.get(p.value)
    const xi = inv ? 1 : 0
    const y = { typeId: f.roles[1 - xi].objectTypeId }
    const args = []; args[xi] = x; args[1 - xi] = y
    return { y, atom: { t: 'fact', factId: f.id, args }, data: dataProps.has(p.value) && !inv }
  }
  function phi(gr, e, x) {
    if (named(e)) {
      if (isDataRange(gr, e)) return { t: 'true' }
      return typeAtom(e.value, x)
    }
    const io = gr.object(e, `${OWL}intersectionOf`), uo = gr.object(e, `${OWL}unionOf`), co = gr.object(e, `${OWL}complementOf`)
    if (io) return and(gr.list(io).map(m => phi(gr, m, x)))
    if (uo) { const ms = gr.list(uo); return ms.length ? { t: 'or', args: ms.map(m => phi(gr, m, x)) } : FALSE }
    if (co) return { t: 'not', arg: phi(gr, co, x) }
    const one = gr.object(e, `${OWL}oneOf`)
    if (one) {
      const ms = gr.list(one)
      if (!ms.length) return FALSE
      if (ms.some(m => m.termType === 'Literal')) throw new Unsupported('an enumeration of literals as a class')
      return ms.length === 1 ? nominal(x, ms[0]) : { t: 'or', args: ms.map(m => nominal(x, m)) }
    }
    if (!gr.has(e, TYPE, `${OWL}Restriction`) && !gr.object(e, `${OWL}onProperty`)) throw new Unsupported('a class expression')
    const pe = gr.object(e, `${OWL}onProperty`)
    if (!pe) throw new Unsupported('a restriction on several properties')
    const filler = (y, data, c) => !c ? { t: 'true' } : data || isDataRange(gr, c) ? dataCond(gr, c, y) : phi(gr, c, y)
    const svf = gr.object(e, `${OWL}someValuesFrom`), avf = gr.object(e, `${OWL}allValuesFrom`), hv = gr.object(e, `${OWL}hasValue`), self = gr.value(e, `${OWL}hasSelf`)
    if (self === 'true') { const s = stepOf(gr, pe, x); return { ...s.atom, args: s.atom.args.map(a => a === s.y ? x : a) } }
    if (hv) {
      const s = stepOf(gr, pe, x)
      if (hv.termType !== 'Literal') return { t: 'exists', vars: [s.y], body: and([s.atom, nominal(s.y, hv)]) }
      return { t: 'exists', vars: [s.y], body: and([s.atom, { t: 'vcmp', op: '≈', left: s.y, right: constOf(hv) }]) }
    }
    if (svf) { const s = stepOf(gr, pe, x); return { t: 'exists', vars: [s.y], body: and([s.atom, filler(s.y, s.data, svf)]) } }
    if (avf) { const s = stepOf(gr, pe, x); const f = filler(s.y, s.data, avf); return f.t === 'true' ? { t: 'true' } : { t: 'forall', vars: [s.y], body: { t: 'implies', left: s.atom, right: f } } }
    for (const [k, op] of [['minCardinality', '≥'], ['minQualifiedCardinality', '≥'], ['maxCardinality', '≤'], ['maxQualifiedCardinality', '≤'], ['cardinality', '='], ['qualifiedCardinality', '=']]) {
      const n = gr.value(e, OWL + k)
      if (n == null) continue
      const s = stepOf(gr, pe, x)
      const body = and([s.atom, filler(s.y, s.data, gr.object(e, `${OWL}onClass`) ?? gr.object(e, `${OWL}onDataRange`))])
      const num = Number(n)
      if (op === '≥' && num <= 0) return { t: 'true' }
      if (op === '≥' && num === 1) return { t: 'exists', vars: [s.y], body }
      if (op === '≤' && num === 0) return { t: 'not', arg: { t: 'exists', vars: [s.y], body } }
      return { t: 'count', op, n: num, vars: [s.y], body }
    }
    throw new Unsupported('a restriction')
  }
  // the type a class expression's instances are of, for its variable
  const typeOfExpr = (gr, e) => {
    if (named(e)) return typeOf.get(e.value) ?? RESOURCE_ID
    const io = gr.object(e, `${OWL}intersectionOf`)
    if (io) { const ts = gr.list(io).filter(named).map(m => typeOf.get(m.value)).filter(Boolean); if (ts.length) return ts.find(t => ts.every(u => below(t, u))) ?? ts[0] }
    const uo = gr.object(e, `${OWL}unionOf`)
    if (uo) { const ms = gr.list(uo); if (ms.every(named)) return commonSuper(ms.map(m => typeOf.get(m.value)).filter(Boolean)) }
    return RESOURCE_ID
  }

  // ── constraints ───────────────────────────────────────────────────────────
  let nCon = 0
  const conKeys = new Map()   // formula → constraint, so a formula said twice is one constraint with both sources
  // a shape's source: its Turtle, and the description logic form of the
  // axiom it says (q, a quad of the ontology the shapes are read as)
  const shapeSource = (shapes, q = null) => {
    const ss = [...new Map(shapes.map(s => [keyOf(s), s])).values()]
    const text = ss.map(s => shapeTurtle(shapesG, s, prefixesAll)).join('\n')
    const dl = q ? dlAxiom(sg, q) : null
    return { kind: 'shape', text, ...(dl ? { dl } : {}), ...(ss.length === 1 && named(ss[0]) ? { iri: ss[0].value } : {}) }
  }
  const nameOfSource = (src) => src.iri && src.kind === 'shape' ? local(src.iri) : null
  // ∀x̄ (A ↔ B) over two or more variables as ∀x̄ (A → B) ∧ ∀x̄' (B' → A'):
  // the evaluator checks an implication through the bindings of its
  // antecedent's facts, an equivalence through every combination of nodes
  // (RO's 1,425 nodes, two million pairs per inverseOf)
  const renamed = (f, map) => {
    if (Array.isArray(f)) return f.map(x => renamed(x, map))
    if (!f || typeof f !== 'object') return f
    if (map.has(f)) return map.get(f)
    return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, renamed(v, map)]))
  }
  const splitIff = (f) => {
    if (f.t !== 'forall' || f.vars.length < 2 || f.body?.t !== 'iff') return f
    const vs2 = f.vars.map(v => ({ ...v }))
    const map = new Map(f.vars.map((v, i) => [v, vs2[i]]))
    return { t: 'and', args: [forall(f.vars, imp(f.body.left, f.body.right)), forall(vs2, imp(renamed(f.body.right, map), renamed(f.body.left, map)))] }
  }
  const addConstraint = (formula, src, { deontic = false } = {}) => {
    if (formula.t === 'forall' && formula.body?.t === 'true') return
    formula = splitIff(formula)
    let rule
    try { rule = formulaToRule(formula) } catch (err) { leaveOut(`a formula with ${err.message}`); return }
    const key = JSON.stringify([rule, !!deontic])
    const had = conKeys.get(key)
    if (had) {
      // one constraint, the sources of both
      if (had.owlSource.text !== src.text) had.owlSource = { ...had.owlSource, text: `${had.owlSource.text}\n${src.text}`, ...(had.owlSource.kind !== src.kind ? { kind: 'both' } : {}), ...(had.owlSource.dl && src.dl && had.owlSource.dl !== src.dl ? { dl: `${had.owlSource.dl}\n${src.dl}` } : {}) }
      return
    }
    const c = { id: uid(`c_${++nCon}`), kind: 'constraint', constraintType: 'formula', rule, owlSource: src, ...(nameOfSource(src) ? { name: nameOfSource(src) } : {}), ...(deontic ? { deontic: true } : {}) }
    conKeys.set(key, c)
    constraints.push(c)
  }
  const forall = (vars, body) => ({ t: 'forall', vars, body })
  const imp = (l, r) => ({ t: 'implies', left: l, right: r })
  // a fact atom; a value of another value type (a sub-property's integer,
  // the super-property's Literal) meets the role's value by ≈:
  // ∃z (f(a, z) ∧ z ≈ b)
  const fact = (f, a, b) => {
    const pl = f.roles[1].objectTypeId
    if (b?.typeId && b.typeId !== pl && otById.get(pl)?.kind === 'value' && otById.get(b.typeId)?.kind === 'value') {
      const z = { typeId: pl }
      return { t: 'exists', vars: [z], body: { t: 'and', args: [{ t: 'fact', factId: f.id, args: [a, z] }, { t: 'vcmp', op: '≈', left: z, right: b }] } }
    }
    return { t: 'fact', factId: f.id, args: [a, b] }
  }
  const varsOf = (f) => [{ typeId: f.roles[0].objectTypeId }, { typeId: f.roles[1].objectTypeId }]
  // the axioms of a graph: ontology (closure rules and constraints) or shapes
  // (constraints); src(q) gives a quad's source, null for one no axiom states
  function readAxioms(gr, src, { shapes = false } = {}) {
    const deo = (o) => !!shapes && o?.termType === 'BlankNode' && !!onto?.deontic?.has(o.value)
    for (const q of gr.quads) {
      const p = q.predicate.value, s = q.subject, o = q.object
      const source = () => src(q)
      try {
        if (p === SUB) {
          if (!shapes && named(s) && named(o) && typeOf.has(s.value) && typeOf.has(o.value)) {
            // a subtype link, unless it closed a cycle or another path gives it
            if (!cyclic.includes(q) && !redundant.includes(q)) continue
          }
          if (!src(q)) continue
          const t = named(s) ? typeOf.get(s.value) : typeOfExpr(gr, s)
          if (!t) throw new Unsupported('a subclass axiom about no class')
          const x = { typeId: t }
          const left = named(s) ? { t: 'true' } : phi(gr, s, x)
          const right = phi(gr, o, x)
          addConstraint(forall([x], left.t === 'true' ? right : imp(left, right)), source(), { deontic: deo(o) })
        } else if (p === `${OWL}equivalentClass` && named(s) && datatypes.has(s.value) && !named(o) && isDataRange(gr, o)) {
          // A datatype defined by a data range (a list of values, bounds): its
          // value type's values meet it, wherever they are used.
          if (!src(q)) continue
          const y = { typeId: valueType(s.value) }
          const c = dataCond(gr, o, y)
          if (c.t !== 'true') addConstraint(forall([y], c), source())
        } else if (p === `${OWL}equivalentClass` || (!shapes && [`${OWL}intersectionOf`, `${OWL}unionOf`, `${OWL}oneOf`].includes(p) && named(s) && typeOf.has(s.value))) {
          if (!src(q)) continue
          // C ≡ E (or OWL 1's C owl:intersectionOf …): ∀x (C(x) ↔ φ_E(x))
          const e = p === `${OWL}equivalentClass` ? o : null
          // x ranges over a type above both sides, so that neither side's
          // type atom is dropped as said by x's type
          const sides = [typeOfExpr(gr, s), e ? typeOfExpr(gr, e) : RESOURCE_ID]
          let t = commonSuper(sides.filter(t => t !== RESOURCE_ID))
          if (t !== RESOURCE_ID && sides.includes(t)) t = commonSuper(supersOfT(t))
          const x = { typeId: t }
          const right = e ? phi(gr, e, x) : (() => { const b = DataFactory.blankNode(); const g2 = new Graph([...gr.quads, DataFactory.quad(b, q.predicate, q.object)]); return phi(g2, b, x) })()
          addConstraint(forall([x], { t: 'iff', left: phi(gr, s, x), right }), source())
        } else if (p === `${OWL}disjointWith` || p === `${OWL}disjointUnionOf` || (p === `${OWL}members` && gr.has(s, TYPE, `${OWL}AllDisjointClasses`))) {
          if (!src(q)) continue
          const ms = p === `${OWL}disjointWith` ? [s, o] : gr.list(o)
          const x = { typeId: p === `${OWL}disjointUnionOf` ? typeOf.get(s.value) ?? RESOURCE_ID : commonSuper(ms.map(m => typeOfExpr(gr, m)).filter(t => t !== RESOURCE_ID)) }
          const at = ms.map(m => phi(gr, m, x))
          const pairs = []
          for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) pairs.push({ t: 'not', arg: and([at[i], at[j]]) })
          const parts = p === `${OWL}disjointUnionOf` ? [{ t: 'iff', left: { t: 'true' }, right: { t: 'or', args: at } }, ...pairs] : pairs
          addConstraint(forall([x], parts.length === 1 ? parts[0] : { t: 'and', args: parts.map(a => a.t === 'iff' ? a.right : a) }), source())
        } else if ((p === `${RDFS}domain` || p === `${RDFS}range`) && named(s) && factOf.has(s.value)) {
          if (!src(q)) continue
          const f = factOf.get(s.value)
          const [x, y] = varsOf(f)
          if (p === `${RDFS}range` && dataProps.has(s.value)) {
            const c = isDataRange(gr, o) ? dataCond(gr, o, y) : { t: 'true' }
            if (c.t !== 'true') addConstraint(forall([x, y], imp(fact(f, x, y), c)), source())
            // a named datatype other than the role player's: no formula says it
            else if (named(o) && vtOf.get(dtKey(o.value)) !== f.roles[1].objectTypeId) leaveOut('a datatype of a data property that is not its value type (several ranges)')
            continue
          }
          const z = p === `${RDFS}domain` ? x : y
          const c = phi(gr, o, z)
          // the role player's own type: the constraint says no more than the role
          addConstraint(forall([x, y], imp(fact(f, x, y), c.t === 'true' && named(o) && typeOf.get(o.value) === z.typeId ? { t: 'type', typeId: z.typeId, arg: z } : c)), source())
        } else if (p === `${OWL}hasKey`) {
          if (!src(q)) continue
          const t = named(s) ? typeOf.get(s.value) : typeOfExpr(gr, s)
          const x = { typeId: t ?? RESOURCE_ID }, x2 = { typeId: t ?? RESOURCE_ID }
          const shared = gr.list(o).map(e => {
            const a = stepOf(gr, e, x), b = stepOf(gr, e, x2)
            const bAtom = { ...b.atom, args: b.atom.args.map(v => v === b.y ? a.y : v) }
            return { t: 'exists', vars: [a.y], body: { t: 'and', args: [a.atom, bAtom] } }
          })
          const guard = named(s) ? [] : [phi(gr, s, x), phi(gr, s, x2)]
          addConstraint(forall([x, x2], imp(and([...guard, ...shared]), { t: 'cmp', op: '=', left: x, right: x2 })), source())
        } else if (named(s) && factOf.has(s.value) && (p === TYPE || [`${RDFS}subPropertyOf`, `${OWL}equivalentProperty`, `${OWL}inverseOf`, `${OWL}propertyDisjointWith`, `${OWL}propertyChainAxiom`].includes(p))) {
          if (!src(q)) continue
          const f = factOf.get(s.value)
          const [x, y] = varsOf(f)
          const atom = fact(f, x, y)
          const other = () => { if (!named(o) || !factOf.has(o.value)) throw new Unsupported(`the property ${named(o) ? local(o.value) : 'expression'}`); return factOf.get(o.value) }
          let formula = null
          if (p === TYPE) {
            const k = o.value.slice(OWL.length)
            if (!o.value.startsWith(OWL)) continue
            const z = { typeId: f.roles[1].objectTypeId }
            // guarded by a fact, so that only the nodes with one are checked
            const y2 = { ...y }, x2 = { ...x }
            if (k === 'FunctionalProperty') formula = forall([x, y2], imp(fact(f, x, y2), { t: 'count', op: '≤', n: 1, vars: [y], body: atom }))
            else if (k === 'InverseFunctionalProperty') formula = forall([y, x2], imp(fact(f, x2, y), { t: 'count', op: '≤', n: 1, vars: [x], body: atom }))
            else if (k === 'SymmetricProperty') formula = forall([x, y], imp(atom, fact(f, y, x)))
            else if (k === 'AsymmetricProperty') formula = forall([x, y], imp(atom, { t: 'not', arg: fact(f, y, x) }))
            else if (k === 'IrreflexiveProperty') formula = forall([x], { t: 'not', arg: fact(f, x, x) })
            else if (k === 'ReflexiveProperty') formula = forall([x], fact(f, x, x))
            else if (k === 'TransitiveProperty') formula = forall([x, y, z], imp(and([atom, fact(f, y, z)]), fact(f, x, z)))
            else continue
          } else if (p === `${RDFS}subPropertyOf`) formula = forall([x, y], imp(atom, fact(other(), x, y)))
          else if (p === `${OWL}equivalentProperty`) formula = forall([x, y], { t: 'iff', left: atom, right: fact(other(), x, y) })
          else if (p === `${OWL}inverseOf`) formula = forall([x, y], { t: 'iff', left: atom, right: fact(other(), y, x) })
          else if (p === `${OWL}propertyDisjointWith`) formula = forall([x, y], imp(atom, { t: 'not', arg: fact(other(), x, y) }))
          else if (p === `${OWL}propertyChainAxiom`) {
            const parts = gr.list(o)
            let cur = { typeId: RESOURCE_ID }
            const start = cur, vars = [start], atoms = []
            for (const e of parts) { const st = stepOf(gr, e, cur); vars.push(st.y); atoms.push(st.atom); cur = st.y }
            formula = forall(vars, imp(and(atoms), fact(f, start, cur)))
          }
          if (formula) addConstraint(formula, source())
        } else if (p === `${OWL}members` && gr.has(s, TYPE, `${OWL}AllDisjointProperties`)) {
          if (!src(q)) continue
          const ps = gr.list(o).map(m => { if (!named(m) || !factOf.has(m.value)) throw new Unsupported('a property expression'); return factOf.get(m.value) })
          const x = { typeId: RESOURCE_ID }, y = { typeId: ps[0].roles[1].objectTypeId }
          const pairs = []
          for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) { const a = { ...x }, b = { ...y }; pairs.push(forall([a, b], imp(fact(ps[i], a, b), { t: 'not', arg: fact(ps[j], a, b) }))) }
          addConstraint(pairs.length === 1 ? pairs[0] : { t: 'and', args: pairs }, source())
        } else if (!shapes && (p === `${OWL}sameAs` || p === `${OWL}differentFrom` || (p === TYPE && [`${OWL}AllDifferent`, `${OWL}NegativePropertyAssertion`].includes(o.value)))) {
          leaveOut(p === `${OWL}sameAs` ? 'owl:sameAs (the profile reads a node by its IRI)' : p === `${OWL}differentFrom` || o.value === `${OWL}AllDifferent` ? 'owl:differentFrom (nodes with different IRIs are different anyway)' : 'a negative property assertion')
        }
      } catch (err) {
        if (!(err instanceof Unsupported)) throw err
        leaveOut(`${err.message}`)
      }
    }
  }
  // the ontology's axioms: each quad its own source, the triple (with the
  // blank nodes it reaches) in Turtle
  const isAxiomQuad = (q) => !(q.subject.termType === 'BlankNode' && !(g.has(q.subject, TYPE, `${OWL}AllDisjointClasses`) || g.has(q.subject, TYPE, `${OWL}AllDisjointProperties`)) && q.predicate.value !== SUB)
  readAxioms(g, (q) => isAxiomQuad(q) ? srcOfQuad(g, q) : null)
  // the shapes': the shapes each axiom came from
  if (onto) {
    readAxioms(sg, (q) => { const ss = onto.origin.get(q); return ss?.length ? shapeSource(ss, q) : null }, { shapes: true })
    readShapeExtras()
  }
  function readShapeExtras() {
    for (const r of onto.residual ?? []) {
      try {
        const t = named(r.focus) ? typeOf.get(r.focus.value) : typeOfExpr(sg, r.focus)
        const x = { typeId: t ?? RESOURCE_ID }
        const guard = named(r.focus) ? { t: 'true' } : phi(sg, r.focus, x)
        const a = stepOf(sg, r.p, x), b = r.q ? stepOf(sg, r.q, x) : null
        let body
        if (r.kind === 'uniqueLang' || r.kind === 'languageIn') body = languageResidual(r, a)
        else if (r.kind === 'equals' || r.kind === 'disjoint') {
          const bAtom = { ...b.atom, args: b.atom.args.map(v => v === b.y ? a.y : v) }
          body = forall([a.y], r.kind === 'equals' ? { t: 'iff', left: a.atom, right: bAtom } : { t: 'not', arg: and([a.atom, bAtom]) })
        } else body = forall([a.y, b.y], imp(and([a.atom, b.atom]), { t: 'vcmp', op: r.kind === 'lessThan' ? '<' : '≤', left: a.y, right: b.y }))
        addConstraint(forall([x], guard.t === 'true' ? body : imp(guard, body)), shapeSource([r.shape]), { deontic: r.deontic })
      } catch (err) { if (!(err instanceof Unsupported)) throw err; leaveOut(err.message) }
    }
    if (!onto.sparql?.length) return
    const vocab = rdfVocab()
    for (const c of onto.sparql) {
      try {
        const focus = c.focus ? typeOf.get(c.focus) ?? null : null
        if (c.focus && !focus) throw new Error('its focus class is no class of this schema')
        addConstraint(positive(tidyCounts(sparqlFormula(c.select, { focus, vocab }))), shapeSource([c.shape]), { deontic: c.deontic })
      } catch (err) { warn(`${c.what}: a SPARQL constraint could not be read (${err.message}); it is left out.`) }
    }
  }
  // ¬∀v̄ ¬φ as ∃v̄ φ, ¬∃v̄ ¬φ as ∀v̄ φ (NOT EXISTS read back)
  function positive(f) {
    if (!f || typeof f !== 'object') return f
    if (f.t === 'not' && (f.arg.t === 'forall' || f.arg.t === 'exists') && f.arg.body.t === 'not')
      return { t: f.arg.t === 'forall' ? 'exists' : 'forall', vars: f.arg.vars, body: positive(f.arg.body.arg) }
    if (f.t === 'not' && f.arg.t === 'not') return positive(f.arg.arg)
    const out = { ...f }
    for (const k of ['arg', 'body', 'left', 'right']) if (f[k] && typeof f[k] === 'object' && f[k].t) out[k] = positive(f[k])
    if (Array.isArray(f.args) && f.args.every(a => a && typeof a === 'object' && a.t && !('typeId' in a))) out.args = f.args.map(positive)
    return out
  }
  // the vocabulary shapeFormulas.js reads SPARQL queries with
  function rdfVocab() {
    const factById = new Map(facts.map(f => [f.id, f]))
    const into = new Map()
    for (const p of dataProps) { const v = factOf.get(p).roles[1].objectTypeId; if (!into.has(v)) into.set(v, []); into.get(v).push(p) }
    return {
      cls: (iri) => typeOf.has(iri) ? { typeId: typeOf.get(iri) } : null,
      prop: (iri) => factOf.has(iri) ? { factId: factOf.get(iri).id, subj: 0, obj: 1 } : null,
      rho: () => null,
      players: (id) => factById.get(id)?.roles.map(r => r.objectTypeId) ?? [],
      valueTypeOf(iris) {
        for (const [v, ps] of into) if (iris.every(p => ps.includes(p))) return v
        return null
      },
      valuePropsOf: (v) => into.get(v) ?? [],
      langString: (id) => otById.get(id)?.datatypeAssignment?.datatypeId === 'rdf:langString',
      superOf: supersOfT,
      below,
    }
  }
  for (const [what, n] of left) warn(`Left out: ${what}${n > 1 ? ` (${n} times)` : ''}.`)

  // ── the population: the stated graph, closed ─────────────────────────────
  const factQuads = stated.filter(q => (q.predicate.value === TYPE && typeOf.has(q.object.value)) || factOf.has(q.predicate.value))
  const closed = rlClosure(new Graph(owl1Definitions(ontQuads)), factQuads)
  const cellOf = (k) => k.startsWith('_:') ? k : k
  const literalCell = (t) => t.language ? `${t.value}@${t.language}` : t.value
  const populations = { [RESOURCE_ID]: [], [IRI_ID]: [] }
  const factPopulations = {}
  const nodes = new Set()
  const addNode = (k) => { if (!k.startsWith('"') && !nodes.has(k)) { nodes.add(k); populations[RESOURCE_ID].push(cellOf(k)); populations[IRI_ID].push(cellOf(k)) } }
  for (const [n, cs] of closed.types) {
    let any = false
    for (const c of cs) if (typeOf.has(c)) { (populations[typeOf.get(c)] ??= []).push(cellOf(n)); any = true }
    if (any) addNode(n)
  }
  const vtValues = new Map()
  let nFacts = 0
  for (const [p, m] of closed.props) {
    const f = factOf.get(p)
    if (!f) continue
    const rows = factPopulations[f.id] = []
    for (const [a, bs] of m) for (const b of bs) {
      addNode(a)
      const bt = closed.terms.get(b)
      if (bt?.termType === 'Literal') {
        if (!dataProps.has(p)) continue
        const v = literalCell(bt)
        rows.push([cellOf(a), v])
        const vt = f.roles[1].objectTypeId
        if (!vtValues.has(vt)) vtValues.set(vt, new Set())
        vtValues.get(vt).add(v)
      } else {
        if (dataProps.has(p)) continue
        addNode(b)
        rows.push([cellOf(a), cellOf(b)])
      }
      nFacts++
    }
  }
  for (const [vt, vs] of vtValues) populations[vt] = [...vs]
  if (nodes.size) note(`The population is the stated graph closed under the ontology's rules (OWL 2 RL without owl:sameAs): ${nodes.size} node${nodes.size === 1 ? '' : 's'} and ${nFacts} fact${nFacts === 1 ? '' : 's'}; the closure added ${closed.added} memberships and facts to what the graph states.`)
  if (closed.truncated) warn('The closure of the graph was stopped: it grew past two million facts.')

  // ── namespaces ────────────────────────────────────────────────────────────
  const nsKeys = [...new Set([...objectTypes, ...facts].map(x => x._ns ?? defaultKey))].filter(Boolean)
  if (defaultKey) { const i = nsKeys.indexOf(defaultKey); if (i >= 0) nsKeys.splice(i, 1); nsKeys.unshift(defaultKey) }
  const namespaces = [], nsIdOf = new Map()
  for (const k of nsKeys) {
    const declared = Object.entries(prefixes).find(([pfx, i]) => pfx && i === k)?.[0]
    const seg = k.replace(/[#/]+$/, '').split(/[/#:]/).reverse().map(x => x.replace(/\.(owl|rdf|ttl|xml|n3)$/i, '')).find(x => /^[A-Za-z]/.test(x) && !/^(www|ns|owl|rdf|ontology|vocab|terms?)$/i.test(x)) ?? 'ns'
    const ns = mkNamespace({ prefix: declared, label: k === defaultKey ? (name || declared || seg) : (declared || seg), iri: k, source: { kind: 'owl' } }, namespaces)
    if (!declared) ns.prefix = prefixFrom(seg, new Set(namespaces.map(n => n.prefix)))
    namespaces.push(ns)
    nsIdOf.set(k, ns.id)
  }
  for (const x of [...objectTypes, ...facts]) {
    const k = x._ns ?? defaultKey
    delete x._ns
    if (k && k !== defaultKey && nsIdOf.has(k)) x.namespaceId = nsIdOf.get(k)
  }

  const classes = objectTypes.filter(o => o.kind === 'entity').length - 1
  note(`Read as an RDF schema: ${classes} class${classes === 1 ? '' : 'es'} below Resource, ${facts.length - 1} propert${facts.length === 2 ? 'y' : 'ies'} and ${constraints.length} constraint${constraints.length === 1 ? '' : 's'}, one per axiom and shape (each keeps its source text).`)
  const model = {
    version: 2,
    schema: {
      language: lang,
      schemas: [{ id: 'schema_rdf', name, profile: RDF_PROFILE, ...(nsIdOf.has(defaultKey) && { namespaceId: nsIdOf.get(defaultKey) }) }],
      ...(namespaces.length && { namespaces }),
      objectTypes, factTypes: facts, subtypes, externalConstraints: constraints,
    },
    populations, factPopulations,
  }
  return { data: model, log, name }
}
