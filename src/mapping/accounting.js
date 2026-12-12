// Constraint accounting (workbench step 10; docs/logic/schema-mappings.tex,
// section "Constraint accounting").
//
// For a mapping between schemas A and B, every constraint χ of A gets a
// status with respect to B, and every constraint of B one with respect to A:
//   native   one constraint of B keeps χ (e.g. a NOT NULL column for a
//            mandatory role, or the structure of B itself);
//   implied  several constraints of B keep χ together;
//   lost     a population of B that satisfies all of B's constraints maps to
//            a population of A that violates χ (the counterexample);
//   unknown  neither was found, or χ is of a kind not checked yet.
//
// The tex document defines the statuses by unfolding χ through the rules into
// a formula χ→B over B. Here the unfolding is done on populations instead:
//   1. the smallest population V of A that violates χ is built from χ's
//      counterexample formula (negative.js), with labelled nulls ⊥1, ⊥2, …
//      for unknown values, so V stands for every violation of its shape;
//   2. the mapping carries V to B (runMapping.js), giving I0;
//   3. I0 is closed under B's constraints (the chase): uniqueness constraints
//      merge labelled nulls, mandatory roles, subset and equality constraints
//      add the facts they ask for, with new labelled nulls;
//   4. the result I is carried back to A. If it still violates χ and I
//      satisfies B's constraints, I is a counterexample: χ is lost. If the
//      chase removed the violation (or found it impossible), χ is kept, and
//      running the chase again without each constraint it used tells which of
//      them were needed: one gives native, several implied.
// Because the chase adds only what B's constraints force, I is the least
// population of B containing I0, so a violation that survives it is real and
// one that does not cannot happen in B (for rules without negation and
// constraints the chase handles; others are checked on I but not chased).
//
// accountMapping(state, mapping) → {
//   sides: { source: [result], target: [result] },   constraints of that side, w.r.t. the other
//   ms, notes: [text],
// }
// result: { key, entry, status: 'native'|'implied'|'lost'|'unknown', reason,
//   by: [{ key, entry, label }],                  the constraints of the other side that keep it
//   counterexample: { lines: [text], violation: text } | null, deontic }

import { withMaterialised } from './materialised.js'
import { readingLabel } from '../logic/atomReading.js'
import { formalise } from '../logic/constraintFormulas.js'
import { counterexample } from '../verbalisation/negative.js'
import { computePopulationIssues, projCellKey } from '../utils/populationValidation.js'
import { makePopulationEvaluator, formulaConstraintPopulationIssues, withDerivedPopulations } from '../logic/derivedPopulation.js'
import { isFormulaConstraint, formulaElements } from '../logic/formulaConstraint.js'
import { identifyingFactIds } from '../utils/refMode.js'
import { formulaToRule } from '../logic/formulaToRule.js'
import { tcParts } from '../logic/formula.js'
import { isDeonticUniqueness, isDeonticMandatory } from '../logic/modality.js'
import { relationalModel } from '../relational/relationalModel.js'
import { relationalView, rmObjectOfKey } from '../relational/relationalView.js'
import { rmSentence } from '../relational/rmText.js'
import { prepareRun, executeRun, schemeOf } from './runMapping.js'
import { sideContext, sideSchemaId, SIDES, expandSide, asSide } from './mapping.js'
import { isIndependentType, identifiedRoles } from '../utils/independence.js'
import { withImplicitRules } from './sameModel.js'
import { withInheritedIdentifiers } from './inheritedIdentifiers.js'
import { withExplicitSupertypes, isExplicitSupertypeKey } from './objectifiedSubtypes.js'
import { finiteCases, finiteValues, atomicRules } from './fold.js'
import { OPS, PREDS, fits as fitsSort } from '../logic/dataOperators.js'
import { VALUE_KINDS, parseLiteral, valueKindName } from '../utils/datatypeValues.js'
import { membershipEntries } from './unfoldDerived.js'

const isFresh = (v) => typeof v === 'string' && v.startsWith('⊥')
const keyOf = (cell) => JSON.stringify(projCellKey(cell))
const other = (side) => (side === 'source' ? 'target' : 'source')

class Unsupported extends Error {}

// ── One schema ───────────────────────────────────────────────────────────────

// Lookups for the schema of one side.
export function worldOf(state, schemaId) {
  const ctx = sideContext(state, schemaId)
  const els = { objectTypes: ctx.objectTypes, facts: ctx.facts, subtypes: ctx.subtypes, constraints: ctx.constraints }
  const supers = new Map()
  for (const st of ctx.subtypes) {
    if (!supers.has(st.subId)) supers.set(st.subId, [])
    supers.get(st.subId).push(st.superId)
  }
  let entries = null
  return {
    schemaId, ctx, els, supers,
    // The side's constraint entries (formalised), when first asked for.
    entries: () => entries ?? (entries = entriesOf(state, schemaId)),
    ident: identifyingFactIds(els.facts, els.objectTypes, els.constraints),
    relational: ctx.relational ? relationalModel(state, schemaId) : null,
    // The relational face (relationalView), when first asked for.
    view: ctx.relational ? () => relationalView(state, schemaId) : null,
  }
}

const emptyPops = () => ({ populations: {}, factPopulations: {} })
const clonePops = (p) => ({
  populations: Object.fromEntries(Object.entries(p.populations ?? {}).map(([k, v]) => [k, [...v]])),
  factPopulations: Object.fromEntries(Object.entries(p.factPopulations ?? {}).map(([k, v]) => [k, v.map(t => [...t])])),
})
const sizeOf = (p) => Object.values(p.factPopulations).reduce((a, v) => a + v.length, 0) + Object.values(p.populations).reduce((a, v) => a + v.length, 0)
// Identifying facts: reference modes and composite identifiers, and the
// implied links '<factId>_il_<i>' of an objectified fact type without an
// identifier of its own (its instance is the tuple of its role players, so a
// link says which part of the instance a player is).
const isIdentifying = (w, factId) => w.ident.entity.has(factId) || w.ident.nested.has(factId) || isIdentifyingLink(w, factId)
export function isIdentifyingLink(w, factId) {
  if (!w.ctx.factById.get(factId)?._link) return false
  const owner = /^(.*)_il_\d+$/.exec(factId)?.[1]
  return schemeOf(owner, w.els)?.parts?.some(p => p.factId === factId) ?? false
}
const playerOf = (w, factId, ri) => w.ctx.factById.get(factId)?.roles[ri]?.objectTypeId

// An instance of a type, with what keeps the stored populations aligned: the
// supertypes have it too, and its reference values are values of their types.
// The keys of a list of cells or tuples, kept with the list (rebuilt when
// it was changed elsewhere): chased populations grow to hundreds of facts.
const listKeys = new WeakMap()
function keysOfList(list, keyFn) {
  let e = listKeys.get(list)
  if (!e || e.n !== list.length) { e = { n: list.length, set: new Set(list.map(keyFn)) }; listKeys.set(list, e) }
  return e
}
const tupleKey = (t) => JSON.stringify(t.map(keyOf))
function pushNew(list, item, k, keyFn) {
  const e = keysOfList(list, keyFn)
  if (e.set.has(k)) return false
  list.push(item); e.set.add(k); e.n = list.length
  return true
}

function addInst(w, pops, typeId, cell) {
  if (cell == null || !typeId) return
  // An instance of an objectified fact type without an identifier of its
  // own is the fact it nests.
  if (!w.ctx.otById.has(typeId)) {
    const f = w.ctx.factById.get(typeId)
    if (f?.objectified && Array.isArray(cell) && schemeOf(typeId, w.els)?.parts?.every(p => w.ctx.factById.get(p.factId)?._link)) { addTuple(w, pops, typeId, cell); return }
  }
  const list = pops.populations[typeId] ?? (pops.populations[typeId] = [])
  if (!pushNew(list, cell, keyOf(cell), keyOf)) return
  for (const sup of w.supers.get(typeId) ?? []) addInst(w, pops, sup, cell)
  if (w.ctx.otById.get(typeId)?.kind !== 'entity') return
  const sch = schemeOf(typeId, w.els)
  if (sch?.kind === 'refMode' && typeof cell === 'string') addInst(w, pops, sch.rm.vtId, cell)
  if (sch?.kind === 'composite' && Array.isArray(cell)) sch.parts.forEach((p, i) => addInst(w, pops, playerOf(w, p.factId, p.roleIndex), cell[i]))
}

// A fact, with its players. Identifying facts are not stored: they follow
// from the identified instances.
function addTuple(w, pops, factId, tuple) {
  const f = w.ctx.factById.get(factId)
  if (!f) return
  f.roles.forEach((r, i) => addInst(w, pops, r.objectTypeId, tuple[i]))
  if (isIdentifying(w, factId)) return
  const list = pops.factPopulations[factId] ?? (pops.factPopulations[factId] = [])
  pushNew(list, tuple, tupleKey(tuple), tupleKey)
}

// A new instance of a type that equals no other: a labelled null, or for a
// composite identifier a combination of them.
function freshCell(w, pops, typeId, fresh, depth = 0) {
  // Looking for a finite model: an instance there already plays the role.
  if (fresh.reuse) {
    const have = pops.populations[typeId] ?? (w.ctx.factById.get(typeId)?.objectified ? pops.factPopulations[typeId] : null)
    if (have?.length) return have[0]
  }
  const ot = w.ctx.otById.get(typeId)
  if (!ot) {
    // An instance of an objectified fact type without an identifier of its
    // own is the tuple it nests.
    const f = w.ctx.factById.get(typeId)
    if (!f?.objectified || schemeOf(typeId, w.els)?.kind !== 'composite' || depth >= 4) throw new Unsupported('an objectified fact type with an identifier of its own plays a role here')
    const cell = f.roles.map(r => freshCell(w, pops, r.objectTypeId, fresh, depth + 1))
    addTuple(w, pops, f.id, cell)
    return cell
  }
  let cell
  if (ot.kind === 'entity') {
    const sch = schemeOf(typeId, w.els)
    if (sch?.kind === 'nested') throw new Unsupported('an entity type identified by a nested fact type')
    cell = sch?.kind === 'composite' && depth < 4
      ? sch.parts.map(p => freshCell(w, pops, playerOf(w, p.factId, p.roleIndex), fresh, depth + 1))
      : fresh(sch?.kind === 'refMode' ? sch.rm.vtId : null)
  } else cell = fresh(typeId)
  addInst(w, pops, typeId, cell)
  return cell
}

// Merging labelled nulls: union-find over values. A labelled null may become
// a constant; two different constants can't be merged.
class Subst {
  constructor() { this.p = new Map(); this.changed = false }
  find(x) { while (this.p.has(x)) x = this.p.get(x); return x }
  union(a, b) {
    const ra = this.find(a), rb = this.find(b)
    if (ra === rb) return true
    if (isFresh(ra)) this.p.set(ra, rb)
    else if (isFresh(rb)) this.p.set(rb, ra)
    else return false
    this.changed = true
    return true
  }
  unify(a, b) {
    if (a == null || b == null) return a == b
    if (typeof a === 'string' && typeof b === 'string') return this.union(a, b)
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => this.unify(x, b[i]))
    return false
  }
  apply(c) { return typeof c === 'string' ? this.find(c) : Array.isArray(c) ? c.map(x => this.apply(x)) : c }
}

function applySubst(w, pops, S) {
  const out = emptyPops()
  for (const [id, cells] of Object.entries(pops.populations)) for (const c of cells) addInst(w, out, id, S.apply(c))
  for (const [id, tuples] of Object.entries(pops.factPopulations)) for (const t of tuples) addTuple(w, out, id, t.map(c => S.apply(c)))
  return out
}

const evaluatorOf = (w, pops) => makePopulationEvaluator({ ...w.els, ...pops, nestedEntityMappings: {}, subtypeMappings: {} })

// ── Building a violation ─────────────────────────────────────────────────────

// The formula with each disjunction (at a positive place) resolved one way.
function alternatives(f, cap = 8) {
  if (!f || typeof f !== 'object') return [f]
  switch (f.t) {
    case 'or': return f.args.flatMap(a => alternatives(a, cap)).slice(0, cap)
    case 'and': {
      let acc = [[]]
      for (const a of f.args) acc = acc.flatMap(xs => alternatives(a, cap).map(y => [...xs, y])).slice(0, cap)
      return acc.map(args => ({ t: 'and', args }))
    }
    case 'exists': case 'count': return alternatives(f.body, cap).map(body => ({ ...f, body }))
    // A closure: paths of 1, 2 or 3 steps (0 too for the reflexive one).
    case 'tc': return [...(f.star ? [0] : []), 1, 2, 3].map(len => ({ ...f, len }))
    default: return [f]
  }
}

// The smallest populations of the side that make the counterexample formula X
// true (one per way of reading its disjunctions). Negated parts are not built:
// the result is checked against the constraint afterwards.
function buildViolations(X, w, fresh) {
  const out = []
  for (const alt of alternatives(X)) {
    const pops = emptyPops()
    const S = new Subst()
    let ok = true
    const pending = []   // { cell, op, value }: a labelled null compared with a constant
    const terms = []     // { f, env }: a condition over data terms, met by values chosen below
    const cellOf = (env, v) => {
      if (!env.has(v)) env.set(v, freshCell(w, pops, v.typeId, fresh))
      return env.get(v)
    }
    const constText = (t) => String(t.text ?? '').trim().replace(/^'(.*)'$/s, '$1')
    const build = (f, env) => {
      if (!f || !ok) return
      switch (f.t) {
        case 'exists':
          for (const v of f.vars) env.set(v, freshCell(w, pops, v.typeId, fresh))
          build(f.body, env)
          return
        case 'count': {
          const n = f.op === '>' ? f.n + 1 : f.op === '≤' ? 0 : f.n
          if (n > 12) throw new Unsupported(`a count of ${n}`)
          for (let k = 0; k < n; k++) {
            const e = new Map(env)
            for (const v of f.vars) e.set(v, freshCell(w, pops, v.typeId, fresh))
            build(f.body, e)
          }
          return
        }
        case 'and': for (const a of f.args) build(a, env); return
        case 'fact': {
          const il = /^(.*)_il_(\d+)$/.exec(f.factId)
          if (il && w.ctx.factById.get(il[1])?.objectified) {
            // An implied link: the nested instance's part.
            const n = cellOf(env, f.args[0]), x = cellOf(env, f.args[1])
            if (!Array.isArray(n) || !S.unify(n[+il[2]], x)) ok = false
            return
          }
          const fact = w.ctx.factById.get(f.factId)
          if (!fact) throw new Unsupported('a fact type of another schema')
          const cells = f.args.map(v => cellOf(env, v))
          if (!unifyIdentifying(w, fact.id, cells, S)) ok = false
          addTuple(w, pops, fact.id, cells)
          return
        }
        case 'type': addInst(w, pops, f.typeId, cellOf(env, f.arg)); return
        case 'not': case 'true': return
        case 'dpred': terms.push({ f, env: new Map(env) }); return
        case 'tc': {
          // A path of f.len steps (alternatives picks the lengths), each node
          // a tuple of cells, one per position of the closure.
          const { v, w: u, s: ss, t: ts } = tcParts(f)
          const ends = [ss.map(a => cellOf(env, a)), ts.map(a => cellOf(env, a))]
          const len = f.len ?? 1
          if (len === 0) { if (!ends[0].every((c, i) => S.unify(c, ends[1][i]))) ok = false; return }
          const nodes = [ends[0], ...Array.from({ length: len - 1 }, () => v.map(x => freshCell(w, pops, x.typeId, fresh))), ends[1]]
          for (let k = 0; k < len; k++) build(f.body, new Map([...env, ...v.map((x, i) => [x, nodes[k][i]]), ...u.map((x, i) => [x, nodes[k + 1][i]])]))
          return
        }
        case 'cmp':
          if (f.op === '=' && !S.unify(cellOf(env, f.left), cellOf(env, f.right))) ok = false
          return
        case 'vcmp': {
          const side = (t) => (t?.t === 'const' ? constText(t) : t && !t.t ? cellOf(env, t) : undefined)
          const l = side(f.left), r = side(f.right)
          if (l === undefined || r === undefined) { terms.push({ f, env: new Map(env) }); return }
          if (f.op === '≈') { if (!S.unify(l, r)) ok = false; return }
          if (f.op === '≉' && !(f.left?.t === 'const' || f.right?.t === 'const')) return
          // A labelled null of a value type with few values (a list of
          // values, a boolean) compared with a constant: one case per value
          // that meets the comparison, chosen below.
          const flip = { '<': '>', '>': '<', '≤': '≥', '≥': '≤' }
          if (f.right?.t === 'const' && typeof l === 'string' && isFresh(l)) { pending.push({ cell: l, op: f.op, value: r }); return }
          if (f.left?.t === 'const' && typeof r === 'string' && isFresh(r)) { pending.push({ cell: r, op: flip[f.op] ?? f.op, value: l }); return }
          if (typeof l === 'string' && typeof r === 'string' && !isFresh(l) && !isFresh(r)) { if (!compareConst(l, f.op, r)) ok = false; return }
          throw new Unsupported('a comparison with a constant')
        }
        default: throw new Unsupported(`a formula part of kind ${f.t}`)
      }
    }
    build(alt, new Map())
    if (!ok) continue
    let cases = [S]
    if (terms.length) {
      cases = termCases(w, terms, S)
      if (!cases.length) continue
    }
    if (!pending.length) { for (const S1 of cases) out.push(S1.changed ? applySubst(w, pops, S1) : pops); continue }
    for (const { cell, op, value } of pending) {
      // A value type with many values: a value just beyond each constant it
      // is compared with, or of another kind, that meets every comparison.
      const vals = finiteValuesOf(w, pops, S.find(cell)) ?? beyondConstants(pending.filter(p => p.cell === cell))
      if (!vals) throw new Unsupported('a comparison with a constant')
      const meets = vals.filter(v => compareConst(v, op, value))
      cases = cases.flatMap(S0 => meets.map(v => { const S1 = new Subst(); S1.p = new Map(S0.p); return S1.unify(S1.find(cell), v) ? S1 : null }).filter(Boolean)).slice(0, 16)
    }
    for (const S1 of cases) out.push(applySubst(w, pops, S1))
  }
  return out
}

