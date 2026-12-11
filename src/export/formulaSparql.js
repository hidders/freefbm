// SPARQL for formulas of FBM logic, for the SHACL shapes of the OWL export
// (docs/logic/owl-export.tex, section "Constraints as SPARQL").
//
// formulaShapes(formula, ctx) writes a closed formula (a constraint's entry
// formula, as formalise gives it) as SHACL-SPARQL: a list of queries
// { focus, select } whose solutions are the violations. A formula that is a
// conjunction gives one query per conjunct. A conjunct ∀x̄ (A → B) whose
// first variable is an instance of a class is checked on that class's
// instances (focus: the class, $this = x₁): its query returns each x₁ for
// which some x̄ meets A and not B. Any other conjunct is checked once on the
// graph (focus: null, the shapes' fixed node shape:Graph): its query returns
// $this when the conjunct is false.
//
// The data graph is read as it is (no inference), as the export's validity
// notion says, and through the export's own vocabulary, which `ctx` gives:
//
//   ctx.full(iri)                 a prefixed IRI (:Person) written in full
//   ctx.classOf(typeId)           the class of an entity type or objectified
//                                 fact type, or null
//   ctx.valueProps(typeId)        for a value type, the properties whose
//                                 objects are its values (a value type's
//                                 population is what the graph uses: F3),
//                                 or null when typeId is no value type
//   ctx.datatype(typeId)          the XML Schema datatype of a value type's
//                                 literals (xsd:integer, …), or null
//   ctx.fact(factId)              how a fact type is written: { mode:
//                                 'unary' | 'flag' | 'property' | 'reified', cls, p,
//                                 subj, obj, rho[], players[] }, or null when
//                                 it is not exported (a fully derived one)
//   ctx.below(sub, sup)           whether type sub is sup or a subtype of it
//
// Fact atoms become triple patterns: a unary ?x a U, a binary written as a
// property ?s p ?o, a reified fact type a node ?r with one triple per role,
// a link fact type F_il_i(d, x) the triple d ρ_i x. Quantifiers become
// EXISTS and NOT EXISTS (∀x̄ (A → B) as NOT EXISTS { A FILTER (!B) }), the
// positive atoms of a conjunction bind its variables, and a variable that no
// atom binds is bound by its type (rdf:type, or a value at a role of its
// value type). Counting quantifiers are unfolded: ∃^{≥n} x̄ φ is n copies of
// φ with pairwise different x̄, so n is kept small (MAX_COUNT). A transitive
// closure whose step is one fact type between its two variables is a
// property path (p+, p*, or ^ρ_i/ρ_j through a reified node). Data terms are
// SPARQL expressions; a value comparison or data predicate whose term has no
// value (an error in SPARQL) is false, as in FBM logic.
//
// What it cannot write (aggregates, closures over other steps or tuples,
// some data operators, types or fact types that are not exported) raises
// Unsupported with the reason; the export then lists the constraint as not
// checked.

import { splitLangString } from '../utils/datatypeValues.js'

export class Unsupported extends Error {}
const no = (why) => { throw new Unsupported(why) }

export const MAX_COUNT = 6

// SPARQL operators of the value comparisons
const VCMP = { '≈': '=', '≉': '!=', '<': '<', '≤': '<=', '>': '>', '≥': '>=' }
const XSD_DOUBLE = '<http://www.w3.org/2001/XMLSchema#double>'
const NUM_TEST = (x) => `REGEX(STR(${x}), '^[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)?$')`
const NUMERIC = new Set(['xsd:integer', 'xsd:decimal', 'xsd:double', 'xsd:float'])

