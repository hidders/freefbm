// Translates FreeFBM constraints into formulas of the ORM2 logic.
//
// First-order formulas with counting quantifiers ∃^{≤n}, ∃^{≥n}, ∃^{=n}, ∃^{n..m} for
// uniqueness and frequency, plus transitive closure [TC_{v,w} φ](s, t) for the
// acyclic and strongly intransitive rings. Value ranges and value comparisons
// use value atoms x ≈ c, x < y, … that compare data values under the
// variable's datatype; cardinality ranges use counting quantifiers over the
// type's or role's population. A deontic
// constraint's formula φ is wrapped as O(φ) (modality.js).
//
// Fact atom arguments are always in roles[] order; atoms are written with the
// fact type's primary reading, or another one when that is empty
// (atomReading.js).

import { isIndependentType, identifiedRoles } from '../utils/independence.js'
import {
  mkVar, forall, exists, count, countRange, not, truth, implies, iff, and, or, tc,
  factAtom, typeAtom, cmp, vcmp, obligatory,
} from './formula.js'
import { isDeonticUniqueness, isDeonticMandatory } from './modality.js'
import { compileQuery, queryRule, queryTyping, outerJoinGroups, ruleBodyFormula } from './query.js'
import { VALUE_KINDS, parseLiteral } from '../utils/datatypeValues.js'
import { valueAccess, withValues, valueConstant } from './values.js'
import { isDerived, derivationEntry } from './derivationRule.js'
import { isDerivedFact, factDerivationEntries } from './factDerivation.js'
import { counterexample } from '../verbalisation/negative.js'
import { readingLabel } from './atomReading.js'
import { namespaceOf } from '../utils/namespaces.js'
import { styleName } from '../verbalisation/nameStyle.js'
import { findRefMode as findRefModeOf } from '../utils/refMode.js'
import { isFormulaConstraint, formulaConstraintEntry, formulaElements } from './formulaConstraint.js'

const SEQUENCE_TYPES = new Set([
  'inclusiveOr', 'exclusiveOr', 'exclusion', 'equality', 'subset',
  'uniqueness', 'frequency', 'ring', 'valueComparison',
])

export const CONSTRAINT_LABELS = {
  inclusiveOr:     'Inclusive-or',
  exclusiveOr:     'Exclusive-or',
  exclusion:       'Exclusion',
  equality:        'Equality',
  subset:          'Subset',
  uniqueness:      'External uniqueness',
  frequency:       'External frequency',
  ring:            'Ring',
  valueComparison: 'Value comparison',
  formula:         'Formula constraint',
}

// Value comparison operators: the stored = and ≠ compare values, so they
// become ≈ and ≉ to keep them apart from equality of objects.
const VALUE_OP = { '=': '≈', '≠': '≉' }

const RING_LABELS = {
  'irreflexive':           'irreflexive',
  'reflexive':             'locally reflexive',
  'purely-reflexive':      'purely reflexive',
  'asymmetric':            'asymmetric',
  'symmetric':             'symmetric',
  'antisymmetric':         'antisymmetric',
  'transitive':            'transitive',
  'intransitive':          'intransitive',
  'strongly-intransitive': 'strongly intransitive',
  'acyclic':               'acyclic',
}

// ── Join-path queries ────────────────────────────────────────────────────────
//
// Each sequence of an external constraint denotes a query (query.js): a
// formula whose free variables are the sequence positions (and, for
// uniqueness and frequency, the target object type).

// ── Frequency ranges ─────────────────────────────────────────────────────────

const toNum = (x) => {
  if (x === '' || x == null) return null
  const n = Number(x)
  return Number.isFinite(n) ? n : null
}

// Normalises a frequency range (an array of single/lower/upper/range specs, or
// the older { min, max } object) to [{ lo, hi }] with null for an open bound.
function frequencySpecs(range) {
  if (!range) return []
  if (!Array.isArray(range)) return [{ lo: toNum(range.min), hi: toNum(range.max) }]
  return range.map(s => {
    if (s.type === 'single') return { lo: toNum(s.value), hi: toNum(s.value) }
    if (s.type === 'lower')  return { lo: toNum(s.lower), hi: null }
    if (s.type === 'upper')  return { lo: null, hi: toNum(s.upper) }
    return { lo: toNum(s.lower), hi: toNum(s.upper) }
  }).filter(s => s.lo != null || s.hi != null)
}

// ∀x̄ (∃ȳ φ → ⋁ ∃^{lo..hi} ȳ φ), with φ built fresh per use. A lower bound of
// 1 or less is implied by ∃ȳ φ, so it leaves ∃^{≤hi}; no upper bound gives ∃^{≥lo}.
function frequencyFormula(xs, ys, phi, specs) {
  const bounds = specs.map(({ lo, hi }) => {
    if (lo != null && lo === hi) return count('=', lo, ys, phi())
    if (lo != null && lo > 1 && hi != null) return countRange(lo, hi, ys, phi())
    return and(
      lo != null && lo > 1 ? count('≥', lo, ys, phi()) : null,
      hi != null ? count('≤', hi, ys, phi()) : null,
    )
  })
  if (bounds.some(b => b === null)) return null
  return forall(xs, implies(exists(ys, phi()), or(bounds)))
}

// ── Cardinality ranges ───────────────────────────────────────────────────────

// ⋁ ∃^{lo..hi} x φ over the specs (∃^{≤hi} with no lower bound above 0,
// ∃^{≥lo} with no upper bound), with x and φ built fresh per use by
// phi() → { x, body }; null when some spec holds for any population.
function cardinalityFormula(phi, specs) {
  const q = (op, n) => { const { x, body } = phi(); return count(op, n, [x], body) }
  const bounds = specs.map(({ lo, hi }) => {
    if (lo != null && lo === hi) return q('=', lo)
    if (lo != null && lo > 0 && hi != null) { const { x, body } = phi(); return countRange(lo, hi, [x], body) }
    return and(lo != null && lo > 0 ? q('≥', lo) : null, hi != null ? q('≤', hi) : null)
  })
  if (!bounds.length || bounds.some(b => b === null)) return null
  return or(bounds)
}

function cardinalityEntry(base, range, phi) {
  const formula = cardinalityFormula(phi, frequencySpecs(range))
  return formula ? { ...base, formula } : { ...base, note: 'Holds for any population, so it says nothing.' }
}

// The population of the type (an object type or an objectified fact type)
// has a number of instances in the range.
function typeCardinalityEntry(typeId, range, ctx, deontic = false) {
  return asDeontic(deontic, cardinalityEntry({ key: `${typeId}:card`, elementId: typeId, kind: 'Cardinality', subject: ctx.typeName(typeId) },
    range, () => ({ x: mkVar(typeId), body: truth() })))
}