// Conditions over data terms (lang(v) ≈ lang(w), langMatches(lang(v), 'en'),
// x × 2 > y): the labelled nulls they read get values of their datatypes
// from a few of each kind (SAMPLE_VALUES), every combination tried (at most
// 256), and the cases (at most 16) in which all of them hold are kept.
const SAMPLE_VALUES = {
  langString: ['a@en', 'b@en', 'a@nl', 'a@en-gb'], language: ['en', 'nl', 'en-gb'], string: ['a', 'b'],
  integer: ['0', '1', '2'], decimal: ['0', '1', '2.5'], float: ['0', '1', '2.5'], boolean: ['true', 'false'], yesNo: ['true', 'false'],
}
function termCases(w, terms, S) {
  const kindOf = (typeId) => valueKindName(w.ctx.otById.get(typeId)?.datatypeAssignment) ?? null
  const cellsOf = new Map()   // labelled null → the kind of the variable it is read as
  const varsOf = (t, out = []) => {
    if (!t || typeof t !== 'object') return out
    if (!t.t && t.typeId) out.push(t)
    for (const a of t.args ?? []) varsOf(a, out)
    if (t.left) varsOf(t.left, out)
    if (t.right) varsOf(t.right, out)
    return out
  }
  for (const { f, env } of terms) for (const v of varsOf(f)) {
    const c = S.find(env.get(v))
    if (typeof c !== 'string') throw new Unsupported('a value comparison with a data term')
    if (isFresh(c) && !cellsOf.has(c)) cellsOf.set(c, kindOf(v.typeId))
  }
  const nulls = [...cellsOf.keys()]
  const choices = nulls.map(c => SAMPLE_VALUES[cellsOf.get(c)] ?? null)
  if (choices.some(x => !x)) throw new Unsupported('a value comparison with a data term')
  if (choices.reduce((n, x) => n * x.length, 1) > 256) throw new Unsupported('a value comparison with a data term over many values')
  const out = []
  const go = (i, given) => {
    if (out.length >= 16) return
    if (i === nulls.length) {
      const val = (c) => given.get(S.find(c)) ?? S.find(c)
      if (terms.every(({ f, env }) => termHolds(f, (v) => val(env.get(v)), kindOf))) {
        const S1 = new Subst(); S1.p = new Map(S.p); S1.changed = S.changed
        if ([...given].every(([c, v]) => S1.unify(S1.find(c), v))) out.push(S1)
      }
      return
    }
    for (const v of choices[i]) go(i + 1, new Map([...given, [nulls[i], v]]))
  }
  go(0, new Map())
  return out
}
// A value comparison or data predicate over data terms, on the values
// value(v) gives its variables (strings, read under their kinds).
function termHolds(f, value, kindOf) {
  const sorted = (t) => {
    if (t?.t === 'const') return { text: String(t.text ?? '').trim(), sort: null }
    if (t && !t.t) { const k = kindOf(t.typeId); const p = parseLiteral(value(t), VALUE_KINDS[k] ?? VALUE_KINDS.string); return 'value' in p ? { value: p.value, sort: k } : null }
    if (t?.t === 'fn' && OPS[t.op]) {
      const as = t.args.map(sorted)
      if (as.some(a => !a)) return null
      for (const [params, result] of OPS[t.op].sigs) {
        const vals = as.map((a, i) => a.sort ? (a.sort === params[i] || fitsSort(a.sort, params[i]) ? a.value : undefined) : parseLiteral(a.text, VALUE_KINDS[params[i]]).value)
        if (vals.some(x => x === undefined)) continue
        const r = OPS[t.op].ev(vals, params, result)
        return r === undefined ? null : { value: r, sort: result }
      }
      return null
    }
    return null
  }
  const at = (a, sort) => a?.sort ? a.value : a ? parseLiteral(a.text, VALUE_KINDS[sort] ?? VALUE_KINDS.string).value : undefined
  if (f.t === 'dpred') {
    const def = PREDS[f.op]
    const as = (f.args ?? []).map(sorted)
    if (!def || as.some(a => !a)) return false
    const [params] = def.sigs[0]
    const vals = as.map((a, i) => at(a, params[i]))
    return !vals.includes(undefined) && def.ev(vals, params) === true
  }
  const l = sorted(f.left), r = sorted(f.right)
  if (!l || !r) return false
  const sort = l.sort ?? r.sort ?? 'string'
  const a = at(l, sort), b = at(r, sort), kind = VALUE_KINDS[sort]
  if (a === undefined || b === undefined || !kind) return false
  const eq = kind.equal(a, b), c = eq ? 0 : kind.compare(a, b)
  return f.op === '≈' ? eq : f.op === '≉' ? !eq : f.op === '<' ? c < 0 : f.op === '≤' ? c <= 0 : f.op === '>' ? c > 0 : f.op === '≥' ? c >= 0 : false
}

// Values that meet all of one labelled null's comparisons with constants
// (the first that does), from just beyond each constant; null when none.
function beyondConstants(cmps) {
  const nums = cmps.map(c => c.value).filter(v => v !== '' && Number.isFinite(Number(v))).map(Number)
  const cands = [...new Set([
    ...nums.flatMap(n => [n + 1, n - 1, n + 0.5]).map(String),
    '-1', '0', '1000000000', 'zz', 'Z', 'other', '1800-01-01', '9999-12-31', 'false', 'true',
  ])]
  const v = cands.find(x => cmps.every(c => compareConst(x, c.op, c.value)))
  return v === undefined ? null : [v]
}

// The few values a labelled null may have: those of the value type (and
// role) it is at, or null.
function finiteValuesOf(w, pops, cell) {
  if (!isFresh(cell)) return [cell]
  for (const f of w.ctx.facts) for (const t of pops.factPopulations?.[f.id] ?? []) {
    const i = t.indexOf(cell)
    if (i < 0) continue
    const vals = finiteValues(w.ctx.otById.get(f.roles[i]?.objectTypeId), f.roles[i])
    if (vals) return vals
  }
  return null
}
// v op c for a value and a constant: equality as text, order as numbers.
function compareConst(v, op, c) {
  if (op === '≈') return String(v) === String(c)
  if (op === '≉') return String(v) !== String(c)
  const a = Number(v), b = Number(c)
  if (Number.isNaN(a) || Number.isNaN(b)) return true
  return op === '<' ? a < b : op === '>' ? a > b : op === '≤' ? a <= b : op === '≥' ? a >= b : true
}

// ── Checking a population ────────────────────────────────────────────────────

// Population issues that say nothing about constraints here: alignment of the
// stored populations, datatypes, and ranges judged on labelled nulls.
const NOISE = new Set(['emptyTupleCell', 'danglingReference', 'typeMismatch', 'missingInPlayerPop', 'missingInSupertypePop',
  'incompleteIdentifier', 'mappingIncomplete', 'mappingNotInjective'])
const onNull = (i) => (i.kind === 'valueRangeViolation' || i.kind === 'valueComparisonViolation') && JSON.stringify(i).includes('⊥')
// The issues of a population. Only fact types with facts, or with a player
// that has instances, can have any, so the others are left out (populations
// here are small, schemas may be large). With `constraintId`, of the external
// constraints only that one is checked.
// The same selection gives the same array, so that the lookups cached per
// array (reference schemes, identifying facts) are not computed again.
function stable(w, list) {
  const cache = w.stable ?? (w.stable = new Map())
  const k = list.map(x => x.id).join('\u0000')
  if (!cache.has(k)) cache.set(k, list)
  return cache.get(k)
}
// Violations of constraints the chase does not apply (it adds no facts for
// them), which still rule out a population that breaks them.
// A formula constraint whose break no added fact mends: ∀x̄ (φ → ψ) or
// ∀x̄ ψ with ψ only comparisons of values and negations (a value range or
// a disjointness an RDF schema says as a formula). (Not x = y: merges by
// uniqueness may mend that.)
const noMendCache = new WeakMap()
function noMend(w, id) {
  const c = w.ctx.constraints.find(x => x.id === id)
  if (!c?.rule) return false
  if (noMendCache.has(c)) return noMendCache.get(c)
  const neg = (n) => !!n && (n.t === 'vcmp' || n.t === 'false' || n.t === 'not' || ((n.t === 'and' || n.t === 'or') && n.args.every(neg)))
  let n = c.rule
  while (n?.t === 'forall') n = n.body
  const r = n?.t === 'implies' ? neg(n.right) : neg(n)
  noMendCache.set(c, r)
  return r
}

const KILLING_KINDS = new Set(['exclusionViolation', 'ringViolation', 'valueRangeViolation', 'formulaViolated', 'valueComparisonViolation'])
// An issue that no fact the chase could add removes: those kinds, and an
// exclusive-or broken by an instance in more than one of its parts.
// Constraints whose violations only facts can mend (a chase that stops
// early has added a part of what they need).
const POSITIVE_KINDS = /^(Mandatory|Inclusive-or|Participation|Subset|Equality)/
const isKilling = (i, w) => KILLING_KINDS.has(i.kind) || (i.kind === 'exclusiveOrViolation' && i.count > 1) || (w && tooMany(i, w))
// A frequency violation by more occurrences than any range allows: more
// facts can't mend it (merges by uniqueness have been made already).
function tooMany(i, w) {
  if (i.kind !== 'frequencyViolation' || !(i.count > 0)) return false
  const range = i.internalFrequencyId
    ? w.ctx.factById.get(i.factId)?.internalFrequency?.find(q => q.id === i.internalFrequencyId)?.range
    : w.ctx.constraints.find(c => c.id === i.constraintId)?.frequency
  const specs = (Array.isArray(range) ? range : range ? [{ type: 'range', lower: range.min, upper: range.max }] : []).map(sp => (
    sp.type === 'single' ? Number(sp.value) : sp.type === 'lower' ? null : Number(sp.upper)))
  return specs.length > 0 && specs.every(hi => hi != null && Number.isFinite(hi) && i.count > hi)
}

// The subtype of a subtype link.
const subOf = (w, linkId) => (w.els.subtypes ?? []).find(l => l.id === linkId)?.subId

function issuesOf(w, pops, constraintId) {
  const active = new Set(Object.entries(pops.populations).filter(([, v]) => v.length).map(([k]) => k))
  // (Instances of an objectified fact type are its facts.)
  for (const [k, v] of Object.entries(pops.factPopulations)) if (v.length && w.ctx.factById.get(k)?.objectified) active.add(k)
  const facts = w.els.facts.filter(f => pops.factPopulations[f.id]?.length || f.roles.some(r => active.has(r.objectTypeId)))
  const factIds = new Set(facts.map(f => f.id))
  // Preferred identifiers always: they say how instances are identified
  // (not those of fully derived types, whose instances are their reference
  // values: one that holds by how its population is made, and whose check
  // would derive it, a view whose rows may multiply on a broken key).
  const byConstruction = (c) => c.isPreferredIdentifier && c.id !== constraintId && derivedRootPI(w, c)
  const constraints = (constraintId !== undefined
    ? w.els.constraints.filter(c => c.id === constraintId || c.isPreferredIdentifier)
    : w.els.constraints.filter(c => c.isPreferredIdentifier || (c.sequences ?? []).some(sq => (sq ?? []).some(m => factIds.has(m?.factId) || (m?.kind === 'subtype' && active.has(subOf(w, m.subtypeId))))) || active.has(c.targetObjectTypeId)
      || (isFormulaConstraint(c) && formulaTouches(c, factIds, active)))).filter(c => !byConstruction(c))
  const data = { ...w.els, schemas: w.ctx.schema ? [w.ctx.schema] : [], facts: stable(w, facts), constraints: stable(w, constraints), ...withDerivedFacts(w, pops, constraintId), nestedEntityMappings: {}, subtypeMappings: {} }
  // Formula constraints are checked by evaluating their formula (over all of
  // the side's fact types, which the formula may name beyond those populated).
  const formulas = constraints.filter(isFormulaConstraint)
  const formulaIssues = formulas.length ? formulaConstraintPopulationIssues({ ...data, facts: w.els.facts, constraints: w.els.constraints }, formulas) : []
  return [...computePopulationIssues(data), ...formulaIssues]
    .filter(i => !NOISE.has(i.kind) && !onNull(i) && !flagRowIssue(w, i))
}

// A formula constraint that names a populated fact type, or a type with
// instances (one about types only: a class axiom C ⊑ A ⊔ B, a disjointness).
function formulaTouches(c, factIds, active) {
  // (One that is not ∀ at the top, a count of instances, may fail on any
  // population, an empty one too.)
  if (c.rule && c.rule.t !== 'forall') return true
  const { facts, types } = formulaElements(c.rule)
  return [...facts].some(id => factIds.has(id)) || [...types].some(id => active.has(id))
}

// The facts of fully derived fact types that the rules give over pops, added
// to those pops holds (as validation reads a population with its derived
// facts: an instance playing only a derived role plays a role).
// Whether a preferred identifier is that of a fully derived entity type
// without supertypes (derived through its reference scheme).
function derivedRootPI(w, c) {
  const m = (c.sequences ?? []).flat().find(x => x?.kind === 'role')
  const f = m && w.ctx.factById.get(m.factId)
  const typeId = c.targetObjectTypeId ?? (f?.roles.length === 2 ? f.roles[1 - m.roleIndex]?.objectTypeId : null)
  const ot = typeId && w.ctx.otById?.get(typeId)
  return !!ot && ot.derivation === 'derived' && !(w.els.subtypes ?? []).some(st => st.subId === ot.id)
}

