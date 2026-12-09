// Turtle text of one axiom or one shape, for the source text an RDF schema's
// constraints keep (owlSource, src/rdf/encodingG.js). Blank nodes are written
// inline ([ … ], and ( … ) for RDF lists), IRIs with the file's prefixes.

import { RDF, RDFS, OWL, XSD, SH } from './vocab.js'

const STANDARD = { rdf: RDF, rdfs: RDFS, owl: OWL, xsd: XSD, sh: SH }
const PN_LOCAL = /^[A-Za-z_][\w-]*(?:[\w.-]*[\w-])?$/

export function termWriter(prefixes = {}) {
  const pfx = Object.entries({ ...STANDARD, ...prefixes }).filter(([, iri]) => typeof iri === 'string' && iri)
    .sort((a, b) => b[1].length - a[1].length)
  const iri = (v) => {
    for (const [p, ns] of pfx) if (v.startsWith(ns) && PN_LOCAL.test(v.slice(ns.length))) return `${p}:${v.slice(ns.length)}`
    return `<${v}>`
  }
  const literal = (t) => {
    const dt = t.datatype?.value
    if (!t.language && (dt === `${XSD}integer` && /^[+-]?\d+$/.test(t.value) || dt === `${XSD}boolean` && /^(true|false)$/.test(t.value))) return t.value
    const s = `"${t.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`
    if (t.language) return `${s}@${t.language}`
    if (!dt || dt === `${XSD}string`) return s
    return `${s}^^${iri(dt)}`
  }
  return { iri, literal }
}

// The Turtle text of the triples `top` (all with one subject, or about one
// blank node), blank nodes they reach written inline. g is a Graph (owl.js).
export function turtleOf(g, top, prefixes = {}) {
  const { iri, literal } = termWriter(prefixes)
  const MAX = 12
  const term = (t, depth, seen) => {
    if (t.termType === 'NamedNode') return t.value === `${RDF}nil` ? '()' : iri(t.value)
    if (t.termType === 'Literal') return literal(t)
    if (t.termType !== 'BlankNode') return String(t.value)
    if (depth > MAX || seen.has(t.value)) return `_:${t.value}`
    const s2 = new Set(seen).add(t.value)
    if (g.object(t, `${RDF}first`)) return `( ${g.list(t).map(x => term(x, depth + 1, s2)).join(' ')} )`
    const body = block(t, null, depth + 1, s2)
    return body ? `[ ${body} ]` : '[]'
  }
  // the predicate–object list of subject s (all its triples, or `only`)
  const block = (s, only, depth, seen) => {
    const byP = new Map()
    for (const q of only ?? g.quads.filter(q => q.subject.equals(s))) {
      if (!byP.has(q.predicate.value)) byP.set(q.predicate.value, [])
      byP.get(q.predicate.value).push(q.object)
    }
    const order = [...byP.keys()].sort((a, b) => (b === `${RDF}type`) - (a === `${RDF}type`))
    return order.map(p => `${p === `${RDF}type` ? 'a' : iri(p)} ${byP.get(p).map(o => term(o, depth, seen)).join(', ')}`).join(' ; ')
  }
  if (!top.length) return ''
  const s = top[0].subject
  if (s.termType === 'BlankNode') {
    // an axiom on a blank node (AllDisjointClasses, a general class axiom):
    // the node's own triples, then the axiom's
    const own = g.quads.filter(q => q.subject.equals(s) && !top.includes(q))
    const head = own.length ? `[ ${block(s, own, 1, new Set([s.value]))} ]` : '[]'
    return `${head} ${block(s, top, 1, new Set([s.value]))} .`
  }
  return `${iri(s.value)} ${block(s, top, 1, new Set())} .`
}

// The Turtle text of a shape: its own triples, blank nodes inline.
export function shapeTurtle(g, shape, prefixes = {}) {
  const own = g.quads.filter(q => q.subject.equals(shape))
  return turtleOf(g, own, prefixes)
}
