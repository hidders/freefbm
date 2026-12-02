// Table rules as SQL views (relational Fold plan, follow-up).
//
// A table rule (derivedTables.js) gives rows of a table, or values of some of
// its columns, by a query written as a mapping pattern. In PostgreSQL:
//
//   - a table whose rows are derived (kind 'table', ⟺) is a view of that
//     name: SELECT DISTINCT over the pattern, a column the head leaves out
//     NULL;
//   - a table with derived columns, or with semi-derived rows or columns, is
//     stored as <name>_base (the columns that are not fully derived), and the
//     view <name> reads it: semi-derived rows are the stored ones UNION the
//     query's, each derived column comes from its query by the primary key
//     (LEFT JOIN), and a semi-derived column is the stored value, else the
//     query's (COALESCE).
//
// A pattern becomes FROM and WHERE: each row of a table (a row atom) is a
// table in FROM, a column read with a value is that value when it is not NULL,
// x ≈ 'c' and shared $y are equalities, an optional part [$y](…) is a LEFT
// JOIN LATERAL (or just the column, when it only reads one), and ¬(…) is NOT
// EXISTS.
//
// tableViews(state, model, typeSql) → Map(tableId → { kind: 'view' | 'base',
//   baseName, view: text | null, derivedCols: Set(factId), semiCols:
//   Set(factId), uses: Set(tableId), agreement: [{ factId, query, uses }],
//   error }), for the tables that have rules. agreement: for each
//   semi-derived column, the query of the rows whose stored value its rule
//   contradicts (the view shows the stored one).
//   A semi-derived column is stored without NOT NULL: the view gives its
//   value when the stored one is missing.

import { tableRulesOf, termParts } from './derivedTables.js'
import { opSql } from './formulaSql.js'
import { treeToSide, expandSide, sideContext } from '../mapping/mapping.js'
import { quoteIdent as q, sqlDialect, tsqlBooleans } from './sqlNames.js'

class Unsupported extends Error {}
const no = (what) => { throw new Unsupported(what) }

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/
const literal = (text) => {
  const t = String(text ?? '').trim().replace(/^'(.*)'$/s, '$1')
  return NUMBER.test(t) ? t : `'${t.replace(/'/g, "''")}'`
}

