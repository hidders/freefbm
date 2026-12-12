// The two forms of formula that say what SHACL's language components say
// about the values of a binary fact type F(x, v) whose values are texts with
// their language (rdf:langString; owl-profile.tex, feature 6):
//   at most one value per language (sh:uniqueLang)
//     ∀x ∀v ∀w (F(x, v) ∧ F(x, w) ∧ lang(v) ≈ lang(w) → v ≈ w)
//   each value in one of a list of languages (sh:languageIn)
//     ∀x ∀v (F(x, v) → langMatches(lang(v), 't₁') ∨ … ∨ langMatches(lang(v), 'tₙ'))
// languageForm(formula) reads a formula (as formalise gives it: variables
// are objects, quantifiers hold lists of them) as one of them:
// { kind: 'uniqueLang' | 'languageIn', factId, x: the position of x, tags },
// or null. The OWL export writes these as SHACL Core and the import reads
// them back as formula constraints.

export function languageForm(formula) {
  const vs = []
  let body = formula
  while (body?.t === 'forall') { vs.push(...(body.vars ?? [body.v])); body = body.body }
  if (body?.t !== 'implies') return null
  const L = body.left?.t === 'and' ? body.left.args : [body.left]
  const facts = L.filter(a => a?.t === 'fact'), rest = L.filter(a => a?.t !== 'fact')
  if (!facts.length || facts.some(a => a.factId !== facts[0].factId || a.args?.length !== 2)) return null
  // x: the argument every fact atom shares (either, for one atom)
  const pos = [0, 1].filter(i => facts.every(a => a.args[i] === facts[0].args[i]))
  for (const i of pos) {
    const x = facts[0].args[i], vals = facts.map(a => a.args[1 - i])
    if (vs.length !== 1 + vals.length || !vs.includes(x) || !vals.every(v => vs.includes(v) && v !== x) || new Set(vals).size < vals.length) continue
    const langOf = (t, v) => t?.t === 'fn' && t.op === 'lang' && t.args?.[0] === v
    const R = body.right
    if (facts.length === 2 && rest.length === 1) {
      const [a, b] = vals, c = rest[0]
      const same = c.t === 'vcmp' && c.op === '≈' && ((langOf(c.left, a) && langOf(c.right, b)) || (langOf(c.left, b) && langOf(c.right, a)))
      const equal = R?.t === 'vcmp' && R.op === '≈' && ((R.left === a && R.right === b) || (R.left === b && R.right === a))
      if (same && equal) return { kind: 'uniqueLang', factId: facts[0].factId, x: i }
    }
    if (facts.length === 1 && !rest.length) {
      const tags = []
      let ok = true
      for (const d of R?.t === 'or' ? R.args : [R]) {
        if (d?.t !== 'dpred' || d.op !== 'langMatches' || !langOf(d.args?.[0], vals[0]) || d.args[1]?.t !== 'const') { ok = false; break }
        tags.push(String(d.args[1].text).trim().toLowerCase())
      }
      if (ok && tags.length) return { kind: 'languageIn', factId: facts[0].factId, x: i, tags }
    }
  }
  return null
}
