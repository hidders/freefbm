// IRIs of the vocabularies the RDF profile reads.
export const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
export const RDFS = 'http://www.w3.org/2000/01/rdf-schema#'
export const OWL = 'http://www.w3.org/2002/07/owl#'
export const XSD = 'http://www.w3.org/2001/XMLSchema#'
export const SH = 'http://www.w3.org/ns/shacl#'
export const SKOS = 'http://www.w3.org/2004/02/skos/core#'
export const TYPE = `${RDF}type`
export const SUB = `${RDFS}subClassOf`
export const SUBP = `${RDFS}subPropertyOf`
export const LABEL = `${RDFS}label`

// vocabularies whose terms are not classes or properties of a schema
const BUILTIN = [RDF, RDFS, OWL, XSD, SH]
export const builtin = (iri) => BUILTIN.some(n => iri.startsWith(n))
