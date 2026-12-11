// Namespaces (docs/logic/namespaces.tex): the owners of names. Every object
// type and fact type is in exactly one namespace; the same name may occur in
// two namespaces and then means two things, and within a namespace a name
// means one thing, also across schemas. A namespace is
//
//   { id, prefix, label, colour, iri?, description?, source?, vocabulary? }
//
// `vocabulary: true` marks an existing vocabulary (foaf:, schema:): in an
// ontology-bound schema its elements are its terms, and the OWL export
// writes no declaration for them, only what the schema adds (stage 6b of
// docs/logic/owl-profile.tex).
// kept in `state.namespaces` (saved as `schema.namespaces`). Each schema has
// a default namespace (`schema.namespaceId`), where its new elements go: an
// element without `namespaceId` (or naming a namespace that is gone) is in
// its schema's default namespace, so elements need no stamping when they are
// made. `source` says where a namespace came from: { kind: 'created' | 'owl'
// | 'shacl' | 'sql' | 'norma', file?, at? }.

let _n = 0
const uid = () => `${Date.now().toString(36)}_${(_n++).toString(36)}`

// Colours a new namespace takes in turn: Okabe–Ito blue, sky blue, bluish
// green and yellow, then grey (easy to tell apart, also for colour-blind
// readers), leaving out FreeFBM's constraint purple, selection orange and
// problem red.
export const NAMESPACE_PALETTE = ['#0072B2', '#56B4E9', '#009E73', '#F0E442', '#8C8C8C', '#004D80', '#2E8B6E', '#B8A900']

// A prefix is a Turtle prefix name as well: a letter, then letters, digits,
// '_' or '-'.
export const PREFIX_RE = /^[A-Za-z][A-Za-z0-9_-]*$/

// A prefix made from a name ("Company A" → "companya"), unique among `used`.
export function prefixFrom(name, used = new Set()) {
  let base = String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9_-]+/g, '').replace(/^[^a-z]+/, '').slice(0, 16)
  if (!base) base = 'ns'
  let p = base
  for (let i = 2; used.has(p); i++) p = `${base}${i}`
  return p
}

// The next palette colour that no namespace uses yet (else the least used).
export function nextColour(namespaces = []) {
  const count = new Map(NAMESPACE_PALETTE.map(c => [c, 0]))
  for (const n of namespaces) if (count.has(n.colour)) count.set(n.colour, count.get(n.colour) + 1)
  let best = NAMESPACE_PALETTE[0]
  for (const c of NAMESPACE_PALETTE) if (count.get(c) < count.get(best)) best = c
  return best
}

// A new namespace; `existing` keeps its prefix and colour apart from theirs.
export function mkNamespace(fields = {}, existing = []) {
  const used = new Set(existing.map(n => n.prefix))
  const prefix = fields.prefix && PREFIX_RE.test(fields.prefix) && !used.has(fields.prefix)
    ? fields.prefix : prefixFrom(fields.prefix || fields.label, used)
  return {
    id: `ns_${uid()}`,
    prefix,
    label: (fields.label ?? '').trim() || prefix,
    colour: fields.colour || nextColour(existing),
    ...(fields.iri && { iri: fields.iri }),
    ...(fields.description && { description: fields.description }),
    ...(fields.vocabulary && { vocabulary: true }),
    source: fields.source ?? { kind: 'created' },
  }
}

// The namespaces of a file as saved, with what is not a namespace left out
// and prefixes kept unique.
export function loadNamespaces(raw) {
  const out = []
  const used = new Set()
  for (const x of Array.isArray(raw) ? raw : []) {
    if (!x || typeof x.id !== 'string' || !x.id) continue
    if (out.some(n => n.id === x.id)) continue
    let prefix = typeof x.prefix === 'string' && PREFIX_RE.test(x.prefix) ? x.prefix : prefixFrom(x.prefix || x.label)
    if (used.has(prefix)) prefix = prefixFrom(prefix, used)
    used.add(prefix)
    out.push({
      id: x.id, prefix,
      label: typeof x.label === 'string' && x.label.trim() ? x.label : prefix,
      colour: typeof x.colour === 'string' && /^#[0-9a-fA-F]{6}$/.test(x.colour) ? x.colour : nextColour(out),
      ...(typeof x.iri === 'string' && x.iri && { iri: x.iri }),
      ...(typeof x.description === 'string' && x.description && { description: x.description }),
      ...(x.vocabulary === true && { vocabulary: true }),
      source: x.source && typeof x.source === 'object' && typeof x.source.kind === 'string' ? x.source : { kind: 'created' },
    })
  }
  return out
}

