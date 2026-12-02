// Generating a relational schema from an ORM2 schema (workbench step 13), in
// the spirit of Halpin's Rmap, together with the mapping between them.
//
//   - Every entity type gets the columns of its reference scheme (a reference
//     mode's value, or the parts of a composite identifier, flattened through
//     entity types that are parts themselves): its natural key.
//   - A fact type with a uniqueness constraint on one role played by an entity
//     type is absorbed into that entity type's table: the other role becomes
//     columns (NOT NULL when the entity's role is mandatory, UNIQUE when the
//     other role is unique too, a foreign key when its player has a table).
//     Of a one-to-one fact type, the side with the mandatory role absorbs it.
//   - A unary fact type becomes a boolean NOT NULL column of its player's
//     table, with a rule for true (the fact) and one for false (no fact).
//   - Any other fact type (many-to-many, n-ary, unique on a value role,
//     objectified) gets a table of its own, keyed by its first uniqueness
//     constraint.
//   - An entity type gets a table when something is absorbed into it, when it
//     is independent, when it is a supertype or subtype, or when it plays no
//     other role and is not part of another type's identifier (so its instances
//     are kept). A subtype's table has its
//     supertype's key as primary key and foreign key to each supertype (as
//     guessOrm.js reads it back); a subtype with a preferred identifier of
//     its own is keyed by it and keeps its supertypes' key as a UNIQUE NOT
//     NULL column with those foreign keys. Facts of the subtype are
//     absorbed into its table.
//   - Inclusive-or, exclusive-or, exclusion, equality and subset constraints
//     over roles that all became columns of one table become CHECKs of it.
//   - Surrogate keys (decision Q4): never, for composite identifiers only, or
//     always, overridable per entity type. A surrogate is an integer column
//     generated as identity; the natural key stays as UNIQUE NOT NULL, and
//     references go through the surrogate.
//
// The tables are written as PostgreSQL DDL and read back with ddlImport.js,
// so the relational schema is exactly what that DDL gives (and exports back).
// Each table row, absorbed fact type and fact table gets one mapping rule,
// ORM2 pattern ⟺ table row, joining over surrogates on the relational side.
//
// planRelational(state, ormSchemaId, options) → { tables, entities, log }
// generateRelational(state, ormSchemaId, options) →
//   { sql, built, mapping, plan, log }   (built: objectTypes, facts, constraints, diagram)

import { identifiedRoles } from '../utils/independence.js'
import { sideContext } from '../mapping/mapping.js'
import { schemeOf } from '../mapping/runMapping.js'
import { identifyingFactIds } from '../utils/refMode.js'
import { valueKindName } from '../utils/datatypeValues.js'
import { quoteIdent, typeSql, rangeSql } from './ddlExport.js'
import { importPostgresDdl } from './ddlImport.js'
import { relationalModel } from './relationalModel.js'
import { plainParts } from '../verbalisation/hyphenBinding.js'
import { uid } from '../store/storeHelpers.js'
import { unfoldDerived } from '../mapping/fold.js'
import { compileTableRulesInto, checkTableRule } from './derivedTables.js'

export const SURROGATE_MODES = ['never', 'composite', 'always']

const snake = (s) => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
  .replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase()
const STOP = new Set(['has', 'have', 'is', 'are', 'was', 'were', 'a', 'an', 'the', 'of', 'be', 'being'])

// The words of a fact type's reading other than its players, without "has",
// "is" and the like: "Customer has support rep Employee" → support_rep.
function readingWords(f) {
  const parts = plainParts(f.readingParts ?? [], f.roles.length)
  return snake(parts.join(' ').split(/\s+/).filter(w => w && !STOP.has(w.toLowerCase())).join(' '))
}

// The SQL type of an ORM2 value type, from its datatype in any profile.
function sqlTypeOf(vt) {
  const a = vt?.datatypeAssignment
  if (a?.profileId === 'postgresql' || a?.profileId === 'sql2016') {
    const t = typeSql(a, null)
    if (t) return t
  }
  const p = a?.params ?? {}
  switch (valueKindName(a)) {
    case 'string': return p.length ? `varchar(${p.length})` : 'text'
    case 'integer': return 'integer'
    case 'decimal': return p.precision != null ? `numeric(${p.precision}${p.scale != null ? `, ${p.scale}` : ''})` : 'numeric'
    case 'float': return 'double precision'
    case 'boolean': case 'yesNo': return 'boolean'
    case 'date': return 'date'
    case 'datetime': return 'timestamp'
    case 'time': return 'time'
    case 'duration': case 'dayTimeDuration': case 'yearMonthDuration': return 'interval'
    case 'binary': case 'hexBinary': return 'bytea'
    default: return 'text'
  }
}

