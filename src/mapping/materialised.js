// Mappings that read a schema's derived elements as stored (materialised).
//
// The OWL export writes derived elements like stored ones (a valid graph
// holds their facts; docs/logic/owl-export.tex, sec:derived), so the mapping
// Generate ontology makes has a rule for each derived element as for a
// stored one, and the ORM2 schema is read the way its export is: every
// derived and semi-derived element stored, its population the one its rule
// gives, and each rule a formula constraint (∀x̄ (D ↔ φ), or ∀x̄ (φ → D) for
// a semi-derived one). A mapping says which of its schemas it reads so with
// `materialised: [schemaId, …]` (saved with it).
//
// withMaterialised(state, mapping) gives that reading of the state, or the
// state itself when the mapping names no schema with derived elements. Runs,
// round trips, constraint accounting and the equivalence summary go through
// it; the derivation rules become constraints with ids `drule_<entry key, colons as _>` (no colon: accounting reads
// a key's part before one as a constraint id)
// named "Derivation rule of …".

import { formalise } from '../logic/constraintFormulas.js'
import { withDerivedPopulations } from '../logic/derivedPopulation.js'
import { canonicalizePopulationData } from '../utils/populationValidation.js'
import { formulaToRule } from '../logic/formulaToRule.js'

const cache = new WeakMap()
const isDerived = (x) => (x.derivation === 'derived' || x.derivation === 'semiDerived') && !!x.derivationRule

export const RULE_PREFIX = 'drule_'
export const isMaterialisedRuleKey = (k) => typeof k === 'string' && k.startsWith(RULE_PREFIX)

export function withMaterialised(state, mapping) {
  const ids = (mapping?.materialised ?? []).filter(id => [...(state.objectTypes ?? []), ...(state.facts ?? [])].some(x => x.schemaId === id && isDerived(x)))
  if (!ids.length) return state
  const key = ids.join('|')
  const memo = cache.get(state) ?? new Map()
  cache.set(state, memo)
  if (memo.has(key)) return memo.get(key)
  const schemas = new Set(ids)
  const derived = new Set([...(state.objectTypes ?? []), ...(state.facts ?? [])].filter(x => schemas.has(x.schemaId) && isDerived(x)).map(x => x.id))
  // the populations the rules give, on the stored ones
  const pops = withDerivedPopulations({ ...state, ...canonicalizePopulationData(state) })
  // each derivation rule a formula constraint
  const rules = []
  for (const schemaId of ids) {
    const inSchema = (x) => x.schemaId === schemaId
    const scoped = {
      ...state,
      objectTypes: (state.objectTypes ?? []).filter(inSchema), facts: (state.facts ?? []).filter(inSchema),
      subtypes: (state.subtypes ?? []).filter(inSchema), constraints: (state.constraints ?? []).filter(inSchema),
      selectedId: null, multiSelectedIds: [],
    }
    const { entries } = formalise(scoped, { wholeSchema: true })
    for (const e of entries) {
      if (!/deriv/i.test(e.kind ?? '') || !e.formula) continue
      let rule
      try { rule = formulaToRule(e.formula) } catch { continue }
      const el = [...scoped.objectTypes, ...scoped.facts].find(x => x.id === e.elementId)
      rules.push({ id: `${RULE_PREFIX}${String(e.key).replace(/:/g, '_')}`, constraintType: 'formula', rule, schemaId, name: `Derivation rule${el?.name ? ` of ${el.name}` : ''}`, derivationOf: e.elementId ?? null })
    }
  }
  const strip = (x) => {
    if (!derived.has(x.id)) return x
    const { derivation: _d, derivationRule: _r, ...rest } = x
    return { ...rest, materialisedFrom: x.derivation }
  }
  const pick = (all, mine) => {
    const out = { ...(all ?? {}) }
    for (const [id, v] of Object.entries(mine ?? {})) if (derived.has(id)) out[id] = v
    return out
  }
  const out = {
    ...state,
    objectTypes: (state.objectTypes ?? []).map(strip),
    facts: (state.facts ?? []).map(strip),
    constraints: [...(state.constraints ?? []), ...rules],
    populations: pick(state.populations, pops.populations),
    factPopulations: pick(state.factPopulations, pops.factPopulations),
    subtypeMappings: { ...(state.subtypeMappings ?? {}), ...(pops.subtypeMappings ?? {}) },
    nestedEntityMappings: { ...(state.nestedEntityMappings ?? {}), ...(pops.nestedEntityMappings ?? {}) },
  }
  memo.set(key, out)
  return out
}
