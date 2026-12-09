// The closure of a data graph under the Horn part of an ontology's axioms
// (docs/logic/owl-profile.tex, Definition def:closure): OWL 2 RL
// materialisation without the rules that infer owl:sameAs (functional and
// inverse functional properties, keys, maximum cardinality 1), since the RDF
// profile reads a node as its IRI and two nodes with one key as a violation.
// What a reasoner would add beyond facts about named nodes (a node C ⊑ ∃p.D
// asks for, one of a disjunction's facts) is not added: those axioms stay
// checks.
//
// Rules applied (names of the OWL 2 RL tables): cax-sco, cax-eqc1/2,
// cls-int1/2, cls-uni, cls-svf1/2, cls-hv1/2, cls-avf, cls-oo, prp-dom,
// prp-rng, prp-spo1/2, prp-eqp1/2, prp-inv1/2, prp-symp, prp-trp. Shapes add
// nothing: SHACL checks a graph as it is.
//
// rlClosure(g, facts) → { types: Map<nodeKey, Set<classKey>>, props:
// Map<propIri, Map<subjectKey, Set<objectKey>>>, terms: Map<key, term>,
// added: number of facts added }. g is the ontology's Graph (owl.js), facts
// the stated triples (rdf:type with a class, or a property's).

import { RDF, RDFS, OWL, XSD, TYPE } from './vocab.js'

export const keyOf = (t) => t.termType === 'BlankNode' ? `_:${t.value}` : t.termType === 'Literal' ? `"${t.value}"@${t.language ?? ''}^^${t.datatype?.value ?? ''}` : t.value

