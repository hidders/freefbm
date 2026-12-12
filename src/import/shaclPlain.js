// Import of a plain SHACL shapes graph, one FreeFBM did not write (stage 5c of
// the OWL and SHACL plan; docs/logic/owl-export.tex, section sec:shaclimport).
// Shapes already read as closed-world constraints, so the graph is read at face
// value. It is first rewritten as the OWL ontology it says (shapesAsOntology),
// which importPlainOwl (owlPlain.js) then reads as it reads any plain ontology,
// so that the two imports name, identify and constrain alike:
//
//   node shapes      a target class (sh:targetClass, or a shape that is a class)
//                    is an entity type; sh:class B on its shape a subclass axiom
//   property shapes  a property of the shape's class (sh:inversePath the same
//                    property seen from its object): its domain the classes
//                    whose shapes say something about it (the most general;
//                    several unrelated ones a union), its range their sh:class
//                    or sh:datatype; a data property when its values are
//                    literals (sh:datatype, sh:nodeKind sh:Literal, sh:in of
//                    literals, facets, else the data graph)
//   counts           sh:minCount, sh:maxCount (qualified too) as cardinality
//                    restrictions, which give mandatory roles, uniqueness and
//                    frequencies
//   values           sh:in and facets (sh:minInclusive …) of a property's
//                    values as its value type's range when said once, else as
//                    allValuesFrom restrictions; sh:class, sh:node, sh:hasValue
//                    of the values as restrictions
//   logic            sh:and, sh:or, sh:not, sh:xone as class expressions
//   other targets    sh:targetSubjectsOf p with sh:class D alone the domain of
//                    p (sh:targetObjectsOf the range); with other constraints a
//                    general class axiom about the subjects (objects) of p
//   keys             a SHACL-SPARQL query that refuses two focus nodes sharing
//                    the values of some properties (SELECT $this ?other) a
//                    HasKey axiom, so identification and reified fact types are
//                    read as in an ontology
//   the rest         sh:equals, sh:disjoint, sh:lessThan(OrEquals) and other
//                    SPARQL constraints become formula constraints once the
//                    schema is known (shapeFormulas.js reads the queries)
//
// Deactivated shapes are left out; shapes of severity sh:Warning or sh:Info
// give deontic constraints. sh:closed says nothing, since a schema is closed
// anyway. What has no reading (string facets, complex paths, shapes about named
// nodes) is left out and named in the import log.

import { DataFactory } from 'n3'
import { Parser as SparqlParser } from 'sparqljs'
import { Graph } from './owl.js'
import { importPlainOwl } from './owlPlain.js'

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
const OWL = 'http://www.w3.org/2002/07/owl#'
const XSD = 'http://www.w3.org/2001/XMLSchema#'
const SH = 'http://www.w3.org/ns/shacl#'
const TYPE = `${RDF}type`
const { namedNode, blankNode, literal, quad } = DataFactory

// a graph with shapes in it
export function isShapesGraph(quads) {
  return quads.some(q => q.predicate.value.startsWith(SH) || (q.predicate.value === TYPE && q.object.value.startsWith(SH)))
}
// a graph that declares OWL or RDFS vocabulary (an ontology, not only shapes)
export function declaresVocabulary(quads) {
  const V = new Set(['Class', 'ObjectProperty', 'DatatypeProperty'].map(x => OWL + x).concat([`${RDFS}Class`]))
  return quads.some(q => q.predicate.value === TYPE && V.has(q.object.value)
    && !(q.subject.termType === 'NamedNode' && quads.some(r => r.subject.equals(q.subject) && r.predicate.value === TYPE && r.object.value.startsWith(SH))))
}

const sparql = new SparqlParser({ skipValidation: true })