// What the state needs so that every schema has a default namespace that
// exists: { schemas, namespaces } when something was added, else null. A new
// default namespace is named after its schema.
export function ensureNamespaces(state) {
  const schemas = state.schemas ?? []
  let namespaces = state.namespaces ?? []
  const known = new Set(namespaces.map(n => n.id))
  if (schemas.every(s => s.namespaceId && known.has(s.namespaceId))) return null
  namespaces = [...namespaces]
  const out = schemas.map(s => {
    if (s.namespaceId && known.has(s.namespaceId)) return s
    const ns = mkNamespace({ label: s.name }, namespaces)
    namespaces.push(ns)
    known.add(ns.id)
    return { ...s, namespaceId: ns.id }
  })
  return { schemas: out, namespaces }
}

// The id of an element's namespace: its own, else its schema's default.
export function namespaceIdOf(state, el) {
  if (!el) return null
  const nss = state.namespaces ?? []
  if (el.namespaceId && nss.some(n => n.id === el.namespaceId)) return el.namespaceId
  const sc = (state.schemas ?? []).find(s => s.id === el.schemaId) ?? (state.schemas ?? [])[0]
  return sc?.namespaceId ?? null
}

export function namespaceOf(state, el) {
  const id = namespaceIdOf(state, el)
  return (state.namespaces ?? []).find(n => n.id === id) ?? null
}

// The elements that carry names: object types and fact types (an objectified
// fact type's name, every fact type's readings).
const named = (state) => [...(state.objectTypes ?? []), ...(state.facts ?? []).filter(f => !f._implicit)]

// What uses a namespace: per schema the number of its elements in it, and the
// schemas it is the default namespace of.
export function namespaceUsage(state, nsId) {
  const perSchema = new Map()
  for (const el of named(state)) {
    if (namespaceIdOf(state, el) !== nsId) continue
    perSchema.set(el.schemaId, (perSchema.get(el.schemaId) ?? 0) + 1)
  }
  const defaultOf = (state.schemas ?? []).filter(s => s.namespaceId === nsId).map(s => s.id)
  const elements = [...perSchema.values()].reduce((a, b) => a + b, 0)
  return { perSchema, defaultOf, elements, used: elements > 0 || defaultOf.length > 0 }
}

// The namespaces nothing uses (no element, no schema's default).
export function unusedNamespaceIds(state) {
  return (state.namespaces ?? []).filter(n => !namespaceUsage(state, n.id).used).map(n => n.id)
}

// The name an element is known by, for clashes: an object type's name, an
// objectified fact type's name.
const nameOf = (el) => (el.roles ? (el.objectified ? el.objectifiedName : null) : el.name)?.trim() || null

// The names that would occur twice in one namespace of one schema if the
// elements `ids` were in namespace `nsId` (or every element of namespace
// `fromId`, when merging): a list of { schemaId, name }.
export function namespaceClashes(state, { ids = null, fromId = null, nsId }) {
  const moving = (el) => (ids ? ids.includes(el.id) : namespaceIdOf(state, el) === fromId)
  const seen = new Map()
  const out = []
  for (const el of named(state)) {
    const name = nameOf(el)
    if (!name) continue
    const ns = moving(el) ? nsId : namespaceIdOf(state, el)
    const key = `${el.schemaId}\u0000${ns}\u0000${name}`
    if (seen.has(key)) { if (seen.get(key) !== 'reported') { out.push({ schemaId: el.schemaId, name }); seen.set(key, 'reported') } }
    else seen.set(key, el.id)
  }
  return out
}

// The elements of `arr` (objectTypes or facts) with namespace `nsId` made
// explicit for those whose namespace is their schema's default `oldDefault`:
// used before a schema's default changes, so no element moves with it.
export function pinDefault(arr, schemaId, oldDefault, known) {
  return arr.map(el => (el.schemaId === schemaId && !(el.namespaceId && known.has(el.namespaceId))
    ? { ...el, namespaceId: oldDefault } : el))
}

// A qualified name, prefix:name.
export const qualifiedName = (ns, name) => (ns ? `${ns.prefix}:${name}` : name)

// Text on a colour: dark on light colours, white on dark ones.
export function inkOn(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '')
  if (!m) return '#fff'
  const [r, g, b] = m.slice(1).map(x => parseInt(x, 16) / 255)
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 0.55 ? '#1a1a1a' : '#fff'
}