// data operators that SPARQL 1.1 has
const OPS = {
  add: (a) => `(${a[0]} + ${a[1]})`, sub: (a) => `(${a[0]} - ${a[1]})`, mul: (a) => `(${a[0]} * ${a[1]})`,
  div: (a) => `(${a[0]} / ${a[1]})`, neg: (a) => `(- ${a[0]})`, abs: (a) => `ABS(${a[0]})`,
  floor: (a) => `FLOOR(${a[0]})`, ceiling: (a) => `CEIL(${a[0]})`,
  roundInt: (a) => `ROUND(${a[0]})`,
  concat: (a) => `CONCAT(${a.map(x => `STR(${x})`).join(', ')})`, length: (a) => `STRLEN(STR(${a[0]}))`,
  substring: (a) => a.length === 3 ? `SUBSTR(STR(${a[0]}), ${a[1]}, ${a[2]})` : `SUBSTR(STR(${a[0]}), ${a[1]})`,
  upper: (a) => `UCASE(STR(${a[0]}))`, lower: (a) => `LCASE(STR(${a[0]}))`,
  year: (a) => `YEAR(${a[0]})`, month: (a) => `MONTH(${a[0]})`, day: (a) => `DAY(${a[0]})`,
  hour: (a) => `HOURS(${a[0]})`, minute: (a) => `MINUTES(${a[0]})`, second: (a) => `SECONDS(${a[0]})`,
  // a text's language in lower case, as FreeFBM reads language tags
  lang: (a) => `LCASE(LANG(${a[0]}))`, textOf: (a) => `STR(${a[0]})`, withLang: (a) => `STRLANG(STR(${a[0]}), STR(${a[1]}))`,
}
const PREDS = {
  startsWith: (a) => `STRSTARTS(STR(${a[0]}), STR(${a[1]}))`, endsWith: (a) => `STRENDS(STR(${a[0]}), STR(${a[1]}))`,
  contains: (a) => `CONTAINS(STR(${a[0]}), STR(${a[1]}))`,
  langMatches: (a) => `LANGMATCHES(${a[0]}, STR(${a[1]}))`,
}