export function planRelational(state, ormSchemaId, { surrogates = 'never', overrides = {}, views = true, cant = new Map() } = {}) {
  const log = []
  const note = (text) => log.push({ level: 'note', text })
  const warn = (text) => log.push({ level: 'warn', text })
  const ctx = sideContext(state, ormSchemaId)
  // Whether a derived element is written as a view (or a derived column):
  // the user may say no per element (asView: false); then a fully derived one
  // is not stored, and a semi-derived one is stored whole (its rule an
  // assertion, carried as a constraint by Generate tables).
  // An element whose rule reads a fully derived element that is not a view
  // is not one either (its view would have nothing to read).
  const derivedEls = [...ctx.objectTypes, ...ctx.facts].filter(x => (x.derivation === 'derived' || x.derivation === 'semiDerived') && x.derivationRule)
  const forced = new Map()   // element → the element without a view its rule reads
  const noView = new Set(views ? derivedEls.filter(x => x.asView === false).map(x => x.id) : derivedEls.map(x => x.id))
  // (Elements whose rule a first try could not write as a view, `cant`, with
  // why: treated as if not written as one, so nothing is stored that S
  // derives, and the rule is carried.)
  for (const x of derivedEls) if (cant.has(x.id) && !noView.has(x.id)) {
    noView.add(x.id)
    log.push({ level: 'note', text: `${x.name ?? factLabel(x, (id) => ctx.otById.get(id)?.name ?? id)} can't be written as a view (${cant.get(x.id)}), so it is ${x.derivation === 'semiDerived' ? 'stored whole and its rule kept as a constraint' : 'left out of the tables and constraints over it are carried with its rule unfolded'}` })
  }
  for (let changed = views; changed;) {
    changed = false
    const gone = derivedEls.filter(x => noView.has(x.id) && x.derivation === 'derived')
    for (const x of derivedEls) {
      if (noView.has(x.id)) continue
      const text = JSON.stringify(x.derivationRule)
      // (Or, for a subtype, a supertype without a view: no view of it to restrict.)
      const by = gone.find(y => text.includes(`"${y.id}"`) || ctx.subtypes.some(l => l.subId === x.id && l.superId === y.id))
      if (by) { noView.add(x.id); forced.set(x.id, by.id); changed = true; log.push({ level: 'note', text: `${x.name ?? factLabel(x, (id) => ctx.otById.get(id)?.name ?? id)} ${ctx.subtypes.some(l => l.subId === x.id && l.superId === by.id) ? 'is a subtype of' : 'reads'} ${by.name ?? factLabel(by, (id) => ctx.otById.get(id)?.name ?? id)}, which is not written as a view, so it is not one either` }) }
    }
  }
  const asView = (el) => !!el && !noView.has(el.id)
  const els = { objectTypes: ctx.objectTypes, facts: ctx.facts, subtypes: ctx.subtypes, constraints: ctx.constraints }
  const ident = identifyingFactIds(ctx.facts, ctx.objectTypes, ctx.constraints)
  const typeName = (id) => ctx.otById.get(id)?.name ?? ctx.factById.get(id)?.objectifiedName ?? '?'
  // Objectified fact types (without an identifier of their own) are entity
  // types here, identified by their role players; their table is their facts'.
  const nestedOf = (id) => (ctx.factById.get(id)?.objectified && !ctx.factById.get(id)._link ? ctx.factById.get(id) : null)
  // One with an identifier of its own (a reference mode or a composite
  // identifier over fact types of its own), not through its link fact types.
  const ownIdOf = (f) => {
    const sch = schemeOf(f.id, els)
    return !!sch && !(sch.kind === 'composite' && sch.parts.every(p => p.factId.startsWith(`${f.id}_il_`)))
  }
  const isEntity = (id) => ctx.otById.get(id)?.kind === 'entity' || !!nestedOf(id)
  const supersOf = (id) => ctx.subtypes.filter(s => s.subId === id).map(s => s.superId)
  const subsOf = (id) => ctx.subtypes.filter(s => s.superId === id).map(s => s.subId)

  // ── Natural keys: [{ name, vtId }] per type ──
  const keyMemo = new Map()
  const keyOf = (typeId, depth = 0) => {
    if (keyMemo.has(typeId)) return keyMemo.get(typeId)
    const t = ctx.otById.get(typeId) ?? nestedOf(typeId)
    let out = null
    if (t?.kind === 'value') out = [{ name: snake(t.name), vtId: t.id }]
    else if (t && depth < 6) {
      const sch = schemeOf(typeId, els)
      if (sch?.kind === 'refMode') {
        const rr = ctx.factById.get(sch.rm.factId)?.roles[sch.rm.vtRoleIndex]?.valueRange
        out = [{ name: snake(typeName(sch.rm.vtId)), vtId: sch.rm.vtId, roleRanges: rr?.length ? [rr] : [] }]
      }
      else if (sch?.kind === 'composite') {
        out = []
        for (const p of sch.parts) {
          const f = ctx.factById.get(p.factId)
          const player = f?.roles[p.roleIndex]?.objectTypeId
          const sub = player && keyOf(player, depth + 1)
          if (!sub) { out = null; break }
          const rn = snake(f.roles[p.roleIndex].roleName)
          const isVal = ctx.otById.get(player)?.kind === 'value'
          // The role of a link fact type of an objectified fact type is
          // that fact type's role, which holds its value range.
          const il = /^(.*)_il_(\d+)$/.exec(p.factId)
          const vr = il ? nestedOf(il[1])?.roles[Number(il[2])]?.valueRange : f.roles[p.roleIndex].valueRange
          const rr = isVal ? vr : null
          out.push(...sub.map(c => ({ ...c, name: rn && sub.length === 1 && isVal ? rn : c.name, roleRanges: [...(c.roleRanges ?? []), ...(rr?.length ? [rr] : [])] })))
        }
        if (out) {
          // Names unique within the key.
          const seen = new Map()
          out = out.map(c => { const n = (seen.get(c.name) ?? 0) + 1; seen.set(c.name, n); return n > 1 ? { ...c, name: `${c.name}_${n}` } : c })
        }
      }
    }
    keyMemo.set(typeId, out)
    return out
  }

  // ── Which fact types go where ──
  const absorbed = new Map()   // entity type id → [{ fact, own: role index, other: role index | null }]
  const factTables = []        // [fact]
  const nested = []            // objectified fact types: tables of their own, as entity types
  const skipped = []
  const absorb = (typeId, item) => { if (!absorbed.has(typeId)) absorbed.set(typeId, []); absorbed.get(typeId).push(item) }
  // A fully derived subtype that inherits its identifier from supertypes
  // that are stored: a view of the members of its key root's table (its
  // stored columns in a table of their own, <d>_base).
  const sameKey = (a, b) => {
    const x = schemeOf(a, els), y = schemeOf(b, els)
    if (!x || !y || x.kind !== y.kind) return false
    if (x.kind === 'refMode') return x.rm.factId === y.rm.factId
    return JSON.stringify(x.parts ?? null) === JSON.stringify(y.parts ?? null)
  }
  // A fully derived entity type without supertypes, identified by a
  // reference mode or a composite identifier, is one too: its rule gives its
  // reference values, and its table is a view of them (the rows of a root
  // view type). Subtypes of view types may be view types again (a view of
  // the members of a view), and stored subtypes keep a table of their own,
  // keyed like it, referring to its stored supertypes (the reference to the
  // view, their membership, is an assertion).
  const rootView = (t) => !supersOf(t.id).length && !!t.derivationRule && ['refMode', 'composite'].includes(schemeOf(t.id, els)?.kind)
  const derivedEntity = (id) => ctx.otById.get(id)?.derivation === 'derived'
  const viewCands = new Set(ctx.objectTypes.filter(t => t.kind === 'entity' && t.derivation === 'derived' && asView(t)
    && (rootView(t) || (supersOf(t.id).length && supersOf(t.id).every(s => sameKey(t.id, s))))
    && !ctx.facts.some(f => f.roles.length === 1 && f.roles[0].objectTypeId === t.id && f.derivation !== 'derived')).map(t => t.id))
  for (let changed = true; changed;) {
    changed = false
    for (const id of [...viewCands]) {
      if (supersOf(id).some(s => derivedEntity(s) && !viewCands.has(s)) || subsOf(id).some(s => derivedEntity(s) && !viewCands.has(s) && asView(ctx.otById.get(s)))) { viewCands.delete(id); changed = true }
    }
  }
  const viewTypes = viewCands
  const storedType = (id) => (ctx.otById.get(id) ?? nestedOf(id))?.derivation !== 'derived' || viewTypes.has(id)
  const simpleUc = (f, i) => (f.uniqueness ?? []).some(u => (u.roles ?? []).length === 1 && u.roles[0] === i)
    || (f.preferredUniqueness ?? []).some(u => u.length === 1 && u[0] === i)
  for (const f of ctx.facts) {
    if (ident.entity.has(f.id) || ident.nested.has(f.id) || f._implicit) continue
    // A fully derived fact type goes where it would go if it were stored, as
    // a view (generateRelational writes its rule over the tables); a unary
    // a boolean column computed by its rule (true where the rule holds),
    // when its player's table is stored.
    const derivedUnary = asView(f) && f.derivation === 'derived' && f.roles.length === 1
      && isEntity(f.roles[0].objectTypeId) && ctx.otById.get(f.roles[0].objectTypeId)?.derivation !== 'derived' && !!f.derivationRule
    if (f.derivation === 'derived' && (!asView(f) || (f.roles.length === 1 && !derivedUnary))) { note(`${factLabel(f, typeName)} is derived, so it is not stored`); continue }
    const players = f.roles.map(r => r.objectTypeId)
    const bad = players.find(p => !p || (!ctx.otById.has(p) && !nestedOf(p)) || !keyOf(p))
    if (bad !== undefined) {
      skipped.push(f)
      warn(`${factLabel(f, typeName)}: ${!bad || (!ctx.otById.has(bad) && !nestedOf(bad)) ? 'a role is played by nothing' : `${typeName(bad)} has no reference scheme`}; left out`)
      continue
    }
    if (f.objectified) { nested.push(f); continue }
    if (f.roles.length === 1) { absorb(players[0], { fact: f, own: 0, other: null, derived: derivedUnary }); continue }
    const derived = f.derivation === 'derived'
    // A semi-derived binary (step 4): stored where it would be, its rule
    // added to its table (stored and derived rows, a view over t_base).
    const semi = asView(f) && f.derivation === 'semiDerived' && f.roles.length === 2 && !f.objectified && !!f.derivationRule
    if (f.roles.length === 2 && !f.objectified) {
      const cands = [0, 1].filter(i => simpleUc(f, i) && isEntity(players[i]) && storedType(players[i]) && !((derived || semi) && viewTypes.has(players[i])))
      if (cands.length) {
        // One-to-one: the side whose role is mandatory (the first if both or neither).
        const own = cands.length === 2 ? (f.roles[1].mandatory && !f.roles[0].mandatory ? 1 : 0) : cands[0]
        absorb(players[own], { fact: f, own, other: 1 - own, derived, semi })
        continue
      }
    }
    factTables.push(f)
  }

  // ── Which entity types get a table ──
  const inFactTables = new Set(factTables.flatMap(f => f.roles.map(r => r.objectTypeId)))
  for (const f of nested) for (const r of f.roles) inFactTables.add(r.objectTypeId)
  const inAbsorbed = new Set([...absorbed.values()].flat().flatMap(a => a.fact.roles.map(r => r.objectTypeId)))
  // Types that are part of another type's identifier: their instances are
  // kept in that type's key columns (a type that is not independent plays
  // some role, so an instance of it is never only on its own).
  const identified = identifiedRoles(ctx)
  const inIdentifiers = new Set()
  for (const f of ctx.facts) {
    if (!f.roles.some((_, i) => identified.has(`${f.id}:${i}`))) continue
    f.roles.forEach((r, i) => { if (!identified.has(`${f.id}:${i}`)) inIdentifiers.add(r.objectTypeId) })
  }
  const hasTable = new Set()
  for (const t of ctx.objectTypes) {
    if (t.kind !== 'entity' || !keyOf(t.id)) continue
    if (viewTypes.has(t.id)) { hasTable.add(t.id); continue }
    if (t.derivation === 'derived') { note(`${t.name} is derived, so it gets no table`); continue }
    if (absorbed.has(t.id) || t.isIndependent || supersOf(t.id).length || subsOf(t.id).length || (!inFactTables.has(t.id) && !inAbsorbed.has(t.id) && !inIdentifiers.has(t.id)))
      hasTable.add(t.id)
  }
  for (const f of nested) hasTable.add(f.id)
  for (const t of ctx.objectTypes) if (t.kind === 'entity' && !keyOf(t.id)) warn(`${t.name} has no reference scheme, so it gets no table`)
  // A supertype of a type with a table has one too.
  for (let changed = true; changed;) {
    changed = false
    for (const id of [...hasTable]) for (const s of supersOf(id)) if (!hasTable.has(s) && keyOf(s) && !(derivedEntity(s) && !viewTypes.has(s))) { hasTable.add(s); changed = true }
  }
  // The supertypes with a table, looking through derived types without one
  // (a stored subtype of a derived type that is not a view refers to that
  // type's own supertypes; its membership is carried as a constraint).
  const tableSupersOf = (id, seen = new Set()) => supersOf(id).flatMap(s => (hasTable.has(s) ? [s]
    : derivedEntity(s) && !seen.has(s) ? (seen.add(s), tableSupersOf(s, seen)) : []))
  for (const t of ctx.objectTypes) {
    if (t.kind === 'entity' && keyOf(t.id) && t.derivation !== 'derived' && !hasTable.has(t.id))
      note(`${t.name} gets no table: it is not independent, so each instance plays some role, and is kept there (mark it independent to give it a table)`)
  }

  // ── Table names ──
  const used = new Set()
  const tableName = (base) => { let n = base || 'table'; for (let i = 2; used.has(n); i++) n = `${base}_${i}`; used.add(n); return n }
  const entities = new Map()   // type id → { typeId, table, natural: [col], surrogate: col | null, root, superId }
  const rootOf = (id, seen = new Set()) => {
    const s = tableSupersOf(id)[0]
    return s && !seen.has(s) ? rootOf(s, seen.add(id)) : id
  }
  for (const id of hasTable) entities.set(id, { typeId: id, table: tableName(snake(typeName(id))), root: rootOf(id), superId: tableSupersOf(id)[0] ?? null, view: viewTypes.has(id),
    // A semi-derived subtype (step 4): its table holds the stored members,
    // its rule's added to them (d_base and the view d).
    semi: asView(ctx.otById.get(id)) && !!supersOf(id).length && ctx.otById.get(id)?.derivation === 'semiDerived' && !!ctx.otById.get(id)?.derivationRule })
  // The stored tables that hold a view type's members: its nearest stored
  // supertypes'.
  const storedSupers = (id, seen = new Set()) => (viewTypes.has(id) && !seen.has(id)
    ? supersOf(id).filter(s => hasTable.has(s)).flatMap(s => storedSupers(s, seen.add(id))) : [id])
  // A subtype with a preferred identifier of its own (no subtype link it
  // inherits one through) is keyed by that identifier; it keeps its
  // supertypes' key as a column of its own (UNIQUE NOT NULL, foreign key to
  // each supertype). Its key root is itself; other subtypes share the key of
  // their nearest supertype that has one.
  const sameScheme = sameKey
  for (const e of entities.values()) e.ownKey = e.root !== e.typeId && !sameScheme(e.typeId, e.superId)
  const keyRootOf = (id, seen = new Set()) => {
    const e = entities.get(id)
    return e.root === id || e.ownKey || seen.has(id) ? id : keyRootOf(e.superId, seen.add(id))
  }
  for (const e of entities.values()) e.keyRoot = keyRootOf(e.typeId)
  // Surrogates: decided for key roots; subtypes share their key root's key.
  for (const e of entities.values()) {
    const natural = keyOf(e.typeId)
    e.natural = natural
    if (e.keyRoot !== e.typeId) continue
    // (A view has no generated values: a root view type keeps its natural key.)
    // (Nor does a table keyed by the reference values of a derived supertype
    // without a table: its key is that type's, as a view's would be.)
    const borrowed = e.root === e.typeId && ctx.subtypes.some(l => l.subId === e.typeId && l.inheritsPreferredIdentifier !== false)
    const want = !nestedOf(e.typeId) && !e.view && !borrowed && (overrides[e.typeId] ?? (surrogates === 'always' || (surrogates === 'composite' && natural.length > 1)))
    if (want) {
      let n = `${e.table}_id`
      if (natural.some(c => c.name === n)) n = `${e.table}_sid`
      e.surrogate = { name: n, sql: 'integer', surrogateOf: e.typeId }
    } else e.surrogate = null
  }
  for (const e of entities.values()) if (e.keyRoot !== e.typeId) e.surrogate = entities.get(e.keyRoot).surrogate

  // The columns that hold a type's natural key: one per leaf of the key,
  // except that a part of a composite identifier whose player has a
  // surrogate is held by that surrogate (one column for the player's
  // leaves, with a foreign key to it), as every reference to it is. Items
  // { from, to } give the leaves of keyOf(typeId) a column holds; sur is the
  // player a surrogate column stands for.
  const natItem = (key, i) => ({ from: i, to: i + 1, sur: null, name: key[i].name, sql: sqlTypeOf(ctx.otById.get(key[i].vtId)), vtId: key[i].vtId, leaf: i, roleRanges: key[i].roleRanges ?? [] })
  const heldMemo = new Map()
  function heldOf(typeId) {
    if (heldMemo.has(typeId)) return heldMemo.get(typeId)
    const key = keyOf(typeId)
    const sch = ctx.otById.get(typeId)?.kind === 'value' ? null : schemeOf(typeId, els)
    let out = null
    if (sch?.kind === 'composite') {
      out = []
      let from = 0
      for (const p of sch.parts) {
        const player = ctx.factById.get(p.factId)?.roles[p.roleIndex]?.objectTypeId
        const n = keyOf(player).length
        const pe = entities.get(player), pr = pe && entities.get(pe.keyRoot)
        if (pr?.surrogate) out.push({ from, to: from + n, sur: player, name: pr.surrogate.name, sql: 'integer', leaf: null })
        else for (const it of heldOf(player)) out.push(it.sur ? { ...it, from: from + it.from, to: from + it.to } : natItem(key, from + it.from))
        from += n
      }
    }
    if (!out) out = key.map((_, i) => natItem(key, i))
    heldMemo.set(typeId, out)
    return out
  }
  // The columns of items holding the leaves [a, b).
  const colRange = (items, [a, b]) => {
    const i = items.findIndex(it => it.from >= a), j = items.findIndex(it => it.from >= b)
    return [i < 0 ? items.length : i, j < 0 ? items.length : j]
  }
  // A column holding an item: a leaf's column takes the value ranges of the
  // leaf's value type and of the role it plays at the end of its
  // identification path (a CHECK each), wherever the key is held, so that
  // every value of the leaf is checked in every column it is in.
  const colOf = ({ from, to, sur, roleRanges, ...c }) => ({ ...c, ranges: sur || !c.vtId ? [] : [...valueRangeOf(c.vtId), ...(roleRanges ?? [])] })
  // Foreign keys from the surrogate columns among columns holding a natural
  // key to the tables they stand for.
  // Foreign keys from columns holding a type's natural key to the tables of
  // the parts of its composite identifier: to a part's player when it has a
  // table (its surrogate column, or the columns of its natural key), else to
  // the tables of that player's own parts. A table that holds the key of a
  // type without a table thus refers to every part it can.
  function partFks(t, typeId, cols) {
    const sch = ctx.otById.get(typeId)?.kind === 'value' ? null : schemeOf(typeId, els)
    if (sch?.kind !== 'composite') return
    const items = heldOf(typeId)
    let from = 0
    for (const p of sch.parts) {
      const player = ctx.factById.get(p.factId)?.roles[p.roleIndex]?.objectTypeId
      const n = keyOf(player).length
      const sub = cols.slice(...colRange(items, [from, from + n]))
      if (entities.has(player)) t.fks.push({ cols: sub.map(c => c.name), refTypeId: player })
      else partFks(t, player, sub)
      from += n
    }
  }
  // The tables a reference to a type points at: its own, or for a fully
  // derived type without a table that inherits its identifier, its nearest
  // supertypes with one (it is a subset of each; that its members meet its
  // rule is carried as a constraint).
  const refsTo = (typeId) => (entities.has(typeId) ? [typeId]
    : derivedEntity(typeId) ? tableSupersOf(typeId).filter(s => entities.has(s) && sameKey(typeId, s)) : [])
  const refAlias = (typeId) => refsTo(typeId)[0] ?? typeId
  // The columns that refer to a player: its surrogate or its natural key.
  const refCols = (typeId) => {
    const e = entities.get(refAlias(typeId))
    const root = e && entities.get(e.keyRoot)
    if (root?.surrogate) return [{ name: root.surrogate.name, sql: 'integer', leaf: null }]
    return heldOf(typeId).map(colOf)
  }

  // ── Tables ──
  const tables = []
  const valueRangeOf = (vtId) => [ctx.otById.get(vtId)?.valueRange].filter(s => Array.isArray(s) && s.length)
  // The columns of a key root's key, as another table holds them.
  const keyColsOf = (root) => (root.surrogate ? [{ ...root.surrogate, generated: null }] : heldOf(root.typeId).map(colOf))
  // The key roots whose key a type's table holds: its own key root's, and
  // for one keyed by its own identifier also the key it shares with its
  // supertypes (superRoot), which its supertypes' key column holds.
  const holdsOf = (id) => {
    const e = entities.get(id)
    return e.ownKey ? [e.keyRoot, superRootOf(id)].filter(Boolean) : [e.keyRoot]
  }
  // For a subtype keyed by its own identifier: the key root that all its
  // supertypes' tables hold, the most specific first (D below B and C, each
  // with an identifier of its own below A: A's key, which b and c hold as
  // a UNIQUE column, so d's a_id can refer to both).
  const superRootMemo = new Map()
  function superRootOf(id) {
    if (superRootMemo.has(id)) return superRootMemo.get(id)
    superRootMemo.set(id, null)
    const lists = tableSupersOf(id).filter(s => entities.has(s)).map(holdsOf)
    const r = lists.length ? (lists[0].find(k => lists.every(l => l.includes(k))) ?? lists[0][0]) : null
    superRootMemo.set(id, r)
    return r
  }
  // Foreign keys from columns holding the key of key root rootId to each
  // supertype of e whose table holds that key (as its primary key, or as
  // its supertypes' key column).
  const superFks = (e, rootId, cols) => {
    for (const s of tableSupersOf(e.typeId)) {
      const se = entities.get(s)
      if (!se) continue
      if (holdsOf(s).includes(rootId)) e.tableObj.fks.push({ cols, refTypeId: s, refRoot: rootId })
      else warn(`${typeName(e.typeId)} is a subtype of ${typeName(s)}, but its table does not hold ${typeName(s)}'s key, so no foreign key says so`)
    }
  }
  for (const e of entities.values()) {
    const t = { name: e.table, kind: e.root === e.typeId ? 'entity' : 'subtype', ownKey: e.ownKey, typeId: e.typeId, columns: [], pk: [], uniques: [], fks: [], checks: [], parts: [] }
    e.tableObj = t
    const colNames = new Set()
    const addCol = (c) => {
      let n = c.name
      for (let i = 2; colNames.has(n); i++) n = `${c.name}_${i}`
      colNames.add(n)
      const col = { ...c, name: n }
      t.columns.push(col)
      return col
    }
    const addCol0 = addCol
    // An objectified fact type identified otherwise than through its link
    // fact types (an identifier of its own, or a supertype's it inherits):
    const roleColumns = (nf) => {
      // With an identifier of its own: keyed by that identifier, as any
      // entity type; its roles are columns of their own (NOT NULL: each
      // instance is a fact), each referring to its player's table, and
      // its uniqueness constraints UNIQUE over them (Halpin's Rmap).
      e.roleCols = nf.roles.map((r) => {
        const player = r.objectTypeId
        const isValue = ctx.otById.get(player)?.kind === 'value'
        const words = snake(r.roleName)
        const cols = refCols(player).map(c => addCol({
          ...c,
          name: isValue ? (words || c.name) : (words ? `${words}_${c.name}` : c.name),
          notNull: true,
          ranges: [...(c.ranges ?? []), ...(isValue && r.valueRange?.length ? [r.valueRange] : [])],
        }))
        if (refsTo(player).length) for (const P of refsTo(player)) t.fks.push({ cols: cols.map(c => c.name), refTypeId: P })
        else if (!isValue) partFks(t, player, cols)
        return cols
      })
      const ucs = [...(nf.preferredUniqueness ?? []), ...(nf.uniqueness ?? []).map(u => u.roles ?? [])].filter(u => u.length)
      const have = (cols) => [t.pk, ...t.uniques].some(k => k && k.length === cols.length && k.every(c => cols.includes(c)))
      for (const u of ucs.length ? ucs : [nf.roles.map((_, i) => i)]) {
        const cols = [...u].sort((a, b) => a - b).flatMap(i => e.roleCols[i].map(c => c.name))
        if (!have(cols)) t.uniques.push(cols)
      }
      if (!ucs.length) warn(`${typeName(nf.id)} has no uniqueness constraint; its roles' columns together are UNIQUE`)
    }
    if (t.kind === 'entity' || e.ownKey) {
      if (e.surrogate) { const s = addCol({ ...e.surrogate, notNull: true, generated: 'identity' }); t.pk = [s.name] }
      const nat = heldOf(e.typeId).map(it => addCol({ ...colOf(it), notNull: true }))
      e.naturalCols = nat
      if (e.surrogate) t.uniques.push(nat.map(c => c.name)); else t.pk = nat.map(c => c.name)
      // An objectified fact type: keyed by its uniqueness constraint.
      const nf = nestedOf(e.typeId)
      if (nf && ownIdOf(nf)) {
        roleColumns(nf)
      } else if (nf) {
        const ranges = []
        let from = 0
        for (const r of nf.roles) { const n = keyOf(r.objectTypeId).length; ranges.push(colRange(heldOf(e.typeId), [from, from + n])); from += n }
        const uc = [...(nf.objectifiedIdentifier ? [nf.objectifiedIdentifier] : []), ...(nf.preferredUniqueness ?? []), ...(nf.uniqueness ?? []).map(u => u.roles ?? [])].filter(u => u.length).sort((a, b) => a.length - b.length)[0]
        if (uc && uc.length < nf.roles.length) {
          t.pk = uc.flatMap(i => nat.slice(...ranges[i]).map(c => c.name))
          t.uniques.push(nat.map(c => c.name))
        }
        // Its other uniqueness constraints: UNIQUE over their roles' columns.
        const colsOf = (u) => [...u].sort((a, b) => a - b).flatMap(i => nat.slice(...ranges[i]).map(c => c.name))
        const have = (cols) => [t.pk, ...t.uniques].some(k => k && k.length === cols.length && k.every(c => cols.includes(c)))
        for (const u of (nf.uniqueness ?? []).map(x => x.roles ?? [])) {
          if (!u.length || u.length >= nf.roles.length) continue
          const cols = colsOf(u)
          if (!have(cols)) t.uniques.push(cols)
        }
        if (!uc) warn(`${typeName(nf.id)} has no uniqueness constraint; its table is keyed by all its columns`)
      }
      // A root view type's table is a view of its reference values.
      if (e.view) t.view = true
      // Parts of the identifier that are entity types with a table: foreign keys.
      partFks(t, e.typeId, nat)
      if (e.ownKey) {
        // Its supertypes' key, as a column of its own: each instance is one
        // instance of the supertypes, and no two are the same one.
        e.superRoot = superRootOf(e.typeId)
        const sup = entities.get(e.superRoot)
        const cols = keyColsOf(sup).map(c => addCol({ ...c, notNull: true }))
        e.superCols = cols
        t.uniques.push(cols.map(c => c.name))
        superFks(e, sup.typeId, cols.map(c => c.name))
      }
    } else {
      // A subtype: its key root's key, as primary key and foreign key to
      // each supertype.
      const cols = keyColsOf(entities.get(e.keyRoot)).map(c => addCol({ ...c, notNull: true }))
      e.keyCols = cols
      t.pk = cols.map(c => c.name)
      // A view takes no foreign keys: its rows are its supertypes'.
      if (e.view) t.view = true
      else superFks(e, e.keyRoot, t.pk)
      // An objectified fact type that inherits its supertype's identifier:
      // its roles are columns of their own.
      const nf = nestedOf(e.typeId)
      if (nf && ownIdOf(nf)) roleColumns(nf)
    }
    // A view type's stored fact types go to a table of their own, keyed
    // like it, with a foreign key to the stored tables holding its members
    // and one to the view (its rows are members: an assertion). A row is
    // there for a member that plays one of them.
    let tgt = t, addTo = addCol
    if (e.view && (absorbed.get(e.typeId) ?? []).some(a => !a.derived)) {
      const b = { name: tableName(`${e.table}_base`), kind: 'subtype', typeId: e.typeId, baseOf: e.typeId, columns: [], pk: [], uniques: [], fks: [], checks: [], parts: [] }
      const names = new Set()
      addTo = (c) => {
        let n = c.name
        for (let i = 2; names.has(n); i++) n = `${c.name}_${i}`
        names.add(n)
        const col = { ...c, name: n }
        b.columns.push(col)
        return col
      }
      const cols = keyColsOf(entities.get(e.keyRoot)).map(c => addTo({ ...c, notNull: true }))
      b.pk = cols.map(c => c.name)
      e.baseObj = b
      e.baseKeyCols = cols
      for (const s of storedSupers(e.typeId)) b.fks.push({ cols: b.pk, refTypeId: s })
      b.fks.push({ cols: b.pk, refTypeId: e.typeId, member: true })
      // A mandatory role of the view type in its stored part: every member
      // has a row there (its columns NOT NULL), a foreign key from the view.
      if ((absorbed.get(e.typeId) ?? []).some(a => !a.derived && a.fact.roles[a.own].mandatory))
        e.tableObj.fks.push({ cols: e.tableObj.pk, refTypeId: e.typeId, toBase: true })
      tgt = b
      note(`${typeName(e.typeId)} is derived: ${e.table} is a view of its members, and its stored fact types are in ${b.name}`)
    }
    // Absorbed fact types.
    for (const a of absorbed.get(e.typeId) ?? []) {
      const t = a.derived || !e.baseObj ? e.tableObj : tgt
      const addCol = t === tgt ? addTo : addCol0
      const f = a.fact
      if (a.other == null) {
        // NOT NULL: true when the row's instance plays the unary, false when
        // it does not (a rule each), so that every row says one of the two
        // and no value is left that no rule reads.
        const c = addCol({ name: readingWords(f) || snake(f.readingParts?.join(' ')) || 'flag', sql: 'boolean', notNull: true })
        t.parts.push({ fact: f, own: 0, other: null, cols: [c], derived: !!a.derived })
        continue
      }
      const role = f.roles[a.other], player = role.objectTypeId
      const words = snake(role.roleName) || readingWords(f)
      const refs = refCols(player)
      const isValue = ctx.otById.get(player)?.kind === 'value'
      const cols = refs.map(r => addCol({
        ...r,
        name: isValue ? (snake(role.roleName) || (words ? `${words}_${r.name}` : r.name)) : (words ? `${words}_${r.name}` : r.name),
        notNull: !!f.roles[a.own].mandatory,
        ranges: [...(r.ranges ?? []), ...(isValue && role.valueRange?.length ? [role.valueRange] : [])],
      }))
      if (simpleUc(f, a.other)) t.uniques.push(cols.map(c => c.name))
      if (refsTo(player).length) for (const P of refsTo(player)) t.fks.push({ cols: cols.map(c => c.name), refTypeId: P })
      else if (!isValue) partFks(t, player, cols)
      // An optional reference of several columns: all filled in or none, or
      // a row could hold part of a reference, which no rule reads (and which
      // a foreign key, MATCH SIMPLE, lets through). (Not for a derived
      // reference: its columns are in the view, and its rule fills them.)
      if (cols.length > 1 && !f.roles[a.own].mandatory && !a.derived) {
        const qn = cols.map(c => quoteIdent(c.name))
        let name = `${t.name}_${cols.map(c => c.name).join('_')}_check`.slice(0, 63)
        for (let i = 2; t.checks.some(x => x.name === name); i++) name = `${name.slice(0, 60)}_${i}`
        t.checks.push({ name, cond: `(${qn.map(n => `${n} IS NULL`).join(' AND ')}) OR (${qn.map(n => `${n} IS NOT NULL`).join(' AND ')})` })
        note(`${cols.map(c => c.name).join(', ')} of ${t.name} are filled in together (a CHECK)`)
      }
      t.parts.push({ fact: f, own: a.own, other: a.other, cols, derived: !!a.derived, semi: !!a.semi })
    }
    tables.push(t)
    if (e.baseObj) {
      // No row without a fact: one of its columns is filled in.
      const b = e.baseObj
      const cs = b.parts.flatMap(p => p.cols.slice(0, 1))
      if (cs.length) b.checks.push({ name: `${b.name}_check`.slice(0, 63), cond: cs.map(c => `${quoteIdent(c.name)} IS NOT NULL`).join(' OR ') })
      tables.push(b)
    }
  }
  for (const f of factTables) {
    const label = snake([...f.roles.map(r => typeName(r.objectTypeId)), readingWords(f)].join(' '))
    const t = { name: tableName(f.objectified && f.objectifiedName ? snake(f.objectifiedName) : snake(plainParts(f.readingParts ?? [], f.roles.length)
      .flatMap((w, i) => [w, i < f.roles.length ? typeName(f.roles[i].objectTypeId) : '']).join(' ')) || label),
      kind: 'fact', factId: f.id, derived: f.derivation === 'derived', semi: asView(f) && f.derivation === 'semiDerived' && !!f.derivationRule && f.roles.length >= 2, columns: [], pk: [], uniques: [], fks: [], checks: [], roleCols: [] }
    const colNames = new Set()
    const players = f.roles.map(r => r.objectTypeId)
    f.roles.forEach((role, i) => {
      const twice = players.filter(p => p === role.objectTypeId).length > 1
      const prefix = snake(role.roleName) || (twice && i > 0 ? snake(f.readingParts?.[i] ?? '') : '')
      const cols = refCols(role.objectTypeId).map(r => {
        let n = prefix && prefix !== r.name ? `${prefix}_${r.name}` : r.name
        for (let k = 2; colNames.has(n); k++) n = `${r.name}_${k}`
        colNames.add(n)
        const c = { ...r, name: n, notNull: true, ranges: [...(r.ranges ?? []), ...(ctx.otById.get(role.objectTypeId)?.kind === 'value' && role.valueRange?.length ? [role.valueRange] : [])] }
        t.columns.push(c)
        return c
      })
      t.roleCols.push(cols)
      if (refsTo(role.objectTypeId).length) for (const P of refsTo(role.objectTypeId)) t.fks.push({ cols: cols.map(c => c.name), refTypeId: P })
      else partFks(t, role.objectTypeId, cols)
    })
    const ucs = [...(f.preferredUniqueness ?? []), ...(f.uniqueness ?? []).map(u => u.roles ?? [])].filter(u => u.length)
    const keyOfUc = (u) => [...new Set(u)].flatMap(i => t.roleCols[i].map(c => c.name))
    const seenUc = new Set()
    for (const u of ucs) {
      const k = keyOfUc(u)
      if (seenUc.has(k.join())) continue
      seenUc.add(k.join())
      if (!t.pk.length) t.pk = k; else t.uniques.push(k)
    }
    if (!t.pk.length) { t.pk = t.columns.map(c => c.name); warn(`${factLabel(f, typeName)} has no uniqueness constraint; its table is keyed by all its columns`) }
    tables.push(t)
  }
  // External constraints over roles that all became columns of one table:
  // CHECKs of that table.
  for (const c of ctx.constraints) {
    const ck = constraintCheck(c, tables)
    if (!ck) continue
    const { t, cond, cols, names } = ck
    let name = snake(c.name) || `${t.name}_${names.join('_')}_check`
    name = name.slice(0, 63)
    for (let i = 2; t.checks.some(x => x.name === name); i++) name = `${name.slice(0, 60)}_${i}`
    t.checks.push({ name, cond, constraintId: c.id })
    note(`${CHECK_KINDS[c.constraintType]} over ${cols.join(', ')} becomes a CHECK of ${t.name}`)
  }
  // A reference to a view type: a foreign key to the stored tables holding
  // its members too (the one to the view is an assertion).
  for (const t of tables) for (const fk of [...t.fks]) {
    if (fk.direct || !viewTypes.has(fk.refTypeId) || fk.member || fk.toBase) continue
    for (const s of storedSupers(fk.refTypeId)) if (!t.fks.some(x => x.refTypeId === s && x.cols.join() === fk.cols.join())) t.fks.push({ cols: fk.cols, refTypeId: s })
  }
  // A mandatory role of a view type outside its stored part (a reference to
  // it, a table of a fact type it plays): every member is in the columns
  // holding the role, a foreign key from the view to them (not a key: an
  // assertion), as the one to d_base is for its stored part.
  const mandatoryAt = (f, i, t, cols) => {
    const D = f.roles[i].objectTypeId
    if (!viewTypes.has(D) || !f.roles[i].mandatory || f.derivation === 'derived') return
    const e = entities.get(D)
    if (!e?.tableObj || t === e.tableObj || t === e.baseObj) return
    e.tableObj.fks.push({ cols: e.tableObj.pk, refTable: t.name, refCols: cols.map(c => c.name), direct: true })
  }
  for (const t of tables) {
    for (const p of t.parts ?? []) if (p.other != null) mandatoryAt(p.fact, p.other, t, p.cols)
    if (t.kind === 'fact') { const f = ctx.factById.get(t.factId); f?.roles.forEach((_, i) => mandatoryAt(f, i, t, t.roleCols[i])) }
  }
  // Foreign keys resolved to their table and columns.
  for (const t of tables) for (const fk of t.fks) {
    if (fk.direct) continue
    const e = entities.get(fk.refTypeId)
    const root = entities.get(e.keyRoot)
    if (fk.toBase) { fk.refTable = e.baseObj.name; fk.refCols = e.baseKeyCols.map(c => c.name); continue }
    fk.refTable = e.tableObj.name
    if (fk.refRoot && fk.refRoot !== e.keyRoot) { fk.refCols = e.superCols.map(c => c.name); continue }
    fk.refCols = root.surrogate ? [root.surrogate.name] : e.keyCols ? e.keyCols.map(c => c.name) : e.naturalCols.map(c => c.name)
  }
  note(`${tables.length} tables: ${tables.filter(t => t.kind === 'entity').length} for entity types, ${tables.filter(t => t.kind === 'subtype').length} for subtypes, ${tables.filter(t => t.kind === 'fact').length} for fact types`)
  const nSur = [...entities.values()].filter(e => e.root === e.typeId && e.surrogate).length
  if (nSur) note(`${nSur} surrogate key${nSur === 1 ? '' : 's'} (generated as identity); natural keys stay UNIQUE`)
  // The derived elements T has no view or derived column of: a fully
  // derived one is not there, a semi-derived one is stored whole. Constraints
  // over them are carried with their rules unfolded (unfoldDerived.js).
  const written = new Set([...viewTypes, ...[...absorbed.values()].flat().filter(a => a.derived || a.semi).map(a => a.fact.id),
    ...tables.filter(t => t.factId && (t.derived || t.semi)).map(t => t.factId), ...[...entities.values()].filter(e => e.semi).map(e => e.typeId)])
  const notViews = new Set(derivedEls.map(x => x.id).filter(id => !written.has(id)))
  return { tables, entities, keyOf, heldOf, refCols, refAlias, ctx, els, log, skipped, viewTypes, notViews,
    derivedEls: derivedEls.map(x => ({ id: x.id, label: x.name ?? factLabel(x, typeName), kind: x.derivation, fact: !ctx.otById.has(x.id), asView: x.asView !== false, forcedBy: forced.get(x.id) ?? null, cant: cant.get(x.id) ?? null })) }
}