// ── Namespaces on a diagram (docs/logic/namespaces.tex, Section sec:colour) ──
//
// A diagram marks the namespace of its object types and fact types with a
// tab on the shape's corner ('tab', the default), a pale fill in the
// namespace's colour ('fill'; a group's fill wins, and the tab is drawn
// instead) or not at all ('off'). The setting is `diagram.namespaceColours =
// { style, markDefault }`; without it a diagram whose shapes are in two or
// more namespaces shows tabs and any other diagram nothing, so a file with one
// namespace looks as before. `markDefault` marks the elements of the
// diagram's own schema's default namespace too (off by default).

export const NAMESPACE_STYLES = ['tab', 'fill', 'off']

// The name shown on a diagram for an element, for ambiguity: an object
// type's name, an objectified fact type's name.
export const shownNameOf = nameOf

// The namespace colour as a pale fill (mixed with white).
export function paleOf(hex, amount = 0.22) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '')
  if (!m) return null
  const mix = (x) => Math.round(255 - (255 - parseInt(x, 16)) * amount).toString(16).padStart(2, '0')
  return `#${mix(m[1])}${mix(m[2])}${mix(m[3])}`
}

// What a diagram showing `elements` (object types and fact types as drawn)
// marks (names are ambiguous within one schema: a mapping diagram's two
// sides are told apart by their tints): { style, markDefault, explicit, defaultId, marks: Map elementId →
// { ns, marked, ambiguous }, legend: [{ ns, count, marked }] }. An element is
// `ambiguous` when the diagram shows its name for elements of two or more
// namespaces; such a tab carries the prefix and is drawn even when the style
// is 'off'.
export function diagramNamespaceMarks(state, diagram, elements) {
  const nss = state.namespaces ?? []
  const byId = new Map(nss.map(n => [n.id, n]))
  const sc = (state.schemas ?? []).find(s => s.id === diagram?.schemaId)
  const defaultId = sc?.namespaceId ?? null
  const seen = new Set()
  const els = []
  for (const el of elements ?? []) {
    if (!el || el._implicit || seen.has(el.id)) continue
    seen.add(el.id)
    const nsId = namespaceIdOf(state, el)
    if (byId.has(nsId)) els.push([el, byId.get(nsId)])
  }
  const shownNs = new Set(els.map(([, ns]) => ns.id))
  const set = diagram?.namespaceColours
  const explicit = !!set && NAMESPACE_STYLES.includes(set.style)
  // A mapping diagram tints its two sides already, so it starts with none.
  const style = explicit ? set.style : (shownNs.size >= 2 && !diagram?.mappingId ? 'tab' : 'off')
  const markDefault = !!set?.markDefault
  const nsOfName = new Map()
  for (const [el, ns] of els) {
    const nm = nameOf(el)
    if (!nm) continue
    const n = `${el.schemaId}\u0000${nm}`
    if (!nsOfName.has(n)) nsOfName.set(n, new Set())
    nsOfName.get(n).add(ns.id)
  }
  const marks = new Map()
  const count = new Map()
  for (const [el, ns] of els) {
    const nm = nameOf(el)
    const ambiguous = !!nm && nsOfName.get(`${el.schemaId}\u0000${nm}`).size > 1
    const marked = style !== 'off' && (markDefault || ns.id !== defaultId)
    marks.set(el.id, { ns, marked, ambiguous })
    count.set(ns.id, (count.get(ns.id) ?? 0) + 1)
  }
  const legend = nss.filter(n => count.has(n.id))
    .map(ns => ({ ns, count: count.get(ns.id), marked: markDefault || ns.id !== defaultId, isDefault: ns.id === defaultId }))
  return { style, markDefault, explicit, defaultId, marks, legend, shown: shownNs.size }
}

// The namespace whose colour underlines an element's name in the text panels
// (Constraints tab, rule editors, Mappings tab; namespaces.tex Section
// sec:colour): an element outside its schema's default namespace, or inside
// it when the active diagram marks the default too; none while the active
// diagram's namespace colours are off, or with only one namespace.
export function underlineNamespaceOf(state, el, diagram) {
  const nss = state.namespaces ?? []
  if (!el || nss.length < 2) return null
  const set = diagram?.namespaceColours
  if (set?.style === 'off') return null
  const ns = namespaceOf(state, el)
  if (!ns) return null
  const sc = (state.schemas ?? []).find(s => s.id === el.schemaId)
  if (ns.id === sc?.namespaceId && !set?.markDefault) return null
  return ns
}
