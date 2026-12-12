// Formulas of FBM logic read back from SHACL shapes: the inverse of
// formulaSparql.js (SHACL-SPARQL) and of the export's SHACL Core shapes
// (docs/logic/owl-export.tex, section sec:roundtrip). The import reads every
// constraint from the shape that checks it, so that shapes written by other
// tools in the same forms are read too, not only FreeFBM's own.
//
// sparqlFormula(select, { focus, vocab }) reads a SPARQL constraint's query
// (its solutions are the violations) as the formula it checks:
//
//   SELECT DISTINCT $this WHERE { A FILTER (!B) }    ∀x̄ (A → B), x̄ the
//       variables of A ($this first: the focus class's instance)
//   SELECT $this WHERE { FILTER (!C) }                C
//   SELECT $this ?value WHERE { { SELECT … (COUNT(DISTINCT ?k) AS ?c) …
//       GROUP BY … } FILTER (!(test)) … }              ∀x̄ (A → ∃^{op n} ȳ B)
//
// Inside conditions EXISTS { P } is ∃ over P's new variables, NOT EXISTS
// { A FILTER (!B) } is ∀ (A → B), triple patterns are fact and type atoms
// (a reified fact type's role properties on one node: one fact atom, or link
// fact types when the node is a variable of the formula), EXISTS with
// copies of a pattern whose variables differ pairwise is a counting
// quantifier, a property path p+ / p* a transitive closure, COALESCE(a op b,
// false) a value comparison. A variable's type is said by a pattern that
// only types it (?x a C, [] p|q ?v), else by the player of its first role.
//
// coreFormulas(shapes, graph, vocab) reads the export's SHACL Core shapes of
// one constraint as its formula, in the forms constraintFormulas.js gives:
// or-constraints (sh:or, sh:xone), exclusion (sh:maxCount 0, sh:not,
// sh:disjoint), equality and subset (sh:minCount 1, sh:class, sh:equals),
// frequencies of one role and value ranges.
//
// vocab: { cls(iri) → { typeId } | { unary: factId } | null,
//          flag(iri) → factId of a unary written as a boolean property | null,
//          prop(iri) → { factId, subj, obj } | null,       a binary as one property
//          rho(iri) → { factId, i } | null,                  a role of a reified fact type
//          players(factId) → [typeId],
//          valueTypeOf(iris) → typeId | null,               the value type whose values these properties give
//          superOf(typeId) → [typeId],                      direct supertypes
//          below(sub, sup) }

import { Parser } from 'sparqljs'

export class Unreadable extends Error {}
const no = (why) => { throw new Unreadable(why) }

const XSD = 'http://www.w3.org/2001/XMLSchema#'
const SH = 'http://www.w3.org/ns/shacl#'
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
const NUMERIC = new Set(['integer', 'decimal', 'double', 'float', 'int', 'long', 'short', 'nonNegativeInteger', 'positiveInteger'].map(x => XSD + x))
const VCMP = { '=': '≈', '!=': '≉', '<': '<', '<=': '≤', '>': '>', '>=': '≥' }
const OPS = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div' }
const FN1 = { abs: 'abs', floor: 'floor', ceil: 'ceiling', round: 'roundInt', strlen: 'length', ucase: 'upper', lcase: 'lower',
  year: 'year', month: 'month', day: 'day', hours: 'hour', minutes: 'minute', seconds: 'second' }
const PREDS = { strstarts: 'startsWith', strends: 'endsWith', contains: 'contains', langmatches: 'langMatches' }

const parser = new Parser({ skipValidation: true })

// ── SPARQL → formula ────────────────────────────────────────────────────────
export function sparqlFormula(select, { focus = null, vocab, empty = null }) {
  let q
  try { q = parser.parse(select) } catch (e) { no(`the query could not be parsed (${e.message.split('\n')[0]})`) }
  if (q.queryType !== 'SELECT') no('not a SELECT query')
  const r = reader(vocab)
  const where = q.where ?? []

  // ∀x̄ (A → ∃^{op n} ȳ B), counted with GROUP BY
  const sub = where.find(p => p.type === 'group' && p.patterns?.[0]?.type === 'query')?.patterns[0]
  if (sub) return r.topCount(sub, where)

  const filters = where.filter(p => p.type === 'filter')
  if (where.every(p => p.type === 'filter') && filters.length === 1) return r.negate(r.cond(filters[0].expression, new Map()))
  const env = new Map()
  if (focus) env.set('this', null)   // typed by the focus class below
  const f = r.group(where, env, 'forall', { focus, empty })
  return f
}

