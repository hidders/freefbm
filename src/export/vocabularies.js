// Existing vocabularies and alignments (stage 6b of docs/logic/owl-profile.tex,
// sec:ontomode, feature 2). An element of an ontology-bound schema may be
// aligned with terms of other ontologies: el.owl.align = [{ rel, iri }], rel
// 'equivalent' (owl:equivalentClass / owl:equivalentProperty), 'sub'
// (rdfs:subClassOf / rdfs:subPropertyOf) or 'inverse' (owl:inverseOf, object
// properties only). The IRI is kept as written: a full IRI, or prefix:local
// with a prefix of the model's namespaces or a well-known one.

// Well-known prefixes (as prefix.cc gives them)
export const KNOWN_PREFIXES = {
  foaf: 'http://xmlns.com/foaf/0.1/',
  schema: 'https://schema.org/',
  dcterms: 'http://purl.org/dc/terms/',
  dc: 'http://purl.org/dc/elements/1.1/',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  prov: 'http://www.w3.org/ns/prov#',
  org: 'http://www.w3.org/ns/org#',
  vcard: 'http://www.w3.org/2006/vcard/ns#',
  dcat: 'http://www.w3.org/ns/dcat#',
  time: 'http://www.w3.org/2006/time#',
  sosa: 'http://www.w3.org/ns/sosa/',
  ssn: 'http://www.w3.org/ns/ssn/',
  geo: 'http://www.opengis.net/ont/geosparql#',
  owl: 'http://www.w3.org/2002/07/owl#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
}

export const ALIGN_RELATIONS = {
  class: [['equivalent', 'Equivalent to'], ['sub', 'Subclass of']],
  property: [['equivalent', 'Equivalent to'], ['sub', 'Sub-property of'], ['inverse', 'Inverse of']],
}

// prefix → IRI: the model's namespaces first, then the well-known ones
export function prefixTable(namespaces = []) {
  const out = new Map(Object.entries(KNOWN_PREFIXES))
  for (const n of namespaces) if (n?.prefix && n.iri) out.set(n.prefix, n.iri)
  return out
}

// The full IRI of a term as written ("foaf:Person", "<http://…>", "http://…"),
// or null when it names none.
export function expandTerm(text, namespaces = []) {
  const t = String(text ?? '').trim()
  if (!t) return null
  const angled = /^<([^<>\s]+)>$/.exec(t)
  if (angled) return angled[1]
  if (/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(t) || /^urn:\S+$/i.test(t)) return t
  const m = /^([A-Za-z][\w-]*):([A-Za-z_][\w.-]*)$/.exec(t)
  if (!m) return null
  const ns = prefixTable(namespaces).get(m[1])
  return ns ? ns + m[2] : null
}

// A full IRI written with a known prefix where one fits, else as it is.
export function compactTerm(iri, namespaces = []) {
  let best = null
  for (const [p, ns] of prefixTable(namespaces)) {
    if (!iri.startsWith(ns)) continue
    const local = iri.slice(ns.length)
    if (!/^[A-Za-z_][\w.-]*$/.test(local) || /\.$/.test(local)) continue
    if (!best || ns.length > best[1].length) best = [p, ns]
  }
  return best ? `${best[0]}:${iri.slice(best[1].length)}` : iri
}

// The alignments of an element, cleaned: [{ rel, iri }] with known relations
// and IRIs written
export function alignmentsOf(el) {
  const a = el?.owl?.align
  return Array.isArray(a) ? a.filter(x => x && ['equivalent', 'sub', 'inverse'].includes(x.rel) && typeof x.iri === 'string' && x.iri.trim()) : []
}
