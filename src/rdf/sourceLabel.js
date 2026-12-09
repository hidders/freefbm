// Short labels for the constraints of an RDF schema: the axiom or shape a
// constraint keeps as owlSource, on one line, with IRIs written prefix:local
// through the schema's namespaces (else their local name), so problem
// messages say which axiom broke. IRIs in counterexamples the same way.

const localOf = (iri) => iri.replace(/^.*[#/]/, '') || iri

// prefix:local for an IRI in one of the namespaces (local alone in the
// default one, dflt its id), else the local name
export function shortIri(iri, namespaces = [], dflt = null) {
  let best = null
  for (const ns of namespaces) {
    if (ns?.iri && ns.prefix && iri.startsWith(ns.iri) && iri.length > ns.iri.length && (!best || ns.iri.length > best.iri.length)) best = ns
  }
  return best ? (best.id === dflt ? iri.slice(best.iri.length) : `${best.prefix}:${iri.slice(best.iri.length)}`) : localOf(iri)
}

// every <iri> and bare http(s) IRI of a text written short
export function shortIris(text, namespaces = [], dflt = null) {
  return String(text)
    .replace(/<([^<>\s]+)>/g, (_, iri) => shortIri(iri, namespaces, dflt))
    .replace(/\bhttps?:\/\/[^\s,()[\]'"]+/g, (iri) => shortIri(iri, namespaces, dflt))
}

// the first source of a constraint on one line, at most max characters
export function sourceLabel(src, namespaces = [], max = 100, dflt = null) {
  const text = src?.dl ?? src?.text
  if (!text) return null
  const first = String(text).split('\n').find(l => l.trim()) ?? ''
  let s = shortIris(first, namespaces, dflt).replace(/\s+/g, ' ').replace(/\s*\.\s*$/, '').trim()
  if (s.length > max) s = `${s.slice(0, max - 1).trimEnd()}…`
  const more = String(text).split('\n').filter(l => l.trim()).length > 1 ? ' (and other sources)' : ''
  return `${s}${more}`
}

// "The axiom …" / "The shape …", for messages about a constraint
export function constraintLabel(c, namespaces = [], dflt = null) {
  const src = c?.owlSource
  const label = sourceLabel(src, namespaces, 100, dflt)
  if (!label) return null
  const what = src.kind === 'shape' ? 'shape' : src.kind === 'both' ? 'axiom and shape' : 'axiom'
  return c.name ? `The ${what} ${c.name} (${label})` : `The ${what} ${label}`
}
