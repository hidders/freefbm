// Import of a plain OWL 2 ontology, one FreeFBM did not write (stage 5b of the
// OWL and SHACL plan; docs/logic/owl-export.tex, section sec:import). The
// ontology is read at face value: the ORM2 schema is a closed, finite reading
// of it, and only the class hierarchy is computed.
//
//   classes          entity types; named classes that are equivalent, or
//                    subclasses of each other, are one type; the hierarchy is
//                    the stated SubClassOf, EquivalentClasses (named parts of
//                    intersections) and DisjointUnion, transitively reduced
//   reified classes  a class with a key (HasKey) over two or more functional,
//                    mandatory properties of its own, and no other property,
//                    is a fact type (objectified when a property points to it)
//   properties       binary fact types; a data property's values are a value
//                    type named after it; inverse properties are one fact type
//                    with a reading each way
//   domains, ranges  the stated one, the most specific of several, a union as
//                    a new supertype of its members, else the super-property's,
//                    else the least common superclass of the individuals' types,
//                    else a new entity type Thing (logged)
//   identification   a key of functional, mandatory properties gives the
//                    preferred identifier (a reference mode for one data
//                    property); without one a root type is referred to by its
//                    IRI (a reference mode "has IRI", logged)
//   axioms           mandatory roles, uniqueness, frequencies, subtype
//                    constraints, ring constraints and keys where an axiom says
//                    one exactly; other class axioms through the standard
//                    translation of description logic into first-order logic
//                    with counting, as a graphical constraint when recognise.js
//                    finds one, else a formula constraint
//   rules            C ≡ E gives C a fully derived subtype; sub-properties,
//                    property chains and transitivity make a semi-derived fact
//                    type
//   individuals      the sample population, with the types RDFS entails
//                    (superclasses, domains and ranges) added
//
// What has no reading (nominals, individual axioms, annotation properties) is
// left out and named in the import log.

import { DataFactory } from 'n3'
import { Graph, constraintOfFormula } from './owl.js'
import { sparqlFormula, tidyCounts, languageResidual } from './shapeFormulas.js'
import { formulaToRule } from '../logic/formulaToRule.js'
import { exportOwl } from '../export/owl.js'
import { readPopulationGraph } from '../export/owlData.js'
import { makePopulationEvaluator } from '../logic/derivedPopulation.js'
import { addImportNote } from '../utils/importNotes.js'
import { mkNamespace, prefixFrom } from '../utils/namespaces.js'

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
const OWL = 'http://www.w3.org/2002/07/owl#'
const XSD = 'http://www.w3.org/2001/XMLSchema#'
const SKOS = 'http://www.w3.org/2004/02/skos/core#'
const TYPE = `${RDF}type`
const LABEL = `${RDFS}label`
const SUB = `${RDFS}subClassOf`
const BUILTIN = [RDF, RDFS, OWL, XSD, SKOS, 'http://purl.org/dc/', 'http://xmlns.com/foaf/0.1/name']
const builtin = (iri) => BUILTIN.some(n => iri.startsWith(n))
const NUMERIC = new Set(['integer', 'decimal', 'double', 'float', 'int', 'long', 'short', 'byte', 'nonNegativeInteger', 'positiveInteger', 'negativeInteger', 'nonPositiveInteger', 'unsignedInt', 'unsignedLong', 'unsignedShort', 'unsignedByte'].map(x => XSD + x))
// XML Schema types FreeFBM's XML Schema profile has
const XS_PROFILE = new Set(['string', 'normalizedString', 'token', 'language', 'anyURI', 'Name', 'NCName', 'decimal', 'integer', 'long', 'int', 'short', 'byte',
  'nonNegativeInteger', 'positiveInteger', 'float', 'double', 'boolean', 'dateTime', 'dateTimeStamp', 'date', 'time', 'duration', 'dayTimeDuration',
  'yearMonthDuration', 'gYear', 'gYearMonth', 'gMonth', 'gMonthDay', 'gDay', 'base64Binary', 'hexBinary'])
const xsType = (iri) => {
  if (iri === `${RDF}langString`) return { profileId: 'xmlschema', datatypeId: 'rdf:langString', params: {} }
  const x = iri?.startsWith(XSD) ? iri.slice(XSD.length) : iri === `${RDF}PlainLiteral` || iri === `${RDFS}Literal` ? 'string' : null
  return { profileId: 'xmlschema', datatypeId: `xs:${x && XS_PROFILE.has(x) ? x : 'string'}`, params: {} }
}

class Unsupported extends Error {}

export function isPlainOntology(quads) {
  return !quads.some(q => q.predicate.value.startsWith('https://freefbm.org/ns/owl#'))
}

// words of a local name: "worksFor" → ["works", "for"], "has_name" → ["has", "name"]
const words = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_\-.]+/).filter(Boolean)
const pascal = (ws) => ws.map(w => w[0].toUpperCase() + w.slice(1)).join('')
const idPart = (s) => s.replace(/[^\w]+/g, '_')

const OWL1_DEFINING = new Set(['intersectionOf', 'unionOf', 'oneOf'].map(k => `${OWL}${k}`))
export function owl1Definitions(quads) {
  const classes = new Set(quads.filter(q => q.predicate.value === TYPE && q.object.value === `${OWL}Class` && q.subject.termType === 'NamedNode').map(q => q.subject.value))
  if (!quads.some(q => OWL1_DEFINING.has(q.predicate.value) && classes.has(q.subject.value) && q.subject.termType === 'NamedNode')) return quads
  const { blankNode, namedNode, quad } = DataFactory
  const out = []
  for (const q of quads) {
    if (!(OWL1_DEFINING.has(q.predicate.value) && q.subject.termType === 'NamedNode' && classes.has(q.subject.value))) { out.push(q); continue }
    const b = blankNode()
    out.push(quad(q.subject, namedNode(`${OWL}equivalentClass`), b), quad(b, namedNode(TYPE), namedNode(`${OWL}Class`)), quad(b, q.predicate, q.object))
  }
  return out
}

