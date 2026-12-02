// Constraints as SQL (formula plan, step 4).
//
// A constraint of a relational schema (encoding B: a row is an instance t of
// its table's entity type, a column c with value v is the fact c(t, v)) is
// written from its formula (formula.js syntax tree, as formalise gives it):
//
//   - a formula ∀t φ about one row t of a table, whose φ reads only that row,
//     becomes CHECK (φ'): a column c read as v is the value of c when it is
//     not NULL, so ∀v (c(t, v) → p(v)) is "c IS NULL OR p(c)" and ∃v (c(t, v)
//     ∧ p(v)) is "c IS NOT NULL AND p(c)";
//   - any other formula becomes a query that returns its violations: for
//     ∀x̄ (φ → ψ) the x̄ for which φ holds and ψ does not, with each quantifier
//     an EXISTS over the tables its variables range over, and a transitive
//     closure [TC_{v,w} φ](s, t) a WITH RECURSIVE query of what s reaches.
//
// Values bound to variables are never NULL, so every condition written here
// is true or false, never unknown (SQL's third value): where a negation could
// meet a NULL, the condition says IS NULL or IS DISTINCT FROM.
//
// formulaToSql(formula, model, names) → { check: { tableId, text } } |
//   { query: text, deontic, tables: [tableId] } | { error }, with model from relationalModel
//   and names(Var) → a display name for a column of the query's result;
//   qualify(table) → the table's name as written in FROM (default: quoted).

import { quoteIdent, sqlDialect, tsqlBooleans } from './sqlNames.js'
import { makeContext, constraintEntries } from '../logic/constraintFormulas.js'
import { renderFormula, formulaToString } from '../logic/renderFormula.js'
import { valueKindName } from '../utils/datatypeValues.js'
import { tcParts } from '../logic/formula.js'

// The variables a formula or term reads that it does not bind itself.
function freeVars(node) {
  const refs = new Set(), decl = new Set()
  const walk = (x) => {
    if (Array.isArray(x)) { x.forEach(walk); return }
    if (!x || typeof x !== 'object') return
    if (!x.t && 'typeId' in x) { refs.add(x); return }
    for (const [k, v] of Object.entries(x)) {
      if (k === 'vars' && Array.isArray(v)) v.forEach(d => decl.add(d))
      else walk(v)
    }
  }
  walk(node)
  return new Set([...refs].filter(v => !decl.has(v)))
}

// A column of text: a constant compared with it is a string, even when it
// looks like a number ('0736').
const isText = (col) => valueKindName(col?.vt?.datatypeAssignment) === 'string'
const quoted = (text) => `'${String(text).replace(/'/g, "''")}'`

class Unsupported extends Error {}
const no = (what) => { throw new Unsupported(what) }

const conjuncts = (f) => (!f ? [] : f.t === 'and' ? f.args.flatMap(conjuncts) : f.t === 'true' ? [] : [f])
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/
// (MySQL and SQLite read 'true' as text, not a truth value.)
const literal = (text) => (NUMBER.test(String(text).trim()) ? String(text).trim()
  : /^(true|false)$/i.test(String(text).trim()) && ['mysql', 'sqlite'].includes(sqlDialect()) ? String(text).trim().toUpperCase()
    : `'${String(text).replace(/'/g, "''")}'`)
const VCMP = { '≈': '=', '≉': '<>', '<': '<', '≤': '<=', '>': '>', '≥': '>=' }
const COUNT = { '≤': '<=', '≥': '>=', '=': '=' }
function balanced(s) {
  let d = 0
  for (const ch of s) { if (ch === '(') d++; if (ch === ')' && --d < 0) return false }
  return d === 0
}
// Whether s is prefix(…) with the parenthesis closing at its end.
const wraps = (s, prefix) => s.startsWith(`${prefix}(`) && s.endsWith(')') && balanced(s.slice(prefix.length + 1, -1))
// The text with quoted strings and parenthesised parts left out.
const topLevel = (s) => {
  let out = '', d = 0, quote = null
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = null; continue }
    if (ch === "'" || ch === '"') { quote = ch; continue }
    if (ch === '(') { d++; continue }
    if (ch === ')') { d--; continue }
    if (!d) out += ch
  }
  return out
}
// Parentheses where s would bind less tightly than its context: a term or
// condition with an operator at its top level.
const paren = (s) => (/[\s|+*/-]/.test(topLevel(s).trim()) && !wraps(s, 'EXISTS ') && !wraps(s, 'NOT EXISTS ') ? `(${s})` : s)
// a AND b AND c as [a, b, c] (outside parentheses and strings).
const splitAnd = (s) => splitTop(s, 'AND')
function splitTop(s, op) {
  const out = []
  let d = 0, quote = null, last = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quote) { if (ch === quote) quote = null; continue }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') d++
    else if (ch === ')') d--
    else if (!d && s.startsWith(` ${op} `, i) && !/ BETWEEN \S+$/.test(s.slice(last, i))) { out.push(s.slice(last, i)); last = i + op.length + 2; i += op.length + 1 }
  }
  out.push(s.slice(last))
  return out
}
const hasTop = (s, word) => topLevel(s).includes(` ${word} `)
const conj = (xs) => (xs.length ? xs.map(x => (xs.length > 1 && hasTop(x, 'OR') ? `(${x})` : x)).join(' AND ') : 'TRUE')
// x = 'a' OR x = 'b' as x IN ('a', 'b').
const EQ_CONST = /^(.+?) = ('(?:[^']|'')*'|[+-]?[\d.]+(?:[eE][+-]?\d+)?)$/s
const inLists = (xs) => {
  const out = []
  for (const x of xs) {
    const m = !/ (AND|OR) /.test(topLevel(x)) && EQ_CONST.exec(x)
    const prev = out[out.length - 1]
    if (m && prev?.lhs === m[1]) prev.values.push(m[2])
    else out.push(m ? { lhs: m[1], values: [m[2]] } : { text: x })
  }
  return out.map(o => (o.text != null ? o.text : o.values.length > 1 ? `${o.lhs} IN (${o.values.join(', ')})` : `${o.lhs} = ${o.values[0]}`))
}
const disj = (xs0) => {
  const xs = inLists(xs0)
  return xs.length ? xs.map(x => (xs.length > 1 && hasTop(x, 'AND') ? `(${x})` : x)).join(' OR ') : 'FALSE'
}
const NEGATED = [[' IS NOT NULL', ' IS NULL'], [' IS NOT DISTINCT FROM ', ' IS DISTINCT FROM ']]
const negate = (s) => {
  if (s === 'TRUE') return 'FALSE'
  if (s === 'FALSE') return 'TRUE'
  if (wraps(s, 'NOT ')) return s.slice(5, -1)
  if (wraps(s, 'NOT EXISTS ')) return s.slice(4)
  if (wraps(s, 'EXISTS ')) return `NOT ${s}`
  const top = topLevel(s)
  // De Morgan, when each part negates without NOT.
  for (const [op, dual] of [['AND', 'OR'], ['OR', 'AND']]) {
    if (!top.includes(` ${op} `) || top.includes(` ${dual} `) || / BETWEEN /.test(top)) continue
    const parts = splitTop(s, op).map(p => negate(/^\(.*\)$/s.test(p) && balanced(p.slice(1, -1)) ? p.slice(1, -1) : p))
    if (parts.every(p => !p.startsWith('NOT ('))) return (op === 'AND' ? disj : conj)(parts)
  }
  if (!/ (AND|OR) /.test(top)) {
    for (const [a, b] of NEGATED) {
      if (top.split(a).length === 2 && !top.includes(b)) return s.replace(a, b)
      if (top.split(b).length === 2 && !top.includes(a)) return s.replace(b, a)
    }
    const cmp = [[' <> ', ' = '], [' <= ', ' > '], [' >= ', ' < '], [' = ', ' <> '], [' < ', ' >= '], [' > ', ' <= ']]
    for (const [a, b] of cmp) if (top.split(a).length === 2 && !/[<>=!~]/.test(top.replace(a, ''))) return s.replace(a, b)
  }
  return `NOT (${s})`
}