// The number of distinct objects playing role i of the fact type is in the range.
function roleCardinalityEntry(fact, i, ctx, reading = readingText(fact, ctx)) {
  const r = fact.roles[i]
  const base = { key: `${fact.id}:card:${i}`, elementId: fact.id, kind: `Cardinality (role ${i + 1})`, subject: reading }
  if (!r.objectTypeId) return { ...base, note: 'The role has no player yet.' }
  return asDeontic(r.cardinalityRangeDeontic, cardinalityEntry(base, r.cardinalityRange, () => {
    const xs = fact.roles.map(p => mkVar(p.objectTypeId))
    return { x: xs[i], body: exists(xs.filter((_, j) => j !== i), factAtom(fact.id, xs)) }
  }))
}

// The entry for a selected cardinality range ({ otId } | { factId, roleIndex }
// | { nestedFactId }), or null.
function selectedCardinalityEntry(sel, ctx) {
  const ot = sel.otId ? ctx.otById.get(sel.otId) : null
  if (ot?.cardinalityRange?.length) return typeCardinalityEntry(ot.id, ot.cardinalityRange, ctx, ot.cardinalityRangeDeontic)
  const nested = sel.nestedFactId ? ctx.factById.get(sel.nestedFactId) : null
  if (nested?.cardinalityRange?.length) return typeCardinalityEntry(nested.id, nested.cardinalityRange, ctx, nested.cardinalityRangeDeontic)
  const fact = sel.factId != null ? ctx.factById.get(sel.factId) : null
  if (fact?.roles[sel.roleIndex]?.cardinalityRange?.length) return roleCardinalityEntry(fact, sel.roleIndex, ctx)
  return null
}

// ── Readable labels ──────────────────────────────────────────────────────────

export function readingText(fact, ctx) {
  return readingLabel(fact, (i) => ctx.typeName(fact.roles[i].objectTypeId))
}

const BOUND_FIELDS = { single: ['value'], lower: ['lower'], upper: ['upper'], range: ['lower', 'upper'] }

// The condition a value range puts on a value variable, as v => formula, or
// { error } when the range can't be read under the datatype.
function rangeCondition(range, kindName) {
  const kind = kindName ? VALUE_KINDS[kindName] : null
  for (const [i, spec] of range.entries()) {
    const fields = BOUND_FIELDS[spec.type]
    if (!fields) return { error: `range ${i + 1} has an unknown form` }
    for (const f of fields) {
      const p = parseLiteral(spec[f], kind ?? VALUE_KINDS.string)
      if (p.empty) return { error: `range ${i + 1} has an empty ${f === 'value' ? 'value' : `${f} bound`}` }
      if (p.invalid) return { error: `${String(spec[f]).trim()} is not a valid ${kind.expect}` }
    }
    if (kind?.order === 'none' && spec.type !== 'single')
      return { error: `${kindName} values have no order, so only single values are allowed` }
  }
  const c = (raw) => valueConstant(raw, kindName)
  return {
    cond: (v) => or(range.map(spec => {
      // An open bound (lowerOpen, upperOpen) excludes the bound itself.
      const lo = spec.lowerOpen ? '>' : '≥', hi = spec.upperOpen ? '<' : '≤'
      switch (spec.type) {
        case 'single': return vcmp('≈', v, c(spec.value))
        case 'lower':  return vcmp(lo, v, c(spec.lower))
        case 'upper':  return vcmp(hi, v, c(spec.upper))
        default:       return and(vcmp(lo, v, c(spec.lower)), vcmp(hi, v, c(spec.upper)))
      }
    })),
  }
}

// ∀x̄ (… → the value of x is in the range), or a note. `x` is the variable
// whose value is restricted, `wrap` builds the formula around the condition.
function valueRangeEntry(base, range, typeId, ctx, wrap) {
  const access = valueAccess(typeId, ctx)
  if (!access) return { ...base, note: `No formula yet: ${ctx.typeName(typeId)} has no reference mode, so it has no value to restrict.` }
  const rc = rangeCondition(range, access.kindName)
  if (rc.error) return { ...base, note: `No formula yet: ${rc.error}.` }
  return { ...base, formula: wrap((x) => withValues([{ x, access }], rc.cond)) }
}

function typeValueRangeEntry(type, ctx) {
  const x = mkVar(type.id)
  return asDeontic(type.valueRangeDeontic, valueRangeEntry(
    { key: `${type.id}:vr`, elementId: type.id, kind: 'Value range', subject: ctx.typeName(type.id) },
    type.valueRange, type.id, ctx, (cond) => forall([x], cond(x))))
}

// ∀x (∃ȳ (… x …) → the value of x is in the range), for the value range on
// role i of the fact type.
function roleValueRangeEntry(fact, i, ctx, reading = readingText(fact, ctx)) {
  const r = fact.roles[i]
  const base = { key: `${fact.id}:vr:${i}`, elementId: fact.id,
    kind: `Value range (role ${i + 1})`, subject: reading }
  if (!r.objectTypeId) return { ...base, note: 'The role has no player yet.' }
  const xs = fact.roles.map(p => mkVar(p.objectTypeId))
  return asDeontic(r.valueRangeDeontic, valueRangeEntry(base, r.valueRange, r.objectTypeId, ctx, (cond) =>
    forall([xs[i]], implies(exists(xs.filter((_, j) => j !== i), factAtom(fact.id, xs)), cond(xs[i])))))
}

// ── Internal constraints of one fact type ────────────────────────────────────