const CHECK_KINDS = { inclusiveOr: 'An inclusive-or', exclusiveOr: 'An exclusive-or', exclusion: 'An exclusion', equality: 'An equality', subset: 'A subset constraint' }

// The CHECK condition of an external constraint whose sequences are single
// roles of fact types absorbed into one table, each on the side of the
// table's own entity type: { t, cond, cols } or null. Each role is played by
// a row when its columns are all filled in (a unary: when its column is
// true), a condition that is never NULL, so they combine as in two-valued
// logic: inclusive-or p₁ OR p₂ …, exclusive-or that and ¬pᵢ OR ¬pⱼ for each
// pair, exclusion ¬pᵢ OR ¬pⱼ, equality (p₁ AND p₂) OR (¬p₁ AND ¬p₂), subset
// ¬p₁ OR p₂, where ¬p of a column is c IS NULL.
function constraintCheck(c, tables) {
  if (!CHECK_KINDS[c.constraintType] || c.deontic || c.frequency) return null
  const seqs = c.sequences ?? []
  if (seqs.length < 2 || seqs.some(s => s.length !== 1 || s[0]?.kind !== 'role')) return null
  if ((c.subtypeIds ?? []).length) return null
  let table = null
  const parts = []
  for (const [m] of seqs) {
    let found = null
    for (const t of tables) for (const p of t.parts ?? []) if (p.fact.id === m.factId && p.own === m.roleIndex) found = { t, p }
    if (!found || found.p.derived || found.p.semi || (table && found.t !== table)) return null
    table = found.t
    parts.push(found.p)
  }
  const q = quoteIdent
  // Each role as a condition that holds when the row plays it, and one that
  // holds when it does not, both written so they can stand next to AND.
  const plays = parts.map(p => {
    if (p.other == null) { const c = q(p.cols[0].name); return { yes: `${c} IS NOT NULL AND ${c}`, no: `(${c} IS NULL OR NOT ${c})` } }
    if (p.cols.length === 1) { const c = q(p.cols[0].name); return { yes: `${c} IS NOT NULL`, no: `${c} IS NULL` } }
    return { yes: p.cols.map(x => `${q(x.name)} IS NOT NULL`).join(' AND '), no: `(${p.cols.map(x => `${q(x.name)} IS NULL`).join(' OR ')})` }
  })
  const par = (x) => `(${x})`
  const ors = (xs) => xs.join(' OR ')
  // Whether x is one parenthesised group, not (a) OR (b).
  const whole = (x) => {
    if (!x.startsWith('(')) return false
    let d = 0
    for (let i = 0; i < x.length; i++) { d += x[i] === '(' ? 1 : x[i] === ')' ? -1 : 0; if (d === 0) return i === x.length - 1 }
    return false
  }
  const ands = (xs) => xs.length === 1 ? xs[0] : xs.map(x => (/ OR /.test(x) && !whole(x) ? par(x) : x)).join(' AND ')
  const pairs = []
  for (let i = 0; i < plays.length; i++) for (let j = i + 1; j < plays.length; j++) pairs.push(ors([plays[i].no, plays[j].no]))
  const yesOr = ors(plays.map(x => (/ AND /.test(x.yes) ? par(x.yes) : x.yes)))
  let cond
  const type = c.constraintType === 'inclusiveOr' && c.exclusive ? 'exclusiveOr' : c.constraintType
  if (type === 'inclusiveOr') cond = yesOr
  else if (type === 'exclusiveOr') cond = ands([yesOr, ...pairs])
  else if (type === 'exclusion') cond = ands(pairs)
  else if (type === 'equality') cond = ands(plays.slice(1).map(x => ors([par(ands([plays[0].yes, x.yes])), par(ands([plays[0].no, x.no]))])))
  else if (type === 'subset') { if (plays.length !== 2) return null; cond = ors([plays[0].no, / AND /.test(plays[1].yes) ? par(plays[1].yes) : plays[1].yes]) }
  if (!cond) return null
  return { t: table, cond, cols: parts.flatMap(p => p.cols.map(x => x.name)), names: parts.map(p => p.cols[0].name) }
}