// shapesAsOntology(quads, { data }) → { quads, deontic, sparql, residual, log, name }
//   quads     the OWL ontology the shapes say (with the shapes graph's labels
//             and comments of classes and properties)
//   deontic   the class expressions (blank node ids) of deontic axioms
//   sparql    [{ select, focus, deontic, what }] the SPARQL constraints that
//             are not keys, focus the target class's IRI (null: none)
//   residual  [{ kind, focus, p, q, deontic, what }] sh:equals, sh:disjoint,
//             sh:lessThan, sh:lessThanOrEquals; focus a class expression term
//             and p, q property expression terms of the ontology's quads
//
// With ontology (the quads of an OWL ontology read together with the shapes,
// stage 5d) the ontology's declarations win: a property it declares a data or
// object property is one, a domain or object range it states is not stated
// again, and a key it has is not added twice.
export function shapesAsOntology(quads, { data = [], ontology = null } = {}) {
  const g = new Graph(quads)
  const og = ontology ? new Graph(ontology) : null
  const declaredKind = (p) => og?.has(p, TYPE, `${OWL}DatatypeProperty`) ? 'data' : og?.has(p, TYPE, `${OWL}ObjectProperty`) ? 'object' : null
  const log = []
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })
  const left = new Map()
  const leaveOut = (what) => left.set(what, (left.get(what) ?? 0) + 1)
  const named = (t) => t?.termType === 'NamedNode'
  const local = (iri) => iri.replace(/^.*[#/]/, '')
  const out = []
  // origin: each axiom's quad → the shapes it was read from (the RDF profile
  // keeps each constraint's source text, src/rdf/encodingG.js)
  const origin = new Map()
  let cur = null
  const add = (s, p, o) => { const q = quad(s, typeof p === 'string' ? namedNode(p) : p, o); out.push(q); if (cur) origin.set(q, cur); return s }
  const from = (shapes, fn) => { const was = cur; cur = shapes; try { return fn() } finally { cur = was } }
  const shapesOfUses = (p) => [...new Set((uses.get(p) ?? []).map(u => u.shape))]
  const node = (pairs) => { const b = blankNode(); for (const [p, o] of pairs) add(b, p, o); return b }
  const list = (items) => {
    if (!items.length) return namedNode(`${RDF}nil`)
    const head = blankNode()
    let n = head
    items.forEach((it, i) => {
      add(n, `${RDF}first`, it)
      const next = i === items.length - 1 ? namedNode(`${RDF}nil`) : blankNode()
      add(n, `${RDF}rest`, next)
      n = next
    })
    return head
  }
  const deontic = new Set()
  const sparqlOut = [], residual = []

  // ── the shapes ────────────────────────────────────────────────────────────
  const isShape = (s) => g.has(s, TYPE, `${SH}NodeShape`) || g.has(s, TYPE, `${SH}PropertyShape`) || g.objects(s, `${SH}path`).length > 0
  const shapeNodes = new Set()
  for (const q of quads) {
    if (q.predicate.value === TYPE && (q.object.value === `${SH}NodeShape` || q.object.value === `${SH}PropertyShape`)) shapeNodes.add(q.subject)
    if ([`${SH}targetClass`, `${SH}targetSubjectsOf`, `${SH}targetObjectsOf`, `${SH}targetNode`, `${SH}property`, `${SH}sparql`].includes(q.predicate.value)) shapeNodes.add(q.subject)
  }
  const deactivated = (s) => g.value(s, `${SH}deactivated`) === 'true'
  const isDeontic = (s) => g.has(s, `${SH}severity`, `${SH}Warning`) || g.has(s, `${SH}severity`, `${SH}Info`)
  const isClassShape = (s) => named(s) && (g.has(s, TYPE, `${RDFS}Class`) || g.has(s, TYPE, `${OWL}Class`))
  const targetClasses = (s) => [...g.objects(s, `${SH}targetClass`), ...(isClassShape(s) ? [s] : [])].filter(named)
  const topShapes = [...new Map([...shapeNodes].map(s => [`${s.termType}:${s.value}`, s])).values()].filter(s => !deactivated(s))
  const nDeactivated = [...shapeNodes].filter(deactivated).length
  if (nDeactivated) note(`${nDeactivated} deactivated shape${nDeactivated === 1 ? ' is' : 's are'} left out.`)

  // ── classes and their hierarchy (sh:class on a class's own shape) ─────────
  const classes = new Set()
  const sups = new Map()
  for (const s of topShapes) for (const c of targetClasses(s)) {
    classes.add(c.value)
    for (const b of g.objects(s, `${SH}class`)) if (named(b)) { classes.add(b.value); if (!sups.has(c.value)) sups.set(c.value, new Set()); sups.get(c.value).add(b.value) }
  }
  const anc = (c, seen = new Set()) => { if (seen.has(c)) return seen; seen.add(c); for (const b of sups.get(c) ?? []) anc(b, seen); return seen }
  const mostGeneral = (cs) => { cs = [...new Set(cs)]; return cs.filter(c => !cs.some(d => d !== c && anc(c).has(d))) }

  // ── properties: what their shapes say ─────────────────────────────────────
  // a property shape's path: { p, inv } for p and its inverse, else null
  const pathOf = (ps) => {
    const path = g.object(ps, `${SH}path`)
    if (named(path)) return { p: path.value, inv: false }
    const inv = path && g.object(path, `${SH}inversePath`)
    if (named(inv)) return { p: inv.value, inv: true }
    return null
  }
  const uses = new Map()   // p → [{ cls, inv, shape }]
  const use = (p, u) => { if (!uses.has(p)) uses.set(p, []); uses.get(p).push(u) }
  const LITERALISH = [`${SH}datatype`, `${SH}minInclusive`, `${SH}maxInclusive`, `${SH}minExclusive`, `${SH}maxExclusive`, `${SH}minLength`, `${SH}maxLength`, `${SH}pattern`, `${SH}languageIn`, `${SH}uniqueLang`]
  const literalValues = (s) => LITERALISH.some(k => g.objects(s, k).length) || g.has(s, `${SH}nodeKind`, `${SH}Literal`)
    || g.objects(s, `${SH}in`).some(l => g.list(l).some(v => v.termType === 'Literal'))
    || g.objects(s, `${SH}hasValue`).some(v => v.termType === 'Literal')
  const iriValues = (s) => g.objects(s, `${SH}class`).length > 0 || g.has(s, `${SH}nodeKind`, `${SH}IRI`) || g.has(s, `${SH}nodeKind`, `${SH}BlankNodeOrIRI`)
  const says = (s) => g.objects(s, `${SH}path`).length && quads.some(q => q.subject.equals(s) && q.predicate.value.startsWith(SH) && q.predicate.value !== `${SH}path`
    && ![`${SH}name`, `${SH}description`, `${SH}order`, `${SH}group`].includes(q.predicate.value))
  // the property shapes of a node shape, with the classes it targets
  const propertyShapesOf = (s) => g.objects(s, `${SH}property`)
  const domains = new Map(), ranges = new Map()   // p → classes the targets state
  for (const s of topShapes) {
    const cs = targetClasses(s)
    for (const ps of propertyShapesOf(s)) {
      const pa = pathOf(ps)
      if (pa) for (const c of cs.length ? cs : [null]) use(pa.p, { cls: c?.value ?? null, inv: pa.inv, shape: ps, says: says(ps) })
    }
    for (const t of g.objects(s, `${SH}targetSubjectsOf`)) if (named(t)) use(t.value, { cls: null, inv: false, shape: s, target: 'subjects' })
    for (const t of g.objects(s, `${SH}targetObjectsOf`)) if (named(t)) use(t.value, { cls: null, inv: true, shape: s, target: 'objects' })
  }
  // only a sh:class: a statement of a property's domain (subjects) or range (objects)
  const onlyClass = (s) => {
    const ps = quads.filter(q => q.subject.equals(s) && q.predicate.value.startsWith(SH)).map(q => q.predicate.value)
      .filter(p => ![`${SH}targetSubjectsOf`, `${SH}targetObjectsOf`, `${SH}message`, `${SH}name`, `${SH}description`, `${SH}severity`].includes(p))
    return ps.length > 0 && ps.every(p => p === `${SH}class`) && g.objects(s, `${SH}class`).every(named)
  }
  for (const [p, us] of uses) for (const u of us) if (u.target && onlyClass(u.shape)) {
    const m = u.target === 'subjects' ? domains : ranges
    if (!m.has(p)) m.set(p, [])
    m.get(p).push(...g.objects(u.shape, `${SH}class`).map(t => t.value))
    u.statement = true
    for (const t of g.objects(u.shape, `${SH}class`)) classes.add(t.value)
  }
  // data or object property: what the shapes say of the values, else the data graph
  const dataProps = new Set(), objProps = new Set()
  for (const [p, us] of uses) {
    const kind = declaredKind(p)
    if (kind) { (kind === 'data' ? dataProps : objProps).add(p); continue }
    const valueShapes = us.map(u => u.target === 'objects' ? u.shape : u.target ? null : u.shape).filter(Boolean)
    const lit = valueShapes.some(literalValues), iri = valueShapes.some(iriValues) || us.some(u => u.inv && !u.target && u.cls)
    if (lit && !iri) dataProps.add(p)
    else if (iri || ranges.has(p)) objProps.add(p)
    else {
      const o = [...data, ...quads].find(q => q.predicate.value === p)?.object
      if (o?.termType === 'Literal') dataProps.add(p)
      else { objProps.add(p); if (!o) note(`Nothing says whether the values of ${local(p)} are literals: it is read as an object property.`) }
    }
  }
  // domains and ranges from the classes whose shapes say something about p
  for (const [p, us] of uses) {
    const inform = us.filter(u => !u.target && u.cls)
    const said = inform.filter(u => u.says)
    const from = (xs, inv) => xs.filter(u => u.inv === inv).map(u => u.cls)
    if (!domains.has(p)) { const d = from(said.length ? said : inform, false); const dc = mostGeneral([...d, ...inform.filter(u => u.inv).flatMap(u => g.objects(u.shape, `${SH}class`).filter(named).map(t => t.value))]); if (dc.length) domains.set(p, dc) }
    if (!ranges.has(p) && !dataProps.has(p)) {
      const r = [...inform.filter(u => !u.inv).flatMap(u => g.objects(u.shape, `${SH}class`).filter(named).map(t => t.value)), ...from(inform, true)]
      const rc = mostGeneral(r)
      if (rc.length) ranges.set(p, rc)
    }
  }
  const P = (p) => namedNode(p)
  const classOrUnion = (cs) => cs.length === 1 ? namedNode(cs[0]) : node([[`${OWL}unionOf`, list(cs.map(namedNode))]])
  for (const c of classes) add(namedNode(c), TYPE, namedNode(`${OWL}Class`))
  for (const [c, bs] of sups) for (const b of bs) from(topShapes.filter(s => targetClasses(s).some(t => t.value === c) && g.objects(s, `${SH}class`).some(t => t.value === b)), () => add(namedNode(c), `${RDFS}subClassOf`, namedNode(b)))
  for (const p of objProps) add(P(p), TYPE, namedNode(`${OWL}ObjectProperty`))
  for (const p of dataProps) add(P(p), TYPE, namedNode(`${OWL}DatatypeProperty`))
  for (const [p, cs] of domains) if (!og?.objects(p, `${RDFS}domain`).length) { const c = classOrUnion(mostGeneral(cs)); from(shapesOfUses(p), () => add(P(p), `${RDFS}domain`, c)) }
  for (const [p, cs] of ranges) if (objProps.has(p) && !og?.objects(p, `${RDFS}range`).length) { const c = classOrUnion(mostGeneral(cs)); from(shapesOfUses(p), () => add(P(p), `${RDFS}range`, c)) }

  // ── value ranges of data properties ───────────────────────────────────────
  const FACETS = ['minInclusive', 'minExclusive', 'maxInclusive', 'maxExclusive']
  // a data range for a shape's literal constraints (sh:in, facets, an sh:or of
  // one-value intervals), else null
  const dataRangeOf = (s, dt) => {
    const inList = g.object(s, `${SH}in`)
    if (inList) {
      const vs = g.list(inList)
      return vs.every(v => v.termType === 'Literal') ? node([[TYPE, namedNode(`${RDFS}Datatype`)], [`${OWL}oneOf`, list(vs)]]) : null
    }
    const or = g.object(s, `${SH}or`)
    if (or) {
      const parts = g.list(or)
      const one = (x) => { const lo = g.object(x, `${SH}minInclusive`), hi = g.object(x, `${SH}maxInclusive`); return lo && hi && lo.value === hi.value ? lo : null }
      if (parts.length && parts.every(one)) return node([[TYPE, namedNode(`${RDFS}Datatype`)], [`${OWL}oneOf`, list(parts.map(one))]])
    }
    const fs = FACETS.map(f => [f, g.object(s, SH + f)]).filter(([, v]) => v)
    if (!fs.length) return null
    const base = dt ?? fs[0][1].datatype?.value ?? `${XSD}string`
    return node([[TYPE, namedNode(`${RDFS}Datatype`)], [`${OWL}onDatatype`, namedNode(base)],
      [`${OWL}withRestrictions`, list(fs.map(([f, v]) => node([[XSD + f, v]])))]])
  }
  const hasDataRange = (s) => !!g.object(s, `${SH}in`) || FACETS.some(f => g.object(s, SH + f)) || !!g.object(s, `${SH}or`)
  const consumedRange = new Set()   // shapes whose literal constraints became a property's range
  // data properties whose values one shape names together (sh:targetObjectsOf
  // several, a SPARQL path p1|p2) share one value type: a datatype of its own,
  // named after what their local names end in ("hasApplicationProcessIdentifier",
  // "usesApplicationProcessIdentifier" → ApplicationProcessIdentifier)
  const groupOf = new Map()
  const findG = (p) => { while (groupOf.has(p) && groupOf.get(p) !== p) p = groupOf.get(p); return p }
  const join = (ps) => { ps = ps.filter(p => dataProps.has(p)); for (const p of ps.slice(1)) { const a = findG(ps[0]), b = findG(p); if (a !== b) groupOf.set(b, a) } }
  for (const s of topShapes) { const ts = g.objects(s, `${SH}targetObjectsOf`).filter(named).map(t => t.value); if (ts.length > 1) join(ts) }
  for (const q of quads) {
    if (q.predicate.value !== `${SH}select`) continue
    let parsed
    try { parsed = sparql.parse(q.object.value) } catch { continue }
    const walk = (x) => {
      if (!x || typeof x !== 'object') return
      if (x.type === 'path' && x.pathType === '|' && x.items.every(i => i.termType === 'NamedNode')) join(x.items.map(i => i.value))
      for (const v of Array.isArray(x) ? x : Object.values(x)) if (v && typeof v === 'object') walk(v)
    }
    walk(parsed.where)
  }
  const groups = new Map()
  for (const p of dataProps) { const r = findG(p); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(p) }
  const wordsOf = (p) => local(p).replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/).filter(Boolean)
  const sharedDatatypes = new Map()   // data property → datatype term
  for (const ps of groups.values()) {
    if (ps.length < 2) continue
    const ws = ps.map(wordsOf)
    let k = 0
    while (k < Math.min(...ws.map(w => w.length)) && ws.every(w => w[w.length - 1 - k].toLowerCase() === ws[0][ws[0].length - 1 - k].toLowerCase())) k++
    const base = (k ? ws[0].slice(-k) : wordsOf(ps[0]).slice(1)).map(w => w[0].toUpperCase() + w.slice(1)).join('') || 'Value'
    const dtIri = namedNode(`urn:freefbm:value:${base}`)
    add(dtIri, TYPE, namedNode(`${RDFS}Datatype`))
    add(dtIri, `${RDFS}label`, literal(base))
    const us = ps.flatMap(p => uses.get(p) ?? [])
    const dt = us.map(u => g.value(u.shape, `${SH}datatype`)).find(Boolean) ?? null
    const ranged = [...new Set(us.filter(u => u.target === 'objects' && hasDataRange(u.shape)).map(u => u.shape))]
    const r = ranged.length === 1 ? dataRangeOf(ranged[0], dt) : null
    if (r) { consumedRange.add(ranged[0]); add(dtIri, `${OWL}equivalentClass`, r) }
    else if (dt) add(dtIri, `${OWL}equivalentClass`, namedNode(dt))
    for (const p of ps) { sharedDatatypes.set(p, dtIri); from(shapesOfUses(p), () => add(P(p), `${RDFS}range`, dtIri)) }
    note(`${ps.map(local).join(', ')} share one value type, ${base}: a shape names their values together.`)
  }
  for (const p of dataProps) {
    if (sharedDatatypes.has(p)) continue
    const us = uses.get(p) ?? []
    const dt = us.map(u => g.value(u.shape, `${SH}datatype`)).find(Boolean) ?? null
    // value constraints said in one place only are the value type's range
    const ranged = us.filter(u => (u.target === 'objects' || !u.target) && hasDataRange(u.shape))
    let r = null
    if (ranged.length === 1 && (ranged[0].target === 'objects' || us.filter(u => !u.target).length === 1)) {
      r = dataRangeOf(ranged[0].shape, dt)
      if (r) consumedRange.add(ranged[0].shape)
    }
    from(shapesOfUses(p), () => { if (r) add(P(p), `${RDFS}range`, r); else if (dt) add(P(p), `${RDFS}range`, namedNode(dt)) })
  }

  // ── class expressions of shapes ───────────────────────────────────────────
  class Skip extends Error {}
  // a SPARQL constraint's query with the prefixes its sh:prefixes declare
  // (sh:declare of those nodes and of the ontologies they owl:import)
  function withPrefixes(c, select) {
    if (!select) return select
    const decl = new Map(), seen = new Set()
    const visit = (n) => {
      if (seen.has(n.value)) return
      seen.add(n.value)
      for (const d of g.objects(n, `${SH}declare`)) {
        const p = g.value(d, `${SH}prefix`), ns = g.value(d, `${SH}namespace`)
        if (p != null && ns && !decl.has(p)) decl.set(p, ns)
      }
      for (const i of g.objects(n, `${OWL}imports`)) visit(i)
    }
    for (const n of g.objects(c, `${SH}prefixes`)) visit(n)
    const own = new Set([...select.matchAll(/\bPREFIX\s+([\w.-]*):/gi)].map(m => m[1]))
    const head = [...decl].filter(([p]) => !own.has(p)).map(([p, ns]) => `PREFIX ${p}: <${ns}>`)
    return head.length ? `${head.join('\n')}\n${select}` : select
  }
  const pe = (pa) => pa.inv ? node([[`${OWL}inverseOf`, P(pa.p)]]) : P(pa.p)
  const restriction = (pa, pairs) => node([[TYPE, namedNode(`${OWL}Restriction`)], [`${OWL}onProperty`, pe(pa)], ...pairs])
  const intersect = (xs) => xs.length === 1 ? xs[0] : node([[`${OWL}intersectionOf`, list(xs)]])
  // the parts of what a node shape says of its focus node (a conjunction)
  function nodeParts(s, { top = false, focus = null, shape = s } = {}) {
    if (g.objects(s, `${SH}path`).length) return propertyParts(s, { top, focus, shape })
    const parts = []
    for (const q of quads.filter(x => x.subject.equals(s))) {
      const k = q.predicate.value, o = q.object
      if (!k.startsWith(SH)) continue
      switch (k.slice(SH.length)) {
        case 'class': parts.push(o); break
        case 'node': if (!deactivated(o)) parts.push(intersectOrThing(nodeParts(o))); break
        case 'property': if (!deactivated(o)) parts.push(...propertyParts(o, { top, focus, shape })); break
        case 'and': case 'or': case 'not': case 'xone': parts.push(opExpr(k.slice(SH.length), o)); break
        case 'hasValue': case 'in': {
          // the focus node is one of the individuals named (owl:oneOf)
          const ms = k.endsWith('hasValue') ? [o] : g.list(o)
          if (!ms.every(named)) throw new Skip('a shape that names literals or blank nodes as its focus nodes')
          parts.push(node([[`${OWL}oneOf`, list(ms)]]))
          break
        }
        case 'nodeKind': case 'closed': case 'ignoredProperties': case 'message': case 'severity': case 'name': case 'description':
        case 'targetClass': case 'targetSubjectsOf': case 'targetObjectsOf': case 'targetNode': case 'deactivated': case 'sparql': case 'order': case 'group':
        case 'prefixes': case 'select':
        case 'datatype': break
        default:
          if (LITERALISH.includes(k)) break
          throw new Skip(`the constraint sh:${k.slice(SH.length)} on a node shape`)
      }
    }
    return parts
  }
  const intersectOrThing = (xs) => xs.length ? intersect(xs) : namedNode(`${OWL}Thing`)
  // sh:and, sh:or, sh:not, sh:xone as a class expression
  function opExpr(k, o) {
    const not = (x) => node([[`${OWL}complementOf`, x]])
    if (k === 'not') return not(intersectOrThing(nodeParts(o)))
    const ms = g.list(o).map(m => intersectOrThing(nodeParts(m)))
    if (k === 'and') return intersectOrThing(ms)
    if (k === 'or') return node([[`${OWL}unionOf`, list(ms)]])
    return node([[`${OWL}unionOf`, list(ms.map((m, i) => intersect([m, ...ms.filter((_, j) => j !== i).map(not)])))]])
  }
  // what a property shape says of the focus node
  function propertyParts(ps, { top = false, focus = null, shape = ps } = {}) {
    const pa = pathOf(ps)
    if (!pa) throw new Skip('a property shape with a complex path')
    const parts = []
    const n = (k) => { const v = g.value(ps, SH + k); return v == null ? null : Number(v) }
    const min = n('minCount'), max = n('maxCount')
    if (min != null && min > 0) parts.push(restriction(pa, [[`${OWL}minCardinality`, literal(String(min), namedNode(`${XSD}nonNegativeInteger`))]]))
    if (max != null) parts.push(restriction(pa, [[`${OWL}maxCardinality`, literal(String(max), namedNode(`${XSD}nonNegativeInteger`))]]))
    // the values
    const data = dataProps.has(pa.p) && !pa.inv
    const valueParts = []
    if (data && hasDataRange(ps) && !consumedRange.has(ps)) { const r = dataRangeOf(ps, g.value(ps, `${SH}datatype`)); if (r) valueParts.push(r); else throw new Skip('a value list of individuals') }
    if (!data) {
      for (const c of g.objects(ps, `${SH}class`)) valueParts.push(c)
      for (const m of g.objects(ps, `${SH}node`)) valueParts.push(intersectOrThing(nodeParts(m)))
      for (const k of ['and', 'or', 'not', 'xone']) for (const o of g.objects(ps, SH + k)) valueParts.push(opExpr(k, o))
      const inList = g.object(ps, `${SH}in`)
      if (inList) {
        const ms = g.list(inList)
        if (!ms.every(named)) throw new Skip('a value list of literals for an object property')
        valueParts.push(node([[`${OWL}oneOf`, list(ms)]]))
      }
    }
    for (const v of valueParts) parts.push(restriction(pa, [[`${OWL}allValuesFrom`, v]]))
    const hv = g.object(ps, `${SH}hasValue`)
    if (hv) {
      if (hv.termType === 'BlankNode') throw new Skip('a value restriction to a blank node')
      parts.push(restriction(pa, [[`${OWL}hasValue`, hv]]))
    }
    const qs = g.object(ps, `${SH}qualifiedValueShape`)
    if (qs) {
      const filler = intersectOrThing(nodeParts(qs))
      const qmin = n('qualifiedMinCount'), qmax = n('qualifiedMaxCount')
      if (qmin) parts.push(restriction(pa, [[`${OWL}onClass`, filler], [`${OWL}minQualifiedCardinality`, literal(String(qmin), namedNode(`${XSD}nonNegativeInteger`))]]))
      if (qmax != null) parts.push(restriction(pa, [[`${OWL}onClass`, filler], [`${OWL}maxQualifiedCardinality`, literal(String(qmax), namedNode(`${XSD}nonNegativeInteger`))]]))
    }
    for (const k of ['equals', 'disjoint', 'lessThan', 'lessThanOrEquals']) for (const o of g.objects(ps, SH + k)) {
      if (!top || !named(o)) throw new Skip(`sh:${k} inside another shape`)
      residual.push({ kind: k, focus, p: pe(pa), q: P(o.value), deontic: isDeontic(shape), what: what(shape), shape })
    }
    // texts with their language: formulas over lang (shapeFormulas.js, languageResidual)
    if (g.value(ps, `${SH}uniqueLang`) === 'true') {
      if (!top) throw new Skip('sh:uniqueLang inside another shape')
      residual.push({ kind: 'uniqueLang', focus, p: pe(pa), deontic: isDeontic(shape), what: what(shape), shape })
    }
    for (const o of g.objects(ps, `${SH}languageIn`)) {
      if (!top) throw new Skip('sh:languageIn inside another shape')
      residual.push({ kind: 'languageIn', focus, p: pe(pa), tags: g.list(o).map(l => String(l.value).toLowerCase()), deontic: isDeontic(shape), what: what(shape), shape })
    }
    for (const k of ['pattern', 'minLength', 'maxLength', 'flags']) if (g.objects(ps, SH + k).length) leaveOut(`the string constraint sh:${k}`)
    return parts
  }
  // ── axioms ────────────────────────────────────────────────────────────────
  const SUB = `${RDFS}subClassOf`
  const axiom = (lhs, part, s) => {
    from([s], () => add(lhs, SUB, part))
    if (isDeontic(s) && part.termType === 'BlankNode') deontic.add(part.value)
  }
  const what = (s) => named(s) ? `The shape ${local(s.value)}` : 'A shape'
  for (const s of topShapes) {
    // shapes without targets of their own matter only as parts of others
    if (!targetClasses(s).length && !g.objects(s, `${SH}targetSubjectsOf`).length && !g.objects(s, `${SH}targetObjectsOf`).length && !g.objects(s, `${SH}targetNode`).length) continue
    const sel = g.objects(s, `${SH}sparql`).filter(c => !deactivated(c))
    const lhs = []
    for (const c of targetClasses(s)) lhs.push({ term: c, focus: c })
    for (const t of g.objects(s, `${SH}targetSubjectsOf`)) {
      if (!named(t)) continue
      const u = uses.get(t.value)?.find(x => x.shape.equals(s) && x.target === 'subjects')
      if (u?.statement) continue
      const r = restriction({ p: t.value, inv: false }, [[`${OWL}someValuesFrom`, namedNode(`${OWL}Thing`)]])
      lhs.push({ term: r, focus: r })
    }
    for (const t of g.objects(s, `${SH}targetObjectsOf`)) {
      if (!named(t)) continue
      const u = uses.get(t.value)?.find(x => x.shape.equals(s) && x.target === 'objects')
      if (u?.statement) continue
      if (dataProps.has(t.value)) {
        // a shape of a property's values: its range, when said once
        if (consumedRange.has(s)) continue
        if (hasDataRange(s)) {
          const r = dataRangeOf(s, g.value(s, `${SH}datatype`))
          if (r) { const d = restriction({ p: t.value, inv: false }, [[`${OWL}allValuesFrom`, r]]); axiom(restriction({ p: t.value, inv: false }, [[`${OWL}someValuesFrom`, namedNode(`${OWL}Thing`)]]), d, s); continue }
        }
        if (g.objects(s, `${SH}property`).some(ps => { const pa = pathOf(ps); return pa?.inv && pa.p === t.value })) { note(`A mandatory role of the values of ${local(t.value)} holds in the closed reading: each value is one that ${local(t.value)} gives.`); continue }
        leaveOut('a shape of the values of a data property'); continue
      }
      const r = restriction({ p: t.value, inv: true }, [[`${OWL}someValuesFrom`, namedNode(`${OWL}Thing`)]])
      lhs.push({ term: r, focus: r })
    }
    if (g.objects(s, `${SH}targetNode`).length && !sel.length) { leaveOut('a shape about named nodes (sh:targetNode)'); continue }
    if (lhs.length) {
      let parts
      try { parts = nodeParts(s, { top: true, focus: lhs[0].focus }) } catch (err) { if (!(err instanceof Skip)) throw err; leaveOut(err.message); parts = [] }
      // a class's own sh:class: the hierarchy, already written
      for (const { term } of lhs) for (const part of parts) {
        if (named(part) && targetClasses(s).some(c => c.equals(term))) continue
        axiom(term, part, s)
      }
    }
    // SPARQL constraints: keys become HasKey, the others are read later
    for (const c of sel) {
      const select = withPrefixes(c, g.value(c, `${SH}select`))
      if (!select) { leaveOut('a SPARQL constraint without sh:select'); continue }
      const focusClass = targetClasses(s)[0]?.value ?? null
      const k = keyOf(select, focusClass)
      if (k === 'roots') { note('A shape that keeps root types disjoint is left out: in FreeFBM they are disjoint anyway.'); continue }
      if (k) {
        if (isDeontic(s) || isDeontic(c)) warn(`The key of ${local(k.cls)} is deontic; it is read as a key.`)
        if (og && og.objects(k.cls, `${OWL}hasKey`).some(l => sameKey(og.list(l), k.paths))) continue
        { const l = list(k.paths.map(pe)); from([s], () => add(namedNode(k.cls), `${OWL}hasKey`, l)) }
        for (const pa of k.paths) if (!objProps.has(pa.p) && !dataProps.has(pa.p) && !declaredKind(pa.p)) { dataProps.add(pa.p); add(P(pa.p), TYPE, namedNode(`${OWL}DatatypeProperty`)) }
        continue
      }
      const onGraph = !targetClasses(s).length && g.objects(s, `${SH}targetNode`).length > 0
      if (!focusClass && !onGraph) { leaveOut('a SPARQL constraint on subjects or objects of a property'); continue }
      sparqlOut.push({ select, focus: onGraph ? null : focusClass, deontic: isDeontic(s) || isDeontic(c), what: what(s), shape: s })
    }
  }

  // ── labels and comments of classes and properties ─────────────────────────
  const vocab = new Set([...classes, ...uses.keys()])
  for (const q of quads) if (named(q.subject) && !og?.objects(q.subject.value, q.predicate.value).length && vocab.has(q.subject.value) && (classes.has(q.subject.value) || !isShape(q.subject)) && [`${RDFS}label`, `${RDFS}comment`].includes(q.predicate.value)) out.push(q)
  // the graph's name: its ontology's label, without "(shapes)"
  const ontIri = g.subjects(TYPE, `${OWL}Ontology`)[0]
  const label = ontIri && g.value(ontIri, `${RDFS}label`)
  const name = (label ?? (ontIri ? local(ontIri.value) : 'Shapes')).replace(/\s*\(shapes\)\s*$/i, '').replace(/[-_.]shapes$/i, '') || 'Shapes'
  add(namedNode(ontIri ? ontIri.value : 'urn:freefbm:shapes'), TYPE, namedNode(`${OWL}Ontology`))
  add(namedNode(ontIri ? ontIri.value : 'urn:freefbm:shapes'), `${RDFS}label`, literal(name))
  for (const [w, n] of left) warn(`Left out: ${w}${n > 1 ? ` (${n} times)` : ''}.`)
  note('The shapes graph is read as the ontology it describes: target classes are entity types, property shapes fact types, counts and value constraints constraints.')
  return { quads: out, deontic, sparql: sparqlOut, residual, log, name, origin }

  // an ontology's key (its list's terms) is the key a query says
  function sameKey(terms, paths) {
    const ks = terms.map(t => named(t) ? `${t.value}>` : `${og.value(t, `${OWL}inverseOf`)}<`)
    const ps = paths.map(pa => `${pa.p}${pa.inv ? '<' : '>'}`)
    return ks.length === ps.length && ps.every(x => ks.includes(x))
  }
  // a key query: SELECT $this ?other { ?other a C . FILTER (?other != $this) …
  // $this p ?v . ?other p ?w . FILTER (?v = ?w) … } (or one shared variable,
  // or ^p) → { cls, paths }; 'roots' for the disjointness of root types
  function keyOf(select, focusClass) {
    let q
    try { q = sparql.parse(select) } catch { return null }
    const vars = (q.variables ?? []).map(v => v.value)
    const triples = [], filters = []
    for (const w of q.where ?? []) {
      if (w.type === 'bgp') triples.push(...w.triples)
      else if (w.type === 'filter') filters.push(w.expression)
      else return null
    }
    const isVar = (t, n) => t.termType === 'Variable' && (n == null || t.value === n)
    if (vars.length === 2 && vars[0] === 'this' && triples.some(t => isVar(t.subject, 'this') && t.predicate.value === TYPE && isVar(t.object)) && triples.filter(t => t.predicate.value === TYPE).length >= 2
      && triples.every(t => isVar(t.subject, 'this') && t.predicate.value === TYPE)) return 'roots'
    if (vars.length !== 2 || vars[0] !== 'this') return null
    const other = vars[1]
    let cls = focusClass
    const eq = new Set()
    let distinct = false
    for (const f of filters) {
      const args = f.args ?? []
      if ((f.operator === '!=' || (f.operator === '!' && args[0]?.operator === 'sameterm')) && true) { distinct = true; continue }
      if (f.operator === '=' && args.every(a => a.termType === 'Variable')) { eq.add(`${args[0].value}=${args[1].value}`); eq.add(`${args[1].value}=${args[0].value}`); continue }
      if (f.operator === 'sameterm' && args.every(a => a.termType === 'Variable')) { eq.add(`${args[0].value}=${args[1].value}`); eq.add(`${args[1].value}=${args[0].value}`); continue }
      return null
    }
    if (!distinct) return null
    const paths = []
    const mine = triples.filter(t => !(t.predicate.value === TYPE && isVar(t.subject, other)))
    for (const t of triples) if (t.predicate.value === TYPE && isVar(t.subject, other) && t.object.termType === 'NamedNode') cls = t.object.value
    const at = (t, v) => isVar(t.subject, v) ? { side: 's', val: t.object } : isVar(t.object, v) ? { side: 'o', val: t.subject } : null
    const thisT = mine.filter(t => at(t, 'this')), otherT = mine.filter(t => at(t, other))
    if (thisT.length !== otherT.length || thisT.length + otherT.length !== mine.length) return null
    for (const t of thisT) {
      if (t.predicate.termType !== 'NamedNode') return null
      const a = at(t, 'this')
      const m = otherT.find(u => u.predicate.value === t.predicate.value && at(u, other).side === a.side)
      if (!m) return null
      const b = at(m, other)
      if (!(a.val.termType === 'Variable' && b.val.termType === 'Variable' && (a.val.value === b.val.value || eq.has(`${a.val.value}=${b.val.value}`)))) return null
      paths.push({ p: t.predicate.value, inv: a.side === 'o' })
    }
    return cls && paths.length ? { cls, paths } : null
  }
}

