// FBM logic formulas as text that a program reads back (the OWL export's
// ffbm:formula, stage 5a of the OWL plan): elements are named by tokens the
// caller gives (in the OWL export their IRIs, :Person, :hasEmail), variables
// x1, x2, … with their types where they are bound. The syntax:
//
//   ∀ x1 ∈ T, x2 ∈ U . F    ∃ x1 ∈ T . F      ∃≤n / ∃≥n / ∃=n / ∃n..m x1 ∈ T . F
//   ¬F   (F ∧ G ∧ …)   (F ∨ G ∨ …)   (F → G)   (F ↔ G)   ⊤
//   obligatory(F)   possible(F)   forbidden(F)
//   :fact(x1, x2)   :Type(x1)          a fact atom (args in roles order) or a type atom
//   x1 = x2   x1 ≠ x2                   object (in)equality
//   t ≈ u   t ≉ u   t < u   t ≤ u   t > u   t ≥ u    value comparisons
//   pred(t, …)                          a data predicate
// with data terms
//   x1   "text"   15   #"raw"   op(t, …)   (if F then t else u)
//   sum{x1 ∈ T, x2 ∈ U | F | t}   count{x1 ∈ T | F}   sum!{…} (distinct)
//   TC[x1 ∈ T ; x2 ∈ T | F](x3 ; x4)   TC*[…]   over tuples: TC[x1 ∈ T, x2 ∈ U ; x3 ∈ T, x4 ∈ U | F](x5, x6 ; x7, x8)
// A variable over the intersection of types is x1 ∈ T&U. A quoted constant is
// a JSON string; an unquoted one a number, else #"…".
//
// formulaToText(formula, { type, fact }) names elements by type(id) and
// fact(id); parseFormulaText(text, resolve) gives a formula back, resolve
// mapping a token to { kind: 'type' | 'fact', id } (or null).

import { tcParts } from './formula.js'

const CMP = new Set(['=', '≠'])
const VCMP = new Set(['≈', '≉', '<', '≤', '>', '≥'])

export function formulaToText(formula, names) {
  // each binder names its variables afresh (a formula may bind one variable
  // object twice, in scopes apart)
  const ids = new Map()
  let next = 0
  const v = (x) => { if (!ids.has(x)) ids.set(x, `x${++next}`); return ids.get(x) }
  const typeTok = (id) => names.type(id) ?? `@${id}`
  const decl = (x) => { ids.set(x, `x${++next}`); return `${ids.get(x)} ∈ ${(x.typeIds ?? [x.typeId]).map(typeTok).join('&')}` }
  const decls = (vs) => vs.map(decl).join(', ')
  const isVar = (t) => t && !t.t && 'typeId' in t
  const term = (t) => {
    if (isVar(t)) return v(t)
    switch (t?.t) {
      case 'const':
        if (t.quoted !== false) return JSON.stringify(String(t.text))
        return /^-?\d+(\.\d+)?$/.test(String(t.text)) ? String(t.text) : `#${JSON.stringify(String(t.text))}`
      case 'fn': return `${t.op}(${t.args.map(term).join(', ')})`
      case 'ite': return `(if ${f(t.cond)} then ${term(t.then)} else ${term(t.else)})`
      case 'agg': return `${t.fn}${t.distinct ? '!' : ''}{${decls(t.vars)} | ${f(t.cond)}${t.term ? ` | ${term(t.term)}` : ''}}`
    }
    throw new Error(`a term that has no text form (${t?.t})`)
  }
  const f = (n) => {
    switch (n.t) {
      case 'forall': return `∀ ${decls(n.vars)} . ${f(n.body)}`
      case 'exists': return `∃ ${decls(n.vars)} . ${f(n.body)}`
      case 'count': return `∃${n.op === '..' ? `${n.n}..${n.m}` : `${n.op}${n.n}`} ${decls(n.vars)} . ${f(n.body)}`
      case 'and': return `(${n.args.map(f).join(' ∧ ')})`
      case 'or': return `(${n.args.map(f).join(' ∨ ')})`
      case 'implies': return `(${f(n.left)} → ${f(n.right)})`
      case 'iff': return `(${f(n.left)} ↔ ${f(n.right)})`
      case 'not': return `¬${f(n.arg)}`
      case 'possible': case 'obligatory': case 'forbidden': return `${n.t}(${f(n.arg)})`
      case 'true': return '⊤'
      case 'fact': return `${names.fact(n.factId) ?? `@${n.factId}`}(${n.args.map(v).join(', ')})`
      case 'type': return `${typeTok(n.typeId)}(${v(n.arg)})`
      case 'cmp': case 'vcmp': return `${term(n.left)} ${n.op} ${term(n.right)}`
      case 'dpred': return `${n.op}(${n.args.map(term).join(', ')})`
      case 'tc': {
        const { v: a, w: b, s, t } = tcParts(n)
        const ends = `(${s.map(v).join(', ')} ; ${t.map(v).join(', ')})`
        const saved = new Map(ids)
        const inner = `[${decls(a)} ; ${decls(b)} | ${f(n.body)}]`
        for (const x of [...a, ...b]) { if (saved.has(x)) ids.set(x, saved.get(x)); else ids.delete(x) }
        return `TC${n.star ? '*' : ''}${inner}${ends}`
      }
    }
    throw new Error(`a formula that has no text form (${n.t})`)
  }
  return f(formula)
}