function reader(vocab) {
  const isVar = (t) => t?.termType === 'Variable'
  const isBlank = (t) => t?.termType === 'BlankNode'
  const num = (name) => { const m = /(\d+)$/.exec(name); return m ? Number(m[1]) : Infinity }
  const order = (a, b) => (a === 'this' ? -1 : b === 'this' ? 1 : num(a) - num(b) || (a < b ? -1 : 1))

  // ── terms ─────────────────────────────────────────────────────────────────
  const term = (e, env) => {
    if (isVar(e)) return env.get(e.value) ?? no(`?${e.value} is not bound`)
    if (e.termType === 'Literal') {
      const dt = e.datatype?.value
      if (NUMERIC.has(dt) || dt === `${XSD}boolean`) return { t: 'const', text: e.value, quoted: false }
      return { t: 'const', text: e.language ? `${e.value}@${e.language.toLowerCase()}` : e.value, quoted: true }
    }
    if (e.type === 'functionCall' && e.function?.value === `${XSD}double` && e.args.length === 1) return term(e.args[0], env)
    if (e.type !== 'operation') no('a term that is not an expression')
    const op = e.operator, a = e.args
    // texts with their language: LCASE(LANG(x)) is FreeFBM's lang(x), STR of
    // a text with a language its text alone, STRLANG(t, l) a text with one
    if (op === 'lang' || (op === 'lcase' && a[0]?.type === 'operation' && a[0].operator === 'lang')) return { t: 'fn', op: 'lang', args: [term(op === 'lang' ? a[0] : a[0].args[0], env)] }
    if (op === 'strlang') return { t: 'fn', op: 'withLang', args: a.map(x => term(x, env)) }
    if (op === 'str' && isVar(a[0]) && vocab.langString?.(env.get(a[0].value)?.typeId)) return { t: 'fn', op: 'textOf', args: [term(a[0], env)] }
    if (op === 'str') return term(a[0], env)
    if (OPS[op]) return { t: 'fn', op: OPS[op], args: a.map(x => term(x, env)) }
    if (op === 'UMINUS') return { t: 'fn', op: 'neg', args: [term(a[0], env)] }
    if (FN1[op]) return { t: 'fn', op: FN1[op], args: a.map(x => term(x, env)) }
    if (op === 'concat') return { t: 'fn', op: 'concat', args: a.map(x => term(x, env)) }
    if (op === 'substr') return { t: 'fn', op: 'substring', args: a.map(x => term(x, env)) }
    if (op === 'if') return { t: 'ite', cond: cond(a[0], env), then: term(a[1], env), else: term(a[2], env) }
    return no(`the SPARQL function ${op}`)
  }

  // ── conditions ────────────────────────────────────────────────────────────
  // a left-nested chain of one operator, as the writer's a && b && c parses
  const chain = (e, op) => e.type === 'operation' && e.operator === op ? [...chain(e.args[0], op), e.args[1]] : [e]
  const negate = (f) => f.t === 'not' ? f.arg : { t: 'not', arg: f }
  const key = (f) => JSON.stringify(f, (k, v) => (v && typeof v === 'object' && 'typeId' in v && !('t' in v) ? `@${ids(v)}` : v))
  const idMap = new WeakMap()
  let idN = 0
  const ids = (v) => { if (!idMap.has(v)) idMap.set(v, ++idN); return idMap.get(v) }

  const cond = (e, env) => {
    if (isVar(e) || e.termType) no('a condition that is a term')
    if (e.type === 'functionCall') no('a function call as a condition')
    const op = e.operator, a = e.args
    switch (op) {
      case '!': return negate(cond(a[0], env))
      case '&&': return { t: 'and', args: chain(e, '&&').map(x => cond(x, env)) }
      case '||': {
        // ((a && b) || (!a && !b)): a ↔ b
        if (a.length === 2 && a[0].operator === '&&' && a[1].operator === '&&') {
          const [p, q] = [a[0].args, a[1].args]
          if (q[0].operator === '!' && q[1].operator === '!' && JSON.stringify(q[0].args[0]) === JSON.stringify(p[0]) && JSON.stringify(q[1].args[0]) === JSON.stringify(p[1]))
            return { t: 'iff', left: cond(p[0], env), right: cond(p[1], env) }
        }
        const parts = chain(e, '||')
        // (!a || b): a → b
        if (parts.length === 2 && parts[0].operator === '!') return { t: 'implies', left: cond(parts[0].args[0], env), right: cond(parts[1], env) }
        return { t: 'or', args: parts.map(x => cond(x, env)) }
      }
      case 'exists': return group(patternsOf(a[0]), env, 'exists')
      case 'notexists': return group(patternsOf(a[0]), env, 'forall')
      case 'sameterm': return { t: 'cmp', op: '=', left: term(a[0], env), right: term(a[1], env) }
      case 'coalesce': {
        if (a.length !== 2 || a[1].termType !== 'Literal' || a[1].value !== 'false') no('a COALESCE that is not a comparison')
        return comparison(a[0], env)
      }
    }
    if (e.type === 'operation' && e.operator === 'boolean') no('a boolean')
    if (e.termType === 'Literal' && e.value === 'true') return { t: 'true' }
    return no(`the SPARQL operator ${op}`)
  }
  // a value comparison, or a data predicate, inside COALESCE(…, false)
  const comparison = (e, env) => {
    if (e.operator === 'if' && e.args[2]?.type === 'operation' && VCMP[e.args[2].operator]) e = e.args[2]   // numbers or text
    if (VCMP[e.operator]) return { t: 'vcmp', op: VCMP[e.operator], left: term(e.args[0], env), right: term(e.args[1], env) }
    if (PREDS[e.operator]) return { t: 'dpred', op: PREDS[e.operator], args: e.args.map(x => term(x, env)) }
    return no(`the comparison ${e.operator}`)
  }
  const patternsOf = (p) => (p.type === 'group' ? p.patterns : [p])

  // ── a group of patterns: its atoms, the variables it binds, its filters ───
  // kind 'forall' (NOT EXISTS, or the query itself): ∀x̄ (A → B), its last
  // filter !B; kind 'exists': ∃x̄ (atoms ∧ filters), or a count when its
  // last filter says that copies differ
  function group(patterns, env, kind, { focus = null, empty = null } = {}) {
    let triples = [], filters = []
    for (const p of patterns) {
      if (p.type === 'bgp') triples.push(...p.triples)
      else if (p.type === 'filter') filters.push(p.expression)
      else if (p.type === 'group') { for (const x of p.patterns) (x.type === 'bgp' ? triples.push(...x.triples) : x.type === 'filter' ? filters.push(x.expression) : no(`a ${x.type} pattern`)) }
      else no(`a ${p.type} pattern`)
    }
    // FILTER (false) binds a variable of a value type that has no values (no
    // property into it): the caller says which type (a value range's key)
    const isFalse = (x) => x?.termType === 'Literal' && x.value === 'false'
    let emptyVars = []
    if (empty && filters.some(isFalse)) {
      filters = filters.filter(x => !isFalse(x))
      const bound = new Set([...env.keys()])
      for (const t of triples) for (const x of [t.subject, t.object]) if (isVar(x)) bound.add(x.value)
      const names = new Set()
      const scan = (e) => { if (!e || typeof e !== 'object') return; if (isVar(e)) { if (!bound.has(e.value)) names.add(e.value); return } if (e.type === 'operation' && /exists$/.test(e.operator)) return; for (const v of Object.values(e)) if (v && typeof v === 'object') scan(v) }
      filters.forEach(scan)
      emptyVars = [...names].sort(order).map(n => { const v = { typeId: empty }; env.set(n, v); return v })
    }
    if (kind === 'exists') {
      const last = filters.at(-1)
      const copies = last && differs(last)
      if (copies) return counted(triples, filters.slice(0, -1), copies, env)
    }
    const inner = new Map(env)
    const found = atomsOf(triples, inner, { focus, later: filters })
    const vars = [...emptyVars, ...found.vars], atoms = found.atoms
    if (kind === 'forall') {
      const last = filters.length ? filters.at(-1) : null
      const left = [...atoms, ...filters.slice(0, -1).map(x => cond(x, inner))]
      const right = last ? negate(cond(last, inner)) : { t: 'true' }
      if (!left.length) return vars.length ? { t: 'forall', vars, body: right } : right
      // no condition: every match is a violation, ∀x̄ ¬A
      if (!last) return vars.length ? { t: 'forall', vars, body: negate(and(left)) } : negate(and(left))
      // variables only A uses are ∃ in A: ∀x̄ (∃ȳ A → B)
      const inB = usedIn(right)
      const outer = vars.filter(v => inB.has(v) || (focus && v === inner.get('this')))
      const ys = vars.filter(v => !outer.includes(v))
      const l = ys.length ? { t: 'exists', vars: ys, body: and(left) } : and(left)
      if (!outer.length) return { t: 'forall', vars: ys, body: { t: 'implies', left: and(left), right } }
      return { t: 'forall', vars: outer, body: { t: 'implies', left: l, right } }
    }
    const parts = [...atoms, ...filters.map(x => cond(x, inner))]
    const body = parts.length ? and(parts) : { t: 'true' }
    return vars.length ? { t: 'exists', vars, body } : body
  }
  const and = (xs) => xs.length === 1 ? xs[0] : { t: 'and', args: xs }
  // the variables a formula uses
  const usedIn = (f) => {
    const out = new Set()
    const walk = (n) => {
      if (!n || typeof n !== 'object') return
      if (Array.isArray(n)) { n.forEach(walk); return }
      if (!n.t && 'typeId' in n) { out.add(n); return }
      for (const v of Object.values(n)) walk(v)
    }
    walk(f)
    return out
  }

  // the variable tuples that a filter (!sameTerm(a, b) || …) && … keeps apart:
  // one tuple per copy, or null when the filter says something else
  function differs(e) {
    const conj = chain(e, '&&')
    const pairs = []
    for (const c of conj) {
      const ds = chain(c, '||')
      const ab = ds.map(d => d.operator === '!' && d.args[0].operator === 'sameterm' && d.args[0].args.every(isVar) ? d.args[0].args.map(x => x.value) : null)
      if (ab.some(x => !x)) return null
      pairs.push(ab)
    }
    // pairs in the writer's order: (0,1), (0,2), …, (1,2), …
    let k = 2
    while (k * (k - 1) / 2 < pairs.length) k++
    if (k * (k - 1) / 2 !== pairs.length) return null
    const tuples = []
    let n = 0
    for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) {
      const p = pairs[n++]
      tuples[i] ??= p.map(x => x[0]); tuples[j] ??= p.map(x => x[1])
      if (p.some((x, m) => x[0] !== tuples[i][m] || x[1] !== tuples[j][m])) return null
    }
    return tuples
  }
  // ∃^{≥k} ȳ φ: the first copy's patterns (those reaching its tuple's
  // variables) are φ, its tuple ȳ
  function counted(triples, filters, tuples, env) {
    const k = tuples.length
    const mine = new Set(tuples[0])
    const others = new Set(tuples.slice(1).flat())
    const varsOfT = (t) => [t.subject, t.object].filter(x => isVar(x) && !env.has(x.value)).map(x => x.value)
    // grow the first copy through the new variables its patterns share
    let grew = true
    while (grew) {
      grew = false
      for (const t of triples) {
        const vs = varsOfT(t)
        if (vs.some(v => mine.has(v)) && vs.some(v => !mine.has(v) && !others.has(v))) { for (const v of vs) if (!others.has(v)) mine.add(v); grew = true }
      }
    }
    const seen = new Set()
    const ts = triples.filter(t => {
      const vs = varsOfT(t)
      if (vs.length) return vs.every(v => mine.has(v))
      const s = JSON.stringify(t)
      if (seen.has(s)) return false
      seen.add(s); return true
    })
    const fvars = (x) => JSON.stringify(x).match(/"termType":"Variable","value":"(\w+)"/g)?.map(s => s.replace(/.*"value":"(\w+)"/, '$1')) ?? []
    const fs = filters.filter(x => { const vs = fvars(x).filter(v => !env.has(v)); return !vs.length || vs.every(v => mine.has(v)) })
    const inner = new Map(env)
    const { vars, atoms } = atomsOf(ts, inner, {})
    const ys = tuples[0].map(n => inner.get(n))
    const rest = vars.filter(v => !ys.includes(v))
    const parts = [...atoms, ...fs.map(x => cond(x, inner))]
    let body = parts.length ? and(parts) : { t: 'true' }
    if (rest.length) body = { t: 'exists', vars: rest, body }
    if (k === 1) return { t: 'exists', vars: ys, body }
    return { t: 'count', op: '≥', n: k, vars: ys, body }
  }

  // ── triple patterns as atoms, with the variables they bind ────────────────
  function atomsOf(triples, env, { focus, later = [] }) {
    const fresh = new Set()
    for (const t of triples) for (const x of [t.subject, t.object]) if (isVar(x) && !env.has(x.value)) fresh.add(x.value)
    if (focus && env.has('this') && env.get('this') === null) { env.delete('this'); fresh.add('this') }
    // a reified fact's node: a fresh variable that is only the subject of
    // all the role properties of one fact type (one triple each)
    const nodes = new Map()
    for (const t of triples) {
      if (!isVar(t.subject) || t.predicate.termType !== 'NamedNode') continue
      const r = vocab.rho(t.predicate.value)
      if (!r) continue
      if (!nodes.has(t.subject.value)) nodes.set(t.subject.value, { factId: r.factId, args: [], ok: true })
      const n = nodes.get(t.subject.value)
      if (n.factId !== r.factId || n.args[r.i]) n.ok = false
      n.args[r.i] = t.object
    }
    for (const [name, n] of nodes) {
      const arity = vocab.players(n.factId)?.length ?? 0
      const used = triples.filter(t => (isVar(t.subject) && t.subject.value === name) || (isVar(t.object) && t.object.value === name))
      const whole = n.ok && fresh.has(name) && n.args.filter(Boolean).length === arity && used.length === arity
        && !(focus && name === 'this')
      if (whole) { fresh.delete(name); n.whole = true } else nodes.delete(name)
    }

    // the players of the roles a variable plays in the group's conditions
    const laterPlayers = (name) => {
      const out = []
      const see = (x, typeId) => { if (isVar(x) && x.value === name && typeId) out.push(typeId) }
      const walk = (e) => {
        if (!e || typeof e !== 'object') return
        if (Array.isArray(e)) { e.forEach(walk); return }
        if (e.type === 'bgp') {
          for (const t of e.triples) {
            const p = t.predicate
            if (p.termType !== 'NamedNode') continue
            if (p.value === RDF_TYPE) { const c = vocab.cls(t.object.value); if (c?.unary) see(t.subject, vocab.players(c.unary)[0]); continue }
            const fl = vocab.flag?.(p.value)
            if (fl) { see(t.subject, vocab.players(fl)[0]); continue }
            const pr = vocab.prop(p.value)
            if (pr) { const pl = vocab.players(pr.factId); see(pr.subj === 0 ? t.subject : t.object, pl[0]); see(pr.subj === 0 ? t.object : t.subject, pl[1]); continue }
            const r = vocab.rho(p.value)
            if (r) see(t.object, vocab.players(r.factId)[r.i])
          }
          return
        }
        for (const v of Object.values(e)) if (v && typeof v === 'object') walk(v)
      }
      walk(later)
      return out
    }
    // the types each fresh variable gets: patterns that only type it, else its first role
    const typing = new Map()   // name → typeId
    const rolesOf = new Map()  // name → [player]
    const addRole = (x, typeId) => { if (isVar(x) && fresh.has(x.value)) { if (!rolesOf.has(x.value)) rolesOf.set(x.value, []); rolesOf.get(x.value).push(typeId) } }
    for (const t of triples) {
      const p = t.predicate
      if (p.termType !== 'NamedNode') continue
      if (p.value === RDF_TYPE) { const c = vocab.cls(t.object.value); if (c?.unary) addRole(t.subject, vocab.players(c.unary)[0]); continue }
      const fl = vocab.flag?.(p.value)
      if (fl) { addRole(t.subject, vocab.players(fl)[0]); continue }
      const pr = vocab.prop(p.value)
      if (pr) { const pl = vocab.players(pr.factId); addRole(pr.subj === 0 ? t.subject : t.object, pl[0]); addRole(pr.subj === 0 ? t.object : t.subject, pl[1]); continue }
      const r = vocab.rho(p.value)
      if (r) { addRole(t.object, vocab.players(r.factId)[r.i]); if (!nodes.has(t.subject.value)) addRole(t.subject, r.factId) }
    }
    for (const t of triples) {
      if (t.predicate.type === 'path' && t.predicate.pathType !== '|') {
        // closures: the ends play the step's roles
        const step = pathStep(t.predicate)
        if (step) { const pl = vocab.players(step.factId); addRole(t.subject, pl[step.iv]); addRole(t.object, pl[step.iw]) }
      }
    }
    const typePatterns = triples.filter(t => t.predicate.termType === 'NamedNode' && t.predicate.value === RDF_TYPE && isVar(t.subject) && vocab.cls(t.object.value)?.typeId)
    const consumed = new Set()
    if (focus && fresh.has('this')) typing.set('this', focus)
    for (const name of fresh) {
      if (typing.has(name)) continue
      const players = rolesOf.get(name) ?? []
      const mine = typePatterns.filter(t => t.subject.value === name)
      // a pattern naming a subtype of the variable's players is its type when
      // it plays a role of that subtype further on (in a condition), else a
      // type atom (∃m (F(m, p) ∧ S(m))); a variable that plays no role is
      // typed by its pattern
      const elsewhere = players.length ? laterPlayers(name) : []
      const cands = mine.filter(t => {
        const c = vocab.cls(t.object.value).typeId
        if (players.some(pl => vocab.below(pl, c)) || mine.some(u => u !== t && vocab.below(vocab.cls(u.object.value).typeId, c))) return false
        return !players.length || elsewhere.some(pl => vocab.below(pl, c))
      })
      if (cands.length === 1) { typing.set(name, vocab.cls(cands[0].object.value).typeId); consumed.add(cands[0]); continue }
      // the most specific of its roles' players (a variable of a subtype
      // that also plays a role of its supertype), else the first
      if (players.length) { typing.set(name, players.find(p => players.every(q => vocab.below(p, q))) ?? players[0]); continue }
      const vt = triples.find(t => isBlank(t.subject) && isVar(t.object) && t.object.value === name && valueIris(t.predicate))
      if (vt) { const v = vocab.valueTypeOf(valueIris(vt.predicate)); if (v) { typing.set(name, v); consumed.add(vt); continue } }
      if (mine.length) { typing.set(name, vocab.cls(mine[0].object.value).typeId); consumed.add(mine[0]); continue }
      no(`no type for ?${name}`)
    }
    // the focus's own class pattern types it
    for (const t of typePatterns) if (t.subject.value === 'this' && typing.get('this') === vocab.cls(t.object.value).typeId && fresh.has('this')) consumed.add(t)
    for (const t of triples) if (isBlank(t.subject) && valueIris(t.predicate)) consumed.add(t)

    const vars = [...fresh].sort(order).map(name => { const v = { typeId: typing.get(name) }; env.set(name, v); return v })
    const arg = (x) => isVar(x) ? env.get(x.value) ?? no(`?${x.value} is not bound`) : no('a constant in a triple pattern')
    const atoms = []
    const doneNodes = new Set()
    for (const t of triples) {
      if (consumed.has(t)) continue
      const p = t.predicate
      if (p.type === 'path') {
        if (p.pathType === '|') continue
        atoms.push(closureOf(t, env))
        continue
      }
      if (p.value === RDF_TYPE) {
        const c = vocab.cls(t.object.value) ?? no(`the class <${t.object.value}>`)
        atoms.push(c.unary ? { t: 'fact', factId: c.unary, args: [arg(t.subject)] } : { t: 'type', typeId: c.typeId, arg: arg(t.subject) })
        continue
      }
      // a unary written as a boolean property (feature 5): x p true
      const fl = vocab.flag?.(p.value)
      if (fl) {
        if (t.object.termType !== 'Literal' || !/^(true|1)$/.test(t.object.value)) no('a boolean property compared with something but true')
        atoms.push({ t: 'fact', factId: fl, args: [arg(t.subject)] })
        continue
      }
      const pr = vocab.prop(p.value)
      if (pr) {
        const args = []
        args[pr.subj] = arg(t.subject)
        if (t.object.termType === 'Literal') {
          // x p "c": a value of its own, equal to the constant
          const v = { typeId: vocab.players(pr.factId)[pr.obj] }
          vars.push(v)
          args[pr.obj] = v
          atoms.push({ t: 'fact', factId: pr.factId, args }, { t: 'vcmp', op: '≈', left: v, right: term(t.object, env) })
          continue
        }
        args[pr.obj] = arg(t.object)
        atoms.push({ t: 'fact', factId: pr.factId, args })
        continue
      }
      const r = vocab.rho(p.value)
      if (r) {
        const n = nodes.get(t.subject.value)
        if (n?.whole) {
          if (doneNodes.has(t.subject.value)) continue
          doneNodes.add(t.subject.value)
          atoms.push({ t: 'fact', factId: n.factId, args: n.args.map(arg) })
        } else atoms.push({ t: 'fact', factId: `${r.factId}_il_${r.i}`, args: [arg(t.subject), arg(t.object)] })
        continue
      }
      no(`the property <${p.value}>`)
    }
    return { vars, atoms }
  }
  const valueIris = (p) => {
    if (p.termType === 'NamedNode') return [p.value]
    if (p.type === 'path' && p.pathType === '|' && p.items.every(x => x.termType === 'NamedNode')) return p.items.map(x => x.value)
    return null
  }
  // p, ^p or ^ρ_i/ρ_j under + or *: the step's fact type and the roles of its ends
  function pathStep(path) {
    if (path.pathType !== '+' && path.pathType !== '*') return null
    let s = path.items[0]
    if (s.type === 'path' && s.pathType === '/' && s.items.length === 2 && s.items[0].pathType === '^') {
      const a = vocab.rho(s.items[0].items[0].value), b = vocab.rho(s.items[1].value)
      if (!a || !b || a.factId !== b.factId) return null
      return { factId: a.factId, iv: a.i, iw: b.i }
    }
    let inv = false
    if (s.type === 'path' && s.pathType === '^') { inv = true; s = s.items[0] }
    const pr = s.termType === 'NamedNode' && vocab.prop(s.value)
    if (!pr) return null
    return inv ? { factId: pr.factId, iv: pr.obj, iw: pr.subj } : { factId: pr.factId, iv: pr.subj, iw: pr.obj }
  }
  function closureOf(t, env) {
    const step = pathStep(t.predicate) ?? no('a property path that is not a closure over one fact type')
    const pl = vocab.players(step.factId)
    const v = { typeId: pl[step.iv] }, w = { typeId: pl[step.iw] }
    const args = []
    args[step.iv] = v; args[step.iw] = w
    const end = (x) => isVar(x) ? env.get(x.value) ?? no(`?${x.value} is not bound`) : no('a closure end that is not a variable')
    return { t: 'tc', star: t.predicate.pathType === '*', vars: [v, w], body: { t: 'fact', factId: step.factId, args }, args: [end(t.subject), end(t.object)] }
  }

  // ∀x̄ (A → ∃^{op n} ȳ B) from its GROUP BY query
  function topCount(sub, where) {
    const test = where.find(p => p.type === 'filter')?.expression
    if (!test || test.operator !== '!') no('a count without its test')
    const env = new Map()
    const inner = sub.where ?? []
    const opt = inner.find(p => p.type === 'optional')
    if (!opt) no('a count without its OPTIONAL part')
    const { vars: all, atoms } = atomsOf(inner.filter(p => p.type === 'bgp').flatMap(p => p.triples), env, {})
    const grouped = new Set((sub.group ?? []).map(x => x.expression?.value).filter(n => n && n !== 'this').map(n => env.get(n)))
    const outer = all.filter(v => grouped.has(v)), hidden = all.filter(v => !grouped.has(v))
    const leftFilters = inner.filter(p => p.type === 'filter').map(p => cond(p.expression, env))
    const optPatterns = opt.patterns.filter(p => p.type !== 'bind')
    const bind = opt.patterns.find(p => p.type === 'bind')
    const yNames = bind ? keyVars(bind.expression) : []
    const ienv = new Map(env)
    const triples = optPatterns.filter(p => p.type === 'bgp').flatMap(p => p.triples)
    const { vars, atoms: batoms } = atomsOf(triples, ienv, {})
    const bf = optPatterns.filter(p => p.type === 'filter').map(p => cond(p.expression, ienv))
    const ys = yNames.map(n => ienv.get(n))
    const rest = vars.filter(v => !ys.includes(v))
    let body = and([...batoms, ...bf].length ? [...batoms, ...bf] : [{ t: 'true' }])
    if (rest.length) body = { t: 'exists', vars: rest, body }
    const c = countTest(test.args[0])
    const count = { t: 'count', ...c, vars: ys, body }
    const left = [...atoms, ...leftFilters]
    const l = left.length && hidden.length ? { t: 'exists', vars: hidden, body: and(left) } : left.length ? and(left) : null
    const f = l ? { t: 'implies', left: l, right: count } : count
    return outer.length ? { t: 'forall', vars: outer, body: f } : f
  }
  const keyVars = (e) => isVar(e) ? [e.value] : e.operator === 'concat' ? e.args.filter(a => a.operator === 'str').map(a => a.args[0].value) : no('a count key')
  function countTest(e) {
    const n = (x) => Number(x.value)
    if (e.operator === '&&') {
      const [a, b] = e.args
      if (a.operator === '>=' && b.operator === '<=') return { op: '..', n: n(a.args[1]), m: n(b.args[1]) }
    }
    const op = { '>=': '≥', '<=': '≤', '=': '=' }[e.operator] ?? no('a count test')
    return { op, n: n(e.args[1]) }
  }

  return { cond, negate, group, topCount, key }
}