// Null-safe (in)equality: PostgreSQL's IS [NOT] DISTINCT FROM; Oracle has
// none, and DECODE treats two NULLs as equal.
// MySQL's is <=>, SQLite's IS.
const distinctSql = (a, b, distinct = true) => (sqlDialect() === 'oracle'
  ? `DECODE(${a}, ${b}, ${distinct ? 0 : 1}, ${distinct ? 1 : 0}) = 1`
  : sqlDialect() === 'mysql' ? (distinct ? `NOT (${a} <=> ${b})` : `${a} <=> ${b}`)
    : sqlDialect() === 'sqlite' ? `${a} IS ${distinct ? 'NOT ' : ''}${b}`
      : `${a} IS ${distinct ? '' : 'NOT '}DISTINCT FROM ${b}`)
// Oracle's names for some data operators and casts (the rest are the same).
const ORACLE_CASTS = { asInteger: 'NUMBER(19)', asDecimal: 'NUMBER', asFloat: 'BINARY_DOUBLE', asBoolean: 'BOOLEAN', asDate: 'DATE', asDatetime: 'TIMESTAMP' }
const ORACLE_FUNC = { ceiling: 'ceil', truncate: 'trunc' }
// A regular expression as a T-SQL LIKE pattern, or null: ^ and $ at the
// ends, and in between only literal characters, . (any one), .* (any run)
// and [classes] (T-SQL's LIKE has them).
export function regexToLike(re) {
  const m = /^\^(.*)\$$/s.exec(re)
  if (!m) return null
  let out = ''
  const body = m[1]
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '.' && body[i + 1] === '*') { out += '%'; i++; continue }
    if (c === '.') { out += '_'; continue }
    if (c === '[') {
      const j = body.indexOf(']', i + 2)
      if (j < 0) return null
      const cls = body.slice(i, j + 1)
      if (/\\/.test(cls)) return null
      out += cls.replace(/^\[\^/, '[^')
      i = j
      continue
    }
    if (c === '\\') { const d = body[++i]; if (d == null || /[A-Za-z0-9]/.test(d)) return null; out += /[%_[]/.test(d) ? `[${d}]` : d; continue }
    if (/[*+?(){}|^$]/.test(c)) return null
    out += /[%_]/.test(c) ? `[${c}]` : c
  }
  return out
}

// T-SQL's (SQL Server 2022): casts, and the functions named or used otherwise.
const TSQL_CASTS = { asInteger: 'BIGINT', asDecimal: 'DECIMAL(38, 10)', asFloat: 'FLOAT', asBoolean: 'BIT', asDate: 'DATE', asDatetime: 'DATETIME2', asTime: 'TIME' }
const TSQL_DATEPART = { year: 'YEAR', month: 'MONTH', day: 'DAY', hour: 'HOUR', minute: 'MINUTE', second: 'SECOND' }
function tsqlTerm(op, args) {
  const [a, b] = args
  switch (op) {
    case 'concat': return `CONCAT(${args.join(', ')})`
    case 'toText': return `CAST(${a} AS NVARCHAR(MAX))`
    case 'round': return `ROUND(${a}, ${b ?? 0})`
    case 'roundInt': return `ROUND(${a}, 0)`
    case 'truncate': return `ROUND(${a}, ${b ?? 0}, 1)`
    case 'length': return `LEN(${a})`
    case 'substring': return `SUBSTRING(${a}, ${b}, ${args[2] ?? `LEN(${a})`})`
    case 'mod': return `(${a} % ${b})`
    case 'idiv': return `ROUND(${a} / ${b}, 0, 1)`
    case 'makeDate': return `DATEFROMPARTS(${args.join(', ')})`
    // ISO day of the week (Monday 1), whatever DATEFIRST is.
    case 'dayOfWeek': return `((DATEPART(WEEKDAY, ${a}) + @@DATEFIRST + 5) % 7 + 1)`
  }
  if (TSQL_CASTS[op]) return `CAST(${a} AS ${TSQL_CASTS[op]})`
  if (TSQL_DATEPART[op]) return `DATEPART(${TSQL_DATEPART[op]}, ${a})`
  return null
}

