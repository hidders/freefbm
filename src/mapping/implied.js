// Which constraints over derived elements a schema's other constraints and
// its derivation rules already imply (step 5 of the Claude doc "Rmap for
// derived elements: views and constraints over them"). Such a constraint
// needs no enforcement: the export writes it as a comment only.
//
// The check is the contract check's (contract.js, contractEntry in
// accounting.js) inside one schema: the derived elements are made stored
// and each derivation rule becomes a formula constraint `rule:<key>`, which
// the chase applies in both directions as TGDs. The smallest violation of
// the constraint is then closed under all the other constraints and the
// rules; when every case fails or loses the violation, the constraint is
// implied (status 'guaranteed', with the constraints the chase needed).
// All the constraints about derived elements are off while any one is
// checked, so what is marked implied rests only on constraints that are
// enforced.
//
// impliedEntries(state, schemaId, { keys }) → Map(entry key → { status:
//   'implied' | 'notImplied' | 'unknown', reason, by: [key] }), for the
//   entries about a derived element (or only `keys`). Cached per state.

import { worldOf, entriesOf, contractEntry } from './accounting.js'
import { formulaToRule } from '../logic/formulaToRule.js'

const skip = (e) => !e.formula || e.possible || /deriv|implied link/i.test(e.kind ?? '') || /:pi:|:exactlyOne$/.test(e.key)

// The ids of the elements a formula names (fact atoms, type atoms and the
// types of its variables).
function namedIds(f, out = new Set()) {
  if (!f || typeof f !== 'object') return out
  if (Array.isArray(f)) { f.forEach(x => namedIds(x, out)); return out }
  if (f.factId) out.add(f.factId)
  if (f.typeId) out.add(f.typeId)
  for (const v of Object.values(f)) if (v && typeof v === 'object') namedIds(v, out)
  return out
}

const cache = new WeakMap()

export function impliedEntries(state, schemaId, { keys = null } = {}) {
  const memo = cache.get(state) ?? new Map()
  cache.set(state, memo)
  const out = new Map()
  const inSchema = (x) => x.schemaId === schemaId
  const derived = new Set([...(state.objectTypes ?? []), ...(state.facts ?? [])]
    .filter(x => inSchema(x) && (x.derivation === 'derived' || x.derivation === 'semiDerived') && x.derivationRule).map(x => x.id))
  if (!derived.size) return out
  const entries = entriesOf(state, schemaId)
  const todo = entries.filter(e => !skip(e) && [...namedIds(e.formula)].some(id => derived.has(id)))
  // A flag column (true where its table rule's query matches, else false)
  // has one value in every row: its row role's mandatory role and
  // uniqueness are the rule's own.
  for (const f of state.facts ?? []) {
    if (!inSchema(f) || !f.tableRuleId || f.roles.length !== 2) continue
    const t = (state.objectTypes ?? []).find(o => (o.tableRules ?? []).some(r => r.id === f.tableRuleId))
    const r = t?.tableRules.find(x => x.id === f.tableRuleId)
    if (r?.head?.[f.id]?.k !== 'flag') continue
    const row = f.roles.findIndex(x => x.objectTypeId === t.id)
    for (const k of [`${f.id}:mand:${row}`, `${f.id}:uc:${row}`]) memo.set(`${schemaId}|${k}`, { status: 'implied', reason: 'Its table rule gives every row one value.', by: [] })
  }
  const missing = todo.filter(e => !memo.has(`${schemaId}|${e.key}`))
  if (missing.length) {
    // The schema with its derived elements stored and their rules as
    // formula constraints.
    const constraints = (state.constraints ?? []).slice()
    const ruleKeys = new Set()
    for (const e of entries) {
      if (!/deriv/i.test(e.kind ?? '') || !e.formula) continue
      let rule
      try { rule = formulaToRule(e.formula) } catch { continue }
      const id = `rule:${e.key}`
      ruleKeys.add(id)
      constraints.push({ id, constraintType: 'formula', rule, schemaId, name: 'Derivation rule' })
    }
    const plain = (x) => (derived.has(x.id) ? { ...x, derivation: undefined, derivationRule: undefined } : x)
    const st = { ...state, objectTypes: (state.objectTypes ?? []).map(plain), facts: (state.facts ?? []).map(plain), constraints }
    const W = worldOf(st, schemaId)
    const ids = new Set([...(st.objectTypes ?? []), ...(st.facts ?? [])].filter(inSchema).map(x => x.id))
    const all = new Set(entries.filter(e => !skip(e)).map(e => e.key))
    for (const c of state.constraints ?? []) if (inSchema(c)) all.add(c.id)
    const uniqueKeys = new Set([...all].filter(k => /:uc:/.test(k) || (state.constraints ?? []).some(c => c.id === k && c.constraintType === 'uniqueness')))
    let n = 0
    const fresh = (typeId) => { const v = `⊥${++n}`; if (typeId) fresh.types.set(v, typeId); return v }
    fresh.types = new Map()
    for (const e of missing) {
      // Every constraint over a derived element is off, not only this one:
      // a constraint marked implied is not enforced, so another one may not
      // lean on it (two that imply each other would both go). Each is off
      // by its entry key and, for a whole constraint, by its id.
      const own = new Set(todo.flatMap(x => [x.key, String(x.key).split(':')[0]]).filter(k => all.has(k)))
      const sourceKeys = new Set([...all].filter(k => !own.has(k)))
      let r
      try {
        r = contractEntry(e, W, { sourceKeys: new Set([...sourceKeys, ...ruleKeys]), targetKeys: own, viewKeys: ruleKeys, sourceIds: ids, uniqueKeys }, fresh)
      } catch (err) {
        r = { status: 'unknown', reason: `Not checked: ${err?.message ?? err}.`, by: [] }
      }
      memo.set(`${schemaId}|${e.key}`, {
        status: r.status === 'guaranteed' ? 'implied' : r.status === 'mustGuarantee' ? 'notImplied' : 'unknown',
        reason: r.reason, by: (r.by ?? []).map(b => b.key),
      })
    }
  }
  for (const e of todo) if (!keys || keys.has(e.key)) out.set(e.key, memo.get(`${schemaId}|${e.key}`))
  return out
}