// ── reading it back ─────────────────────────────────────────────────────────
const SYMBOLS = ['∀', '∃', '∈', '¬', '∧', '∨', '→', '↔', '⊤', '(', ')', '[', ']', '{', '}', ',', ';', '|', '.', ':', '&', '!', '*',
  '≈', '≉', '<', '≤', '>', '≥', '=', '≠']

function tokenize(text) {
  const out = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      out.push({ k: 'str', v: JSON.parse(text.slice(i, j + 1)) }); i = j + 1; continue
    }
    if (c === '#' && text[i + 1] === '"') {
      let j = i + 2
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      out.push({ k: 'raw', v: JSON.parse(text.slice(i + 1, j + 1)) }); i = j + 1; continue
    }
    if (c === '<') {
      const j = text.indexOf('>', i)
      // an IRI <…> (no spaces), else the comparison <
      if (j > i && !/\s/.test(text.slice(i + 1, j)) && /[:/]/.test(text.slice(i + 1, j))) { out.push({ k: 'name', v: text.slice(i, j + 1) }); i = j + 1; continue }
    }
    if ((c === ':' || c === '@') && /[\p{L}\p{N}_]/u.test(text[i + 1] ?? '')) {
      let j = i + 1
      while (j < text.length && /[\p{L}\p{N}_\-%]/u.test(text[j])) j++
      // a link fact type: :Enrolment!il_1
      if (text.startsWith('!il', j)) { j += 3; while (j < text.length && /[\p{L}\p{N}_]/u.test(text[j])) j++ }
      out.push({ k: 'name', v: text.slice(i, j) }); i = j; continue
    }
    const num = /^-?\d+(\.\d+)?/.exec(text.slice(i))
    if (num && !(c === '-' && out.length && ['id', 'num', 'str', 'raw'].includes(out.at(-1).k))) {
      // a range n..m: stop the number before ..
      const t = text.slice(i).startsWith(num[0] + '.') && text[i + num[0].length + 1] === '.' ? num[0].replace(/\.\d*$/, '') : num[0]
      out.push({ k: 'num', v: t }); i += t.length; continue
    }
    if (text.startsWith('..', i)) { out.push({ k: 'sym', v: '..' }); i += 2; continue }
    if (/[\p{L}_]/u.test(c)) {
      let j = i
      while (j < text.length && /[\p{L}\p{N}_]/u.test(text[j])) j++
      out.push({ k: 'id', v: text.slice(i, j) }); i = j; continue
    }
    if (SYMBOLS.includes(c)) { out.push({ k: 'sym', v: c }); i++; continue }
    throw new Error(`unexpected "${c}" at ${i}`)
  }
  return out
}