function factEntries(fact, ctx, info) {
  const out = []
  const reading = readingText(fact, ctx)
  const arity = fact.roles.length
  const roleVars = () => fact.roles.map(r => mkVar(r.objectTypeId))
  const preferred = new Set((fact.preferredUniqueness ?? []).map(u => [...u].sort().join(',')))

  for (const { roles: u } of (fact.uniqueness ?? [])) {
    const isPreferred = preferred.has([...u].sort().join(','))
    const deontic = !isPreferred && isDeonticUniqueness(fact, u)
    const base = { key: `${fact.id}:uc:${u.join(',')}`, elementId: fact.id,
      kind: isPreferred ? 'Uniqueness (preferred identifier)' : deontic ? 'Uniqueness (deontic)' : 'Uniqueness', subject: reading }
    if (u.length >= arity) {
      out.push({ ...base, note: 'Spans every role, so it holds for any set of facts.' })
      continue
    }
    const xs = roleVars()
    const ys = xs.filter((_, i) => !u.includes(i))
    out.push({ ...base, formula: modal(deontic, forall(xs.filter((_, i) => u.includes(i)), count('≤', 1, ys, factAtom(fact.id, xs)))) })
    if (isPreferred) out.push(...preferredIdentifierEntries(fact, u, reading))
  }
  out.push(...possibleUniqueness(fact, reading, info))

  fact.roles.forEach((r, i) => { if (r.valueRange?.length) out.push(roleValueRangeEntry(fact, i, ctx, reading)) })
  fact.roles.forEach((r, i) => { if (r.cardinalityRange?.length) out.push(roleCardinalityEntry(fact, i, ctx, reading)) })

  fact.roles.forEach((r, i) => {
    if (!r.mandatory) {
      const d = possibleMandatory(fact, i, reading, info)
      if (d) out.push(d)
      return
    }
    const xs = roleVars()
    const deontic = isDeonticMandatory(r)
    out.push({ key: `${fact.id}:mand:${i}`, elementId: fact.id, kind: deontic ? 'Mandatory role (deontic)' : 'Mandatory role',
      subject: reading, formula: modal(deontic, forall([xs[i]], exists(xs.filter((_, j) => j !== i), factAtom(fact.id, xs)))) })
  })

  for (const f of (fact.internalFrequency ?? [])) {
    const base = { key: `${fact.id}:freq:${f.id}`, elementId: fact.id, kind: f.deontic ? 'Frequency (deontic)' : 'Frequency', subject: reading }
    const specs = frequencySpecs(f.range)
    const roles = f.roles ?? []
    const xs = roleVars()
    const formula = specs.length && roles.length < arity
      ? frequencyFormula(xs.filter((_, i) => roles.includes(i)), xs.filter((_, i) => !roles.includes(i)),
          () => factAtom(fact.id, xs), specs)
      : null
    out.push(formula ? { ...base, formula: modal(f.deontic, formula) } : { ...base, note: 'No frequency range is set yet.' })
  }
  return out
}

// A preferred identifier also says that every instance of the identified type
// has exactly one identifying value (combination), written with ∃^{=1}. For an
// internal one, the identified type plays the one role outside u; for a nested
// entity type the identification comes from the nesting itself. When an
// explicit uniqueness or mandatory constraint already gives one half, only the
// other half (at most one, or at least one) is added.
function preferredIdentifierEntries(fact, u, reading) {
  const others = fact.roles.map((_, i) => i).filter(i => !u.includes(i))
  if (others.length !== 1 || (fact.objectified && fact.objectifiedKind !== 'value')) return []
  const e = others[0]
  const atMost = !(fact.uniqueness ?? []).some(v => v.roles.length === 1 && v.roles[0] === e)
  const atLeast = !fact.roles[e].mandatory || isDeonticMandatory(fact.roles[e])
  if (!atMost && !atLeast) return []
  const xs = fact.roles.map(r => mkVar(r.objectTypeId))
  const ys = xs.filter((_, i) => i !== e)
  const atom = factAtom(fact.id, xs)
  const [label, body] = atMost && atLeast ? ['exactly one', count('=', 1, ys, atom)]
    : atMost ? ['at most one', count('≤', 1, ys, atom)]
    : ['at least one', exists(ys, atom)]
  return [{ elementId: fact.id, subject: reading, key: `${fact.id}:pi:${u.join(',')}`,
    kind: `Preferred identifier (${label} identifier)`, formula: forall([xs[e]], body) }]
}

// The formula of a constraint with its modality: O(φ) for a deontic one.
const modal = (deontic, phi) => (deontic ? obligatory(phi) : phi)

// ── External constraints ─────────────────────────────────────────────────────

// A deontic external constraint: each of its formulas becomes O(φ).
function deonticEntries(c, e) { return asDeontic(c.deontic, e) }

// The entries of one external or formula constraint (a ring constraint has
// one per ring type), as formalise gives them.
export function constraintEntries(c, state, ctx) {
  const e = deonticEntries(c, isFormulaConstraint(c) ? formulaConstraintEntry(c, state, ctx) : constraintEntry(c, ctx))
  return Array.isArray(e) ? e : [e]
}

// Entries (one or an array) made deontic when the flag is set.
function asDeontic(deontic, e) {
  if (!deontic) return e
  const wrap = (x) => ({ ...x, kind: `${x.kind} (deontic)`, ...(x.formula ? { formula: obligatory(x.formula) } : {}) })
  return Array.isArray(e) ? e.map(wrap) : wrap(e)
}