export function rlClosure(g, facts, { maxRounds = 200, maxFacts = 2_000_000 } = {}) {
  const named = (t) => t?.termType === 'NamedNode'
  const terms = new Map()
  const term = (t) => { const k = keyOf(t); if (!terms.has(k)) terms.set(k, t); return k }
  // ── the rules the ontology gives ──────────────────────────────────────────
  const sub = new Map()   // class key → class keys it is below
  const edge = (a, b) => { if (a === b) return; if (!sub.has(a)) sub.set(a, new Set()); sub.get(a).add(b) }
  const ints = []         // [E, [members]]
  const svf = []          // { e, pe, filler (class key | null), data }
  const hv = []           // { e, pe, v (key) }
  const avf = []          // { e, pe, filler }
  const oneOf = []        // [E, [individual keys]]
  const dom = [], rng = []        // [pe, class key]
  const spo = [], chains = []     // [pe, pe], [[pe…], pe]
  const sym = [], trans = []      // [pe]
  // a property expression: { p, inv }
  const pexpr = (t) => {
    if (named(t)) return { p: t.value, inv: false }
    const i = t && g.object(t, `${OWL}inverseOf`)
    return named(i) ? { p: i.value, inv: true } : null
  }
  const isDataRange = (t) => named(t) ? (t.value.startsWith(XSD) || t.value === `${RDFS}Literal` || g.has(t, TYPE, `${RDFS}Datatype`))
    : !!(g.object(t, `${OWL}onDatatype`) || g.object(t, `${OWL}withRestrictions`) || (g.object(t, `${OWL}oneOf`) && g.list(g.object(t, `${OWL}oneOf`))[0]?.termType === 'Literal'))
  const ck = (t) => keyOf(t)
  const THING = `${OWL}Thing`
  const seenExpr = new Set()
  // a class expression's own rules (each blank node once)
  const expr = (t) => {
    if (!t || named(t)) return
    const k = ck(t)
    if (seenExpr.has(k)) return
    seenExpr.add(k)
    const io = g.object(t, `${OWL}intersectionOf`), uo = g.object(t, `${OWL}unionOf`), oo = g.object(t, `${OWL}oneOf`)
    if (io) { const ms = g.list(io); ints.push([k, ms.map(ck)]); for (const m of ms) { edge(k, ck(m)); expr(m) } }
    if (uo) for (const m of g.list(uo)) { edge(ck(m), k); expr(m) }
    if (oo) { const ms = g.list(oo).filter(m => m.termType !== 'Literal'); if (ms.length) oneOf.push([k, ms.map(term)]) }
    const pe = pexpr(g.object(t, `${OWL}onProperty`))
    if (!pe) return
    const s = g.object(t, `${OWL}someValuesFrom`), a = g.object(t, `${OWL}allValuesFrom`), v = g.object(t, `${OWL}hasValue`)
    if (s) { const data = isDataRange(s); svf.push({ e: k, pe, filler: s.value === THING ? null : ck(s), data, dt: data && named(s) ? s.value : null }); if (!data) expr(s) }
    if (a && !isDataRange(a)) { avf.push({ e: k, pe, filler: ck(a) }); expr(a) }
    if (v) hv.push({ e: k, pe, v: term(v) })
    // a minimum cardinality of 1 without a class is an existential
    const minc = g.value(t, `${OWL}minCardinality`) ?? g.value(t, `${OWL}minQualifiedCardinality`)
    if (minc != null && Number(minc) >= 1 && !g.object(t, `${OWL}onClass`) && !g.object(t, `${OWL}onDataRange`)) svf.push({ e: k, pe, filler: null, data: false })
  }
  for (const q of g.quads) {
    const p = q.predicate.value, s = q.subject, o = q.object
    if (p === `${RDFS}subClassOf`) { edge(ck(s), ck(o)); expr(s); expr(o) }
    else if (p === `${OWL}equivalentClass`) { edge(ck(s), ck(o)); edge(ck(o), ck(s)); expr(s); expr(o) }
    else if (p === `${OWL}disjointUnionOf`) for (const m of g.list(o)) { edge(ck(m), ck(s)); expr(m) }
    else if (p === `${RDFS}domain`) { const pe = pexpr(s); if (pe) { dom.push([pe, ck(o)]); expr(o) } }
    else if (p === `${RDFS}range`) { const pe = pexpr(s); if (pe && !isDataRange(o)) { rng.push([pe, ck(o)]); expr(o) } }
    else if (p === `${RDFS}subPropertyOf`) { const a = pexpr(s), b = pexpr(o); if (a && b) spo.push([a, b]) }
    else if (p === `${OWL}equivalentProperty`) { const a = pexpr(s), b = pexpr(o); if (a && b) spo.push([a, b], [b, a]) }
    else if (p === `${OWL}inverseOf` && named(s) && named(o)) { spo.push([{ p: s.value, inv: false }, { p: o.value, inv: true }], [{ p: o.value, inv: false }, { p: s.value, inv: true }]) }
    else if (p === `${OWL}propertyChainAxiom`) { const head = pexpr(s), parts = g.list(o).map(pexpr); if (head && parts.length && parts.every(Boolean)) chains.push([parts, head]) }
    else if (p === TYPE && o.value === `${OWL}SymmetricProperty`) { const pe = pexpr(s); if (pe) sym.push(pe) }
    else if (p === TYPE && o.value === `${OWL}TransitiveProperty`) { const pe = pexpr(s); if (pe) trans.push(pe) }
  }
  // ── the population ────────────────────────────────────────────────────────
  const types = new Map(), props = new Map()
  let size = 0, added = 0, stated = true
  const addType = (n, c) => {
    if (c === THING) return false
    let s = types.get(n)
    if (!s) types.set(n, s = new Set())
    if (s.has(c)) return false
    s.add(c); size++; if (!stated) added++
    return true
  }
  const addFact = (p, a, b) => {
    let m = props.get(p)
    if (!m) props.set(p, m = new Map())
    let s = m.get(a)
    if (!s) m.set(a, s = new Set())
    if (s.has(b)) return false
    s.add(b); size++; if (!stated) added++
    return true
  }
  const isLit = (k) => k.startsWith('"')
  // the pairs of a property expression
  const pairs = (pe) => {
    const m = props.get(pe.p)
    const out = []
    if (m) for (const [a, bs] of m) for (const b of bs) out.push(pe.inv ? [b, a] : [a, b])
    return out
  }
  const putPair = (pe, a, b) => pe.inv ? (!isLit(a) && addFact(pe.p, b, a)) : (!isLit(a) && addFact(pe.p, a, b))
  for (const q of facts) {
    if (q.predicate.value === TYPE) addType(term(q.subject), keyOf(q.object))
    else { term(q.object); addFact(q.predicate.value, term(q.subject), keyOf(q.object)) }
  }
  stated = false
  // cls-oo: the individuals an enumeration lists are in it
  for (const [e, ms] of oneOf) for (const m of ms) addType(m, e)
  let truncated = false
  for (let round = 0; round < maxRounds; round++) {
    const before = size
    // classes: cax-sco/eqc, cls-int2, cls-uni (through edges), cls-int1
    for (const [n, cs] of types) {
      const stack = [...cs]
      while (stack.length) { const c = stack.pop(); for (const d of sub.get(c) ?? []) if (addType(n, d)) stack.push(d) }
      for (const [e, ms] of ints) if (!cs.has(e) && ms.every(m => m === THING || cs.has(m))) { addType(n, e); for (const d of sub.get(e) ?? []) addType(n, d) }
    }
    // cls-hv1, cls-avf (from class membership)
    for (const { e, pe, v } of hv) for (const [n, cs] of types) if (cs.has(e)) putPair(pe, n, v)
    for (const { e, pe, filler } of avf) for (const [a, b] of pairs(pe)) if (!isLit(b) && types.get(a)?.has(e)) addType(b, filler)
    // properties: prp-spo1, prp-eqp, prp-inv, prp-symp, prp-trp, prp-spo2
    for (const [a, b] of spo) for (const [x, y] of pairs(a)) putPair(b, x, y)
    for (const pe of sym) for (const [x, y] of pairs(pe)) putPair(pe, y, x)
    for (const pe of trans) {
      const next = new Map()
      for (const [x, y] of pairs(pe)) { if (!next.has(x)) next.set(x, []); next.get(x).push(y) }
      for (const x of next.keys()) {
        const seen = new Set(), stack = [...next.get(x)]
        while (stack.length) { const y = stack.pop(); if (seen.has(y)) continue; seen.add(y); putPair(pe, x, y); for (const z of next.get(y) ?? []) stack.push(z) }
      }
    }
    for (const [parts, head] of chains) {
      let front = new Map()   // start → ends so far
      for (const [x, y] of pairs(parts[0])) { if (!front.has(x)) front.set(x, new Set()); front.get(x).add(y) }
      for (const pe of parts.slice(1)) {
        const step = new Map()
        for (const [x, y] of pairs(pe)) { if (!step.has(x)) step.set(x, []); step.get(x).push(y) }
        const nf = new Map()
        for (const [x, ys] of front) for (const y of ys) for (const z of step.get(y) ?? []) { if (!nf.has(x)) nf.set(x, new Set()); nf.get(x).add(z) }
        front = nf
      }
      for (const [x, zs] of front) for (const z of zs) putPair(head, x, z)
    }
    // prp-dom, prp-rng
    for (const [pe, c] of dom) for (const [x] of pairs(pe)) if (!isLit(x)) addType(x, c)
    for (const [pe, c] of rng) for (const [, y] of pairs(pe)) if (!isLit(y)) addType(y, c)
    // cls-svf1/2, cls-hv2
    for (const { e, pe, filler, data, dt } of svf) for (const [x, y] of pairs(pe)) {
      if (isLit(x)) continue
      if (filler === null) { addType(x, e); continue }
      if (data) { if (!dt || dt === `${RDFS}Literal` || (isLit(y) && y.endsWith(`^^${dt}`))) addType(x, e); continue }
      if (types.get(y)?.has(filler)) addType(x, e)
    }
    for (const { e, pe, v } of hv) for (const [x, y] of pairs(pe)) if (y === v && !isLit(x)) addType(x, e)
    if (size === before) break
    if (size > maxFacts) { truncated = true; break }
  }
  return { types, props, terms, added, truncated }
}

export const RDF_NIL = `${RDF}nil`