// A SPARQL string literal, in single quotes (so that the query can sit in a
// Turtle long string, which is delimited by """).
const sparqlString = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`

// The pieces of SPARQL that formulas are written with, over the export's
// vocabulary (ctx, above).
function writer(ctx) {
  let n = 0
  const fresh = (stem = 'v') => `?${stem}${++n}`
  const full = ctx.full

  // ── terms ─────────────────────────────────────────────────────────────────
  const isVar = (t) => t && typeof t === 'object' && !t.t
  const nameOf = (v, env) => env.get(v) ?? no('a variable is used outside its quantifier')
  // the datatype a term's values have, for reading a constant beside it
  const sortOf = (t) => {
    if (isVar(t)) return ctx.datatype(t.typeId)
    if (t?.t === 'fn') return ['length', 'year', 'month', 'day', 'hour', 'minute', 'roundInt', 'floor', 'ceiling'].includes(t.op) ? 'xsd:integer'
      : ['concat', 'substring', 'upper', 'lower', 'lang', 'textOf'].includes(t.op) ? 'xsd:string' : t.op === 'withLang' ? 'rdf:langString'
      : (t.args ?? []).map(sortOf).find(Boolean) ?? null
    if (t?.t === 'ite') return sortOf(t.then) ?? sortOf(t.else)
    return null
  }
  const constant = (c, dt) => {
    const text = String(c.text ?? '').trim()
    if (dt === 'xsd:boolean') {
      if (/^(true|yes|1)$/i.test(text)) return 'true'
      if (/^(false|no|0)$/i.test(text)) return 'false'
    }
    if (NUMERIC.has(dt) || (!dt && !c.quoted)) {
      if (/^[+-]?\d+$/.test(text)) return text
      if (/^[+-]?(\d+\.\d*|\.\d+)$/.test(text)) return text
      if (/^[+-]?(\d+(\.\d*)?|\.\d+)[eE][+-]?\d+$/.test(text)) return text
    }
    if (dt === 'rdf:langString') {
      const l = splitLangString(text)
      if (l) return `${sparqlString(l.text)}@${l.lang}`
    }
    if (dt && dt !== 'xsd:string') return `${sparqlString(text)}^^${full(dt)}`
    return sparqlString(c.text ?? '')
  }
  const term = (t, env, dt = null) => {
    if (isVar(t)) {
      if (!ctx.valueProps(t.typeId)) no('a value comparison over an entity type')
      return nameOf(t, env)
    }
    switch (t?.t) {
      case 'const': return constant(t, dt)
      case 'fn': {
        const f = OPS[t.op] ?? no(`the data operator ${t.op}`)
        const s = sortOf(t)
        return f((t.args ?? []).map(a => term(a, env, sortOf(a) ?? s)))
      }
      case 'ite': return `IF(${cond(t.cond, env)}, ${term(t.then, env, dt)}, ${term(t.else, env, dt)})`
      case 'agg': return no('an aggregate')
      default: return no(`the term ${t?.t}`)
    }
  }

  // ── atoms as triple patterns ──────────────────────────────────────────────
  const factPattern = (a, env) => {
    const args = a.args.map(v => nameOf(v, env))
    const link = /^(.*)_il_(\d+)$/.exec(String(a.factId))
    if (link) {
      const fi = ctx.fact(link[1])
      if (fi?.mode !== 'reified') no('a link fact type of a fact type that is not reified')
      return `${args[0]} ${full(fi.rho[Number(link[2])])} ${args[1]} .`
    }
    const fi = ctx.fact(a.factId) ?? no('a fact type that is not exported (fully derived)')
    if (fi.mode === 'unary') return `${args[0]} a ${full(fi.cls)} .`
    if (fi.mode === 'flag') return `${args[0]} ${full(fi.p)} true .`
    if (fi.mode === 'property') return `${args[fi.subj]} ${full(fi.p)} ${args[fi.obj]} .`
    const r = fresh('r')
    return fi.rho.map((p, i) => `${r} ${full(p)} ${args[i]} .`).join(' ')
  }
  const typePattern = (typeId, x) => {
    const cls = ctx.classOf(typeId)
    if (cls) return `${x} a ${full(cls)} .`
    const props = ctx.valueProps(typeId)
    if (!props) return no('a type that is not exported (fully derived)')
    if (!props.length) return `FILTER (false)`   // no values in the graph (SHACL-SPARQL allows no VALUES)
    return `[] ${props.map(full).join('|')} ${x} .`
  }
  // the player of role i of an atom's fact type, to tell whether the atom
  // already says a variable's type (domains and ranges are shapes of their own)
  const playerAt = (a, i) => {
    const link = /^(.*)_il_(\d+)$/.exec(String(a.factId))
    if (link) { const fi = ctx.fact(link[1]); return i === 0 ? link[1] : fi?.players?.[Number(link[2])] }
    return ctx.fact(a.factId)?.players?.[i]
  }
  const typesOf = (v) => v.typeIds ?? [v.typeId]

  // ── binding variables: positive atoms first, then the types no atom says ──
  // conjuncts of φ, with the ∃ inside them taken out (their variables are
  // fresh, so this keeps the meaning)
  const flatten = (f, env, vars, out) => {
    if (f.t === 'and') { for (const g of f.args) flatten(g, env, vars, out); return }
    if (f.t === 'exists') {
      for (const v of f.vars) { env.set(v, fresh()); vars.push(v) }
      flatten(f.body, env, vars, out)
      return
    }
    if (f.t === 'true') return
    out.push(f)
  }
  const bind = (vars, f, env) => {
    const allVars = [...vars]
    const parts = []
    if (f) flatten(f, env, allVars, parts)
    const atoms = parts.filter(p => p.t === 'fact' || p.t === 'type')
    const rest = parts.filter(p => !(p.t === 'fact' || p.t === 'type'))
    const lines = atoms.map(a => a.t === 'fact' ? factPattern(a, env) : typePattern(a.typeId, nameOf(a.arg, env)))
    for (const v of allVars) {
      for (const t of typesOf(v)) {
        const said = atoms.some(a => a.t === 'type' ? a.arg === v && ctx.below(a.typeId, t)
          : a.args.some((x, i) => x === v && ctx.below(playerAt(a, i), t)))
        if (!said) lines.push(typePattern(t, nameOf(v, env)))
      }
    }
    if (rest.length) lines.push(`FILTER (${rest.map(r => cond(r, env)).join(' && ')})`)
    return lines.join(' ')
  }
  const withVars = (env, vars) => { const e = new Map(env); for (const v of vars) e.set(v, fresh()); return e }

  // ── formulas as boolean expressions ───────────────────────────────────────
  const paren = (s) => /^(true|false|\?[\w]+|\$this)$/.test(s) || (/^(EXISTS|NOT EXISTS|COALESCE|sameTerm|!sameTerm) ?[({]/.test(s) && closesAtEnd(s)) ? s : `(${s})`
  const neg = (s) => /^!(EXISTS|NOT EXISTS|sameTerm|\()/.test(s) && closesAtEnd(s.slice(1)) ? s.slice(1).replace(/^\((.*)\)$/s, (m, x) => closesAtEnd(m) ? x : m) : `!${paren(s)}`
  const cond = (f, env) => {
    switch (f.t) {
      case 'true': return 'true'
      case 'not': return neg(cond(f.arg, env))
      case 'and': return f.args.length ? f.args.map(a => paren(cond(a, env))).join(' && ') : 'true'
      case 'or': return f.args.length ? `(${f.args.map(a => paren(cond(a, env))).join(' || ')})` : 'false'
      case 'implies': return `(!${paren(cond(f.left, env))} || ${paren(cond(f.right, env))})`
      case 'iff': { const a = paren(cond(f.left, env)), b = paren(cond(f.right, env)); return `((${a} && ${b}) || (!${a} && !${b}))` }
      case 'obligatory': return cond(f.arg, env)
      case 'fact': return `EXISTS { ${factPattern(f, env)} }`
      case 'type': return `EXISTS { ${typePattern(f.typeId, nameOf(f.arg, env))} }`
      case 'cmp': {
        const a = nameOf(f.left, env), b = nameOf(f.right, env)
        return f.op === '≠' || f.op === '!=' ? `!sameTerm(${a}, ${b})` : `sameTerm(${a}, ${b})`
      }
      case 'vcmp': {
        const op = VCMP[f.op] ?? no(`the comparison ${f.op}`)
        const dt = sortOf(f.left) ?? sortOf(f.right)
        const a = term(f.left, env, dt), b = term(f.right, env, dt)
        // values without a datatype compare as numbers when both are numbers, else as text
        if (!dt) return `COALESCE(IF(${NUM_TEST(a)} && ${NUM_TEST(b)}, ${XSD_DOUBLE}(STR(${a})) ${op} ${XSD_DOUBLE}(STR(${b})), STR(${a}) ${op} STR(${b})), false)`
        // language tags compare as text (LCASE(LANG(…)) gives a plain literal, and
        // the data graph writes xsd:language values in lower case)
        if (sortOf(f.left) === 'xsd:language' || sortOf(f.right) === 'xsd:language') return `COALESCE(STR(${a}) ${op} STR(${b}), false)`
        return `COALESCE(${a} ${op} ${b}, false)`
      }
      case 'dpred': {
        const p = PREDS[f.op] ?? no(`the data predicate ${f.op}`)
        return `COALESCE(${p((f.args ?? []).map(a => term(a, env, sortOf(a) ?? 'xsd:string')))}, false)`
      }
      case 'exists': { const e = withVars(env, f.vars); return `EXISTS { ${bind(f.vars, f.body, e)} }` }
      case 'forall': {
        const e = withVars(env, f.vars)
        if (f.body.t === 'implies') return `NOT EXISTS { ${bind(f.vars, f.body.left, e)} FILTER (${neg(cond(f.body.right, e))}) }`
        return `NOT EXISTS { ${bind(f.vars, null, e)} FILTER (${neg(cond(f.body, e))}) }`
      }
      case 'count': return count(f, env)
      case 'tc': return closure(f, env)
      default: return no(`the formula ${f.t}`)
    }
  }

  // ∃^{≥k} x̄ φ: k copies of φ whose x̄ differ pairwise
  const atLeast = (k, f, env) => {
    if (k <= 0) return 'true'
    if (k > MAX_COUNT) no(`a count above ${MAX_COUNT}`)
    const copies = Array.from({ length: k }, () => withVars(env, f.vars))
    const parts = copies.map(e => bind(f.vars, f.body, e))
    const differ = []
    for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++)
      differ.push(`(${f.vars.map(v => `!sameTerm(${copies[i].get(v)}, ${copies[j].get(v)})`).join(' || ') || 'false'})`)
    return `EXISTS { ${parts.join(' ')}${differ.length ? ` FILTER (${differ.join(' && ')})` : ''} }`
  }
  const count = (f, env) => {
    const n = Number(f.n), m = Number(f.m)
    switch (f.op) {
      case '≥': return atLeast(n, f, env)
      case '≤': return `!${paren(atLeast(n + 1, f, env))}`
      case '=': return `(${paren(atLeast(n, f, env))} && !${paren(atLeast(n + 1, f, env))})`
      case '..': return `(${paren(atLeast(n, f, env))} && !${paren(atLeast(m + 1, f, env))})`
      default: return no(`the count ${f.op}`)
    }
  }

  // [TC_{v,w} φ](s, t) with φ one fact atom between v and w: a property path
  const closure = (f, env) => {
    if ((f.vars?.length ?? 0) !== 2) no('a closure over tuples')
    const [v, w] = f.vars
    let step = f.body
    if (step.t === 'and') {
      const facts = step.args.filter(a => a.t === 'fact')
      const others = step.args.filter(a => a.t !== 'fact')
      if (facts.length !== 1 || others.some(a => a.t !== 'type' || (a.arg !== v && a.arg !== w))) no('a closure whose step is not one fact type')
      step = facts[0]
    }
    if (step.t !== 'fact') no('a closure whose step is not one fact type')
    const iv = step.args.indexOf(v), iw = step.args.indexOf(w)
    if (iv < 0 || iw < 0 || step.args.length !== 2 || iv === iw) no('a closure whose step is not a binary fact type between its variables')
    let path
    const link = /^(.*)_il_(\d+)$/.exec(String(step.factId))
    if (link) no('a closure over a link fact type')
    const fi = ctx.fact(step.factId) ?? no('a fact type that is not exported (fully derived)')
    if (fi.mode === 'property') path = iv === fi.subj ? full(fi.p) : `^${full(fi.p)}`
    else if (fi.mode === 'reified') path = `^${full(fi.rho[iv])}/${full(fi.rho[iw])}`
    else no('a closure over a unary')
    const s = nameOf(f.args[0], env), t = nameOf(f.args[1], env)
    return `EXISTS { ${s} (${path})${f.star ? '*' : '+'} ${t} . }`
  }

  return { fresh, full, term, factPattern, typePattern, playerAt, typesOf, flatten, bind, withVars, cond, neg, paren }
}

export function formulaShapes(formula, ctx) {
  const { fresh, bind, withVars, cond, neg } = writer(ctx)
  // ── the queries ───────────────────────────────────────────────────────────
  let top = formula.t === 'obligatory' ? formula.arg : formula
  const conjuncts = top.t === 'and' ? top.args : [top]
  // ∀x̄ (A → ∃^{op n} ȳ B), or a count on its own: counted per x̄ with
  // GROUP BY, which needs no copies however large n is
  const topCount = (c) => {
    let outer = [], a = null, body = c
    if (c.t === 'forall') { outer = c.vars; [a, body] = c.body.t === 'implies' ? [c.body.left, c.body.right] : [null, c.body] }
    if (body.t !== 'count' || !body.vars?.length || !['≥', '≤', '=', '..'].includes(body.op)) return null
    const env = new Map(outer.map(v => [v, fresh()]))
    const pattern = outer.length ? bind(outer, a, env) : ''
    const inner = withVars(env, body.vars)
    const ys = body.vars.map(v => inner.get(v))
    const k = fresh('k'), cnt = fresh('c')
    const key = ys.length === 1 ? ys[0] : `CONCAT(${ys.map(y => `STR(${y})`).join(", '|', ")})`
    const n = Number(body.n), m = Number(body.m)
    const test = { '≥': `${cnt} >= ${n}`, '≤': `${cnt} <= ${n}`, '=': `${cnt} = ${n}`, '..': `${cnt} >= ${n} && ${cnt} <= ${m}` }[body.op]
    const xs = outer.map(v => env.get(v)).join(' ')
    const select = `SELECT $this ?value WHERE {
      { SELECT $this ${xs} (COUNT(DISTINCT ${k}) AS ${cnt}) WHERE {
          ${pattern}
          OPTIONAL { ${bind(body.vars, body.body, inner)} BIND (${key} AS ${k}) }
        } GROUP BY $this ${xs} }
      FILTER (!(${test}))${outer.length ? `\n      BIND (${env.get(outer[0])} AS ?value)` : ''}
    }`
    return { focus: null, select }
  }

  return conjuncts.map(c => {
    const counted = topCount(c)
    if (counted) return counted
    if (c.t === 'forall' && c.vars.length) {
      const env = new Map()
      const first = c.vars[0]
      const cls = !first.typeIds && ctx.classOf(first.typeId)
      for (const v of c.vars) env.set(v, v === first && cls ? '$this' : fresh())
      const [a, b] = c.body.t === 'implies' ? [c.body.left, c.body.right] : [null, c.body]
      const pattern = bind(c.vars, a, env)
      const select = `SELECT DISTINCT $this WHERE {\n      ${pattern}\n      FILTER (${neg(cond(b, env))})\n    }`
      return { focus: cls || null, select }
    }
    return { focus: null, select: `SELECT $this WHERE {\n      FILTER (${neg(cond(c, new Map()))})\n    }` }
  })
}

// whether the bracket opened first in s closes at its very end
function closesAtEnd(s) {
  let depth = 0, inStr = false, opened = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (inStr) { if (ch === '\\') i++; else if (ch === "'") inStr = false; continue }
    if (ch === "'") inStr = true
    else if (ch === '(' || ch === '{') { depth++; opened = true }
    else if (ch === ')' || ch === '}') { depth--; if (depth === 0 && opened) return i === s.length - 1 }
  }
  return false
}

// A derivation rule as a SPARQL CONSTRUCT query (the export's .derive.rq
// file): spec = { vars, cond, head, binds, mint }. The query's WHERE binds
// vars (the rule's variables, bound by the positive atoms of cond, else by
// their types) and meets cond; binds gives computed values (y ≈ t of a
// computed role: BIND (t AS ?y), typed as the role's value type), mint the
// nodes of a type derived through its reference values ({ v, ns, local,
// parts }: the IRI the data graph names it by, ns + local + '_' + the
// values, percent-encoded, joined by full stops; iri(vars), when the type
// has an IRI template, the SPARQL expression it gives). The template is the head's
// atoms; a reified fact gets a blank node per solution.
export function constructQuery(spec, ctx) {
  const w = writer(ctx)
  const env = new Map()
  const vars = [...spec.vars]
  for (const v of vars) env.set(v, w.fresh())
  const parts = []
  if (spec.cond) w.flatten(spec.cond, env, vars, parts)
  const computed = new Set([...(spec.binds ?? []).map(b => b.v), ...(spec.mint ?? []).map(m => m.v)])
  for (const v of computed) if (!env.has(v)) env.set(v, w.fresh())
  const atoms = parts.filter(p => p.t === 'fact' || p.t === 'type')
  const rest = parts.filter(p => !(p.t === 'fact' || p.t === 'type'))
  const lines = atoms.map(a => a.t === 'fact' ? w.factPattern(a, env) : w.typePattern(a.typeId, env.get(a.arg)))
  for (const v of vars) {
    if (computed.has(v)) continue
    for (const t of w.typesOf(v)) {
      const said = atoms.some(a => a.t === 'type' ? a.arg === v && ctx.below(a.typeId, t)
        : a.args.some((x, i) => x === v && ctx.below(w.playerAt(a, i), t)))
      if (!said) lines.push(w.typePattern(t, env.get(v)))
    }
  }
  if (rest.length) lines.push(`FILTER (${rest.map(r => w.cond(r, env)).join(' && ')})`)
  for (const b of spec.binds ?? []) {
    const dt = ctx.datatype(b.v.typeId)
    const t = w.term(b.term, env, dt)
    lines.push(`BIND (${dt && dt !== 'xsd:string' ? `STRDT(STR(${t}), ${ctx.full(dt)})` : `STR(${t})`} AS ${env.get(b.v)})`)
  }
  const enc = (x) => `REPLACE(ENCODE_FOR_URI(STR(${x})), '[.]', '%2E')`
  for (const m of spec.mint ?? []) {
    const vals = m.parts.map(p => env.get(p) ?? no('a reference value the rule does not bind'))
    // an IRI template of the type (feature 3 of owl-profile.tex) gives its own
    lines.push(m.iri ? `BIND (${m.iri(vals)} AS ${env.get(m.v)})`
      : `BIND (IRI(CONCAT('${m.ns}${m.local}_', ${vals.map(enc).join(", '.', ")})) AS ${env.get(m.v)})`)
  }
  // a reified fact is a new node only when no node states it yet (one node per fact)
  for (const a of spec.head) {
    if (a.t !== 'fact' || ctx.fact(a.factId)?.mode !== 'reified') continue
    lines.push(`FILTER NOT EXISTS { ${w.factPattern(a, env)} }`)
  }
  // the template: the head's atoms, a reified fact as a blank node with its type
  const template = spec.head.map(a => {
    if (a.t === 'type') return `${env.get(a.arg)} a ${ctx.full(ctx.classOf(a.typeId) ?? no('a derived type that is not a class'))} .`
    const fi = ctx.fact(a.factId) ?? no('a fact type that is not exported')
    const text = w.factPattern(a, env).replace(/\?(r\d+)\b/g, '_:$1')
    return fi.mode === 'reified' ? `${text.split(' ')[0]} a ${ctx.full(fi.cls)} . ${text}` : text
  })
  return `CONSTRUCT {\n  ${template.join('\n  ')}\n} WHERE {\n  ${lines.join('\n  ')}\n}`
}