// With constraintId (a check of one constraint), only the derived fact types
// that constraint is about or on: a view whose rows multiply on a broken key
// (a closure over pairs) may have hundreds of thousands of rows that the
// check of a constraint on stored facts never reads.
function withDerivedFacts(w, pops, constraintId) {
  let derived = w.els.facts.filter(f => f.derivation === 'derived')
  if (typeof constraintId === 'string') {
    const c = JSON.stringify(w.els.constraints.find(x => x.id === constraintId) ?? null)
    derived = derived.filter(f => c.includes(`"${f.id}"`) || JSON.stringify(f).includes(`"${constraintId}"`))
  }
  if (!derived.length) return pops
  let full
  try {
    full = withDerivedPopulations({ ...w.els, schemas: w.ctx.schema ? [w.ctx.schema] : [], ...pops, nestedEntityMappings: {}, subtypeMappings: {} }, null, { only: new Set(derived.map(f => f.id)) })
  } catch { return pops }
  const k = (t) => JSON.stringify(t)
  const factPopulations = { ...pops.factPopulations }
  for (const f of derived) {
    const have = factPopulations[f.id] ?? []
    const seen = new Set(have.map(k))
    const more = (full.factPopulations?.[f.id] ?? []).filter(t => !seen.has(k(t)))
    if (more.length) factPopulations[f.id] = [...have, ...more]
  }
  return { ...pops, factPopulations }
}

// A flag column (true where its table rule's query matches, else false) has
// one value in every row by its rule: the run leaves it out, so a missing
// or repeated value of its row role is no break.
function flagRowIssue(w, i) {
  if (i.kind !== 'mandatoryRoleNotPlayed' && i.kind !== 'uniquenessViolation') return false
  const f = w.ctx.factById.get(i.factId)
  if (!f?.tableRuleId) return false
  const t = w.ctx.objectTypes.find(o => (o.tableRules ?? []).some(r => r.id === f.tableRuleId))
  return t?.tableRules.find(r => r.id === f.tableRuleId)?.head?.[f.id]?.k === 'flag'
}

// The key of the constraint an issue is about, as formalise names entries.
function issueKey(i) {
  switch (i.kind) {
    case 'uniquenessViolation': return i.constraintId ?? `${i.factId}:uc:${i.roleIndices.join(',')}`
    case 'mandatoryRoleNotPlayed': return `${i.factId}:mand:${i.roleIndex}`
    case 'frequencyViolation': return `${i.factId}:freq:${i.internalFrequencyId}`
    case 'ringViolation': return `${i.constraintId}:${i.ringType}`
    case 'valueRangeViolation': return i.factId != null ? `${i.factId}:vr:${i.roleIndex}` : `${i.otId}:vr`
    case 'nonIndependentNotPlaying': return `part:${i.otId}`
    default: return i.constraintId ?? i.elementId ?? i.kind
  }
}

// Whether an issue is a violation of the constraint of a formalise entry.
function issueMatches(entry) {
  // Cardinality ranges: their formula is evaluated (population validation
  // checks them too, but issuesOf leaves out fact types without facts).
  // So are the memberships of derived subtypes (validation reports a player
  // that is not a member as a dangling reference, which issuesOf leaves out).
  if ((/:card(:\d+)?$/.test(entry.key) || /:member:/.test(entry.key)) && entry.formula) {
    let rule
    try { rule = formulaToRule(entry.formula.t === 'obligatory' ? entry.formula.arg : entry.formula) } catch { return null }
    const m = () => true
    m.constraintId = null
    m.evaluate = (w, pops) => {
      const r = evaluatorOf(w, pops).closedFormula(rule)
      return r.error || r.holds ? [] : [{ kind: 'cardinalityViolation', key: entry.key }]
    }
    return m
  }
  const m = issueMatcher(entry)
  if (m) m.constraintId = /:(uc|mand|freq|vr)(:|$)/.test(entry.key) || entry.key.startsWith('part:') ? null : entry.key.split(':')[0]
  return m
}
function issueMatcher(entry) {
  const k = entry.key
  if (k.startsWith('part:')) { const t = k.slice(5); return (i) => i.kind === 'nonIndependentNotPlaying' && i.otId === t }
  const same = (a, b) => a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',')
  let m
  if ((m = k.match(/^([^:]+):uc:([\d,]+)$/))) {
    const roles = m[2].split(',').map(Number)
    return (i) => i.kind === 'uniquenessViolation' && i.factId === m[1] && same(i.roleIndices ?? [], roles)
  }
  if ((m = k.match(/^([^:]+):mand:(\d+)$/))) return (i) => i.kind === 'mandatoryRoleNotPlayed' && i.factId === m[1] && i.roleIndex === +m[2]
  if ((m = k.match(/^([^:]+):vr:(\d+)$/))) return (i) => i.kind === 'valueRangeViolation' && i.factId === m[1] && i.roleIndex === +m[2]
  if ((m = k.match(/^([^:]+):vr$/))) return (i) => i.kind === 'valueRangeViolation' && i.otId === m[1] && i.factId == null
  if ((m = k.match(/^([^:]+):freq:(.+)$/))) return (i) => i.kind === 'frequencyViolation' && i.factId === m[1] && i.internalFrequencyId === m[2]
  if (!k.includes(':')) return (i) => !i.kind.startsWith('mandatoryRole') && (i.constraintId ?? i.elementId) === k && i.kind !== 'missingInSupertypePop'
  if ((m = k.match(/^([^:]+):([a-z]+)$/)) && entry.kind?.startsWith('Ring')) return (i) => i.kind === 'ringViolation' && i.constraintId === m[1] && i.ringType === m[2]
  return null
}
// Whether a violation that starts as I0 (on the other side) is gone from the
// way back of a chased population P: no violation names the labelled nulls
// the first one names, and none of those was merged away. With no labelled
// null to follow, no violation at all.
const NULL_RE = /⊥\d+/g
function violationGone(A, I0, backOf, match) {
  const first = violations(A, backOf(I0), match)
  const nulls = new Set(first.flatMap(i => String(i.message ?? '').match(NULL_RE) ?? []))
  return (P) => {
    const now = violations(A, backOf(P), match)
    if (!nulls.size) return !now.length
    const text = JSON.stringify(P)
    for (const n of nulls) if (!new RegExp(`${n}(?!\\d)`).test(text)) return false
    return !now.some(i => (String(i.message ?? '').match(NULL_RE) ?? []).some(n => nulls.has(n)))
  }
}

// (Over the population closed under subtyping: a run builds only the types
// its rules name, and a constraint may range over a supertype, Resource.)
const violations = (w, pops, match) => {
  if (w.ctx.subtypes.length) pops = applySubst(w, pops, new Subst())
  return match.evaluate ? match.evaluate(w, pops) : issuesOf(w, pops, match.constraintId ?? null).filter(match)
}

// ── The chase ────────────────────────────────────────────────────────────────

// A role sequence of a set-comparison constraint as something to project:
// { kind: 'one', factId, roles } (roles of one fact type), or { kind: 'join',
// joinType, parts: [{ factId, valueRi, entityRi }] } (one role of each of some
// binary fact types, joined on the instance at their other roles). Null when
// it is neither.
function seqShape(seq, w) {
  const ms = seq ?? []
  if (!ms.length || ms.some(m => m?.kind !== 'role')) return null
  const fids = new Set(ms.map(m => m.factId))
  const binary = ms.every(m => w.ctx.factById.get(m.factId)?.roles.length === 2)
  if (fids.size === ms.length && binary) {
    const parts = ms.map(m => ({ factId: m.factId, valueRi: m.roleIndex, entityRi: 1 - m.roleIndex }))
    const joins = new Set(parts.map(p => playerOf(w, p.factId, p.entityRi)))
    if (joins.size === 1) return { kind: 'join', joinType: [...joins][0], parts }
  }
  if (fids.size === 1 && w.ctx.factById.has(ms[0].factId)) return { kind: 'one', factId: ms[0].factId, roles: ms.map(m => m.roleIndex) }
  return null
}

// The tuples a sequence projects to.
function project(shape, ev) {
  if (shape.kind === 'one') return (ev.factTuples(shape.factId).tuples ?? []).map(t => shape.roles.map(r => t[r]))
  const index = shape.parts.map(p => {
    const ix = new Map()
    for (const t of ev.factTuples(p.factId).tuples ?? []) {
      const k = keyOf(t[p.entityRi])
      if (!ix.has(k)) ix.set(k, [])
      ix.get(k).push(t[p.valueRi])
    }
    return ix
  })
  const out = []
  for (const e of ev.population(shape.joinType).instances ?? []) {
    let acc = [[]]
    // (At most 20 combinations per entity: a chased population may give an
    // entity many values per part, and their product would not end.)
    for (const ix of index) acc = acc.flatMap(xs => (ix.get(keyOf(e)) ?? []).map(v => [...xs, v])).slice(0, 20)
    out.push(...acc.map(vals => Object.assign(vals, { entity: e })))
  }
  return out
}

// Adds what makes the sequence project to vals.
function addProjection(w, pops, shape, vals, fresh) {
  if (shape.kind === 'one') {
    const f = w.ctx.factById.get(shape.factId)
    addTuple(w, pops, f.id, f.roles.map((r, j) => {
      const k = shape.roles.indexOf(j)
      return k >= 0 ? vals[k] : freshCell(w, pops, r.objectTypeId, fresh)
    }))
    return
  }
  // A new instance of the joined type; its identifier from vals where they
  // give it (a foreign key to a key), else labelled nulls.
  const J = shape.joinType
  const sch = schemeOf(J, w.els)
  const given = (factId, ri) => shape.parts.findIndex(p => p.factId === factId && p.valueRi === ri)
  let cell
  if (sch?.kind === 'refMode') {
    const k = given(sch.rm.factId, sch.rm.vtRoleIndex)
    cell = k >= 0 ? vals[k] : null
  } else if (sch?.kind === 'composite') {
    cell = sch.parts.map(p => {
      const k = given(p.factId, p.roleIndex)
      return k >= 0 ? vals[k] : freshCell(w, pops, playerOf(w, p.factId, p.roleIndex), fresh)
    })
  }
  if (cell == null) cell = freshCell(w, pops, J, fresh)
  else addInst(w, pops, J, cell)
  shape.parts.forEach((p, k) => {
    if (isIdentifying(w, p.factId)) return
    const t = [null, null]
    t[p.entityRi] = cell
    t[p.valueRi] = vals[k]
    addTuple(w, pops, p.factId, t)
  })
}

// The uniqueness constraints the chase applies: internal ones per fact type,
// and external ones over a 'join' or 'one' sequence. Preferred identifiers
// hold by how instances are identified.
function uniquenessOf(w) {
  const out = []
  for (const f of w.ctx.facts) {
    if (isIdentifying(w, f.id)) continue
    for (const u of f.uniqueness ?? []) {
      if (!u.roles?.length || u.roles.length >= f.roles.length || isDeonticUniqueness(f, u.roles)) continue
      out.push({ key: `${f.id}:uc:${u.roles.join(',')}`, shape: { kind: 'one', factId: f.id, roles: u.roles } })
    }
  }
  for (const c of w.ctx.constraints) {
    if (c.constraintType !== 'uniqueness' || c.isPreferredIdentifier || c.deontic) continue
    const shape = seqShape(c.sequences?.[0], w)
    if (shape) out.push({ key: c.id, shape })
  }
  return out
}

// Implicit participation per entity type that is not independent: the roles
// besides its identification that its instances may play (its own and its
// supertypes' first), as { key: 'part:<typeId>', typeId, roles: [{ factId,
// roleIndex }] }. Objectified fact types count too (their instances are
// the facts; the link fact types identify them).
function participationOf(w) {
  if (w.participation) return w.participation
  const identified = identifiedRoles(w.els)
  const ups = (id) => {
    const seen = new Set([id]), todo = [id]
    while (todo.length) for (const s of w.supers.get(todo.pop()) ?? []) if (!seen.has(s)) { seen.add(s); todo.push(s) }
    return seen
  }
  const out = []
  for (const t of w.ctx.objectTypes) {
    if (t.kind !== 'entity' || isIndependentType(t, w.ctx.schema ? [w.ctx.schema] : [])) continue
    const up = ups(t.id)
    const roles = []
    for (const f of w.ctx.facts) {
      if (f.derivation === 'derived') continue
      f.roles.forEach((r, i) => { if (up.has(r.objectTypeId) && !identified.has(`${f.id}:${i}`)) roles.push({ factId: f.id, roleIndex: i, own: r.objectTypeId === t.id }) })
    }
    roles.sort((a, b) => (b.own ? 1 : 0) - (a.own ? 1 : 0))
    // Roles of subtypes also count; the chase only checks them, it adds facts
    // with the type's own or inherited roles.
    const sub = []
    for (const [s, sups] of w.supers) if (sups.includes(t.id)) for (const f of w.ctx.facts) if (f.derivation !== 'derived') f.roles.forEach((r, i) => { if (r.objectTypeId === s && !identified.has(`${f.id}:${i}`)) sub.push({ factId: f.id, roleIndex: i }) })
    out.push({ key: `part:${t.id}`, typeId: t.id, roles, also: sub })
  }
  for (const n of w.ctx.facts) {
    if (!n.objectified || n.objectifiedKind === 'value' || n.isIndependent || n.derivation === 'derived') continue
    const roles = []
    for (const f of w.ctx.facts) {
      if (f.derivation === 'derived') continue
      f.roles.forEach((r, i) => { if (r.objectTypeId === n.id && !identified.has(`${f.id}:${i}`)) roles.push({ factId: f.id, roleIndex: i, own: true }) })
    }
    out.push({ key: `part:${n.id}`, typeId: n.id, roles, also: [] })
  }
  return (w.participation = out)
}

// Constraints that ask for facts the shapes above don't cover, as rules
// ∀ȳ (L → R) with L and R positive existential (rule trees): subset and
// equality constraints whose join paths are not one fact type or a join of
// binaries, and formula constraints of that shape. { key, rule, right }.
const POSITIVE_PART = new Set(['true', 'fact', 'type', 'exists', 'and', 'vcmp'])
// (An equation with a data term, y ≈ x × 2, is no fact the chase can add: a
// labelled null never equals a term over labelled nulls, so it would add
// facts without end. Such a constraint is checked, not applied.)
const dataTerm = (t) => !!t && (t.t === 'op' || t.t === 'agg' || t.t === 'aggregate')
const positivePart = (n) => !!n && POSITIVE_PART.has(n.t) && (n.t !== 'vcmp' || (n.op === '≈' && !dataTerm(n.left) && !dataTerm(n.right)))
  && (n.t !== 'exists' || positivePart(n.body)) && (n.t !== 'and' || n.args.every(positivePart))