// The state with the user's choices of views per derived element (Generate
// tables' dialog: { [elementId]: true | false }) put on the elements.
export function withViewChoices(state, choices) {
  if (!choices || !Object.keys(choices).length) return state
  const put = (x) => (x.id in choices ? (choices[x.id] ? (({ asView, ...rest }) => rest)(x) : { ...x, asView: false }) : x)
  return { ...state, objectTypes: state.objectTypes.map(put), facts: state.facts.map(put) }
}

function factLabel(f, typeName) {
  const parts = plainParts(f.readingParts ?? [], f.roles.length)
  return f.roles.map((r, i) => [parts[i], typeName(r.objectTypeId)].filter(x => x?.trim()).join(' ')).join(' ') + (parts[f.roles.length]?.trim() ? ` ${parts[f.roles.length].trim()}` : '')
}

// ── DDL ──────────────────────────────────────────────────────────────────────

export function planDdl(plan, schemaName = 'ORM2') {
  const q = quoteIdent
  const lines = [`-- PostgreSQL DDL generated by FreeFBM from ${schemaName}`, '']
  const fkLines = []
  for (const t of plan.tables) {
    const items = t.columns.map(c => {
      let s = `  ${q(c.name)} ${c.sql}${c.generated === 'identity' ? ' generated by default as identity' : ''}${c.notNull ? ' NOT NULL' : ''}`
      for (const specs of c.ranges ?? []) {
        const numeric = /^(integer|smallint|bigint|numeric|real|double precision)/.test(c.sql)
        const cond = rangeSql(q(c.name), specs, numeric)
        if (cond) s += ` CHECK (${cond})`
      }
      return s
    })
    if (t.pk.length) items.push(`  PRIMARY KEY (${t.pk.map(q).join(', ')})`)
    for (const u of t.uniques) items.push(`  UNIQUE (${u.map(q).join(', ')})`)
    for (const ck of t.checks ?? []) items.push(`  CONSTRAINT ${q(ck.name)} CHECK (${ck.cond})`)
    lines.push(`CREATE TABLE ${q(t.name)} (`, items.join(',\n'), ');', '')
    for (const fk of t.fks) fkLines.push(`ALTER TABLE ${q(t.name)} ADD FOREIGN KEY (${fk.cols.map(q).join(', ')}) REFERENCES ${q(fk.refTable)} (${fk.refCols.map(q).join(', ')});`)
  }
  return [...lines, ...fkLines, ''].join('\n')
}