// The FROM, WHERE and $y values of a pattern (its flat, expanded form), in
// the scope of the outer one's rows and values.
function compile(side, model, outer, counter) {
  const rows = new Map(outer?.rows ?? []), vals = new Map(outer?.vals ?? []), ys = new Map(outer?.ys ?? [])
  const from = [], where = [], laterals = [], newYs = []
  const bools = new Set(outer?.bools ?? [])   // values read from boolean columns
  const tableOf = (typeId) => model.tables.find(t => t.id === typeId)
  for (const v of side.vars ?? []) {
    const t = tableOf(v.typeId)
    if (!t) continue
    const alias = `t${++counter.n}`
    rows.set(v.id, { alias, table: t })
    const nm = counter.nameOf?.(t) ?? t.name
    from.push(`${typeof nm === 'object' ? nm.sql : q(nm)} ${alias}`)
  }
  const atoms = side.atoms ?? []
  for (const a of atoms) {
    if (a.t !== 'fact') continue
    const col = model.columnByFact.get(a.factId)
    if (!col) no('a fact type that is not a column')
    const row = rows.get(a.args[col.t])
    if (!row) no(`a column read without its row (${col.table.name}.${col.name})`)
    const e = `${row.alias}.${q(col.name)}`
    const v = a.args[col.v]
    if (v == null || !vals.has(v)) {
      if (!col.notNull || (col.fact?.derivation && !col.pk)) where.push(`${e} IS NOT NULL`)
      if (v != null) vals.set(v, e)
      if (v != null && col.vt?.datatypeAssignment?.datatypeId === 'boolean') bools.add(v)
    } else where.push(`${e} = ${vals.get(v)}`)
  }
  for (const a of atoms) {
    if (a.t === 'const') {
      if (!vals.has(a.v)) no('a constant for a value no column gives')
      // (MySQL and SQLite: a truth value is TRUE or FALSE, not text.)
      const b = bools.has(a.v) && ['mysql', 'sqlite'].includes(sqlDialect()) && /^'?(true|false)'?$/i.exec(String(a.text).trim())
      where.push(`${vals.get(a.v)} = ${b ? b[1].toUpperCase() : literal(a.text)}`)
    } else if (a.t === 'bind') {
      if (!vals.has(a.v)) no(`$${a.y} for a value no column gives`)
      if (ys.has(a.y)) { if (vals.get(a.v) !== ys.get(a.y)) where.push(`${vals.get(a.v)} = ${ys.get(a.y)}`) }
      else { ys.set(a.y, vals.get(a.v)); newYs.push(a.y) }
    }
  }
  // A union (or of parts): the $y every part binds come from a subquery of
  // the parts' rows (UNION), joined laterally; without new $y it is a
  // condition, one of the parts EXISTS.
  for (const a of atoms) {
    if (a.t !== 'or') continue
    const parts = (a.parts ?? []).map(p => compile(p, model, { rows, vals, ys }, counter))
    const got = parts[0]?.newYs.filter(y => parts.every(p => p.newYs.includes(y))) ?? []
    if (!got.length) {
      where.push(`(${parts.map(p => (p.from.length || p.laterals.length ? `EXISTS (${selectText('1', p)})` : `(${p.where.join(' AND ') || 'TRUE'})`)).join(' OR ')})`)
      continue
    }
    const alias = `u${++counter.n}`
    const body = parts.map(p => selectText(got.map(y => `${p.ys.get(y)} AS ${q(y)}`).join(', '), p)).join(' UNION ')
    if (sqlDialect() === 'sqlite') no('a union in a view in SQLite, which has no LATERAL')
    laterals.push(['postgresql', 'mysql'].includes(sqlDialect()) || !sqlDialect() ? `CROSS JOIN LATERAL (${body}) ${alias}` : `CROSS APPLY (${body}) ${alias}`)
    for (const y of got) { ys.set(y, `${alias}.${q(y)}`); newYs.push(y) }
  }
  for (const a of atoms) {
    if (a.t === 'opt') {
      const inner = compile(a, model, { rows, vals, ys }, counter)
      const got = inner.newYs
      // Only reading a column of a row already there: the column itself.
      if (!inner.from.length && !inner.laterals.length && got.length === 1
        && inner.where.every(w => w === `${inner.ys.get(got[0])} IS NOT NULL`)) {
        ys.set(got[0], inner.ys.get(got[0])); newYs.push(got[0])
        continue
      }
      if (sqlDialect() === 'sqlite') no('an optional part in a view in SQLite, which has no LATERAL')
      const alias = `o${++counter.n}`
      const sel = got.length ? got.map(y => `${inner.ys.get(y)} AS ${q(y)}`).join(', ') : '1 AS present'
      laterals.push(sqlDialect() === 'sqlserver' ? `OUTER APPLY (${selectText(sel, inner).replace(/^SELECT /, 'SELECT TOP 1 ')}) ${alias}`
        : `LEFT JOIN LATERAL (${selectText(sel, inner)} ${sqlDialect() === 'oracle' ? 'FETCH FIRST 1 ROWS ONLY' : 'LIMIT 1'}) ${alias} ON TRUE`)
      for (const y of got) { ys.set(y, `${alias}.${q(y)}`); newYs.push(y) }
    } else if (a.t === 'not') {
      const inner = compile(a, model, { rows, vals, ys }, counter)
      where.push(inner.from.length || inner.laterals.length ? `NOT EXISTS (${selectText('1', inner)})` : `NOT (${inner.where.join(' AND ') || 'TRUE'})`)
    } else if (a.t === 'tc') where.push(closureSql(a, model, { rows, vals, ys }, counter))
    else if (!['fact', 'const', 'bind', 'type', 'or'].includes(a.t)) no(`${a.t} in a pattern`)
  }
  return { from, where, laterals, ys, newYs, rows, vals, bools }
}

// SQL Server: the recursive queries of the view being written, put in a
// WITH at its top (T-SQL has no WITH inside a subquery).
let tsqlCtes = null