// counts and closures as the writer unfolds them, folded back:
// ¬∃^{≥n+1} → ∃^{≤n}, ∃^{≥n} ∧ ¬∃^{≥m+1} → ∃^{n..m} (= when n = m)
export function tidyCounts(f) {
  const same = (a, b) => canon(a) === canon(b)
  const walk = (n) => {
    if (!n || typeof n !== 'object' || !n.t) return n
    const out = { ...n }
    for (const k of ['body', 'left', 'right', 'arg']) if (out[k]?.t) out[k] = walk(out[k])
    if (out.args && out.t !== 'fact' && out.t !== 'tc' && out.t !== 'fn' && out.t !== 'dpred') out.args = out.args.map(walk)
    if (out.t === 'not' && out.arg.t === 'count' && out.arg.op === '≥') return { ...out.arg, op: '≤', n: out.arg.n - 1 }
    if (out.t === 'and') {
      const args = [...out.args]
      for (let i = 0; i < args.length; i++) {
        const a = args[i]
        const lo = a.t === 'count' && a.op === '≥' ? a : a.t === 'exists' ? { ...a, n: 1 } : null
        if (!lo) continue
        const j = args.findIndex((b, k) => k > i && b.t === 'count' && b.op === '≤' && b.vars.length === lo.vars.length && same({ ...b, op: '', n: 0, vars: b.vars }, { ...lo, t: 'count', op: '', n: 0 }))
        if (j < 0) continue
        const hi = args[j]
        const range = lo.n === hi.n ? { t: 'count', op: '=', n: lo.n, vars: hi.vars, body: hi.body } : { t: 'count', op: '..', n: lo.n, m: hi.n, vars: hi.vars, body: hi.body }
        args.splice(j, 1); args[i] = range
      }
      return args.length === 1 ? args[0] : { ...out, args }
    }
    return out
  }
  return walk(f)
}
// a formula's text with its variables numbered by first appearance
export function canon(f) {
  const m = new Map()
  return JSON.stringify(f, (k, v) => {
    if (v && typeof v === 'object' && 'typeId' in v && !('t' in v)) { if (!m.has(v)) m.set(v, m.size); return `v${m.get(v)}:${v.typeId}` }
    return v
  })
}

