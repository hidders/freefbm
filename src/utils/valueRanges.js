// Value ranges: whether a value is in one, and the intersection of two (a
// column with two CHECKs on its values, as Rmap writes for a value type's
// range and a role's). A range is a list of specs, any of which a value may
// satisfy: { type: 'single', value }, { type: 'lower'|'upper'|'range',
// lower, upper, lowerOpen, upperOpen }.

import { parseLiteral } from './datatypeValues.js'


/**
 * Compare two literals as values of the given value kind (see datatypeValues.js),
 * so the order is the order of the values, not of their strings.
 * Returns a negative number if a < b, positive if a > b, 0 if equal, or NaN
 * when comparison is impossible (unparseable, incomparable or unordered values,
 * empty values, etc.). Equality is decided even for unordered kinds.
 */
export function compareValues(a, b, kind) {
  if (a === '' || b === '' || a == null || b == null) return NaN

  if (kind) {
    const pa = parseLiteral(a, kind), pb = parseLiteral(b, kind)
    if (!('value' in pa) || !('value' in pb)) return NaN
    if (kind.equal(pa.value, pb.value)) return 0
    return kind.compare(pa.value, pb.value)
  }

  // No declared type: try numeric first, then lexicographic
  const na = Number(a); const nb = Number(b)
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
  return a.localeCompare(b)
}

/** True when the spec's constraint is trivially satisfied (bound is empty). */
function boundOpen(v) { return v === '' || v == null }

/** Check if a single range spec accepts the given value. */
export function specSatisfies(value, spec, kind) {
  if (!spec) return false
  if (value === '' || value == null) return false

  if (spec.type === 'single') {
    const cmp = compareValues(value, spec.value, kind)
    return Number.isFinite(cmp) && cmp === 0
  }
  // An open bound (lowerOpen, upperOpen) excludes the bound itself.
  const above = () => boundOpen(spec.lower) || (() => {
    const cmp = compareValues(value, spec.lower, kind)
    return Number.isFinite(cmp) && (spec.lowerOpen ? cmp > 0 : cmp >= 0)
  })()
  const below = () => boundOpen(spec.upper) || (() => {
    const cmp = compareValues(value, spec.upper, kind)
    return Number.isFinite(cmp) && (spec.upperOpen ? cmp < 0 : cmp <= 0)
  })()
  if (spec.type === 'lower') return above()
  if (spec.type === 'upper') return below()
  if (spec.type === 'range') return above() && below()
  return false
}

/** True when `value` satisfies at least one spec in the value range (OR semantics). */
export function valueInRange(value, range, kind) {
  if (!range || range.length === 0) return true
  return range.some(spec => specSatisfies(value, spec, kind))
}

// The intersection of two ranges as a range, or null when it has none (no
// value is in both, or values of the kind can't be compared). With a list
// of single values on one side it is those values the other range takes.
export function intersectRanges(a, b, kind) {
  if (!a?.length) return b ?? null
  if (!b?.length) return a
  const singles = (r) => r.every(s => s.type === 'single')
  if (singles(a) || singles(b)) {
    const [vs, other] = singles(a) ? [a, b] : [b, a]
    const out = vs.filter(s => valueInRange(s.value, other, kind))
    return out.length ? out : null
  }
  const iv = (s) => (s.type === 'single' ? { lo: s.value, loOpen: false, hi: s.value, hiOpen: false }
    : { lo: s.type === 'upper' || boundOpen(s.lower) ? null : s.lower, loOpen: !!s.lowerOpen,
        hi: s.type === 'lower' || boundOpen(s.upper) ? null : s.upper, hiOpen: !!s.upperOpen })
  const out = []
  for (const x of a.map(iv)) for (const y of b.map(iv)) {
    // The larger lower bound and the smaller upper bound.
    const pick = (p, q, low) => {
      if (p.v == null) return q
      if (q.v == null) return p
      const c = compareValues(p.v, q.v, kind)
      if (!Number.isFinite(c)) throw new Error('incomparable')
      if (c === 0) return { v: p.v, open: p.open || q.open }
      return (low ? c > 0 : c < 0) ? p : q
    }
    let lo, hi
    try {
      lo = pick({ v: x.lo, open: x.loOpen }, { v: y.lo, open: y.loOpen }, true)
      hi = pick({ v: x.hi, open: x.hiOpen }, { v: y.hi, open: y.hiOpen }, false)
    } catch { return null }
    if (lo.v != null && hi.v != null) {
      const c = compareValues(lo.v, hi.v, kind)
      if (!Number.isFinite(c)) return null
      if (c > 0 || (c === 0 && (lo.open || hi.open))) continue
      if (c === 0) { out.push({ type: 'single', value: lo.v }); continue }
      out.push({ type: 'range', lower: lo.v, lowerOpen: lo.open, upper: hi.v, upperOpen: hi.open })
    } else if (lo.v != null) out.push({ type: 'lower', lower: lo.v, lowerOpen: lo.open })
    else out.push({ type: 'upper', upper: hi.v, upperOpen: hi.open })
  }
  return out.length ? out : null
}
