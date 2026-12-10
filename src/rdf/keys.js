// Keys said as formulas (an RDF schema's HasKey axioms and key shapes,
// encodingG.js): ∀x ∀x2 (∃v1 (p1(x, v1) ∧ p1(x2, v1)) ∧ … → x = x2), both
// variables of one type. In the closed reading of the profile no two nodes
// share the key (docs/logic/owl-profile.tex, sec:identification), so the
// key's properties determine the node: mapping rules over the schema may
// identify a node by them (key-safety, keysOf in mapping/mapping.js).

const conj = (n) => (n?.t === 'and' ? n.args.flatMap(conj) : [n])
const factAt = (n, x) => {
  if (n?.t !== 'fact' || n.args?.length !== 2) return null
  const i = n.args.indexOf(x)
  if (i < 0 || n.args[1 - i] === x) return null
  return { factId: n.factId, end: i, other: n.args[1 - i] }
}

// formulaKey(rule) → { typeId, parts: [{ factId, end }] } | null; end is the
// role of the keyed node in each property's fact type.
export function formulaKey(rule) {
  const vars = []
  let n = rule
  while (n?.t === 'forall') { vars.push(n.v); n = n.body }
  if (vars.length !== 2 || n?.t !== 'implies') return null
  const [x, y] = vars
  if (x.typeId !== y.typeId || n.right?.t !== 'cmp' || n.right.op !== '=') return null
  const r = n.right
  const ends = [r.left, r.right].map(a => a?.t === 'var' ? a.id : a)
  if (!(ends.includes(x.id) && ends.includes(y.id))) return null
  const parts = []
  for (const p of conj(n.left)) {
    if (p?.t !== 'exists') return null
    const b = conj(p.body)
    if (b.length !== 2) return null
    const a1 = factAt(b[0], x.id) ?? factAt(b[1], x.id), a2 = factAt(b[1], y.id) ?? factAt(b[0], y.id)
    if (!a1 || !a2 || a1.factId !== a2.factId || a1.end !== a2.end || a1.other !== p.v.id || a2.other !== p.v.id) return null
    parts.push({ factId: a1.factId, end: a1.end })
  }
  return parts.length ? { typeId: x.typeId, parts } : null
}