// ── Mapping rules ────────────────────────────────────────────────────────────

const and = (parts) => (parts.length === 1 ? parts[0] : { t: 'and', args: parts })
const exists = (vars, body) => vars.reduceRight((b, v) => ({ t: 'exists', v, body: b }), body)
const bindAtom = (id, y) => ({ t: 'vcmp', op: '≈', left: { t: 'var', id }, right: { t: 'fv', y } })

// A rule's patterns are built in a scope that hands out variable ids.
function scope() {
  let n = 0
  const vars = [], atoms = []
  return { vars, atoms, mk: (typeId) => { const v = { id: `r${++n}`, typeId }; vars.push(v); return v.id } }
}

// ORM2 atoms identifying variable id of typeId by frontier names (one per
// leaf of its natural key).
function identify(sc, plan, id, typeId, names) {
  const { ctx, els } = plan
  const t = ctx.otById.get(typeId)
  if (t?.kind === 'value') { sc.atoms.push(bindAtom(id, names[0])); return }
  const sch = schemeOf(typeId, els)
  const parts = sch?.kind === 'refMode'
    ? [{ factId: sch.rm.factId, entityRoleIndex: 1 - sch.rm.vtRoleIndex, roleIndex: sch.rm.vtRoleIndex }]
    : sch?.parts ?? []
  let from = 0
  for (const p of parts) {
    const f = ctx.factById.get(p.factId)
    const player = f.roles[p.roleIndex].objectTypeId
    const n = plan.keyOf(player).length
    const w = sc.mk(player)
    const args = f.roles.map(() => null)
    args[p.entityRoleIndex] = id
    args[p.roleIndex] = w
    sc.atoms.push({ t: 'fact', factId: f.id, args })
    identify(sc, plan, w, player, names.slice(from, from + n))
    from += n
  }
}

