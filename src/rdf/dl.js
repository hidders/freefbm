// An OWL axiom written in description logic notation (Man ≡ Person ⊓
// ∃hasSex.Male), for short labels of the constraints of an RDF schema.
// Named terms are written <iri>, which sourceLabel shortens through the
// schema's namespaces. Returns null for what it does not know.
import { RDF, RDFS, OWL, XSD, TYPE, SUB, SUBP } from './vocab.js'

const n = (t) => t.termType === 'NamedNode'
const name = (t) => t.value === `${OWL}Thing` ? '⊤' : t.value === `${OWL}Nothing` ? '⊥' : t.value.startsWith(XSD) ? `xsd:${t.value.slice(XSD.length)}` : t.value === `${RDFS}Literal` ? 'rdfs:Literal' : `<${t.value}>`
const lit = (t) => t.termType === 'Literal' ? (/^-?\d+(\.\d+)?$/.test(t.value) ? t.value : `"${t.value}"${t.language ? `@${t.language}` : ''}`) : name(t)
const FACETS = { minInclusive: '≥', maxInclusive: '≤', minExclusive: '>', maxExclusive: '<', length: 'length', minLength: 'minLength', maxLength: 'maxLength', pattern: 'pattern' }

export function dlAxiom(g, q) {
  const depth = { d: 0 }
  const prop = (t) => {
    if (n(t)) return name(t)
    const inv = g.object(t, `${OWL}inverseOf`)
    return inv ? `${prop(inv)}⁻` : null
  }
  const paren = (s, args) => args.length > 1 ? `(${s})` : s
  const ce = (t) => {
    if (!t) return null
    if (n(t)) return name(t)
    if (depth.d++ > 30) return null
    try {
      const list = (p) => { const l = g.object(t, p); return l ? g.list(l) : null }
      let ms
      if ((ms = list(`${OWL}intersectionOf`))) { const a = ms.map(inner); return a.includes(null) ? null : a.join(' ⊓ ') }
      if ((ms = list(`${OWL}unionOf`))) { const a = ms.map(inner); return a.includes(null) ? null : a.join(' ⊔ ') }
      if ((ms = list(`${OWL}oneOf`))) return `{${ms.map(lit).join(', ')}}`
      const c = g.object(t, `${OWL}complementOf`) ?? g.object(t, `${OWL}datatypeComplementOf`)
      if (c) { const s = inner(c); return s && `¬${s}` }
      const dt = g.object(t, `${OWL}onDatatype`)
      if (dt) {
        const rs = g.list(g.object(t, `${OWL}withRestrictions`) ?? { value: `${RDF}nil`, termType: 'NamedNode' })
        const fs = rs.flatMap(r => Object.entries(FACETS).map(([f, sym]) => { const v = g.object(r, XSD + f); return v ? `${sym} ${lit(v)}` : null }).filter(Boolean))
        return `${name(dt)}[${fs.join(', ')}]`
      }
      const p = g.object(t, `${OWL}onProperty`)
      if (!p) return null
      const pp = prop(p)
      if (!pp) return null
      let f
      if ((f = g.object(t, `${OWL}someValuesFrom`))) return `∃${pp}.${inner(f)}`
      if ((f = g.object(t, `${OWL}allValuesFrom`))) return `∀${pp}.${inner(f)}`
      if ((f = g.object(t, `${OWL}hasValue`))) return `∃${pp}.{${lit(f)}}`
      if (g.object(t, `${OWL}hasSelf`)) return `∃${pp}.Self`
      const filler = g.object(t, `${OWL}onClass`) ?? g.object(t, `${OWL}onDataRange`)
      for (const [k, sym] of [['minCardinality', '≥'], ['maxCardinality', '≤'], ['cardinality', '='], ['minQualifiedCardinality', '≥'], ['maxQualifiedCardinality', '≤'], ['qualifiedCardinality', '=']]) {
        const v = g.object(t, OWL + k)
        if (v) return `${sym}${v.value} ${pp}${filler ? `.${inner(filler)}` : ''}`
      }
      return null
    } finally { depth.d-- }
  }
  // a part inside another expression: in brackets when it has operators
  const inner = (t) => { const s = ce(t); return s && (/ [⊓⊔] /.test(s) ? `(${s})` : s) }
  const s = q.subject, o = q.object, p = q.predicate.value
  const cls = (t) => (n(t) ? name(t) : ce(t))
  const two = (a, op, b) => a && b ? `${a} ${op} ${b}` : null
  const members = () => g.list(o).map(cls)
  const all = (xs, f) => xs.includes(null) ? null : f(xs)
  switch (p) {
    case SUB: return two(cls(s), '⊑', cls(o))
    case `${OWL}equivalentClass`: return two(cls(s), '≡', cls(o))
    case `${OWL}intersectionOf`: { const a = members(); return all(a, x => `${cls(s)} ≡ ${x.join(' ⊓ ')}`) }
    case `${OWL}unionOf`: { const a = members(); return all(a, x => `${cls(s)} ≡ ${x.join(' ⊔ ')}`) }
    case `${OWL}oneOf`: return `${cls(s)} ≡ {${g.list(o).map(lit).join(', ')}}`
    case `${OWL}disjointWith`: return two(`${cls(s)} ⊓ ${cls(o)}`, '⊑', '⊥')
    case `${OWL}disjointUnionOf`: { const a = members(); return all(a, x => `${cls(s)} ≡ ${x.join(' ⊔ ')}, disjoint`) }
    case `${OWL}members`: {
      const a = g.list(o).map(t => g.has(s, TYPE, `${OWL}AllDisjointClasses`) ? cls(t) : prop(t))
      return all(a, x => `Disjoint(${x.join(', ')})`)
    }
    case `${RDFS}domain`: return two(`∃${prop(s)}.⊤`, '⊑', cls(o))
    case `${RDFS}range`: return two('⊤', '⊑', `∀${prop(s)}.${cls(o)}`)
    case SUBP: return two(prop(s), '⊑', prop(o))
    case `${OWL}equivalentProperty`: return two(prop(s), '≡', prop(o))
    case `${OWL}inverseOf`: return two(prop(s), '≡', `${prop(o)}⁻`)
    case `${OWL}propertyDisjointWith`: return `Disjoint(${prop(s)}, ${prop(o)})`
    case `${OWL}propertyChainAxiom`: { const a = g.list(o).map(prop); return all(a, x => `${x.join(' ∘ ')} ⊑ ${prop(s)}`) }
    case `${OWL}hasKey`: { const a = g.list(o).map(prop); return all(a, x => `HasKey(${cls(s)}; ${x.join(', ')})`) }
    case TYPE: {
      const k = o.value.startsWith(OWL) ? o.value.slice(OWL.length) : null
      const ch = { FunctionalProperty: 'Functional', InverseFunctionalProperty: 'InverseFunctional', TransitiveProperty: 'Transitive', SymmetricProperty: 'Symmetric', AsymmetricProperty: 'Asymmetric', ReflexiveProperty: 'Reflexive', IrreflexiveProperty: 'Irreflexive' }[k]
      return ch ? `${ch}(${prop(s)})` : null
    }
    default: return null
  }
}