// ── SHACL Core → formula ────────────────────────────────────────────────────
// shapes: the node shapes that check one constraint (by its key). Returns
// the constraint's formula, or null when these are not shapes of the
// export's Core forms.
export function coreFormula(shapes, g, vocab, hint = null) {
  const forms = shapes.map(s => coreOne(s, g, vocab))
  if (!forms.length || forms.some(f => !f)) return null
  // one shape: its formula; several: equality (subsets both ways), exclusion
  // (pairs), or equality / exclusion between properties
  if (forms.length === 1 && !(hint && forms[0].kind.startsWith('pair'))) return forms[0].formula
  const kinds = new Set(forms.map(f => f.kind))
  if (kinds.size !== 1) return null
  const kind = forms[0].kind
  if (kind === 'subset') {
    // members m1 … mn, each shape mi → (all others): ∀x (m1 ↔ m2)
    const ms = []
    for (const f of forms) for (const m of [f.from, ...f.to]) if (!ms.some(x => x.key === m.key)) ms.push(m)
    if (ms.length !== 2) return null
    const x = { typeId: forms[0].player }
    return { t: 'forall', vars: [x], body: { t: 'iff', left: ms[0].at(x), right: ms[1].at(x) } }
  }
  if (kind === 'exclusion') {
    const ms = []
    for (const f of forms) for (const m of [f.from, ...f.to]) if (!ms.some(x => x.key === m.key)) ms.push(m)
    const x = { typeId: forms[0].player }
    const pairs = []
    for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) pairs.push({ t: 'not', arg: { t: 'and', args: [ms[i].at(x), ms[j].at(x)] } })
    return { t: 'forall', vars: [x], body: pairs.length === 1 ? pairs[0] : { t: 'and', args: pairs } }
  }
  if (kind === 'pairEquality' || kind === 'pairExclusion') {
    let ps = [], types = forms[0].types
    for (const f of forms) for (const p of f.props) if (!ps.some(q => q.key === p.key)) ps.push(p)
    // the properties in the order (and direction) the OWL axiom names them
    if (hint?.length === ps.length && hint.every(e => vocab.prop(e.p))) {
      const at = (e, x, y) => { const pr = vocab.prop(e.p), args = []; args[pr.subj] = e.inv ? y : x; args[pr.obj] = e.inv ? x : y; return { t: 'fact', factId: pr.factId, args } }
      ps = hint.map(e => ({ key: e.p, at: (x, y) => at(e, x, y) }))
      const pr = vocab.prop(hint[0].p), pl = vocab.players(pr.factId)
      types = hint[0].inv ? [pl[pr.obj], pl[pr.subj]] : [pl[pr.subj], pl[pr.obj]]
    }
    const [x, y] = [{ typeId: types[0] }, { typeId: types[1] }]
    if (kind === 'pairEquality') {
      if (ps.length !== 2) return null
      return { t: 'forall', vars: [x, y], body: { t: 'iff', left: ps[0].at(x, y), right: ps[1].at(x, y) } }
    }
    const pairs = []
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) pairs.push({ t: 'not', arg: { t: 'and', args: [ps[i].at(x, y), ps[j].at(x, y)] } })
    return { t: 'forall', vars: [x, y], body: pairs.length === 1 ? pairs[0] : { t: 'and', args: pairs } }
  }
  return null
}