export function constraintEntry(c, ctx) {
  const entry = { key: c.id, elementId: c.id, kind: CONSTRAINT_LABELS[c.constraintType] ?? c.constraintType,
    subject: c.name || c.label || '' }
  const seqs = c.sequences ?? []
  if (seqs.length === 0) return { ...entry, note: 'No role sequences yet.' }
  const compiled = seqs.map((s, i) => compileQuery(c.queries?.[i], s, ctx))
  const bad = compiled.find(q => q.error)
  if (bad) return { ...entry, note: `No formula yet: ${bad.error}.` }

  const typeOf = (q, i) => q.outTypes[i] ?? null
  const shared = (q) => q.outTypes.map(t => mkVar(t))
  const sameArity = compiled.every(q => q.arity === compiled[0].arity)

  switch (c.constraintType) {
    case 'inclusiveOr':
    case 'exclusiveOr': {
      const t = mkVar(c.targetObjectTypeId ?? typeOf(compiled[0], 0) ?? compiled[0].targetType)
      const Q = (q) => q.arity >= 1 ? q.build({ outVars: [t] }) : q.build({ targetVar: t })
      const disj = or(compiled.map(Q))
      if (c.constraintType === 'inclusiveOr') return { ...entry, formula: forall([t], disj) }
      const pairs = []
      for (let i = 0; i < compiled.length; i++)
        for (let j = i + 1; j < compiled.length; j++)
          pairs.push(not(and(Q(compiled[i]), Q(compiled[j]))))
      return { ...entry, formula: forall([t], and(disj, ...pairs)) }
    }
    case 'exclusion':
    case 'equality':
    case 'subset': {
      if (!sameArity) return { ...entry, note: 'The role sequences have different lengths.' }
      const xs = shared(compiled[0])
      const Q = (q) => q.build({ outVars: xs })
      if (c.constraintType === 'subset') {
        if (compiled.length < 2) return { ...entry, note: 'A subset constraint needs two role sequences.' }
        return { ...entry, formula: forall(xs, implies(Q(compiled[0]), Q(compiled[1]))) }
      }
      const parts = []
      for (let i = 0; i < compiled.length; i++)
        for (let j = i + 1; j < compiled.length; j++) {
          if (c.constraintType === 'exclusion') parts.push(not(and(Q(compiled[i]), Q(compiled[j]))))
          else if (i === 0) parts.push(iff(Q(compiled[0]), Q(compiled[j])))
        }
      if (parts.length === 0) return { ...entry, note: 'It needs at least two role sequences.' }
      return { ...entry, formula: forall(xs, and(parts)) }
    }
    case 'uniqueness':
    case 'frequency': {
      const q = compiled[0]
      if (!q.targetType) return { ...entry, note: 'No formula yet: its join path has no target object type.' }
      const xs = shared(q)
      const t = mkVar(q.targetType)
      const phi = () => q.build({ outVars: xs, targetVar: t })
      if (c.constraintType === 'uniqueness' && c.outerJoin) return outerJoinEntries(c, seqs[0], q, entry, ctx)
      if (c.constraintType === 'uniqueness') {
        const kind = c.isPreferredIdentifier ? 'External uniqueness (preferred identifier)' : entry.kind
        const main = { ...entry, kind, formula: forall(xs, count('≤', 1, [t], phi())) }
        if (!c.isPreferredIdentifier) return main
        // Every instance of the target has exactly one identifying combination.
        return [main,
          { ...entry, key: `${c.id}:exactlyOne`, kind: 'Preferred identifier (exactly one identifying combination)',
            formula: forall([t], count('=', 1, xs, phi())) }]
      }
      const specs = frequencySpecs(c.frequency)
      const formula = specs.length ? frequencyFormula(xs, [t], phi, specs) : null
      return formula ? { ...entry, formula } : { ...entry, note: 'No frequency range is set yet.' }
    }
    case 'ring':
      return ringEntries(c, compiled[0], entry)
    case 'valueComparison': {
      const q = compiled[0]
      if (q.arity !== 2) return { ...entry, note: 'A value comparison needs two roles.' }
      const op = VALUE_OP[c.operator ?? '='] ?? c.operator
      const e = { ...entry, kind: `${entry.kind} (${op})` }
      const access = q.outTypes.map(t => valueAccess(t, ctx))
      const noValue = q.outTypes.find((t, i) => !access[i])
      if (noValue !== undefined)
        return { ...e, note: `No formula yet: ${ctx.typeName(noValue)} has no reference mode, so it has no value to compare.` }
      const [k0, k1] = access.map(a => a.kindName)
      if (k0 && k1 && k0 !== k1)
        return { ...e, note: `No formula yet: the values have different datatypes (${k0} and ${k1}).` }
      const kind = VALUE_KINDS[k0 ?? k1]
      if (kind?.order === 'none' && op !== '≈' && op !== '≉')
        return { ...e, note: `No formula yet: ${k0 ?? k1} values have no order, so only ≈ and ≉ apply.` }
      const vs = shared(q)
      const t = q.targetType ? mkVar(q.targetType) : null
      return { ...e,
        formula: forall([...(t ? [t] : []), ...vs], implies(q.build({ outVars: vs, targetVar: t }),
          withValues(vs.map((x, i) => ({ x, access: access[i] })), (v0, v1) => vcmp(op, v0, v1)))) }
    }
    default:
      return { ...entry, note: 'This constraint type has no formula yet.' }
  }
}

// An external uniqueness constraint read with outer joins (Halpin & Morgan
// 2024, sec. 10.1; drawn with an "o" through the bar): an object that lacks
// an optional part of the combination counts as having "no value" there, and
// two objects with no value in the same parts must differ elsewhere. The
// positions fall into groups that share nothing but the target
// (outerJoinGroups); for each set S of optional groups there is one formula:
// per combination of the other groups, at most one object has it and has no
// value in the groups of S. S = ∅ gives the ordinary (inner-join) formula.
function outerJoinEntries(c, seq, q, entry, ctx) {
  const rule = queryRule(c.queries?.[0], seq, ctx)
  const oj = outerJoinGroups(rule, ctx)
  if (oj.error) return { ...entry, note: `No outer-join formula: ${oj.error}.` }
  if (!oj.groups.some(g => g.mandatory))
    return { ...entry, note: 'No outer-join formula: none of its roles is mandatory for the target.' }
  const typing = queryTyping(rule, ctx)
  const label = c.isPreferredIdentifier ? 'External uniqueness (preferred identifier, outer join)' : 'External uniqueness (outer join)'
  const xs = q.outTypes.map(mkVar)
  const t = mkVar(q.targetType)
  const varsFor = (posVars, tv) => new Map([...rule.free.map((f, i) => [f.id, posVars[i]]), [rule.target.id, tv]])
  // P_G(xs, t): the group's part of the query.
  const part = (g, posVars, tv) => ruleBodyFormula(g.body, varsFor(posVars, tv), ctx, typing)
  const filter = (tv) => (oj.filter ? ruleBodyFormula(oj.filter, varsFor([], tv), ctx, typing) : null)
  // ∃ys P_G(ys, t), with fresh variables for the group's positions.
  const hasPart = (g, tv) => {
    const ys = q.outTypes.map(mkVar)
    return exists(g.positions.map(i => ys[i]), part(g, ys, tv))
  }
  const optional = oj.groups.filter(g => !g.mandatory)
  const entries = []
  for (let mask = 0; mask < (1 << optional.length); mask++) {
    const absent = optional.filter((_, i) => mask & (1 << i))
    const present = oj.groups.filter(g => !absent.includes(g))
    const free = present.flatMap(g => g.positions).sort((a, b) => a - b).map(i => xs[i])
    const body = and(filter(t), ...present.map(g => part(g, xs, t)), ...absent.map(g => not(hasPart(g, t))))
    const which = absent.map(g => g.positions.map(i => i + 1).join('+')).join(', ')
    entries.push({ ...entry, key: mask ? `${c.id}:oj:${mask}` : c.id,
      kind: mask ? `${label}: no value at position ${which}` : label,
      formula: forall(free, count('≤', 1, [t], body)) })
  }
  if (c.isPreferredIdentifier) {
    // Every instance of the target has one value in each mandatory group and
    // at most one in each optional group.
    const t2 = mkVar(q.targetType)
    const one = (g) => {
      const ys = q.outTypes.map(mkVar)
      return count(g.mandatory ? '=' : '≤', 1, g.positions.map(i => ys[i]), part(g, ys, t2))
    }
    entries.push({ ...entry, key: `${c.id}:exactlyOne`, kind: 'Preferred identifier (one identifying combination, outer join)',
      formula: forall([t2], oj.filter ? implies(filter(t2), and(oj.groups.map(one))) : and(oj.groups.map(one))) })
  }
  return entries
}