// MySQL 8.4's (|| is OR there, so text is joined by CONCAT).
const MYSQL_CASTS = { asInteger: 'SIGNED', asDecimal: 'DECIMAL(38, 10)', asFloat: 'DOUBLE', asDate: 'DATE', asDatetime: 'DATETIME(6)', asTime: 'TIME(6)' }
function mysqlTerm(op, args) {
  const [a, b] = args
  switch (op) {
    case 'concat': return `CONCAT(${args.join(', ')})`
    case 'toText': return `CAST(${a} AS CHAR)`
    case 'asBoolean': return `(${a} <> 0)`
    case 'truncate': return `TRUNCATE(${a}, ${b ?? 0})`
    case 'length': return `CHAR_LENGTH(${a})`
    case 'substring': return `SUBSTRING(${args.join(', ')})`
    case 'idiv': return `(${a} DIV ${b})`
    case 'makeDate': return `STR_TO_DATE(CONCAT_WS('-', ${args.join(', ')}), '%Y-%m-%d')`
    case 'dayOfWeek': return `(WEEKDAY(${a}) + 1)`
  }
  if (MYSQL_CASTS[op]) return `CAST(${a} AS ${MYSQL_CASTS[op]})`
  return null
}
// SQLite's (3.35 or later, with its math functions): dates and times are
// text, read by strftime.
const SQLITE_PART = { year: '%Y', month: '%m', day: '%d', hour: '%H', minute: '%M', second: '%S' }
function sqliteTerm(op, args) {
  const [a, b] = args
  switch (op) {
    case 'toText': return `CAST(${a} AS TEXT)`
    case 'asInteger': return `CAST(${a} AS INTEGER)`
    case 'asDecimal': return `CAST(${a} AS NUMERIC)`
    case 'asFloat': return `CAST(${a} AS REAL)`
    case 'asBoolean': return `(${a} <> 0)`
    case 'asDate': return `date(${a})`
    case 'asDatetime': return `datetime(${a})`
    case 'asTime': return `time(${a})`
    case 'least': return `min(${args.join(', ')})`
    case 'greatest': return `max(${args.join(', ')})`
    case 'ceiling': return `ceil(${a})`
    case 'truncate': return b == null ? `trunc(${a})` : `(trunc(${a} * power(10, ${b})) / power(10, ${b}))`
    case 'idiv': return `CAST(${a} / ${b} AS INTEGER)`
    case 'mod': return `(${a} % ${b})`
    case 'makeDate': return `printf('%04d-%02d-%02d', ${args.join(', ')})`
    case 'dayOfWeek': return `((CAST(strftime('%w', ${a}) AS INTEGER) + 6) % 7 + 1)`
  }
  if (SQLITE_PART[op]) return `CAST(strftime('${SQLITE_PART[op]}', ${a}) AS INTEGER)`
  return null
}

// Data operators (dataOperators.js OPS) in PostgreSQL.
const INFIX = { add: '+', sub: '-', mul: '*', div: '/', concat: '||' }
const CASTS = { asInteger: 'integer', asDecimal: 'numeric', asFloat: 'double precision', asBoolean: 'boolean', asDate: 'date', asDatetime: 'timestamp', asTime: 'time' }
const FUNC = { abs: 'abs', least: 'least', greatest: 'greatest', round: 'round', roundInt: 'round', floor: 'floor', ceiling: 'ceiling',
  truncate: 'trunc', power: 'power', sqrt: 'sqrt', length: 'length', substring: 'substr', upper: 'upper', lower: 'lower', trim: 'trim',
  mod: 'mod', idiv: 'div', makeDate: 'make_date' }
const EXTRACT = { year: 'YEAR', month: 'MONTH', day: 'DAY', hour: 'HOUR', minute: 'MINUTE', second: 'SECOND', dayOfWeek: 'ISODOW' }

// ∀x ∀y φ as ∀x, y φ (and the same for ∃).
const merged = (g) => {
  if (g?.t !== 'forall' && g?.t !== 'exists') return g
  const vars = [...g.vars]
  let body = g.body
  while (body?.t === g.t) { vars.push(...body.vars); body = body.body }
  return { ...g, vars, body }
}

// A data operator applied to SQL values, in the current dialect.
export function opSql(op, args) {
  if (sqlDialect() === 'sqlserver') { const x = tsqlTerm(op, args); if (x) return x }
  if (sqlDialect() === 'mysql') { const x = mysqlTerm(op, args); if (x) return x }
  if (sqlDialect() === 'sqlite') { const x = sqliteTerm(op, args); if (x) return x }
  if (INFIX[op]) return args.map(paren).join(` ${INFIX[op]} `)
  if (op === 'neg') return `-${paren(args[0])}`
  if (sqlDialect() === 'oracle') {
    if (op === 'toText') return `TO_CHAR(${args[0]})`
    if (CASTS[op]) return ORACLE_CASTS[op] ? `CAST(${args[0]} AS ${ORACLE_CASTS[op]})` : no(`the cast ${op} in Oracle`)
    if (op === 'dayOfWeek') return `(TRUNC(${args[0]}) - TRUNC(${args[0]}, 'IW') + 1)`
    if (op === 'idiv') return `TRUNC(${args[0]} / ${args[1]})`
    if (op === 'makeDate') return no('makeDate in Oracle')
    if (EXTRACT[op]) return `EXTRACT(${EXTRACT[op]} FROM ${args[0]})`
    if (FUNC[op]) return `${ORACLE_FUNC[op] ?? FUNC[op]}(${args.join(', ')})`
  }
  if (op === 'toText') return `CAST(${args[0]} AS text)`
  if (CASTS[op]) return `CAST(${args[0]} AS ${CASTS[op]})`
  if (EXTRACT[op]) return `EXTRACT(${EXTRACT[op]} FROM ${args[0]})`
  if (FUNC[op]) return `${FUNC[op]}(${args.join(', ')})`
  return no(`the data operator ${op}`)
}