// SHACL's language components on one data property's values (the forms
// the export writes them in, owl.js languageShape): sh:uniqueLang true,
//   ∀x ∀v ∀w (F(x, v) ∧ F(x, w) ∧ lang(v) ≈ lang(w) → v ≈ w),
// and sh:languageIn (t₁ … tₙ),
//   ∀x ∀v (F(x, v) → langMatches(lang(v), 't₁') ∨ …)
export function languageFormula(s, g, vocab, target) {
  const props = g.objects(s, `${SH}property`)
  if (props.length !== 1 || !['subj', 'class'].includes(target.k)) return null
  const pn = props[0], path = g.object(pn, `${SH}path`)
  const unique = g.value(pn, `${SH}uniqueLang`) === 'true', within = g.object(pn, `${SH}languageIn`)
  if ((!unique && !within) || (unique && within) || path?.termType !== 'NamedNode') return null
  if (target.k === 'subj' && target.v !== path.value) return null
  const others = g.quads.filter(q => q.subject.equals(pn) && ![`${SH}path`, `${SH}uniqueLang`, `${SH}languageIn`].includes(q.predicate.value))
  if (others.length) return null
  const pr = vocab.prop(path.value)
  if (!pr) return null
  const pl = vocab.players(pr.factId)
  const x = { typeId: pl[pr.subj] }
  const fact = (v) => { const args = []; args[pr.subj] = x; args[pr.obj] = v; return { t: 'fact', factId: pr.factId, args } }
  const langOf = (v) => ({ t: 'fn', op: 'lang', args: [v] })
  const all = (vs, body) => vs.reduceRight((b, v) => ({ t: 'forall', vars: [v], body: b }), body)
  if (unique) {
    const v = { typeId: pl[pr.obj] }, w = { typeId: pl[pr.obj] }
    return { kind: 'language', formula: all([x, v, w], { t: 'implies',
      left: { t: 'and', args: [fact(v), fact(w), { t: 'vcmp', op: '≈', left: langOf(v), right: langOf(w) }] },
      right: { t: 'vcmp', op: '≈', left: v, right: w } }) }
  }
  const tags = g.list(within).map(l => String(l.value).toLowerCase())
  if (!tags.length) return null
  const v = { typeId: pl[pr.obj] }
  const ds = tags.map(t => ({ t: 'dpred', op: 'langMatches', args: [langOf(v), { t: 'const', text: t, quoted: true }] }))
  return { kind: 'language', formula: all([x, v], { t: 'implies', left: fact(v), right: ds.length === 1 ? ds[0] : { t: 'or', args: ds } }) }
}