function ringEntries(c, q, entry) {
  if (q.arity !== 2) return [{ ...entry, note: 'A ring constraint needs two roles.' }]
  const types = c.ringTypes ?? []
  if (types.length === 0) return [{ ...entry, note: 'No ring properties are selected yet.' }]
  const T = q.outTypes[0]
  const R = (a, b) => q.build({ outVars: [a, b] })
  // [TC_{v,w} R(v, w)](s, t), with fresh bound variables v, w.
  const closure = (s, t) => {
    const [v, w] = [mkVar(T), mkVar(T)]
    return tc([v, w], R(v, w), [s, t])
  }
  return types.map(rt => {
    const e = { ...entry, key: `${c.id}:${rt}`, kind: `Ring (${RING_LABELS[rt] ?? rt})` }
    const [x, y, z] = [mkVar(T), mkVar(T), mkVar(T)]
    switch (rt) {
      case 'irreflexive':      return { ...e, formula: forall([x], not(R(x, x))) }
      case 'reflexive':        return { ...e, formula: forall([x, y], implies(R(x, y), R(x, x))) }
      case 'purely-reflexive': return { ...e, formula: forall([x, y], implies(R(x, y), cmp('=', x, y))) }
      case 'asymmetric':       return { ...e, formula: forall([x, y], implies(R(x, y), not(R(y, x)))) }
      case 'symmetric':        return { ...e, formula: forall([x, y], implies(R(x, y), R(y, x))) }
      case 'antisymmetric':    return { ...e, formula: forall([x, y], implies(and(R(x, y), cmp('≠', x, y)), not(R(y, x)))) }
      case 'transitive':       return { ...e, formula: forall([x, y, z], implies(and(R(x, y), R(y, z)), R(x, z))) }
      case 'intransitive':     return { ...e, formula: forall([x, y, z], implies(and(R(x, y), R(y, z)), not(R(x, z)))) }
      case 'acyclic':          return { ...e, formula: forall([x], not(closure(x, x))) }
      case 'strongly-intransitive':
        return { ...e, formula: forall([x, y, z], implies(and(R(x, y), closure(y, z)), not(R(x, z)))) }
      default:                 return { ...e, note: 'This ring property has no formula yet.' }
    }
  })
}

// ── Subtype edges ────────────────────────────────────────────────────────────

// Every instance of the subtype is an instance of the supertype:
// ∀Manager Person(Manager).
function subtypeEntry(st, ctx) {
  const x = mkVar(st.subId)
  return { key: st.id, elementId: st.id, kind: 'Subtype',
    subject: `${ctx.typeName(st.subId)} is a ${ctx.typeName(st.superId)}`,
    formula: forall([x], typeAtom(st.superId, x)) }
}

// ── Implicit constraints ─────────────────────────────────────────────────────
//
// Two kinds of constraint that no shape on the diagram shows, listed only on
// request: the entity-type roots of the subtype hierarchies are pairwise disjoint, and an
// instance of a type that is not independent plays at least one role (other
// than being identified by its preferred identifier).

// Every type: object types and nested entity types (objectified fact types).
function allTypes(state) {
  return [
    ...(state.objectTypes ?? []).map(o => ({ id: o.id, kind: o.kind, independent: isIndependentType(o, state.schemas) })),
    ...(state.facts ?? []).filter(f => f.objectified).map(f => ({
      id: f.id, kind: f.objectifiedKind === 'value' ? 'nestedValue' : 'nested', independent: !!f.isIndependent })),
  ]
}


export function implicitEntries(state, ctx, typeIds) {
  const types = allTypes(state)
  const subtypes = state.subtypes ?? []
  const supersOf = (id) => subtypes.filter(st => st.subId === id).map(st => st.superId)

  // Subtype hierarchies: connected components of the subtype graph.
  const comp = new Map()
  const find = (n) => { while (comp.get(n) !== n) n = comp.get(n); return n }
  for (const t of types) comp.set(t.id, t.id)
  for (const st of subtypes) if (comp.has(st.subId) && comp.has(st.superId)) comp.set(find(st.subId), find(st.superId))
  const ancestors = (id) => {
    const seen = new Set(), todo = [id]
    while (todo.length) for (const s of supersOf(todo.pop())) if (!seen.has(s)) { seen.add(s); todo.push(s) }
    return seen
  }

  // Disjointness: every pair of distinct entity-type roots that the scope
  // touches. Value types are left out: their disjointness from each other and
  // from entity types does not depend on the schema.
  const rootIds = []
  for (const t of types) {
    if (t.kind !== 'entity' && t.kind !== 'nested') continue
    if (supersOf(t.id).length) continue
    const inScope = [...typeIds].some(id => comp.has(id) && find(id) === find(t.id))
    if (inScope) rootIds.push(t.id)
  }
  const disjointness = []
  for (let i = 0; i < rootIds.length; i++)
    for (let j = i + 1; j < rootIds.length; j++) {
      const [a, b] = [rootIds[i], rootIds[j]]
      const x = mkVar(a)
      disjointness.push({ key: `disj:${a}:${b}`, elementId: a, kind: 'Disjoint roots',
        subject: `${ctx.typeName(a)} and ${ctx.typeName(b)}`, formula: forall([x], not(typeAtom(b, x))) })
    }

  // Participation: one disjunct for every role an instance of T can play,
  // in a stored fact type (a fully derived one's facts come from the stored
  // ones; a TC* or a negation would hold for every instance).
  const identified = identifiedRoles(state)
  const participation = []
  for (const t of types) {
    if (!typeIds.has(t.id) || t.independent || t.kind === 'nestedValue') continue
    // A derived type whose rule has its subject play a role (outside the
    // identifier) participates by its rule: nothing to say.
    if (derivedPlays(state, t.id, identified)) continue
    const up = ancestors(t.id)
    const x = mkVar(t.id)
    const disjuncts = []
    for (const f of (state.facts ?? [])) {
      if (f.derivation === 'derived') continue
      f.roles.forEach((r, i) => {
        const p = r.objectTypeId
        if (!p || !comp.has(p) || find(p) !== find(t.id) || identified.has(`${f.id}:${i}`)) return
        const xs = f.roles.map((ro, j) => (j === i ? x : mkVar(ro.objectTypeId)))
        const atom = factAtom(f.id, xs)
        const body = p === t.id || up.has(p) ? atom : and(typeAtom(p, x), atom)
        disjuncts.push(exists(xs.filter((_, j) => j !== i), body))
      })
    }
    const base = { key: `part:${t.id}`, elementId: t.id, kind: 'Participation (not independent)', subject: ctx.typeName(t.id) }
    participation.push(disjuncts.length
      ? { ...base, formula: forall([x], or(disjuncts)) }
      : { ...base, note: 'It plays no role outside its preferred identifier, so its population must be empty.' })
  }
  return { disjointness, participation }
}