const hasFormulaQueries = (c) => (c.queries ?? []).some(q => q && !q.atoms && q.body)
// A disjunction with negated positive parts, (¬P1 ∧ ¬P2) ∨ … ∨ R, read as
// implications (P1 → R, P2 → R): CHECK (a IS NULL AND b IS NULL OR a IS NOT
// NULL AND b IS NOT NULL), all of a composite reference filled in or none,
// asks for the other column once one is filled in. Other parts as they are.
function asImplications(part) {
  if (part?.t !== 'or') return [part]
  const negOf = (n) => (n.t === 'not' && positivePart(n.arg) ? [n.arg]
    : n.t === 'and' && n.args.every(a => a.t === 'not' && positivePart(a.arg)) ? n.args.map(a => a.arg) : null)
  const negs = [], pos = []
  for (const a of part.args) { const n = negOf(a); if (n) negs.push(n); else pos.push(a) }
  if (!negs.length || !pos.length || !pos.every(positivePart)) return [part]
  // (∧_k ∨_j P_kj) → R: one implication per choice of j for each k.
  let lefts = [[]]
  for (const ps of negs) {
    lefts = lefts.flatMap(l => ps.map(p => [...l, p]))
    if (lefts.length > 16) return [part]
  }
  const right = pos.length === 1 ? pos[0] : { t: 'or', args: pos }
  return lefts.map(l => ({ t: 'implies', left: l.length === 1 ? l[0] : { t: 'and', args: l }, right }))
}
function tgdsOf(w) {
  if (w.tgds) return w.tgds
  const out = []
  const simple = (c) => (c.sequences ?? []).length === 2 && c.sequences.every(q => seqShape(q, w)) && !hasFormulaQueries(c)
  const close = (vars, b) => vars.reduceRight((x, v) => ({ t: 'forall', v, body: x }), b)
  for (const e of w.entries?.() ?? []) {
    const c = w.ctx.constraints.find(x => x.id === e.elementId)
    // The rule of a semi-derived element: its derived part must be there
    // (∀ȳ (φ → E)), like a subset constraint.
    const el = c ? null : w.ctx.otById.get(e.elementId) ?? w.ctx.factById.get(e.elementId)
    const derivedType = el?.derivation === 'derived' && w.ctx.otById.get(e.elementId) && /:derivation$/.test(e.key)
    if (derivedType && e.formula) { for (const r of roleRules(w, el, e.formula)) out.push({ ...r, key: e.key }); continue }
    const semi = el?.derivation === 'semiDerived' && /:derivation(:1)?$/.test(e.key)
    if (!(c || semi) || c?.deontic || !e.formula || e.formula.t === 'obligatory') continue
    const isOr = c?.constraintType === 'inclusiveOr' || c?.constraintType === 'exclusiveOr'
    if (!semi && !(isFormulaConstraint(c) || ((c.constraintType === 'subset' || c.constraintType === 'equality') && !simple(c)) || (isOr && hasFormulaQueries(c)))) continue
    let rule
    try { rule = formulaToRule(withoutIff(e.formula)) } catch { continue }

    // ∀ȳ over a conjunction, at any depth (∀x φ ∧ ∀y ψ, as carried
    // constraints may be): each conjunct with the variables over it.
    const parts = []
    const split = (n, vars) => {
      if (n?.t === 'forall') split(n.body, [...vars, n.v])
      else if (n?.t === 'and') n.args.forEach(a => split(a, vars))
      else parts.push({ vars, part: n })
    }
    split(rule, [])
    for (const { vars, part: whole } of parts) for (const part of asImplications(whole)) {
      // L → R, L → R1 ∨ … ∨ Rn, or R1 ∨ … ∨ Rn (a choice of R).
      const left = part?.t === 'implies' ? part.left : { t: 'true' }
      const right = part?.t === 'implies' ? part.right : part
      if (!positivePart(left)) continue
      if (positivePart(right)) { out.push({ key: e.key, rule: close(vars, part), right }); continue }
      if (right?.t === 'or' && right.args.every(positivePart)) out.push({ key: e.key, rule: close(vars, part), right, alts: right.args })
    }
  }
  return (w.tgds = out)
}
// The rule of a fully derived subtype D, ∀x (D(x) ↔ φ(x)), for the roles D
// plays: D's population is what its rule gives (the evaluator computes it),
// so each player of such a role meets φ: ∀x (∃ȳ F(…x…) → φ(x)).
// A copy of n with the variable `from` replaced by `to`, keeping shared
// objects (variables) shared.
function substVar(n, from, to, seen = new Map()) {
  if (n === from) return to
  if (!n || typeof n !== 'object') return n
  if (seen.has(n)) return seen.get(n)
  const out = Array.isArray(n) ? [] : {}
  seen.set(n, out)
  for (const [k, x] of Object.entries(n)) out[k] = substVar(x, from, to, seen)
  return out
}
function roleRules(w, el, formula) {
  const f0 = formula.t === 'forall' && formula.vars?.length === 1 ? formula : null
  const v = f0?.vars[0]
  const body = f0?.body
  // A derived entity type through its reference mode, ∀v (∃e ref(e, v) ↔
  // φ(v)): a player e of one of its roles has a reference value v with φ(v).
  const refOf = body?.t === 'iff' && body.left?.t === 'exists' && body.left.vars?.length === 1 && body.left.vars[0].typeId === el.id
    && body.left.body?.t === 'fact' && body.left.body.args?.length === 2 ? body.left.body : null
  if (!v || body?.t !== 'iff' || !positivePart(body.right)) return []
  if (!refOf && (body.left?.t !== 'type' || body.left.typeId !== el.id || body.left.arg !== v)) return []
  const out = []
  for (const f of w.ctx.facts) f.roles.forEach((r, i) => {
    if (r.objectTypeId !== el.id || (refOf && f.id === refOf.factId)) return
    const e = refOf ? refOf.args.find(a => a.typeId === el.id) : v
    const args = f.roles.map((x, j) => (j === i ? e : { typeId: x.objectTypeId }))
    const others = args.filter((_, j) => j !== i)
    const atom = { t: 'fact', factId: f.id, args }
    const left = others.length ? { t: 'exists', vars: others, body: atom } : atom
    // The reference fact of a derived type has no tuples while its
    // population is empty, and a cell of a reference mode type is its
    // reference value, so the player itself stands for v in φ.
    const right = refOf ? substVar(body.right, v, e) : body.right
    let rule
    try { rule = formulaToRule({ t: 'forall', vars: [refOf ? e : v], body: { t: 'implies', left, right } }) } catch { return }
    const vars = []
    let n = rule
    while (n?.t === 'forall') { vars.push(n.v); n = n.body }
    if (n?.t !== 'implies' || !positivePart(n.left) || !positivePart(n.right)) return
    out.push({ key: `${el.id}:plays:${f.id}:${i}`, rule, right: n.right })
  })
  return out
}

// An identifying fact: its value is the identified instance's identifier
// (or part of it). False when they can't be made equal.
function unifyIdentifying(w, factId, cells, S) {
  if (!isIdentifying(w, factId)) return true
  const fact = w.ctx.factById.get(factId)
  let ok = true
  fact.roles.forEach((r, i) => {
    const sch = schemeOf(r.objectTypeId, w.els)
    if (sch?.kind === 'refMode' && sch.rm.factId === fact.id && 1 - sch.rm.vtRoleIndex === i) {
      if (!S.unify(cells[i], cells[sch.rm.vtRoleIndex])) ok = false
    } else if (sch?.kind === 'composite' && Array.isArray(cells[i])) {
      sch.parts.forEach((p, k) => { if (p.factId === fact.id && p.entityRoleIndex === i && !S.unify(cells[i][k], cells[p.roleIndex])) ok = false })
    }
  })
  return ok
}
// R built for one binding of its free variables (env: var id → cell): its ∃
// variables fresh, its atoms added, its ≈ merged.
function buildRight(w, pops, R, env0, fresh) {
  const env = new Map(env0), S = new Subst()
  const term = (t) => (t?.t === 'var' ? env.get(t.id) : t?.t === 'const' ? String(t.text ?? '').trim().replace(/^'(.*)'$/s, '$1') : undefined)
  const go = (n) => {
    switch (n?.t) {
      case 'exists': env.set(n.v.id, freshCell(w, pops, n.v.typeId, fresh)); go(n.body); return
      case 'and': n.args.forEach(go); return
      case 'fact': {
        const il = /^(.*)_il_(\d+)$/.exec(n.factId)
        if (il) { const x = env.get(n.args[0]); if (Array.isArray(x)) S.unify(x[+il[2]], env.get(n.args[1])); return }
        const cells = n.args.map(a => env.get(a))
        unifyIdentifying(w, n.factId, cells, S)
        addTuple(w, pops, n.factId, cells)
        return
      }
      case 'type': addInst(w, pops, n.typeId, env.get(n.arg)); return
      case 'vcmp': { const l = term(n.left), r = term(n.right); if (l !== undefined && r !== undefined) S.unify(l, r); return }
      default: return
    }
  }
  go(R)
  return S.changed ? applySubst(w, pops, S) : pops
}

// For each fully derived entity type with a positive rule, ∀x (D(x) ↔ φ(x))
// or ∀v (∃e ref(e, v) ↔ φ(v)): the rule's body over the variable `v`, which
// is the instance's cell (a cell of a reference mode type is its value).
function derivedBodies(w) {
  if (w.derivedBodies) return w.derivedBodies
  const out = new Map()
  for (const e of w.entries?.() ?? []) {
    if (!/:derivation$/.test(e.key) || !e.formula) continue
    const el = w.ctx.otById.get(e.elementId)
    if (el?.derivation !== 'derived') continue
    const f = e.formula
    if (f.t !== 'forall' || !f.vars?.length || f.body?.t !== 'iff' || !positivePart(f.body.right)) continue
    const vs = f.vars, left = f.body.left
    // ∀x (D(x) ↔ φ), ∀v (∃e ref(e, v) ↔ φ), or ∀v̄ (∃e ∧ part_i(e, v_i) ↔ φ)
    // for a composite identifier (a cell is the list of its parts' cells).
    const facts = left?.t === 'exists' ? (left.body?.t === 'and' ? left.body.args : [left.body]) : []
    const kind = schemeOf(el.id, w.els)?.kind
    const ok = (vs.length === 1 && left?.t === 'type' && left.typeId === el.id && left.arg === vs[0])
      || (left?.t === 'exists' && left.vars?.length === 1 && left.vars[0].typeId === el.id && facts.length === vs.length
        && facts.every((a, i) => a?.t === 'fact' && a.args?.includes(vs[i]))
        && (vs.length === 1 ? kind === 'refMode' : kind === 'composite'))
    if (!ok) continue
    let rule
    try { rule = formulaToRule({ t: 'forall', vars: vs, body: f.body.right }) } catch { continue }
    const ids = []
    while (rule?.t === 'forall' && ids.length < vs.length) { ids.push(rule.v.id); rule = rule.body }
    if (ids.length !== vs.length || !positivePart(rule)) continue
    out.set(el.id, { vars: ids, body: rule })
  }
  return (w.derivedBodies = out)
}

// Closes a population under the side's constraints: { pops, fired: Set(key),
// failed: key | null, exceeded, branching }. Constraints in `disabled` are
// left out.
// A disjunction (inclusive-or, exclusive-or, implicit participation with
// several roles) is a choice: `choices` picks the alternative at each choice
// point in the order the chase meets them (0 when not given), and the result
// lists the number of alternatives of each point met (`points`), so that
// chaseBranches can go through them all.
// `until(pops)`, when given, stops the chase after a round in which it holds
// ({ stopped: true }).
function chase(w, start, fresh, { disabled = new Set(), tgds = true, maxRounds = 20, maxSize = 250, choices = [], until = null, noChoices = false } = {}) {
  // Closed first: instances of a subtype are instances of its supertypes (a
  // run builds only the types its rules name).
  let pops = applySubst(w, start, new Subst())
  const fired = new Set()
  let branching = false
  const points = []
  const choose = (n) => { const k = points.length; points.push(n); return Math.min(choices[k] ?? 0, n - 1) }
  const subOf = new Map(w.ctx.subtypes.map(st => [st.id, st.subId]))
  const ucs = uniquenessOf(w).filter(u => !disabled.has(u.key))
  const sets = w.ctx.constraints.filter(c => !c.deontic && !disabled.has(c.id) && (c.constraintType === 'subset' || c.constraintType === 'equality') && c.sequences?.length === 2)
    .map(c => ({ c, a: seqShape(c.sequences[0], w), b: seqShape(c.sequences[1], w) })).filter(x => x.a && x.b)
  const ors = w.ctx.constraints.filter(c => !c.deontic && !disabled.has(c.id) && (c.constraintType === 'inclusiveOr' || c.constraintType === 'exclusiveOr') && c.targetObjectTypeId && !hasFormulaQueries(c))
  for (let round = 0; round < maxRounds; round++) {
    // Uniqueness: merge, until nothing changes.
    for (let k = 0; k < 20; k++) {
      const S = new Subst()
      const ev = evaluatorOf(w, pops)
      for (const u of ucs) {
        const merged = S.p.size
        const groups = new Map()
        if (u.shape.kind === 'one') {
          for (const t of ev.factTuples(u.shape.factId).tuples ?? []) {
            const tt = t.map(c => S.apply(c))
            const g = JSON.stringify(u.shape.roles.map(r => keyOf(tt[r])))
            if (!groups.has(g)) { groups.set(g, tt); continue }
            const first = groups.get(g)
            for (let i = 0; i < tt.length; i++) {
              if (u.shape.roles.includes(i)) continue
              if (!S.unify(first[i], tt[i])) return { pops, fired: fired.add(u.key), failed: u.key, points }
            }
          }
        } else {
          for (const vals of project(u.shape, ev)) {
            const g = JSON.stringify(vals.map(v => keyOf(S.apply(v))))
            if (!groups.has(g)) { groups.set(g, vals.entity); continue }
            if (!S.unify(S.apply(groups.get(g)), S.apply(vals.entity))) return { pops, fired: fired.add(u.key), failed: u.key, points }
          }
        }
        if (S.p.size > merged) fired.add(u.key)
      }
      if (!S.changed) break
      pops = applySubst(w, pops, S)
    }
    if (!tgds) return { pops, fired, failed: null, branching, points }
    // Mandatory roles, subset and equality constraints: add what they ask for.
    // (Over copies of the instances: adding a fact may add instances, to the
    // very lists the evaluator gives.)
    const ev = evaluatorOf(w, pops)
    let added = false
    for (const f of w.ctx.facts) {
      if (isIdentifying(w, f.id)) continue
      f.roles.forEach((r, i) => {
        const key = `${f.id}:mand:${i}`
        if (!r.mandatory || isDeonticMandatory(r) || disabled.has(key)) return
        const played = new Set((ev.factTuples(f.id).tuples ?? []).map(t => keyOf(t[i])))
        for (const e of [...(ev.population(r.objectTypeId).instances ?? [])]) {
          if (played.has(keyOf(e))) continue
          addTuple(w, pops, f.id, f.roles.map((q, j) => (j === i ? e : freshCell(w, pops, q.objectTypeId, fresh))))
          fired.add(key)
          added = true
        }
      })
    }
    for (const c of ors) {
      // A disjunction over roles or subtypes: each instance that plays none
      // gets one of them (a choice point).
      const seqs = (c.sequences ?? []).map(s => s?.[0]).filter(m => (m?.kind === 'role' && w.ctx.factById.get(m.factId)) || (m?.kind === 'subtype' && subOf.get(m.subtypeId)))
      if (!seqs.length || (noChoices && seqs.length > 1)) continue
      const played = new Set()
      for (const m of seqs) {
        if (m.kind === 'role') for (const t of pops.factPopulations[m.factId] ?? []) played.add(keyOf(t[m.roleIndex]))
        else for (const e of pops.populations[subOf.get(m.subtypeId)] ?? []) played.add(keyOf(e))
      }
      for (const m of seqs) if (m.kind === 'role') for (const t of ev.factTuples(m.factId).tuples ?? []) played.add(keyOf(t[m.roleIndex]))
      for (const e of [...(ev.population(c.targetObjectTypeId).instances ?? []), ...(pops.populations[c.targetObjectTypeId] ?? [])]) {
        if (played.has(keyOf(e))) continue
        const m = seqs[seqs.length > 1 ? choose(seqs.length) : 0]
        if (m.kind === 'subtype') addInst(w, pops, subOf.get(m.subtypeId), e)
        else {
          const f = w.ctx.factById.get(m.factId)
          addTuple(w, pops, f.id, f.roles.map((q, j) => (j === m.roleIndex ? e : freshCell(w, pops, q.objectTypeId, fresh))))
        }
        played.add(keyOf(e))
        fired.add(c.id)
        added = true
        if (seqs.length > 1) branching = true
      }
    }
    for (const p of participationOf(w)) {
      // Implicit participation: an instance of a type that is not independent
      // plays some role besides its identification. With several roles it
      // can play this is a disjunction, as for inclusive-or; with none, it
      // can have no instances.
      if (disabled.has(p.key) || (noChoices && p.roles.length > 1)) continue
      const played = new Set()
      // From the facts as they are now (mandatory roles may just have added some).
      // (The evaluator gives the tuples of identifying facts too.)
      for (const m of [...p.roles, ...p.also]) for (const t of [...(pops.factPopulations[m.factId] ?? []), ...(ev.factTuples(m.factId).tuples ?? [])]) played.add(keyOf(t[m.roleIndex]))
      for (const e of [...(ev.population(p.typeId).instances ?? [])]) {
        if (played.has(keyOf(e))) continue
        if (!p.roles.length && !p.also.length) return { pops, fired: fired.add(p.key), failed: p.key, points }
        if (!p.roles.length) { branching = true; continue }
        const m = p.roles[p.roles.length > 1 ? choose(p.roles.length) : 0], f = w.ctx.factById.get(m.factId)
        // A role in another type's composite identifier: a new instance of
        // that type, identified with e.
        const T = f.roles.length === 2 ? f.roles[1 - m.roleIndex].objectTypeId : null
        const sch = T && isIdentifying(w, f.id) ? schemeOf(T, w.els) : null
        if (sch?.kind === 'composite' && sch.parts.some(q => q.factId === f.id && q.roleIndex === m.roleIndex)) {
          addInst(w, pops, T, sch.parts.map(q => (q.factId === f.id && q.roleIndex === m.roleIndex ? e : freshCell(w, pops, playerOf(w, q.factId, q.roleIndex), fresh))))
        } else addTuple(w, pops, f.id, f.roles.map((q, j) => (j === m.roleIndex ? e : freshCell(w, pops, q.objectTypeId, fresh))))
        played.add(keyOf(e))
        fired.add(p.key)
        added = true
        if (p.roles.length > 1) branching = true
      }
    }
    for (const { c, a, b } of sets) {
      for (const [x, y] of c.constraintType === 'equality' ? [[a, b], [b, a]] : [[a, b]]) {
        const have = new Set(project(y, ev).map(vals => JSON.stringify(vals.map(keyOf))))
        for (const vals of project(x, ev)) {
          if (vals.some(v => v == null) || have.has(JSON.stringify(vals.map(keyOf)))) continue
          addProjection(w, pops, y, vals, fresh)
          have.add(JSON.stringify(vals.map(keyOf)))
          fired.add(c.id)
          added = true
        }
      }
    }
    // Instances of a fully derived type the chase added (a foreign key into
    // a view, say) are there only when the type's rule gives them: its body
    // is added for each.
    if (tgds) for (const [typeId, d] of derivedBodies(w)) {
      if (disabled.has(`${typeId}:derivation`)) continue
      const have = new Set((evaluatorOf(w, pops).population(typeId).instances ?? []).map(keyOf))
      for (const c of pops.populations[typeId] ?? []) {
        if (have.has(keyOf(c))) continue
        pops = buildRight(w, pops, d.body, new Map(d.vars.length === 1 ? [[d.vars[0], c]] : d.vars.map((v, i) => [v, c?.[i]])), fresh)
        fired.add(`${typeId}:derivation`)
        added = true
      }
    }
    // TGDs that ask for one thing first, then disjunctions, fewest
    // alternatives first, each against what the others added: a disjunction
    // another one's choice already meets is no choice point (an RDF schema
    // says Person ⊑ ∃email ⊔ ∃phone and that each Person has some property).
    let evNow = ev, stale = false
    const ordered = tgdsOf(w).map((t, i) => [t, i]).sort(([a, i], [b, j]) => ((a.alts?.length ?? 0) - (b.alts?.length ?? 0)) || i - j).map(([t]) => t)
    for (const t of ordered) {
      if (disabled.has(t.key) || (noChoices && t.alts?.length > 1)) continue
      if (stale) { evNow = evaluatorOf(w, pops); stale = false }
      const r = evNow.closedFormula(t.rule, undefined, 20)
      if (r.error || r.holds) continue
      for (const ce of r.counterexamples) {
        if (!t.alts) { pops = buildRight(w, pops, t.right, ce, fresh); stale = true; continue }
        pops = buildRight(w, pops, t.alts[t.alts.length > 1 ? choose(t.alts.length) : 0], ce, fresh)
        if (t.alts.length > 1) branching = true
      }
      fired.add(t.key)
      added = true
      stale = true
    }
    if (added && until?.(pops)) return { pops, fired, failed: null, branching, points, stopped: true }
    if (sizeOf(pops) > maxSize) return { pops, fired, exceeded: true, points }
    if (!added) return { pops, fired, failed: null, branching, points }
  }
  return { pops, fired, exceeded: true, points }
}