// Relational side: args for the columns that refer to a player, given the
// frontier names of its natural key; a surrogate is joined through its
// table's row with the natural key.
function refArgs(rsc, plan, rel, typeId, cols, names) {
  typeId = plan.refAlias?.(typeId) ?? typeId
  const e = plan.entities.get(typeId)
  const root = e && plan.entities.get(e.keyRoot)
  if (!root?.surrogate) return heldArgs(rsc, plan, rel, cols, plan.heldOf(typeId), names)
  return { [rel.col(cols[0].table, cols[0].name)]: { k: 'var', v: joinRoot(rsc, plan, rel, typeId, names) } }
}
// The row of a type's key root with the natural key names; its surrogate
// variable.
function joinRoot(rsc, plan, rel, typeId, names) {
  const root = plan.entities.get(plan.entities.get(typeId).keyRoot)
  const rootCol = rel.colObj(root.tableObj.name, root.surrogate.name)
  const s = rsc.mk(rootCol.vt.id)
  rsc.atoms.push({ t: 'rel', tableId: rel.table(root.tableObj.name), args: {
    [rootCol.fact.id]: { k: 'var', v: s },
    ...heldArgs(rsc, plan, rel, root.naturalCols.map(c => ({ table: root.tableObj.name, name: c.name })), plan.heldOf(root.typeId), names),
  } })
  return s
}
// Args for columns holding a natural key (items from heldOf): a leaf's
// frontier name, or a part's surrogate joined through its row.
function heldArgs(rsc, plan, rel, cols, items, names) {
  return Object.fromEntries(cols.map((c, i) => {
    const it = items[i]
    const arg = it.sur ? { k: 'var', v: joinRoot(rsc, plan, rel, it.sur, names.slice(it.from, it.to)) } : { k: 'fv', y: names[it.from] }
    return [rel.col(c.table, c.name), arg]
  }))
}