// Whether a fully derived type's rule says its subject plays a role outside
// the identifier: a fact atom of the subject in its positive part (under ∃
// and ∧ only).
function derivedPlays(state, typeId, identified) {
  const ot = (state.objectTypes ?? []).find(o => o.id === typeId)
  if (ot?.derivation !== 'derived' || !ot.derivationRule) return false
  const go = (n) => {
    if (!n || typeof n !== 'object') return false
    if (n.t === 'exists') return go(n.body)
    if (n.t === 'and') return (n.args ?? []).some(go)
    if (n.t !== 'fact' || String(n.factId).includes('_il_')) return false
    return (n.args ?? []).some((a, i) => a === 'subject' && !identified.has(`${n.factId}:${i}`))
  }
  return go(ot.derivationRule)
}

// ── Default verbalisation: constraints that are not there ────────────────────
//
// As NORMA does, the Constraints tab can say what the schema allows because a
// constraint is missing: "It is possible that some Person does not live in
// any City." factEntries lists them where the constraint would have been,
// marked possible: true. Only mandatory role and internal uniqueness
// constraints get one:
//   mandatory   every role that is not mandatory, explicitly or implied: an
//               identified role (preferred identifier) or the only role a
//               type that is not independent plays (implicit participation);
//   uniqueness  the maximal sets of roles, short of all of them, that contain
//               no uniqueness constraint's roles (a superset of one is
//               implied by it); an identified role counts as unique.
// Fully derived fact types get none. Each entry's formula is ◇X, X the
// counterexample of the missing constraint (verbalisation/negative.js).

// What the defaults need to know of the whole schema.
export function defaultsInfo(state) {
  const identified = identifiedRoles(state)
  return { identified, onlyRole: implicitlyMandatoryRoles(state, identified) }
}

const hasDefaults = (fact) => fact.derivation !== 'derived' && fact.roles.every(r => r.objectTypeId)

// The missing uniqueness constraints of a fact type, maximal ones only.
function possibleUniqueness(fact, reading, info) {
  const n = fact.roles.length
  if (!info || n < 2 || !hasDefaults(fact)) return []
  const isIdentified = (i) => info.identified.has(`${fact.id}:${i}`)
  const ucs = [...(fact.uniqueness ?? []).map(u => u.roles), ...fact.roles.map((_, i) => i).filter(isIdentified).map(i => [i])]
  const missing = []
  for (let mask = 1; mask < (1 << n) - 1; mask++) {
    const set = fact.roles.map((_, i) => i).filter(i => mask & (1 << i))
    if (!ucs.some(u => u.every(i => set.includes(i)))) missing.push(set)
  }
  return missing
    .filter(set => !missing.some(t => t.length > set.length && set.every(i => t.includes(i))))
    .map(set => {
      const v = fact.roles.map(r => mkVar(r.objectTypeId))
      return { key: `${fact.id}:possible:uc:${set.join(',')}`, elementId: fact.id, kind: 'Possible (roles not unique)',
        subject: reading, possible: true, formula: possible(forall(v.filter((_, i) => set.includes(i)),
          count('≤', 1, v.filter((_, i) => !set.includes(i)), factAtom(fact.id, v)))) }
    })
}

// The default verbalisation of role i when it is not mandatory, or null.
function possibleMandatory(fact, i, reading, info) {
  if (!info || !hasDefaults(fact)) return null
  const key = `${fact.id}:${i}`
  if (fact.roles[i].mandatory || info.identified.has(key) || info.onlyRole.has(key)) return null
  const v = fact.roles.map(r => mkVar(r.objectTypeId))
  return { key: `${fact.id}:possible:mand:${i}`, elementId: fact.id, kind: 'Possible (role not mandatory)',
    subject: reading, possible: true, formula: possible(forall([v[i]], exists(v.filter((_, j) => j !== i), factAtom(fact.id, v)))) }
}

// ◇X for the constraint φ that is missing, X its counterexample.
const possible = (phi) => ({ t: 'possible', arg: counterexample(phi) })

// "factId:roleIndex" of the roles implicitly mandatory because their player
// is not independent and plays no other role (see implicitEntries).
function implicitlyMandatoryRoles(state, identified) {
  // Subtype hierarchies as connected components (as in implicitEntries), and
  // the roles played within each, so this is linear in the schema's size.
  const comp = new Map()
  const find = (n) => { while (comp.get(n) !== n) n = comp.get(n); return n }
  const types = allTypes(state)
  for (const t of types) comp.set(t.id, t.id)
  for (const st of (state.subtypes ?? [])) if (comp.has(st.subId) && comp.has(st.superId)) comp.set(find(st.subId), find(st.superId))
  const played = new Map()
  for (const f of (state.facts ?? [])) f.roles.forEach((r, i) => {
    if (!r.objectTypeId || !comp.has(r.objectTypeId) || identified.has(`${f.id}:${i}`)) return
    const root = find(r.objectTypeId)
    if (!played.has(root)) played.set(root, [])
    played.get(root).push({ f, i, p: r.objectTypeId })
  })
  const out = new Set()
  for (const t of types) {
    if (t.independent || t.kind === 'nestedValue') continue
    const roles = played.get(find(t.id)) ?? []
    if (roles.length === 1 && roles[0].p === t.id) out.add(`${roles[0].f.id}:${roles[0].i}`)
  }
  return out
}

// The semantics of nesting fact type f(A, B, C) as entity type D with implied
// links g1(D, A), g2(D, B), g3(D, C):
//   every f fact is represented by exactly one D,
//   every D combination of linked values is an f fact,
//   every D links exactly one combination of values.
export function impliedLinkEntries(fact, ctx) {
  const reading = readingText(fact, ctx)
  const base = { elementId: fact.id, subject: `${ctx.typeName(fact.id)} nests ${reading}` }
  const links = fact.roles.map((_, i) => ctx.linkById.get(`${fact.id}_il_${i}`))
  if (links.some(l => !l) || fact.roles.some(r => !r.objectTypeId))
    return [{ ...base, key: `${fact.id}:il`, kind: 'Link fact types', note: 'Not every role has a player and a link fact type yet.' }]
  const xs = () => fact.roles.map(r => mkVar(r.objectTypeId))
  const linked = (d, vs) => and(links.map((l, i) => factAtom(l.id, [d, vs[i]])))
  const out = []
  {
    const vs = xs(), d = mkVar(fact.id)
    out.push({ ...base, key: `${fact.id}:il:represented`, kind: 'Implied links (each fact has exactly one nesting instance)',
      formula: forall(vs, implies(factAtom(fact.id, vs), count('=', 1, [d], linked(d, vs)))) })
  }
  {
    const vs = xs(), d = mkVar(fact.id)
    out.push({ ...base, key: `${fact.id}:il:sound`, kind: 'Implied links (linked values form a fact)',
      formula: forall(vs, implies(exists([d], linked(d, vs)), factAtom(fact.id, vs))) })
  }
  {
    const vs = xs(), d = mkVar(fact.id)
    out.push({ ...base, key: `${fact.id}:il:combination`, kind: 'Implied links (each nesting instance links exactly one combination)',
      formula: forall([d], count('=', 1, vs, linked(d, vs))) })
  }
  return out
}