// Every way the chase can go at its choice points (at most `max` runs):
// [result of chase]. With no disjunction met, one run.
function chaseBranches(w, start, fresh, opts = {}, max = 64) {
  const out = []
  const todo = [[]]
  while (todo.length && out.length < max) {
    const prefix = todo.pop()
    const r = chase(w, start, fresh, { ...opts, choices: prefix })
    out.push(r)
    // The alternatives at the points this run met past its prefix.
    const met = r.points ?? []
    for (let j = met.length - 1; j >= prefix.length; j--) {
      const taken = met.slice(0, j).map((_, i) => (i < prefix.length ? prefix[i] : 0))
      for (let a = 1; a < met[j]; a++) todo.push([...taken, a])
    }
  }
  return Object.assign(out, { complete: !todo.length })
}

// ── Accounting ───────────────────────────────────────────────────────────────

// Entries of the Constraints tab that are not constraints to account for.
const skipEntry = (e) => !e.formula || e.possible || /deriv|implied link/i.test(e.kind ?? '')

// The constraints of a side, as the Constraints tab lists them for the whole schema.
export function entriesOf(state, schemaId) {
  const inSchema = (x) => x.schemaId === schemaId
  const scoped = {
    ...state,
    objectTypes: (state.objectTypes ?? []).filter(inSchema), facts: (state.facts ?? []).filter(inSchema),
    subtypes: (state.subtypes ?? []).filter(inSchema), constraints: (state.constraints ?? []).filter(inSchema),
    selectedId: null, multiSelectedIds: [], selectedMandatoryDot: null, selectedUniqueness: null,
    selectedInternalFrequency: null, selectedValueRange: null, selectedCardinalityRange: null,
  }
  const { entries, implicit, ctx } = formalise(scoped, { wholeSchema: true })
  // Implicit participation of entity types and objectified fact types that
  // are not independent (value types are left out: no rule carries a lone
  // value).
  const nested = new Set(scoped.facts.filter(f => f.objectified && f.objectifiedKind !== 'value').map(f => f.id))
  const participation = (implicit?.participation ?? []).filter(e => e.formula && (ctx.otById?.get(e.elementId)?.kind === 'entity' || nested.has(e.elementId)))
  // A subtype's own identifier read as an ordinary key (inheritedIdentifiers.js):
  // that each instance has one holds by how its instances are identified.
  const ownIds = new Set(scoped.facts.flatMap(f => (f.ownIdentifierRoles ?? []).map(ri => `${f.id}:mand:${ri}`)))
  // A role of a fully derived subtype D is played only by members of D, the
  // instances its rule gives: ∀x ∀ȳ (F(…x…) → D(x)), x of D's supertype. A
  // mapping may well give such a role a player its rule does not (Guess
  // ORM2 moves a column filled only for one value of a type column to that
  // value's subtype, while the table allows it for any). Roles of fully
  // derived fact types are left out (their rules give their players).
  const derivedSubs = scoped.objectTypes.filter(o => o.derivation === 'derived' && o.kind === 'entity' && scoped.subtypes.some(l => l.subId === o.id)).map(o => o.id)
  const member = derivedSubs.length
    ? membershipEntries(scoped, schemaId, new Set([...derivedSubs, ...scoped.facts.filter(f => f.derivation === 'derived').map(f => f.id)]), ctx)
    : []
  return Object.assign([...entries, ...participation, ...member].filter(e => !ownIds.has(e.key)), { ctx })
}

// A constraint of a relational schema in table terms, or null.
export function relationalLabel(w, key) {
  const rm = w.relational
  if (!rm) return null
  const o = w.view ? rmObjectOfKey(w.view(), w.ctx.facts, key) : null
  if (o) return o.label
  const colName = (c) => `${c.table.name}.${c.name}`
  let m
  if ((m = key.match(/^([^:]+):mand:(\d+)$/))) {
    const c = rm.columnByFact.get(m[1])
    if (c && +m[2] === c.t) return `${colName(c)} NOT NULL`
  }
  if ((m = key.match(/^([^:]+):uc:([\d,]+)$/))) {
    const c = rm.columnByFact.get(m[1])
    if (c && m[2] === String(c.t)) return `${colName(c)} has one value per row`
    if (c && m[2] === String(c.v)) return c.pk ? `PRIMARY KEY ${c.table.name}(${c.name})` : `UNIQUE ${c.table.name}(${c.name})`
  }
  if (!key.includes(':')) {
    const fk = rm.fks.find(f => f.constraintId === key)
    if (fk) return `FOREIGN KEY ${fk.fromTable.name}(${fk.from.map(c => c.name).join(', ')}) → ${fk.toTable.name}(${fk.to.map(c => c.name).join(', ')})`
    for (const t of rm.tables) {
      const c = w.ctx.constraints.find(x => x.id === key)
      if (c?.constraintType !== 'uniqueness') break
      const cols = (c.sequences?.[0] ?? []).map(mm => rm.columnByFact.get(mm.factId)).filter(Boolean)
      if (cols.length && cols[0].table === t) return `${c.isPreferredIdentifier ? 'PRIMARY KEY' : 'UNIQUE'} ${t.name}(${cols.map(x => x.name).join(', ')})`
    }
  }
  return null
}

// A population as lines of text: table rows for a relational schema, facts
// otherwise.
function describe(w, pops) {
  const lines = []
  const show = (c) => (c == null ? 'NULL' : Array.isArray(c) ? `(${c.map(show).join(', ')})` : String(c))
  if (w.relational) {
    for (const t of w.relational.tables) {
      for (const row of pops.populations[t.id] ?? []) {
        const vals = t.columns.map(col => {
          let v
          if (isIdentifying(w, col.fact.id)) {
            const sch = schemeOf(t.id, w.els)
            if (sch?.kind === 'refMode') v = row
            else if (sch?.kind === 'composite') { const k = sch.parts.findIndex(p => p.factId === col.fact.id); v = k >= 0 ? row[k] : undefined }
          } else {
            const vs = (pops.factPopulations[col.fact.id] ?? []).filter(tu => keyOf(tu[col.t]) === keyOf(row)).map(tu => tu[col.v])
            v = vs.length > 1 ? `{${vs.map(show).join(', ')}}` : vs[0]
          }
          return `${col.name} ${show(v ?? null)}`
        })
        lines.push(`${t.name}(${vals.join(', ')})`)
      }
    }
    return lines
  }
  const shown = new Set()
  for (const f of w.ctx.facts) {
    for (const t of pops.factPopulations[f.id] ?? []) {
      lines.push(readingLabel(f, (i) => `${w.ctx.otById.get(f.roles[i].objectTypeId)?.name ?? '?'} ${show(t[i])}`))
      t.forEach((c, i) => shown.add(`${f.roles[i].objectTypeId}|${keyOf(c)}`))
    }
  }
  for (const o of w.ctx.objectTypes) {
    if (o.kind !== 'entity') continue
    const alone = (pops.populations[o.id] ?? []).filter(c => !shown.has(`${o.id}|${keyOf(c)}`)
      && !(w.supers.get(o.id) ?? []).length && ![...w.supers].some(([sub, sups]) => sups.includes(o.id) && (pops.populations[sub] ?? []).some(x => keyOf(x) === keyOf(c))))
    for (const c of alone) lines.push(`${o.name} ${show(c)}`)
  }
  return lines
}

// Renames labelled nulls ⊥17 → ⊥₁ in order of appearance.
function renumber(texts) {
  const map = new Map()
  const SUB = '₀₁₂₃₄₅₆₇₈₉'
  const sub = (n) => String(n).split('').map(d => SUB[+d]).join('')
  return texts.map(t => t.replace(/⊥\d+/g, (x) => {
    if (!map.has(x)) map.set(x, `⊥${sub(map.size + 1)}`)
    return map.get(x)
  }))
}

// The constants the rules' patterns on the "from" side compare values with,
// by value type: { vtId → [text] }.
function constantsOf(prep) {
  const out = new Map()
  for (const r of prep.rules) {
    if (r.skipped) continue
    const types = new Map()
    const walk = (vars, atoms) => {
      for (const v of vars ?? []) types.set(v.id, v.typeId)
      for (const a of atoms ?? []) {
        if (a.t === 'opt' || a.t === 'not') walk(a.vars, a.atoms)
        if (a.t === 'const' && a.v) {
          const vt = types.get(a.v), text = String(a.text ?? '').trim().replace(/^'(.*)'$/s, '$1')
          if (!vt) continue
          if (!out.has(vt)) out.set(vt, new Set())
          out.get(vt).add(text)
        }
      }
    }
    walk(r.fromSide.vars, r.fromSide.atoms)
  }
  return out
}

// Versions of a population with some labelled nulls replaced by constants
// the rules look for (a discriminator column, say), so that a rule carries it.
function withConstants(w, pops, fresh, constants, cap = 12) {
  const nulls = new Set()
  const scan = (c) => { if (Array.isArray(c)) c.forEach(scan); else if (isFresh(c) && constants.has(fresh.types.get(c))) nulls.add(c) }
  for (const cells of Object.values(pops.populations)) cells.forEach(scan)
  for (const ts of Object.values(pops.factPopulations)) ts.forEach(t => t.forEach(scan))
  let combos = [[]]
  for (const x of nulls) combos = combos.flatMap(cs => [null, ...constants.get(fresh.types.get(x))].map(c => [...cs, [x, c]])).slice(0, cap * 4)
  const out = []
  for (const cs of combos) {
    if (cs.every(([, c]) => c === null)) continue
    const S = new Subst()
    if (cs.every(([x, c]) => c === null || S.union(x, c))) out.push(applySubst(w, pops, S))
    if (out.length >= cap) break
  }
  return out
}

// Completes a population by the rules: each fact that a rule's pattern on
// this side names gets the rest of that pattern around it (with labelled
// nulls for what is unknown), as everything the mapping builds on this side
// is made of whole patterns. The rule with the smallest pattern is taken.
function complete(w, V, prep, fresh) {
  const pops = clonePops(V)
  const ev = evaluatorOf(w, V)
  const S = new Subst()
  const used = new Set(), impossible = []
  for (const f of w.ctx.facts) {
    const tuples = ev.factTuples(f.id).tuples ?? []
    if (!tuples.length) continue
    // The patterns (with an optional part if the fact is in one) that name f.
    const cands = []
    for (const r of prep.rules) {
      if (r.skipped) continue
      const top = { vars: r.fromSide.vars ?? [], atoms: (r.fromSide.atoms ?? []).filter(a => a.t !== 'opt' && a.t !== 'not') }
      const at = (atoms) => atoms.find(a => a.t === 'fact' && a.factId === f.id)
      if (at(top.atoms)) { cands.push({ r, side: top, seed: at(top.atoms) }); continue }
      for (const o of (r.fromSide.atoms ?? []).filter(a => a.t === 'opt')) {
        const inner = (o.atoms ?? []).filter(a => a.t !== 'opt' && a.t !== 'not')
        if (at(inner)) { cands.push({ r, side: { vars: [...top.vars, ...(o.vars ?? [])], atoms: [...top.atoms, ...inner] }, seed: at(inner) }); break }
      }
    }
    if (!cands.length) continue
    cands.sort((a, b) => a.side.atoms.length - b.side.atoms.length)
    for (const t of tuples) {
      // A labelled null may become a constant the pattern asks for.
      const c = cands.find(({ side, seed }) => {
        const S2 = new Subst()
        S2.p = new Map(S.p)
        if (!instantiate(w, pops, side, seed, t, fresh, S2)) return false
        S.p = S2.p
        return true
      })
      if (!c) { impossible.push(...cands.map(x => x.r.name)); continue }
      used.add(c.r.name)
    }
  }
  return { pops: S.p.size ? applySubst(w, pops, S) : pops, rules: [...used], impossible: [...new Set(impossible)] }
}