function buildRules(plan, rel) {
  const rules = []
  // Rules of derived elements: rule id → { factId, table, kind, roleNames }
  // (the frontier names of each role's leaves), for their views.
  const derived = new Map()
  const typeName = (id) => plan.ctx.otById.get(id)?.name ?? plan.ctx.factById.get(id)?.objectifiedName ?? '?'
  const push = (name, osc, oMain, rsc, rMain) => rules.push({
    id: uid(), name,
    source: exists(osc.vars, and([...(oMain ? [oMain] : []), ...osc.atoms])),
    target: exists(rsc.vars, and([rMain, ...rsc.atoms])),
  })
  // The frontier names of a table row's key (its key root's natural
  // columns), and the row's arguments for them.
  const rowKey = (e, rsc, t = e.tableObj) => {
    const root = plan.entities.get(e.keyRoot)
    const ys = plan.keyOf(e.keyRoot).map(c => c.name)
    const own = (cols) => heldArgs(rsc, plan, rel, cols.map(c => ({ table: t.name, name: c.name })), plan.heldOf(e.keyRoot), ys)
    const keyCols = t === e.baseObj ? e.baseKeyCols : e.keyCols
    if (t.kind === 'entity' || e.ownKey) return { names: ys, args: own(e.naturalCols) }
    if (!root.surrogate) return { names: ys, args: own(keyCols) }
    return { names: ys, args: refArgs(rsc, plan, rel, e.keyRoot, [{ table: t.name, name: keyCols[0].name }], ys) }
  }
  // The frontier names for a player referred to by columns: the columns'
  // names, or for a surrogate, names after the column for its natural key.
  const viaSurrogate = (col, typeId) => {
    const key = plan.keyOf(typeId)
    const base = col.name.replace(/_(s?id)$/, '')
    return key.map(c => (key.length === 1 ? col.name : `${base}_${c.name}`))
  }
  const refNames = (player, cols) => {
    // (A derived type without a table is referred to through its nearest
    // supertype with one, as refCols and refArgs do.)
    player = plan.refAlias?.(player) ?? player
    const e = plan.entities.get(player)
    if (e && plan.entities.get(e.keyRoot).surrogate) return viaSurrogate(cols[0], player)
    const out = plan.heldOf(player).flatMap((it, i) => (it.sur ? viaSurrogate(cols[i], it.sur) : [cols[i].name]))
    const seen = new Set()
    return out.map(n => { let m = n; for (let k = 2; seen.has(m); k++) m = `${n}_${k}`; seen.add(m); return m })
  }
  for (const e of plan.entities.values()) {
    const t = e.tableObj
    // The table's rows: the instances of the entity type.
    {
      const osc = scope(), rsc = scope()
      const k = rowKey(e, rsc)
      const x = osc.mk(e.typeId)
      identify(osc, plan, x, e.typeId, k.names)
      let typeAtom = t.kind === 'subtype' ? { t: 'type', typeId: e.typeId, arg: x } : null
      // A subtype keyed by its own identifier also holds its supertypes' key.
      if (e.ownKey) {
        const sup = e.superRoot
        const ys = refNames(sup, e.superCols).map(n => (k.names.includes(n) ? `super_${n}` : n))
        identify(osc, plan, x, sup, ys)
        Object.assign(k.args, refArgs(rsc, plan, rel, sup, e.superCols.map(c => ({ table: t.name, name: c.name })), ys))
      }
      // One with an identifier of its own: its roles' columns name its
      // players through its link fact types.
      if (e.roleCols) {
        const nf0 = plan.ctx.factById.get(e.typeId)
        nf0.roles.forEach((r, i) => {
          const w = osc.mk(r.objectTypeId)
          osc.atoms.push({ t: 'fact', factId: `${nf0.id}_il_${i}`, args: [x, w] })
          const ys = refNames(r.objectTypeId, e.roleCols[i]).map(n => (k.names.includes(n) ? `role_${n}` : n))
          identify(osc, plan, w, r.objectTypeId, ys)
          Object.assign(k.args, refArgs(rsc, plan, rel, r.objectTypeId, e.roleCols[i].map(c => ({ table: t.name, name: c.name })), ys))
        })
      }
      // An objectified fact type's row is also a fact of it: its players are
      // the ones the implied links name.
      const nf = plan.ctx.factById.get(e.typeId)
      if (nf?.objectified && !nf._link) {
        const args = nf.roles.map((_, i) => osc.atoms.find(a => a.t === 'fact' && a.factId === `${nf.id}_il_${i}` && a.args[0] === x)?.args[1] ?? null)
        if (args.every(Boolean)) typeAtom = { t: 'fact', factId: nf.id, args }
      }
      push(typeName(e.typeId), osc, typeAtom, rsc, { t: 'rel', tableId: rel.table(t.name), args: k.args })
      if (e.view || (e.semi && !e.ownKey)) derived.set(rules.at(-1).id, { typeId: e.typeId, table: t.name, kind: 'table', roleNames: [k.names], semi: !e.view })
    }
    // Absorbed fact types (a view type's: in its stored part).
    for (const [t, p] of [...e.tableObj.parts.map(p => [e.tableObj, p]), ...(e.baseObj?.parts ?? []).map(p => [e.baseObj, p])]) {
      const osc = scope(), rsc = scope()
      const k = rowKey(e, rsc, t)
      const f = p.fact
      let falseRule = null
      const args = f.roles.map(() => null)
      const x = osc.mk(f.roles[p.own].objectTypeId)
      args[p.own] = x
      identify(osc, plan, x, f.roles[p.own].objectTypeId, k.names)
      const relArgs = { ...k.args }
      if (p.other == null) {
        relArgs[rel.col(t.name, p.cols[0].name)] = { k: 'const', text: 'true' }
        // The rows with false: instances that do not play it.
        const nsc = scope(), nrsc = scope()
        const nk = rowKey(e, nrsc, t)
        const nx = nsc.mk(f.roles[0].objectTypeId)
        identify(nsc, plan, nx, f.roles[0].objectTypeId, nk.names)
        nsc.atoms.push({ t: 'not', arg: { t: 'fact', factId: f.id, args: [nx] } })
        push(`${factLabel(f, typeName)}: false`, nsc, null, nrsc, { t: 'rel', tableId: rel.table(t.name), args: { ...nk.args, [rel.col(t.name, p.cols[0].name)]: { k: 'const', text: 'false' } } })
        if (p.derived) falseRule = rules.at(-1)
      } else {
        const player = f.roles[p.other].objectTypeId
        const ys = refNames(player, p.cols)
        const y = osc.mk(player)
        args[p.other] = y
        identify(osc, plan, y, player, ys)
        Object.assign(relArgs, refArgs(rsc, plan, rel, player, p.cols.map(c => ({ table: t.name, name: c.name })), ys))
      }
      push(factLabel(f, typeName), osc, { t: 'fact', factId: f.id, args }, rsc, { t: 'rel', tableId: rel.table(t.name), args: relArgs })
      if (p.derived && p.other == null) {
        // A derived unary: the column is true where its rule holds, false
        // elsewhere; both rules are the view's.
        derived.set(rules.at(-1).id, { factId: f.id, table: t.name, kind: 'columns', roleNames: [k.names], cols: p.cols.map(c => rel.col(t.name, c.name)), flag: true, also: [falseRule.id] })
      } else if (p.derived || p.semi) {
        const roleNames = []
        roleNames[p.own] = k.names
        roleNames[p.other] = refNames(f.roles[p.other].objectTypeId, p.cols)
        derived.set(rules.at(-1).id, { factId: f.id, table: t.name, kind: 'columns', roleNames, cols: p.cols.map(c => rel.col(t.name, c.name)), semi: p.semi })
      }
    }
  }
  // Fact tables.
  for (const t of plan.tables.filter(x => x.kind === 'fact')) {
    const f = plan.ctx.factById.get(t.factId)
    const osc = scope(), rsc = scope()
    const args = [], relArgs = {}, roleNames = []
    f.roles.forEach((r, i) => {
      const cols = t.roleCols[i]
      const ys = refNames(r.objectTypeId, cols)
      roleNames.push(ys)
      const x = osc.mk(r.objectTypeId)
      args.push(x)
      identify(osc, plan, x, r.objectTypeId, ys)
      Object.assign(relArgs, refArgs(rsc, plan, rel, r.objectTypeId, cols.map(c => ({ table: t.name, name: c.name })), ys))
    })
    push(factLabel(f, typeName), osc, { t: 'fact', factId: f.id, args }, rsc, { t: 'rel', tableId: rel.table(t.name), args: relArgs })
    if (t.derived || t.semi) derived.set(rules.at(-1).id, { factId: f.id, table: t.name, kind: 'table', roleNames, semi: t.semi })
  }
  // (A semi-derived element's rule carries its stored part, so runs keep it.)
  const also = new Set([...derived.values()].flatMap(d => d.also ?? []))
  for (const r of rules) if ((derived.has(r.id) && !derived.get(r.id).semi) || also.has(r.id)) r.derived = true
  return { rules, derived }
}

export function generateRelational(state, ormSchemaId, opts = {}) {
  // A derived element whose rule can't be written as a view is generated
  // again as one without a view (a fully derived one left out, a
  // semi-derived one stored whole), rather than stored with what S derives:
  // so T holds only what S stores, and its rule is carried as constraints.
  let cant = new Map()
  for (let round = 0; ; round++) {
    const g = generateOnce(state, ormSchemaId, { ...opts, cant })
    const fresh = [...g.failed].filter(([id]) => !cant.has(id))
    if (!fresh.length || round >= 4) return g
    cant = new Map([...cant, ...fresh])
  }
}

// The derived elements whose rule can't be written as a view, with why: what
// Generate finds by generating (the dialog's preview plans with it).
export function viewFailures(state, ormSchemaId, opts = {}) {
  let cant = new Map()
  for (let round = 0; round < 5; round++) {
    const g = generateOnce(state, ormSchemaId, { ...opts, cant })
    const fresh = [...g.failed].filter(([id]) => !cant.has(id))
    if (!fresh.length) break
    cant = new Map([...cant, ...fresh])
  }
  return cant
}

function generateOnce(state, ormSchemaId, { schemaId = null, surrogates = 'never', overrides = {}, mappingName = null, schemaName = 'ORM2', cant = new Map() } = {}) {
  const plan = planRelational(state, ormSchemaId, { surrogates, overrides, cant })
  const sql = planDdl(plan, schemaName)
  const built = importPostgresDdl(sql, { schemaId, diagramName: 'Tables' })
  const rm = relationalModel({ objectTypes: built.objectTypes, facts: built.facts, constraints: built.constraints }, null)
  const byName = new Map(rm.tables.map(t => [t.name, t]))
  const rel = {
    table: (name) => byName.get(name)?.id,
    colObj: (table, col) => byName.get(table)?.columns.find(c => c.name === col),
    col: (table, col) => byName.get(table)?.columns.find(c => c.name === col)?.fact.id,
  }
  const { rules, derived } = buildRules(plan, rel)
  const mapping = { id: uid(), name: mappingName ?? 'ORM2 to tables', sourceSchemaId: ormSchemaId, targetSchemaId: schemaId, rules }
  const log = [...plan.log, ...built.log.filter(l => l.level === 'warn')]
  const failed = new Map()   // element → why its rule can't be a view
  if (derived.size) Object.assign(built, withViews(state, plan, built, mapping, derived, byName, log, failed))
  return { sql, built, mapping, plan, log, failed }
}

// ── Views of derived elements ────────────────────────────────────────────────

