// The reading that fact atoms in formulas, and labels of fact types, are
// written with.
//
// Normally the primary reading (readingParts, slots in roles[] order). A
// fact type may have an empty primary reading, though, with its text in a
// reading of another role order ("Value1 is what Entity1 has relation1
// with"); then the first other reading with text is used, its arguments in
// that reading's role order. Atoms keep their arguments in roles[] order;
// only the way they are written changes.

import { plainParts } from '../verbalisation/hyphenBinding.js'

const hasText = (parts) => Array.isArray(parts) && parts.some(p => p?.trim())

// { order, parts } for a fact type (or link fact type) with n roles: parts
// without hyphen binding marks, parts[k] before the role order[k], parts[n]
// after the last.
export function atomReading(fact, n = fact?.roles?.length ?? 0) {
  const identity = Array.from({ length: n }, (_, i) => i)
  const primary = fact?.readingParts ?? []
  if (!hasText(primary)) {
    const alt = (fact?.alternativeReadings ?? []).find(r => r.roleOrder?.length === n && hasText(r.parts))
    if (alt) return { order: alt.roleOrder, parts: plainParts(alt.parts, n) }
  }
  return { order: identity, parts: plainParts(primary, n) }
}

// The reading as a list of items in reading order: { text } for reading
// words (trimmed, never empty) and { role } for the role with that index.
export function readingItems(fact, n = fact?.roles?.length ?? 0) {
  const { order, parts } = atomReading(fact, n)
  const items = []
  order.forEach((role, k) => {
    if (parts[k]?.trim()) items.push({ text: parts[k].trim() })
    items.push({ role })
  })
  if (parts[n]?.trim()) items.push({ text: parts[n].trim() })
  return items
}

// The reading with each role written by name(roleIndex), words joined by
// spaces: "Value1 is what Entity1 has relation1 with".
export function readingLabel(fact, name, n = fact?.roles?.length ?? 0) {
  return readingItems(fact, n).map(it => (it.text ?? name(it.role))).join(' ')
}