// importPlainShacl({ quads, data }) → importPlainOwl's { data, log, name, plain }
// for a shapes graph, data the data graph's quads (which tell data properties
// from object properties where the shapes don't)
export function importPlainShacl({ quads, data = [], asConstraints = null }) {
  const onto = shapesAsOntology(quads, { data })
  const res = importPlainOwl({ quads: onto.quads, extra: onto, asConstraints })
  res.log = res.log.map(e => ({ ...e, text: e.text.replace('a plain OWL ontology', 'a SHACL shapes graph').replace('a closed, finite reading of the ontology', 'a reading of the shapes graph') }))
  return res
}

// importPlainBoth({ ontology, shapes, data, prefixes }) → importPlainOwl's
// result for a plain OWL ontology and a plain shapes graph read together
// (stage 5d; the note's sec:plainboth): the ontology gives the vocabulary, the
// hierarchy, labels and the axioms it states, the shapes the constraints they
// state. The shapes' ontology (shapesAsOntology) is merged into the ontology:
// declarations and keys the ontology has are not repeated, a value type the
// ontology leaves as rdfs:Literal takes the datatype the shapes check
// (sh:datatype xsd:date), and what both say (a functional property and
// sh:maxCount 1) is one constraint. ontology and shapes may be the same quads
// (one file holding both).
export function importPlainBoth({ ontology, shapes, data = [], prefixes = {}, asConstraints = null }) {
  const same = ontology === shapes
  // the ontology without shapes (a file may hold both)
  const shapeNodes = new Set(ontology.filter(q => q.predicate.value.startsWith(SH) || (q.predicate.value === TYPE && q.object.value.startsWith(SH))).map(q => `${q.subject.termType}:${q.subject.value}`))
  ontology = ontology.filter(q => !q.predicate.value.startsWith(SH) && !(q.predicate.value === TYPE && q.object.value.startsWith(SH))
    && !(q.subject.termType === 'BlankNode' && shapeNodes.has(`BlankNode:${q.subject.value}`)))
  const onto = shapesAsOntology(shapes, { data, ontology })
  const og = new Graph(ontology), sg = new Graph(onto.quads)
  const named = (t) => t?.termType === 'NamedNode'
  const LIT = `${RDFS}Literal`
  const dropOnt = new Set(), dropShp = new Set(), added = []
  const k = (q) => `${q.subject.termType}:${q.subject.value} ${q.predicate.value} ${q.object.termType}:${q.object.value}`
  // data ranges: the ontology's, its rdfs:Literal made the shapes' datatype
  for (const q of onto.quads) {
    if (q.predicate.value !== `${RDFS}range` || !named(q.subject)) continue
    const p = q.subject.value
    if (!og.has(p, TYPE, `${OWL}DatatypeProperty`) && !sg.has(p, TYPE, `${OWL}DatatypeProperty`)) continue
    const os = og.objects(p, `${RDFS}range`)
    if (!os.length) continue
    dropShp.add(k(q))
    for (const o of os) {
      const oq = { subject: q.subject, predicate: q.predicate, object: o }
      // any literal, or an XML Schema type the shapes restrict (sh:in, facets): the shapes' range
      if (o.value === LIT || (o.value.startsWith(XSD) && q.object.termType === 'BlankNode')) { dropOnt.add(k(oq)); dropShp.delete(k(q)); continue }
      if (!named(o) || o.value.startsWith(XSD)) continue
      // a datatype of the ontology's own that is any literal (or an XML Schema
      // type the shapes restrict): the shapes' datatype
      const eq = og.objects(o, `${OWL}equivalentClass`)
      const r = q.object
      if (named(r) && r.value.startsWith('urn:freefbm:value:')) continue
      if (!eq.length || eq.every(e => e.value === LIT || (e.value.startsWith(XSD) && r.termType === 'BlankNode'))) {
        for (const e of eq) dropOnt.add(k({ subject: o, predicate: { value: `${OWL}equivalentClass` }, object: e }))
        added.push(quad(o, namedNode(`${OWL}equivalentClass`), r))
      }
    }
  }
  const seen = new Set()
  const merged = []
  const push = (q) => { if (q.subject.termType !== 'BlankNode' && q.object.termType !== 'BlankNode') { const x = k(q); if (seen.has(x)) return; seen.add(x) } merged.push(q) }
  for (const q of ontology) if (!dropOnt.has(k(q))) push(q)
  for (const q of [...onto.quads, ...added]) if (!dropShp.has(k(q))) push(q)
  // the shapes' own ontology header is the ontology's when there is one
  const res = importPlainOwl({ quads: merged.filter(q => !(q.subject.value === 'urn:freefbm:shapes')), prefixes, extra: { ...onto, name: undefined }, asConstraints })
  res.log = res.log.filter(e => !/^The shapes graph is read as the ontology/.test(e.text))
  const n = dedupeConstraints(res.data)
  res.log.push({ level: 'note', text: `The ${same ? 'file holds an ontology and shapes' : 'ontology is read together with its shapes'}: the ontology gives the vocabulary, hierarchy and the axioms it states, the shapes add the constraints they check${n ? ` (${n} said by both, read once)` : ''}.` })
  return res
}

// constraints, frequencies and uniqueness said twice (by an axiom and a shape)
// kept once; returns how many were dropped
function dedupeConstraints(model) {
  let n = 0
  const strip = (c) => JSON.stringify(c, (key, v) => key === 'id' || key === 'name' ? undefined : v)
  const sc = model.schema
  {
    if (Array.isArray(sc.externalConstraints)) {
      const seen = new Set()
      sc.externalConstraints = sc.externalConstraints.filter(c => { const s = strip(c); if (seen.has(s)) { n++; return false } seen.add(s); return true })
    }
    for (const f of sc.factTypes ?? []) {
      for (const key of ['internalFrequency', 'uniqueness']) {
        if (!Array.isArray(f[key])) continue
        const seen = new Set()
        f[key] = f[key].filter(c => { const s = strip(c); if (seen.has(s)) { n++; return false } seen.add(s); return true })
      }
    }
  }
  return n
}