// ── Scope: which constraints belong to the current selection ─────────────────

// The names that elements of more than one schema carry.
export function sharedNames(items, nameOf) {
  const where = new Map()
  for (const x of items) {
    const n = nameOf(x)
    if (n) where.set(n, (where.get(n) ?? new Set()).add(x.schemaId))
  }
  return new Set([...where].filter(([, ids]) => ids.size > 1).map(([n]) => n))
}

// A type's name as one word in formulas: the words of a name with spaces
// are joined, each after the first starting with a capital ("Staff member"
// → StaffMember).
export const compactName = (name) => (name ?? '').trim().split(/\s+/)
  .map((w, i) => i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1)).join('')

export function makeContext(state) {
  const objectTypes = state.objectTypes ?? []
  const facts = state.facts ?? []
  const otById = new Map(objectTypes.map(o => [o.id, o]))
  const factById = new Map(facts.map(f => [f.id, f]))
  // A view mapping reads two schemas (state.schemaRoles: schema id → 'source'
  // | 'target'); a name that occurs in both is followed by that word.
  const roles = state.schemaRoles ?? null
  const bare = (p) => compactName(p?.name || p?.objectifiedName || '')
  const shared = roles ? sharedNames([...objectTypes, ...facts.filter(f => f.objectified)], bare) : null
  // A name that one schema has in two or more namespaces (the merger's
  // Customer of company A and of company B) is qualified: prefix:Name in
  // formulas, "Name (label)" in sentences (docs/logic/namespaces.tex).
  const nsNames = new Map()
  if ((state.namespaces?.length ?? 0) > 1) {
    for (const p of [...objectTypes, ...facts.filter(f => f.objectified)]) {
      const n = bare(p)
      if (!n) continue
      const k = `${p.schemaId}\u0000${n}`
      nsNames.set(k, (nsNames.get(k) ?? new Set()).add(namespaceOf(state, p)?.id))
    }
  }
  const nsQualifier = (p) => {
    if (!p || !nsNames.size) return null
    const n = bare(p)
    return n && nsNames.get(`${p.schemaId}\u0000${n}`)?.size > 1 ? namespaceOf(state, p) : null
  }
  const typeName = (id) => {
    const p = otById.get(id) ?? factById.get(id)
    const name = bare(p)
    if (name && shared?.has(name) && roles[p.schemaId]) return `${name} (${roles[p.schemaId]})`
    const ns = nsQualifier(p)
    if (ns) return `${ns.prefix}:${name}`
    return name || 'Thing'
  }
  // Sentences write names as the schema's name display setting says (NORMA's
  // object type name display), spaces kept; a reference mode value type is
  // written as the entity type's name and the reference mode's.
  const style = state.objectTypeNameDisplay ?? 'asIs'
  let refModeOf = null
  const sentenceName = (id) => {
    const p = otById.get(id) ?? factById.get(id)
    const raw = (p?.name || p?.objectifiedName || '').trim()
    if (!raw) return 'Thing'
    let refMode = null
    if (style !== 'asIs' && p.kind === 'value') {
      if (!refModeOf) {
        refModeOf = new Map()
        for (const e of objectTypes) {
          if (e.kind !== 'entity') continue
          const rm = findRefModeOf(e, facts, objectTypes)
          if (rm && !refModeOf.has(rm.vtId)) refModeOf.set(rm.vtId, e.name ?? '')
        }
      }
      const entity = refModeOf.get(id)
      if (entity && raw.length > entity.length && raw.startsWith(entity)) {
        const mode = raw.slice(entity.length).replace(/^[\s_-]+/, '')
        if (mode) refMode = { entity, mode }
      }
    }
    const name = styleName(raw, style, state.removeNameCharacters ?? undefined, refMode)
    if (shared?.has(bare(p)) && roles[p.schemaId]) return `${name} (${roles[p.schemaId]})`
    const ns = nsQualifier(p)
    if (ns) return `${name} (${ns.label})`
    return name
  }
  // The implied link fact types of nested fact types, as fact-like objects:
  // roles [nested entity type, player of the base role], read "D involves A".
  const linkById = new Map()
  for (const f of facts) {
    if (!f.objectified) continue
    for (const il of (f.implicitLinks ?? [])) {
      const id = `${f.id}_il_${il.roleIndex}`
      linkById.set(id, { id, roles: [{ objectTypeId: f.id }, { objectTypeId: f.roles[il.roleIndex]?.objectTypeId }],
        readingParts: il.readingParts ?? ['', 'involves', ''], alternativeReadings: il.alternativeReadings ?? [], lexicon: il.lexicon })
    }
  }
  return {
    otById, factById, linkById, typeName, sentenceName,
    // The language the names and readings are in (see store/viewLanguage.js).
    liveLanguage: state.viewLanguage ?? 'en',
    schema: { facts, objectTypes, subtypes: state.subtypes ?? [], constraints: state.constraints ?? [] },
    subtypeById: new Map((state.subtypes ?? []).map(s => [s.id, s])),
  }
}

function constraintFactIds(c) {
  if (isFormulaConstraint(c)) return formulaElements(c.rule).facts
  const ids = new Set()
  for (const seq of (c.sequences ?? []))
    for (const m of seq) if (m.kind === 'role' && m.factId) ids.add(m.factId.split('_il_')[0])
  return ids
}