// Adds a match of a pattern (its top level) in which the seed atom is the
// tuple t; false (and nothing added) when the pattern can't have t there, as
// it asks for another constant.
function instantiate(w, pops, side, seed, t, fresh, S) {
  const vars = new Map((side.vars ?? []).map(v => [v.id, v]))
  const atoms = side.atoms
  const env = new Map(), y = new Map()
  let clash = false
  for (const [i, id] of seed.args.entries()) {
    if (id == null) continue
    if (env.has(id) && keyOf(env.get(id)) !== keyOf(t[i])) return false
    env.set(id, t[i])
  }
  const propagate = () => {
    for (let changed = true; changed && !clash;) {
      changed = false
      const set = (id, c) => {
        if (id == null || c == null) return
        if (!env.has(id)) { env.set(id, c); changed = true } else if (keyOf(S.apply(env.get(id))) !== keyOf(S.apply(c)) && !S.unify(S.apply(env.get(id)), S.apply(c))) clash = true
      }
      for (const a of atoms) {
        if (a.t === 'const') set(a.v, String(a.text ?? '').trim().replace(/^'(.*)'$/s, '$1'))
        else if (a.t === 'bind') {
          if (env.has(a.v) && !y.has(a.y)) { y.set(a.y, env.get(a.v)); changed = true } else if (y.has(a.y)) set(a.v, y.get(a.y))
        } else if (a.t === 'fact' && isIdentifying(w, a.factId)) {
          const f = w.ctx.factById.get(a.factId)
          f?.roles.forEach((r, i) => {
            const e = a.args[i]
            const sch = schemeOf(r.objectTypeId, w.els)
            if (sch?.kind === 'refMode' && sch.rm.factId === f.id && 1 - sch.rm.vtRoleIndex === i) {
              const v = a.args[sch.rm.vtRoleIndex]
              if (env.has(e)) set(v, env.get(e)); else if (env.has(v)) set(e, env.get(v))
            } else if (sch?.kind === 'composite' && sch.parts.some(p => p.factId === f.id && p.entityRoleIndex === i)) {
              if (env.has(e) && Array.isArray(env.get(e))) {
                sch.parts.forEach((p, k) => { if (p.factId === f.id && p.entityRoleIndex === i) set(a.args[p.roleIndex], env.get(e)[k]) })
              } else if (!env.has(e)) {
                const parts = sch.parts.map(p => {
                  const at = atoms.find(x => x.t === 'fact' && x.factId === p.factId && x.args[p.entityRoleIndex] === e)
                  return at && env.has(at.args[p.roleIndex]) ? env.get(at.args[p.roleIndex]) : undefined
                })
                if (parts.every(x => x !== undefined)) set(e, parts)
              }
            }
          })
        }
      }
    }
  }
  propagate()
  if (clash) return false
  // What nothing gives is a labelled null; instances first, as their
  // identifiers then give values.
  for (;;) {
    const open = [...vars.values()].filter(v => !env.has(v.id))
    if (!open.length) break
    const v = open.find(x => w.ctx.otById.get(x.typeId)?.kind === 'entity') ?? open[0]
    env.set(v.id, freshCell(w, pops, v.typeId, fresh))
    propagate()
    if (clash) return false
  }
  for (const v of vars.values()) addInst(w, pops, v.typeId, env.get(v.id))
  for (const a of atoms) {
    if (a.t === 'type' && env.has(a.arg)) addInst(w, pops, a.typeId, env.get(a.arg))
    if (a.t === 'fact' && a.args.every(id => id != null && env.has(id))) addTuple(w, pops, a.factId, a.args.map(id => env.get(id)))
  }
  return true
}

// A population of a side's schema in which each pattern (one side of a rule)
// holds, with labelled nulls for its values, closed under the schema's
// constraints: what any population with those matches must contain. Used by
// Fold (fold.js) to test whether a mapping still carries them. { pops } or
// { error }.
// The labelled nulls a population holds (a Set of ⊥n).
export function labelledNullsOf(pops) {
  return new Set(JSON.stringify(pops).match(/⊥\d+/g) ?? [])
}

// Only the instances and tuples of `part` whose labelled nulls are all in
// `nulls`: what a chase that was cut short started from, without the
// frontier it left unfinished (whose foreign keys, say, are not there yet).
export function restrictToNulls(part, nulls) {
  const ok = (x) => (JSON.stringify(x).match(/⊥\d+/g) ?? []).every(n => nulls.has(n))
  const pick = (m) => Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, v.filter(ok)]))
  return { ...part, populations: pick(part.populations), factPopulations: pick(part.factPopulations) }
}

export function genericPopulation(w, patterns) {
  let n = 0
  const fresh = (typeId) => { const v = `⊥${++n}`; if (typeId) fresh.types.set(v, typeId); return v }
  fresh.types = new Map()
  const pops = emptyPops()
  try {
    for (const p of patterns) instantiate(w, pops, expandSide(asSide(p), w.ctx), { args: [] }, [], fresh, new Subst())
    const seed = labelledNullsOf(pops)
    const r = chase(w, pops, fresh)
    if (r.failed) return { error: 'the constraints of the other schema rule out such a population' }
    return { pops: r.pops, exceeded: !!r.exceeded, seed }
  } catch (err) {
    if (err instanceof Unsupported) return { error: err.message }
    throw err
  }
}

// A population with one instance of an entity type (labelled nulls for its
// reference values), closed under the schema's constraints: what any
// population with such an instance must contain. { pops, cell } or { error }.
export function genericInstance(w, typeId) {
  let n = 0
  const fresh = (t) => { const v = `⊥${++n}`; if (t) fresh.types.set(v, t); return v }
  fresh.types = new Map()
  const pops = emptyPops()
  try {
    const cell = freshCell(w, pops, typeId, fresh)
    const seed = labelledNullsOf(pops)
    const r = chase(w, pops, fresh)
    if (r.failed) return { error: 'the schema’s constraints rule out such a population' }
    return { pops: r.pops, cell, exceeded: !!r.exceeded, seed }
  } catch (err) {
    if (err instanceof Unsupported) return { error: err.message }
    throw err
  }
}

// Populations with one value outside a value range (of a role, or of a value
// type, then in some fact type it plays a role in).
function rangeViolations(key, w, fresh, match) {
  let m, fact, ri, range
  if ((m = key.match(/^([^:]+):vr:(\d+)$/))) {
    fact = w.ctx.factById.get(m[1]); ri = +m[2]; range = fact?.roles[ri]?.valueRange
  } else if ((m = key.match(/^([^:]+):vr$/))) {
    const vt = w.ctx.otById.get(m[1]); range = vt?.valueRange
    for (const f of w.ctx.facts) {
      const i = f.roles.findIndex(r => r.objectTypeId === vt?.id)
      if (i >= 0 && (!fact || (isIdentifying(w, fact.id) && !isIdentifying(w, f.id)))) { fact = f; ri = i }
    }
  }
  if (!fact || !range?.length) return []
  // Candidates: just beyond the numeric bounds, then values of other kinds.
  const nums = range.flatMap(sp => [sp.value, sp.lower, sp.upper]).filter(v => v !== '' && v != null && Number.isFinite(Number(v))).map(Number)
  const cands = [...new Set([
    ...(nums.length ? [Math.max(...nums) + 1, Math.min(...nums) - 1, Math.max(...nums) + 0.5] : []).map(String),
    '-1', '0', '1000000000', 'zz', 'Z', '1800-01-01', '9999-12-31', 'false', 'true',
  ])]
  for (const v of cands) {
    const pops = emptyPops()
    try {
      const e = fact.roles.findIndex((_, j) => j !== ri)
      const sch = isIdentifying(w, fact.id) && fact.roles.length === 2 ? schemeOf(fact.roles[e]?.objectTypeId, w.els) : null
      if (sch?.kind === 'refMode') addInst(w, pops, fact.roles[e].objectTypeId, v)
      else if (sch?.kind === 'composite') {
        // The value is part of the identifier of the instance at the other role.
        addInst(w, pops, fact.roles[e].objectTypeId, sch.parts.map(p => (p.factId === fact.id && p.roleIndex === ri ? v
          : freshCell(w, pops, playerOf(w, p.factId, p.roleIndex), fresh))))
      } else addTuple(w, pops, fact.id, fact.roles.map((r, j) => (j === ri ? v : freshCell(w, pops, r.objectTypeId, fresh))))
    } catch (e) {
      if (e instanceof Unsupported) return []
      throw e
    }
    if (violations(w, pops, match).length) return [pops]
  }
  return []
}

const IDENTIFIED = 'It holds by how instances are identified (reference schemes), so no population can break it.'