export function parseFormulaText(text, resolve) {
  const toks = tokenize(text)
  let p = 0
  const peek = (k = 0) => toks[p + k]
  const isSym = (s, k = 0) => peek(k)?.k === 'sym' && peek(k).v === s
  const eat = (s) => { if (!isSym(s)) throw new Error(`expected "${s}" at token ${p} (${peek()?.v ?? 'end'})`); p++ }
  const vars = new Map()
  const res = (tok, kind) => {
    const r = resolve(tok, kind)
    if (!r || (kind && r.kind !== kind)) throw new Error(`unknown ${kind ?? 'name'} ${tok}`)
    return r.id
  }
  const decl = () => {
    const name = peek(); if (name?.k !== 'id') throw new Error(`expected a variable at token ${p}`)
    p++
    eat('∈')
    const types = [res(peek().v, 'type')]; p++
    while (isSym('&')) { p++; types.push(res(peek().v, 'type')); p++ }
    const x = types.length > 1 ? { typeId: types[0], typeIds: types } : { typeId: types[0] }
    vars.set(name.v, x)
    return x
  }
  const decls = () => { const out = [decl()]; while (isSym(',')) { p++; out.push(decl()) } return out }
  const varRef = () => {
    const t = peek(); if (t?.k !== 'id' || !vars.has(t.v)) throw new Error(`unknown variable ${t?.v}`)
    p++; return vars.get(t.v)
  }
  const varList = () => { const out = [varRef()]; while (isSym(',')) { p++; out.push(varRef()) } return out }

  function formula() {
    const left = unary()
    return left
  }
  function unary() {
    const t = peek()
    if (!t) throw new Error('unexpected end')
    if (t.k === 'sym') {
      if (t.v === '∀' || t.v === '∃') {
        p++
        let count = null
        if (t.v === '∃' && (isSym('≤') || isSym('≥') || isSym('=') || isSym('<') || isSym('>') || peek()?.k === 'num')) {
          if (peek().k === 'num') { const n = Number(peek().v); p++; eat('..'); const m = Number(peek().v); p++; count = { op: '..', n, m } }
          else { const op = peek().v; p++; count = { op, n: Number(peek().v) }; p++ }
        }
        const vs = decls(); eat('.')
        const body = unary()
        if (count) return { t: 'count', ...count, vars: vs, body }
        return { t: t.v === '∀' ? 'forall' : 'exists', vars: vs, body }
      }
      if (t.v === '¬') { p++; return { t: 'not', arg: unary() } }
      if (t.v === '⊤') { p++; return { t: 'true' } }
      if (t.v === '(') {
        // a group: connectives, or a comparison whose left term starts with (
        const save = p
        p++
        if (peek()?.k === 'id' && peek().v === 'if') { p = save; return comparison() }
        const first = formula()
        if (isSym(')')) { p++; return first }
        const op = peek()?.v
        if (op === '→' || op === '↔') { p++; const right = formula(); eat(')'); return { t: op === '→' ? 'implies' : 'iff', left: first, right } }
        if (op === '∧' || op === '∨') {
          const args = [first]
          while (isSym(op)) { p++; args.push(formula()) }
          eat(')')
          return { t: op === '∧' ? 'and' : 'or', args }
        }
        throw new Error(`expected a connective at token ${p}`)
      }
    }
    if (t.k === 'id' && ['obligatory', 'possible', 'forbidden'].includes(t.v) && isSym('(', 1)) {
      p += 2; const arg = formula(); eat(')'); return { t: t.v, arg }
    }
    if (t.k === 'id' && (t.v === 'TC') && (isSym('[', 1) || isSym('*', 1))) return comparison()
    if (t.k === 'name') {
      p++
      eat('(')
      const args = isSym(')') ? [] : varList()
      eat(')')
      const r = resolve(t.v, args.length === 1 ? 'type' : 'fact')
      if (!r) throw new Error(`unknown name ${t.v}`)
      return r.kind === 'type' ? { t: 'type', typeId: r.id, arg: args[0] } : { t: 'fact', factId: r.id, args }
    }
    if (t.k === 'id' && !vars.has(t.v) && isSym('(', 1)) {
      // a data predicate
      p += 2
      const args = isSym(')') ? [] : terms()
      eat(')')
      return { t: 'dpred', op: t.v, args }
    }
    return comparison()
  }
  function comparison() {
    const left = term()
    const op = peek()?.v
    if (CMP.has(op)) { p++; return { t: 'cmp', op, left, right: term() } }
    if (VCMP.has(op)) { p++; return { t: 'vcmp', op, left, right: term() } }
    if (left?.t === 'tc') return left
    throw new Error(`expected a comparison at token ${p}`)
  }
  function terms() { const out = [term()]; while (isSym(',')) { p++; out.push(term()) } return out }
  function term() {
    const t = peek()
    if (!t) throw new Error('unexpected end')
    if (t.k === 'str') { p++; return { t: 'const', text: t.v, quoted: true } }
    if (t.k === 'num') { p++; return { t: 'const', text: t.v, quoted: false } }
    if (t.k === 'raw') { p++; return { t: 'const', text: t.v, quoted: false } }
    if (isSym('(') && peek(1)?.k === 'id' && peek(1).v === 'if') {
      p += 2
      const cond = formula()
      if (peek()?.v !== 'then') throw new Error('expected then'); p++
      const then = term()
      if (peek()?.v !== 'else') throw new Error('expected else'); p++
      const other = term()
      eat(')')
      return { t: 'ite', cond, then, else: other }
    }
    if (t.k === 'id' && t.v === 'TC' && (isSym('[', 1) || isSym('*', 1))) {
      p++
      const star = isSym('*'); if (star) p++
      eat('[')
      const a = decls(); eat(';'); const b = decls(); eat('|')
      const body = formula(); eat(']')
      eat('('); const s = varList(); eat(';'); const e = varList(); eat(')')
      return { t: 'tc', star, vars: [...a, ...b], body, args: [...s, ...e] }
    }
    if (t.k === 'id' && vars.has(t.v) && !isSym('(', 1) && !isSym('{', 1)) { p++; return vars.get(t.v) }
    if (t.k === 'id' && (isSym('{', 1) || (isSym('!', 1) && isSym('{', 2)))) {
      p++
      const distinct = isSym('!'); if (distinct) p++
      eat('{')
      const vs = decls(); eat('|')
      const cond = formula()
      let tm = null
      if (isSym('|')) { p++; tm = term() }
      eat('}')
      return { t: 'agg', fn: t.v, distinct, vars: vs, cond, term: tm }
    }
    if (t.k === 'id' && isSym('(', 1)) {
      p += 2
      const args = isSym(')') ? [] : terms()
      eat(')')
      return { t: 'fn', op: t.v, args }
    }
    throw new Error(`expected a term at token ${p} (${t.v})`)
  }
  const out = formula()
  if (p < toks.length) throw new Error(`unexpected ${toks[p].v} at token ${p}`)
  return out
}