// importPlainOwl({ quads, prefixes }) → { data, log, name, plain }: plain says
// how the ontology's IRIs map to the schema, for reading individuals
// (plainDataPopulation).
export function importPlainOwl({ quads, prefixes = {}, extra = null, asConstraints = null }) {
  const log = [...(extra?.log ?? [])]
  // import notes on the elements, resolved at the end: on is { cls }, { prop } or { el }
  const pend = []
  const elNote = (on, severity, text) => pend.push({ on, severity, text })
  // the axioms that may be read as rules or as constraints (the import
  // dialog's choices): { key, kind, text, rule }
  const choices = []
  const asRule = (key, kind, text) => { const rule = !asConstraints?.has(key); choices.push({ key, kind, text, rule }); return rule }
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })
  // OWL 1 writes a class defined by an intersection, union or enumeration with
  // the expression on the class itself (wine: "Beaujolais owl:intersectionOf
  // (Wine …)"); OWL 2 tools read it as EquivalentClasses, and so does this
  quads = owl1Definitions(quads)
  const g = new Graph(quads)
  const named = (t) => t?.termType === 'NamedNode'
  const local = (iri) => { const s = iri.replace(/^.*[#/]/, ''); try { return decodeURIComponent(s) } catch { return s } }
  const ontIri = g.subjects(TYPE, `${OWL}Ontology`)[0] ?? null
  // Namespaces (utils/namespaces.js): an IRI's namespace is the IRI up to its
  // last # or /; names are unique per namespace, so foaf:name and
  // schema:name both stay "name". The default namespace is the one most of the
  // declared classes and properties are in.
  const nsKeyOf = (iri) => { const m = /^([a-z][\w+.-]*:.*[#/])[^#/]*$/i.exec(iri ?? ''); return m ? m[1] : '' }
  const declaredKeys = new Map()
  for (const q of quads) {
    if (q.predicate.value !== TYPE || q.subject.termType !== 'NamedNode') continue
    if (![`${OWL}Class`, `${RDFS}Class`, `${OWL}ObjectProperty`, `${OWL}DatatypeProperty`, `${RDFS}Datatype`].includes(q.object.value)) continue
    const k = nsKeyOf(q.subject.value)
    if (k) declaredKeys.set(k, (declaredKeys.get(k) ?? 0) + 1)
  }
  const defaultKey = [...declaredKeys].sort((a, b) => b[1] - a[1] || (a[0] === prefixes[''] ? -1 : b[0] === prefixes[''] ? 1 : 0))[0]?.[0] ?? ''
  const nsOfIri = (iri) => nsKeyOf(iri) || defaultKey
  const labels = (s) => g.objects(s, LABEL).filter(o => o.termType === 'Literal')
  const langs = quads.filter(q => q.predicate.value === LABEL && q.object.language).map(q => q.object.language)
  const lang = !langs.length || langs.includes('en') ? 'en' : langs[0]
  const labelOf = (s) => { const ls = labels(s); return (ls.find(l => l.language === lang) ?? ls.find(l => !l.language))?.value ?? null }
  const lexiconOf = (s, k = 'name') => {
    const out = {}
    for (const l of labels(s)) if (l.language && l.language !== lang && !out[l.language]) out[l.language] = { [k]: l.value }
    return Object.keys(out).length ? { lexicon: out } : {}
  }
  const docOf = (s) => {
    const out = {}
    const def = g.value(s, `${RDFS}comment`) ?? g.value(s, `${SKOS}definition`)
    const nt = g.value(s, `${SKOS}note`)
    if (def) out.definition = def
    if (nt) out.note = nt
    return out
  }
  const name = extra?.name ?? ((ontIri && (labelOf(ontIri) ?? local(ontIri.value))) || 'Ontology')
  const ids = new Set()
  const uid = (base) => { let id = idPart(base), n = 2; while (ids.has(id)) id = `${idPart(base)}_${n++}`; ids.add(id); return id }
  const left = new Map()   // what is left out → count
  const leaveOut = (what) => left.set(what, (left.get(what) ?? 0) + 1)

  // ── vocabulary ─────────────────────────────────────────────────────────────
  const objProps = new Set(), dataProps = new Set(), annProps = new Set(), datatypes = new Set()
  for (const p of g.subjects(TYPE, `${OWL}ObjectProperty`)) if (named(p) && !builtin(p.value)) objProps.add(p.value)
  for (const t of ['TransitiveProperty', 'SymmetricProperty', 'AsymmetricProperty', 'ReflexiveProperty', 'IrreflexiveProperty', 'InverseFunctionalProperty'])
    for (const p of g.subjects(TYPE, OWL + t)) if (named(p) && !builtin(p.value)) objProps.add(p.value)
  for (const p of g.subjects(TYPE, `${OWL}DatatypeProperty`)) if (named(p) && !builtin(p.value)) dataProps.add(p.value)
  for (const p of g.subjects(TYPE, `${OWL}AnnotationProperty`)) if (named(p)) annProps.add(p.value)
  for (const p of g.subjects(TYPE, `${OWL}FunctionalProperty`)) if (named(p) && !builtin(p.value) && !dataProps.has(p.value)) objProps.add(p.value)
  for (const d of g.subjects(TYPE, `${RDFS}Datatype`)) if (named(d) && !builtin(d.value)) datatypes.add(d.value)
  for (const p of dataProps) objProps.delete(p)
  const classSet = new Set()
  const addClass = (t) => { if (named(t) && !builtin(t.value) && !datatypes.has(t.value) && !objProps.has(t.value) && !dataProps.has(t.value)) classSet.add(t.value) }
  for (const t of [...g.subjects(TYPE, `${OWL}Class`), ...g.subjects(TYPE, `${RDFS}Class`)]) addClass(t)
  for (const q of quads) {
    const p = q.predicate.value
    if (p === SUB || p === `${OWL}equivalentClass` || p === `${OWL}disjointWith`) { addClass(q.subject); addClass(q.object) }
    if ((p === `${RDFS}domain`) || (p === `${RDFS}range` && objProps.has(q.subject.value))) addClass(q.object)
    if (p === TYPE && q.object.value !== `${OWL}NamedIndividual` && !builtin(q.object.value)) addClass(q.object)
    if (p === `${OWL}someValuesFrom` || p === `${OWL}allValuesFrom` || p === `${OWL}onClass`) addClass(q.object)
  }
  // properties used by individuals only
  const individualsOf = new Set()
  for (const q of quads) {
    const p = q.predicate.value
    if (p === TYPE && classSet.has(q.object.value)) individualsOf.add(q.subject.value)
  }
  for (const q of quads) {
    const p = q.predicate.value
    if (builtin(p) || annProps.has(p) || objProps.has(p) || dataProps.has(p)) continue
    if (!individualsOf.has(q.subject.value)) continue
    if (q.object.termType === 'Literal') dataProps.add(p); else objProps.add(p)
    note(`The property ${local(p)} is not declared; it is read as ${q.object.termType === 'Literal' ? 'a data' : 'an object'} property from its use.`)
    elNote({ prop: p }, 'rewritten', `The ontology does not declare the property ${local(p)}: it is read as ${q.object.termType === 'Literal' ? 'a data' : 'an object'} property from how its individuals use it.`)
  }

  // ── unions used as domains or ranges: new supertypes of their members ─────
  const unionKey = new Map()   // blank node key → synthetic class key
  const unionMembers = new Map()
  for (const q of quads) {
    if (q.predicate.value !== `${RDFS}domain` && !(q.predicate.value === `${RDFS}range` && objProps.has(q.subject.value))) continue
    const u = q.object.termType === 'BlankNode' && g.object(q.object, `${OWL}unionOf`)
    if (!u) continue
    const ms = g.list(u)
    if (!ms.every(named)) continue
    const k = `union:${ms.map(m => m.value).sort().join('|')}`
    unionKey.set(q.object.value, k)
    if (!unionMembers.has(k)) {
      unionMembers.set(k, ms.map(m => m.value))
      ms.forEach(addClass)
      classSet.add(k)
      note(`The union of ${ms.map(m => local(m.value)).join(', ')} used as a domain or range is a new entity type, their supertype.`)
      elNote({ cls: k }, 'rewritten', `Not a class of the ontology: the union of ${ms.map(m => local(m.value)).join(', ')}, used there as a domain or range, read as their supertype.`)
    }
  }

  // ── reified classes ────────────────────────────────────────────────────────
  const funcOn = (p, c) => g.has(p, TYPE, `${OWL}FunctionalProperty`) || restrictions(c).some(r => r.p === p && r.max === 1)
  const mandOn = (p, c) => restrictions(c).some(r => r.p === p && r.min >= 1)
  function restrictions(c) {
    const out = []
    const rs = g.objects(c, SUB).flatMap(e => e.termType === 'BlankNode' && g.object(e, `${OWL}intersectionOf`) ? g.list(g.object(e, `${OWL}intersectionOf`)) : [e])
    for (const r of rs) {
      if (r.termType !== 'BlankNode' || !g.has(r, TYPE, `${OWL}Restriction`)) continue
      const p = g.object(r, `${OWL}onProperty`)
      if (!named(p)) continue
      const n = (k) => { const v = g.value(r, OWL + k); return v == null ? null : Number(v) }
      const filler = g.object(r, `${OWL}onClass`) ?? g.object(r, `${OWL}onDataRange`)
      if (filler && named(filler) && filler.value !== `${OWL}Thing` && !rangeIsThing(p.value, filler.value)) continue
      const min = g.object(r, `${OWL}someValuesFrom`) && (!named(g.object(r, `${OWL}someValuesFrom`)) ? false : true) ? 1 : n('minCardinality') ?? n('minQualifiedCardinality') ?? n('cardinality') ?? n('qualifiedCardinality')
      const max = n('maxCardinality') ?? n('maxQualifiedCardinality') ?? n('cardinality') ?? n('qualifiedCardinality')
      out.push({ p: p.value, min: min ?? 0, max })
    }
    return out
  }
  function rangeIsThing(p, filler) { const r = g.value(p, `${RDFS}range`); return !r || r === filler }
  const domainsStated = (p) => g.objects(p, `${RDFS}domain`).filter(named).map(t => t.value)
  const reified = new Map()   // class IRI → [property IRIs]
  for (const q of quads) {
    if (q.predicate.value !== `${OWL}hasKey` || !named(q.subject)) continue
    const c = q.subject.value
    const ps = g.list(q.object)
    if (ps.length < 2 || !ps.every(named)) continue
    const pv = ps.map(p => p.value)
    if (!pv.every(p => domainsStated(p).includes(c) && funcOn(p, c) && mandOn(p, c))) continue
    // a class with properties of its own besides the key is an entity type
    // with a composite identifier
    const others = [...objProps, ...dataProps].filter(p => !pv.includes(p) && domainsStated(p).includes(c))
    if (others.length || g.objects(q.subject, SUB).some(named) || g.subjects(SUB, q.subject).length) continue
    reified.set(c, pv)
  }
  const keyProps = new Set([...reified.values()].flat())
  // objectified when it plays a role: a property (another reified class's
  // role property too) ends at it
  const objectifiedIris = new Set([...reified.keys()].filter(c => [...objProps].some(p => !(reified.get(c) ?? []).includes(p)
    && g.objects(p, `${RDFS}range`).some(r => r.value === c))))
  for (const c of reified.keys()) if (!objectifiedIris.has(c)) classSet.delete(c)

  // ── the class hierarchy ───────────────────────────────────────────────────
  const parent = new Map()   // union-find over classes
  const find = (c) => { while (parent.has(c) && parent.get(c) !== c) c = parent.get(c); return c }
  const merge = (a, b, why) => { const ra = find(a), rb = find(b); if (ra !== rb) { parent.set(rb, ra); note(`${local(a)} and ${local(b)} are one entity type (${why}).`); elNote({ cls: a }, 'rewritten', `The classes ${local(a)} and ${local(b)} are one entity type here (${why}).`) } }
  for (const q of quads) if (q.predicate.value === `${OWL}equivalentClass` && classSet.has(q.subject.value) && classSet.has(q.object.value)) merge(q.subject.value, q.object.value, 'equivalent classes')
  const edges = new Set()
  const edge = (a, b) => { if (classSet.has(a) && classSet.has(b) && a !== b) edges.add(`${a}\n${b}`) }
  const namedParts = (e) => e.termType === 'BlankNode' && g.object(e, `${OWL}intersectionOf`) ? g.list(g.object(e, `${OWL}intersectionOf`)).filter(named).map(t => t.value) : []
  for (const q of quads) {
    const p = q.predicate.value
    if (p === SUB && named(q.subject)) {
      if (named(q.object)) edge(q.subject.value, q.object.value)
      else for (const n of namedParts(q.object)) edge(q.subject.value, n)
    }
    if (p === `${OWL}equivalentClass` && named(q.subject) && !named(q.object)) {
      for (const n of namedParts(q.object)) edge(q.subject.value, n)
      // C ≡ A ⊔ B: the named members are subclasses of C
      const uo = q.object.termType === 'BlankNode' && g.object(q.object, `${OWL}unionOf`)
      if (uo) for (const m of g.list(uo)) if (named(m)) edge(m.value, q.subject.value)
    }
    if (p === `${OWL}disjointUnionOf` && named(q.subject)) for (const m of g.list(q.object)) if (named(m)) edge(m.value, q.subject.value)
  }
  // a union's type sits below the members' least common superclass; members
  // under different root types get a common supertype Thing below
  const THING = 'thing:'
  const listAnd = (ns) => ns.length < 2 ? ns.join('') : `${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}`
  const nameOfKey = (k) => k === THING ? 'Thing' : k.startsWith('union:') ? unionMembers.get(k).map(local).map(n => pascal(words(n))).join('Or') : (labelOf(DataFactory.namedNode(k)) ?? local(k))
  const up = (c, seen = new Set()) => { if (seen.has(c)) return seen; seen.add(c); for (const e of edges) { const [a, b] = e.split('\n'); if (a === c) up(b, seen) } return seen }
  for (const [k, ms] of unionMembers) {
    const anc = ms.map(m => up(m))
    const common = [...anc[0]].filter(a => anc.every(s => s.has(a)) && !ms.includes(a))
    const lowest = common.find(a => common.every(b => up(a).has(b)))
    for (const m of ms) edge(m, k)
    if (lowest) edge(k, lowest)
  }
  // several root types: every OWL class is below owl:Thing, but an ORM2 type
  // belongs to one hierarchy, so the roots of a class with superclasses in
  // unrelated hierarchies (a union of such classes too) get the common
  // supertype Thing
  {
    const reps0 = [...new Set([...classSet].map(find))]
    const supsOf0 = (c) => [...edges].map(e => e.split('\n')).filter(([a]) => find(a) === c).map(([, b]) => find(b)).filter(b => b !== c)
    const ancs = new Map()
    const ancOf0 = (c) => { if (ancs.has(c)) return ancs.get(c); const out = new Set([c]); ancs.set(c, out); for (const s of supsOf0(c)) for (const a of ancOf0(s)) out.add(a); return out }
    const isRoot = (c) => !supsOf0(c).length
    const joined = new Map()   // root → representative of its group
    const top = (r) => { while (joined.has(r) && joined.get(r) !== r) r = joined.get(r); return r }
    const multi = []
    for (const c of reps0) {
      const roots = [...ancOf0(c)].filter(isRoot)
      if (roots.length < 2) continue
      multi.push([c, roots])
      for (const r of roots.slice(1)) { const a = top(roots[0]), b = top(r); if (a !== b) joined.set(b, a) }
    }
    const roots = [...new Set(multi.flatMap(([, rs]) => rs))]
    if (roots.length) {
      classSet.add(THING)
      for (const r of roots) edge(r, THING)
      const list = (ks, n) => ks.slice(0, n).map(nameOfKey).join(', ') + (ks.length > n ? ` and ${ks.length - n} more` : '')
      const shown = multi.slice(0, 3).map(([c, rs]) => `${nameOfKey(c)} is below ${list(rs, 3)}`).join('; ')
      note(`${roots.length} root types get the common supertype Thing (${list(roots, 6)}), since ${multi.length === 1 ? 'a class is' : `${multi.length} classes are`} below several of them: ${shown}${multi.length > 3 ? '; …' : ''}.`)
      elNote({ cls: THING }, 'changed', `Not a class of the ontology: the common supertype of ${list(roots, 10)}, which have subclasses in common (OWL puts every class below owl:Thing).`)
    }
  }
  // cycles: one type
  const supsRaw = (c) => [...edges].map(e => e.split('\n')).filter(([a]) => find(a) === c).map(([, b]) => find(b)).filter(b => b !== c)
  {
    let changed = true
    while (changed) {
      changed = false
      const reps = [...new Set([...classSet].map(find))]
      for (const c of reps) {
        const reach = new Map(), stack = [[c, [c]]]
        while (stack.length) {
          const [x, path] = stack.pop()
          for (const y of supsRaw(x)) {
            if (y === c) { for (const z of path) if (z !== c) merge(c, z, 'subclasses of each other'); changed = true; break }
            if (!reach.has(y)) { reach.set(y, true); stack.push([y, [...path, y]]) }
          }
          if (changed) break
        }
        if (changed) break
      }
    }
  }
  const reps = [...new Set([...classSet].map(find))]
  const supsOf = new Map(reps.map(c => [c, [...new Set(supsRaw(c))]]))
  const ancestors = new Map()
  const ancOf = (c) => {
    if (ancestors.has(c)) return ancestors.get(c)
    ancestors.set(c, new Set())
    const out = new Set([c])
    for (const s of supsOf.get(c) ?? []) for (const a of ancOf(s)) out.add(a)
    ancestors.set(c, out)
    return out
  }
  reps.forEach(ancOf)
  const below = (a, b) => ancOf(a).has(b)
  // transitive reduction
  for (const c of reps) {
    const ss = supsOf.get(c)
    supsOf.set(c, ss.filter(s => !ss.some(t => t !== s && below(t, s))))
  }

  // ── Thing, when something has no domain or range ─────────────────────────
  // OWL puts every class below owl:Thing, and a property whose domain or range
  // is Thing may relate an instance of any class, so every root type goes
  // below Thing (a type has one root, and the fact type's role must be
  // playable by all of them)
  let thingAll = false
  const thingNeeded = () => {
    if (thingAll) return THING
    thingAll = true
    const had = supsOf.has(THING)
    if (!had) { reps.push(THING); supsOf.set(THING, []) }
    const roots = reps.filter(c => c !== THING && !(supsOf.get(c) ?? []).length)
    for (const c of roots) supsOf.set(c, [THING])
    ancestors.clear()
    reps.forEach(ancOf)
    if (!had) elNote({ cls: THING }, 'changed', `Not a class of the ontology: the type of what properties without a domain or range relate, and the supertype of every root type (OWL puts every class below owl:Thing).`)
    else if (roots.length) elNote({ cls: THING }, 'changed', `Also the supertype of every other root type, since a property without a domain or range relates instances of any class.`)
    if (roots.length) note(`${roots.length} root type${roots.length === 1 ? '' : 's'} put below Thing, which a property without a domain or range needs: ${roots.slice(0, 6).map(nameOfKey).join(', ')}${roots.length > 6 ? ` and ${roots.length - 6} more` : ''}.`)
    return THING
  }
  const individualTypes = (node) => [...new Set(g.objects(node, TYPE).filter(t => classSet.has(t.value)).map(t => find(t.value)))]
  const leastCommon = (types) => {
    if (!types.length) return null
    let common = [...ancOf(types[0])]
    for (const t of types.slice(1)) common = common.filter(a => ancOf(t).has(a))
    return common.find(a => common.every(b => below(a, b))) ?? null
  }

  // ── properties: inverses and equivalents are one fact type ────────────────
  const propRep = new Map()   // IRI → { rep, rev }
  for (const p of [...objProps, ...dataProps]) propRep.set(p, { rep: p, rev: false })
  const repOf = (p) => { let r = propRep.get(p), rev = false, guard = 0; while (r && r.rep !== p && guard++ < 50) { rev = rev !== r.rev; p = r.rep; r = propRep.get(p) } return { rep: p, rev } }
  for (const q of quads) {
    const pr = q.predicate.value
    if ((pr !== `${OWL}inverseOf` && pr !== `${OWL}equivalentProperty`) || !named(q.subject) || !named(q.object)) continue
    // the property named as the inverse (or equivalent) keeps the fact type
    const a = repOf(q.object.value), b = repOf(q.subject.value)
    if (!propRep.has(a.rep) || !propRep.has(b.rep) || a.rep === b.rep) continue
    propRep.set(b.rep, { rep: a.rep, rev: (pr === `${OWL}inverseOf`) !== (a.rev !== b.rev) })
    if (pr === `${OWL}equivalentProperty`) { note(`The equivalent properties ${local(q.subject.value)} and ${local(q.object.value)} are one fact type.`); elNote({ prop: q.object.value }, 'rewritten', `The equivalent properties ${local(q.subject.value)} and ${local(q.object.value)} are this one fact type.`) }
  }
  const members = (rep) => [...propRep.keys()].filter(p => repOf(p).rep === rep).map(p => ({ p, rev: repOf(p).rev }))
  const repProps = [...propRep.keys()].filter(p => repOf(p).rep === p && !keyProps.has(p))
  const supersOfProp = (p) => g.objects(p, `${RDFS}subPropertyOf`).filter(named).map(t => t.value)

  // the type at one end (0 subject, 1 object) of a property: stated, else
  // the super-property's, else the individuals', else Thing
  // endOf runs again for a super-property's ends (once per sub-property), so
  // each (property, end, expression) is kept once
  const complexEnds = []   // [prop, end, class expression] the formula pass checks
  const complexSeen = new Set()
  function endOf(rep, end, seen = new Set()) {
    const stated = []
    for (const { p, rev } of members(rep)) {
      const pred = (end === 0) !== rev ? `${RDFS}domain` : `${RDFS}range`
      for (const t of g.objects(p, pred)) {
        if (named(t) && classSet.has(t.value)) stated.push(find(t.value))
        else if (t.termType === 'BlankNode' && unionKey.has(t.value)) stated.push(find(unionKey.get(t.value)))
        else if (t.termType === 'BlankNode') {
          const k = `${rep} ${end} ${t.value}`
          if (!complexSeen.has(k)) { complexSeen.add(k); complexEnds.push([rep, end, t]) }
        }
      }
    }
    if (stated.length) {
      const most = [...new Set(stated)].find(a => stated.every(b => below(a, b)))
      if (!most) {
        warn(`${local(rep)} has unrelated ${end === 0 ? 'domains' : 'ranges'} ${[...new Set(stated)].map(nameOfKey).join(', ')}; the first is used.`)
        elNote({ prop: rep }, 'changed', `${local(rep)} has unrelated ${end === 0 ? 'domains' : 'ranges'} (${[...new Set(stated)].map(nameOfKey).join(', ')}), which OWL reads as their intersection; only ${nameOfKey(stated[0])} is used.`)
      }
      return most ?? stated[0]
    }
    if (!seen.has(rep)) {
      seen.add(rep)
      for (const { p, rev } of members(rep)) for (const s of supersOfProp(p)) {
        const r = repOf(s)
        if (!propRep.has(r.rep)) continue
        const t = endOf(r.rep, (end === 1) !== (rev !== r.rev) ? 1 : 0, seen)
        if (t && t !== THING) return t
      }
    }
    const nodes = []
    for (const { p, rev } of members(rep)) for (const q of quads) if (q.predicate.value === p) nodes.push((end === 0) !== rev ? q.subject : q.object)
    const types = nodes.filter(n => n.termType !== 'Literal').map(individualTypes).filter(ts => ts.length).map(ts => ts.find(a => ts.every(b => below(a, b))) ?? ts[0])
    const lc = leastCommon(types)
    if (lc) { note(`${local(rep)} has no ${end === 0 ? 'domain' : 'range'}: ${nameOfKey(lc)}, the most specific type of its individuals, is used.`); elNote({ prop: rep }, 'changed', `The ontology gives ${local(rep)} no ${end === 0 ? 'domain' : 'range'}: ${nameOfKey(lc)}, the most specific type its individuals share, is used.`); return lc }
    note(`${local(rep)} has no ${end === 0 ? 'domain' : 'range'}: the entity type Thing is used.`)
    elNote({ prop: rep }, 'changed', `The ontology gives ${local(rep)} no ${end === 0 ? 'domain' : 'range'}: the entity type Thing is used.`)
    return thingNeeded()
  }

  // ── object types ───────────────────────────────────────────────────────────
  const objectTypes = [], facts = [], subtypes = [], constraints = []
  const typeOfKey = new Map()   // class key → type id (entity type or objectified fact type)
  const usedNames = new Map()   // namespace → names
  const freshName = (n, key = defaultKey) => {
    if (!usedNames.has(key)) usedNames.set(key, new Set())
    const used = usedNames.get(key)
    let x = n, i = 2
    while (used.has(x)) x = `${n}${i++}`
    used.add(x)
    return x
  }
  const ends = new Map(repProps.map(p => [p, [endOf(p, 0), dataProps.has(p) ? null : endOf(p, 1)]]))
  for (const [p, [d, r]] of ends) {
    // the ends' types may be Thing, which reps now holds
    if (d === THING || r === THING) thingNeeded()
  }
  for (const c of reps) {
    if (objectifiedIris.has(c)) continue
    const node = c.startsWith('union:') || c === THING ? null : DataFactory.namedNode(c)
    const key = node ? nsOfIri(c) : defaultKey
    const ot = { id: uid(`ot_${nameOfKey(c)}`), kind: 'entity', name: freshName(nameOfKey(c), key), _ns: key, ...(node ? { ...lexiconOf(node), ...docOf(node) } : {}), ...(c === THING ? { spreadOccurrences: true } : {}) }
    objectTypes.push(ot)
    typeOfKey.set(c, ot.id)
  }
  const otById = new Map(objectTypes.map(o => [o.id, o]))
  for (const c of reps) for (const s of supsOf.get(c) ?? []) {
    if (!typeOfKey.has(c) || !typeOfKey.has(s)) continue
    subtypes.push({ id: uid(`st_${typeOfKey.get(c)}_${typeOfKey.get(s)}`), kind: 'subtype', subId: typeOfKey.get(c), superId: typeOfKey.get(s), inheritsPreferredIdentifier: true })
  }

  // value types: a named datatype is one; a data property's values another,
  // named after the property ("hasName" → Name; the domain's name in front
  // when two properties would give one name)
  const vtOfDatatype = new Map()
  const valueRange = (r) => {
    const one = g.object(r, `${OWL}oneOf`)
    if (one) return g.list(one).map(l => ({ type: 'single', value: l.value }))
    const facets = g.object(r, `${OWL}withRestrictions`)
    if (!facets) return null
    const out = { type: 'range', lower: '', upper: '' }
    for (const f of g.list(facets)) for (const [fp, side, open] of [['minInclusive', 'lower', false], ['minExclusive', 'lower', true], ['maxInclusive', 'upper', false], ['maxExclusive', 'upper', true]]) {
      const v = g.value(f, XSD + fp)
      if (v != null) { out[side] = v; if (open) out[side === 'lower' ? 'lowerOpen' : 'upperOpen'] = true }
    }
    if (!out.lower && !out.upper) return null
    if (!out.upper) { delete out.upper; delete out.upperOpen; out.type = 'lower' }
    else if (!out.lower) { delete out.lower; delete out.lowerOpen; out.type = 'upper' }
    return [out]
  }
  const baseOf = (r) => named(r) ? r.value : g.value(r, `${OWL}onDatatype`) ?? (g.object(r, `${OWL}oneOf`) ? g.list(g.object(r, `${OWL}oneOf`))[0]?.datatype?.value : null)
  for (const d of datatypes) {
    const node = DataFactory.namedNode(d)
    const eq = g.object(node, `${OWL}equivalentClass`)
    const vt = { id: uid(`vt_${local(d)}`), kind: 'value', name: freshName(labelOf(node) ?? local(d), nsOfIri(d)), _ns: nsOfIri(d), datatypeAssignment: xsType(eq ? baseOf(eq) : null), ...lexiconOf(node), ...docOf(node) }
    const range = eq && eq.termType === 'BlankNode' ? valueRange(eq) : null
    if (range) vt.valueRange = range
    objectTypes.push(vt)
    vtOfDatatype.set(d, vt.id)
  }
  const verbOf = (p) => { const w = words(local(p)); return /^(has|is|get)$/i.test(w[0] ?? '') && w.length > 1 ? { verb: w[0].toLowerCase(), rest: w.slice(1) } : { verb: null, rest: w } }
  const vtBase = new Map(repProps.filter(p => dataProps.has(p)).map(p => [p, pascal(verbOf(p).rest)]))
  const clash = (n, key) => [...vtBase].filter(([q, x]) => x === n && nsOfIri(q) === key).length > 1 || !!usedNames.get(key)?.has(n)
  const vtOfProp = new Map()
  for (const p of repProps.filter(x => dataProps.has(x))) {
    const ranges = members(p).flatMap(({ p: m }) => g.objects(m, `${RDFS}range`))
    const named0 = ranges.find(r => named(r) && vtOfDatatype.has(r.value))
    if (named0) { vtOfProp.set(p, vtOfDatatype.get(named0.value)); continue }
    let base = vtBase.get(p) || 'Value'
    if (clash(base, nsOfIri(p))) base = nameOfKey(ends.get(p)[0]).replace(/\s+/g, '') + base
    const r = ranges[0]
    let dt = r ? baseOf(r) : null
    if (!dt) dt = quads.find(q => q.predicate.value === p && q.object.termType === 'Literal')?.object.datatype?.value ?? null
    const vt = { id: uid(`vt_${base}`), kind: 'value', name: freshName(base, nsOfIri(p)), _ns: nsOfIri(p), datatypeAssignment: xsType(dt) }
    const range = r && r.termType === 'BlankNode' ? valueRange(r) : null
    if (range) vt.valueRange = range
    objectTypes.push(vt)
    otById.set(vt.id, vt)
    vtOfProp.set(p, vt.id)
  }
  for (const o of objectTypes) otById.set(o.id, o)

  // ── fact types ─────────────────────────────────────────────────────────────
  const newFact = (id, players) => ({ id, kind: 'fact', arity: players.length, roles: players.map((t, i) => ({ id: `${id}_r${i + 1}`, objectTypeId: t, roleName: '', mandatory: false })),
    readingParts: null, alternativeReadings: [], uniqueness: [], preferredUniqueness: [], internalFrequency: [] })
  // a reading from the label, else the local name's words; a data property's
  // verb alone ("hasName" → "has", its value type being Name)
  // a label or local name that names the players too ("coordinates Course",
  // "Person has Name") loses them
  const squash = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '')
  const withoutPlayers = (text, first, second) => {
    let ws = text.split(/\s+/).filter(Boolean)
    for (let k = ws.length - 1; k >= 1 && second; k--) if (squash(ws.slice(k).join('')) === squash(second)) { ws = ws.slice(0, k); break }
    for (let k = 1; k < ws.length && first; k++) if (squash(ws.slice(0, k).join('')) === squash(first)) { ws = ws.slice(k); break }
    return ws.join(' ')
  }
  const VERBISH = /^(has|have|is|are|was|were|can|may|must|does|do)$/
  const readingText = (p, data) => {
    const l = labelOf(DataFactory.namedNode(p))
    if (l) return l
    const { verb } = verbOf(p)
    if (data) return verb ?? 'has'
    const ws = words(local(p)).map(w => /^[A-Z0-9]+$/.test(w) && w.length > 1 ? w : w.toLowerCase())
    if (ws.length === 1) return /s$/.test(ws[0]) ? ws[0] : `has ${ws[0]}`
    // worksFor, teachesIn: a verb first; headedBy: a participle; colleagueOf: a noun
    if (VERBISH.test(ws[0]) || /s$/.test(ws[0])) return ws.join(' ')
    if (/(ed|en)$/.test(ws[0]) || ws.length === 2 && /^(by|of|in|to|for|from|with|at|on)$/.test(ws[1]) && /ed$/.test(ws[0])) return `is ${ws.join(' ')}`
    return `is ${ws.join(' ')}`
  }
  const factOfProp = new Map()   // rep IRI → fact type
  for (const p of repProps) {
    const [d, r] = ends.get(p)
    const f = newFact(uid(`f_${local(p)}`), [typeOfKey.get(d), dataProps.has(p) ? vtOfProp.get(p) : typeOfKey.get(r)])
    f._ns = nsOfIri(p)
    const n0 = nameOfKey(d), n1 = dataProps.has(p) ? otById.get(vtOfProp.get(p))?.name : nameOfKey(r)
    f.readingParts = ['', withoutPlayers(readingText(p, dataProps.has(p)), n0, n1) || 'has', '']
    for (const { p: m, rev } of members(p)) if (m !== p) f.alternativeReadings.push({ roleOrder: rev ? [1, 0] : [0, 1], parts: ['', withoutPlayers(readingText(m, false), rev ? n1 : n0, rev ? n0 : n1) || 'has', ''] })
    const lx = lexiconOf(DataFactory.namedNode(p), 'reading')
    if (lx.lexicon) for (const [l, x] of Object.entries(lx.lexicon)) (f.lexicon ??= {})[l] = { readings: [{ roleOrder: [0, 1], parts: ['', x.reading, ''] }] }
    Object.assign(f, docOf(DataFactory.namedNode(p)))
    facts.push(f)
    factOfProp.set(p, f)
  }
  // two properties with one reading between the same players: the later one
  // reads its local name
  {
    const seen = new Set()
    for (const p of repProps) {
      const f = factOfProp.get(p)
      const k = () => `${f.roles.map(r => r.objectTypeId).join(',')}|${f.readingParts.join(' ')}`
      if (seen.has(k())) {
        f.readingParts = ['', words(local(p)).map(w => w.toLowerCase()).join(' '), '']
        if (seen.has(k())) f.readingParts = ['', `${f.readingParts[1]} (${local(p)})`, '']
        note(`Two properties read "${f.readingParts[1]}"; ${local(p)} reads its own name.`)
      }
      seen.add(k())
    }
  }
  const reifiedFacts = new Map()   // class IRI → fact type
  for (const [c, ps] of reified) {
    const node = DataFactory.namedNode(c)
    const players = ps.map(p => dataProps.has(p) ? (() => {
      const vt = { id: uid(`vt_${pascal(verbOf(p).rest)}`), kind: 'value', name: freshName(pascal(verbOf(p).rest), nsOfIri(p)), _ns: nsOfIri(p), datatypeAssignment: xsType(g.value(p, `${RDFS}range`)) }
      objectTypes.push(vt); otById.set(vt.id, vt); return vt.id
    })() : typeOfKey.get(find(g.value(p, `${RDFS}range`) ?? '')) ?? typeOfKey.get(thingNeeded()) ?? null)
    const f = newFact(uid(`f_${local(c)}`), players)
    f._ns = nsOfIri(c)
    // a generic reading: "Student has enrolment with Course and …"
    f.readingParts = ['', ...ps.slice(1).map((p, i) => i === 0 ? `has ${words(local(c)).join(' ').toLowerCase()} with` : 'and'), '']
    ps.forEach((p, i) => { const l = labelOf(DataFactory.namedNode(p)); f.roles[i].roleName = l ?? local(p) })
    f.uniqueness.push({ id: `${f.id}_uc${players.map((_, i) => i + 1).join('')}`, roles: players.map((_, i) => i) })
    if (objectifiedIris.has(c)) {
      f.objectified = true; f.objectifiedKind = 'entity'; f.objectifiedName = freshName(labelOf(node) ?? local(c), nsOfIri(c))
      typeOfKey.set(c, f.id)
    }
    Object.assign(f, docOf(node))
    facts.push(f)
    reifiedFacts.set(c, f)
    note(`${local(c)} has a key over ${ps.length} functional, mandatory properties of its own: it is read as a fact type of ${ps.length} roles${f.objectified ? ', objectified' : ''}.`)
    elNote({ el: f }, 'rewritten', `The class ${local(c)} has a key over ${ps.length} functional, mandatory properties of its own (${ps.map(local).join(', ')}) and no others: it is read as a fact type of ${ps.length} roles${f.objectified ? ', objectified' : ''}.`)
  }
  // players of roles whose type became known only now (an objectified class as a range)
  for (const p of repProps) { const f = factOfProp.get(p); const [d, r] = ends.get(p); f.roles[0].objectTypeId ??= typeOfKey.get(d); if (!dataProps.has(p)) f.roles[1].objectTypeId ??= typeOfKey.get(r) }
  // individuals exist whatever roles they play: no implicit participation
  for (const o of objectTypes) if (o.kind === 'entity') o.isIndependent = true
  for (const f of facts) if (f.objectified) f.isIndependent = true
  const typeById = new Map([...objectTypes.map(o => [o.id, o]), ...facts.filter(f => f.objectified).map(f => [f.id, f])])

  // the fact type and roles of a property expression (named, or its inverse)
  const roleOfExpr = (e) => {
    let p = e, inv = false
    if (e?.termType === 'BlankNode' && g.object(e, `${OWL}inverseOf`)) { p = g.object(e, `${OWL}inverseOf`); inv = true }
    if (!named(p)) return null
    for (const [c, ps] of reified) {
      const i = ps.indexOf(p.value)
      if (i >= 0) {
        const f = reifiedFacts.get(c)
        return { reifiedFact: f, i, inv }
      }
    }
    const { rep, rev } = repOf(p.value)
    const f = factOfProp.get(rep)
    if (!f) return null
    const x = (rev !== inv) ? 1 : 0
    return { f, x, y: 1 - x, data: dataProps.has(rep) }
  }

  // ── formulas of class expressions ─────────────────────────────────────────
  // φ_E(x), with variables as { typeId } objects (formula.js syntax)
  const and = (xs) => { xs = xs.filter(x => x.t !== 'true'); return xs.length === 0 ? { t: 'true' } : xs.length === 1 ? xs[0] : { t: 'and', args: xs } }
  const constOf = (l) => ({ t: 'const', text: l.value, quoted: !(NUMERIC.has(l.datatype?.value) || l.datatype?.value === `${XSD}boolean`) })
  const typeAtom = (iri, x) => {
    if (iri === `${OWL}Thing`) return { t: 'true' }
    if (iri === `${OWL}Nothing`) return { t: 'not', arg: { t: 'true' } }
    const t = typeOfKey.get(find(iri))
    if (!t) throw new Unsupported(`the class ${local(iri)}`)
    return t === x.typeId ? { t: 'true' } : { t: 'type', typeId: t, arg: x }
  }
  function dataCond(r, y) {
    if (!r || named(r)) return { t: 'true' }
    const one = g.object(r, `${OWL}oneOf`)
    if (one) { const vs = g.list(one).map(l => ({ t: 'vcmp', op: '≈', left: y, right: constOf(l) })); return vs.length === 1 ? vs[0] : { t: 'or', args: vs } }
    const facets = g.object(r, `${OWL}withRestrictions`)
    if (!facets) throw new Unsupported('a data range')
    const cs = []
    for (const f of g.list(facets)) for (const [fp, op] of [['minInclusive', '≥'], ['minExclusive', '>'], ['maxInclusive', '≤'], ['maxExclusive', '<']]) {
      const v = g.object(f, XSD + fp)
      if (v) cs.push({ t: 'vcmp', op, left: y, right: constOf(v) })
    }
    return and(cs)
  }
  // Nominals: an individual a in a class expression is named in formulas by
  // its reference value, x is a ⇔ ∃v (x has v ∧ v ≈ 'a'): its IRI for a type
  // referred to by IRI, else the value of its type's one-property key. Until
  // the reference schemes are known (keys and identification, below) a
  // nominal is the placeholder { t: 'nominal', arg, ind }, and formulas with
  // one wait (addFormula, deferred).
  const nominal = (x, ind) => ({ t: 'nominal', arg: x, ind })
  const hasNominal = (n) => !!n && typeof n === 'object' && (n.t === 'nominal' || ['arg', 'left', 'right', 'body'].some(k => n[k]?.t && hasNominal(n[k])) || (Array.isArray(n.args) && n.args.some(a => a?.t && hasNominal(a))))
  let refsReady = false
  const deferred = []
  // the type whose reference scheme identifies t's instances
  const rootTypeOf = (t) => { for (let i = 0; i < 1000; i++) { const st = subtypes.find(x => x.subId === t); if (!st || st.inheritsPreferredIdentifier === false) return t; t = st.superId } return t }
  // the reference scheme of a root type: { f, e, v (role indexes), prop, iri }
  function refSchemeOf(root) {
    const ir = iriRef.find(([t]) => t === root)
    if (ir) return { f: facts.find(x => x.id === ir[1]), e: 0, v: 1, iri: true }
    for (const f of facts) {
      if (f.roles.length !== 2 || !f.preferredUniqueness?.some(pu => pu.length === 1)) continue
      const v = f.preferredUniqueness.find(pu => pu.length === 1)[0], e = 1 - v
      if (f.roles[e].objectTypeId !== root) continue
      const prop = [...factOfProp].find(([, ft]) => ft === f)?.[0]
      return prop && dataProps.has(prop) ? { f, e, v, prop } : null
    }
    return null
  }
  function nominalAtom(x, ind) {
    if (!named(ind)) throw new Unsupported('an anonymous individual in a class expression')
    const sch = refSchemeOf(rootTypeOf(x.typeId))
    if (!sch) throw new Unsupported(`the individual ${local(ind.value)}, whose type has no reference mode,`)
    let c
    if (sch.iri) c = { t: 'const', text: ind.value, quoted: true }
    else {
      const l = g.objects(ind, sch.prop).find(o => o.termType === 'Literal')
      if (!l) throw new Unsupported(`the individual ${local(ind.value)}, which has no ${local(sch.prop)},`)
      c = constOf(l)
    }
    const v = { typeId: sch.f.roles[sch.v].objectTypeId }
    const args = []; args[sch.e] = x; args[sch.v] = v
    return { t: 'exists', vars: [v], body: { t: 'and', args: [{ t: 'fact', factId: sch.f.id, args }, { t: 'vcmp', op: '≈', left: v, right: c }] } }
  }
  function resolveNominals(n) {
    if (!n || typeof n !== 'object' || !n.t) return n
    if (n.t === 'nominal') return nominalAtom(n.arg, n.ind)
    const out = { ...n }
    for (const k of ['arg', 'left', 'right', 'body']) if (n[k]?.t) out[k] = resolveNominals(n[k])
    if (Array.isArray(n.args) && n.args.some(a => a?.t)) out.args = n.args.map(resolveNominals)
    return out
  }
  // ∀x (x is a1 ∨ … ∨ x is an) about a root type referred to by IRI: a value
  // range on its IRI value type (which only its reference mode uses)
  function nominalValueRange(formula, deontic, on) {
    if (formula.t !== 'forall' || formula.vars.length !== 1) return false
    const x = formula.vars[0]
    const ms = formula.body.t === 'nominal' ? [formula.body] : formula.body.t === 'or' ? formula.body.args : null
    if (!ms?.length || !ms.every(m => m.t === 'nominal' && m.arg === x && named(m.ind))) return false
    if (rootTypeOf(x.typeId) !== x.typeId) return false
    const sch = refSchemeOf(x.typeId)
    if (!sch?.iri) return false
    const vt = objectTypes.find(o => o.id === sch.f.roles[sch.v].objectTypeId)
    if (!vt || vt.valueRange) return false
    vt.valueRange = [...new Set(ms.map(m => m.ind.value))].map(value => ({ type: 'single', value }))
    if (deontic) vt.valueRangeDeontic = true
    const ot = otById.get(x.typeId)
    if (on) elNote(on, 'rewritten', `Its instances are the individuals ${ms.map(m => local(m.ind.value)).join(', ')} in the ontology (an enumeration, a nominal): read as a value range on the IRIs that refer to them.`)
    note(`${ot?.name ?? x.typeId} is an enumeration of individuals: read as a value range on ${vt.name}.`)
    return true
  }
  // the atom of property expression e between x and a new variable y
  function stepOf(e, x) {
    const rr = roleOfExpr(e)
    if (!rr) throw new Unsupported(`the property ${named(e) ? local(e.value) : 'expression'}`)
    if (rr.reifiedFact) {
      // a reified fact's role property: x is the fact, y its player (or the reverse)
      const f = rr.reifiedFact
      if (!f.objectified) {
        // the player's side of a fact type that is not objectified: its other roles under ∃
        if (!rr.inv) throw new Unsupported('a role property of a fact type that is not objectified')
        const vs = f.roles.map((r, k) => k === rr.i ? x : { typeId: r.objectTypeId })
        return { y: null, vars: vs.filter(v => v !== x), atom: { t: 'fact', factId: f.id, args: vs } }
      }
      const y = { typeId: rr.inv ? f.id : f.roles[rr.i].objectTypeId }
      const link = { t: 'fact', factId: `${f.id}_il_${rr.i}`, args: rr.inv ? [x, y] : [y, x] }
      return { y, atom: link }
    }
    const y = { typeId: rr.f.roles[rr.y].objectTypeId }
    const args = []; args[rr.x] = x; args[rr.y] = y
    return { y, atom: { t: 'fact', factId: rr.f.id, args }, data: rr.data }
  }
  function phi(e, x) {
    if (named(e)) {
      if (datatypes.has(e.value) || e.value.startsWith(XSD)) return { t: 'true' }
      return typeAtom(e.value, x)
    }
    const io = g.object(e, `${OWL}intersectionOf`), uo = g.object(e, `${OWL}unionOf`), co = g.object(e, `${OWL}complementOf`)
    if (io) return and(g.list(io).map(m => phi(m, x)))
    if (uo) return { t: 'or', args: g.list(uo).map(m => phi(m, x)) }
    if (co) return { t: 'not', arg: phi(co, x) }
    const one = g.object(e, `${OWL}oneOf`)
    if (one) {
      // an enumeration of individuals: x is one of them (each named through
      // its reference value, resolveNominals)
      const ms = g.list(one)
      if (!ms.length) return { t: 'not', arg: { t: 'true' } }
      if (ms.some(m => m.termType === 'Literal')) throw new Unsupported('an enumeration of literals as a class')
      return ms.length === 1 ? nominal(x, ms[0]) : { t: 'or', args: ms.map(m => nominal(x, m)) }
    }
    if (!g.has(e, TYPE, `${OWL}Restriction`)) throw new Unsupported('a class expression')
    const pe = g.object(e, `${OWL}onProperty`)
    if (!pe) throw new Unsupported('a restriction on several properties')
    const filler = (y, data, c) => !c ? { t: 'true' } : data || datatypes.has(c.value) || c.value?.startsWith?.(XSD) || (c.termType === 'BlankNode' && (g.object(c, `${OWL}withRestrictions`) || (g.object(c, `${OWL}oneOf`) && g.list(g.object(c, `${OWL}oneOf`))[0]?.termType === 'Literal'))) ? dataCond(c, y) : phi(c, y)
    const svf = g.object(e, `${OWL}someValuesFrom`), avf = g.object(e, `${OWL}allValuesFrom`), hv = g.object(e, `${OWL}hasValue`), self = g.value(e, `${OWL}hasSelf`)
    if (self === 'true') { const s = stepOf(pe, x); return { ...s.atom, args: s.atom.args.map(a => a === s.y ? x : a) } }
    if (hv) {
      const s = stepOf(pe, x)
      if (hv.termType !== 'Literal') {
        // a value restriction to an individual: ∃y (x R y ∧ y is that individual)
        if (s.vars) throw new Unsupported('a value restriction to an individual on a role of a fact type that is not objectified')
        return { t: 'exists', vars: [s.y], body: and([s.atom, nominal(s.y, hv)]) }
      }
      return { t: 'exists', vars: [s.y], body: and([s.atom, { t: 'vcmp', op: '≈', left: s.y, right: constOf(hv) }]) }
    }
    const plainStep = (s, c) => { if (s.vars && c && !(named(c) && (c.value === `${OWL}Thing` || reifiedFacts.get(c.value)?.id === s.atom.factId))) throw new Unsupported('a qualified restriction on a role of a fact type that is not objectified'); return s }
    if (svf) { const s = plainStep(stepOf(pe, x), svf); if (s.vars) return { t: 'exists', vars: s.vars, body: s.atom }; return { t: 'exists', vars: [s.y], body: and([s.atom, filler(s.y, s.data, svf)]) } }
    if (avf) { const s = stepOf(pe, x); const f = filler(s.y, s.data, avf); return f.t === 'true' ? { t: 'true' } : { t: 'forall', vars: [s.y], body: { t: 'implies', left: s.atom, right: f } } }
    for (const [k, op] of [['minCardinality', '≥'], ['minQualifiedCardinality', '≥'], ['maxCardinality', '≤'], ['maxQualifiedCardinality', '≤'], ['cardinality', '='], ['qualifiedCardinality', '=']]) {
      const n = g.value(e, OWL + k)
      if (n == null) continue
      const s = stepOf(pe, x)
      if (s.vars) {
        if (op === '≥' && Number(n) === 1 && !g.object(e, `${OWL}onClass`)) return { t: 'exists', vars: s.vars, body: s.atom }
        throw new Unsupported('a cardinality restriction on a role of a fact type that is not objectified')
      }
      const body = and([s.atom, filler(s.y, s.data, g.object(e, `${OWL}onClass`) ?? g.object(e, `${OWL}onDataRange`))])
      const num = Number(n)
      if (op === '≥' && num <= 0) return { t: 'true' }
      if (op === '≥' && num === 1) return { t: 'exists', vars: [s.y], body }
      if (op === '≤' && num === 0) return { t: 'not', arg: { t: 'exists', vars: [s.y], body } }
      return { t: 'count', op, n: num, vars: [s.y], body }
    }
    throw new Unsupported('a restriction')
  }
  // the type a class expression's instances belong to (for a GCI)
  function typeOfExpr(e) {
    if (named(e)) return typeOfKey.get(find(e.value)) ?? null
    const io = g.object(e, `${OWL}intersectionOf`) ?? g.object(e, `${OWL}unionOf`)
    if (io) { for (const m of g.list(io)) { const t = typeOfExpr(m); if (t) return t } return null }
    const co = g.object(e, `${OWL}complementOf`)
    if (co) return null
    const pe = g.object(e, `${OWL}onProperty`)
    const rr = pe && roleOfExpr(pe)
    if (!rr) return null
    if (rr.reifiedFact) return rr.inv ? rr.reifiedFact.roles[rr.i].objectTypeId : rr.reifiedFact.id
    return rr.f.roles[rr.x].objectTypeId
  }

  // ── reading class axioms as constraints ───────────────────────────────────
  let nCon = 0, nDupCon = 0
  const playerOf = (factId, i) => facts.find(f => f.id === factId)?.roles[i]?.objectTypeId
  // the same constraint said twice (a property and its inverse each stating
  // the same domain or range, a repeated axiom) is kept once
  const conKeys = new Set()
  const addFormula = (formula, what, deontic = false, on = null) => {
    if (hasNominal(formula)) {
      if (!refsReady) { deferred.push(() => addFormula(formula, what, deontic, on)); return }
      try {
        if (nominalValueRange(formula, deontic, on)) return
        formula = resolveNominals(formula)
      } catch (err) {
        if (!(err instanceof Unsupported)) throw err
        leaveOut(err.message)
        if (on) elNote(on, 'changed', `${what} is left out: ${err.message} has no reading in FBM.`)
        return
      }
    }
    try {
      const c = constraintOfFormula(formula, { typeById, subtypes, playerOf })
      const key = JSON.stringify([c, !!deontic])
      if (conKeys.has(key)) { nDupCon++; return }
      conKeys.add(key)
      constraints.push({ id: uid(`c_${++nCon}`), kind: 'constraint', ...c, ...(deontic ? { deontic: true } : {}) })
    } catch (err) { warn(`${what} could not be read as a constraint (${err.message}); it is left out.`) }
  }
  // ∀x:C φ about one role of a fact type that C plays: mandatory, uniqueness,
  // frequency; else a constraint from the formula
  const atomOf = (n) => { while (n?.t === 'exists') n = n.body; return n?.t === 'fact' ? n : null }
  function classAxiom(x, body, what, deontic = false, on = null) {
    const parts = body.t === 'and' ? body.args : [body]
    for (const part of parts) {
      if (part.t === 'true') continue
      // a role of any arity, its other roles under ∃: mandatory
      if (part.t === 'exists' && part.body.t === 'fact' && part.body.args.filter(a => a === x).length === 1
        && part.body.args.every(a => a === x || part.vars.includes(a)) && part.vars.length === part.body.args.length - 1) {
        const f = facts.find(ft => ft.id === part.body.factId), i = part.body.args.indexOf(x)
        if (f && f.roles[i].objectTypeId === x.typeId) { mand(f.roles[i]); continue }
      }
      if (part.t === 'exists' && part.vars.length === 1 || part.t === 'count') {
        const atom = part.t === 'count' && part.body.t === 'fact' ? part.body : part.t === 'exists' && part.body.t === 'fact' ? part.body : null
        const f = atom && facts.find(ft => ft.id === atom.factId)
        const i = atom ? atom.args.indexOf(x) : -1
        if (f && f.roles.length === 2 && i >= 0 && f.roles[i].objectTypeId === x.typeId && atom.args[1 - i] === part.vars[0]) {
          const r = f.roles[i]
          const uc = () => {
            if (!f.uniqueness.some(u => u.roles.length === 1 && u.roles[0] === i)) f.uniqueness.push({ id: `${f.id}_uc${i + 1}`, roles: [i] })
            if (deontic && !(f.deonticUniqueness ?? []).some(d => d.length === 1 && d[0] === i)) (f.deonticUniqueness ??= []).push([i])
          }
          const fr = (range) => f.internalFrequency.push({ id: uid(`${f.id}_fr`), roles: [i], range: [range], ...(deontic ? { deontic: true } : {}) })
          if (part.t === 'exists') { mand(r); continue }
          if (part.op === '≤' && part.n === 1) { uc(); continue }
          if (part.op === '=' && part.n === 1) { mand(r); uc(); continue }
          if (part.op === '≤') { fr({ type: 'upper', upper: String(part.n) }); continue }
          if (part.op === '≥') { mand(r); fr({ type: 'lower', lower: String(part.n) }); continue }
          if (part.op === '=') { mand(r); fr({ type: 'single', value: String(part.n) }); continue }
        }
      }
      addFormula({ t: 'forall', vars: [x], body: part }, what, deontic, on)
    }
    // a deontic mandatory role keeps an alethic one alethic
    function mand(r) { if (!r.mandatory) { r.mandatory = true; if (deontic) r.mandatoryDeontic = true } else if (!deontic) r.mandatoryDeontic = false }
  }
  // Pairwise disjointness (owl:disjointWith, and the pairs of
  // AllDisjointClasses) is collected per least common superclass and read as
  // few exclusion constraints: the pairs of each supertype are covered by
  // cliques of classes that are pairwise disjoint (an edge clique cover), so
  // the constraints say exactly the pairs the ontology says. OWL 1 ontologies
  // such as Pizza list every pair of siblings on its own.
  const disjointBySup = new Map()   // sup → { adj: Map<type, Set<type>>, edges: [[a, b]] }
  let nMergedPairs = 0, nMergedCliques = 0
  function disjointPair(a, b) {
    if (a === b) return
    const sup = commonSuper([a, b])
    if (!sup) return   // roots: disjoint in FreeFBM anyway
    let gr = disjointBySup.get(sup)
    if (!gr) disjointBySup.set(sup, gr = { adj: new Map(), edges: [] })
    const nb = (t) => { let s = gr.adj.get(t); if (!s) gr.adj.set(t, s = new Set()); return s }
    if (nb(a).has(b)) return
    nb(a).add(b); nb(b).add(a)
    gr.edges.push([a, b])
  }
  function disjointCliques() {
    const out = []
    for (const [sup, { adj, edges }] of disjointBySup) {
      const order = new Map([...adj.keys()].map((t, i) => [t, i]))
      const key = (a, b) => order.get(a) < order.get(b) ? `${a}\u0000${b}` : `${b}\u0000${a}`
      const covered = new Set()
      for (const [a, b] of edges) {
        if (covered.has(key(a, b))) continue
        const members = [a, b]
        let cands = [...adj.get(a)].filter(t => t !== b && adj.get(b).has(t))
        while (cands.length) {
          // the candidate that covers most pairs not yet covered, then the
          // one with most neighbours left, then the first in the ontology
          const score = (t) => members.filter(m => !covered.has(key(m, t))).length
          const left = (t) => cands.filter(u => u !== t && adj.get(t).has(u)).length
          let best = cands[0]
          for (const t of cands.slice(1)) {
            const d = score(t) - score(best) || left(t) - left(best) || order.get(best) - order.get(t)
            if (d > 0) best = t
          }
          members.push(best)
          cands = cands.filter(t => t !== best && adj.get(best).has(t))
        }
        members.sort((x, y) => order.get(x) - order.get(y))
        for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) covered.add(key(members[i], members[j]))
        out.push({ sup, members })
      }
      if (out.length) { nMergedPairs += edges.length }
    }
    nMergedCliques = out.length
    if (nMergedPairs === nMergedCliques) nMergedPairs = 0   // nothing merged
    return out
  }
  const supersNamed = (c) => g.objects(DataFactory.namedNode(c), SUB).filter(named).map(t => t.value)
  for (const q of quads) {
    const p = q.predicate.value
    try {
      if (p === SUB && !(named(q.subject) && named(q.object))) {
        if (named(q.subject) && reified.has(q.subject.value)) continue   // the reified class's own restrictions
        const t = named(q.subject) ? typeOfKey.get(find(q.subject.value)) : typeOfExpr(q.subject)
        if (!t) throw new Unsupported('a subclass axiom about no type of this ontology')
        const x = { typeId: t }
        const right = phi(q.object, x)
        const deo = !!extra?.deontic?.has(q.object.value)
        if (named(q.subject)) classAxiom(x, right, `SubClassOf(${local(q.subject.value)}, …)`, deo, { cls: q.subject.value })
        else addFormula({ t: 'forall', vars: [x], body: { t: 'implies', left: phi(q.subject, x), right } }, 'A general class axiom', deo)
      } else if (p === `${OWL}equivalentClass` && named(q.subject) && !named(q.object)) {
        const c = find(q.subject.value), t = typeOfKey.get(c)
        if (!t) continue
        const ot = otById.get(t)
        const x = { typeId: t }
        const io = g.object(q.object, `${OWL}intersectionOf`)
        const rest = io ? g.list(io).filter(m => !named(m)) : [q.object]
        // C ≡ A ⊔ B of named classes: A and B are subtypes of C, so C is not
        // derived from them (a member defined over C would make a cycle): its
        // subtypes cover it, a constraint
        const uo = !io && g.object(q.object, `${OWL}unionOf`)
        if (uo && g.list(uo).every(named)) {
          addFormula({ t: 'forall', vars: [x], body: phi(q.object, x) }, `EquivalentClasses(${local(c)}, …)`, false, { el: ot })
          elNote({ el: ot }, 'rewritten', `Defined in the ontology as the union of ${listAnd(g.list(uo).map(m => nameOfKey(find(m.value))))} (EquivalentClasses): those are its subtypes, and a constraint says that every ${ot.name} is one of them.`)
          continue
        }
        if (!subtypes.some(st => st.subId === t)) {
          // a union or an enumeration lies below C, not above it
          const sup = g.object(rest[0], `${OWL}unionOf`) || g.object(rest[0], `${OWL}oneOf`) ? null : typeOfExpr(rest[0])
          if (!sup || sup === t) { addFormula({ t: 'forall', vars: [x], body: phi(q.object, x) }, `EquivalentClasses(${local(c)}, …)`, false, { el: ot }); continue }
          subtypes.push({ id: uid(`st_${t}_${sup}`), kind: 'subtype', subId: t, superId: sup, inheritsPreferredIdentifier: true })
        }
        // the rule ranges over the supertype
        const sx = { typeId: subtypes.find(st => st.subId === t).superId }
        const def = and(rest.map(m => phi(m, sx)))
        if (asRule(`equiv:${c}`, 'definition', `${ot.name} is defined by a class expression (EquivalentClasses)`)) {
          ot.derivation = 'derived'
          const ruleNote = { on: { el: ot }, severity: 'rewritten', text: `Defined in the ontology by a class expression (EquivalentClasses): a fully derived subtype, whose members its rule computes. The import can read it as a constraint instead.` }
          if (hasNominal(def)) {
            // named individuals: the rule waits for the reference schemes
            deferred.push(() => {
              try { ot.derivationRule = formulaToRule(resolveNominals(def), [[sx, 'subject']]) } catch (err) {
                if (!(err instanceof Unsupported)) throw err
                leaveOut(err.message)
                delete ot.derivation
                pend.splice(pend.indexOf(ruleNote), 1)
                elNote({ el: ot }, 'changed', `Its definition in the ontology (EquivalentClasses) is left out: ${err.message} has no reading in FBM.`)
              }
            })
          } else ot.derivationRule = formulaToRule(def, [[sx, 'subject']])
          note(`${ot.name} is defined by a class expression: a fully derived subtype.`)
          pend.push(ruleNote)
        } else {
          addFormula({ t: 'forall', vars: [sx], body: { t: 'iff', left: { t: 'type', typeId: t, arg: sx }, right: def } }, `EquivalentClasses(${local(c)}, …)`, false, { el: ot })
          note(`${ot.name} is defined by a class expression: read as a constraint on a stored subtype.`)
          elNote({ el: ot }, 'rewritten', `Defined in the ontology by a class expression (EquivalentClasses): a stored subtype with a constraint that its members are exactly those the expression gives.`)
        }
      } else if (p === `${OWL}disjointWith` || (p === `${OWL}members` && g.has(q.subject, TYPE, `${OWL}AllDisjointClasses`)) || p === `${OWL}disjointUnionOf`) {
        const ms = p === `${OWL}disjointWith` ? [q.subject, q.object] : g.list(q.object)
        if (!ms.every(named)) { leaveOut('disjointness of class expressions'); continue }
        const ts = ms.map(m => typeOfKey.get(find(m.value))).filter(Boolean)
        const sup = p === `${OWL}disjointUnionOf` ? typeOfKey.get(find(q.subject.value)) : commonSuper(ts)
        if (!sup) continue   // roots: disjoint in FreeFBM anyway
        const x = { typeId: sup }
        const at = (t) => ({ t: 'type', typeId: t, arg: x })
        const pairs = []
        for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) pairs.push({ t: 'not', arg: { t: 'and', args: [at(ts[i]), at(ts[j])] } })
        if (p === `${OWL}disjointUnionOf`) addFormula({ t: 'forall', vars: [x], body: { t: 'and', args: [{ t: 'or', args: ts.map(at) }, ...pairs] } }, `DisjointUnion(${local(q.subject.value)}, …)`)
        else for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) disjointPair(ts[i], ts[j])
      }
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err
      leaveOut(err.message)
      if (named(q.subject)) elNote({ cls: q.subject.value }, 'changed', `An axiom about ${local(q.subject.value)} is left out: ${err.message} has no reading in FBM.`)
    }
  }
  disjointCliques().forEach(({ sup, members }) => {
    const x = { typeId: sup }
    const at = (t) => ({ t: 'type', typeId: t, arg: x })
    const pairs = []
    for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) pairs.push({ t: 'not', arg: { t: 'and', args: [at(members[i]), at(members[j])] } })
    addFormula({ t: 'forall', vars: [x], body: pairs.length === 1 ? pairs[0] : { t: 'and', args: pairs } }, 'DisjointClasses')
  })
  if (nMergedPairs > 0) note(`${nMergedPairs} pairwise disjointness axioms (DisjointClasses, AllDisjointClasses) are read as ${nMergedCliques} exclusion constraints over sets of classes that are pairwise disjoint.`)
  function commonSuper(ts) {
    const keys = ts.map(t => [...typeOfKey].find(([, v]) => v === t)?.[0]).filter(Boolean)
    if (keys.length !== ts.length) return null
    const strict = keys.map(k => new Set([...ancOf(k)].filter(a => a !== k)))
    let common = [...strict[0]].filter(a => strict.every(s => s.has(a)))
    const lc = common.find(a => common.every(b => below(a, b)))
    return lc ? typeOfKey.get(lc) : null
  }
  // complex domains and ranges: ∀x∀y (p(x, y) → φ(x))
  for (const [rep, end, e] of complexEnds) {
    try {
      const f = factOfProp.get(rep)
      const x = { typeId: f.roles[0].objectTypeId }, y = { typeId: f.roles[1].objectTypeId }
      const z = end === 0 ? x : y
      addFormula({ t: 'forall', vars: [x, y], body: { t: 'implies', left: { t: 'fact', factId: f.id, args: [x, y] }, right: phi(e, z) } }, `The ${end === 0 ? 'domain' : 'range'} of ${local(rep)}`)
    } catch (err) { if (!(err instanceof Unsupported)) throw err; leaveOut(err.message); elNote({ prop: rep }, 'changed', `The ${end === 0 ? 'domain' : 'range'} of ${local(rep)} is left out: ${err.message} has no reading in FBM.`) }
  }

  // ── property axioms ────────────────────────────────────────────────────────
  const ring = new Map()   // fact id → ring types
  const semi = new Map()   // fact id → [formula parts of its rule, built from x, y]
  for (const q of quads) {
    if (!named(q.subject) || !propRep.has(q.subject.value) || keyProps.has(q.subject.value)) continue
    const rr = roleOfExpr(q.subject)
    if (!rr?.f) continue
    const { f, x: xi, y: yi } = rr
    const p = q.predicate.value, o = q.object.value
    const uc = (i) => { if (!f.uniqueness.some(u => u.roles.length === 1 && u.roles[0] === i)) f.uniqueness.push({ id: `${f.id}_uc${i + 1}`, roles: [i] }) }
    if (p === TYPE && o === `${OWL}FunctionalProperty`) uc(xi)
    else if (p === TYPE && o === `${OWL}InverseFunctionalProperty`) uc(yi)
    else if (p === TYPE && ['SymmetricProperty', 'AsymmetricProperty', 'IrreflexiveProperty', 'ReflexiveProperty', 'TransitiveProperty'].some(k => o === OWL + k)) {
      const kind = { SymmetricProperty: 'symmetric', AsymmetricProperty: 'asymmetric', IrreflexiveProperty: 'irreflexive', ReflexiveProperty: 'reflexive', TransitiveProperty: 'transitive' }[local(o)]
      if (kind === 'transitive' && asRule(`trans:${q.subject.value}`, 'transitive', `${local(q.subject.value)} is transitive`)) { (semi.get(f.id) ?? semi.set(f.id, []).get(f.id)).push({ kind: 'transitive', f }); continue }
      if (kind === 'reflexive') { note(`${local(q.subject.value)} is reflexive: read as a reflexive ring constraint (whoever plays it is related to itself).`); elNote({ el: f }, 'changed', `${local(q.subject.value)} is reflexive in the ontology, which relates every individual to itself; read as a reflexive ring constraint, about those who play it.`) }
      if (kind === 'transitive') elNote({ el: f }, 'rewritten', `${local(q.subject.value)} is transitive in the ontology: read as a transitive ring constraint, which its stored facts must meet.`)
      ring.set(f.id, [...(ring.get(f.id) ?? []), kind])
    } else if (p === `${RDFS}subPropertyOf` && named(q.object)) {
      const sup = roleOfExpr(q.object)
      if (!sup?.f) continue
      if (asRule(`sub:${q.subject.value}>${q.object.value}`, 'subProperty', `${local(q.subject.value)} is a sub-property of ${local(q.object.value)}`)) (semi.get(sup.f.id) ?? semi.set(sup.f.id, []).get(sup.f.id)).push({ kind: 'sub', from: rr, to: sup })
      else {
        const a = { typeId: sup.f.roles[sup.x].objectTypeId }, b = { typeId: sup.f.roles[sup.y].objectTypeId }
        const atom = (r) => { const args = []; args[r.x] = a; args[r.y] = b; return { t: 'fact', factId: r.f.id, args } }
        addFormula({ t: 'forall', vars: [a, b], body: { t: 'implies', left: atom(rr), right: atom(sup) } }, `SubPropertyOf(${local(q.subject.value)}, ${local(q.object.value)})`)
        elNote({ el: sup.f }, 'rewritten', `${local(q.subject.value)} is a sub-property of ${local(q.object.value)} in the ontology: read as a subset constraint, which the stored facts must meet.`)
      }
    } else if (p === `${OWL}propertyDisjointWith` && named(q.object)) {
      const other = roleOfExpr(q.object)
      if (!other?.f) continue
      const a = { typeId: f.roles[xi].objectTypeId }, b = { typeId: f.roles[yi].objectTypeId }
      const atom = (r) => { const args = []; args[r.x] = a; args[r.y] = b; return { t: 'fact', factId: r.f.id, args } }
      addFormula({ t: 'forall', vars: [a, b], body: { t: 'not', arg: { t: 'and', args: [atom(rr), atom(other)] } } }, 'DisjointObjectProperties')
    } else if (p === `${OWL}propertyChainAxiom`) {
      const chain = g.list(q.object).map(roleOfExpr)
      if (chain.some(c => !c?.f)) { leaveOut('a property chain through role properties'); elNote({ el: f }, 'changed', `A property chain into ${local(q.subject.value)} is left out: it runs through role properties of a reified class.`); continue }
      const n = choices.filter(c => c.key.startsWith(`chain:${q.subject.value}:`)).length
      if (asRule(`chain:${q.subject.value}:${n}`, 'chain', `${g.list(q.object).map(t => named(t) ? local(t.value) : `inverse of ${local(g.value(t, `${OWL}inverseOf`) ?? '?')}`).join(', then ')} gives ${local(q.subject.value)} (a property chain)`)) (semi.get(f.id) ?? semi.set(f.id, []).get(f.id)).push({ kind: 'chain', chain, to: rr })
      else {
        const [a, b] = rr.x === 1 ? [{ typeId: f.roles[1].objectTypeId }, { typeId: f.roles[0].objectTypeId }] : [{ typeId: f.roles[0].objectTypeId }, { typeId: f.roles[1].objectTypeId }]
        const atom = (r, u, v) => { const args = []; args[r.x] = u; args[r.y] = v; return { t: 'fact', factId: r.f.id, args } }
        const zs = chain.slice(0, -1).map(c => ({ typeId: c.f.roles[c.y].objectTypeId }))
        const nodes = [a, ...zs, b]
        addFormula({ t: 'forall', vars: [a, ...zs, b], body: { t: 'implies', left: and(chain.map((c, i) => atom(c, nodes[i], nodes[i + 1]))), right: atom(rr, a, b) } }, `A property chain into ${local(q.subject.value)}`)
        elNote({ el: f }, 'rewritten', `A property chain into ${local(q.subject.value)} in the ontology: read as a constraint, which the stored facts must meet.`)
      }
    }
  }
  for (const q of quads) {
    if (q.predicate.value !== `${OWL}members` || !g.has(q.subject, TYPE, `${OWL}AllDisjointProperties`)) continue
    const rs = g.list(q.object).map(roleOfExpr)
    if (rs.some(r => !r?.f)) continue
    const a = { typeId: rs[0].f.roles[rs[0].x].objectTypeId }, b = { typeId: rs[0].f.roles[rs[0].y].objectTypeId }
    const atom = (r) => { const args = []; args[r.x] = a; args[r.y] = b; return { t: 'fact', factId: r.f.id, args } }
    const pairs = []
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) pairs.push({ t: 'not', arg: { t: 'and', args: [atom(rs[i]), atom(rs[j])] } })
    addFormula({ t: 'forall', vars: [a, b], body: { t: 'and', args: pairs } }, 'AllDisjointProperties')
  }
  for (const [fid, types] of ring) {
    const f = facts.find(x => x.id === fid)
    constraints.push({ id: uid(`ring_${fid}`), kind: 'constraint', constraintType: 'ring', sequences: [[0, 1].map(i => ({ kind: 'role', factId: fid, roleIndex: i }))],
      ringTypes: [...new Set(types)], frequency: null, exhaustive: true, exclusive: false, subtypeIds: [] })
    if (f.roles[0].objectTypeId !== f.roles[1].objectTypeId) warn(`The ring constraint on ${f.readingParts?.[1] ?? fid} joins roles of different types.`)
  }
  // semi-derived fact types: the stored facts and those the rule gives
  for (const [fid, srcs] of semi) {
    const f = facts.find(x => x.id === fid)
    const x = { typeId: f.roles[0].objectTypeId }, y = { typeId: f.roles[1].objectTypeId }
    const atom = (r, a, b) => { const args = []; args[r.x] = a; args[r.y] = b; return { t: 'fact', factId: r.f.id, args } }
    const own = { f, x: 0, y: 1 }
    const parts = []
    for (const s of srcs) {
      // a: the value at the derived fact type's first role, b: at its second
      const [a, b] = s.to && s.to.x === 1 ? [y, x] : [x, y]
      if (s.kind === 'transitive') { const z = { typeId: x.typeId }; parts.push({ t: 'exists', vars: [z], body: { t: 'and', args: [atom(own, x, z), atom(own, z, y)] } }) }
      else if (s.kind === 'sub') parts.push(atom(s.from, a, b))
      else {
        const zs = s.chain.slice(0, -1).map(c => ({ typeId: c.f.roles[c.y].objectTypeId }))
        const nodes = [a, ...zs, b]
        parts.push({ t: 'exists', vars: zs, body: and(s.chain.map((c, i) => atom(c, nodes[i], nodes[i + 1]))) })
      }
    }
    f.derivation = 'semiDerived'
    elNote({ el: f }, 'rewritten', `Gets facts from ${srcs.map(s => s.kind === 'transitive' ? 'its transitivity' : s.kind === 'sub' ? `the sub-property ${s.from.f.readingParts?.[1] ?? s.from.f.id}` : 'a property chain').join(', ')} in the ontology: a semi-derived fact type, whose rule adds the facts OWL infers. The import can read ${srcs.length === 1 ? 'it' : 'them'} as constraints instead.`)
    f.derivationRule = { extraVars: [], terms: {}, body: formulaToRule(parts.length === 1 ? parts[0] : { t: 'or', args: parts }, [[x, `role:${f.roles[0].id}`], [y, `role:${f.roles[1].id}`]]) }
    note(`${f.readingParts?.[1] ?? fid} gets facts from ${srcs.map(s => s.kind === 'transitive' ? 'its transitivity' : s.kind === 'sub' ? 'a sub-property' : 'a property chain').join(', ')}: a semi-derived fact type.`)
  }

  // ── keys and identification ───────────────────────────────────────────────
  const iriRef = []   // [type id, fact id] of reference modes "has IRI"
  const mandatoryOn = (f, i) => f.roles[i].mandatory
  const uniqueOn = (f, i) => f.uniqueness.some(u => u.roles.length === 1 && u.roles[0] === i)
  const keyed = new Set()
  for (const q of quads) {
    if (q.predicate.value !== `${OWL}hasKey` || !named(q.subject) || reified.has(q.subject.value)) continue
    const t = typeOfKey.get(find(q.subject.value))
    if (!t || !otById.has(t)) continue
    const parts = g.list(q.object).map(e => { const r = roleOfExpr(e); return r?.f ? { f: r.f, x: r.x, y: r.y } : null })
    if (parts.some(pt => !pt)) { leaveOut('a key over role properties'); continue }
    // a root of the ontology that the import put below Thing keeps its key as
    // an identifier of its own
    const ups = subtypes.filter(st => st.subId === t)
    const belowThing = ups.length === 1 && ups[0].superId === typeOfKey.get(THING)
    const root = !ups.length || belowThing
    const preferred = root && !keyed.has(t) && parts.every(pt => pt.f.roles[pt.x].objectTypeId === t && mandatoryOn(pt.f, pt.x) && uniqueOn(pt.f, pt.x))
    if (preferred && belowThing) ups[0].inheritsPreferredIdentifier = false
    if (parts.length === 1) {
      const { f, x, y } = parts[0]
      if (!uniqueOn(f, y)) f.uniqueness.push({ id: `${f.id}_uc${y + 1}`, roles: [y] })
      if (preferred) {
        f.preferredUniqueness.push([y])
        // the reference mode's uniqueness and mandatory role on the entity's side are implied
        f.uniqueness = f.uniqueness.filter(u => !(u.roles.length === 1 && u.roles[0] === x))
        f.roles[x].mandatory = false
        keyed.add(t)
      }
    } else {
      constraints.push({ id: uid(`key_${t}`), kind: 'constraint', constraintType: 'uniqueness', sequences: [parts.map(pt => ({ kind: 'role', factId: pt.f.id, roleIndex: pt.y }))],
        targetObjectTypeId: t, ...(preferred ? { isPreferredIdentifier: true } : {}), frequency: null, exhaustive: true, exclusive: false, subtypeIds: [] })
      if (preferred) keyed.add(t)
    }
  }
  for (const ot of objectTypes) {
    if (ot.kind !== 'entity' || keyed.has(ot.id) || subtypes.some(st => st.subId === ot.id)) continue
    const vtName = freshName(`${ot.name}IRI`, ot._ns ?? defaultKey)
    const vt = { id: uid(`vt_${ot.name}IRI`), kind: 'value', name: vtName, _ns: ot._ns ?? defaultKey, datatypeAssignment: { profileId: 'xmlschema', datatypeId: 'xs:anyURI', params: {} } }
    objectTypes.push(vt)
    const f = newFact(uid(`f_${ot.name}_IRI`), [ot.id, vt.id])
    f.readingParts = ['', 'has', '']
    f.alternativeReadings = [{ roleOrder: [1, 0], parts: ['', 'refers to', ''] }]
    f.uniqueness = [{ id: `${f.id}_uc2`, roles: [1] }]
    f.preferredUniqueness = [[1]]
    ot.refModeName = 'IRI'
    facts.push(f)
    iriRef.push([ot.id, f.id])
    elNote({ el: ot }, 'rewritten', `The ontology gives ${ot.name} no key of functional, mandatory properties: its instances are referred to by their IRI (a reference mode).`)
  }
  // formulas and rules that name individuals, now that reference schemes are known
  refsReady = true
  for (const fn of deferred.splice(0)) fn()
  if (iriRef.length) note(`${iriRef.length} entity type${iriRef.length === 1 ? ' has' : 's have'} no key of functional, mandatory properties: ${iriRef.length === 1 ? 'it is' : 'they are'} referred to by IRI (${iriRef.map(([t]) => otById.get(t)?.name).join(', ')}).`)
  // ── what a shapes graph says beyond OWL (shaclPlain.js) ───────────────────
  if (extra) {
    const imp = (l, r) => l.t === 'true' ? r : { t: 'implies', left: l, right: r }
    for (const r of extra.residual ?? []) {
      try {
        const t = named(r.focus) ? typeOfKey.get(find(r.focus.value)) : typeOfExpr(r.focus)
        if (!t) throw new Unsupported(`sh:${r.kind} about no type of this schema`)
        const x = { typeId: t }
        const guard = named(r.focus) ? { t: 'true' } : phi(r.focus, x)
        const a = stepOf(r.p, x), b = r.q ? stepOf(r.q, x) : null
        if (a.vars || b?.vars) throw new Unsupported(`sh:${r.kind} on a role of a fact type that is not objectified`)
        let body
        if (r.kind === 'uniqueLang' || r.kind === 'languageIn') body = languageResidual(r, a)
        else if (r.kind === 'equals' || r.kind === 'disjoint') {
          const bAtom = { ...b.atom, args: b.atom.args.map(v => v === b.y ? a.y : v) }
          body = { t: 'forall', vars: [a.y], body: r.kind === 'equals' ? { t: 'iff', left: a.atom, right: bAtom } : { t: 'not', arg: { t: 'and', args: [a.atom, bAtom] } } }
        } else body = { t: 'forall', vars: [a.y, b.y], body: { t: 'implies', left: { t: 'and', args: [a.atom, b.atom] }, right: { t: 'vcmp', op: r.kind === 'lessThan' ? '<' : '≤', left: a.y, right: b.y } } }
        addFormula({ t: 'forall', vars: [x], body: imp(guard, body) }, `${r.what ?? 'A shape'} (sh:${r.kind})`, r.deontic)
      } catch (err) { if (!(err instanceof Unsupported)) throw err; leaveOut(err.message) }
    }
    if (extra.sparql?.length) {
      const vocab = plainVocab()
      for (const c of extra.sparql) {
        try {
          const focus = c.focus ? typeOfKey.get(find(c.focus)) ?? null : null
          if (c.focus && !focus) throw new Error('its focus class is no type of this schema')
          const f = positive(tidyCounts(sparqlFormula(c.select, { focus, vocab })))
          if (f.t === 'forall' && f.vars.length === 1 && f.vars[0].typeId === focus) classAxiom(f.vars[0], f.body, c.what, c.deontic)
          else addFormula(f, c.what, c.deontic)
        } catch (err) { warn(`${c.what}: a SPARQL constraint could not be read (${err.message}); it is left out.`) }
      }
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
  function plainVocab() {
    const factById = new Map(facts.map(f => [f.id, f]))
    const into = new Map()   // value type → properties whose objects are its values
    for (const p of propRep.keys()) {
      const rr = factOfProp.get(repOf(p).rep)
      if (!rr || !dataProps.has(repOf(p).rep)) continue
      const v = rr.roles[1].objectTypeId
      if (!into.has(v)) into.set(v, [])
      into.get(v).push(p)
    }
    for (const [c, ps] of reified) ps.forEach((p, i) => { const v = reifiedFacts.get(c).roles[i].objectTypeId; if (otById.get(v)?.kind === 'value') { if (!into.has(v)) into.set(v, []); into.get(v).push(p) } })
    const supsT = (t) => subtypes.filter(st => st.subId === t).map(st => st.superId)
    const belowT = (a, b) => { const seen = new Set(); const go = (t) => t === b || (!seen.has(t) && (seen.add(t), supsT(t).some(go))); return a != null && go(a) }
    return {
      cls(iri) {
        if (reified.has(iri) && !objectifiedIris.has(iri)) return null
        const t = classSet.has(iri) || objectifiedIris.has(iri) ? typeOfKey.get(find(iri)) : null
        return t ? { typeId: t } : null
      },
      prop(iri) {
        if (!propRep.has(iri) || keyProps.has(iri)) return null
        const { rep, rev } = repOf(iri)
        const f = factOfProp.get(rep)
        return f ? { factId: f.id, subj: rev ? 1 : 0, obj: rev ? 0 : 1 } : null
      },
      rho(iri) { for (const [c, ps] of reified) { const i = ps.indexOf(iri); if (i >= 0) return { factId: reifiedFacts.get(c).id, i } } return null },
      players: (id) => factById.get(id)?.roles.map(r => r.objectTypeId) ?? [],
      valueTypeOf(iris) {
        for (const [v, ps] of into) if (ps.length === iris.length && iris.every(p => ps.includes(p))) return v
        if (iris.length === 1) for (const [v, ps] of into) if (ps.includes(iris[0])) return v
        return null
      },
      valuePropsOf: (v) => into.get(v) ?? [],
      langString: (id) => otById.get(id)?.datatypeAssignment?.datatypeId === 'rdf:langString',
      superOf: supsT,
      below: belowT,
    }
  }

  // a stored fact type with no uniqueness constraint has the spanning one
  for (const f of facts) if (f.roles.length > 1 && !f.uniqueness.length) f.uniqueness.push({ id: `${f.id}_uc${f.roles.map((_, i) => i + 1).join('')}`, roles: f.roles.map((_, i) => i) })

  // ── annotation properties: custom properties ──────────────────────────────
  const propertyDefinitions = []
  {
    const elementOf = (iri) => {
      const id = classSet.has(iri) ? typeOfKey.get(find(iri)) : vtOfDatatype.get(iri) ?? (propRep.has(iri) ? factOfProp.get(repOf(iri).rep)?.id : null)
      return id ? objectTypes.find(o => o.id === id) ?? facts.find(f => f.id === id) : null
    }
    const usedAnn = new Set(quads.filter(q => !builtin(q.predicate.value) && annProps.has(q.predicate.value)).map(q => q.predicate.value))
    for (const a of usedAnn) {
      const node = DataFactory.namedNode(a)
      const def = { id: uid(`prop_${local(a)}`), name: labelOf(node) ?? local(a), category: '', description: g.value(node, `${RDFS}comment`) ?? '', type: 'string', options: [], default: '',
        appliesTo: ['entity', 'value', 'fact', 'role', 'subtype', 'constraint', 'group', 'note'] }
      let n = 0
      for (const q of quads) {
        if (q.predicate.value !== a || q.object.termType !== 'Literal') continue
        const el = elementOf(q.subject.value)
        if (!el || el.properties?.[def.id] != null) continue
        el.properties = { ...(el.properties ?? {}), [def.id]: q.object.value }
        n++
      }
      if (n) propertyDefinitions.push(def)
    }
    if (propertyDefinitions.length) note(`${propertyDefinitions.length} annotation propert${propertyDefinitions.length === 1 ? 'y is a custom property' : 'ies are custom properties'}: ${propertyDefinitions.map(d => d.name).join(', ')}.`)
  }

  // ── individual axioms and what is left out ────────────────────────────────
  for (const q of quads) {
    const p = q.predicate.value
    if (p === `${OWL}sameAs`) leaveOut('SameIndividual')
    else if (p === `${OWL}differentFrom` || (p === TYPE && q.object.value === `${OWL}AllDifferent`)) leaveOut('DifferentIndividuals')
    else if (p === TYPE && q.object.value === `${OWL}NegativePropertyAssertion`) leaveOut('a negative property assertion')
  }
  for (const [what, n] of left) warn(`Left out: ${what}${n > 1 ? ` (${n} times)` : ''}.`)
  if (nDupCon > 0) note(`${nDupCon} constraint${nDupCon > 1 ? "s" : ""} said more than once (by a property and its inverse, or by repeated axioms) ${nDupCon > 1 ? "are" : "is"} kept once.`)
  note(`Imported ${objectTypes.length} object types, ${facts.length} fact types, ${subtypes.length} subtype links and ${constraints.length} external constraints from a plain OWL ontology.`)
  note('The ORM2 schema is a closed, finite reading of the ontology: what it does not say is read as not holding.')

  // how the ontology's IRIs map to the schema, for the individuals
  // the import notes, on the elements they are about
  const elementOfNote = (on) => {
    if (on.el) return on.el
    if (on.cls) {
      if (reifiedFacts.has(on.cls)) return reifiedFacts.get(on.cls)
      const t = typeOfKey.get(find(on.cls))
      return t && (objectTypes.find(o => o.id === t) ?? facts.find(f => f.id === t))
    }
    if (on.prop) {
      if (!propRep.has(on.prop)) return null
      return factOfProp.get(repOf(on.prop).rep) ?? null
    }
    return null
  }
  let nNotes = 0
  for (const { on, severity, text } of pend) if (addImportNote(elementOfNote(on), severity, text)) nNotes++
  if (nNotes) note(`${nNotes} import note${nNotes === 1 ? '' : 's'} on the elements say${nNotes === 1 ? 's' : ''} how the ontology was read (✎ on the diagram, the Inspector, and under Import in Problems).`)

  const plain = {
    classes: [...classSet].filter(c => typeOfKey.has(find(c))).map(c => [c, typeOfKey.get(find(c))]),
    props: [...propRep.keys()].filter(p => !keyProps.has(p) && factOfProp.has(repOf(p).rep)).map(p => [p, factOfProp.get(repOf(p).rep).id, repOf(p).rev]),
    roleProps: [...reified].flatMap(([c, ps]) => ps.map((p, i) => [p, reifiedFacts.get(c).id, i])),
    reifiedClasses: [...reified].map(([c]) => [c, reifiedFacts.get(c).id]),
    iriRef,
  }
  // the namespaces: one per IRI namespace the elements are in, prefixes from
  // the file's declarations; an element of the default one names none
  const nsKeys = [...new Set([...objectTypes, ...facts].map(x => x._ns ?? defaultKey))].filter(Boolean)
  if (defaultKey) { const i = nsKeys.indexOf(defaultKey); if (i >= 0) nsKeys.splice(i, 1); nsKeys.unshift(defaultKey) }
  const namespaces = []
  const nsIdOf = new Map()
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
  if (namespaces.length > 1) note(`${namespaces.length} namespaces: ${namespaces.map(n => `${n.prefix} (${n.iri})`).join(', ')}; a name is unique within its namespace.`)
  const model = {
    version: 2,
    schema: {
      language: lang,
      schemas: [{ id: 'schema_owl', name, profile: 'orm2', ...(nsIdOf.has(defaultKey) && { namespaceId: nsIdOf.get(defaultKey) }) }],
      ...(namespaces.length && { namespaces }),
      objectTypes, factTypes: facts, subtypes, externalConstraints: constraints,
      ...(propertyDefinitions.length && { propertyDefinitions }),
    },
  }
  return { data: model, log, name, plain, choices }
}

// The sample population of a plain ontology's individuals, for a schema
// importPlainOwl made (already in the store): the individuals' triples are
// rewritten in the names the export gives the schema, with the types RDFS
// entails (superclasses, domains and ranges) and the IRI of each individual
// referred to by IRI, and read by readPopulationGraph.
export function plainDataPopulation(state, schemaId, quads, plain, name) {
  const { graphContext: ctx } = exportOwl(state, { schemaId, name })
  const full = (t) => {
    if (t == null) return null
    if (t.startsWith(':')) return ctx.base + t.slice(1)
    // an element of another namespace: its prefix (pfx:Local)
    const m = /^([A-Za-z][\w-]*):(.*)$/.exec(t)
    if (m && ctx.prefixIri?.has(m[1])) return ctx.prefixIri.get(m[1]) + m[2]
    return t.replace(/^<|>$/g, '')
  }
  const { namedNode, literal, quad } = DataFactory
  const classes = new Map(plain.classes), props = new Map(plain.props.map(([p, f, rev]) => [p, { f, rev }]))
  const roleProps = new Map(plain.roleProps.map(([p, f, i]) => [p, { f, i }])), reifiedCls = new Map(plain.reifiedClasses)
  const supers = (t) => ctx.allSubtypes.filter(st => st.subId === t).map(st => st.superId)
  const typesOf = new Map()   // node key → { node, types: Set, stated: Set }
  const nodeKey = (n) => `${n.termType}:${n.value}`
  const addType = (node, t, stated = false) => {
    if (!t || node.termType === 'Literal' || ctx.otById.get(t)?.kind === 'value') return
    const k = nodeKey(node)
    if (!typesOf.has(k)) typesOf.set(k, { node, types: new Set(), stated: new Set() })
    const e = typesOf.get(k)
    if (stated) e.stated.add(t)
    if (e.types.has(t)) return
    e.types.add(t)
    for (const s of supers(t)) addType(node, s)
  }
  const out = []
  for (const q of quads) {
    const p = q.predicate.value
    if (p === `${RDF}type` && classes.has(q.object.value)) { addType(q.subject, classes.get(q.object.value), true); continue }
    if (p === `${RDF}type` && reifiedCls.has(q.object.value)) { addType(q.subject, reifiedCls.get(q.object.value), true); continue }
    if (props.has(p)) {
      const { f, rev } = props.get(p)
      const fi = ctx.info.get(f)
      if (fi?.mode !== 'property') continue
      const [a, b] = rev ? [q.object, q.subject] : [q.subject, q.object]   // a plays role 0, b role 1
      const s = fi.subj === 0 ? a : b, o = fi.subj === 0 ? b : a
      out.push(quad(s, namedNode(full(fi.p)), o))
      addType(a, fi.f.roles[0].objectTypeId); addType(b, fi.f.roles[1].objectTypeId)
    } else if (roleProps.has(p)) {
      const { f, i } = roleProps.get(p)
      const fi = ctx.info.get(f)
      if (fi?.mode !== 'reified') continue
      out.push(quad(q.subject, namedNode(full(fi.rho[i])), q.object))
      addType(q.subject, f, false)
      addType(q.object, fi.f.roles[i].objectTypeId)
    }
  }
  let entailed = 0
  const iriFact = new Map(plain.iriRef)
  for (const { node, types, stated } of typesOf.values()) {
    for (const t of types) {
      const fi = ctx.info.get(t)
      out.push(quad(node, namedNode(`${'http://www.w3.org/1999/02/22-rdf-syntax-ns#'}type`), namedNode(full(fi?.mode === 'reified' ? fi.cls : ctx.iriOf.get(t)))))
      if (!stated.has(t)) entailed++
      if (iriFact.has(t) && node.termType === 'NamedNode') {
        const rf = ctx.info.get(iriFact.get(t))
        out.push(quad(node, namedNode(full(rf.p)), literal(node.value, namedNode('http://www.w3.org/2001/XMLSchema#anyURI'))))
      }
    }
  }
  const pop = readPopulationGraph(ctx, out)
  if (entailed) pop.notes.unshift(`${entailed} type${entailed === 1 ? '' : 's'} of individuals added as RDFS entails them (superclasses, domains and ranges).`)
  pop.individuals = typesOf.size
  return pop
}

// The facts of semi-derived fact types that their rules give and the
// individuals do not state (OWL entails them: sub-properties, chains,
// transitivity), added to the population until nothing new follows.
// Returns { factPopulations, added }.
export function withEntailedFacts(state) {
  const semi = (state.facts ?? []).filter(f => f.derivation === 'semiDerived' && f.derivationRule)
  let factPopulations = { ...(state.factPopulations ?? {}) }
  let added = 0
  for (let round = 0; round < 20 && semi.length; round++) {
    const ev = makePopulationEvaluator({ ...state, factPopulations })
    let more = 0
    for (const f of semi) {
      const r = ev.derivedFact(f.id)
      if (r.error) continue
      const stored = ev.storedTuples(f)
      const extra = r.tuples.filter(t => !stored.keys.has(JSON.stringify(t.map(ev.keyOf))))
      if (!extra.length) continue
      factPopulations = { ...factPopulations, [f.id]: [...(factPopulations[f.id] ?? []), ...extra] }
      more += extra.length
    }
    added += more
    if (!more) break
  }
  return { factPopulations, added }
}