export function formulaToSql(formula, model, names = () => null, { qualify = null } = {}) {
  const q = quoteIdent
  // The tables a query reads (its constraint triggers fire on them).
  const readTables = new Set()
  const tableName = (table) => { readTables.add(table.id); return qualify ? qualify(table) : q(table.name) }
  const tableById = new Map(model.tables.map(t => [t.id, t]))
  let f = formula
  const deontic = f?.t === 'obligatory'
  if (deontic) f = f.arg
  f = merged(f)
  let n = 0
  let subqueries = false
  // T-SQL: recursive WITH queries, written at the top of the query.
  const ctes = []

  // env: Var → { row: alias (null: the row of a CHECK), table } | { sql }
  const valueOf = (env, v) => {
    const b = env.get(v) ?? no('a variable is used outside its quantifier')
    if (b.sql == null) no('a row is used as a value')
    return b.sql
  }
  const colSql = (alias, col) => (alias ? `${alias}.${q(col.name)}` : q(col.name))
  const keyOf = (b) => {
    const pk = b.table.pk ?? no(`table ${b.table.name} has no primary key to compare rows by`)
    return pk.map(c => colSql(b.row, c))
  }
  const rowsEqual = (a, b) => {
    const ka = keyOf(a), kb = keyOf(b)
    return conj(ka.map((k, i) => `${k} = ${kb[i]}`))
  }

  const term = (t, env, text = false) => {
    if (t && !t.t) return valueOf(env, t)
    switch (t?.t) {
      case 'const': return text ? quoted(t.text) : literal(t.text)
      case 'fn': return opSql(t.op, t.args.map(a => term(a, env)))
      case 'ite': return `CASE WHEN ${cond(t.cond, env)} THEN ${term(t.then, env)} ELSE ${term(t.else, env)} END`
      case 'agg': {
        // An ∃ in the condition whose rows give the aggregate's variables
        // is taken out; the bag is then one row per binding of the
        // variables (SELECT DISTINCT of their values and the term's).
        // A condition that is a union of cases: the bag is the union of
        // each case's bindings.
        if (t.cond?.t === 'or' && t.cond.args.length > 1) {
          const z = `z${++n}`
          const rows = t.cond.args.map(c => {
            const b0 = bind(t.vars, conjuncts(c), env, true)
            const b = { ...b0, where: [...b0.where, ...b0.rest.map(a => ({ sql: cond(a, b0.env) }))] }
            const parts = t.vars.flatMap(v => partsOf(v, b.env)).map((p, i) => `${p} AS g${i + 1}`)
            return select(`DISTINCT ${[...parts, ...(t.fn === 'count' ? [] : [`${term(t.term, b.env)} AS v`])].join(', ')}`, b)
          })
          const what = t.fn === 'count' ? 'COUNT(*)' : `${t.fn.toUpperCase()}(${t.distinct ? 'DISTINCT ' : ''}${z}.v)`
          const x = `(SELECT ${what} FROM (${rows.join(' UNION ')}) ${z})`
          return t.fn === 'sum' ? `COALESCE(${x}, 0)` : x
        }
        const flat = conjuncts(t.cond).some(a => a.t === 'exists')
        const b0 = bind(t.vars, conjuncts(t.cond), env, flat)
        const b = { ...b0, where: [...b0.where, ...b0.rest.map(a => ({ sql: cond(a, b0.env) }))] }
        if (t.fn === 'count' && !['postgresql', 'mysql'].includes(sqlDialect()) && t.vars.flatMap(v => partsOf(v, b.env)).length > 1)
          return countRows(t.vars.flatMap(v => partsOf(v, b.env)), b)
        if (t.fn === 'count') return `(${select(`COUNT(DISTINCT ${tupleOf(t.vars, b.env)})`, b)})`
        // (A sum of nothing is 0, as in FBM logic; SQL's is NULL.)
        const zero = (x) => (t.fn === 'sum' ? `COALESCE(${x}, 0)` : x)
        if (!flat) return zero(`(${select(`${t.fn.toUpperCase()}(${t.distinct ? 'DISTINCT ' : ''}${term(t.term, b.env)})`, b)})`)
        const parts = t.vars.flatMap(v => partsOf(v, b.env)).map((p, i) => `${p} AS g${i + 1}`)
        const z = `z${++n}`
        return zero(`(SELECT ${t.fn.toUpperCase()}(${t.distinct ? 'DISTINCT ' : ''}${z}.v) FROM (${select(`DISTINCT ${[...parts, `${term(t.term, b.env)} AS v`].join(', ')}`, b)}) ${z})`)
      }
    }
    return no('this term')
  }
  // The SQL values that stand for a variable: its value, or its row's key.
  const partsOf = (x, env) => { const b = env.get(x) ?? no('a variable is used outside its quantifier'); return b.sql != null ? [b.sql] : keyOf(b) }
  const tupleOf = (vars, env) => {
    const parts = vars.flatMap(v => { const b = env.get(v); return b.sql != null ? [b.sql] : keyOf(b) })
    return parts.length === 1 ? parts[0] : sqlDialect() === 'mysql' ? parts.join(', ') : `(${parts.join(', ')})`
  }
  // COUNT(DISTINCT (a, b)) is PostgreSQL's: elsewhere the distinct rows of a
  // subquery are counted (T-SQL wants names for a derived table and its columns).
  const countRows = (parts, b) => (sqlDialect() !== 'oracle'
    ? `(SELECT COUNT(*) FROM (${select(`DISTINCT ${parts.map((p, i) => `${p} AS c${i + 1}`).join(', ')}`, b)}) AS d${++n})`
    : `(SELECT COUNT(*) FROM (${select(`DISTINCT ${parts.join(', ')}`, b)}))`)
  const select = (what, b) => {
    subqueries = true
    return `SELECT ${what}${b.from.length ? ` FROM ${b.from.join(', ')}` : ''}${b.where.length ? ` WHERE ${conj(b.where.map(w => w.sql))}` : ''}`
  }

  // The variables vars bound by the conjuncts that say where they come from:
  // a row variable ranges over its table, a value variable takes the value
  // of a column a fact atom reads it from (or one a ≈ says it equals).
  // → { from, where: [{ sql, neg }], rest: [formula], env }
  // An ∃ among the conjuncts is taken out: ∀x̄ (∃ȳ φ ∧ χ → ψ) is
  // ∀x̄ ∀ȳ (φ ∧ χ → ψ), and ∃x̄ (∃ȳ φ ∧ χ) is ∃x̄ ∃ȳ (φ ∧ χ); a count counts
  // distinct x̄ (flatten false for an aggregate, which counts bindings).
  const bind = (vars0, list0, outer, flatten = true) => {
    const vars = [...vars0], list = []
    const take = (a) => { if (flatten && a.t === 'exists') { vars.push(...a.vars); conjuncts(a.body).forEach(take) } else list.push(a) }
    list0.forEach(take)
    const env = new Map(outer)
    const from = [], where = []
    const pending = new Set(vars)
    for (const v of vars) {
      const table = tableById.get(v.typeId)
      if (!table) continue
      const alias = `${table.name.replace(/[^A-Za-z]/g, '').slice(0, 1).toLowerCase() || 't'}${++n}`
      from.push(`${tableName(table)} ${alias}`)
      env.set(v, { row: alias, table })
      pending.delete(v)
    }
    const bound = (x) => x && (!x.t ? env.has(x) && !pending.has(x) : x.t === 'const' || (x.t === 'fn' && x.args.every(bound))
      || (x.t === 'agg' && [...freeVars(x)].every(v => env.has(v) && !pending.has(v))))
    let rest = [...list]
    for (let changed = true; changed;) {
      changed = false
      rest = rest.filter(a => {
        if (a.t === 'fact') {
          const col = model.columnByFact.get(a.factId)
          if (!col) return true
          const r = env.get(a.args[col.t]), v = a.args[col.v]
          if (!r || r.sql != null || pending.has(a.args[col.t])) return true
          if (r.table !== col.table) no('a column is read from a row of another table')
          const c = colSql(r.row, col)
          if (pending.has(v)) {
            env.set(v, { sql: c, col }); pending.delete(v)
            // A NOT NULL column always has a value (a derived column of a
            // view may have none, whatever its mandatory role says).
            if ((!col.notNull || col.fact?.derivation) && !col.pk) where.push({ sql: `${c} IS NOT NULL`, neg: `${c} IS NULL` })
          } else if (bound(v)) {
            const e = term(v, env, isText(col))
            where.push({ sql: `${c} = ${e}`, neg: distinctSql(c, e) })
          } else return true
          changed = true
          return false
        }
        if (a.t === 'type' && env.get(a.arg)?.table && !pending.has(a.arg)) {
          if (env.get(a.arg).table.id !== a.typeId) no('a type atom that is not the row\'s table')
          changed = true
          return false
        }
        if (a.t === 'vcmp' && a.op === '≈') {
          for (const [x, y] of [[a.left, a.right], [a.right, a.left]]) {
            if (x && !x.t && pending.has(x) && bound(y)) { env.set(x, { sql: term(y, env) }); pending.delete(x); changed = true; return false }
          }
        }
        return true
      })
    }
    if (pending.size) no('a value is not read from a column')
    return { from, where, rest, env }
  }

  // A condition (true or false, never unknown).
  const cond = (g0, env) => {
    const g = merged(g0)
    switch (g.t) {
      case 'true': return 'TRUE'
      case 'and': return conj(g.args.map(a => cond(a, env)))
      case 'or': return disj(g.args.map(a => cond(a, env)))
      case 'not': return negate(cond(g.arg, env))
      case 'implies': return disj([negate(cond(g.left, env)), cond(g.right, env)])
      case 'iff': return sqlDialect() !== 'postgresql'
        ? `(CASE WHEN ${cond(g.left, env)} THEN 1 ELSE 0 END) = (CASE WHEN ${cond(g.right, env)} THEN 1 ELSE 0 END)`
        : `${paren(cond(g.left, env))} = ${paren(cond(g.right, env))}`
      case 'exists': {
        const b = bind(g.vars, conjuncts(g.body), env)
        const all = [...b.where.map(w => w.sql), ...b.rest.map(a => cond(a, b.env))]
        return b.from.length ? `EXISTS (${select('1', { ...b, where: all.map(sql => ({ sql })) })})` : conj(all)
      }
      case 'forall': {
        // ∀x̄ (φ → ψ): no x̄ with φ and not ψ.
        const body = g.body
        const [ante, cons] = body.t === 'implies' ? [conjuncts(body.left), body.right]
          : body.t === 'not' ? [conjuncts(body.arg), null] : [[], body]
        const b = bind(g.vars, ante, env)
        const rest = b.rest.map(a => cond(a, b.env))
        const right = cons ? cond(cons, b.env) : 'FALSE'
        if (!b.from.length) return disj([...b.where.map(w => w.neg), ...rest.map(negate), right].filter(x => x !== 'FALSE'))
        const all = [...b.where.map(w => w.sql), ...rest, ...(right === 'FALSE' ? [] : [negate(right)])]
        return `NOT EXISTS (${select('1', { ...b, where: all.map(sql => ({ sql })) })})`
      }
      case 'count': {
        const b = bind(g.vars, conjuncts(g.body), env)
        const all = [...b.where.map(w => w.sql), ...b.rest.map(a => cond(a, b.env))]
        const parts = g.vars.flatMap(v => partsOf(v, b.env))
        const cnt = !b.from.length ? null
          : !['postgresql', 'mysql'].includes(sqlDialect()) && parts.length > 1
            ? countRows(parts, { ...b, where: all.map(sql => ({ sql })) })
            : `(${select(`COUNT(DISTINCT ${tupleOf(g.vars, b.env)})`, { ...b, where: all.map(sql => ({ sql })) })})`
        const count = cnt ?? `(CASE WHEN ${conj(all)} THEN 1 ELSE 0 END)`   // in parentheses: negate must not reach inside
        return g.op === '..' ? `${count} BETWEEN ${g.n} AND ${g.m}` : `${count} ${COUNT[g.op] ?? no(`the count ${g.op}`)} ${g.n}`
      }
      case 'fact': {
        const col = model.columnByFact.get(g.factId) ?? no('a fact type that is not a column')
        const r = env.get(g.args[col.t])
        if (!r?.table) no('a column of a row that is not bound')
        const c = colSql(r.row, col)
        return distinctSql(c, term(g.args[col.v], env, isText(col)), false)
      }
      case 'type': {
        const r = env.get(g.arg)
        if (r?.table) return r.table.id === g.typeId ? 'TRUE' : 'FALSE'
        return no('a type atom on a value')
      }
      case 'cmp': {
        const a = env.get(g.left), b = env.get(g.right)
        if (!a || !b) no('a variable is used outside its quantifier')
        const eq = a.sql != null && b.sql != null ? `${a.sql} = ${b.sql}` : a.table && b.table ? rowsEqual(a, b) : no('a row compared with a value')
        return g.op === '≠' ? negate(eq) : eq
      }
      case 'vcmp': {
        const text = [g.left, g.right].some(x => x && !x.t && isText(env.get(x)?.col))
        return `${term(g.left, env, text)} ${VCMP[g.op] ?? no(`the comparison ${g.op}`)} ${term(g.right, env, text)}`
      }
      case 'dpred': {
        const [a, b] = g.args
        const s = term(a, env)
        // (SQLite's LIKE ignores case.)
        if (b?.t === 'const' && g.op !== 'matches' && !/[%_\\]/.test(b.text) && sqlDialect() !== 'sqlite') {
          const pat = g.op === 'startsWith' ? `${b.text}%` : g.op === 'endsWith' ? `%${b.text}` : `%${b.text}%`
          return `${s} LIKE ${literal(pat)}`
        }
        const t = term(b, env)
        if (sqlDialect() === 'sqlserver') switch (g.op) {
          case 'matches': {
            // A regular expression that LIKE can say (anchored; literal
            // characters, ., .* and [classes]), as T-SQL's LIKE.
            const like = b?.t === 'const' ? regexToLike(b.text) : null
            return like != null ? `${s} LIKE ${literal(like)}` : no('a regular expression (SQL Server has them from version 2025)')
          }
          case 'startsWith': return `LEFT(${s}, LEN(${t})) = ${t}`
          case 'endsWith': return `RIGHT(${s}, LEN(${t})) = ${t}`
          case 'contains': return `CHARINDEX(${t}, ${s}) > 0`
        }
        if (sqlDialect() === 'mysql') switch (g.op) {
          case 'matches': return `REGEXP_LIKE(${s}, ${t}, 'c')`
          case 'startsWith': return `LEFT(${s}, CHAR_LENGTH(${t})) = ${t}`
          case 'endsWith': return `RIGHT(${s}, CHAR_LENGTH(${t})) = ${t}`
          case 'contains': return `LOCATE(${t}, ${s}) > 0`
        }
        if (sqlDialect() === 'sqlite') switch (g.op) {
          case 'matches': return no('a regular expression (SQLite has no REGEXP of its own)')
          case 'startsWith': return `substr(${s}, 1, length(${t})) = ${t}`
          case 'endsWith': return `substr(${s}, -length(${t})) = ${t}`
          case 'contains': return `instr(${s}, ${t}) > 0`
        }
        if (sqlDialect() === 'oracle') switch (g.op) {
          case 'matches': return `REGEXP_LIKE(${s}, ${t})`
          case 'startsWith': return `SUBSTR(${s}, 1, LENGTH(${t})) = ${t}`
          case 'endsWith': return `SUBSTR(${s}, -LENGTH(${t})) = ${t}`
          case 'contains': return `INSTR(${s}, ${t}) > 0`
        }
        switch (g.op) {
          case 'matches': return `${s} ~ ${t}`
          case 'startsWith': return `starts_with(${s}, ${t})`
          case 'endsWith': return `right(${s}, length(${t})) = ${t}`
          case 'contains': return `strpos(${s}, ${t}) > 0`
        }
        return no(`the predicate ${g.op}`)
      }
      case 'tc': {
        // [TC_{v,w} φ](s, t): t is reached from s in one or more φ steps. The
        // w reached from s, as a recursive query that starts at s (UNION
        // stops on cycles); TC* also holds when s and t are the same. Over
        // tuples [TC_{v̄,w̄} φ](s̄, t̄) each node is the columns of all the
        // positions' variables together.
        const { v, w, s, t } = tcParts(g)
        if ([...s, ...t].some(x => !x)) no('a transitive closure with an open end')
        const parts = (xs, e) => xs.flatMap(x => partsOf(x, e))
        const sP = parts(s, env), tP = parts(t, env)
        const name = `tc${++n}`
        // (SQLite writes it as PostgreSQL does; MySQL as Oracle does, as it
        // works out a recursive WITH correlated with an outer row only once.)
        const my = sqlDialect() === 'mysql'
        const ora = ['oracle', 'sqlserver', 'mysql'].includes(sqlDialect())
        const tsql = sqlDialect() === 'sqlserver'
        const cols = tP.map((_, i) => `r${i + 1}`)
        const sCols = sP.map((_, i) => `s${i + 1}`)
        const local = new Set([name])
        const step = (from) => {
          const b = bind([...v, ...w], conjuncts(g.body), env)
          for (const f of b.from) local.add(f.split(' ').pop())
          const vP = parts(v, b.env), wP = parts(w, b.env)
          if (vP.length !== sP.length || wP.length !== tP.length) no('a transitive closure over rows and values')
          // Oracle cannot correlate a WITH inside a subquery with the outer
          // query, so its closure starts everywhere and keeps where it started.
          const start = ora ? (from ? vP.map((p, i) => `${p} = ${name}.r${i + 1}`) : [])
            : from ? vP.map((p, i) => `${p} = ${name}.r${i + 1}`) : vP.map((p, i) => `${p} = ${sP[i]}`)
          const what = ora ? [...(from ? sCols.map(c => `${name}.${c}`) : vP), ...wP] : wP
          const where = [...b.where.map(x => x.sql), ...b.rest.map(a => cond(a, b.env)), ...start]
          return select(what.join(', '), { from: [...(from ? [name] : []), ...b.from], where: where.map(sql => ({ sql })) })
        }
        let reach
        if (tsql) {
          // T-SQL: a recursive WITH at the top of the query (never inside a
          // subquery), started at every row, that keeps where it started and
          // the path it took, so it stops on cycles (T-SQL has no CYCLE).
          const all = [...sCols, ...cols, `${name}_path`]
          const key = (ps) => (ps.length > 1 ? ps.join(", '/', ") : ps[0])
          const pathOf = (from, wP) => (from ? `CAST(CONCAT(${name}.${name}_path, ${key(wP)}, '|') AS NVARCHAR(MAX))` : `CAST(CONCAT('|', ${key(wP)}, '|') AS NVARCHAR(MAX))`)
          const tstep = (from) => {
            const b = bind([...v, ...w], conjuncts(g.body), env)
            for (const f of b.from) local.add(f.split(' ').pop())
            const vP = parts(v, b.env), wP = parts(w, b.env)
            if (vP.length !== sP.length || wP.length !== tP.length) no('a transitive closure over rows and values')
            const start = from ? [...vP.map((p, i) => `${p} = ${name}.r${i + 1}`), `CHARINDEX(CONCAT('|', ${key(wP)}, '|'), ${name}.${name}_path) = 0`] : []
            const what = [...(from ? sCols.map(c => `${name}.${c}`) : vP), ...wP, pathOf(from, wP)]
            const where = [...b.where.map(x => x.sql), ...b.rest.map(a => cond(a, b.env)), ...start]
            return select(what.join(', '), { from: [...(from ? [name] : []), ...b.from], where: where.map(sql => ({ sql })) })
          }
          const body = `${tstep(false)} UNION ALL ${tstep(true)}`
          for (const m of body.matchAll(/\b([a-z]+\d+)\./g)) if (!local.has(m[1])) no('SQL Server cannot use a parameter of a transitive closure from outside it')
          ctes.push(`${name}(${all.join(', ')}) AS (${body})`)
          reach = `EXISTS (SELECT 1 FROM ${name} WHERE ${conj([...sP.map((p, i) => `${name}.${sCols[i]} = ${p}`), ...tP.map((p, i) => `${name}.${cols[i]} = ${p}`)])})`
        } else if (ora) {
          const all = [...sCols, ...cols]
          const body = `${step(false)} ${my ? 'UNION' : 'UNION ALL'} ${step(true)}`
          for (const m of body.matchAll(/\b([a-z]+\d+)\./g)) if (!local.has(m[1])) no(`${my ? 'MySQL' : 'Oracle'} cannot use a parameter of a transitive closure from outside it`)
          reach = my ? `EXISTS (WITH RECURSIVE ${name}(${all.join(', ')}) AS (${body}) SELECT 1 FROM ${name} WHERE ${conj([...sP.map((p, i) => `${name}.${sCols[i]} = ${p}`), ...tP.map((p, i) => `${name}.${cols[i]} = ${p}`)])})` : `EXISTS (WITH ${name}(${all.join(', ')}) AS (${body}) CYCLE ${all.join(', ')} SET ${name}_cycle TO 1 DEFAULT 0 SELECT 1 FROM ${name} WHERE ${conj([...sP.map((p, i) => `${name}.${sCols[i]} = ${p}`), ...tP.map((p, i) => `${name}.${cols[i]} = ${p}`)])})`
        } else reach = `EXISTS (WITH RECURSIVE ${name}(${cols.join(', ')}) AS (${step(false)} UNION ${step(true)}) SELECT 1 FROM ${name} WHERE ${conj(tP.map((p, i) => `${name}.${cols[i]} = ${p}`))})`
        return g.star ? disj([conj(sP.map((p, i) => `${p} = ${tP[i]}`)), reach]) : reach
      }
    }
    return no(`a ${g.t}`)
  }

  // A query; in T-SQL with its recursive queries first (body is the query
  // without them, with: the WITH clause or null).
  const tsql = sqlDialect() === 'sqlserver'
  const finish = (text0) => {
    if (!tsql) return { query: text0, deontic, tables: [...readTables] }
    const body = tsqlBooleans(text0)
    const withs = ctes.length ? `WITH ${ctes.map(tsqlBooleans).join(',\n  ')}` : null
    return { query: withs ? `${withs}\n${body}\nOPTION (MAXRECURSION 0)` : body, body, with: withs, deontic, tables: [...readTables] }
  }

  // T-SQL: the violations as a query an indexed view can hold (rows of
  // different tables joined, no subqueries, no recursion), for SQL Server to
  // check declaratively. ∀x̄ (φ → ¬ψ) and ∀x̄ ¬(φ ∧ ψ) have no violations when
  // φ ∧ ψ has no rows ({ kind: 'empty' }); ∀x̄ (φ → ∃^{≤1} ȳ ψ) has none when
  // φ ∧ ψ has at most one ȳ for each x̄ ({ kind: 'unique', key, counted }:
  // SQL text of x̄'s and ȳ's values, keyCols: their columns' fact ids).
  // A row the conditions say is another row of the same table (by its key)
  // is that row; a table read twice still is a self-join, which indexed views
  // can't hold. → { kind, from: [{ table, alias }], where: [sql], … } | null
  const indexedView = (f) => {
    const saved = ctes.length, n0 = n
    try {
      subqueries = false
      const body = f.body
      let [ante, cons] = body.t === 'implies' ? [conjuncts(body.left), body.right]
        : body.t === 'not' ? [conjuncts(body.arg), null] : [[], body]
      ante = [...ante]
      let vars = [...f.vars], counted = null
      if (cons?.t === 'not') { ante.push(...conjuncts(cons.arg)); cons = null }
      else if (cons?.t === 'count' && cons.op === '≤' && Number(cons.n) === 1) {
        counted = cons.vars; vars.push(...cons.vars); ante.push(...conjuncts(cons.body)); cons = null
      }
      const b = bind(vars, ante, new Map())
      const where = [...b.where.map(w => w.sql), ...b.rest.map(a => cond(a, b.env))]
      if (cons) where.push(...splitAnd(negate(cond(cons, b.env))))
      if (subqueries || ctes.length > saved) return null
      const aliases = new Map([...b.env.values()].filter(x => x.row).map(x => [x.row, x.table]))
      const colsOf = (vs) => vs.map(v => {
        const x = b.env.get(v)
        return x.sql != null ? (x.col ? { sql: x.sql, fact: x.col.fact.id } : null)
          : (x.table.pk ?? []).map(c => ({ sql: colSql(x.row, c), fact: c.fact.id }))
      })
      const keyParts = counted ? colsOf(f.vars) : [], countedParts = counted ? colsOf(counted) : []
      if ([...keyParts, ...countedParts].some(p => !p)) return null
      let key = keyParts.flat(), cnt = countedParts.flat()
      if (counted && (!key.length || !cnt.length)) return null
      let conds = where.flatMap(splitAnd)
      // Rows that are the same row: their keys are equal.
      const REF = /\b([a-z]+\d+)\.(\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)/g
      for (let merged = true; merged;) {
        merged = false
        const parent = new Map()
        const find = (x) => { while (parent.has(x)) x = parent.get(x); return x }
        for (const c of conds) {
          const m = c.match(/^([a-z]+\d+\.(?:\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)) = ([a-z]+\d+\.(?:\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*))$/)
          if (m && find(m[1]) !== find(m[2])) parent.set(find(m[1]), find(m[2]))
        }
        const list = [...aliases]
        outer: for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          const [a1, t1] = list[i], [a2, t2] = list[j]
          if (t1 !== t2 || !t1.pk?.length) continue
          if (!t1.pk.every(c => find(`${a1}.${q(c.name)}`) === find(`${a2}.${q(c.name)}`))) continue
          const re = (s) => s.replace(REF, (all, a, col) => (a === a2 ? `${a1}.${col}` : all))
          conds = [...new Set(conds.map(re))].filter(c => { const m = c.match(/^(\S+) = (\S+)$/); return !m || m[1] !== m[2] })
          key = key.map(p => ({ ...p, sql: re(p.sql) })); cnt = cnt.map(p => ({ ...p, sql: re(p.sql) }))
          aliases.delete(a2)
          merged = true
          break outer
        }
      }
      const tables = [...aliases.values()]
      if (new Set(tables).size < tables.length) return null
      // A row counted that is the same as a row of the key: nothing to count.
      const keySql = new Set(key.map(p => p.sql))
      if (counted && cnt.every(p => keySql.has(p.sql))) return null
      return {
        kind: counted ? 'unique' : 'empty', from: [...aliases].map(([alias, table]) => ({ table, alias })),
        where: conds.filter(c => c !== 'TRUE').map(c => tsqlBooleans(hasTop(c, 'OR') ? `(${c})` : c)), key: key.map(p => p.sql), counted: cnt.map(p => p.sql),
        keyCols: [...new Set([...key, ...cnt].map(p => p.fact))],
      }
    } catch (e) {
      if (e instanceof Unsupported) return null
      throw e
    } finally { ctes.length = saved; n = n0 }
  }

  try {
    if (!f) no('there is no formula')
    // One row of one table: a CHECK, unless it reads a derived or
    // semi-derived column (a view's, which no CHECK of the stored part sees).
    const derivedRead = (n) => {
      if (!n || typeof n !== 'object') return false
      if (Array.isArray(n)) return n.some(derivedRead)
      if (n.t === 'fact' && model.columnByFact?.get(n.factId)?.fact?.derivation) return true
      return Object.values(n).some(v => v && typeof v === 'object' && derivedRead(v))
    }
    const row = f.t === 'forall' && tableById.get(f.vars[0].typeId)
    if (row && !deontic && !derivedRead(f)) {
      try {
        subqueries = false
        const body = f.vars.length > 1 ? { t: 'forall', vars: f.vars.slice(1), body: f.body } : f.body
        const text = cond(body, new Map([[f.vars[0], { row: null, table: row }]]))
        if (!subqueries && text !== 'TRUE') return { check: { tableId: row.id, text: tsql ? tsqlBooleans(text) : text } }
      } catch (e) { if (!(e instanceof Unsupported)) throw e }
      ctes.length = 0
    }
    // Otherwise the query that finds its violations.
    if (f.t === 'forall') {
      const body = f.body
      const [ante, cons] = body.t === 'implies' ? [conjuncts(body.left), body.right]
        : body.t === 'not' ? [conjuncts(body.arg), null] : [[], body]
      const b = bind(f.vars, ante, new Map())
      const where = [...b.where.map(w => w.sql), ...b.rest.map(a => cond(a, b.env))]
      if (cons) where.push(...splitAnd(negate(cond(cons, b.env))))
      const used = new Map()
      const as = (name) => {
        const base = String(name ?? 'value').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'value'
        const k = (used.get(base) ?? 0) + 1
        used.set(base, k)
        return q(k > 1 ? `${base}_${k}` : base)
      }
      const cols = f.vars.flatMap(v => {
        const x = b.env.get(v)
        if (x.sql != null) return [`${x.sql} AS ${as(names(v))}`]
        return (x.table.pk ?? []).map(c => `${colSql(x.row, c)} AS ${as(`${x.table.name}_${c.name}`)}`)
      })
      const text = `SELECT ${cols.length ? `DISTINCT ${cols.join(', ')}` : `'violated' AS violation`}`
        + (b.from.length ? `\nFROM ${b.from.join(', ')}` : '') + (where.length ? `\nWHERE ${where.map(w => (where.length > 1 && hasTop(w, 'OR') ? `(${w})` : w)).join('\n  AND ')}` : '')
      const done = finish(text)
      if (tsql && !deontic) done.view = indexedView(f)
      return done
    }
    const where = negate(cond(f, new Map()))
    return finish(`SELECT 'violated' AS violation\nWHERE ${where}`)
  } catch (e) {
    if (e instanceof Unsupported) return { error: e.message }
    throw e
  }
}

// The constraints of a relational schema that have no table form
// (relationalModel's unwritten), each with what its formulas become:
// [{ c, entries: [{ entry, check, query, deontic, error, text }] }], where
// text is the formula as the Constraints tab writes it.
export function constraintsAsSql(state, model) {
  if (!model.unwritten?.length) return []
  const ctx = makeContext(state)
  return model.unwritten.map(c => ({ c, entries: constraintEntries(c, state, ctx).map(entry => entryAsSql(entry, model, ctx)) }))
}

// One formalised entry (constraintEntries, entriesOf) as SQL: { entry, text,
// …formulaToSql } or { entry, error }.
export function entryAsSql(entry, model, ctx) {
  if (!entry.formula) return { entry, error: entry.note ?? 'it has no formula' }
  const names = new Map()
  renderFormula(entry.formula, ctx, names)
  const text = formulaToString(entry.formula, ctx)
  return { entry, text, ...formulaToSql(entry.formula, model, (v) => names.get(v)) }
}
export { makeContext as sqlContext }
