// The migrations loadModel (modelSlice.js) applies to saved fact types and
// constraints, as pure functions (also used by Derive to read a schema that
// the OWL import gives).
import { mkImplicitLink, mkUniqueness, withMandatoryId } from './storeHelpers.js'

export const normaliseFacts = (list) => (list || []).map(f => {
  // Migration: if readingParts was stored as an all-empty array from the old format,
  // treat it as null (no reading). Only keep it if at least one fragment has content.
  let readingParts = f.readingParts
  if (readingParts && Array.isArray(readingParts) && readingParts.every(p => !p?.trim())) {
    readingParts = null
  }
  // Migration: nested value types have been removed; coerce any
  // objectifiedKind: 'value' to 'entity' so legacy files still load.
  const objectifiedKind = f.objectified
    ? (f.objectifiedKind === 'value' ? 'entity' : (f.objectifiedKind || 'entity'))
    : f.objectifiedKind
  return {
    ...f,
    objectifiedKind,
    readingParts,
    alternativeReadings: f.alternativeReadings || [],
    readingDisplay: f.readingDisplay || 'forward',
    shownReadingOrder: f.shownReadingOrder ?? null,
    // Migration: internal uniqueness constraints were bare role-index
    // arrays; they are { id, roles } now.
    uniqueness: (f.uniqueness || []).map(u => Array.isArray(u) ? mkUniqueness(u) : u),
    roles: (f.roles || []).map(r => withMandatoryId({
      ...r,
      linkReadingParts: r.linkReadingParts ?? (f.objectified ? ['', 'involves', ''] : ['', '', '']),
      linkReadingReverseParts: r.linkReadingReverseParts ?? null,
    })),
    implicitLinks: ((f.implicitLinks && f.implicitLinks.length > 0 ? f.implicitLinks : null) || (f.objectified
      ? Array.from({ length: (f.roles || []).length }, (_, i) => mkImplicitLink(i))
      : [])).map(il => ({
        ...il,
        alternativeReadings: il.alternativeReadings || [],
        readingDisplay: il.readingDisplay || 'forward',
        roleNames: il.roleNames || [null, null],
        // Migrate: old boolean → array of role-index arrays (matching fact.preferredUniqueness format)
        preferredUniqueness: Array.isArray(il.preferredUniqueness)
          ? il.preferredUniqueness
          : (il.preferredUniqueness ? [[0]] : []),
      })),
    internalFrequency: (f.internalFrequency || []).map((if_, idx) => ({
      ...if_,
      x: if_.x ?? (f.x + 40 + idx * 20),
      y: if_.y ?? (f.y - 30),
    })),
    // Migration: preferredUniqueness was a single array, now it's an array of arrays
    preferredUniqueness: Array.isArray(f.preferredUniqueness)
      ? (f.preferredUniqueness.length > 0 && Array.isArray(f.preferredUniqueness[0])
        ? f.preferredUniqueness
        : f.preferredUniqueness.length > 0
          ? [f.preferredUniqueness]
          : [])
      : [],
  }
}).map(f => ({
  ...f,
  // Migration: remove preferred uniqueness constraints that don't cover exactly n-1 roles
  preferredUniqueness: (f.preferredUniqueness || []).filter(pu => pu.length === f.arity - 1),
}))

export const normaliseConstraints = (list) => (list || []).map(c => {
  let out = c
  // ringType (string) → ringTypes (array)
  if (out.constraintType === 'ring' && !out.ringTypes) {
    const { ringType, ...rest } = out
    out = { ...rest, ringTypes: ringType ? [ringType] : [] }
  }
  // groups → sequences
  if ('groups' in out && !('sequences' in out)) {
    const { groups, ...rest } = out
    out = { ...rest, sequences: groups }
  }
  // roleGroups → roleSequences
  if ('roleGroups' in out && !('roleSequences' in out)) {
    const { roleGroups, ...rest } = out
    out = { ...rest, roleSequences: roleGroups }
  }
  // ring roleSequences → sequences (ring now uses the subtype-like sequence mechanism)
  if (out.constraintType === 'ring' && out.roleSequences && !out.sequences) {
    const { roleSequences, ...rest } = out
    out = { ...rest, sequences: roleSequences.map(g => g.map(r => ({ kind: 'role', ...r }))) }
  }
  // valueComparison roleSequences → sequences
  if (out.constraintType === 'valueComparison' && out.roleSequences && !out.sequences) {
    const { roleSequences, ...rest } = out
    out = { ...rest, sequences: roleSequences.map(g => g.map(r => ({ kind: 'role', ...r }))) }
  }
  // frequency roleSequences → sequences (frequency now uses the external sequence mechanism)
  if (out.constraintType === 'frequency' && out.roleSequences && !out.sequences) {
    const { roleSequences, ...rest } = out
    out = { ...rest, sequences: roleSequences.map(g => g.map(r => ({ kind: 'role', ...r }))) }
  }
  // frequency { min, max } → range-spec array
  if (out.constraintType === 'frequency' && out.frequency && !Array.isArray(out.frequency)) {
    const { min, max } = out.frequency
    const spec = (max == null || max === Infinity)
      ? (min <= 0 ? null : { type: 'lower', lower: String(min) })
      : min === max
        ? { type: 'single', value: String(min) }
        : { type: 'range', lower: String(min), upper: String(max) }
    out = { ...out, frequency: spec ? [spec] : null }
  }
  // Discard old-format queries (patternRoles/patternSubtypes) — replaced by atom-graph format
  if (out.queries && out.queries.some(q => q && q.patternRoles)) {
    out = { ...out, queries: out.queries.map(q => (q && q.patternRoles) ? null : q) }
  }
  // Migrate 'copies'/'copyId' terminology to 'atoms'/'atomId'
  if (out.queries) {
    out = { ...out, queries: out.queries.map(q => {
      if (!q || q.atoms || !q.copies) return q
      const atoms = q.copies
      const links = (q.links ?? []).map(lk => lk.copyId !== undefined && lk.atomId === undefined ? { ...lk, atomId: lk.copyId } : lk)
      return { ...q, atoms, links }
    })}
    // A graph's formula is derived from it (query.js), so the stored
    // copy that serialize writes is dropped.
    out = { ...out, queries: out.queries.map(q => {
      if (!q?.atoms) return q
      const { free: _f, target: _t, body: _b, ...graph } = q
      return graph
    })}
  }
  return out
})