// A closure [TC_{$v,$w} step]($from, $to) as a condition: $to is reached
// from $from, by a recursive query of what $from reaches (UNION stops on
// cycles), started at $from (PostgreSQL); Oracle cannot correlate a WITH
// with the outer query, so its closure starts at every row, keeps where it
// started, and stops on cycles with CYCLE; SQL Server's does the same at the
// top of the view and keeps the path it took instead (it has no CYCLE). TC*
// also holds when the ends are the same.
function closureSql(a, model, outer, counter) {
  // (Over objects with a composite identifier each end and value is a list
  // of $y, one per part: the recursion carries one column per part.)
  const list = (x) => (Array.isArray(x) ? x : [x])
  const froms = list(a.from), tos = list(a.to)
  const ss = froms.map(y => outer.ys.get(y)), ts = tos.map(y => outer.ys.get(y))
  if (ss.some(x => !x) || ts.some(x => !x)) no(`the ends of a transitive closure (${froms.map(y => `$${y}`).join(', ')}; ${tos.map(y => `$${y}`).join(', ')}) are not given by the query`)
  const [yvs, yws] = (a.self ?? []).map(list)
  const tsql = sqlDialect() === 'sqlserver'
  if (tsql && !tsqlCtes) no('a transitive closure here in a SQL Server query')
  const name = tsql ? `tc${tsqlCtes.length + 1}` : `tc${++counter.n}`
  // (Both start at every row and keep where they started; so does MySQL,
  // which works out a recursive WITH correlated with an outer row once.)
  const my = sqlDialect() === 'mysql'
  const ora = sqlDialect() === 'oracle' || tsql || my
  const n = yvs.length
  const rs = yvs.map((_, i) => (n === 1 ? 'r' : `r${i + 1}`))
  const sc = yvs.map((_, i) => (n === 1 ? 's' : `s${i + 1}`))
  const step = (fromTc) => {
    const ys = new Map(outer.ys)
    for (const y of [...yvs, ...yws]) ys.delete(y)
    if (fromTc) yvs.forEach((y, i) => ys.set(y, `${name}.${rs[i]}`))
    else if (!ora) yvs.forEach((y, i) => ys.set(y, ss[i]))
    const inner = compile(a, model, { rows: outer.rows, vals: outer.vals, ys }, counter)
    if ([...yvs, ...yws].some(y => !inner.ys.has(y))) no('a closure whose step does not give both its values')
    if (fromTc) inner.from.unshift(name)
    const what = ora ? [...(fromTc ? sc.map(c => `${name}.${c}`) : yvs.map(y => inner.ys.get(y))), ...yws.map(y => inner.ys.get(y))] : yws.map(y => inner.ys.get(y))
    return { sql: selectText(what.join(', '), inner), inner }
  }
  const base = step(false), rec = step(true)
  const eq = (xs, cols) => xs.map((x, i) => `${name}.${cols[i]} = ${x}`).join(' AND ')
  let reach
  if (tsql) {
    for (const m of `${base.sql} ${rec.sql}`.matchAll(/\b([a-z]+\d+)\./g)) if (![...base.inner.from, ...rec.inner.from].some(f => f === m[1] || f.endsWith(` ${m[1]}`))) no('SQL Server cannot use a parameter of a transitive closure from outside it')
    if (rec.inner.laterals.length) no('an optional part in the step of a transitive closure in SQL Server')
    // The path: the values reached so far, so a step never goes back to one.
    const key = (xs) => xs.map(x => `CAST(${x} AS NVARCHAR(MAX))`).join(", '/', ")
    const wsOf = (st) => yws.map(y => st.inner.ys.get(y))
    const path = `${name}_path`
    const withPath = (st, fromTc) => {
      const ws = wsOf(st)
      const p = fromTc ? `CAST(CONCAT(${name}.${path}, ${key(ws)}, '|') AS NVARCHAR(MAX))` : `CAST(CONCAT('|', ${key(ws)}, '|') AS NVARCHAR(MAX))`
      const inner = fromTc ? { ...st.inner, where: [...st.inner.where, `CHARINDEX(CONCAT('|', ${key(ws)}, '|'), ${name}.${path}) = 0`] } : st.inner
      const what = [...(fromTc ? sc.map(c => `${name}.${c}`) : yvs.map(y => st.inner.ys.get(y))), ...ws, `${p} AS ${path}`]
      return selectText(what.join(', '), inner)
    }
    tsqlCtes.push(`${name}(${[...sc, ...rs, path].join(', ')}) AS (${withPath(base, false)} UNION ALL ${withPath(rec, true)})`)
    reach = `EXISTS (SELECT 1 FROM ${name} WHERE ${eq(ss, sc)} AND ${eq(ts, rs)})`
  } else if (ora) {
    for (const m of `${base.sql} ${rec.sql}`.matchAll(/\b([a-z]+\d+)\./g)) if (![...base.inner.from, ...rec.inner.from].some(f => f === m[1] || f.endsWith(` ${m[1]}`))) no(`${my ? 'MySQL' : 'Oracle'} cannot use a parameter of a transitive closure from outside it`)
    reach = my ? `EXISTS (WITH RECURSIVE ${name}(${[...sc, ...rs].join(', ')}) AS (${base.sql} UNION ${rec.sql}) SELECT 1 FROM ${name} WHERE ${eq(ss, sc)} AND ${eq(ts, rs)})` : `EXISTS (WITH ${name}(${[...sc, ...rs].join(', ')}) AS (${base.sql} UNION ALL ${rec.sql}) CYCLE ${[...sc, ...rs].join(', ')} SET ${name}_cycle TO 1 DEFAULT 0 SELECT 1 FROM ${name} WHERE ${eq(ss, sc)} AND ${eq(ts, rs)})`
  } else reach = `EXISTS (WITH RECURSIVE ${name}(${rs.join(', ')}) AS (${base.sql} UNION ${rec.sql}) SELECT 1 FROM ${name} WHERE ${eq(ts, rs)})`
  if (!a.star) return reach
  const same = ss.map((x, i) => `${x} = ${ts[i]}`).join(' AND ')
  return `(${n === 1 ? same : `(${same})`} OR ${reach})`
}

