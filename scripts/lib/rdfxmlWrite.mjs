// A plain RDF/XML writer for tests: one rdf:Description per triple, blank
// nodes as rdf:nodeID, literals with their datatype or language. Enough to
// read a graph back with rdfxml-streaming-parser (the import's RDF/XML path).
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string'
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const nodeId = (v) => v.replace(/[^\w]/g, '_').replace(/^(\d)/, 'b$1')
export function toRdfXml(quads) {
  const ns = new Map()
  const prefixOf = (iri) => { if (!ns.has(iri)) ns.set(iri, `n${ns.size}`); return ns.get(iri) }
  const lines = []
  for (const q of quads) {
    const m = /^(.*[#/])([A-Za-z_][\w.-]*)$/.exec(q.predicate.value)
    if (!m) throw new Error(`no QName for ${q.predicate.value}`)
    const el = `${prefixOf(m[1])}:${m[2]}`
    const subj = q.subject.termType === 'BlankNode' ? `rdf:nodeID="${nodeId(q.subject.value)}"` : `rdf:about="${esc(q.subject.value)}"`
    const o = q.object
    let prop
    if (o.termType === 'NamedNode') prop = `<${el} rdf:resource="${esc(o.value)}"/>`
    else if (o.termType === 'BlankNode') prop = `<${el} rdf:nodeID="${nodeId(o.value)}"/>`
    else if (o.language) prop = `<${el} xml:lang="${esc(o.language)}">${esc(o.value)}</${el}>`
    else if (o.datatype && o.datatype.value !== XSD_STRING) prop = `<${el} rdf:datatype="${esc(o.datatype.value)}">${esc(o.value)}</${el}>`
    else prop = `<${el}>${esc(o.value)}</${el}>`
    lines.push(`  <rdf:Description ${subj}>${prop}</rdf:Description>`)
  }
  const decl = [...ns].map(([iri, p]) => ` xmlns:${p}="${esc(iri)}"`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rdf:RDF xmlns:rdf="${RDF}"${decl}>\n${lines.join('\n')}\n</rdf:RDF>\n`
}