// Whether population b has every instance and fact of a. Instances of types
// whose surrogates b invented (and their reference values) are compared up to
// the renaming `rename` gives, else match any.
const WILD = '\u0000*\u0000'   // a wild part of a key (contains)
export function contains(w, b, a, invented = [], rename = null) {
  const wild = new Set()
  for (const { typeId } of invented) {
    wild.add(typeId)
    const sch = schemeOf(typeId, w.els)
    if (sch?.kind === 'refMode') wild.add(sch.rm.vtId)
    for (const [sub, sups] of w.supers) if (sups.includes(typeId)) wild.add(sub)
  }
  // A cell's key with the wild parts (also inside composite identifiers) as
  // *. With `rename` (surrogateRenaming of a's population), a surrogate of a
  // whose natural key is known is the value the run invents from that key,
  // compared exactly, and b's cells are taken as they are: the comparison is
  // up to the renaming of surrogates that the natural keys give, so a row
  // that comes back with another row's surrogate does not count (in every
  // column holding it, a subtype's table too). Without a natural key the
  // part stays *.
  const kw = (c, typeId, side, depth = 0) => {
    const own = schemeOf(typeId, w.els)
    if (wild.has(typeId) || (own?.kind === 'refMode' && wild.has(own.rm.vtId))) {
      if (!rename) return WILD
      if (side === 'b') return keyOf(c)
      const r = typeof c === 'string' ? rename(c, typeId) : c
      return r !== c ? keyOf(r) : WILD
    }
    const sch = depth < 4 && Array.isArray(c) ? own : null
    if (sch?.kind === 'composite') return `[${c.map((x, i) => kw(x, playerOf(w, sch.parts[i]?.factId, sch.parts[i]?.roleIndex), side, depth + 1)).join(',')}]`
    return keyOf(c)
  }
  // Whether some key of b matches a's key ks (a list of parts, * any).
  const matcher = (bKeys) => {
    const exact = new Set(bKeys.map(k => JSON.stringify(k)))
    return (ks) => {
      if (!ks.some(k => k.includes(WILD))) return exact.has(JSON.stringify(ks))
      const re = ks.map(k => (k.includes(WILD) ? new RegExp(`^${k.split(WILD).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's') : null))
      return bKeys.some(bk => bk.length === ks.length && bk.every((x, i) => (re[i] ? re[i].test(x) : x === ks[i])))
    }
  }
  // b's instances of a type, its subtypes' included (a run builds only the
  // types its rules name: a node of a class is also one of the root).
  const bCells = (id) => {
    const out = [...(b.populations[id] ?? [])], seen = new Set([id]), todo = [id]
    while (todo.length) {
      const t = todo.pop()
      for (const [sub, sups] of w.supers) if (sups.includes(t) && !seen.has(sub)) { seen.add(sub); todo.push(sub); out.push(...(b.populations[sub] ?? [])) }
    }
    return out
  }
  for (const [id, cells] of Object.entries(a.populations)) {
    if (wild.has(id) && !rename) continue
    const sch = schemeOf(id, w.els)
    if (!rename && sch?.kind === 'refMode' && wild.has(sch.rm.vtId)) { if (cells.length && !bCells(id).length) return false; continue }
    const has = matcher(bCells(id).map(c => [kw(c, id, 'b')]))
    if (cells.some(c => !has([kw(c, id, 'a')]))) return false
  }
  for (const [id, tuples] of Object.entries(a.factPopulations)) {
    const f = w.ctx.factById.get(id)
    const k = (t, side) => t.map((c, i) => kw(c, f?.roles[i]?.objectTypeId, side))
    const has = matcher((b.factPopulations[id] ?? []).map(t => k(t, 'b')))
    if (tuples.some(t => !has(k(t, 'a')))) return false
  }
  return true
}

// φ ↔ ψ as (φ → ψ) ∧ (ψ → φ), which has a counterexample form.
function withoutIff(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f) || !f.t) return f
  if (f.t === 'iff') { const l = withoutIff(f.left), r = withoutIff(f.right); return { t: 'and', args: [{ t: 'implies', left: l, right: r }, { t: 'implies', left: r, right: l }] } }
  const out = { ...f }
  if (f.body) out.body = withoutIff(f.body)
  if (f.arg) out.arg = withoutIff(f.arg)
  if (f.left && f.t !== 'cmp' && f.t !== 'vcmp') out.left = withoutIff(f.left)
  if (f.right && f.t !== 'cmp' && f.t !== 'vcmp') out.right = withoutIff(f.right)
  if (Array.isArray(f.args) && f.t !== 'fact' && f.t !== 'dpred' && f.t !== 'fn') out.args = f.args.map(withoutIff)
  return out
}

// A formula that holds whatever the population: ∀x̄ (⊤ ↔ ⊤) and the like
// (an RDF schema's datatype definitions).
function alwaysTrue(f) {
  if (!f) return false
  switch (f.t) {
    case 'true': return true
    case 'forall': return alwaysTrue(f.body)
    case 'and': return f.args.every(alwaysTrue)
    case 'or': return f.args.some(alwaysTrue)
    case 'iff': return alwaysTrue(f.left) && alwaysTrue(f.right)
    case 'implies': return alwaysTrue(f.right)
    default: return false
  }
}

// V without the values of value types that no fact uses and that are no
// entity's reference value; null when there are none.
function withoutLoneValues(A, V) {
  const used = new Set()
  const add = (c) => { used.add(JSON.stringify(c)); if (Array.isArray(c)) c.forEach(add) }
  for (const ts of Object.values(V.factPopulations)) for (const t of ts) t.forEach(add)
  for (const [id, cells] of Object.entries(V.populations)) if (A.ctx.otById.get(id)?.kind === 'entity') cells.forEach(add)
  let some = false
  const populations = {}
  for (const [id, cells] of Object.entries(V.populations)) {
    if (A.ctx.otById.get(id)?.kind !== 'value') { populations[id] = cells; continue }
    populations[id] = cells.filter(c => used.has(JSON.stringify(c)))
    if (populations[id].length < cells.length) some = true
  }
  return some ? { ...V, populations } : null
}

// Keys said as formulas (an RDF schema's HasKey axioms) that the rules name
// nodes by (atomicOf's entity atomics with parts): [{ typeId, parts }].
function namingKeys(mapping, side, A, back) {
  const out = [], seen = new Set()
  // The class below the root (Resource, which has no key) a type is in,
  // when there is one such class.
  const rootOf = (t) => {
    const all = new Set([t]), todo = [t]
    while (todo.length) for (const u of A.supers.get(todo.pop()) ?? []) if (!all.has(u)) { all.add(u); todo.push(u) }
    const tops = [...all].filter(x => !(A.supers.get(x) ?? []).length)
    if (tops.length === 1 && tops[0] === t) return t
    const below = [...all].filter(x => (A.supers.get(x) ?? []).some(u => tops.includes(u)))
    return below.length === 1 ? below[0] : null
  }
  const push = (o) => { o.root = rootOf(o.typeId); out.push(o) }
  // The key a run into this side names the nodes it invents by (one per
  // type, inventKeys in runMapping.js).
  for (const [typeId, key] of back?.inventKeys ?? []) {
    const parts = key.map(p => ({ factId: p.factId, entityRoleIndex: p.entityRi, roleIndex: p.valueRi }))
    const k = `${typeId}|${parts.map(p => p.factId).join(',')}`
    if (!seen.has(k)) { seen.add(k); push({ typeId, parts }) }
  }
  let types
  try { ({ types } = atomicRules(mapping, side, A.ctx, A.els)) } catch { return out }
  for (const [typeId, list] of types) for (const { atomic } of list) {
    if (!atomic.parts?.length) continue
    const k = `${typeId}|${atomic.parts.map(p => p.factId).join(',')}`
    if (!seen.has(k)) { seen.add(k); push({ typeId, parts: atomic.parts }) }
  }
  return out
}

// Whether a violation breaks one of those keys: a node of the keyed type
// with two values of a part, or two nodes with the same values of all parts.
function breaksNaming(V, naming) {
  const kv = (c) => JSON.stringify(c)
  // A node of two types named by keys over different properties: the
  // mapping makes a node of each from its own key.
  // (Only for classes without a common superclass but Resource: a subclass
  // may have a key of its own.)
  const keyOfNode = new Map()
  for (const { typeId, parts, root } of naming) {
    const k = parts.map(p => p.factId).sort().join(',')
    for (const c of V.populations[typeId] ?? []) {
      const n = kv(c)
      const had = keyOfNode.get(n)
      if (had && root && had.root && had.root !== root && had.k !== k) return true
      if (!had) keyOfNode.set(n, { k, root })
    }
  }
  for (const { typeId, parts } of naming) {
    const nodes = V.populations[typeId] ?? []
    if (!nodes.length) continue
    const ids = new Set(nodes.map(kv))
    const vals = new Map()
    for (const p of parts) for (const t of V.factPopulations[p.factId] ?? []) {
      const n = kv(t[p.entityRoleIndex])
      if (!ids.has(n)) continue
      if (!vals.has(n)) vals.set(n, parts.map(() => new Set()))
      vals.get(n)[parts.indexOf(p)].add(kv(t[p.roleIndex]))
    }
    const keys = new Map()
    for (const [n, sets] of vals) {
      if (sets.some(x => x.size > 1)) return true
      if (sets.some(x => !x.size)) continue
      const key = sets.map(x => [...x][0]).join('|')
      if (keys.has(key) && keys.get(key) !== n) return true
      keys.set(key, n)
    }
  }
  return false
}

// The status of one constraint (entry) of world A with respect to world B.
function accountEntry(entry, A, B, run, fresh) {
  const base = { key: entry.key, entry, by: [], counterexample: null }
  let f = entry.formula
  const deontic = f?.t === 'obligatory'
  if (deontic) f = f.arg
  base.deontic = deontic
  // Constraints of its own side that remove every violation (filled in
  // below): when the mapping keeps them all, it keeps this one too.
  let ownKeepers = null
  const unknown = (reason) => ({ ...base, status: 'unknown', reason, ...(ownKeepers ? { ownKeepers } : {}) })
  if (/:pi:|:exactlyOne$/.test(entry.key)) return { ...base, status: 'native', reason: IDENTIFIED }
  const match = issueMatches(entry)
  if (!match) return unknown('Constraints of this kind are not checked yet.')
  let cands
  if (/:vr(:\d+)?$/.test(entry.key)) {
    // A value range: a value outside it, in a fact.
    cands = rangeViolations(entry.key, A, fresh, match)
    if (!cands.length) return unknown('No value outside this range was found to test with.')
  } else {
    if (alwaysTrue(f)) return { ...base, status: 'native', reason: 'It says nothing about populations (it holds in every one).' }
    const X = counterexample(withoutIff(f))
    if (!X) return unknown('This constraint has no counterexample form.')
    try { cands = buildViolations(X, A, fresh) } catch (e) {
      if (e instanceof Unsupported) return unknown(`Not checked yet: ${e.message}.`)
      throw e
    }
    cands = cands.filter(V => violations(A, V, match).length)
    if (!cands.length) return { ...base, status: 'native', reason: IDENTIFIED }
    // A node with two values of the key the rules name it by, or two nodes
    // with one key: the mapping makes one node per key value, with that key.
    // A violation that needs a value no fact uses: the mapping builds values
    // only in facts (and as reference values), unless a rule builds a value
    // type's instances on their own.
    if (!run.buildsValues && cands.every(V => { const W = withoutLoneValues(A, V); return W && !violations(A, W, match).length }))
      return { ...base, status: 'native', reason: `Kept by the structure of the mapping: it builds values only in facts, so every value it gives is used.` }
    if (run.naming?.length && cands.every(V => breaksNaming(V, run.naming))) {
      const by = run.naming.find(k => cands.some(V => breaksNaming(V, [k])))
      return { ...base, status: 'native', reason: by
        ? `Kept by how the mapping names ${A.ctx.otById.get(by.typeId)?.name ?? 'the'} nodes: by their key, one node per key value.`
        : 'Kept by how the mapping names nodes: each by the key of its class, so no node has the keys of two classes keyed apart.' }
    }
  }

  const backOf = (I) => executeRun(run.back, I, { fresh })
  // The violation carried there and back, or only what it consists of (then
  // the other side's structure already rules it out), or not even that.
  let structural = false
  const carriedBack = (V) => {
    const I0 = executeRun(run.there, V, { fresh, limit: CARRY_LIMIT })
    // (A violation whose rows multiply through the rules, as one the chase
    // grew on a broken key may, is left undecided rather than carried.)
    if (I0.truncated) { undecided ??= `A rule matches the violation more than ${CARRY_LIMIT} times; it is too large to carry over.`; return null }
    const back = backOf(I0)
    if (violations(A, back, match).length) return I0
    if (contains(A, back, V, back.invented)) structural = true
    return null
  }
  const killedBy = []
  let lost = null, notCarried = 0, undecided = null
  // Each violation, made into one the rules carry if need be: with what the
  // side's own mandatory roles and subset constraints (other than χ) add
  // around it, and with labelled nulls replaced by constants the rules test.
  const carried = [], keptByRules = []
  for (const V0 of cands.slice(0, 4)) {
    let I0 = carriedBack(V0)
    if (I0) {
      carried.push({ V: V0, I0 })
      // Completed by the side's own constraints too (in the cases that
      // finish): the bare violation may break a constraint of the other side
      // only because it leaves out facts this side asks for (an or-constraint
      // that a column's NOT NULL boolean reads).
      let more = 0
      for (const ch of chaseBranches(A, V0, fresh, { disabled: new Set([entry.key]) }, 8)) {
        if (more >= 2) break
        if (ch.failed || ch.exceeded || sizeOf(ch.pops) === sizeOf(V0) || !violations(A, ch.pops, match).length) continue
        const I1 = carriedBack(ch.pops)
        if (I1) { carried.push({ V: ch.pops, I0: I1 }); more++ }
      }
      continue
    }
    let V = V0
    // Every way the side's own constraints complete it (a disjunction, such
    // as the roles a type that is not independent may play, is a choice:
    // the first alternative may be the one that removes the violation).
    let found = false
    for (const ch of chaseBranches(A, V0, fresh, { disabled: new Set([entry.key]) }, 16)) {
      // (One the chase did not finish is still a candidate: whether it is a
      // counterexample is decided on the other side.)
      if (ch.failed || !violations(A, ch.pops, match).length) continue
      if (V === V0) V = ch.pops
      I0 = carriedBack(ch.pops)
      if (I0) { carried.push({ V: ch.pops, I0 }); found = true; break }
    }
    if (found) continue
    // Completed only by what the side asks for without a choice (a node's
    // key, say): its disjunctions may each remove the violation, while the
    // other side asks for the same in its own way.
    {
      const ch = chase(A, V0, fresh, { disabled: new Set([entry.key]), noChoices: true })
      if (!ch.failed && !ch.exceeded && violations(A, ch.pops, match).length) {
        I0 = carriedBack(ch.pops)
        if (I0) { carried.push({ V: ch.pops, I0 }); continue }
      } else if (!ch.failed && !ch.exceeded && ch.fired.size) {
        // The same constraint said again (an axiom and the shape saying it, a
        // derivation rule and the axiom it is written as) removes the
        // violation as it completes it: completed without each such one in
        // turn, the rest (a node's key) may let the rules carry it.
        for (const k of ch.fired) (ownKeepers ??= []).includes(k) || ownKeepers.push(k)
        let carriedNow = false
        for (const k of ch.fired) {
          const ch2 = chase(A, V0, fresh, { disabled: new Set([entry.key, k]), noChoices: true })
          if (ch2.failed || ch2.exceeded || !violations(A, ch2.pops, match).length) continue
          const I2 = carriedBack(ch2.pops)
          if (I2) { carried.push({ V: ch2.pops, I0: I2 }); carriedNow = true; break }
        }
        if (carriedNow) continue
      }
    }
    // With labelled nulls replaced by constants the rules test.
    const withConsts = (W) => {
      let some = false
      for (const V2 of withConstants(A, W, fresh, run.constants)) {
        if (!violations(A, V2, match).length) continue
        const I2 = carriedBack(V2)
        if (I2) { carried.push({ V: V2, I0: I2 }); some = true }
      }
      return some
    }
    if (withConsts(V)) continue
    // Completed by the rules: if that removes the violation, or no rule can
    // build part of it, the rules keep χ.
    const done = complete(A, V, run.there, fresh)
    if (done.impossible.length) { keptByRules.push(...done.impossible); continue }
    if (!violations(A, done.pops, match).length) { keptByRules.push(...done.rules); continue }
    V = done.pops
    I0 = carriedBack(V)
    if (I0) { carried.push({ V, I0 }); continue }
    if (!withConsts(V)) notCarried++
  }
  let bySubtypes = 0
  const positive = POSITIVE_KINDS.test(entry.kind ?? '')
  for (const { V, I0 } of carried.slice(0, 8)) {
    // The other side's subtyping alone (its instances of a subtype are
    // instances of the supertypes) may already remove the violation.
    if (!violations(A, backOf(applySubst(B, I0, new Subst())), match).length) { bySubtypes++; continue }
    // Every way the other side's chase can go (a disjunction is a choice):
    // the violation is ruled out only when it is in each of them.
    // First what holds in every case: merges by uniqueness that fail, or a
    // break that no added fact mends.
    const chU = chase(B, I0, fresh, { tgds: false })
    if (!chU.exceeded) {
      if (chU.failed) { killedBy.push({ I0, ch: chU, uOnly: true }); continue }
      const k = issuesOf(B, chU.pops).find(i => isKilling(i, B) && (i.kind !== 'formulaViolated' || noMend(B, i.constraintId)))
      if (k) { killedBy.push({ I0, ch: { ...chU, failed: issueKey(k) }, uOnly: true }); continue }
      // A violation that merges remove, of a constraint that forbids facts:
      // facts added later only make more values equal.
      if (!positive && !violations(A, backOf(chU.pops), match).length) { killedBy.push({ I0, ch: chU, uOnly: true }); continue }
    }
    // For a constraint that asks for facts, a case can stop once they are
    // there: more facts keep the violation gone.
    // (The violation is the one about the labelled nulls it started with:
    // instances the chase adds may in turn ask for facts, without end when a
    // mandatory role is played by its own type, and the facts asked of them
    // are the chase's business, not this violation's.)
    const gone = violationGone(A, I0, backOf, match)
    const until = positive && run.monotoneBack ? gone : null
    const branches = chaseBranches(B, I0, fresh, { until })
    const outs = branches.map(ch => {
      if (ch.exceeded) {
        // Uniqueness alone may still rule it out: the facts the chase would go
        // on adding can only make more values equal.
        const chU = chase(B, I0, fresh, { tgds: false })
        if (!chU.exceeded && (chU.failed || !violations(A, backOf(chU.pops), match).length)) return { killed: { I0, ch: chU, uOnly: true } }
        // A break that no fact the chase would go on adding can mend.
        const k = issuesOf(B, ch.pops).find(i => isKilling(i, B) && (i.kind !== 'formulaViolated' || noMend(B, i.constraintId)))
        if (k) return { killed: { I0, ch: { ...ch, failed: issueKey(k) } } }
        // A constraint that asks for facts, gone already: more facts keep it
        // gone, as long as the way back has no negation.
        if (positive && run.monotoneBack && gone(ch.pops)) return { killed: { I0, ch } }
        // A finite model all the same: the roles the chase asks to be played
        // by instances there already (a mandatory role its own type plays,
        // say), legal and still breaking the constraint once carried back.
        const reuse = Object.assign((t) => fresh(t), { types: fresh.types, reuse: true })
        for (const ch2 of chaseBranches(B, I0, reuse, {}, 16)) {
          if (ch2.exceeded || ch2.failed || issuesOf(B, ch2.pops).length) continue
          const back = backOf(ch2.pops)
          if (violations(A, back, match).length) return { lost: { I: ch2.pops, V, back } }
        }
        return { undecided: 'The other schema’s constraints keep adding facts (the chase stopped).' }
      }
      if (ch.failed || ch.stopped) return { killed: { I0, ch } }
      const bad = issuesOf(B, ch.pops)
      const back = backOf(ch.pops)
      if (violations(A, back, match).length && !bad.length) {
        // A labelled null of a type with few values (a list of values, a
        // boolean) stands for one of them: lost only when one of them gives
        // a legal population that still breaks it once carried back (a node
        // a run names by its reference value, a named individual, may meet
        // it for every listed value, src/rdf/nodeIris.js).
        const cases = finiteCases(B, ch.pops).filter(I => I !== ch.pops)
        if (!cases.length) return { lost: { I: ch.pops, V, back } }
        for (const I of cases) {
          if (issuesOf(B, I).length) continue
          const back2 = backOf(I)
          if (violations(A, back2, match).length) return { lost: { I, V, back: back2 } }
        }
        return { killed: { I0, ch } }
      }
      if (bad.length) {
        // A labelled null of a type with few values (a boolean, a list of
        // values) may be the value that mends it: each of them tried.
        for (const I of finiteCases(B, ch.pops)) {
          if (I === ch.pops || issuesOf(B, I).length) continue
          const back2 = backOf(I)
          if (violations(A, back2, match).length) return { lost: { I, V, back: back2 } }
        }
        // I breaks a constraint the chase does not apply.
        const k = bad.find(i => isKilling(i, B))
        if (k) return { killed: { I0, ch: { ...ch, failed: issueKey(k) } } }
        return { undecided: 'A constraint of the other schema that is not checked yet is involved.' }
      }
      return { killed: { I0, ch } }
    })
    const lostHere = outs.find(o => o.lost)
    if (lostHere) { if (!lost) lost = lostHere.lost; continue }
    const und = outs.find(o => o.undecided)
    if (und) { undecided = und.undecided; continue }
    if (!branches.complete) { undecided = 'A disjunctive constraint of the other schema leaves too many cases to check.'; continue }
    // Ruled out in every case: the constraints of the first case that does
    // not fail on its own are the ones reported.
    killedBy.push(outs[0].killed)
  }
  if (lost) {
    const there = describe(B, lost.I), back = describe(A, lost.back)
    const texts = renumber([...there, ...back])
    return { ...base, status: 'lost',
      reason: `A population of ${B.ctx.schema?.name ?? 'the other schema'} that satisfies its constraints maps to one that breaks this constraint.`,
      counterexample: { there: texts.slice(0, there.length), back: texts.slice(there.length) } }
  }
  if (bySubtypes && !killedBy.length && !undecided) return { ...base, status: 'native', reason: `Kept by the subtyping of ${B.ctx.schema?.name ?? 'the other schema'}: the mapping builds instances of a subtype, which are instances of its supertypes.` }
  if (killedBy.length) {
    // Which of the constraints the chase used are needed: leave each out.
    const needed = new Set(), usedAll = new Set()
    for (const { I0, ch: ch0, uOnly } of killedBy.slice(0, 2)) {
      // When uniqueness alone (no facts added) already rules the violation
      // out, the constraints that add facts are not needed: only the
      // uniqueness constraints are tried, which is quicker and says more.
      let ch = ch0, tgds = !uOnly
      if (tgds && ch0.fired.size > 1) {
        const chU = chase(B, I0, fresh, { tgds: false })
        if (!chU.exceeded && (chU.failed || !violations(A, backOf(chU.pops), match).length)) { ch = chU; tgds = false }
      }
      const used = [...new Set([ch.failed, ...ch.fired].filter(Boolean))]
      used.forEach(k => usedAll.add(k))
      for (const k of used.slice(0, 14)) {
        const ch2 = chase(B, I0, fresh, { disabled: new Set([k]), tgds })
        if (ch2.exceeded || ch2.failed) continue
        // Without the facts the chase would add, only whether the violation
        // comes back counts.
        const bad = tgds ? issuesOf(B, ch2.pops).filter(i => issueKey(i) !== k) : []
        if (!bad.length && violations(A, backOf(ch2.pops), match).length) needed.add(k)
      }
    }
    const keys = needed.size ? [...needed] : [...usedAll]
    const by = keys.map(k => ({ key: k, label: relationalLabel(B, k), sentence: relationalSentence(B, k), rm: relationalRef(B, k) }))
    if (!keys.length) return { ...base, status: 'native', by, reason: `Kept by the structure of ${B.ctx.schema?.name ?? 'the other schema'}: the mapping cannot build a population that breaks it.` }
    if (needed.size === 1) return { ...base, status: 'native', by, reason: `Kept by one constraint of ${B.ctx.schema?.name ?? 'the other schema'}.` }
    return { ...base, status: 'implied', by,
      reason: needed.size ? `Kept by these constraints of ${B.ctx.schema?.name ?? 'the other schema'} together.` : `Kept by any of these constraints of ${B.ctx.schema?.name ?? 'the other schema'}.` }
  }
  if (undecided) return unknown(undecided)
  if (keptByRules.length && !notCarried) {
    const names = [...new Set(keptByRules)]
    return { ...base, status: 'implied', by: [], rules: names,
      reason: `Kept by the rules: the mapping builds what this constraint is about only as part of whole patterns (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''}), which satisfy it.` }
  }
  if (structural) return { ...base, status: 'native', reason: `Kept by the structure of ${B.ctx.schema?.name ?? 'the other schema'}: what the mapping builds from a violation no longer breaks it.` }
  // Which rules name what the constraint is about.
  const factIds = new Set()
  const walkF = (x) => { if (!x || typeof x !== 'object') return; if (x.t === 'fact') factIds.add(x.factId); for (const v of Object.values(x)) if (v && typeof v === 'object') walkF(v) }
  walkF(f)
  const naming = run.there.rules.filter(r => !r.skipped && JSON.stringify(r.fromSide.atoms).match(new RegExp([...factIds].map(id => `"factId":"${id}"`).join('|') || '^$')))
  if (!naming.length) return unknown('No rule maps what this constraint is about, so the mapping says nothing about it.')
  return unknown(`The rules (${naming.slice(0, 4).map(r => r.name).join(', ')}${naming.length > 4 ? ', …' : ''}) carry what this constraint is about only together with other facts that the schema does not require, so a violation is not carried (a coverage question).`)
}

export function accountMapping(state, mapping, options) {
  const steps = accountingSteps(state, mapping, options)
  for (;;) { const r = steps.next(); if (r.done) return r.value }
}

// The same, one constraint per step: yields { done, total } and returns the
// result, so that the Mappings tab can show progress and stay responsive.
export function* accountingSteps(state, mapping, { onlyKeys = null } = {}) {
  mapping = withImplicitRules(state, mapping)
  state = withMaterialised(state, mapping)
  const X0 = withExplicitSupertypes(state, mapping)
  if (X0) ({ state, mapping } = X0)
  state = withInheritedIdentifiers(state, [mapping.sourceSchemaId, mapping.targetSchemaId])?.state ?? state
  const t0 = Date.now()
  const worlds = { source: worldOf(state, mapping.sourceSchemaId), target: worldOf(state, mapping.targetSchemaId) }
  const preps = {
    forward: prepareRun(state, mapping, 'forward', { check: false }),
    backward: prepareRun(state, mapping, 'backward', { check: false }),
  }
  // Labelled nulls, with the value type of each.
  let n = 0
  const fresh = (typeId) => { const v = `⊥${++n}`; if (typeId) fresh.types.set(v, typeId); return v }
  fresh.types = new Map()
  const allEntries = { source: entriesOf(state, mapping.sourceSchemaId), target: entriesOf(state, mapping.targetSchemaId) }
  // alignments with other ontologies (an RDF schema's axioms marked
  // ffbm:alignment, stage 6b of owl-profile.tex) are not checked here: no
  // rule maps the terms aligned with
  const alignments = new Set((state.constraints ?? []).filter(c => c.owlSource?.alignment).map(c => c.id))
  const todo = Object.fromEntries(SIDES.map(side => [side, allEntries[side].filter(e => !skipEntry(e) && !isExplicitSupertypeKey(e.key) && !alignments.has(e.key) && (!onlyKeys || onlyKeys.has(e.key)))]))
  const total = todo.source.length + todo.target.length
  let done = 0
  const sides = {}
  for (const side of SIDES) {
    const A = worlds[side], B = worlds[other(side)]
    const run = side === 'source' ? { there: preps.forward, back: preps.backward } : { there: preps.backward, back: preps.forward }
    run.constants = constantsOf(run.there)
    run.naming = namingKeys(mapping, side, A, run.back)
    run.buildsValues = run.back.rules.some(r => !r.skipped && (r.toSide?.atoms ?? []).some(a => a.t === 'type' && A.ctx.otById.get(a.typeId)?.kind === 'value'))
    run.monotoneBack = !run.back.rules.some(r => !r.skipped && JSON.stringify(r.fromSide ?? {}).includes('"t":"not"'))
    sides[side] = []
    for (const e of todo[side]) {
      let r
      try { r = accountEntry(e, A, B, run, fresh) } catch (err) {
        if (!(err instanceof Unsupported)) throw err
        r = { key: e.key, entry: e, by: [], counterexample: null, status: 'unknown', reason: `Not checked yet: ${err.message}.` }
      }
      r.label = relationalLabel(A, e.key)
      r.sentence = relationalSentence(A, e.key)
      r.rm = relationalRef(A, e.key)
      sides[side].push(r)
      yield { done: ++done, total }
    }
  }
  // A constraint its own side's constraints imply (they remove every
  // violation without a choice) is kept when the mapping keeps those.
  for (const side of SIDES) {
    const byKey = new Map(sides[side].map(r => [r.key, r]))
    const kept = (k) => ['native', 'implied'].includes(byKey.get(k)?.status) || (allEntries[side].some(e => e.key === k) && !byKey.has(k) && skipEntry(allEntries[side].find(e => e.key === k)))
    for (let changed = true; changed;) {
      changed = false
      for (const r of sides[side]) {
        if (r.status !== 'unknown' || !r.ownKeepers?.length || !r.ownKeepers.every(kept)) continue
        r.status = 'implied'
        r.reason = `Follows from constraints of its own schema that the mapping keeps (${r.ownKeepers.map(k => byKey.get(k)?.label ?? byKey.get(k)?.entry?.name ?? k).slice(0, 3).join(', ')}${r.ownKeepers.length > 3 ? ', …' : ''}).`
        changed = true
      }
    }
  }
  // The other side's entries, for showing what keeps a constraint.
  for (const side of SIDES) {
    const byKey = new Map(allEntries[other(side)].map(e => [e.key, e]))
    for (const r of sides[side]) for (const b of r.by) b.entry = byKey.get(b.key) ?? byKey.get(b.key.split(':')[0]) ?? null
  }
  return { sides, ms: Date.now() - t0, mappingId: mapping.id, ctxs: { source: allEntries.source.ctx, target: allEntries.target.ctx } }
}

// The most matches of one rule when a violation is carried to the other side.
const CARRY_LIMIT = 5000

export const STATUS_ORDER = ['lost', 'unknown', 'implied', 'native']

// The table sentence of a constraint entry of a relational side (rmText.js),
// or null.
export function relationalSentence(w, key) {
  if (!w.view) return null
  const view = w.view()
  const o = rmObjectOfKey(view, w.ctx.facts, key)
  return o && o.kind !== 'assertion' ? rmSentence(view, o) : null
}

// Where a constraint entry of a relational side is in its relational face:
// { schemaId, rmId }, or null.
export function relationalRef(w, key) {
  if (!w.view) return null
  const o = rmObjectOfKey(w.view(), w.ctx.facts, key)
  return o ? { schemaId: w.schemaId, rmId: o.rmId } : null
}

// ── Contracts (data exchange, step 4) ───────────────────────────────────────
//
// The contract check of a view mapping (contract.js) asks of each constraint
// χ of the view's target whether every population of the source that meets
// the source's constraints gives, through the views, a population that
// meets χ. It works in one world W holding both schemas, whose constraints
// are the source's plus the view rules as formula constraints (both ways:
// a target fact holds iff its rule's body does); the target's own
// constraints are in W too, so that their violations can be recognised, but
// the chase leaves them out (`targetKeys`). The smallest violation of χ is
// closed under W's constraints by the chase: if that removes it in every
// case, the source's constraints and the views guarantee χ (with the source
// constraints the chase needed); if it stays in a case whose population
// meets the source's constraints, that population (its source part) is a
// counterexample: what the supplier must also guarantee. View rules with
// negation, aggregates or computed values are applied only as far as the
// chase can (their positive parts), so a counterexample is checked once more
// by running the views on it (`confirm`), and is only reported when that
// agrees.
//
// contractEntry(entry, W, { sourceKeys, targetKeys, viewKeys, sourceIds, confirm }, fresh) →
//   { key, entry, status: 'guaranteed' | 'mustGuarantee' | 'unknown', reason,
//     by: [{ key, label, sentence }], viaViews, counterexample: { source: [text], target: [text] } | null }
export function contractEntry(entry, W, { sourceKeys, targetKeys, viewKeys, sourceIds, confirm, empty = new Set(), uniqueKeys = new Set() }, fresh) {
  const base = { key: entry.key, entry, by: [], counterexample: null }
  let f = entry.formula
  if (f?.t === 'obligatory') f = f.arg
  // Constraints of its own side that remove every violation (filled in
  // below): when the mapping keeps them all, it keeps this one too.
  let ownKeepers = null
  const unknown = (reason) => ({ ...base, status: 'unknown', reason, ...(ownKeepers ? { ownKeepers } : {}) })
  if (/:pi:|:exactlyOne$/.test(entry.key)) return { ...base, status: 'guaranteed', reason: IDENTIFIED }
  const match = issueMatches(entry)
  if (!match) return unknown('Constraints of this kind are not checked yet.')
  let cands
  if (/:vr(:\d+)?$/.test(entry.key)) {
    cands = rangeViolations(entry.key, W, fresh, match)
    if (!cands.length) return unknown('No value outside this range was found to test with.')
  } else {
    if (alwaysTrue(f)) return { ...base, status: 'native', reason: 'It says nothing about populations (it holds in every one).' }
    const X = counterexample(withoutIff(f))
    if (!X) return unknown('This constraint has no counterexample form.')
    try { cands = buildViolations(X, W, fresh) } catch (e) {
      if (e instanceof Unsupported) return unknown(`Not checked yet: ${e.message}.`)
      throw e
    }
    cands = cands.filter(V => violations(W, V, match).length)
    if (!cands.length) return { ...base, status: 'guaranteed', reason: IDENTIFIED }
  }
  // A violation with facts or instances of an element the views leave
  // empty cannot happen.
  const emptyIn = (V) => [...Object.entries(V.populations), ...Object.entries(V.factPopulations)].filter(([id, v]) => v.length && empty.has(id)).map(([id]) => id)
  const emptied = new Set()
  cands = cands.filter(V => { const e = emptyIn(V); e.forEach(id => emptied.add(id)); return !e.length })
  if (!cands.length) {
    const names = [...emptied].map(id => W.ctx.otById.get(id)?.name ?? factName(W, id))
    return { ...base, status: 'guaranteed', viaViews: true, reason: `Guaranteed: the views leave ${names.join(', ')} empty.` }
  }
  const disabled = new Set(targetKeys)
  // First only what the views say and the source's uniqueness constraints
  // (merges): that alone often rules a violation out, before the source's
  // other constraints make the chase large.
  const smallOff = new Set([...targetKeys, ...[...sourceKeys].filter(k => !uniqueKeys.has(k))])
  const sourceOnly = (pops) => ({
    populations: Object.fromEntries(Object.entries(pops.populations).filter(([k]) => sourceIds.has(k))),
    factPopulations: Object.fromEntries(Object.entries(pops.factPopulations).filter(([k]) => sourceIds.has(k))),
  })
  const sourceIssues = (pops) => issuesOf(W, pops).filter(i => sourceKeys.has(issueKey(i)) || sourceKeys.has(String(issueKey(i)).split(':')[0]))
  const killed = []
  let must = null, undecided = null
  for (const V of cands.slice(0, 4)) {
    const small = chaseBranches(W, V, fresh, { disabled: smallOff })
    if (small.complete && small.every(ch => !ch.exceeded && (ch.failed || !violations(W, ch.pops, match).length))) { killed.push({ V, ch: { ...small[0], small: true } }); continue }
    const branches = chaseBranches(W, V, fresh, { disabled })
    const outs = branches.map(ch => {
      if (ch.failed || ch.stopped) return { killed: ch }
      if (ch.exceeded) return { undecided: 'The constraints keep adding facts (the chase stopped).' }
      if (!violations(W, ch.pops, match).length) return { killed: ch }
      const bad = sourceIssues(ch.pops)
      if (bad.length) {
        // A broken formula constraint may be mended by values of its
        // labelled nulls (as in accountEntry), so it rules nothing out.
        const kill = bad.find(i => isKilling(i, W) && i.kind !== 'formulaViolated')
        if (kill) return { killed: { ...ch, failed: issueKey(kill) } }
        return { undecided: 'A constraint of the source that is not checked yet is involved.' }
      }
      return { must: ch }
    })
    const m = outs.find(o => o.must)
    if (m) {
      const src = sourceOnly(m.must.pops)
      const ok = confirm ? confirm(src, match) : true
      if (ok === true) { must ??= { I: m.must.pops, src }; continue }
      undecided = ok === false
        ? 'Not decided: the check found a population of the source that might break it, but the views do not break it on that population (the check applies rules with negation, aggregates or computed values only in part).'
        : 'Not decided: the views could not be run on the population the check found.'
      continue
    }
    const u = outs.find(o => o.undecided)
    if (u) { undecided = u.undecided; continue }
    if (!branches.complete) { undecided = 'A disjunctive constraint leaves too many cases to check.'; continue }
    killed.push({ V, ch: outs[0].killed })
  }
  if (must) {
    const tgt = { populations: {}, factPopulations: {} }
    for (const k of ['populations', 'factPopulations']) for (const [id, v] of Object.entries(must.I[k])) if (!sourceIds.has(id)) tgt[k][id] = v
    const s = describe(W, must.src), t = describe(W, tgt)
    const texts = renumber([...s, ...t])
    return { ...base, status: 'mustGuarantee',
      reason: 'A population of the source that meets the source’s constraints gives, through the views, one that breaks this constraint.',
      counterexample: { source: texts.slice(0, s.length), target: texts.slice(s.length) } }
  }
  if (undecided && !killed.length) return unknown(undecided)
  if (!killed.length) return unknown(undecided ?? 'No violation could be checked.')
  // Which source constraints the chase needed: leave each out.
  const needed = new Set(), used = new Set()
  let views = false
  for (const { V, ch } of killed.slice(0, 2)) {
    const keys = [...new Set([ch.failed, ...ch.fired].filter(Boolean))]
    for (const k of keys) {
      if (viewKeys.has(k)) { views = true; continue }
      if (!sourceKeys.has(k) && !sourceKeys.has(String(k).split(':')[0])) continue
      used.add(k)
      const ch2 = chase(W, V, fresh, { disabled: new Set([...(ch.small ? smallOff : disabled), k]) })
      if (ch2.exceeded || ch2.failed) continue
      if (violations(W, ch2.pops, match).length && !sourceIssues(ch2.pops).filter(i => issueKey(i) !== k).length) needed.add(k)
    }
  }
  const keys = needed.size ? [...needed] : [...used]
  const by = keys.map(k => ({ key: k, label: relationalLabel(W, k), sentence: relationalSentence(W, k) }))
  return { ...base, status: 'guaranteed', by, viaViews: views,
    reason: keys.length
      ? (keys.length === 1 ? 'Guaranteed by one constraint of the source, through the views.' : 'Guaranteed by these constraints of the source together, through the views.')
      : 'Guaranteed by the views themselves: what they build always meets it.' }
}

function factName(w, id) {
  const f = w.ctx.factById.get(id)
  if (!f) return 'an element'
  return readingLabel(f, (i) => w.ctx.otById.get(f.roles[i].objectTypeId)?.name ?? '?')
}