// The built tables with a table rule for each derived element: its rule over
// S unfolded through the mapping's other rules (fold.js) into a query over
// the tables, the head the row its mapping rule names. A fact table becomes
// a view (kind table), an absorbed column a derived column of its table
// (kind columns, the table then a view over its stored part). Elements are
// done in the order their rules use each other, so a view may read another.
// An element whose rule can't be unfolded keeps its place as stored, with
// a warning. Returns { objectTypes, facts } of the built schema.
function withViews(state, plan, built, mapping, derived, byName, log, failed = new Map()) {
  const T = mapping.targetSchemaId ?? '__rmap_target__'
  const tag = (xs) => xs.map(x => (x.schemaId ? x : { ...x, schemaId: T }))
  let st = {
    ...state,
    schemas: [...(state.schemas ?? []), { id: T, name: 'T', profile: 'relational' }],
    objectTypes: [...state.objectTypes, ...tag(built.objectTypes)],
    facts: [...state.facts, ...tag(built.facts)],
    constraints: [...(state.constraints ?? []), ...tag(built.constraints)],
  }
  const m = { ...mapping, targetSchemaId: T }
  const typeName = (id) => plan.ctx.otById.get(id)?.name ?? '?'
  const ruleOf = new Map([...derived].map(([rid, d]) => [d.factId ?? d.typeId, rid]))
  const order = derivedOrder(plan.ctx, [...derived.values()].map(d => d.factId ?? d.typeId))
  const done = new Set()
  // The other rules of a derived element (a unary's false rows), by rule.
  const alsoOf = new Map([...derived].flatMap(([rid, d]) => (d.also ?? []).map(a => [a, rid])))
  const stored = (rid) => { for (const r of m.rules) if (r.id === rid || alsoOf.get(r.id) === rid) r.derived = false }
  for (const elId of order) {
    const rid = ruleOf.get(elId), d = derived.get(rid)
    const f = d.factId ? plan.ctx.factById.get(elId) : plan.ctx.otById.get(elId)
    const label = d.factId ? factLabel(f, typeName) : f.name
    const own = m.rules.find(r => r.id === rid)
    const what = d.semi ? 'semi-derived' : 'derived'
    const stays = d.semi ? 'it is stored without its rule' : 'it is stored'
    // A semi-derived rule that reads its own element (a least fixpoint) is
    // a recursive view of its fact table (its stored rows, then the rule's
    // over what is there so far); not yet as a column of another table.
    if (d.semi && JSON.stringify(f.derivationRule ?? null).includes(JSON.stringify(elId)) && !(d.factId && d.kind === 'table')) {
      log.push({ level: 'warn', text: `${label} is semi-derived and its rule reads itself, so ${stays} (a recursive view is written only for a fact table)` })
      failed.set(elId, 'its rule reads itself, and a recursive view is written only for a fact table')
      continue
    }
    // The other rules, with those of derived elements not yet done left
    // out (a semi-derived element's carries its stored part: kept).
    const usable = { ...m, rules: m.rules.filter(r => (!derived.has(r.id) || derived.get(r.id).semi || done.has(r.id)) && !(alsoOf.has(r.id) && !done.has(alsoOf.get(r.id)))) }
    const u = unfoldDerived(st, usable, f, d.factId ? 'fact' : 'type', 'source')
    const tb = byName.get(d.table)
    const head = u.error ? null : viewRule(own, d, u, tb)
    if (!head) {
      log.push({ level: 'warn', text: `${label} is ${what}, but its rule can't be written over the tables (${u.error ?? 'its key is not in its rule'}), so ${stays}` })
      failed.set(elId, u.error ?? 'its key is not in its rule')
      stored(rid)
      continue
    }
    const rule = { id: uid(), name: label, kind: d.kind, mode: d.semi ? 'semiDerived' : 'derived', body: head.body, head: head.head }
    st = { ...st, objectTypes: st.objectTypes.map(o => (o.id === tb.id ? { ...o, tableRules: [...(o.tableRules ?? []), rule] } : o)) }
    const c = compileTableRulesInto(st, tb.id)
    const problems = checkTableRule(st, st.objectTypes.find(o => o.id === tb.id), rule).filter(i => i.severity === 'error')
    if (problems.length) {
      log.push({ level: 'warn', text: `${label} is ${what}, but its view over ${d.table} has problems (${problems[0].text}), so ${stays}` })
      failed.set(elId, `its view over ${d.table} has problems: ${problems[0].text}`)
      st = { ...st, objectTypes: st.objectTypes.map(o => (o.id === tb.id ? { ...o, tableRules: (o.tableRules ?? []).filter(r => r.id !== rule.id) } : o)) }
      stored(rid)
      continue
    }
    st = { ...st, objectTypes: c.objectTypes, facts: c.facts }
    done.add(rid)
    log.push({ level: 'note', text: d.semi && d.typeId ? `${label} is semi-derived: ${d.table} is a view of its stored members (${d.table}_base) and its rule's` : d.semi ? `${label} is semi-derived: ${d.kind === 'table' ? `${d.table} is a view of its stored rows (${d.table}_base) and its rule's` : `a column of ${d.table}, stored or else computed by its rule (${d.table} is a view over ${d.table}_base)`}` : d.typeId ? `${label} is derived: ${d.table} is a view of its members` : d.kind === 'table' ? `${label} is derived: ${d.table} is a view of its rule` : `${label} is derived: a column of ${d.table} computed by its rule (${d.table} is a view over its stored part)` })
  }
  const ids = new Set(built.objectTypes.map(o => o.id)), fids = new Set(built.facts.map(f => f.id))
  const back = (x) => (mapping.targetSchemaId ? x : { ...x, schemaId: null })
  return { objectTypes: st.objectTypes.filter(o => ids.has(o.id)).map(back), facts: st.facts.filter(f => fids.has(f.id)).map(back) }
}

// The derived fact types in an order in which each comes after those its
// rule uses (a cycle, which a fully derived rule can't have, at the end).
function derivedOrder(ctx, ids) {
  const set = new Set(ids)
  const uses = new Map(ids.map(id => {
    const s = JSON.stringify((ctx.factById.get(id) ?? ctx.otById.get(id))?.derivationRule ?? null)
    return [id, ids.filter(o => o !== id && s.includes(JSON.stringify(o)))]
  }))
  const out = [], done = new Set()
  for (let progress = true; progress;) {
    progress = false
    for (const id of ids) if (!done.has(id) && uses.get(id).every(o => done.has(o) || !set.has(o))) { out.push(id); done.add(id); progress = true }
  }
  return [...out, ...ids.filter(id => !done.has(id))]
}

// The table rule of a derived element: { head, body } from its mapping rule
// (the row it names, and the joins through surrogate rows) and its unfolded
// rule u (the query over the tables, with frontier names u.rootNames per
// role and leaf). Null when a name of the row is not in the query.
function viewRule(own, d, u, tb) {
  // The mapping rule's frontier names, per role and leaf, as the query names them.
  const ren = new Map()
  // (A type's names are its key's, one list; the rule's are per reference part.)
  const roots = d.typeId ? [u.rootNames.flat()] : u.rootNames
  for (let i = 0; i < d.roleNames.length; i++) {
    const a = d.roleNames[i] ?? [], b = roots[i] ?? []
    if (a.length !== b.length) return null
    a.forEach((y, j) => ren.set(y, b[j]))
  }
  const name = (y) => ren.get(y) ?? y
  // The target side: ∃R (row ∧ joins).
  const vars = [], atoms = []
  const walk = (n) => {
    if (n?.t === 'exists') { vars.push(n.v); walk(n.body); return }
    if (n?.t === 'and') { n.args.forEach(walk); return }
    atoms.push(n)
  }
  walk(own.target)
  const [row, ...joins] = atoms
  if (row?.t !== 'rel') return null
  // Variables of the row (surrogates) become frontier names of their own.
  const taken = new Set(u.rootNames.flat())
  const varName = new Map()
  for (const a of Object.values(row.args)) if (a?.k === 'var' && !varName.has(a.v)) {
    let y = `sur_${a.v}`
    for (let k = 2; taken.has(y); k++) y = `sur_${a.v}_${k}`
    taken.add(y); varName.set(a.v, y)
  }
  const arg = (a) => (a?.k === 'fv' ? { k: 'fv', y: name(a.y) } : a?.k === 'var' && varName.has(a.v) ? { k: 'fv', y: varName.get(a.v) } : a)
  // A derived unary's column: true where the query matches (its rule for
  // true rows names it so), false elsewhere.
  // A computed role's column: its term (aggregates with parts of their own).
  const head = Object.fromEntries(Object.entries(row.args).map(([c, a]) =>
    [c, d.flag && (d.cols ?? []).includes(c) && a?.k === 'const' && a.text === 'true' ? { k: 'flag' }
      : a?.k === 'fv' && u.terms?.[name(a.y)] ? { k: 'term', term: u.terms[name(a.y)] } : arg(a)]))
  if (Object.values(head).some(a => a?.k !== 'fv' && a?.k !== 'flag' && a?.k !== 'term')) return null
  const renamed = joins.map(j => (j.t === 'rel' ? { ...j, args: Object.fromEntries(Object.entries(j.args).map(([c, a]) => [c, arg(a)])) } : j))
  // A derived column of a table keyed by a surrogate: the row names it by
  // its natural key, so the surrogate is found through the table's row with
  // that key (UNIQUE).
  const missing = (tb?.pk ?? []).filter(c => !head[c.fact.id])
  if (missing.length && d.kind === 'columns') {
    const derivedCols = new Set(d.cols ?? [])
    const args = Object.fromEntries(Object.entries(head).filter(([c]) => !derivedCols.has(c)))
    for (const c of missing) {
      let y = `key_${c.name}`
      for (let k = 2; taken.has(y); k++) y = `key_${c.name}_${k}`
      taken.add(y)
      head[c.fact.id] = { k: 'fv', y }
      args[c.fact.id] = { k: 'fv', y }
    }
    renamed.push({ t: 'rel', tableId: tb.id, args })
    // The row of a column rule is the key and the derived columns.
    const pk = new Set(tb.pk.map(c => c.fact.id))
    for (const c of Object.keys(head)) if (!pk.has(c) && !derivedCols.has(c)) delete head[c]
  }
  const inner = vars.filter(v => !varName.has(v.id))
  const conj = (xs) => (xs.length === 1 ? xs[0] : { t: 'and', args: xs })
  const query = u.rule.target
  const body = renamed.length ? exists(inner, conj([query, ...renamed])) : query
  return { head, body }
}