// Returns the formulas for the selected part of the active diagram (or, when
// nothing is selected, for the whole diagram, or for the whole schema when
// wholeSchema is set), as a list of entries:
//   { key, elementId, kind, subject, formula? , note? }
export function formalise(state, { wholeSchema = false } = {}) {
  const ctx = makeContext(state)

  // A selected value range shows just its own formula.
  const vr = state.selectedValueRange
  if (vr) {
    const ot = vr.otId ? ctx.otById.get(vr.otId) : null
    const fact = vr.factId != null ? ctx.factById.get(vr.factId) : null
    const entry = ot?.valueRange?.length ? typeValueRangeEntry(ot, ctx)
      : fact?.roles[vr.roleIndex]?.valueRange?.length ? roleValueRangeEntry(fact, vr.roleIndex, ctx)
      : null
    const typeId = ot?.id ?? fact?.roles[vr.roleIndex]?.objectTypeId
    const implicit = implicitEntries(state, ctx, new Set(typeId ? [typeId] : []))
    implicit.impliedLinks = []
    return { entries: entry ? [entry] : [], implicit, ctx, scope: 'selection' }
  }
  // So does a selected cardinality range.
  const cr = state.selectedCardinalityRange
  if (cr) {
    const entry = selectedCardinalityEntry(cr, ctx)
    const typeId = cr.otId ?? cr.nestedFactId ?? ctx.factById.get(cr.factId)?.roles[cr.roleIndex]?.objectTypeId
    const implicit = implicitEntries(state, ctx, new Set(typeId ? [typeId] : []))
    implicit.impliedLinks = []
    return { entries: entry ? [entry] : [], implicit, ctx, scope: 'selection' }
  }
  const constraints = (state.constraints ?? []).filter(c => SEQUENCE_TYPES.has(c.constraintType) || isFormulaConstraint(c))

  const selected = new Set(state.multiSelectedIds ?? [])
  if (state.selectedId) selected.add(state.selectedId.split('_il_')[0])
  for (const s of [state.selectedMandatoryDot, state.selectedUniqueness, state.selectedInternalFrequency])
    if (s?.factId) selected.add(s.factId)

  const subtypes = state.subtypes ?? []
  let factIds, otIds, constraintIds, subtypeIds
  if (selected.size === 0 && wholeSchema) {
    factIds = new Set(ctx.factById.keys())
    otIds = new Set()
    subtypeIds = new Set(subtypes.map(st => st.id))
    constraintIds = new Set(constraints.map(c => c.id))
  } else if (selected.size === 0) {
    const diagram = (state.diagrams ?? []).find(d => d.id === state.activeDiagramId)
    const onDiagram = new Set((diagram?.occurrences ?? []).map(o => o.schemaElementId))
    subtypeIds = new Set(diagram?.subtypeOccurrences
      ?? subtypes.filter(st => onDiagram.has(st.subId) && onDiagram.has(st.superId)).map(st => st.id))
    factIds = new Set([...ctx.factById.keys()].filter(id => onDiagram.has(id)))
    otIds = new Set()
    for (const co of (diagram?.constraintOccurrences ?? [])) onDiagram.add(co.schemaConstraintId)
    constraintIds = new Set(constraints.filter(c => {
      if (onDiagram.has(c.id)) return true
      const fs = constraintFactIds(c)
      return fs.size > 0 && [...fs].every(id => factIds.has(id))
    }).map(c => c.id))
  } else {
    factIds = new Set([...selected].filter(id => ctx.factById.has(id)))
    otIds = new Set([...selected].filter(id => ctx.otById.has(id)))
    subtypeIds = new Set(subtypes.filter(st =>
      selected.has(st.id) || (selected.has(st.subId) && selected.has(st.superId))).map(st => st.id))
    constraintIds = new Set(constraints.filter(c => {
      if (selected.has(c.id)) return true
      const fs = constraintFactIds(c)
      return fs.size > 0 && [...fs].every(id => factIds.has(id))
    }).map(c => c.id))
  }

  // Types in scope for the implicit constraints: all of them, those on the
  // diagram, or the selected ones and the players of the selected fact types.
  const typeIds = new Set(otIds)
  if (selected.size === 0 && wholeSchema) {
    for (const t of allTypes(state)) typeIds.add(t.id)
  } else if (selected.size === 0) {
    const diagram = (state.diagrams ?? []).find(d => d.id === state.activeDiagramId)
    for (const o of (diagram?.occurrences ?? []))
      if (ctx.otById.has(o.schemaElementId) || ctx.factById.get(o.schemaElementId)?.objectified) typeIds.add(o.schemaElementId)
  }
  for (const id of factIds) {
    const f = ctx.factById.get(id)
    if (f.objectified) typeIds.add(id)
    for (const r of f.roles) if (r.objectTypeId) typeIds.add(r.objectTypeId)
  }

  const entries = subtypes.filter(st => subtypeIds.has(st.id)).map(st => subtypeEntry(st, ctx))
  // Derivation rules of the derived and semi-derived subtypes in scope.
  for (const ot of (state.objectTypes ?? [])) {
    if (isDerived(ot) && (selected.size ? otIds.has(ot.id) : typeIds.has(ot.id))) entries.push(derivationEntry(ot, state, ctx))
  }
  // Value ranges of the value types in scope, or of the selected ones.
  for (const ot of (state.objectTypes ?? [])) {
    if (ot.kind !== 'value' || !ot.valueRange?.length) continue
    if (selected.size ? otIds.has(ot.id) : typeIds.has(ot.id)) entries.push(typeValueRangeEntry(ot, ctx))
  }
  // Cardinality ranges of the object types and nested entity types in scope.
  for (const t of [...(state.objectTypes ?? []), ...(state.facts ?? []).filter(f => f.objectified)]) {
    if (!t.cardinalityRange?.length) continue
    const inScope = selected.size ? otIds.has(t.id) || factIds.has(t.id) : typeIds.has(t.id)
    if (inScope) entries.push(typeCardinalityEntry(t.id, t.cardinalityRange, ctx, t.cardinalityRangeDeontic))
  }
  const info = defaultsInfo(state)
  for (const fact of (state.facts ?? [])) {
    if (factIds.has(fact.id)) {
      if (isDerivedFact(fact)) entries.push(...factDerivationEntries(fact, state, ctx))
      entries.push(...factEntries(fact, ctx, info))
      continue
    }
    // A selected object type brings the mandatory roles it plays.
    if (otIds.size) entries.push(...factEntries(fact, ctx).filter(e =>
      e.key.startsWith(`${fact.id}:mand:`) && otIds.has(fact.roles[Number(e.key.split(':').pop())]?.objectTypeId)))
  }
  for (const c of constraints) {
    if (!constraintIds.has(c.id)) continue
    const e = deonticEntries(c, isFormulaConstraint(c) ? formulaConstraintEntry(c, state, ctx) : constraintEntry(c, ctx))
    entries.push(...(Array.isArray(e) ? e : [e]))
  }
  const implicit = implicitEntries(state, ctx, typeIds)
  implicit.impliedLinks = (state.facts ?? [])
    .filter(f => factIds.has(f.id) && f.objectified && f.objectifiedKind !== 'value')
    .flatMap(f => impliedLinkEntries(f, ctx))
  return { entries, implicit, ctx,
    scope: selected.size ? 'selection' : wholeSchema ? 'schema' : 'diagram' }
}