// A plain shapes graph's sh:uniqueLang or sh:languageIn (shaclPlain.js's
// residual { kind, tags }) on the step a = { atom, y } from x: the body of
// its formula below ∀x, in the forms above.
export function languageResidual(r, a) {
  const langOf = (v) => ({ t: 'fn', op: 'lang', args: [v] })
  if (r.kind === 'uniqueLang') {
    const w = { typeId: a.y.typeId }
    const atom2 = { ...a.atom, args: a.atom.args.map(v => v === a.y ? w : v) }
    return { t: 'forall', vars: [a.y], body: { t: 'forall', vars: [w], body: { t: 'implies',
      left: { t: 'and', args: [a.atom, atom2, { t: 'vcmp', op: '≈', left: langOf(a.y), right: langOf(w) }] },
      right: { t: 'vcmp', op: '≈', left: a.y, right: w } } } }
  }
  const ds = r.tags.map(t => ({ t: 'dpred', op: 'langMatches', args: [langOf(a.y), { t: 'const', text: t, quoted: true }] }))
  return { t: 'forall', vars: [a.y], body: { t: 'implies', left: a.atom, right: ds.length === 1 ? ds[0] : { t: 'or', args: ds } } }
}

function coreOne(s, g, vocab) {
  const iri = (o) => o?.termType === 'NamedNode' ? o.value : null
  const targets = [
    ...g.objects(s, `${SH}targetClass`).map(o => ({ k: 'class', v: o.value })),
    ...g.objects(s, `${SH}targetSubjectsOf`).map(o => ({ k: 'subj', v: o.value })),
    ...g.objects(s, `${SH}targetObjectsOf`).map(o => ({ k: 'obj', v: o.value })),
  ]
  if (!targets.length) return null
  // a member: a role played (a property, its inverse, a reified fact's role) or a class
  const member = (m) => {
    if (m.k === 'class') {
      const c = vocab.cls(m.v)
      if (!c) return null
      if (c.unary) return { key: `u:${c.unary}`, player: vocab.players(c.unary)[0], at: (x) => ({ t: 'fact', factId: c.unary, args: [x] }) }
      const sup = vocab.superOf(c.typeId)
      return { key: `t:${c.typeId}`, player: sup.length === 1 ? sup[0] : c.typeId, at: (x) => ({ t: 'type', typeId: c.typeId, arg: x }) }
    }
    const pr = vocab.prop(m.v)
    if (pr) {
      const i = m.k === 'subj' ? pr.subj : pr.obj, j = 1 - i
      const pl = vocab.players(pr.factId)
      return { key: `r:${pr.factId}:${i}`, player: pl[i], at: (x) => { const y = { typeId: pl[j] }, args = []; args[i] = x; args[j] = y; return { t: 'exists', vars: [y], body: { t: 'fact', factId: pr.factId, args } } } }
    }
    const r = vocab.rho(m.v)
    if (r && m.k === 'obj') {
      const pl = vocab.players(r.factId)
      return { key: `r:${r.factId}:${r.i}`, player: pl[r.i], at: (x) => {
        const ys = pl.map((t, k) => k === r.i ? x : { typeId: t })
        return { t: 'exists', vars: ys.filter(y => y !== x), body: { t: 'fact', factId: r.factId, args: ys } }
      } }
    }
    return null
  }
  // a path as the member it reaches from the focus
  const pathMember = (path) => {
    if (path?.termType === 'NamedNode') return member({ k: 'subj', v: path.value })
    const inv = path && g.object(path, `${SH}inversePath`)
    if (inv) return member({ k: 'obj', v: inv.value })
    return null
  }
  const props = g.objects(s, `${SH}property`)
  const ors = g.objects(s, `${SH}or`), xones = g.objects(s, `${SH}xone`), nots = g.objects(s, `${SH}not`)
  const vin = g.object(s, `${SH}in`)
  const bounds = ['minInclusive', 'maxInclusive', 'minExclusive', 'maxExclusive'].some(b => g.object(s, `${SH}${b}`))

  // value ranges: ∀x ∈ V (parts), or ∀x ∈ V (∃y F(…x…) → parts) for a role
  if (vin || bounds || ors.some(o => g.list(o).some(n => ['minInclusive', 'maxInclusive', 'minExclusive', 'maxExclusive'].some(b => g.object(n, `${SH}${b}`))))) {
    const objs = targets.filter(t => t.k === 'obj').map(t => t.v)
    if (objs.length !== targets.length) return null
    const v = vocab.valueTypeOf(objs)
    const x = { typeId: v }
    const partOf = (n) => {
      const lit = (b) => g.object(n, `${SH}${b}`)
      const lo = lit('minInclusive') ?? lit('minExclusive'), hi = lit('maxInclusive') ?? lit('maxExclusive')
      const c = (l) => ({ t: 'const', text: l.value, quoted: !NUMERIC.has(l.datatype?.value) })
      if (lo && hi && lit('minInclusive') && lit('maxInclusive') && lo.value === hi.value) return { t: 'vcmp', op: '≈', left: x, right: c(lo) }
      const cs = []
      if (lo) cs.push({ t: 'vcmp', op: lit('minExclusive') ? '>' : '≥', left: x, right: c(lo) })
      if (hi) cs.push({ t: 'vcmp', op: lit('maxExclusive') ? '<' : '≤', left: x, right: c(hi) })
      return cs.length === 1 ? cs[0] : cs.length ? { t: 'and', args: cs } : null
    }
    let parts
    if (vin) parts = g.list(vin).map(l => ({ t: 'vcmp', op: '≈', left: x, right: { t: 'const', text: l.language ? `${l.value}@${l.language.toLowerCase()}` : l.value, quoted: !NUMERIC.has(l.datatype?.value) } }))
    else if (ors.length) parts = g.list(ors[0]).map(partOf)
    else parts = [partOf(s)]
    if (!v || parts.some(p => !p)) return null
    const range = parts.length === 1 ? parts[0] : { t: 'or', args: parts }
    // the whole value type when its targets are every property into it
    // a value type's range, or a role's (∃ the role's fact → range)
    const m = objs.length === 1 && vocab.valuePropsOf(v).length > 1 ? member({ k: 'obj', v: objs[0] }) : null
    if (m) return { kind: 'range', formula: { t: 'forall', vars: [x], body: { t: 'implies', left: m.at(x), right: range } } }
    return { kind: 'range', formula: { t: 'forall', vars: [x], body: range } }
  }

  if (targets.length === 1) {
    const lang = languageFormula(s, g, vocab, targets[0])
    if (lang) return lang
    const from = member(targets[0])
    if (!from) return null
    const x = { typeId: from.player }
    // sh:or / sh:xone of members: inclusive- / exclusive-or on the target class
    for (const [list, xor] of [...ors.map(o => [o, false]), ...xones.map(o => [o, true])]) {
      const items = g.list(list)
      // a frequency of one role: sh:or ( [ path maxCount 0 ] [ path minCount lo maxCount hi ] )
      const freq = items.length === 2 && items.map(n => g.object(n, `${SH}property`)).every(Boolean)
        && g.value(g.object(items[0], `${SH}property`), `${SH}maxCount`) === '0'
      if (freq && !xor) {
        const pn = g.object(items[1], `${SH}property`)
        return frequency(pathMember(g.object(pn, `${SH}path`)), g.value(pn, `${SH}minCount`), g.value(pn, `${SH}maxCount`), from)
      }
      const ms = items.map(n => {
        const cls = g.object(n, `${SH}class`)
        if (cls) return member({ k: 'class', v: cls.value })
        const pn = g.object(n, `${SH}property`)
        return pn && g.value(pn, `${SH}minCount`) === '1' ? pathMember(g.object(pn, `${SH}path`)) : null
      })
      if (ms.some(m => !m)) return null
      const xx = { typeId: from.k === 'class' ? from.player : vocab.cls(targets[0].v)?.typeId ?? from.player }
      const tgt = vocab.cls(targets[0].v)?.typeId
      const y = { typeId: tgt ?? from.player }
      const or = { t: 'or', args: ms.map(m => m.at(y)) }
      if (!xor) return { kind: 'or', formula: { t: 'forall', vars: [y], body: or } }
      const pairs = []
      for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) pairs.push({ t: 'not', arg: { t: 'and', args: [ms[i].at(y), ms[j].at(y)] } })
      void xx
      return { kind: 'xor', formula: { t: 'forall', vars: [y], body: { t: 'and', args: [or, ...pairs] } } }
    }
    if (nots.length === 1 && !props.length) {
      const cls = g.object(nots[0], `${SH}class`)
      const m = cls && member({ k: 'class', v: cls.value })
      if (!m) return null
      return { kind: 'exclusion', from, to: [m], player: from.player, formula: { t: 'forall', vars: [x], body: { t: 'not', arg: { t: 'and', args: [from.at(x), m.at(x)] } } } }
    }
    // properties: minCount 1 (subset), maxCount 0 (exclusion), a frequency
    if (props.length) {
      const ps = props.map(pn => ({ m: pathMember(g.object(pn, `${SH}path`)), min: g.value(pn, `${SH}minCount`), max: g.value(pn, `${SH}maxCount`), pn }))
      if (ps.some(p => !p.m)) {
        // sh:equals / sh:disjoint between two properties
        return null
      }
      if (targets[0].k === 'class' && ps.length === 1 && !(ps[0].min === '1' && ps[0].max == null)) return frequency(ps[0].m, ps[0].min, ps[0].max, from)
      if (ps.every(p => p.min === '1' && p.max == null)) {
        if (ps.length !== 1) return { kind: 'subset', from, to: ps.map(p => p.m), player: from.player }
        return { kind: 'subset', from, to: [ps[0].m], player: from.player, formula: { t: 'forall', vars: [x], body: { t: 'implies', left: from.at(x), right: ps[0].m.at(x) } } }
      }
      if (ps.every(p => p.max === '0' && p.min == null)) {
        const pairs = ps.map(p => ({ t: 'not', arg: { t: 'and', args: [from.at(x), p.m.at(x)] } }))
        return { kind: 'exclusion', from, to: ps.map(p => p.m), player: from.player, formula: { t: 'forall', vars: [x], body: pairs.length === 1 ? pairs[0] : { t: 'and', args: pairs } } }
      }
    }
    if (g.objects(s, `${SH}class`).length === 1 && !props.length) {
      const m = member({ k: 'class', v: g.object(s, `${SH}class`).value })
      if (!m) return null
      return { kind: 'subset', from, to: [m], player: from.player, formula: { t: 'forall', vars: [x], body: { t: 'implies', left: from.at(x), right: m.at(x) } } }
    }
  }
  // sh:equals / sh:disjoint: [ sh:path p (or its inverse) ; sh:equals q ]
  if (props.length === 1) {
    const pn = props[0]
    const eq = g.object(pn, `${SH}equals`), dj = g.object(pn, `${SH}disjoint`)
    const q = iri(eq ?? dj)
    if (!q) return null
    const path = g.object(pn, `${SH}path`)
    const inv = path?.termType === 'BlankNode' ? g.object(path, `${SH}inversePath`) : null
    const p = inv ? inv.value : iri(path)
    const P = vocab.prop(p), Q = vocab.prop(q)
    if (!P || !Q) return null
    const plP = vocab.players(P.factId)
    // the focus x and value y: p(x, y) (or p(y, x) for the inverse) and q(x, y)
    const at = (pr, x, y, reverse) => { const args = []; args[reverse ? pr.obj : pr.subj] = x; args[reverse ? pr.subj : pr.obj] = y; return { t: 'fact', factId: pr.factId, args } }
    const types = inv ? [plP[P.obj], plP[P.subj]] : [plP[P.subj], plP[P.obj]]
    const props2 = [{ key: `${p}${inv ? '^' : ''}`, at: (x, y) => at(P, x, y, !!inv) }, { key: q, at: (x, y) => at(Q, x, y, false) }]
    const kind = eq ? 'pairEquality' : 'pairExclusion'
    const [x, y] = [{ typeId: types[0] }, { typeId: types[1] }]
    const body = eq ? { t: 'iff', left: props2[0].at(x, y), right: props2[1].at(x, y) } : { t: 'not', arg: { t: 'and', args: [props2[0].at(x, y), props2[1].at(x, y)] } }
    return { kind, types, props: props2, formula: { t: 'forall', vars: [x, y], body } }
  }
  return null

  // ∀x (∃ȳ F(…x…) → ∃^{lo..hi} ȳ F(…x…)) for a frequency of one role
  function frequency(m, min, max, from) {
    if (!m) return null
    const lo = min != null ? Number(min) : 1, hi = max != null ? Number(max) : null
    const x = { typeId: m.player }
    const some = m.at(x)
    const body = some.t === 'exists' ? some.body : some
    const ys = some.t === 'exists' ? some.vars : []
    const c = hi == null ? { t: 'count', op: '≥', n: lo } : lo === hi ? { t: 'count', op: '=', n: lo } : lo <= 1 ? { t: 'count', op: '≤', n: hi } : { t: 'count', op: '..', n: lo, m: hi }
    // a fresh copy of the role's atom for the count
    const again = m.at(x)
    void from
    return { kind: 'frequency', formula: { t: 'forall', vars: [x], body: { t: 'implies', left: { t: 'exists', vars: ys, body }, right: { ...c, vars: again.t === 'exists' ? again.vars : [], body: again.t === 'exists' ? again.body : again } } } }
  }
}