// A computed column's term in the scope of its query (c, from compile): a
// value the query gives, a constant, an operator, or an aggregate over the
// distinct bindings of what it counts in its part, a subquery that reads the
// query's values where its part names them:
//   (SELECT FN(z.v) FROM (SELECT DISTINCT keys…, t AS v FROM … WHERE …) z)
// Count and Sum of nothing are 0 (COALESCE), the others NULL (no value).
function termSql(t, c, model, ctx, counter) {
  switch (t?.t) {
    case 'var': return c.ys.get(t.y) ?? no(`$${t.y} is not given by the query`)
    case 'const': return literal(t.text)
    case 'op': return opSql(t.op, (t.args ?? []).map(a => termSql(a, c, model, ctx, counter)))
    case 'agg': {
      const side = expandSide(treeToSide(t.body).side, ctx)
      // (Only the query's $y reach in: the part's rows and variables are its own.)
      const inner = compile(side, model, { ys: c.ys }, counter)
      const keys = (t.keys ?? []).map((y, i) => `${inner.ys.get(y) ?? no(`$${y} is not given by the aggregate's part`)} AS k${i + 1}`)
      const value = t.term ? [`${termSql(t.term, inner, model, ctx, counter)} AS v`] : []
      const z = `z${++counter.n}`
      const d = t.distinct ? 'DISTINCT ' : ''
      // (SQL Server's AVG of integers is an integer.)
      const v = t.fn === 'avg' && sqlDialect() === 'sqlserver' ? `1.0 * ${z}.v` : `${z}.v`
      const fn = t.fn === 'count' ? 'COUNT(*)' : t.fn === 'sum' ? `COALESCE(SUM(${d}${v}), 0)`
        : ['avg', 'min', 'max'].includes(t.fn) ? `${t.fn.toUpperCase()}(${d}${v})` : no(`the aggregate ${t.fn}`)
      return `(SELECT ${fn} FROM (${selectText([...keys, ...value].join(', ') || '1 AS one', inner, true)}) ${z})`
    }
    default: return no('a term a view can\'t compute')
  }
}

function selectText(select, c, distinct = false) {
  const from = c.from.length ? ` FROM ${c.from.join(', ')}` : ''
  const lat = c.laterals.length ? `${c.from.length ? '' : ` FROM (SELECT 1${sqlDialect() === 'sqlserver' ? ' AS one' : ''}) one`} ${c.laterals.join(' ')}` : ''
  const where = c.where.length ? ` WHERE ${c.where.join(' AND ')}` : ''
  return `SELECT ${distinct ? 'DISTINCT ' : ''}${select}${from}${lat}${where}`
}

// A boolean value in a select list (SQL Server has no TRUE: a BIT).
const boolLiteral = (b) => (sqlDialect() === 'sqlserver' ? `CAST(${b ? 1 : 0} AS BIT)` : b ? 'TRUE' : 'FALSE')

// One rule's query: the head's columns (key first) from its body.
// rec (SQL Server): the recursive member of the query of a rule that reads
// its own rows (self, a CTE that keeps the path of rows it went through in
// the column rec.path): each row it gives is not yet on that path, and its
// columns are cast to their types (rec.cast), as the anchor's are.
function ruleQuery(rule, table, model, ctx, cols, nullOf = () => 'NULL', self = null, bases = null, rec = null) {
  const side = expandSide(treeToSide(rule.body).side, ctx)
  // The columns the query reads.
  const read = new Set()
  const walkF = (atoms) => { for (const a of atoms ?? []) { if (a.t === 'fact') read.add(a.factId); if (a.atoms) walkF(a.atoms) } }
  walkF(side.atoms)
  // (and its computed columns' aggregates)
  const parts = Object.values(rule.head ?? {}).filter(h => h?.k === 'term').flatMap(h => termParts(h.term, ctx))
  for (const p of parts) walkF(p.atoms)
  // The table's own rows: its stored part (a view can't read itself).
  // Another table whose rows are all stored and of which the query reads
  // only stored columns is read from its stored part too, so views of two
  // tables that read each other's stored columns need not wait for each
  // other.
  const baseUses = new Set()
  const nameOf = (t) => {
    if (t.id === table.id) return self ?? no(`the rule of ${table.name} reads ${table.name} itself`)
    const b = bases?.get(t.id)
    if (b && ![...b.derived].some(id => read.has(id))) { baseUses.add(t.id); return b.name }
    return t.name
  }
  const counter = { n: 0, nameOf }
  const c = compile(side, model, null, counter)
  const exprs = cols.map(col => {
    const h = rule.head?.[col.fact.id]
    if (!h) return nullOf(col)
    if (h.k === 'flag') return boolLiteral(true)
    if (h.k === 'term') return termSql(h.term, c, model, ctx, counter)
    if (!c.ys.has(h.y)) no(`$${h.y} is not given by the query`)
    return c.ys.get(h.y)
  })
  let text
  if (rec) {
    // T-SQL's recursive member: one reference to the CTE, in its FROM, no
    // DISTINCT, outer joins or subqueries.
    const own = c.from.filter(f => f.startsWith(`${q(self)} `))
    if (own.length !== 1 || c.laterals.length) no(`a rule that reads its own table ${own.length > 1 ? 'twice' : c.laterals.length ? 'with an optional part' : 'other than in its own rows'} in SQL Server`)
    const alias = own[0].slice(q(self).length + 1)
    const cast = exprs.map((e, i) => rec.cast(cols[i], e))
    const key = cast.map(e => `COALESCE(CAST(${e} AS NVARCHAR(MAX)), '~')`).join(", '/', ")
    const p = `${alias}.${q(rec.path)}`
    const where = [...c.where, `CHARINDEX(CONCAT('|', ${key}, '|'), ${p}) = 0`]
    text = selectText([...cast.map((e, i) => `${e} AS ${q(cols[i].name)}`), `CAST(CONCAT(${p}, ${key}, '|') AS NVARCHAR(MAX)) AS ${q(rec.path)}`].join(', '), { ...c, where })
    if (text.split(`${q(self)} `).length !== 2 || /\(SELECT |EXISTS \(/.test(text)) no('a rule that reads its own table with a negation, closure or aggregate in SQL Server')
  } else text = selectText(exprs.map((e, i) => `${e} AS ${q(cols[i].name)}`).join(', '), c, true)
  const uses = new Set()
  for (const v of side.vars ?? []) if (model.tables.some(t => t.id === v.typeId)) uses.add(v.typeId)
  const walk = (atoms) => { for (const a of atoms ?? []) { if (a.vars) for (const v of a.vars) if (model.tables.some(t => t.id === v.typeId)) uses.add(v.typeId); if (a.atoms) walk(a.atoms) } }
  walk(side.atoms)
  for (const p of parts) {
    for (const v of p.vars ?? []) if (model.tables.some(t => t.id === v.typeId)) uses.add(v.typeId)
    walk(p.atoms)
  }
  for (const id of baseUses) uses.delete(id)
  return { text, uses, baseUses }
}

export function tableViews(state, model, typeSql) {
  // Tables whose rows are all stored and that have derived or semi-derived
  // columns (stored as <name>_base); one whose view can't be written is
  // stored whole, and the views are written again without it.
  const bases = new Map()
  for (const t of model.tables) {
    const rules = tableRulesOf(t.entity).filter(r => r.body && r.head)
    if (!rules.length || rules.some(r => r.kind === 'table')) continue
    const key = new Set((t.pk ?? []).map(c => c.fact.id))
    bases.set(t.id, { name: `${t.name}_base`, derived: new Set(rules.flatMap(r => Object.keys(r.head)).filter(id => !key.has(id))) })
  }
  for (;;) {
    const out = viewsWith(state, model, typeSql, bases)
    const gone = [...bases.keys()].filter(id => out.get(id)?.kind !== 'base')
    if (!gone.length) return out
    gone.forEach(id => bases.delete(id))
  }
}

// Whether a rule's query reads rows of its own table.
const readsItself = (rule, t) => JSON.stringify(rule.body ?? null).includes(`"tableId":${JSON.stringify(t.id)}`) || JSON.stringify(rule.body ?? null).includes(`"typeId":${JSON.stringify(t.id)}`)

function viewsWith(state, model, typeSql, bases) {
  const out = new Map()
  let ctx = null
  for (const t of model.tables) {
    const rules = tableRulesOf(t.entity).filter(r => r.body && r.head)
    if (!rules.length) continue
    ctx ??= sideContext(state, t.entity.schemaId)
    const key = new Set((t.pk ?? []).map(c => c.fact.id))
    const rowRule = rules.find(r => r.kind === 'table')
    const colRules = rules.filter(r => r.kind === 'columns')
    const derivedCols = new Set(), semiCols = new Map()
    for (const r of rules) for (const id of Object.keys(r.head)) {
      if (key.has(id)) continue
      if (r.mode === 'derived') derivedCols.add(id); else semiCols.set(id, r)
    }
    tsqlCtes = sqlDialect() === 'sqlserver' ? [] : null
    const res = { kind: 'base', baseName: `${t.name}_base`, view: null, derivedCols, semiCols: new Set(semiCols.keys()), uses: new Set(), baseUses: new Set(), agreement: [], error: null }
    try {
      if (!t.pk?.length) no(`${t.name} has no primary key`)
      const rowsView = rowRule?.mode === 'derived'
      if (rowsView) { res.kind = 'view'; res.baseName = null }
      const typed = (c) => { const ty = typeSql(c.vt.datatypeAssignment, null); return ty && !['mysql', 'sqlite'].includes(sqlDialect()) ? (sqlDialect() !== 'postgresql' ? `CAST(NULL AS ${ty})` : `NULL::${ty}`) : 'NULL' }
      // Columns a columns rule derives fully: never stored, never in the rows' query.
      const colDerived = new Set(colRules.filter(r => r.mode === 'derived').flatMap(r => Object.keys(r.head).filter(id => !key.has(id))))
      const baseCols = t.columns.filter(c => !(rowsView ? colDerived : derivedCols).has(c.fact.id))
      // The rows: stored, derived, or both.
      let base
      if (rowsView) {
        const r = ruleQuery(rowRule, t, model, ctx, baseCols, typed, null, bases)
        r.uses.forEach(u => res.uses.add(u)); r.baseUses.forEach(u => res.baseUses.add(u))
        base = r.text
      } else {
        base = `SELECT ${baseCols.map(c => q(c.name)).join(', ')} FROM ${q(res.baseName)}`
        if (rowRule) {
          // Semi-derived rows: the query's, besides the stored ones. When the
          // rule gives only the key, a row it adds has the stored columns of
          // that key, if any (a UNION of whole rows would give a stored row
          // twice, once with NULLs).
          const others = baseCols.filter(c => !key.has(c.fact.id))
          if (others.length && others.every(c => !rowRule.head[c.fact.id])) {
            const r = ruleQuery(rowRule, t, model, ctx, t.pk, typed, res.baseName, bases)
            r.uses.forEach(u => res.uses.add(u)); r.baseUses.forEach(u => res.baseUses.add(u))
            const k = t.pk.map(c => q(c.name))
            base = `SELECT ${[...k.map(x => `u.${x}`), ...others.map(c => `s.${q(c.name)}`)].join(', ')} FROM (SELECT ${k.join(', ')} FROM ${q(res.baseName)}\n  UNION\n  ${r.text.replace(/^SELECT DISTINCT /, 'SELECT ')}) u LEFT JOIN ${q(res.baseName)} s ON ${k.map(x => `s.${x} = u.${x}`).join(' AND ')}`
          } else if (readsItself(rowRule, t)) {
            // A rule that reads its own rows: their least fixpoint, a
            // recursive query of the stored rows and what the rule gives
            // over the rows so far (UNION stops when nothing is new).
            // SQL Server has no UNION in a recursive query: UNION ALL, each
            // row keeping the path of rows it was derived through and never
            // derived again on it (as its closures do), at the top of the
            // view.
            if (sqlDialect() === 'oracle') no('a rule that reads its own table in Oracle')
            const rec = `${t.name}_rec`
            const cs = baseCols.map(c => q(c.name)).join(', ')
            if (sqlDialect() === 'sqlserver') {
              const path = `${rec}_path`
              const cast = (c, e) => { const ty = typeSql(c.vt.datatypeAssignment, null); return ty ? `CAST(${e} AS ${ty})` : e }
              const r = ruleQuery(rowRule, t, model, ctx, baseCols, typed, rec, bases, { path, cast })
              r.uses.forEach(u => res.uses.add(u)); r.baseUses.forEach(u => res.baseUses.add(u))
              const anchor = baseCols.map(c => cast(c, q(c.name)))
              const key = anchor.map(e => `COALESCE(CAST(${e} AS NVARCHAR(MAX)), '~')`).join(", '/', ")
              tsqlCtes.push(`${q(rec)}(${cs}, ${q(path)}) AS (SELECT ${[...anchor.map((e, i) => `${e} AS ${q(baseCols[i].name)}`), `CAST(CONCAT('|', ${key}, '|') AS NVARCHAR(MAX)) AS ${q(path)}`].join(', ')} FROM ${q(res.baseName)}\n    UNION ALL\n    ${r.text})`)
              base = `SELECT DISTINCT ${cs} FROM ${q(rec)}`
            } else {
              const r = ruleQuery(rowRule, t, model, ctx, baseCols, typed, rec, bases)
              r.uses.forEach(u => res.uses.add(u)); r.baseUses.forEach(u => res.baseUses.add(u))
              base = `WITH RECURSIVE ${q(rec)}(${cs}) AS (${base}\n  UNION\n  ${r.text.replace(/^SELECT DISTINCT /, 'SELECT ')}) SELECT ${cs} FROM ${q(rec)}`
            }
          } else {
            const r = ruleQuery(rowRule, t, model, ctx, baseCols, typed, res.baseName, bases)
            r.uses.forEach(u => res.uses.add(u)); r.baseUses.forEach(u => res.baseUses.add(u))
            base = `${base}\n  UNION\n  ${r.text.replace(/^SELECT DISTINCT /, 'SELECT ')}`
          }
        }
      }
      if (rowsView && !colRules.length) res.view = `CREATE VIEW ${q(t.name)} AS\n  ${base};`
      else {
        const joins = [], sel = new Map(baseCols.map(c => [c.fact.id, `b.${q(c.name)}`]))
        const fromB = !rowsView && !rowRule ? `${q(res.baseName)} b` : `(${base}) b`
        // A column rule may read columns other rules of this table give: it
        // comes after them and reads the table as far as it is built.
        const heads = new Map(colRules.map(r => [r, Object.keys(r.head).filter(id => !key.has(id))]))
        const reads = new Map(colRules.map(r => {
          const out = new Set()
          const walk = (n) => {
            if (!n || typeof n !== 'object') return
            if (Array.isArray(n)) { n.forEach(walk); return }
            if (n.t === 'fact' && model.columnByFact.get(n.factId)?.table.id === t.id) out.add(n.factId)
            if (n.t === 'rel' && n.tableId === t.id) Object.keys(n.args ?? {}).forEach(id => out.add(id))
            Object.values(n).forEach(walk)
          }
          walk(r.body)
          return [r, out]
        }))
        const ordered = [], placed = new Set()
        for (let left = [...colRules]; left.length;) {
          const i = left.findIndex(r => [...reads.get(r)].every(id => !colRules.some(o => o !== r && !placed.has(o) && heads.get(o).includes(id))))
          const r = left.splice(i < 0 ? 0 : i, 1)[0]
          ordered.push(r); placed.add(r)
        }
        const built = new Set()
        ordered.forEach((r, i) => {
          const a = `d${i + 1}`
          const own = heads.get(r)
          const cols = [...t.pk, ...own.map(id => model.columnByFact.get(id))]
          const needsBuilt = [...reads.get(r)].some(id => built.has(id))
          const soFar = needsBuilt
            ? { sql: `(SELECT ${t.columns.filter(c => sel.has(c.fact.id)).map(c => `${sel.get(c.fact.id)} AS ${q(c.name)}`).join(', ')} FROM ${fromB}${joins.map(j => ` ${j}`).join('')})` }
            : null
          const rq = ruleQuery(r, t, model, ctx, cols, undefined, soFar ?? (rowsView ? null : res.baseName), bases)
          rq.baseUses.forEach(u => res.baseUses.add(u))
          own.forEach(id => built.add(id))
          rq.uses.forEach(u => res.uses.add(u))
          joins.push(`LEFT JOIN (${rq.text}) ${a} ON ${t.pk.map(c => `${a}.${q(c.name)} = b.${q(c.name)}`).join(' AND ')}`)
          // A semi-derived column shows the stored value where there is one,
          // so a stored value the rule contradicts would be hidden: the rows
          // where both are given and differ break it (an assertion).
          if (r.mode !== 'derived' && !rowsView) for (const id of own) {
            const name = q(model.columnByFact.get(id).name)
            res.agreement.push({ factId: id, query: `SELECT ${t.pk.map(c => `b.${q(c.name)}`).join(', ')}\nFROM ${q(res.baseName)} b\nJOIN (${rq.text}) d ON ${t.pk.map(c => `d.${q(c.name)} = b.${q(c.name)}`).join(' AND ')}\nWHERE b.${name} IS NOT NULL AND d.${name} IS NOT NULL AND b.${name} <> d.${name}`, uses: [...rq.uses, ...rq.baseUses, t.id] })
          }
          for (const id of own) {
            const name = q(model.columnByFact.get(id).name)
            sel.set(id, r.head[id]?.k === 'flag' ? `COALESCE(${a}.${name}, ${boolLiteral(false)})`
              : r.mode === 'derived' ? `${a}.${name}` : `COALESCE(b.${name}, ${a}.${name})`)
          }
        })
        const list = t.columns.map(c => `${sel.get(c.fact.id) ?? typed(c)} AS ${q(c.name)}`)
        res.view = `CREATE VIEW ${q(t.name)} AS\n  SELECT ${list.join(', ')}\n  FROM ${fromB}${joins.map(j => `\n  ${j}`).join('')};`
      }
      // SQL Server: its recursive queries at the top of the view. A query
      // of a view can't say OPTION (MAXRECURSION 0): one that reads it says
      // so when a path is over 100 steps.
      if (tsqlCtes?.length) {
        if (res.agreement.length) no('a semi-derived column with a transitive closure in SQL Server')
        res.view = res.view.replace(/^CREATE VIEW (\S+) AS\n  /, (m, nm) => `-- Recursive: query it with OPTION (MAXRECURSION 0) when a path may be longer than 100 steps.\nCREATE VIEW ${nm} AS\n  WITH ${tsqlCtes.join(',\n  ')}\n  `)
      }
      if (sqlDialect() === 'sqlserver') res.view = tsqlBooleans(res.view)
      res.uses.delete(t.id)
      res.baseUses.delete(t.id)
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err
      res.error = err.message
      res.kind = 'table'
    } finally { tsqlCtes = null }
    out.set(t.id, res)
  }
  return out
}

// The stored tables behind tables a query reads (ids, from tableViews): a
// view stands for the tables it reads, recursively; a table stored as
// <name>_base for itself and the tables its rules read. A trigger on these
// sees every change that can change what the query reads.
export function storedTablesOf(ids, views) {
  const out = new Set(), seen = new Set()
  const visit = (id) => {
    if (seen.has(id)) return
    seen.add(id)
    const v = views.get(id)
    if (v?.kind !== 'view') out.add(id)
    if (v?.kind !== 'table') for (const u of [...(v?.uses ?? []), ...(v?.baseUses ?? [])]) visit(u)
  }
  for (const id of ids ?? []) visit(id)
  return [...out]
}

// The views in an order in which each comes after the views it reads.
export function viewOrder(views) {
  const out = [], seen = new Set()
  const visit = (id, stack = new Set()) => {
    if (seen.has(id) || stack.has(id)) return
    stack.add(id)
    for (const u of views.get(id)?.uses ?? []) if (views.get(u)?.view) visit(u, stack)
    seen.add(id)
    out.push(id)
  }
  for (const [id, v] of views) if (v.view) visit(id)
  return out
}
