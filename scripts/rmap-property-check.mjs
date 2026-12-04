// Property-based tests of Generate tables (src/relational/rmap.js) against
// the meaning of its mapping (the Claude doc "Proving Rmap correct: plan and
// theorem statements"). Random well-formed ORM2 schemas S (phase 1: entity
// types with reference modes or composite identifiers, value types, unary,
// binary and ternary fact types with internal uniqueness and mandatory roles,
// subtypes that inherit their identifier or have one of their own, multiple
// supertypes under one root, objectified fact types playing roles,
// external constraints, value ranges on value types and value roles)
// and random legal populations I; for each, Rmap gives T and M, and:
//
//   P1  run(S → T, I) satisfies Σ_T                         (totality)
//   P2  back(run(I)) = I                                    (injectivity on S)
//   P3  a mutated image J′ that satisfies Σ_T comes back to a legal I′ and
//       run(back(J′)) = J′                                  (surjectivity, injectivity on T)
//   Pb  a mutated I′ that breaks Σ_S, and comes back whole, runs to a J′
//       that breaks Σ_T (one that a run drops part of is related to a
//       smaller I, which is fine)
//   Pd  a mutated J′ that breaks Σ_T does not come back to a legal I′ whose
//       image is J′ again
//   P4  the equivalence summary does not say "not"
//   P5  the PostgreSQL DDL accepts the image's rows and refuses each mutated
//       image that breaks Σ_T (with --pg; needs initdb/pg_ctl/psql)
//   P6  the tables, columns, keys, NOT NULLs, foreign keys, CHECKs (value
//       ranges, all-or-none, over the roles a row plays) and rules are those of the spec (Definition 3 of
//       docs/logic/rmap-correctness.tex, written as code in
//       scripts/rmap-spec.mjs, independently of rmap.js)
//   P7  the runs are the proof's constructions: run(I) = F(I) and
//       back(J′) = G(J′) for I, legal mutations I′ and legal mutated
//       images J′, up to σ (surrogates read as their natural keys); both
//       sides read with their derived populations, so the rows of a view
//       (a derived fact type's table or column) are F of what S derives
//   P8  each carried constraint (Keep every constraint) is its source: on
//       (I, run(I)), (I′, run(I′)) and (back(J′), J′), with mutations that
//       break only carried constraints, it holds in T exactly when its source
//       holds in S (Lemma lem:unfold)
//
// P6 and P7 skip schemas outside the proof's scope (derived entity types
// other than view types, and objectified fact types with an identifier of
// their own or in subtype links). Fully derived binaries (copies, selections
// by a constant, joins through an entity type) and fully derived subtypes of
// stored entity types (view types: the members playing a fact type with a
// value, with stored attributes and references of their own) are generated,
// and some of each made semi-derived, with stored rows of their own besides
// the rule's, unless --no-derived.
//
// Σ is judged by population validation (resultIssues), which
// scripts/population-coverage-check.mjs checks against the formulas. A failing
// schema is shrunk (fact types, types, instances left out while the same
// property still fails) and saved, with T and the mapping, as an .ffbm file
// to open in FreeFBM. Mutations change only facts that are not identifying,
// add no tuple twice, and drop the values nothing uses any more; one kind
// puts a fresh value (out of every range the generator writes) at a value
// role.
//
//   node scripts/rmap-property-check.mjs [--runs N] [--seed S] [--mutations K]
//        [--no-equivalence] [--pg] [--out DIR] [--only P1,P2,…] [--save] [--no-shrink] [--surrogates never|composite|always] [--no-derived] [--own-ids P] [--verbose]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { createServer } from 'vite'

const args = process.argv.slice(2)
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt }
const flag = (name) => args.includes(`--${name}`)
const RUNS = Number(opt('runs', 50))
const SEED = Number(opt('seed', 1))
const MUTATIONS = Number(opt('mutations', 6))
const EQUIV = !flag('no-equivalence')
const PG = flag('pg')
const OUT = opt('out', path.join(os.tmpdir(), 'rmap-pbt'))
const ONLY = opt('only', null)?.split(',')
const SAVE = flag('save')
const VERBOSE = flag('verbose')
const SHRINK = !flag('no-shrink')
const SURROGATES = opt('surrogates', null)   // never | composite | always (else random per seed)
const DERIVED = !flag('no-derived')
const NOVIEWS = Number(opt('no-views', 0.25))
const OWNIDS = Number(opt('own-ids', 0))   // --own-ids P: more subtypes, with an identifier of their own with chance P   // chance of a seed with derived elements written without a view

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
const load = (p) => server.ssrLoadModule(p)
const { useOrmStore } = await load('/src/store/ormStore.js')
const { resultIssues, numberInvented } = await load('/src/mapping/exchanges.js')
const { roundTrip, runMapping, withRunApplied } = await load('/src/mapping/runMapping.js')
const { equivalence } = await load('/src/mapping/equivalence.js')
const { exportPostgresDdl, typeSql: pgTypeSql } = await load('/src/relational/ddlExport.js')
const { populationSql } = await load('/src/relational/populationSql.js')
const { relationalModel } = await load('/src/relational/relationalModel.js')
const { tableViews } = await load('/src/relational/viewSql.js')
const { withDialect } = await load('/src/relational/sqlNames.js')
const { tableShape, tableRecords } = await load('/src/relational/records.js')
const { identifiedRoles } = await load('/src/utils/independence.js')
const spec = await load('/scripts/rmap-spec.mjs')
const { entriesOf } = await load('/src/mapping/accounting.js')
const { formulaToRule } = await load('/src/logic/formulaToRule.js')
const { makePopulationEvaluator, withDerivedPopulations } = await load('/src/logic/derivedPopulation.js')
const { referenceParts } = await load('/src/logic/derivationRule.js')

// ── Random numbers (reproducible) ───────────────────────────────────────────
function rng(seed) {
  let s = (seed * 2654435761) % 2147483648 || 1
  const r = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
  r.int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1))
  r.pick = (xs) => xs[Math.floor(r() * xs.length)]
  r.chance = (p) => r() < p
  return r
}

const S = 'sch_S'
const TEXT = { profileId: 'abstract', datatypeId: 'text', params: {} }
const INT = { profileId: 'abstract', datatypeId: 'integer', params: {} }
const clone = (x) => JSON.parse(JSON.stringify(x))
const key = (c) => JSON.stringify(c)

// ── Schemas ─────────────────────────────────────────────────────────────────
// A schema is kept as a small description (types, facts, links), turned into
// a model file by toModel, so that shrinking can leave parts out.

function genSchema(r) {
  const d = { entities: [], values: [], facts: [] }
  const vt = (name, dt) => { const v = { id: `vt_${name}`, name, dt }; d.values.push(v); return v.id }
  const nE = r.int(2, 5)
  for (let i = 0; i < nE; i++) {
    const name = `E${i}`
    const prior = d.entities
    const e = { id: `ot_${name}`, name, supers: [], independent: r.chance(0.3) }
    const roll = r()
    if (prior.length && roll < (OWNIDS ? 0.6 : 0.3)) {
      // A subtype of an earlier type, maybe of two in one hierarchy.
      const sup = r.pick(prior)
      e.supers.push(sup.id)
      const same = prior.filter(p => p.id !== sup.id && rootOf(d, p.id) === rootOf(d, sup.id))
      if (same.length && r.chance(0.35)) e.supers.push(r.pick(same).id)
      // A preferred identifier of its own: its instances are its own cells,
      // and subtypeMappings say which supertype instance each one is.
      if (r.chance(OWNIDS || 0.35)) { e.refMode = vt(`${name}Nr`, TEXT); e.ownId = true }
    } else if (prior.some(p => !p.supers.length) && roll < 0.45) {
      // A composite identifier: an earlier root and a number.
      const part = r.pick(prior.filter(p => !p.supers.length))
      e.composite = { partEntity: part.id, partValue: vt(`${name}Code`, TEXT) }
    } else {
      e.refMode = vt(`${name}Nr`, TEXT)
    }
    d.entities.push(e)
  }
  const ents = d.entities
  const shared = [vt('Name', TEXT), vt('Amount', INT)]
  const nF = r.int(1, 6)
  for (let i = 0; i < nF; i++) {
    const E = r.pick(ents).id
    const kind = r.pick(['attr', 'attr', 'rel', 'rel', 'unary', 'ternary'])
    const f = { id: `f${i}`, kind }
    if (kind === 'attr') {
      f.players = [E, r.chance(0.5) ? r.pick(shared) : vt(`V${i}`, r.chance(0.5) ? TEXT : INT)]
      f.ucs = r.pick([[[0]], [[0]], [[1]], [[0], [1]], [[0, 1]]])
    } else if (kind === 'rel') {
      f.players = [E, r.pick(ents).id]
      f.ucs = r.pick([[[0]], [[1]], [[0], [1]], [[0, 1]]])
    } else if (kind === 'unary') {
      f.players = [E]
      f.ucs = [[0]]
    } else {
      f.players = [E, r.pick(ents).id, r.pick(shared)]
      f.ucs = r.pick([[[0, 1, 2]], [[0, 1]]])
    }
    f.mandatory = f.players.map((p, k) => p.startsWith('ot_') && kind !== 'unary' && r.chance(0.25) && k === 0)
    d.facts.push(f)
  }
  // Objectified fact types: some binaries between entity types and ternaries,
  // identified through their link fact types (an instance's cell is the
  // tuple), each playing in a fact type or two of its own.
  for (const f of [...d.facts]) {
    if (!(f.kind === 'rel' || f.kind === 'ternary') || !r.chance(0.35)) continue
    f.objectified = true
    f.independent = r.chance(0.4)
    // Some with an identifier of their own (a reference mode): its
    // instances are its values, nestedEntityMappings says which fact each is.
    if (r.chance(0.3)) f.ownRef = vt(`O${f.id}Nr`, TEXT)
    else if (r.chance(0.3)) f.identifier = [...f.ucs].sort((a, b) => a.length - b.length)[0]
    const n = r.int(1, 2)
    for (let j = 0; j < n; j++) {
      const g = { id: `${f.id}n${j}`, kind: r.pick(['attr', 'rel']) }
      if (g.kind === 'attr') { g.players = [f.id, r.chance(0.5) ? r.pick(shared) : vt(`V${f.id}n${j}`, INT)]; g.ucs = r.pick([[[0]], [[0]], [[0, 1]]]) }
      else { g.players = r.chance(0.5) ? [f.id, r.pick(ents).id] : [r.pick(ents).id, f.id]; g.ucs = r.pick([[[0]], [[1]], [[0, 1]]]) }
      g.mandatory = g.players.map(p => p === f.id && r.chance(0.3))
      d.facts.push(g)
    }
  }
  // External constraints: inclusive-/exclusive-or over roles of one player,
  // exclusion, subset and equality between roles (or role pairs) with the
  // same players, and an external uniqueness over the far roles of two
  // binaries sharing a player (its query and target inferred by the store).
  d.ext = []
  const roles = d.facts.flatMap(f => f.players.map((p, i) => ({ fid: f.id, i, p })))
    .filter(x => !d.values.some(v => v.id === x.p))
  const nX = r.int(0, 3)
  for (let k = 0; k < nX; k++) {
    const kind = r.pick(['or', 'or', 'set', 'set', 'pair', 'uc'])
    const id = `x${k}`
    if (kind === 'or' || kind === 'set') {
      const a = r.pick(roles)
      const others = roles.filter(x => x.p === a.p && x.fid !== a.fid)
      if (!a || !others.length) continue
      const b = r.pick(others)
      const seqs = [[{ fid: a.fid, i: a.i }], [{ fid: b.fid, i: b.i }]]
      if (kind === 'or') d.ext.push({ id, type: r.chance(0.4) ? 'exclusiveOr' : 'inclusiveOr', player: a.p, seqs })
      else d.ext.push({ id, type: r.pick(['exclusion', 'subset', 'subset', 'equality']), seqs })
    } else if (kind === 'pair') {
      const bins = d.facts.filter(f => f.players.length === 2)
      const f = r.pick(bins)
      if (!f) continue
      const same = bins.filter(g => g.id !== f.id && [...g.players].sort().join() === [...f.players].sort().join())
      if (!same.length) continue
      const g = r.pick(same)
      const j0 = g.players[0] === f.players[0] ? 0 : 1
      d.ext.push({ id, type: r.pick(['exclusion', 'subset', 'equality']), seqs: [[{ fid: f.id, i: 0 }, { fid: f.id, i: 1 }], [{ fid: g.id, i: j0 }, { fid: g.id, i: 1 - j0 }]] })
    } else {
      const bins = d.facts.filter(f => f.players.length === 2)
      const pairs = []
      for (const f of bins) for (const g of bins) if (f.id < g.id) for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++)
        if (f.players[i] === g.players[j] && d.entities.some(e => e.id === f.players[i])) pairs.push({ f, i, g, j })
      if (!pairs.length) continue
      const { f, i, g, j } = r.pick(pairs)
      d.ext.push({ id, type: 'uniqueness', target: f.players[i], near: [{ fid: f.id, i }, { fid: g.id, i: j }], seqs: [[{ fid: f.id, i: 1 - i }, { fid: g.id, i: 1 - j }]] })
    }
  }
  // Value ranges (C10): on value types and on roles played by value types
  // (reference mode, composite identifier and fact roles), a few of the
  // values the population draws from, so that they bite.
  d.ranges = { vt: {}, role: {} }
  const known = (v) => {
    const e = d.entities.find(x => x.refMode === v.id)
    if (e) return [1, 2, 3, 4].map(k => `${e.name.toLowerCase()}k${k}`)
    if (d.entities.some(x => x.composite?.partValue === v.id)) return ['c1', 'c2', 'c3', 'c4']
    const o = d.facts.find(f => f.ownRef === v.id)   // an objectified fact type's own identifier (withOwnNested)
    if (o) return [1, 2, 3, 4].map(k => `o${o.id}k${k}`)
    return v.dt.datatypeId === 'integer' ? ['1', '2', '3', '4'] : ['a', 'b', 'c', 'd']
  }
  const pickRange = (v) => {
    if (v.dt.datatypeId === 'integer' && r.chance(0.5)) return r.chance(0.5) ? [{ type: 'range', lower: '1', upper: '3' }] : [{ type: 'lower', lower: '2' }]
    const ks = known(v).filter(() => r.chance(0.7))
    return ks.length ? ks.map(value => ({ type: 'single', value })) : null
  }
  for (const v of d.values) if (r.chance(0.2)) { const x = pickRange(v); if (x) d.ranges.vt[v.id] = x }
  const valueRole = (fid, i, vtId) => { if (r.chance(0.25)) { const x = pickRange(d.values.find(v => v.id === vtId)); if (x) d.ranges.role[`${fid}:${i}`] = x } }
  for (const e of d.entities) {
    if (e.refMode) valueRole(`${e.id}_ref`, 1, e.refMode)
    if (e.composite) valueRole(`${e.id}_p1`, 1, e.composite.partValue)
  }
  for (const f of d.facts) f.players.forEach((p, i) => { if (d.values.some(v => v.id === p)) valueRole(f.id, i, p) })
  return d
}

// Whether a value is in a list of value range specs (as the generator writes
// them: singles, an integer range or lower bound).
function inRanges(specs, v) {
  if (!specs?.length) return true
  return specs.some(s => s.type === 'single' ? String(s.value) === String(v)
    : s.type === 'range' ? Number(v) >= Number(s.lower) && Number(v) <= Number(s.upper)
    : s.type === 'lower' ? Number(v) >= Number(s.lower) : true)
}
// Fully derived binaries (Rmap places them as views): a copy of a stored
// binary (its roles maybe swapped), a selection of one by a value, or a join
// of two along a shared player (one may be derived itself). Uniqueness
// constraints only where the rule implies them. Drawn with their own random
// numbers, after the rest, so a seed keeps its schema and population.
function genDerived(d, r) {
  const out = genDerivedBase(d, r)
  // Half the time one more copy about a subtype with an identifier of its
  // own, read at its supertype's role (rare otherwise).
  const isObj = (id) => !!objectifiedOf(d, id)
  const ancestors = (id, out = new Set()) => { for (const s of d.entities.find(e => e.id === id)?.supers ?? []) if (!out.has(s)) { out.add(s); ancestors(s, out) } return out }
  const cands = d.facts.filter(f => f.players.length === 2 && !f.objectified && !f.players.some(isObj))
    .flatMap(f => [0, 1].flatMap(k => d.entities.filter(e => e.ownId && ancestors(e.id).has(f.players[k])).map(e => ({ f, k, e }))))
  if (cands.length && r.chance(0.5)) {
    const { f, k, e } = r.pick(cands)
    const pl = [...f.players]; pl[k] = e.id
    const fu = [0, 1].map(i => (f.ucs ?? []).some(u => u.length === 1 && u[0] === i))
    out.push({ id: "g9", kind: 'copy', src: [f.id], swap: false, narrow: true, players: pl, ucs: fu[0] || fu[1] ? [0, 1].filter(i => fu[i]).map(i => [i]) : [[0, 1]] })
  }
  return out
}
function genDerivedBase(d, r) {
  const out = []
  const isObj = (id) => !!objectifiedOf(d, id)
  const base = d.facts.filter(f => f.players.length === 2 && !f.objectified && !f.players.some(isObj))
  if (!base.length || !r.chance(0.5)) return out
  const n = r.int(1, 3)
  for (let k = 0; k < n; k++) {
    const id = `g${k}`
    const pool = [...base, ...out]
    const kind = r.pick(['copy', 'copy', 'select', 'join', 'join'])
    const sub = pool.filter(f => f.players.some(p => d.entities.some(e => e.supers.includes(p))))
    const g = kind === 'copy' && sub.length && r.chance(0.5) ? r.pick(sub) : r.pick(pool)
    const funcs = (f) => [0, 1].map(i => (f.ucs ?? []).some(u => u.length === 1 && u[0] === i))
    if (kind === 'copy') {
      const swap = r.chance(0.4)
      const pl = swap ? [g.players[1], g.players[0]] : [...g.players]
      // Sometimes about a subtype's instances only: a player narrowed to a
      // subtype (one with an identifier of its own, too), the rule reading
      // the subtype's variable at its supertype's role.
      let narrow = false
      const ks = [0, 1].filter(k => d.entities.some(e => e.supers.includes(pl[k])))
      if (ks.length && r.chance(0.8)) {
        const k = r.pick(ks), subs = d.entities.filter(e => e.supers.includes(pl[k])), own = subs.filter(e => e.ownId)
        pl[k] = r.pick(own.length && r.chance(0.6) ? own : subs).id; narrow = true
      }
      const fu = funcs(g); const fn = swap ? [fu[1], fu[0]] : fu
      out.push({ id, kind, src: [g.id], swap, ...(narrow ? { narrow } : {}), players: pl, ucs: fn[0] || fn[1] ? [0, 1].filter(i => fn[i]).map(i => [i]) : [[0, 1]] })
    } else if (kind === 'select') {
      const vi = g.players.findIndex(p => d.values.some(v => v.id === p))
      if (vi < 0) continue
      const vt = d.values.find(v => v.id === g.players[vi])
      const c = vt.dt.datatypeId === 'integer' ? r.pick(['1', '2']) : r.pick(['a', 'b'])
      const fu = funcs(g)
      out.push({ id, kind, src: [g.id], vi, value: c, players: [...g.players], ucs: fu[0] || fu[1] ? [0, 1].filter(i => fu[i]).map(i => [i]) : [[0, 1]] })
    } else {
      // g(x, y), h(y, z) for some orientation of each.
      const opts = []
      for (const h of pool) for (const i of [0, 1]) for (const j of [0, 1]) {
        if (h === g && i === j) continue
        if (g.players[1 - i] === h.players[j] && d.entities.some(e => e.id === h.players[j])) opts.push({ h, i, j })
      }
      if (!opts.length) continue
      const { h, i, j } = r.pick(opts)
      // f(x, z) with x at g's role i and z at h's other role; functional in
      // x when g is functional from i and h from j.
      const fx = (g.ucs ?? []).some(u => u.length === 1 && u[0] === i) && (h.ucs ?? []).some(u => u.length === 1 && u[0] === j)
      const fz = (g.ucs ?? []).some(u => u.length === 1 && u[0] === 1 - i) && (h.ucs ?? []).some(u => u.length === 1 && u[0] === 1 - j)
      out.push({ id, kind, src: [g.id, h.id], i, j, players: [g.players[i], h.players[1 - j]], ucs: fx || fz ? [...(fx ? [[0]] : []), ...(fz ? [[1]] : [])] : [[0, 1]] })
    }
  }
  return out
}

// Fully derived subtypes (step 3 of the derived-elements design): D of an
// entity type E that inherits E's identifier, its members the instances of
// E playing role 0 of a binary f (with a given value, when the other player
// is a value type). D plays fact types of its own: an attribute (functional,
// in D's stored part, or many-to-many, a table of its own) or a reference
// to it from another entity type. Their tuples are drawn for D's members of
// the population, which this adds to.
function genDerivedTypes(d, pop, r) {
  const out = { dsubs: [], dfacts: [] }
  if (!r.chance(0.5)) return out
  const isEnt = (id) => d.entities.some(e => e.id === id && !e.ownId)
  const srcs = d.facts.filter(f => f.players.length === 2 && !f.objectified && isEnt(f.players[0]) && !objectifiedOf(d, f.players[1]))
  if (!srcs.length) return out
  const facts = pop.factPopulations, pops = pop.populations
  const n = r.int(1, 2)
  for (let k = 0; k < n; k++) {
    const f = r.pick(srcs)
    const E = f.players[0], other = f.players[1]
    const isValue = d.values.some(v => v.id === other)
    const ts = facts[f.id] ?? []
    const value = isValue && ts.length && r.chance(0.6) ? r.pick(ts)[1] : null
    const D = { id: `ot_D${k}`, name: `D${k}`, super: E, src: f.id, other, value }
    out.dsubs.push(D)
    const members = [...new Map(ts.filter(t => value == null || key(t[1]) === key(value)).map(t => [key(t[0]), t[0]])).values()]
    const m = r.int(1, 2)
    for (let j = 0; j < m; j++) {
      const id = `h${k}${j}`
      const kind = r.pick(['attr', 'attr', 'ref'])
      let g
      if (kind === 'attr') {
        const vt = `vt_VD${k}${j}`
        d.values.push({ id: vt, name: `VD${k}${j}`, dt: INT })
        g = { id, kind, players: [D.id, vt], ucs: r.chance(0.7) ? [[0]] : [[0, 1]], mandatory: [false, false] }
        const tuples = []
        for (const x of members) for (const v of ['1', '2', '3']) {
          if (!r.chance(0.4)) continue
          if (g.ucs.some(u => tuples.some(t => u.every(i => key(t[i]) === key(i ? v : x))))) continue
          tuples.push([x, v])
        }
        facts[id] = tuples
        for (const t of tuples) { pops[vt] = pops[vt] ?? []; if (!pops[vt].includes(t[1])) pops[vt].push(t[1]) }
      } else {
        const ents = d.entities.filter(e => !objectifiedOf(d, e.id))
        if (!ents.length) continue
        const E2 = r.pick(ents)
        g = { id, kind, players: [E2.id, D.id], ucs: [[0]], mandatory: [false, false] }
        const tuples = []
        if (members.length) for (const y of Object.values(pop.objs[E2.id] ?? {})) if (r.chance(0.5)) tuples.push([y, r.pick(members)])
        facts[id] = tuples
      }
      out.dfacts.push(g)
    }
  }
  return out
}

// Fully derived unaries (a boolean column computed by the rule): an entity
// type E is p when it plays a role of a stored binary (with a given value,
// when the other player is a value type), when it plays a stored unary, or
// when it does not play one. Drawn after the rest, as for derived binaries.
function genDerivedUnaries(d, r) {
  const out = []
  if (!r.chance(0.5)) return out
  const ents = d.entities.filter(e => !objectifiedOf(d, e.id))
  const n = r.int(1, 2)
  for (let k = 0; k < n; k++) {
    const opts = []
    for (const f of d.facts) {
      if (f.objectified) continue
      if (f.players.length === 1 && ents.some(e => e.id === f.players[0])) opts.push({ kind: r.pick(['copy', 'not']), src: f.id, E: f.players[0] })
      if (f.players.length === 2) for (const i of [0, 1]) if (ents.some(e => e.id === f.players[i])) {
        const other = f.players[1 - i]
        const vt = d.values.find(v => v.id === other)
        const value = vt && r.chance(0.5) ? (vt.dt.datatypeId === 'integer' ? r.pick(['1', '2']) : r.pick(['a', 'b'])) : null
        opts.push({ kind: 'plays', src: f.id, i, other, value, E: f.players[i] })
      }
    }
    if (!opts.length) break
    out.push({ id: `du${k}`, ...r.pick(opts) })
  }
  return out
}

// A derived unary as a fact type of the model, with its rule.
function derivedUnaryType(u, role) {
  const x = `role:${u.id}_r0`
  let body, extraVars = []
  if (u.kind === 'copy') body = { t: 'fact', factId: u.src, args: [x] }
  else if (u.kind === 'not') body = { t: 'and', args: [{ t: 'type', typeId: u.E, arg: x }, { t: 'not', arg: { t: 'fact', factId: u.src, args: [x] } }] }
  else {
    const args = [null, null]; args[u.i] = x; args[1 - u.i] = 'v'
    extraVars = [{ id: 'v', typeId: u.other }]
    const atom = { t: 'fact', factId: u.src, args }
    body = u.value == null ? atom : { t: 'and', args: [atom, { t: 'vcmp', op: '≈', left: { t: 'var', id: 'v' }, right: { t: 'const', text: String(u.value) } }] }
  }
  return { id: u.id, kind: 'fact', x: 0, y: 0, arity: 1, schemaId: S, derivation: 'derived', derivationRule: { body, extraVars, terms: {} },
    roles: [role(`${u.id}_r0`, u.E)], readingParts: ['', `is d${u.id}`], uniqueness: [{ id: `${u.id}_u0`, roles: [0] }] }
}

// Mandatory roles of view types: a fact type a derived subtype D plays,
// its role made mandatory, with tuples added for the members of D that
// lack one (an attribute), or only when every member already plays it (a
// reference to D).
function genViewMandatory(d, pop, r) {
  const k = (x) => JSON.stringify(x)
  for (const g of d.dfacts ?? []) {
    if (!r.chance(0.4)) continue
    const D = (d.dsubs ?? []).find(x => g.players.includes(x.id))
    if (!D || D.semi) continue
    const ts = pop.factPopulations?.[D.src] ?? []
    const members = [...new Map(ts.filter(t => D.value == null || k(t[1]) === k(D.value)).map(t => [k(t[0]), t[0]])).values()]
    const i = g.players.indexOf(D.id)
    const tuples = pop.factPopulations[g.id] ?? (pop.factPopulations[g.id] = [])
    if (g.kind === 'attr') {
      const vt = g.players[1]
      for (const x of members) if (!tuples.some(t => k(t[0]) === k(x))) {
        tuples.push([x, '1'])
        pop.populations[vt] = pop.populations[vt] ?? []
        if (!pop.populations[vt].includes('1')) pop.populations[vt].push('1')
      }
    } else if (!members.every(x => tuples.some(t => k(t[i]) === k(x)))) continue
    g.mandatory = g.players.map((_, j) => j === i)
  }
}

// Fully derived entity types identified by a reference mode (root view
// types): R's instances are the values that role 1 of a stored binary holds
// (R is referred to by that value type). R plays an attribute (in R's
// stored part) or is referred to from an entity type. Independent, so its
// instances need play nothing.
function genRootViews(d, pop, r) {
  const out = []
  if (!r.chance(0.4)) return out
  const k = (x) => JSON.stringify(x)
  const srcs = d.facts.filter(f => f.players.length === 2 && !f.objectified && d.entities.some(e => e.id === f.players[0])
    && d.values.some(v => v.id === f.players[1]) && !objectifiedOf(d, f.players[0]))
  if (!srcs.length) return out
  const f = r.pick(srcs)
  // Sometimes identified by a composite identifier, (E, V) of the binary
  // f(E, V) itself: its instances are the pairs f holds.
  const comp = r.chance(0.4) ? { E: f.players[0] } : null
  const R = { id: 'ot_R0', name: 'R0', src: f.id, vt: f.players[1], comp }
  out.push(R)
  const members = comp
    ? [...new Map((pop.factPopulations?.[f.id] ?? []).map(t => [k([t[0], t[1]]), [t[0], t[1]]])).values()]
    : [...new Map((pop.factPopulations?.[f.id] ?? []).map(t => [k(t[1]), t[1]])).values()]
  const facts = pop.factPopulations, pops = pop.populations
  for (let j = 0, m = r.int(1, 2); j < m; j++) {
    const id = `hr${j}`
    if (r.chance(0.6)) {
      const vt = `vt_VR${j}`
      d.values.push({ id: vt, name: `VR${j}`, dt: INT })
      const g = { id, kind: 'attr', players: [R.id, vt], ucs: r.chance(0.7) ? [[0]] : [[0, 1]], mandatory: [false, false] }
      const tuples = []
      for (const x of members) for (const v of ['1', '2']) if (r.chance(0.4) && !g.ucs.some(u => tuples.some(t => u.every(i => k(t[i]) === k(i ? v : x))))) tuples.push([x, v])
      facts[id] = tuples
      for (const t of tuples) { pops[vt] = pops[vt] ?? []; if (!pops[vt].includes(t[1])) pops[vt].push(t[1]) }
      d.dfacts.push(g)
    } else {
      const ents = d.entities.filter(e => !objectifiedOf(d, e.id))
      if (!ents.length) continue
      const E2 = r.pick(ents)
      const g = { id, kind: 'ref', players: [E2.id, R.id], ucs: [[0]], mandatory: [false, false] }
      const tuples = []
      if (members.length) for (const y of Object.values(pop.objs?.[E2.id] ?? {})) if (r.chance(0.5)) tuples.push([y, r.pick(members)])
      facts[id] = tuples
      d.dfacts.push(g)
    }
  }
  return out
}

// A root view type as object types of the model: R, its reference mode
// fact type (identifying, so derived through R), and its rule.
function rootViewTypes(R, role) {
  if (R.comp) {
    // A composite identifier: R is in E, R has V, unique together.
    const part = (k, p, words) => ({ id: `${R.id}_p${k}`, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S,
      roles: [role(`${R.id}_p${k}r0`, R.id, { mandatory: true }), role(`${R.id}_p${k}r1`, p)], readingParts: ['', words, ''],
      uniqueness: [{ id: `${R.id}_p${k}u`, roles: [0] }] })
    return {
      type: { id: R.id, kind: 'entity', name: R.name, x: 0, y: 0, schemaId: S, isIndependent: true, derivation: 'derived',
        derivationRule: { t: 'fact', factId: R.src, args: ['ref:0', 'ref:1'] } },
      parts: [part(0, R.comp.E, 'is in'), part(1, R.vt, 'has')],
      pid: { id: `${R.id}_pid`, kind: 'constraint', constraintType: 'uniqueness', x: 0, y: 0, schemaId: S,
        sequences: [[{ kind: 'role', factId: `${R.id}_p0`, roleIndex: 1 }, { kind: 'role', factId: `${R.id}_p1`, roleIndex: 1 }]],
        queries: [{ free: [{ id: 'q0', typeId: R.comp.E }, { id: 'q1', typeId: R.vt }], target: { id: 't', typeId: R.id },
          body: { t: 'and', args: [{ t: 'fact', factId: `${R.id}_p0`, args: ['t', 'q0'] }, { t: 'fact', factId: `${R.id}_p1`, args: ['t', 'q1'] }] } }],
        targetObjectTypeId: R.id, isPreferredIdentifier: true, frequency: null, exhaustive: true, exclusive: false, subtypeIds: [] },
    }
  }
  const rule = { t: 'exists', v: { id: 'x', typeId: null }, body: { t: 'fact', factId: R.src, args: ['x', 'ref:0'] } }
  return {
    type: { id: R.id, kind: 'entity', name: R.name, x: 0, y: 0, schemaId: S, isIndependent: true, derivation: 'derived', derivationRule: rule },
    ref: { id: `${R.id}_ref`, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S,
      roles: [role(`${R.id}_r0`, R.id, { mandatory: true }), role(`${R.id}_r1`, R.vt)], readingParts: ['', 'has', ''],
      uniqueness: [{ id: `${R.id}_u0`, roles: [0] }, { id: `${R.id}_u1`, roles: [1] }], preferredUniqueness: [[1]] },
  }
}

// A derived subtype as an object type of the model, with its rule.
function derivedSubtype(D) {
  const body = { t: 'fact', factId: D.src, args: ['subject', 'v'] }
  const rule = { t: 'exists', v: { id: 'v', typeId: D.other }, body: D.value == null ? body
    : { t: 'and', args: [body, { t: 'vcmp', op: '≈', left: { t: 'var', id: 'v' }, right: { t: 'const', text: String(D.value) } }] } }
  return { id: D.id, kind: 'entity', name: D.name, x: 0, y: 0, schemaId: S, ...(D.independent ? { isIndependent: true } : {}), derivation: D.semi ? 'semiDerived' : 'derived', derivationRule: rule }
}

// Semi-derived binaries (step 4): some derived binaries are made
// semi-derived. Their stored population holds every tuple the rule derives
// (FreeFBM's semi-derivation: the rule's tuples must be stored, else
// semiDerivedMissing) and a few more of their own: pairs of instances of
// their players that keep their uniqueness constraints. Done in order, as
// a later one may read an earlier one.
function genSemi(d, pop, r) {
  // Semi-derived subtypes: their stored members are the derived ones and a
  // few more instances of their supertype.
  for (const D of d.dsubs ?? []) {
    if (!r.chance(0.35)) continue
    D.semi = true
    const k = (x) => JSON.stringify(x)
    const ts = pop.factPopulations?.[D.src] ?? []
    const members = [...new Map(ts.filter(t => D.value == null || k(t[1]) === k(D.value)).map(t => [k(t[0]), t[0]])).values()]
    const n0 = members.length
    for (const c of Object.values(pop.objs?.[D.super] ?? {})) if (!members.some(m => k(m) === k(c)) && r.chance(0.3)) members.push(c)
    // A stored member of its own may play none of D's roles: D is then
    // independent (else implicit participation breaks).
    if (members.length > n0) D.independent = true
    pop.populations[D.id] = members
  }
  const semis = (d.derived ?? []).filter(() => r.chance(0.35))
  if (!semis.length) return
  for (const g of semis) g.semi = true
  const k = (x) => JSON.stringify(x)
  if (!pop.factPopulations) pop.factPopulations = {}
  for (const g of semis) {
    pop.factPopulations[g.id] = []
    store().loadModel(clone(toModel(d, pop)), null)
    const st = store()
    const ev = makePopulationEvaluator(st)
    const got = ev.derivedFact(g.id)
    if (got.error) continue
    const all = got.tuples.map(t => [...t])
    // Instances of each player: its population, and the cells its roles hold.
    const insts = g.players.map(p => {
      const cells = [...(st.populations?.[p] ?? [])]
      for (const f of st.facts) f.roles.forEach((ro, i) => { if (ro.objectTypeId === p) for (const t of st.factPopulations?.[f.id] ?? []) cells.push(t[i]) })
      return [...new Map(cells.filter(c => c != null).map(c => [k(c), c])).values()]
    })
    if (!insts.some(x => !x.length)) {
      for (let n = r.int(1, 3), added = 0, tries = 0; added < n && tries < 20; tries++) {
        const t = insts.map(x => r.pick(x))
        if (all.some(u => k(u) === k(t))) continue
        if (g.ucs.some(uc => all.some(u => uc.every(i => k(u[i]) === k(t[i]))))) continue
        all.push(t); added++
      }
    }
    pop.factPopulations[g.id] = all
  }
}

// Semi-derived binaries whose rule reads themselves (a recursive view):
// R(x, y) holds when R(x, z) does and z shares the other player of a stored
// binary f with y: ∃z ∃u (R(x, z) ∧ f(z, u) ∧ f(y, u)), y and z at f's role
// i (an entity type), x of any entity type. The stored rows are a few
// pairs and everything the rule then gives (its least fixpoint), as
// FreeFBM reads a semi-derived population.
function genSemiRec(d, pop, r) {
  const isObj = (id) => !!objectifiedOf(d, id)
  const ents = d.entities.map(e => e.id)
  const steps = []
  for (const f of d.facts) if (f.players.length === 2 && !f.objectified && !f.players.some(isObj))
    for (const i of [0, 1]) if (ents.includes(f.players[i]) && f.players[0] !== f.players[1]) steps.push({ f, i })
  if (!steps.length || !r.chance(0.35)) return
  const k = (x) => JSON.stringify(x)
  for (let n = r.int(1, 2), j = 0; j < n; j++) {
    const { f, i } = r.pick(steps)
    const X = r.pick(ents)
    const g = { id: `sr${j}`, kind: 'rec', src: [f.id], i, other: f.players[1 - i], players: [X, f.players[i]], semi: true, ucs: [[0, 1]] }
    d.derived.push(g)
    store().loadModel(clone(toModel(d, pop)), null)
    const st = store()
    const insts = g.players.map(p => {
      const cells = [...(st.populations?.[p] ?? [])]
      for (const h of st.facts) h.roles.forEach((ro, q) => { if (ro.objectTypeId === p) for (const t of st.factPopulations?.[h.id] ?? []) cells.push(t[q]) })
      return [...new Map(cells.filter(c => c != null).map(c => [k(c), c])).values()]
    })
    let rows = []
    if (!insts.some(x => !x.length)) for (let m = r.int(1, 3), t = 0; t < m; t++) rows.push(insts.map(x => r.pick(x)))
    rows = [...new Map(rows.map(t => [k(t), t])).values()]
    // The least fixpoint: R(x, y) for R(x, z), f(z, u), f(y, u).
    const ft = pop.factPopulations?.[f.id] ?? []
    for (let changed = true; changed;) {
      changed = false
      for (const [x, z] of [...rows]) for (const a of ft) if (k(a[i]) === k(z)) for (const b of ft) if (k(b[1 - i]) === k(a[1 - i])) {
        const t = [x, b[i]]
        if (!rows.some(u => k(u) === k(t))) { rows.push(t); changed = true }
      }
    }
    if (!pop.factPopulations) pop.factPopulations = {}
    pop.factPopulations[g.id] = rows
  }
}

// Constraints over derived binaries (step 5) that their rule does not
// imply: a uniqueness constraint on a role, or a mandatory role of an
// entity type, added only when the population's derived tuples meet it.
// Rmap writes them over the views; the export enforces them as assertions.
function genDerivedConstraints(d, pop, r) {
  const gs = (d.derived ?? []).filter(g => r.chance(g.narrow ? 0.8 : 0.4))
  if (!gs.length) return
  store().loadModel(clone(toModel(d, pop)), null)
  const st = store()
  const ev = makePopulationEvaluator(st)
  const k = (x) => JSON.stringify(x)
  for (const g of gs) {
    const got = ev.derivedFact(g.id)
    if (got.error) continue
    const ts = g.semi ? pop.factPopulations?.[g.id] ?? [] : got.tuples
    const i = r.int(0, 1)
    if (r.chance(0.5)) {
      if (g.ucs.some(u => u.length === 1 && u[0] === i)) continue
      if (new Set(ts.map(t => k(t[i]))).size !== ts.length || !ts.length) continue
      g.ucs = [...g.ucs.filter(u => u.length === 1), [i]]
      g.extra = true
    } else {
      const p = g.players[i]
      if (!d.entities.some(e => e.id === p) || objectifiedOf(d, p)) continue
      const insts = Object.values(pop.objs?.[p] ?? {})
      if (!insts.length || !insts.every(c => ts.some(t => k(t[i]) === k(c)))) continue
      g.mandatory = [0, 1].map(j => j === i)
      g.extra = true
    }
  }
}

// Fully derived binaries whose value an aggregate computes: E has N, N
// the count of the other players of a stored binary f that E plays (of any
// type), or the sum, minimum, maximum or average of them (an integer value
// type), sometimes plus one; functional in E, with no value for an E that
// plays no f when the aggregate is undefined then (min, max, avg).
function genAggregates(d, r) {
  const out = []
  const base = d.facts.filter(f => f.players.length === 2 && !f.objectified && !f.players.some(p => objectifiedOf(d, p)))
  if (!base.length || !r.chance(0.4)) return out
  const n = r.int(1, 2)
  for (let k = 0; k < n; k++) {
    const f = r.pick(base)
    const opts = [0, 1].filter(i => d.entities.some(e => e.id === f.players[i]))
    if (!opts.length) continue
    const i = r.pick(opts)
    const other = f.players[1 - i]
    const vt = d.values.find(v => v.id === other)
    const fns = vt?.dt?.datatypeId === 'integer' ? ['count', 'sum', 'min', 'max', 'avg'] : ['count']
    const fn = r.pick(fns)
    out.push({ id: `ag${k}`, src: [f.id], i, fn, distinct: fn !== 'count' && r.chance(0.3), plusOne: r.chance(0.25), players: [f.players[i], `vt_AG${k}`], ucs: [[0]] })
  }
  return out
}

// View types of view types: a fully derived subtype V of a view type or a
// root view type X, its members the instances of X with a value for one of
// X's stored attributes (a given value, sometimes); V has an attribute of
// its own, in its stored part.
function genViewSubs(d, pop, r) {
  const out = []
  const xs = [...(d.dsubs ?? []).filter(D => !D.semi), ...(d.rviews ?? [])]
  const cands = xs.flatMap(X => (d.dfacts ?? []).filter(g => g.kind === 'attr' && g.players[0] === X.id).map(g => ({ X, g })))
  if (!cands.length || !r.chance(0.5)) return out
  const facts = pop.factPopulations, pops = pop.populations
  const { X, g } = r.pick(cands)
  const ts = facts[g.id] ?? []
  const value = ts.length && r.chance(0.5) ? r.pick(ts)[1] : null
  const V = { id: 'ot_V0', name: 'V0', super: X.id, src: g.id, other: g.players[1], value }
  out.push(V)
  const members = [...new Map(ts.filter(t => value == null || key(t[1]) === key(value)).map(t => [key(t[0]), t[0]])).values()]
  const vt = 'vt_VV0'
  d.values.push({ id: vt, name: 'VV0', dt: INT })
  const h = { id: 'hv0', kind: 'attr', players: [V.id, vt], ucs: [[0]], mandatory: [false, false] }
  const tuples = []
  for (const x of members) if (r.chance(0.6)) tuples.push([x, r.pick(['1', '2'])])
  facts[h.id] = tuples
  for (const t of tuples) { pops[vt] = pops[vt] ?? []; if (!pops[vt].includes(t[1])) pops[vt].push(t[1]) }
  d.dfacts.push(h)
  return out
}

// Stored subtypes of view types: a stored subtype W of a view type, a root
// view type or a view type of one, X, its members some of X's (instances
// with a value for one of X's stored attributes), with a mandatory
// attribute of its own. W keeps a table of its own, keyed like X, with
// foreign keys to X's stored supertypes; its membership in X is an
// assertion into X's view.
function genStoredSubs(d, pop, r) {
  const out = []
  const xs = [...(d.dsubs ?? []).filter(D => !D.semi), ...(d.rviews ?? []), ...(d.vsubs ?? [])]
  const cands = xs.flatMap(X => (d.dfacts ?? []).filter(g => g.kind === 'attr' && g.players[0] === X.id).map(g => ({ X, g })))
  if (!cands.length || !r.chance(0.5)) return out
  const facts = pop.factPopulations, pops = pop.populations
  const { X, g } = r.pick(cands)
  const W = { id: 'ot_W0', name: 'W0', super: X.id, src: g.id }
  const members = [...new Map((facts[g.id] ?? []).map(t => [key(t[0]), t[0]])).values()].filter(() => r.chance(0.6))
  out.push(W)
  pops[W.id] = members
  const vt = 'vt_WW0'
  d.values.push({ id: vt, name: 'WW0', dt: INT })
  const h = { id: 'hw0', kind: 'attr', players: [W.id, vt], ucs: [[0]], mandatory: [true, false] }
  facts[h.id] = members.map(x => [x, r.pick(['1', '2', '3'])])
  for (const t of facts[h.id]) { pops[vt] = pops[vt] ?? []; if (!pops[vt].includes(t[1])) pops[vt].push(t[1]) }
  d.dfacts.push(h)
  return out
}

// Subtypes of objectified fact types (C9): a stored subtype P of an
// objectified fact type f, inheriting f's identifier (its link fact types,
// an identifier of its own, or, when f is a subtype too, genObjSup, its
// supertype's), some of f's instances, with a mandatory attribute of its
// own. Its cells start as f's tuples (withOwnNested and withObjSup turn them
// into f's cells).
function genObjSubs(d, pop, r) {
  const out = []
  const cands = d.facts.filter(f => f.objectified && (pop.factPopulations[f.id] ?? []).length)
  if (!cands.length || !r.chance(0.5)) return out
  const facts = pop.factPopulations, pops = pop.populations
  const f = r.pick(cands)
  const P = { id: 'ot_P0', name: 'P0', super: f.id }
  const members = (facts[f.id] ?? []).filter(() => r.chance(0.6))
  out.push(P)
  pops[P.id] = members
  const vt = 'vt_PP0'
  d.values.push({ id: vt, name: 'PP0', dt: INT })
  const h = { id: 'hp0', kind: 'attr', players: [P.id, vt], ucs: [[0]], mandatory: [true, false] }
  facts[h.id] = members.map(x => [x, r.pick(['1', '2', '3'])])
  for (const t of facts[h.id]) { pops[vt] = pops[vt] ?? []; if (!pops[vt].includes(t[1])) pops[vt].push(t[1]) }
  d.dfacts = d.dfacts ?? []
  d.dfacts.push(h)
  return out
}

// An objectified fact type as a subtype (C9): f below a new independent
// entity type Q0 with a reference mode, inheriting Q0's identifier (its
// cells Q0's values, nestedEntityMappings beside its tuples) or not (its
// cells its own, subtypeMappings saying which Q0 each is). withObjSup gives
// the cells.
function genObjSup(d, pop, r) {
  const cands = d.facts.filter(f => f.objectified && (pop.factPopulations[f.id] ?? []).length)
  if (!cands.length || !r.chance(0.4)) return null
  // (One with a subtype of its own now and then.)
  const withSub = cands.filter(f => (d.osubs ?? []).some(P => P.super === f.id))
  const f = withSub.length && r.chance(0.5) ? r.pick(withSub) : r.pick(cands)
  const vt = 'vt_QQ0'
  d.values.push({ id: vt, name: 'QQ0', dt: TEXT })
  return { id: 'ot_Q0', name: 'Q0', fact: f.id, vt, inherit: !f.ownRef && r.chance(0.5), extra: r.int(0, 2) }
}

function aggregateFactType(g, role, d) {
  const f = d.facts.find(x => x.id === g.src[0])
  const x = `role:${g.id}_r0`
  const args = [null, null]; args[g.i] = x; args[1 - g.i] = 'a'
  let term = { t: 'agg', fn: g.fn, distinct: !!g.distinct, vars: [{ id: 'a', typeId: f.players[1 - g.i] }], cond: { t: 'fact', factId: f.id, args }, term: g.fn === 'count' ? null : { t: 'var', id: 'a' } }
  if (g.plusOne) term = { t: 'op', op: 'add', args: [term, { t: 'const', text: '1' }] }
  // Min, max and avg of nothing have no value: then only an E that plays f
  // has one (a rule whose condition holds must give its term a value).
  const plays = () => { const as = [null, null]; as[g.i] = x; as[1 - g.i] = 'b'; return { t: 'exists', v: { id: 'b', typeId: f.players[1 - g.i] }, body: { t: 'fact', factId: f.id, args: as } } }
  const body = ['min', 'max', 'avg'].includes(g.fn) ? plays() : { t: 'type', typeId: g.players[0], arg: x }
  return { id: g.id, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S, derivation: 'derived',
    derivationRule: { body, extraVars: [], terms: { [`${g.id}_r1`]: term } },
    roles: g.players.map((p, k) => role(`${g.id}_r${k}`, p)), readingParts: ['', `has ${g.fn}`, ''], uniqueness: [{ id: `${g.id}_u0`, roles: [0] }] }
}

// Fully derived binaries whose rule is a transitive closure (a recursive
// view): E reaches E by [TC_{v,w} step](x, y), or TC* (x reaches itself),
// the step a stored binary f(v, w) between E and E (maybe reversed), or two
// E sharing the other player of a binary f(E, X): ∃u (f(v, u) ∧ f(w, u)).
// E has a key of one value (no composite identifier anywhere above it).
// Now and then a type that will have no table: not independent, a reference
// mode, and played only in two fact types with other entity types, one m:n
// (a table of its own) and one unique on the other side (a column of the
// other type's table); closures over it (genClosures) then list its
// instances by the roles they play.
// Now and then (rc, a generator of its own so that other seeds stay as they
// were) the type has a composite identifier instead, an earlier root and a
// code: a closure over it closes over the pairs of its key's values.
function genTableless(d, r, rc) {
  if (!d.entities.length || !r.chance(0.25)) return
  const name = `E${d.entities.length}`
  const id = `ot_${name}`
  const roots = d.entities.filter(e => !e.supers.length && !e.composite)
  const comp = rc && roots.length && rc.chance(0.5)
  const others = d.entities.filter(e => !e.composite)
  if (comp) {
    const part = rc.pick(roots)
    d.values.push({ id: `vt_${name}Code`, name: `${name}Code`, dt: TEXT })
    d.entities.push({ id, name, supers: [], independent: false, composite: { partEntity: part.id, partValue: `vt_${name}Code` }, noTable: true })
  } else {
    d.values.push({ id: `vt_${name}Nr`, name: `${name}Nr`, dt: TEXT })
    d.entities.push({ id, name, supers: [], independent: false, refMode: `vt_${name}Nr` })
  }
  if (!others.length) return
  d.facts.push({ id: 'fH0', kind: 'rel', players: [r.pick(others).id, id], ucs: [[0, 1]], mandatory: [false, false] })
  d.facts.push({ id: 'fH1', kind: 'rel', players: [r.pick(others).id, id], ucs: [[0]], mandatory: [false, false] })
}

function genClosures(d, r) {
  const out = []
  // (Over entity types with a composite identifier too, in some schemas: a
  // view then closes over the rows of the type's table.)
  const hasComposite = d.entities.some(e => e.composite)
  const composite = hasComposite && r.chance(0.5)
  // (A type without a table with a composite identifier always: its
  // closures close over the pairs of its key's values.)
  const leafKey = (id) => d.entities.some(e => e.id === id) && (composite || !d.entities.find(e => e.id === rootOf(d, id))?.composite || !!d.entities.find(e => e.id === id)?.noTable)
  const isObj = (id) => !!objectifiedOf(d, id)
  const base = d.facts.filter(f => f.players.length === 2 && !f.objectified && !f.players.some(isObj))
  const steps = []
  for (const f of base) {
    if (f.players[0] === f.players[1] && leafKey(f.players[0])) steps.push({ f, kind: 'ring', E: f.players[0] })
    for (const i of [0, 1]) if (f.players[0] !== f.players[1] && leafKey(f.players[i])) steps.push({ f, kind: 'share', i, E: f.players[i] })
  }
  if (!steps.length || !r.chance(0.4)) return out
  // (In those schemas, closures over such types first.)
  const isComp = (st) => !!d.entities.find(e => e.id === rootOf(d, st.E))?.composite
  const pool = composite && steps.some(isComp) ? steps.filter(isComp) : steps
  // Over a type that likely has no table (not independent, in no subtype
  // link, no role of its own unique or mandatory, two roles or more), a TC*
  // in a count or a negation needs the roles its instances play.
  function tableless(E) {
    const e = d.entities.find(x => x.id === E)
    if (!e || e.independent || e.supers.length || (e.composite && !e.noTable) || d.entities.some(x => x.supers.includes(E))) return false
    const plays = d.facts.flatMap(f => f.players.map((p, k) => (p === E ? { f, k } : null)).filter(Boolean))
    return plays.length >= 2 && !plays.some(({ f, k }) => f.objectified || f.ucs.some(u => u.length === 1 && u[0] === k) || f.mandatory?.[k])
  }
  const deep = pool.filter(st => tableless(st.E))
  // (Over a type without a table with a composite identifier, mostly.)
  const compDeep = deep.filter(st => d.entities.find(e => e.id === st.E)?.noTable)
  const n = r.int(1, 2)
  for (let k = 0; k < n; k++) {
    const inDeep = deep.length && r.chance(compDeep.length ? 0.8 : 0.5)
    const st = r.pick(inDeep ? (compDeep.length ? compDeep : deep) : pool)
    // Sometimes the closure sits in a negation (the pairs it does not
    // reach, or that no node between reaches) or in a count (how many it
    // reaches, a computed column).
    const wrap = inDeep ? r.pick(['count', 'notVia']) : r.pick(['plain', 'plain', 'not', 'count'])
    const g = { id: `tc${k}`, src: [st.f.id], step: st.kind, i: st.i ?? 0, other: st.f.players[1 - (st.i ?? 0)], swap: st.kind === 'ring' && r.chance(0.3), star: inDeep || r.chance(0.3), wrap,
      players: wrap === 'count' ? [st.E, `vt_TC${k}`] : [st.E, st.E], ucs: wrap === 'count' ? [[0]] : [[0, 1]] }
    // Sometimes the step holds a negation: it does not enter a node w
    // that plays a role j of another stored fact type ∃ō h(…w…).
    const blockers = d.facts.filter(h => h.id !== st.f.id && !h.objectified && !h.players.some(isObj) && h.players.includes(st.E))
    if (blockers.length && r.chance(0.35)) {
      const h = r.pick(blockers)
      g.neg = { fid: h.id, j: r.pick(h.players.map((p, j) => (p === st.E ? j : -1)).filter(j => j >= 0)), players: h.players }
      g.src.push(h.id)
    }
    out.push(g)
  }
  // Sometimes a closure over pairs: a step over (E₁, E₂) that takes a step
  // of each at once, [TC_{(v₁,v₂),(w₁,w₂)} φ₁(v₁,w₁) ∧ φ₂(v₂,w₂)], a derived
  // fact type of four roles (a view closing over two columns' values each).
  const flat = pool.filter(st => !tableless(st.E))
  if (flat.length && r.chance(0.35)) {
    const a = r.pick(flat), b = r.pick(flat)
    const part = (st) => ({ fid: st.f.id, step: st.kind, i: st.i ?? 0, other: st.f.players[1 - (st.i ?? 0)], swap: st.kind === 'ring' && r.chance(0.3) })
    out.push({ id: `tc${n}`, tuple: [part(a), part(b)], src: [...new Set([a.f.id, b.f.id])], star: r.chance(0.5), wrap: 'plain',
      players: [a.E, b.E, a.E, b.E], ucs: [[0, 1, 2, 3]] })
  }
  return out
}

// Whether a rule has a closure over tuples.
function tupleClosure(x) {
  let found = false
  const w = (n) => {
    if (!n || typeof n !== 'object' || found) return
    if (Array.isArray(n)) { n.forEach(w); return }
    if (n.t === 'tc' && (n.vars ?? []).length > 2) { found = true; return }
    Object.values(n).forEach(w)
  }
  w(x)
  return found
}

// Whether a rule has a closure over objects with a composite identifier
// (with the spec sp: over such a type without a table).
function compositeClosure(x, st, sp = null) {
  let found = false
  const w = (n) => {
    if (!n || typeof n !== 'object' || found) return
    if (Array.isArray(n)) { n.forEach(w); return }
    if (n.t === 'tc' && (n.vars ?? []).some(v => (referenceParts(v.typeId, st)?.length ?? 1) > 1 && (!sp || !sp.tables.has(`E:${v.typeId}`)))) { found = true; return }
    Object.values(n).forEach(w)
  }
  w(x)
  return found
}

// Whether a rule has a reflexive closure TC* over an entity type without a
// table in the spec: 'deep' when it is inside a negation or an aggregate.
function starOverNoTable(rule, sp) {
  let found = null
  const w = (n, deep) => {
    if (found === 'deep' || !n || typeof n !== 'object') return
    if (Array.isArray(n)) { n.forEach(m => w(m, deep)); return }
    if (n.t === 'tc' && n.star && (n.vars ?? []).some(v => !sp.tables.has(`E:${v.typeId}`) && !String(v.typeId).startsWith('vt'))) { found = deep ? 'deep' : 'top'; return }
    Object.values(n).forEach(m => w(m, deep || n.t === 'not' || n.t === 'agg'))
  }
  w(rule, false)
  return found
}

// Whether a rule (or table rule) has a negation inside a closure's step.
// A derived fact type whose rule reads a role's variable at a role of the
// player's supertype: 'own' when that subtype has an identifier of its own.
function narrowed(st, f) {
  const atom = f.derivationRule?.body
  if (f.derivation !== 'derived' || atom?.t !== 'fact') return null
  const src = st.facts.find(x => x.id === atom.factId)
  let out = null
  f.roles.forEach((ro, k) => {
    const i = atom.args.indexOf(`role:${ro.id}`)
    const P = src?.roles[i]?.objectTypeId
    if (i < 0 || !P || P === ro.objectTypeId) return
    const link = st.subtypes.find(l => l.subId === ro.objectTypeId)
    out = out === 'own' || link?.inheritsPreferredIdentifier === false ? 'own' : 'inherit'
  })
  return out
}

function negInStep(x) {
  let found = false
  const w = (n, inTc) => {
    if (!n || typeof n !== 'object' || found) return
    if (Array.isArray(n)) { n.forEach(m => w(m, inTc)); return }
    if (n.t === 'tc') { w(n.body, true); return }
    if (inTc && n.t === 'not') { found = true; return }
    Object.values(n).forEach(m => w(m, inTc))
  }
  w(x, false)
  return found
}

function closureFactType(g, role) {
  const rv = (k) => `role:${g.id}_r${k}`
  if (g.tuple) {
    // Each part's step from v to w, its inner variable its own.
    const stepOf = (p, v, w, u) => {
      if (p.step === 'ring') return { t: 'fact', factId: p.fid, args: p.swap ? [w, v] : [v, w] }
      const a = (x) => { const q = [null, null]; q[p.i] = x; q[1 - p.i] = u; return q }
      return { t: 'exists', v: { id: u, typeId: p.other }, body: { t: 'and', args: [{ t: 'fact', factId: p.fid, args: a(v) }, { t: 'fact', factId: p.fid, args: a(w) }] } }
    }
    const [E1, E2] = g.players
    const step = { t: 'and', args: [stepOf(g.tuple[0], 'v1', 'w1', 'u1'), stepOf(g.tuple[1], 'v2', 'w2', 'u2')] }
    const vars = [{ id: 'v1', typeId: E1 }, { id: 'v2', typeId: E2 }, { id: 'w1', typeId: E1 }, { id: 'w2', typeId: E2 }]
    const derivationRule = { body: { t: 'tc', star: !!g.star, vars, body: step, args: [0, 1, 2, 3].map(rv) }, extraVars: [], terms: {} }
    return { id: g.id, kind: 'fact', x: 0, y: 0, arity: 4, schemaId: S, derivation: 'derived', derivationRule,
      roles: g.players.map((p, k) => role(`${g.id}_r${k}`, p, { roleName: `p${k}` })),
      readingParts: ['', 'with', `reaches${g.star ? '*' : ''} ${g.id}`, 'with', ''], uniqueness: g.ucs.map((u, k) => ({ id: `${g.id}_u${k}`, roles: u })) }
  }
  let step
  if (g.step === 'ring') step = { t: 'fact', factId: g.src[0], args: g.swap ? ['w', 'v'] : ['v', 'w'] }
  else {
    const a = (x) => { const r = [null, null]; r[g.i] = x; r[1 - g.i] = 'u'; return r }
    step = { t: 'exists', v: { id: 'u', typeId: g.other }, body: { t: 'and', args: [{ t: 'fact', factId: g.src[0], args: a('v') }, { t: 'fact', factId: g.src[0], args: a('w') }] } }
  }
  if (g.neg) {
    // ¬∃ō h(…w…): w at role j, the other roles bound by ∃.
    const { fid, j, players } = g.neg
    const args = players.map((p, k) => (k === j ? 'w' : `nb${k}`))
    const inner = players.reduceRight((b, p, k) => (k === j ? b : { t: 'exists', v: { id: `nb${k}`, typeId: p }, body: b }), { t: 'fact', factId: fid, args })
    step = { t: 'and', args: [step, { t: 'not', arg: inner }] }
  }
  const E = g.players[0]
  const tc = (a, b) => ({ t: 'tc', star: !!g.star, vars: [{ id: 'v', typeId: E }, { id: 'w', typeId: E }], body: step, args: [a, b] })
  // An instance of E that plays the step's role (for the negation's ends).
  const plays = (x, k) => {
    if (g.step === 'ring') { const args = k ? ['o', x] : [x, 'o']; return { t: 'exists', v: { id: 'o', typeId: E }, body: { t: 'fact', factId: g.src[0], args } } }
    const args = [null, null]; args[g.i] = x; args[1 - g.i] = 'o'
    return { t: 'exists', v: { id: 'o', typeId: g.other }, body: { t: 'fact', factId: g.src[0], args } }
  }
  const derivationRule = g.wrap === 'not'
    ? { body: { t: 'and', args: [plays(rv(0), 0), plays(rv(1), 1), { t: 'not', arg: tc(rv(0), rv(1)) }] }, extraVars: [], terms: {} }
    : g.wrap === 'notVia'
    ? { body: { t: 'and', args: [plays(rv(0), 0), plays(rv(1), 1), { t: 'not', arg: { t: 'exists', v: { id: 'a', typeId: E }, body: { t: 'and', args: [tc(rv(0), 'a'), tc('a', rv(1))] } } }] }, extraVars: [], terms: {} }
    : g.wrap === 'count'
      ? { body: { t: 'type', typeId: E, arg: rv(0) }, extraVars: [], terms: { [`${g.id}_r1`]: { t: 'agg', fn: 'count', distinct: false, vars: [{ id: 'a', typeId: E }], cond: tc(rv(0), 'a'), term: null } } }
      : { body: tc(rv(0), rv(1)), extraVars: [], terms: {} }
  return { id: g.id, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S, derivation: 'derived', derivationRule,
    roles: g.players.map((p, k) => role(`${g.id}_r${k}`, p, { roleName: `${k ? 'b' : 'a'}${k}` })),
    readingParts: ['', `${g.wrap === 'not' ? 'misses' : g.wrap === 'notVia' ? 'misses via' : g.wrap === 'count' ? 'counts' : 'reaches'}${g.star ? '*' : ''} ${g.id}`, ''], uniqueness: g.ucs.map((u, k) => ({ id: `${g.id}_u${k}`, roles: u })) }
}

// A derived binary as a fact type of the model, its rule over its sources.
function derivedFactType(d, g, role) {
  const rv = (k) => `role:${g.id}_r${k}`
  const players = g.players
  let body, extraVars = []
  const srcPlayers = (fid) => (d.facts.find(f => f.id === fid) ?? d.derived.find(f => f.id === fid)).players
  if (g.kind === 'copy') body = { t: 'fact', factId: g.src[0], args: g.swap ? [rv(1), rv(0)] : [rv(0), rv(1)] }
  else if (g.kind === 'rec') {
    const a = (x) => { const q = [null, null]; q[g.i] = x; q[1 - g.i] = 'u'; return q }
    extraVars = [{ id: 'z', typeId: g.players[1] }, { id: 'u', typeId: g.other }]
    body = { t: 'and', args: [{ t: 'fact', factId: g.id, args: [rv(0), 'z'] }, { t: 'fact', factId: g.src[0], args: a('z') }, { t: 'fact', factId: g.src[0], args: a(rv(1)) }] }
  }
  else if (g.kind === 'select') body = { t: 'and', args: [{ t: 'fact', factId: g.src[0], args: [rv(0), rv(1)] }, { t: 'vcmp', op: '≈', left: { t: 'var', id: rv(g.vi) }, right: { t: 'const', text: String(g.value) } }] }
  else {
    const mid = srcPlayers(g.src[0])[1 - g.i]
    extraVars = [{ id: 'y', typeId: mid }]
    const ga = [null, null]; ga[g.i] = rv(0); ga[1 - g.i] = 'y'
    const ha = [null, null]; ha[g.j] = 'y'; ha[1 - g.j] = rv(1)
    body = { t: 'and', args: [{ t: 'fact', factId: g.src[0], args: ga }, { t: 'fact', factId: g.src[1], args: ha }] }
  }
  return { id: g.id, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S, derivation: g.semi ? 'semiDerived' : 'derived', derivationRule: { body, extraVars, terms: {} },
    roles: players.map((p, k) => role(`${g.id}_r${k}`, p, { mandatory: !!g.mandatory?.[k], roleName: players[0] === players[1] ? `${k ? 'b' : 'a'}${k}` : '' })),
    readingParts: ['', `d${g.id}`, ''], uniqueness: g.ucs.map((u, k) => ({ id: `${g.id}_u${k}`, roles: u })) }
}

const okValue = (d, vtId, roleKey, v) => inRanges(d.ranges?.vt?.[vtId], v) && inRanges(d.ranges?.role?.[roleKey], v)

const objectifiedOf = (d, id) => d.facts.find(f => f.id === id && f.objectified)

// Drops the tuples that use an instance of an objectified fact type that is
// no longer there (its tuple removed), until none do.
function cascadeNested(d, facts) {
  for (let changed = true; changed;) {
    changed = false
    for (const g of d.facts) {
      const before = (facts[g.id] ?? []).length
      facts[g.id] = (facts[g.id] ?? []).filter(t => t.every((c, i) => {
        const o = objectifiedOf(d, g.players[i])
        return !o || (facts[o.id] ?? []).some(x => key(x) === key(c))
      }))
      if (facts[g.id].length !== before) changed = true
    }
  }
  return facts
}

function rootOf(d, id) {
  const e = d.entities.find(x => x.id === id)
  return e?.supers.length ? rootOf(d, e.supers[0]) : id
}

// The description as a model file.
function toModel(d, pop) {
  const objectTypes = [], factTypes = [], subtypes = [], externalConstraints = []
  const role = (id, ot, extra = {}) => ({ id, objectTypeId: ot, roleName: '', mandatory: false, ...extra })
  for (const v of d.values) objectTypes.push({ id: v.id, kind: 'value', name: v.name, x: 0, y: 0, schemaId: S, datatypeAssignment: v.dt, ...(d.ranges?.vt?.[v.id] && { valueRange: d.ranges.vt[v.id] }) })
  for (const e of d.entities) {
    objectTypes.push({ id: e.id, kind: 'entity', name: e.name, x: 0, y: 0, schemaId: S, isIndependent: e.independent })
    if (e.refMode) factTypes.push({ id: `${e.id}_ref`, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S,
      roles: [role(`${e.id}_r0`, e.id, { mandatory: true }), role(`${e.id}_r1`, e.refMode)], readingParts: ['', 'has', ''],
      uniqueness: [{ id: `${e.id}_u0`, roles: [0] }, { id: `${e.id}_u1`, roles: [1] }], preferredUniqueness: [[1]] })
    if (e.composite) {
      const { partEntity, partValue } = e.composite
      factTypes.push({ id: `${e.id}_p0`, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S,
        roles: [role(`${e.id}_p0r0`, e.id, { mandatory: true }), role(`${e.id}_p0r1`, partEntity)], readingParts: ['', 'is in', ''],
        uniqueness: [{ id: `${e.id}_p0u`, roles: [0] }] })
      factTypes.push({ id: `${e.id}_p1`, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S,
        roles: [role(`${e.id}_p1r0`, e.id, { mandatory: true }), role(`${e.id}_p1r1`, partValue)], readingParts: ['', 'has', ''],
        uniqueness: [{ id: `${e.id}_p1u`, roles: [0] }] })
      externalConstraints.push({ id: `${e.id}_pid`, kind: 'constraint', constraintType: 'uniqueness', x: 0, y: 0, schemaId: S,
        sequences: [[{ kind: 'role', factId: `${e.id}_p0`, roleIndex: 1 }, { kind: 'role', factId: `${e.id}_p1`, roleIndex: 1 }]],
        queries: [{ free: [{ id: 'q0', typeId: partEntity }, { id: 'q1', typeId: partValue }], target: { id: 't', typeId: e.id },
          body: { t: 'and', args: [{ t: 'fact', factId: `${e.id}_p0`, args: ['t', 'q0'] }, { t: 'fact', factId: `${e.id}_p1`, args: ['t', 'q1'] }] } }],
        targetObjectTypeId: e.id, isPreferredIdentifier: true, frequency: null, exhaustive: true, exclusive: false, subtypeIds: [] })
    }
    e.supers.forEach((s, k) => subtypes.push({ id: `st_${e.id}_${k}`, kind: 'subtype', subId: e.id, superId: s, inheritsPreferredIdentifier: !e.ownId && k === 0, schemaId: S }))
  }
  for (const D of d.dsubs ?? []) {
    objectTypes.push(derivedSubtype(D))
    subtypes.push({ id: `st_${D.id}_0`, kind: 'subtype', subId: D.id, superId: D.super, inheritsPreferredIdentifier: true, schemaId: S })
  }
  for (const V of d.vsubs ?? []) {
    objectTypes.push(derivedSubtype(V))
    subtypes.push({ id: `st_${V.id}_0`, kind: 'subtype', subId: V.id, superId: V.super, inheritsPreferredIdentifier: true, schemaId: S })
  }
  if (d.osup) {
    const Q = d.osup
    objectTypes.push({ id: Q.id, kind: 'entity', name: Q.name, x: 0, y: 0, schemaId: S, isIndependent: true })
    factTypes.push({ id: `${Q.id}_ref`, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S,
      roles: [role(`${Q.id}_r0`, Q.id, { mandatory: true }), role(`${Q.id}_r1`, Q.vt)], readingParts: ['', 'has', ''],
      uniqueness: [{ id: `${Q.id}_u0`, roles: [0] }, { id: `${Q.id}_u1`, roles: [1] }], preferredUniqueness: [[1]] })
    subtypes.push({ id: `st_${Q.fact}_Q`, kind: 'subtype', subId: Q.fact, superId: Q.id, inheritsPreferredIdentifier: Q.inherit, schemaId: S })
  }
  for (const P of d.osubs ?? []) {
    objectTypes.push({ id: P.id, kind: 'entity', name: P.name, x: 0, y: 0, schemaId: S })
    subtypes.push({ id: `st_${P.id}_0`, kind: 'subtype', subId: P.id, superId: P.super, inheritsPreferredIdentifier: true, schemaId: S })
  }
  for (const W of d.ssubs ?? []) {
    objectTypes.push({ id: W.id, kind: 'entity', name: W.name, x: 0, y: 0, schemaId: S })
    subtypes.push({ id: `st_${W.id}_0`, kind: 'subtype', subId: W.id, superId: W.super, inheritsPreferredIdentifier: true, schemaId: S })
  }
  for (const R of d.rviews ?? []) {
    const { type, ref, parts, pid } = rootViewTypes(R, role)
    if (R.comp) { objectTypes.push(type); factTypes.push(...parts); externalConstraints.push(pid); continue }
    type.derivationRule.v.typeId = d.facts.find(f => f.id === R.src).players[0]
    objectTypes.push(type); factTypes.push(ref)
  }
  const name = (id) => d.entities.find(e => e.id === id)?.name ?? (d.dsubs ?? []).find(e => e.id === id)?.name ?? (d.rviews ?? []).find(e => e.id === id)?.name ?? (d.vsubs ?? []).find(e => e.id === id)?.name ?? (d.ssubs ?? []).find(e => e.id === id)?.name ?? (d.osubs ?? []).find(e => e.id === id)?.name ?? (d.osup?.id === id ? d.osup.name : undefined) ?? d.values.find(v => v.id === id)?.name ?? (objectifiedOf(d, id) ? `O${id}` : id)
  for (const f of [...d.facts, ...(d.dfacts ?? [])]) {
    const words = f.kind === 'unary' ? ['', `is p${f.id}`] : f.players.length === 2 ? ['', `r${f.id}`, ''] : ['', `r${f.id}`, 'with', '']
    factTypes.push({ id: f.id, kind: 'fact', x: 0, y: 0, arity: f.players.length, schemaId: S,
      roles: f.players.map((p, k) => role(`${f.id}_r${k}`, p, { mandatory: !!f.mandatory[k], roleName: f.players.length > 1 && f.players.filter(q => q === p).length > 1 ? `${name(p).toLowerCase()}${k}` : '' })),
      readingParts: words, uniqueness: f.ucs.map((u, k) => ({ id: `${f.id}_u${k}`, roles: u })),
      ...(f.objectified ? { objectified: true, objectifiedKind: 'entity', objectifiedName: `O${f.id}`, isIndependent: !!f.independent, objectifiedIdentifier: f.identifier ?? null } : {}) })
  }
  for (const f of d.facts) if (f.objectified && f.ownRef) factTypes.push({ id: `${f.id}_ref`, kind: 'fact', x: 0, y: 0, arity: 2, schemaId: S,
    roles: [role(`${f.id}_ref_r0`, f.id, { mandatory: true }), role(`${f.id}_ref_r1`, f.ownRef)], readingParts: ['', 'has', ''],
    uniqueness: [{ id: `${f.id}_ref_u0`, roles: [0] }, { id: `${f.id}_ref_u1`, roles: [1] }], preferredUniqueness: [[1]] })
  for (const g of d.derived ?? []) factTypes.push(derivedFactType(d, g, role))
  for (const g of d.daggs ?? []) {
    objectTypes.push({ id: g.players[1], kind: 'value', name: `AG${g.id.slice(2)}`, x: 0, y: 0, schemaId: S, datatypeAssignment: g.fn === 'avg' ? { profileId: 'abstract', datatypeId: 'decimal', params: {} } : INT })
    factTypes.push(aggregateFactType(g, role, d))
  }
  for (const u of d.dunaries ?? []) factTypes.push(derivedUnaryType(u, role))
  for (const g of d.dtcs ?? []) {
    if (g.wrap === 'count') objectTypes.push({ id: g.players[1], kind: 'value', name: `TC${g.id.slice(2)}`, x: 0, y: 0, schemaId: S, datatypeAssignment: INT })
    factTypes.push(closureFactType(g, role))
  }
  for (const x of d.ext ?? []) externalConstraints.push({ id: x.id, kind: 'constraint', constraintType: x.type, x: 0, y: 0, schemaId: S,
    sequences: x.seqs.map(q => q.map(({ fid, i }) => ({ kind: 'role', factId: fid, roleIndex: i }))), queries: x.seqs.map(() => null),
    targetObjectTypeId: x.target ?? null, isPreferredIdentifier: false, frequency: null,
    exhaustive: x.type === 'inclusiveOr' || x.type === 'exclusiveOr', exclusive: x.type === 'exclusiveOr', subtypeIds: [] })
  for (const f of factTypes) f.roles.forEach((ro, i) => { const x = d.ranges?.role?.[`${f.id}:${i}`]; if (x) ro.valueRange = x })
  if (pop?.factPopulations) pop = { ...pop, factPopulations: cascadeNested(d, clone(pop.factPopulations)) }
  // Derived elements the user asked not to write as views (asView: false).
  for (const x of [...objectTypes, ...factTypes]) if ((d.noView ?? []).includes(x.id) && x.derivation) x.asView = false
  return {
    version: 3,
    schema: { schemas: [{ id: S, name: 'S', profile: 'orm2' }], objectTypes, factTypes, subtypes, externalConstraints },
    diagrams: [{ id: 'd1', name: 'S', schemaId: S, occurrences: [] }], activeDiagramId: 'd1',
    ...withObjSup(d, withOwnNested(d, pop?.objs ? materialise(d, pop) : { populations: pop?.populations ?? {}, factPopulations: pop?.factPopulations ?? {} })),
  }
}

// The generator's cells of an objectified fact type are its tuples; one with
// an identifier of its own holds values of it instead: one per fact, beside
// it in nestedEntityMappings, and in the tuples of the roles it plays.
function withOwnNested(d, out) {
  const owns = d.facts.filter(f => f.objectified && f.ownRef)
  if (!owns.length) return out
  const populations = { ...out.populations }, factPopulations = { ...out.factPopulations }, nestedEntityMappings = {}
  const valOf = new Map()   // fact id → Map(key of tuple → own value)
  for (const f of owns) {
    const m = new Map()
    // Values its value ranges allow first (they are drawn from these names).
    const names = [...Array(4 + (factPopulations[f.id] ?? []).length).keys()].map(i => `o${f.id}k${i + 1}`)
    const ok = [...names.filter(v => okValue(d, f.ownRef, `${f.id}_ref:1`, v)), ...names.filter(v => !okValue(d, f.ownRef, `${f.id}_ref:1`, v))]
    const vals = (factPopulations[f.id] ?? []).map((t, i) => { const v = ok[i]; m.set(key(t), v); return v })
    valOf.set(f.id, m)
    nestedEntityMappings[f.id] = vals
    populations[f.ownRef] = [...vals]
  }
  // (Players that are themselves such types, or subtypes of one: the
  // tuples' cells first.)
  const of = (p) => valOf.get(p) ?? valOf.get((d.osubs ?? []).find(P => P.id === p)?.super)
  const conv = (p, c) => (of(p) ? of(p).get(key(c)) : c)
  for (const P of d.osubs ?? []) if (valOf.has(P.super)) populations[P.id] = (populations[P.id] ?? []).map(c => conv(P.id, c)).filter(c => c !== undefined)
  for (const [fid, ts] of Object.entries(factPopulations)) {
    const players = playersOf(d, fid)
    if (!players?.some(p => of(p))) continue
    factPopulations[fid] = ts.map(t => t.map((c, i) => conv(players[i], c))).filter(t => t.every(c => c !== undefined))
  }
  for (const f of owns) factPopulations[`${f.id}_ref`] = nestedEntityMappings[f.id].map(v => [v, v])
  return { ...out, populations, factPopulations, nestedEntityMappings }
}

// The cells of an objectified fact type that is a subtype (genObjSup): Q0's
// values q1…, one per instance and some more; inheriting, they are its
// cells (in nestedEntityMappings and at the roles it plays), else the rows
// of its link's subtypeMappings.
function withObjSup(d, out) {
  const Q = d.osup
  if (!Q) return out
  const populations = { ...out.populations }, factPopulations = { ...out.factPopulations }
  const nestedEntityMappings = { ...(out.nestedEntityMappings ?? {}) }, subtypeMappings = { ...(out.subtypeMappings ?? {}) }
  const tuples = factPopulations[Q.fact] ?? []
  const qs = tuples.map((_, i) => `q${i + 1}`)
  const all = [...qs, ...[...Array(Q.extra).keys()].map(i => `q${tuples.length + i + 1}`)]
  populations[Q.id] = [...all]
  populations[Q.vt] = [...all]
  if (Q.inherit) {
    // (f's cells so far: its tuples, or its own identifier's values.)
    const cells = out.nestedEntityMappings?.[Q.fact] ?? tuples
    const of = new Map(cells.map((t, i) => [key(t), qs[i]]))
    nestedEntityMappings[Q.fact] = [...qs]
    // f and its subtypes (genObjSubs) take Q0's values.
    const under = (p) => p === Q.fact || (d.osubs ?? []).some(P => P.id === p && P.super === Q.fact)
    for (const P of d.osubs ?? []) if (P.super === Q.fact) populations[P.id] = (populations[P.id] ?? []).map(c => of.get(key(c))).filter(c => c !== undefined)
    for (const [fid, ts] of Object.entries(factPopulations)) {
      const players = playersOf(d, fid)
      if (!players?.some(under) || fid === `${Q.fact}_ref`) continue
      factPopulations[fid] = ts.map(t => t.map((c, i) => (under(players[i]) ? of.get(key(c)) : c))).filter(t => t.every(c => c !== undefined))
    }
  } else subtypeMappings[`st_${Q.fact}_Q`] = qs.map(q => [q])
  return { ...out, populations, factPopulations, nestedEntityMappings, subtypeMappings }
}

// Derived elements written without a view (the Inspector's choice): now and
// then one or two of them. Constraints over them are carried with their
// rules unfolded (P8 checks them).
function genNoViews(d, r) {
  if (NOVIEWS === 0 || !r.chance(NOVIEWS)) return []
  const m = toModel({ ...d, noView: [] }, null)
  const ids = [...m.schema.objectTypes, ...m.schema.factTypes].filter(x => x.derivation && x.derivation !== 'none').map(x => x.id)
  if (!ids.length) return []
  // A copy about a subtype read at its supertype's role, its constraints
  // then carried unfolded, half the time when there is one.
  const narrow = ids.filter(id => (d.derived ?? []).some(g => g.id === id && g.narrow))
  const out = new Set([narrow.length && r.chance(0.5) ? r.pick(narrow) : r.pick(ids)])
  if (ids.length > 1 && r.chance(0.3)) out.add(r.pick(ids))
  return [...out]
}

// ── Populations ─────────────────────────────────────────────────────────────
// Cells are the reference values (inherited ones for subtypes), a list of the
// parts for a composite identifier. Built legal by construction, then
// repaired by removing objects that miss a mandatory role or, for types that
// are not independent, play no role besides their identification.

function genPopulation(d, r) {
  const pops = {}, facts = {}
  // objs[entity] maps each object (by the key of its root type's cell) to its
  // cell in that entity type: its own identifier's value for a subtype with
  // one, else the cell of the type it inherits its identifier from.
  const objs = {}
  const add = (id, c) => { pops[id] = pops[id] ?? []; if (!pops[id].some(x => key(x) === key(c))) pops[id].push(c) }
  for (const e of d.entities) {
    objs[e.id] = {}
    if (e.supers.length) {
      // Objects of every supertype.
      let n = 0
      for (const rk of Object.keys(objs[e.supers[0]] ?? {})) {
        if (!e.supers.every(s => objs[s]?.[rk] !== undefined) || !r.chance(0.6)) continue
        if (e.ownId) {
          const c = `${e.name.toLowerCase()}k${++n}`
          objs[e.id][rk] = c; add(e.refMode, c); facts[`${e.id}_ref`] = [...(facts[`${e.id}_ref`] ?? []), [c, c]]
        } else objs[e.id][rk] = objs[e.supers[0]][rk]
      }
      pops[e.id] = Object.values(objs[e.id])
      continue
    }
    const n = r.int(0, 4)
    for (let k = 1; k <= n; k++) {
      if (e.refMode) { const c = `${e.name.toLowerCase()}k${k}`; objs[e.id][key(c)] = c; add(e.refMode, c); facts[`${e.id}_ref`] = [...(facts[`${e.id}_ref`] ?? []), [c, c]] }
      else {
        const parts = Object.values(objs[e.composite.partEntity] ?? {})
        if (!parts.length) continue
        const c = [r.pick(parts), `c${k}`]
        if (objs[e.id][key(c)] !== undefined) continue
        objs[e.id][key(c)] = c; add(e.composite.partValue, c[1])
        facts[`${e.id}_p0`] = [...(facts[`${e.id}_p0`] ?? []), [c, c[0]]]
        facts[`${e.id}_p1`] = [...(facts[`${e.id}_p1`] ?? []), [c, c[1]]]
      }
    }
    pops[e.id] = Object.values(objs[e.id])
  }
  const effective = (id) => {
    if (objectifiedOf(d, id)) return facts[id] ?? []
    const out = new Map((pops[id] ?? []).map(c => [key(c), c]))
    if (!d.entities.some(e => e.id === id)) for (const v of valueCands(id)) out.set(key(v), v)
    return [...out.values()]
  }
  const valueCands = (id) => {
    const v = d.values.find(x => x.id === id)
    if (!v) return []
    return v.dt.datatypeId === 'integer' ? ['1', '2', '3', '4'] : ['a', 'b', 'c', 'd']
  }
  for (const f of d.facts) {
    const cands = f.players.map(effective)
    const out = []
    if (cands.every(c => c.length)) for (let t = 0; t < r.int(0, 6); t++) {
      const tuple = cands.map(c => r.pick(c))
      if (f.ucs.some(u => out.some(o => u.every(k => key(o[k]) === key(tuple[k]))))) continue
      out.push(tuple)
    }
    facts[f.id] = out
    f.players.forEach((p, k) => { if (d.values.some(v => v.id === p)) for (const t of out) add(p, t[k]) })
  }
  rangeOut(d, pops, facts, objs)
  repairPopulation(d, pops, facts, objs)
  return { populations: pops, factPopulations: facts, objs }
}

// Takes out the objects and tuples whose values break a value range.
function rangeOut(d, pops, facts, objs) {
  for (const e of d.entities) for (const [rk, c] of Object.entries({ ...(objs[e.id] ?? {}) })) {
    const bad = e.refMode ? (e.ownId || !e.supers.length) && !okValue(d, e.refMode, `${e.id}_ref:1`, c)
      : e.composite ? !okValue(d, e.composite.partValue, `${e.id}_p1:1`, c[1]) : false
    if (bad) removeObject(d, pops, facts, objs, e.id, rk)
  }
  for (const f of d.facts) facts[f.id] = (facts[f.id] ?? []).filter(t => f.players.every((p, i) => !d.values.some(v => v.id === p) || okValue(d, p, `${f.id}:${i}`, t[i])))
  for (const v of d.values) if (pops[v.id]) pops[v.id] = pops[v.id].filter(c => inRanges(d.ranges?.vt?.[v.id], c))
}

// The model's populations from objs: each entity type's cells, and for each
// subtype link that does not inherit the identifier, the supertype cell of
// each of the subtype's instances (subtypeMappings, row by row).
function materialise(d, pop) {
  const populations = { ...pop.populations }, subtypeMappings = {}
  for (const e of d.entities) {
    const objs = pop.objs[e.id] ?? {}
    populations[e.id] = Object.values(objs)
    e.supers.forEach((s, k) => {
      if (!e.ownId && k === 0) return
      subtypeMappings[`st_${e.id}_${k}`] = Object.keys(objs).map(rk => {
        const c = pop.objs[s]?.[rk]
        return Array.isArray(c) ? c : [c]
      })
    })
  }
  return { populations, factPopulations: pop.factPopulations, subtypeMappings }
}

// An object (by root key) out of a type and every type below it, with the
// tuples that use its cell there.
function removeObject(d, pops, facts, objs, typeId, rk) {
  const subsOf = (id) => d.entities.filter(e => e.supers.includes(id)).map(e => e.id)
  const below = (id) => [...new Set([id, ...subsOf(id).flatMap(below)])]
  for (const id of below(typeId)) {
    const c = objs[id]?.[rk]
    if (c === undefined) continue
    delete objs[id][rk]
    pops[id] = Object.values(objs[id])
    for (const [fid, ts] of Object.entries(facts)) {
      const players = playersOf(d, fid)
      facts[fid] = ts.filter(t => !t.some((x, i) => players[i] === id && key(x) === key(c)))
    }
    // Composite identifiers that use it.
    for (const e of d.entities.filter(x => x.composite && x.composite.partEntity === id))
      for (const [rk2, x] of Object.entries(objs[e.id] ?? {})) if (key(x[0]) === key(c)) removeObject(d, pops, facts, objs, e.id, rk2)
  }
}

// Removes the instances that break a mandatory role or implicit
// participation, with everything that uses them, until none do.
function repairPopulation(d, pops, facts, objs) {
  const remove = (typeId, rk) => removeObject(d, pops, facts, objs, typeId, rk)
  for (let round = 0; round < 50; round++) {
    let changed = false
    cascadeNested(d, facts)
    // External constraints: tuples out of the second sequence (or the
    // subset side), and objects out that play none of an or-constraint's roles.
    for (const x of d.ext ?? []) {
      const proj = (q, t) => key(q.map(s => t[s.i]))
      const projOf = (q) => new Set((facts[q[0].fid] ?? []).map(t => proj(q, t)))
      const keepOnly = (q, keep) => {
        const ts = facts[q[0].fid] ?? []
        facts[q[0].fid] = ts.filter(t => keep(proj(q, t)))
        if (facts[q[0].fid].length !== ts.length) changed = true
      }
      const [A, B] = x.seqs
      if (x.type === 'uniqueness') {
        // At most one instance of the target per combination of far values.
        const [a, b] = x.near
        const farA = new Map()
        for (const t of facts[a.fid] ?? []) { const k = key(t[a.i]); farA.set(k, [...(farA.get(k) ?? []), key(t[1 - a.i])]) }
        const seen = new Map()
        const ts = facts[b.fid] ?? []
        facts[b.fid] = ts.filter(t => {
          const e = key(t[b.i]), combos = (farA.get(e) ?? []).map(va => `${va}|${key(t[1 - b.i])}`)
          if (combos.some(c => seen.has(c) && seen.get(c) !== e)) return false
          combos.forEach(c => seen.set(c, e))
          return true
        })
        if (facts[b.fid].length !== ts.length) changed = true
        continue
      }
      if (x.type === 'exclusion' || x.type === 'exclusiveOr') { const inA = projOf(A); keepOnly(B, k => !inA.has(k)) }
      if (x.type === 'subset' || x.type === 'equality') { const inB = projOf(B); keepOnly(A, k => inB.has(k)) }
      if (x.type === 'equality') { const inA = projOf(A); keepOnly(B, k => inA.has(k)) }
      if (x.type === 'inclusiveOr' || x.type === 'exclusiveOr') {
        const played = new Set(x.seqs.flatMap(q => [...projOf(q)]))
        const o = objectifiedOf(d, x.player)
        if (o) {
          const ts = facts[o.id] ?? []
          facts[o.id] = ts.filter(t => played.has(key([t])))
          if (facts[o.id].length !== ts.length) changed = true
        } else for (const [rk, c] of Object.entries({ ...(objs[x.player] ?? {}) }))
          if (objs[x.player]?.[rk] !== undefined && !played.has(key([c]))) { remove(x.player, rk); changed = true }
      }
    }
    cascadeNested(d, facts)
    // Instances of objectified fact types that miss a mandatory role, or play
    // nothing while not independent: their tuples out.
    for (const o of d.facts.filter(f => f.objectified)) {
      facts[o.id] = (facts[o.id] ?? []).filter(t => {
        const plays = (g, i) => (facts[g.id] ?? []).some(x => key(x[i]) === key(t))
        const missed = d.facts.some(g => g.players.some((p, i) => p === o.id && g.mandatory[i] && !plays(g, i)))
        const none = !o.independent && !d.facts.some(g => g.players.some((p, i) => p === o.id && plays(g, i)))
        if (missed || none) { changed = true; return false }
        return true
      })
    }
    cascadeNested(d, facts)
    for (const e of d.entities) {
      for (const [rk, c] of Object.entries({ ...(objs[e.id] ?? {}) })) {
        if (objs[e.id]?.[rk] === undefined) continue
        const plays = (fid, i, cell) => (facts[fid] ?? []).some(t => key(t[i]) === key(cell))
        const mandatoryMissed = d.facts.some(f => f.players.some((p, i) => p === e.id && f.mandatory[i] && !plays(f.id, i, c)))
        // Implicit participation: some role besides identification, its own or a supertype's/subtype's.
        const hier = d.entities.filter(x => rootOf(d, x.id) === rootOf(d, e.id) && objs[x.id]?.[rk] !== undefined).map(x => x.id)
        const playsAny = d.facts.some(f => f.players.some((p, i) => hier.includes(p) && plays(f.id, i, objs[p][rk])))
          || d.entities.some(x => x.composite && hier.includes(x.composite.partEntity) && (facts[`${x.id}_p0`] ?? []).some(t => key(t[1]) === key(objs[x.composite.partEntity][rk])))
        const notIndep = !e.independent && !playsAny
        if (mandatoryMissed || notIndep) { remove(e.id, rk); changed = true }
      }
    }
    if (!changed) break
  }
  // Values left with nothing using them (a removed instance's reference value).
  for (const v of d.values) {
    const used = new Set()
    for (const [fid, ts] of Object.entries(facts)) playersOf(d, fid).forEach((p, i) => { if (p === v.id) for (const t of ts) used.add(key(t[i])) })
    for (const e of d.entities) for (const c of pops[e.id] ?? []) {
      if (e.refMode === v.id) used.add(key(c))
      if (e.composite?.partValue === v.id) used.add(key(c[1]))
    }
    if (pops[v.id]) pops[v.id] = pops[v.id].filter(c => used.has(key(c)))
  }
}

function playersOf(d, fid) {
  const f = d.facts.find(x => x.id === fid) ?? (d.dfacts ?? []).find(x => x.id === fid)
  if (f) return f.players
  for (const e of d.entities) {
    if (fid === `${e.id}_ref`) return [e.id, e.refMode]
    if (fid === `${e.id}_p0`) return [e.id, e.composite.partEntity]
    if (fid === `${e.id}_p1`) return [e.id, e.composite.partValue]
  }
  return []
}

// ── One case ────────────────────────────────────────────────────────────────

const store = () => useOrmStore.getState()
const brief = (issues, n = 3) => issues.slice(0, n).map(i => i.message ?? i.kind).join('; ') + (issues.length > n ? ` (+${issues.length - n})` : '')
const lossOf = (rt) => rt.compare.filter(c => c.lost || c.gained).map(c => `${c.name}: ${c.lost ? `lost ${c.lost}` : ''}${c.gained ? ` gained ${c.gained}` : ''} ${c.examples.slice(0, 2).join(', ')}`.trim())

// Generates T and M for a model; null when S is not legal (a generator gap).
function prepare(model, sur = { mode: 'never', overrides: {} }) {
  store().loadModel(clone(model), null)
  const sIssues = resultIssues(store(), S)
  if (sIssues.length) return { illegal: sIssues }
  store().generateRelationalFromOrm(S, { diagrams: false, assertions: true, surrogates: sur.mode, overrides: sur.overrides })
  const st = store()
  const m = st.mappings.at(-1)
  return { st, m, T: m.targetSchemaId }
}

// The facts of one schema's population that may be changed: not identifying
// (their tuples are not stored; an instance's cells are its identifier).
function mutable(st, schemaId) {
  const ident = new Set([...identifiedRoles(st)].map(k => k.split(':')[0]))
  return st.facts.filter(f => f.schemaId === schemaId && !ident.has(f.id) && !f.derivationRule && !f.derived)
}

// A mutation of a schema's population: a tuple removed, a cell changed to
// another instance of its role's player, or a tuple added.
function mutate(st, schemaId, r, only = null) {
  const facts = mutable(st, schemaId).filter(f => !only || only.has(f.id))
  if (!facts.length) return null
  const f = r.pick(facts)
  const tuples = [...(st.factPopulations[f.id] ?? [])]
  const cands = (i) => {
    const p = f.roles[i].objectTypeId
    const fromFacts = st.facts.filter(g => g.schemaId === schemaId).flatMap(g => (st.factPopulations[g.id] ?? []).flatMap(t => t.filter((_, j) => g.roles[j]?.objectTypeId === p)))
    return [...new Map([...(st.populations[p] ?? []), ...fromFacts].map(c => [key(c), c])).values()]
  }
  const op = tuples.length ? r.pick(['remove', 'change', 'add', 'fresh']) : 'add'
  let desc
  let newValue = null
  // An objectified fact type with an identifier of its own: its values stay
  // beside its tuples (a removed fact takes its value, an added one a new one).
  const ownNested = f.objectified && st.facts.some(h => h.schemaId === schemaId && (h.preferredUniqueness ?? []).length && h.roles.length === 2 && h.roles[0].objectTypeId === f.id)
  // (One that is a subtype: inheriting, its values are the supertype's,
  // beside its tuples in nestedEntityMappings; not inheriting, the link's
  // subtypeMappings rows are beside them.)
  const ups = f.objectified ? st.subtypes.filter(l => l.subId === f.id) : []
  const inh = ups.find(l => l.inheritsPreferredIdentifier !== false)
  const rows = new Map(ups.filter(l => l.inheritsPreferredIdentifier === false).map(l => [l.id, [...(st.subtypeMappings?.[l.id] ?? [])]]))
  let nem = ownNested || inh ? [...(st.nestedEntityMappings?.[f.id] ?? [])] : null
  let populations = st.populations
  // A supertype instance no other instance of f is (a new one if none).
  const freeOf = (sup, used) => {
    const have = new Set(used.map(c => key(c)))
    const c = (populations[sup] ?? []).find(x => !have.has(key(x)))
    if (c !== undefined) return c
    let v = `${sup}m`; for (let i = 2; (populations[sup] ?? []).some(x => key(x) === key(v)); i++) v = `${sup}m${i}`
    const ref = st.facts.find(h => h.schemaId === schemaId && (h.preferredUniqueness ?? []).length && h.roles.length === 2 && h.roles[0].objectTypeId === sup)
    populations = { ...populations, [sup]: [...(populations[sup] ?? []), v], ...(ref ? { [ref.roles[1].objectTypeId]: [...(populations[ref.roles[1].objectTypeId] ?? []), v] } : {}) }
    return v
  }
  if (op === 'remove') { const k = r.int(0, tuples.length - 1); desc = `removed ${key(tuples[k])} from ${f.id}`; tuples.splice(k, 1); nem?.splice(k, 1); for (const rs of rows.values()) rs.splice(k, 1) }
  else if (op === 'change') {
    const k = r.int(0, tuples.length - 1), i = r.int(0, f.roles.length - 1)
    const c = cands(i).filter(x => key(x) !== key(tuples[k][i]))
    if (!c.length) return null
    const t = [...tuples[k]]; t[i] = r.pick(c)
    if (tuples.some(x => key(x) === key(t))) return null   // a set: no duplicates
    desc = `changed ${key(tuples[k])} to ${key(t)} in ${f.id}`; tuples[k] = t
  } else if (op === 'fresh') {
    // A value no population holds at a value role (out of any range the
    // generator writes).
    const vis = f.roles.map((ro, i) => i).filter(i => st.objectTypes.find(o => o.id === f.roles[i].objectTypeId)?.kind === 'value')
    if (!vis.length) return null
    const k = r.int(0, tuples.length - 1), i = r.pick(vis)
    const vt = st.objectTypes.find(o => o.id === f.roles[i].objectTypeId)
    const dt = vt.datatypeAssignment?.datatypeId ?? ''
    if (/bool/.test(dt)) return null
    const v = /int|numeric|decimal|float|real|double|serial/.test(dt) ? r.pick(['0', '9']) : 'zz'
    const t = [...tuples[k]]; t[i] = v
    if (tuples.some(x => key(x) === key(t))) return null
    desc = `changed ${key(tuples[k])} to ${key(t)} in ${f.id} (a fresh value)`; tuples[k] = t
    newValue = { vtId: vt.id, v }
  } else {
    const t = f.roles.map((_, i) => { const c = cands(i); return c.length ? r.pick(c) : null })
    if (t.some(x => x == null) || tuples.some(x => key(x) === key(t))) return null
    desc = `added ${key(t)} to ${f.id}`; tuples.push(t)
    if (nem && inh) nem.push(freeOf(inh.superId, nem))
    else if (nem) { let v = `o${f.id}m`; for (let i = 2; nem.includes(v); i++) v = `o${f.id}m${i}`; nem.push(v) }
    for (const [lid, rs] of rows) { const c = freeOf(ups.find(l => l.id === lid).superId, rs.map(x => (x.length === 1 ? x[0] : x))); rs.push(Array.isArray(c) ? c : [c]) }
  }
  if (newValue) populations = { ...populations, [newValue.vtId]: [...(populations[newValue.vtId] ?? []), newValue.v] }
  const rowOf = new Map([...rows].map(([lid, rs]) => [lid, new Map(tuples.map((t, i) => [key(t), rs[i]]))]))
  const nestedEntityMappings = { ...(st.nestedEntityMappings ?? {}), ...(nem ? { [f.id]: nem } : {}) }
  populations = { ...populations }
  const factPopulations = cascadeState(st, schemaId, { ...st.factPopulations, [f.id]: tuples }, nestedEntityMappings, populations)
  // (The values of an objectified fact type's identifier: those it still has.)
  for (const g of st.facts) if (g.schemaId === schemaId && g.objectified && nestedEntityMappings[g.id]) {
    const ref = st.facts.find(h => h.schemaId === schemaId && (h.preferredUniqueness ?? []).length && h.roles.length === 2 && h.roles[0].objectTypeId === g.id)
    if (ref) { factPopulations[ref.id] = nestedEntityMappings[g.id].map(v => [v, v]); populations = { ...populations, [ref.roles[1].objectTypeId]: [...new Set([...(populations[ref.roles[1].objectTypeId] ?? []), ...nestedEntityMappings[g.id]])] } }
  }
  const subtypeMappings = { ...(st.subtypeMappings ?? {}) }
  for (const [lid, m] of rowOf) subtypeMappings[lid] = (factPopulations[f.id] ?? []).map(t => m.get(key(t)))
  return { state: withoutUnusedValues({ ...st, populations, factPopulations, nestedEntityMappings, subtypeMappings }, schemaId), desc, factId: f.id }
}

// cascadeNested on a state: a removed or changed tuple of an objectified fact
// type takes the tuples about its instance with it, as removing an instance
// does (a tuple about an instance that is not there is not a population).
function cascadeState(st, schemaId, facts, nem = null, pops = null) {
  const fs = st.facts.filter(g => g.schemaId === schemaId)
  const obj = new Set(fs.filter(g => g.objectified).map(g => g.id))
  // (Subtypes of one that inherit its identifier hold its cells: an
  // instance of f no longer there is no longer one of theirs.)
  const subOf = new Map()   // subtype → its objectified supertype
  for (let grew = true; grew;) {
    grew = false
    for (const l of st.subtypes) {
      if (l.schemaId !== schemaId || l.inheritsPreferredIdentifier === false || subOf.has(l.subId)) continue
      const o = obj.has(l.superId) ? l.superId : subOf.get(l.superId)
      if (o && !obj.has(l.subId)) { subOf.set(l.subId, l.superId); grew = true }
    }
  }
  if (pops) for (const p of subOf.keys()) obj.add(p)
  // (With an identifier of its own, an instance's cell is its value, beside
  // its tuple in nem, which is kept aligned.)
  const cellsOf = (o) => (subOf.has(o) && pops ? pops[o] ?? [] : nem?.[o] ?? facts[o] ?? [])
  for (let changed = true; changed;) {
    changed = false
    if (pops) for (const [p, sup] of subOf) {
      const before = (pops[p] ?? []).length
      pops[p] = (pops[p] ?? []).filter(c => cellsOf(sup).some(x => key(x) === key(c)))
      if (pops[p].length !== before) changed = true
    }
    for (const g of fs) {
      const before = (facts[g.id] ?? []).length
      if (!before || !g.roles.some(ro => obj.has(ro.objectTypeId))) continue
      const keep = facts[g.id].map(t => t.every((c, i) => !obj.has(g.roles[i].objectTypeId) || cellsOf(g.roles[i].objectTypeId).some(x => key(x) === key(c))))
      facts[g.id] = facts[g.id].filter((_, i) => keep[i])
      if (nem?.[g.id]) nem[g.id] = nem[g.id].filter((_, i) => keep[i])
      if (facts[g.id].length !== before) changed = true
    }
  }
  return facts
}

// The state with each value type of a schema holding only the values that a
// tuple or an instance's identifier uses, so that a removed tuple does not
// leave a value that plays nothing (an artefact of how mutations are made).
function withoutUnusedValues(st, schemaId) {
  const used = new Map()   // value type → Set of values
  const use = (vt, c) => { if (!used.has(vt)) used.set(vt, new Set()); (Array.isArray(c) ? c.flat(9) : [c]).forEach(x => used.get(vt).add(String(x))) }
  const ident = new Set(identifiedRoles(st))
  for (const f of st.facts) {
    if (f.schemaId !== schemaId) continue
    const idRole = f.roles.findIndex((_, i) => ident.has(`${f.id}:${i}`))
    if (idRole >= 0) {
      // An identifying fact: its values are the identified instances' cells.
      const ip = f.roles[idRole].objectTypeId
      f.roles.forEach((r, i) => { if (i !== idRole) for (const c of st.populations[ip] ?? st.nestedEntityMappings?.[ip] ?? []) use(r.objectTypeId, c) })
      continue
    }
    for (const t of st.factPopulations[f.id] ?? []) f.roles.forEach((r, i) => use(r.objectTypeId, t[i]))
  }
  const populations = { ...st.populations }
  for (const o of st.objectTypes) if (o.schemaId === schemaId && o.kind === 'value' && !o.isIndependent && populations[o.id])
    populations[o.id] = populations[o.id].filter(c => used.get(o.id)?.has(String(c)))
  return { ...st, populations }
}

// The failures of one model: [{ prop, text }].
function check(model, seed, sur) {
  const out = []
  const want = (p) => !ONLY || ONLY.includes(p)
  let prep
  try { prep = prepare(model, sur) } catch (err) { return [{ prop: 'crash', text: `Generate tables failed: ${err.stack?.split('\n').slice(0, 3).join(' | ')}` }] }
  if (prep.illegal) return [{ prop: 'gen', text: `generated population of S is not legal: ${brief(prep.illegal)}` }]
  const { st, m, T } = prep
  const fail = (prop, text) => out.push({ prop, text })
  try {
    // P6: the tables, constraints and rules are the spec's (Definition 3);
    // P7: the runs are F and G of the proof (Section 5), up to σ.
    const opts = { surrogates: sur?.mode ?? 'never', overrides: sur?.overrides ?? {} }
    let sp = null, code = null
    const why = (want('P6') || want('P7')) && spec.outOfScope(st, S)
    if (why) scopeStats.out[why] = (scopeStats.out[why] ?? 0) + 1
    if ((want('P6') || want('P7')) && !why) {
      try { sp = spec.specRmap(st, S, opts); if (sp.viewTypes.size) scopeStats.viewTypes++; if (st.subtypes.some(l => l.schemaId === S && sp.viewTypes.has(l.subId) && sp.viewTypes.has(l.superId))) scopeStats.viewSubs = (scopeStats.viewSubs ?? 0) + 1; if (st.subtypes.some(l => l.schemaId === S && sp.viewTypes.has(l.superId) && !sp.viewTypes.has(l.subId))) scopeStats.storedSubs = (scopeStats.storedSubs ?? 0) + 1; if (sp.ownNested.size) scopeStats.ownNested = (scopeStats.ownNested ?? 0) + 1; if (st.subtypes.some(l => l.schemaId === S && sp.nested.has(l.superId))) scopeStats.objSubs = (scopeStats.objSubs ?? 0) + 1; if (st.subtypes.some(l => l.schemaId === S && sp.nested.has(l.subId))) scopeStats.objAsSub = (scopeStats.objAsSub ?? 0) + 1; if (st.subtypes.some(l => l.schemaId === S && sp.nested.has(l.superId) && (sp.ownNested.has(l.superId) || st.subtypes.some(k => k.subId === l.superId)))) scopeStats.objSubsRest = (scopeStats.objSubsRest ?? 0) + 1; if (sp.placed.some(f => f.derivation === 'semiDerived')) scopeStats.semi++; if ([...sp.tables.values()].some(t => t.semi && t.id.startsWith('E:'))) scopeStats.semiTypes++; if (st.facts.some(f => f.schemaId === S && f.derivation && (f.roles.some(ro => ro.mandatory) || (f.uniqueness ?? []).length > 1))) scopeStats.overDerived++; if (st.facts.some(f => f.schemaId === S && f.derivation === 'semiDerived' && JSON.stringify(f.derivationRule ?? null).includes(JSON.stringify(f.id)))) { scopeStats.recs++; if (st.objectTypes.some(o => o.schemaId === T && (o.tableRules ?? []).some(tr => tr.mode === 'semiDerived' && JSON.stringify(tr.body).includes(JSON.stringify(o.id))))) scopeStats.recViews++ } if (st.facts.some(f => f.schemaId === S && JSON.stringify(f.derivationRule ?? null).includes('"t":"tc"'))) { scopeStats.tcs++; if (st.objectTypes.some(o => o.schemaId === T && JSON.stringify(o.tableRules ?? null).includes('"t":"tc"'))) scopeStats.tcViews++; if (st.facts.some(f => f.schemaId === S && compositeClosure(f.derivationRule, st))) { scopeStats.tcComp = (scopeStats.tcComp ?? 0) + 1; if (st.objectTypes.some(o => o.schemaId === T && JSON.stringify(o.tableRules ?? null).includes('"self":[['))) scopeStats.tcCompViews = (scopeStats.tcCompViews ?? 0) + 1; const nt = st.facts.filter(f => f.schemaId === S && compositeClosure(f.derivationRule, st, sp)); if (nt.length) { scopeStats.tcCompNoTable = (scopeStats.tcCompNoTable ?? 0) + 1; if (nt.some(f => !(sp.noView?.has?.(f.id))) && st.objectTypes.some(o => o.schemaId === T && JSON.stringify(o.tableRules ?? null).includes('"self":[['))) scopeStats.tcCompNoTableViews = (scopeStats.tcCompNoTableViews ?? 0) + 1 } } { const tf = st.facts.filter(f => f.schemaId === S && tupleClosure(f.derivationRule)); if (tf.length) { scopeStats.tcTuple = (scopeStats.tcTuple ?? 0) + 1; if (tf.some(f => !(sp.noView?.has?.(f.id))) && st.objectTypes.some(o => o.schemaId === T && JSON.stringify(o.tableRules ?? null).includes('"t":"tc"'))) scopeStats.tcTupleViews = (scopeStats.tcTupleViews ?? 0) + 1 } } for (const deep of [false, true]) { const fs = st.facts.filter(f => f.schemaId === S && starOverNoTable(f.derivationRule, sp) === (deep ? 'deep' : 'top')); if (!fs.length) continue; const k = deep ? 'tcStarDeep' : 'tcStar'; scopeStats[k] = (scopeStats[k] ?? 0) + 1; if (fs.some(f => !(sp.noView?.has?.(f.id)) && st.objectTypes.some(o => o.schemaId === T && JSON.stringify(o.tableRules ?? null).includes('"star":true')))) scopeStats[`${k}Views`] = (scopeStats[`${k}Views`] ?? 0) + 1 } if (st.facts.some(f => f.schemaId === S && negInStep(f.derivationRule))) { scopeStats.tcNegs = (scopeStats.tcNegs ?? 0) + 1; if (st.objectTypes.some(o => o.schemaId === T && negInStep(o.tableRules))) scopeStats.tcNegViews = (scopeStats.tcNegViews ?? 0) + 1 } } { const nk = st.facts.filter(f => f.schemaId === S).map(f => narrowed(st, f)).filter(Boolean); if (nk.length) scopeStats.narrow = (scopeStats.narrow ?? 0) + 1; if (nk.includes('own')) scopeStats.narrowOwn = (scopeStats.narrowOwn ?? 0) + 1; if (st.facts.some(f => f.schemaId === S && narrowed(st, f) === 'own' && (f.asView === false || f.roles.some(ro => ro.mandatory) || (f.uniqueness ?? []).length > 1))) scopeStats.narrowOwnCons = (scopeStats.narrowOwnCons ?? 0) + 1 } if (st.facts.some(f => f.schemaId === S && JSON.stringify(f.derivationRule ?? null).includes('"t":"agg"'))) { scopeStats.aggs++; if (st.objectTypes.some(o => o.schemaId === T && JSON.stringify(o.tableRules ?? null).includes('"k":"term"'))) scopeStats.aggViews++ } } catch (err) {
        if (!/not well-formed/.test(err.message)) throw err
        // A schema the generator made that is not well-formed (item own of
        // Definition 2): fine when Generate tables warns about it too.
        const warned = spec.codeRmap(st, S, T, m, opts).plan.log.some(l => l.level === 'warn' && /foreign key|common key|holds no/.test(l.text))
        if (!warned) fail('P6', `spec: ${err.message}, and Generate tables does not warn`)
        else if (VERBOSE) console.log(`seed ${seed}: not well-formed, skipped by P6/P7 (${err.message})`)
      }
      if (sp) code = spec.codeRmap(st, S, T, m, opts)
      if (sp && want('P6')) { const d = spec.compareRmap(sp, code); if (d.length) { fail('P6', `code ≠ spec: ${d.slice(0, 6).join('; ')}${d.length > 6 ? ` (+${d.length - 6})` : ''}`); sp = null } }
    }
    const p7 = sp && want('P7')
    const checkF = (s1, t1, what) => { s1 = withDerivedPopulations(s1); t1 = withDerivedPopulations(t1); const d = spec.rowsDiff(spec.F(sp, s1), spec.image(sp, code, t1, T)); if (d.length) fail('P7', `${what}: run there ≠ F: ${d.join('; ')}`) }
    const checkG = (t1, s1, what) => { s1 = withDerivedPopulations(s1); t1 = withDerivedPopulations(t1); const d = spec.setDiff('S', spec.G(sp, spec.image(sp, code, t1, T)), spec.canonS(sp, s1)); if (d.length) fail('P7', `${what}: run back ≠ G: ${d.join('; ')}`) }
    if (p7) { checkF(st, st, 'I'); checkG(st, st, 'J = image of I') }
    if (want('P1')) { const iss = resultIssues(st, T); if (iss.length) fail('P1', `image breaks Σ_T: ${brief(iss)}`) }
    if (want('P2')) { const rt = roundTrip(st, m, 'forward'); const l = lossOf(rt); if (l.length) fail('P2', `S → T → S differs: ${l.join('; ')}`) }
    // P8: each carried constraint χ′ of T holds exactly when the constraint
    // χ of S it carries does, on pairs related by the mapping: I and run(I),
    // I′ and run(I′), back(J′) and J′, for populations that break no
    // constraint other than carried ones (and their sources).
    const carried = want('P8') ? st.constraints.filter(c => c.schemaId === T && c.carriedFrom?.key) : []
    if (st.objectTypes.some(o => o.schemaId === S && o.asView === false) || st.facts.some(f => f.schemaId === S && f.asView === false)) {
      p8Stats.noViews++
      p8Stats.unfolded += st.constraints.filter(c => c.schemaId === T && c.carriedFrom?.unfolded).length
      const u = st.schemas.find(x => x.id === T)?.uncarried ?? []
      p8Stats.uncarried += u.length
      if (VERBOSE) for (const x of u) console.log(`seed ${seed}: not carried: ${x.text}: ${x.reason}`)
    }
    const p8 = carried.length > 0
    const truthOf = p8 && carriedTruth(st, S, T, carried)
    const checkCarried = (sState, tState, what) => {
      const a = truthOf(sState, tState)
      if (!a) return
      for (const x of a) fail('P8', `${what}: ${x}`)
    }
    if (p8) {
      checkCarried(st, st, 'I')
      // Mutations of the fact types the carried constraints and their
      // sources name, one or two at a time, so that some break them.
      const named = (x, out = new Set()) => { if (x && typeof x === 'object') { if (typeof x.factId === 'string') out.add(x.factId); for (const v of Object.values(x)) named(v, out) } return out }
      const sFacts = new Set(), tFacts = new Set()
      for (const e of entriesOf(st, S)) if (carried.some(c => c.carriedFrom.key === e.key)) named(e.formula, sFacts)
      for (const e of entriesOf(st, T)) if (carried.some(c => c.id === e.elementId)) named(e.formula, tFacts)
      const r8 = rng(seed * 104729 + 3)
      for (let k = 0; k < 3 * MUTATIONS; k++) {
        let mu = mutate(st, S, r8, sFacts)
        if (mu && r8.chance(0.4)) mu = mutate(mu.state, S, r8, sFacts) ?? mu
        if (mu) {
          const t1 = { ...mu.state, ...withRunApplied(mu.state, runMapping(mu.state, m, 'forward')) }
          checkCarried(mu.state, { ...t1, ...numberInvented(t1, T) }, `I′ (${mu.desc})`)
        }
        let mt = mutate(st, T, r8, tFacts)
        if (mt && r8.chance(0.4)) mt = mutate(mt.state, T, r8, tFacts) ?? mt
        if (mt) checkCarried({ ...mt.state, ...withRunApplied(mt.state, runMapping(mt.state, m, 'backward')) }, mt.state, `J′ (${mt.desc})`)
      }
    }
    const r = rng(seed * 7919 + 13)
    for (let k = 0; k < MUTATIONS; k++) {
      // Mutations of the image (P3, Pd).
      if (want('P3') || want('Pd') || p7) {
        const mu = mutate(st, T, r)
        if (mu) {
          const legalT = !resultIssues(mu.state, T).length
          const back = runMapping(mu.state, m, 'backward')
          const s2 = { ...mu.state, ...withRunApplied(mu.state, back) }
          const sIss = resultIssues(s2, S)
          const rt = roundTrip(mu.state, m, 'backward')
          const l = lossOf(rt)
          if (legalT && want('P3')) {
            if (sIss.length) fail('P3', `legal J′ (${mu.desc}) comes back to an illegal I′: ${brief(sIss)}`)
            else if (l.length) fail('P3', `legal J′ (${mu.desc}) does not come back: ${l.join('; ')}`)
          }
          // (A derived element stored without its view, TC* over a type
          // without a table, keeps no constraint for its rule in T: J′ may
          // hold rows the rule does not give, outside Theorem thm:derived.)
          if (legalT && p7 && !sp.noView?.size) checkG(mu.state, s2, `J′ (${mu.desc})`)
          if (p8) checkCarried(s2, mu.state, `J′ (${mu.desc})`)
          if (!legalT && want('Pd') && !sIss.length && !l.length)
            fail('Pd', `illegal J′ (${mu.desc}: ${brief(resultIssues(mu.state, T), 1)}) comes back unchanged through a legal I′`)
        }
      }
      // Mutations of S (Pb, and P1/P2 on legal ones).
      if (want('Pb') || want('P1') || want('P2') || p7) {
        const mu = mutate(st, S, r)
        if (mu) {
          const sIss = resultIssues(mu.state, S)
          const there = runMapping(mu.state, m, 'forward')
          const t1 = { ...mu.state, ...withRunApplied(mu.state, there) }
          const t2 = { ...t1, ...numberInvented(t1, T) }   // (invented surrogates numbered, as a database would)
          const tIss = resultIssues(t2, T)
          // Only when I′ is all there in J′: a run there that drops part of I′
          // (an instance no rule reads on its own) relates it to a smaller I.
          const whole = sIss.length && !tIss.length && !lossOf(roundTrip(mu.state, m, 'forward')).length
          if (whole && want('Pb')) fail('Pb', `illegal I′ (${mu.desc}: ${brief(sIss, 1)}) runs to a legal J′`)
          if (!sIss.length && tIss.length && want('P1')) fail('P1', `legal I′ (${mu.desc}) runs to an illegal J′: ${brief(tIss)}`)
          if (!sIss.length && p7) checkF(mu.state, t2, `I′ (${mu.desc})`)
          if (p8) checkCarried(mu.state, t2, `I′ (${mu.desc})`)
          if (!sIss.length && want('P2')) { const l = lossOf(roundTrip(mu.state, m, 'forward')); if (l.length) fail('P2', `legal I′ (${mu.desc}) does not come back: ${l.join('; ')}`) }
        }
      }
    }
    if (EQUIV && want('P4')) {
      const eq = equivalence(st, m)
      if (eq.verdict === 'not') {
        const why = ['source', 'target'].flatMap(X => [...eq.info[X].lost.map(x => `${x.name}: ${x.reason}`), ...eq.info[X].unmapped.map(x => `${x.name} unmapped`), ...eq.constraints[X].lost.map(x => `${x.label ?? x.key} lost`)])
        fail('P4', `equivalence says not: ${why.slice(0, 4).join('; ')}`)
      }
    }
    if (PG && want('P5')) out.push(...pgCheck(st, T, rng(seed * 31 + 7)))
  } catch (err) {
    fail('crash', err.stack?.split('\n').slice(0, 4).join(' | '))
  }
  return out
}

// ── P8: carried constraints ─────────────────────────────────────────────────
// The entries of a schema (the Constraints tab's formulas) that can be
// evaluated, and a function giving, for a pair (state of S, state of T), the
// carried constraints whose truth differs from their sources' (null when the
// pair breaks a constraint that is not carried, so that P8 says nothing).
function evaluable(state, schemaId) {
  const out = []
  for (const e of entriesOf(state, schemaId)) {
    if (e.possible || !e.formula || e.formula.t === 'obligatory') continue
    try { out.push({ ...e, rule: formulaToRule(e.formula) }) } catch { /* not evaluable */ }
  }
  return out
}
const p8Stats = { pairs: 0, skipped: 0, compared: 0, broken: 0, noViews: 0, unfolded: 0, uncarried: 0 }
const scopeStats = { viewTypes: 0, semi: 0, semiTypes: 0, overDerived: 0, aggs: 0, aggViews: 0, tcs: 0, tcViews: 0, recs: 0, recViews: 0, out: {} }
function carriedTruth(st, S, T, carried) {
  const sEntries = evaluable(st, S), tEntries = evaluable(st, T)
  const keys = new Set(carried.map(c => c.carriedFrom.key))
  const carriedIds = new Set(carried.map(c => c.id))
  const truth = (state, entries) => {
    const ev = makePopulationEvaluator(state)
    const out = new Map()
    for (const e of entries) {
      let r
      try { r = ev.closedFormula(e.rule) } catch { continue }
      if (r.error) continue
      out.set(e.key, { holds: !!r.holds, e })
    }
    return out
  }
  return (sState, tState) => {
    const ts = truth(sState, sEntries), tt = truth(tState, tEntries)
    p8Stats.pairs++
    if ([...ts.values()].some(x => !x.holds && !keys.has(x.e.key)) || [...tt.values()].some(x => !x.holds && !carriedIds.has(x.e.elementId))) { p8Stats.skipped++; return null }
    // A fact about an instance its derived player does not derive (a
    // mutation of the facts a derived type's rule reads) is no population
    // of the schema either, though no constraint's formula says so.
    const dangling = (state, id) => resultIssues(state, id).some(i => i.kind === 'danglingReference')
    if (dangling(sState, S) || dangling(tState, T)) { p8Stats.skipped++; return null }
    const out = []
    for (const c of carried) {
      const src = ts.get(c.carriedFrom.key)
      const mine = [...tt.values()].filter(x => x.e.elementId === c.id)
      if (!src || !mine.length) continue
      const holds = mine.every(x => x.holds)
      p8Stats.compared++
      if (!src.holds) p8Stats.broken++
      if (holds !== src.holds) out.push(`${c.carriedFrom.text} ${src.holds ? 'holds' : 'is broken'} in S, its translation ${c.name || c.constraintType} ${holds ? 'holds' : 'is broken'} in T`)
    }
    return out
  }
}

// ── P5: PostgreSQL ──────────────────────────────────────────────────────────

let pg = null
function pgStart() {
  if (pg) return pg
  const bin = ['/usr/lib/postgresql/16/bin', '/opt/homebrew/opt/postgresql@16/bin', '/usr/local/opt/postgresql@16/bin'].find(b => fs.existsSync(path.join(b, 'initdb')))
  if (!bin) throw new Error('--pg: initdb not found (PostgreSQL 16)')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmap-pg-'))
  const port = String(55432 + Math.floor(Math.random() * 1000))
  const asUser = process.getuid?.() === 0 ? ['runuser', '-u', 'postgres', '--'] : []
  if (asUser.length) execFileSync('chown', ['postgres', dir])
  const run = (cmd, a) => execFileSync(asUser[0] ?? path.join(bin, cmd), asUser.length ? [...asUser.slice(1), path.join(bin, cmd), ...a] : a, { stdio: 'pipe' })
  run('initdb', ['-D', dir, '-A', 'trust', '-U', 'postgres'])
  run('pg_ctl', ['-D', dir, '-o', `-p ${port} -k ${dir}`, '-l', path.join(dir, 'log'), '-w', 'start'])
  pg = { bin, dir, port, run, n: 0 }
  process.on('exit', () => { try { run('pg_ctl', ['-D', dir, '-m', 'immediate', 'stop']) } catch { /* gone */ } try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* gone */ } })
  return pg
}
function psql(db, sql) {
  const p = pgStart()
  const res = spawnSync(path.join(p.bin, 'psql'), ['-h', p.dir, '-p', p.port, '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-X'], { input: sql, encoding: 'utf8' })
  return { ok: res.status === 0, err: (res.stderr || '').trim().split('\n')[0] }
}
// The rows PostgreSQL's views give are those FreeFBM derives (records.js),
// as sets of rows of normalised values (numbers by value, booleans t/f).
function viewRowsCheck(st, T, db) {
  const out = []
  const model = relationalModel(st, T)
  const views = tableViews(st, model, () => 'text')
  // (with PostgreSQL's types, so PostgreSQL can read the text)
  const tsqlViews = withDialect('sqlserver', () => tableViews(st, model, pgTypeSql))
  const norm = (v) => {
    if (v == null || v === '') return ''
    const s = String(v)
    if (s === 'true' || s === 't') return 't'
    if (s === 'false' || s === 'f') return 'f'
    return NUMERIC.test(s) ? String(Number(s)) : s
  }
  for (const [id, v] of views) {
    if (!v.view) continue
    const t = model.tables.find(x => x.id === id)
    const shape = tableShape(st, T, id)
    if (!shape) continue
    const cols = shape.columns.map(c => c.name)
    const want = new Set(tableRecords(st, shape).map(rec => JSON.stringify(shape.columns.map(c => norm(rec.values[c.factId])))))
    const res = psqlQuery(db, `SELECT ${cols.map(c => `"${c}"`).join(', ')} FROM "${t.name}";`)
    if (!res.ok) { out.push({ prop: 'P5', text: `the view ${t.name} can't be read: ${res.err}` }); continue }
    const got = new Set(res.rows.map(r => JSON.stringify(r.map(norm))))
    const missing = [...want].filter(x => !got.has(x)), extra = [...got].filter(x => !want.has(x))
    if (missing.length || extra.length) out.push({ prop: 'P5', text: `the view ${t.name} gives other rows than FreeFBM derives (${cols.join(', ')}): ${missing.length ? `missing ${missing.slice(0, 2).join(' ')}` : ''}${extra.length ? ` extra ${extra.slice(0, 2).join(' ')}` : ''}` })
    // SQL Server's view of a transitive closure or of a rule that reads its
    // own rows (a recursive WITH at its top
    // that keeps the path it took), read by PostgreSQL: the same rows.
    const ms = tsqlViews.get(id)
    if (!ms?.view || !/^CREATE VIEW \S+ AS\n\s*WITH /m.test(ms.view) || /OUTER APPLY|TOP 1/.test(ms.view)) continue
    if (/_rec\]?\(/.test(ms.view)) pgStats.rec++; else pgStats.tsql++
    const body = ms.view.replace(/^--.*\n/, '').replace(/^CREATE VIEW \S+ AS\n/, '').replace(/;\s*$/, '')
      .replace(/NVARCHAR\(MAX\)/g, 'text').replace(/^(\s*)WITH /, '$1WITH RECURSIVE ').replace(/CAST\(1 AS BIT\)/g, 'TRUE').replace(/CAST\(0 AS BIT\)/g, 'FALSE')
      .replace(/\[([^\]]+)\]/g, '"$1"').replace(/CROSS APPLY \(/g, 'CROSS JOIN LATERAL (')
    const r2 = psqlQuery(db, `CREATE OR REPLACE FUNCTION charindex(a text, b text) RETURNS int AS $$ SELECT strpos(b, a) $$ LANGUAGE sql;\nSELECT ${cols.map(c => `"${c}"`).join(', ')} FROM (${body}) v;`)
    if (!r2.ok) { out.push({ prop: 'P5', text: `SQL Server's view ${t.name} can't be read (in PostgreSQL): ${r2.err}` }); continue }
    const got2 = new Set(r2.rows.map(r => JSON.stringify(r.map(norm))))
    const missing2 = [...want].filter(x => !got2.has(x)), extra2 = [...got2].filter(x => !want.has(x))
    if (missing2.length || extra2.length) out.push({ prop: 'P5', text: `SQL Server's view ${t.name} gives other rows than FreeFBM derives (${cols.join(', ')}): ${missing2.length ? `missing ${missing2.slice(0, 2).join(' ')}` : ''}${extra2.length ? ` extra ${extra2.slice(0, 2).join(' ')}` : ''}` })
  }
  return out
}
const pgStats = { tsql: 0, rec: 0 }
const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)$/
function psqlQuery(db, sql) {
  const p = pgStart()
  const res = spawnSync(path.join(p.bin, 'psql'), ['-h', p.dir, '-p', p.port, '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-X', '-A', '-t', '-F', '\t', '-P', 'null=\u0001'], { input: sql, encoding: 'utf8' })
  if (res.status !== 0) return { ok: false, err: (res.stderr || '').trim().split('\n')[0] }
  return { ok: true, rows: res.stdout.split('\n').filter(l => l.length).map(l => l.split('\t').map(x => (x === '\u0001' ? null : x))) }
}

function pgCheck(st, T, r) {
  const ddl = exportPostgresDdl(st, T)
  const sql = typeof ddl === 'string' ? ddl : ddl.sql
  // (Each database is dropped once checked, so long runs keep the disk.)
  const made_ = []
  const drop = () => { for (const x of made_) psql('postgres', `DROP DATABASE IF EXISTS ${x};`) }
  const fresh = () => { const db = `t${++pgStart().n}`; psql('postgres', `CREATE DATABASE ${db};`); made_.push(db); return db }
  try { return pgChecks(st, T, r, sql, fresh) } finally { drop() }
}

function pgChecks(st, T, r, sql, fresh) {
  const out = []
  const db = fresh()
  const made = psql(db, sql)
  if (!made.ok) return [{ prop: 'P5', text: `DDL refused: ${made.err}` }]
  const rows = populationSql(st, T, { format: 'insert' })
  const ins = psql(db, typeof rows === 'string' ? rows : rows.sql)
  if (!ins.ok) out.push({ prop: 'P5', text: `the image's rows are refused: ${ins.err}` })
  else out.push(...viewRowsCheck(st, T, db))
  for (let k = 0; k < MUTATIONS; k++) {
    const mu = mutate(st, T, r)
    if (!mu) continue
    // A semi-derived view adds its rule's rows itself (base UNION rule, or
    // COALESCE for a column), so stored rows that lack them are no breach in
    // SQL, unless a stored value of a functional column contradicts it.
    const k = (x) => JSON.stringify(x)
    const contradicts = (i) => {
      const f = mu.state.facts.find(x => x.id === i.factId)
      const stored = mu.state.factPopulations?.[i.factId] ?? []
      return (f?.uniqueness ?? []).some(u => u.roles.length === 1 && stored.some(t => k(t[u.roles[0]]) === k(i.tuple?.[u.roles[0]]) && k(t) !== k(i.tuple)))
    }
    // A computed column whose term has no value (Min of nothing) is NULL in
    // the view, which SQL cannot refuse either.
    const iss = resultIssues(mu.state, T).filter(i => i.kind !== 'derivedFactUndefined' && (i.kind !== 'semiDerivedMissing' || contradicts(i)))
    // A row with two values in one column cannot be written as SQL rows.
    if (!iss.length || iss.some(i => i.kind === 'uniquenessViolation' && i.factId === mu.factId && String(i.roleIndices) === '0')) continue
    const db2 = fresh()
    psql(db2, sql)
    const rows2 = populationSql(mu.state, T, { format: 'insert' })
    const res = psql(db2, typeof rows2 === 'string' ? rows2 : rows2.sql)
    if (res.ok) out.push({ prop: 'P5', text: `PostgreSQL accepts an illegal J′ (${mu.desc}: ${brief(iss, 1)})` })
  }
  return out
}

// ── Shrinking ───────────────────────────────────────────────────────────────

function shrink(d, pop, seed, prop) {
  const fails = (dd, pp) => { try { return check(toModel(dd, pp), seed, dd.sur).some(f => f.prop === prop) } catch { return false } }
  let cur = { d: clone(d), pop: clone(pop) }
  for (let changed = true, rounds = 0; changed && rounds < 20; rounds++) {
    changed = false
    const tries = []
    ;(cur.d.derived ?? []).forEach((g0, i) => (cur.d.derived ?? []).some(g => g.src.includes(g0.id)) || tries.push(() => { const x = clone(cur); x.d.derived.splice(i, 1); return x }))
    ;(cur.d.vsubs ?? []).forEach((V, i) => (cur.d.ssubs ?? []).some(W => W.super === V.id) || tries.push(() => { const x = clone(cur); x.d.vsubs.splice(i, 1); x.d.dfacts = x.d.dfacts.filter(g => !g.players.includes(V.id)); for (const g of cur.d.dfacts) if (g.players.includes(V.id)) delete x.pop.factPopulations[g.id]; return x }))
    if (cur.d.osup) tries.push(() => { const x = clone(cur); const Q = x.d.osup; x.d.osup = null; x.d.values = x.d.values.filter(v => v.id !== Q.vt); return x })
    ;(cur.d.osubs ?? []).forEach((P, i) => tries.push(() => { const x = clone(cur); x.d.osubs.splice(i, 1); delete x.pop.populations[P.id]; x.d.dfacts = x.d.dfacts.filter(g => !g.players.includes(P.id)); for (const g of cur.d.dfacts) if (g.players.includes(P.id)) delete x.pop.factPopulations[g.id]; return x }))
    ;(cur.d.ssubs ?? []).forEach((W, i) => tries.push(() => { const x = clone(cur); x.d.ssubs.splice(i, 1); delete x.pop.populations[W.id]; x.d.dfacts = x.d.dfacts.filter(g => !g.players.includes(W.id)); for (const g of cur.d.dfacts) if (g.players.includes(W.id)) delete x.pop.factPopulations[g.id]; return x }))
    ;(cur.d.dfacts ?? []).forEach((g0, i) => [...(cur.d.vsubs ?? []), ...(cur.d.ssubs ?? [])].some(V => V.src === g0.id || g0.players.includes(V.id)) || tries.push(() => { const x = clone(cur); x.d.dfacts.splice(i, 1); delete x.pop.factPopulations[g0.id]; return x }))
    ;(cur.d.rviews ?? []).forEach((R, i) => ((cur.d.dfacts ?? []).some(g => g.players.includes(R.id)) || [...(cur.d.vsubs ?? []), ...(cur.d.ssubs ?? [])].some(V => V.super === R.id)) || tries.push(() => { const x = clone(cur); x.d.rviews.splice(i, 1); return x }))
    ;(cur.d.dunaries ?? []).forEach((u, i) => tries.push(() => { const x = clone(cur); x.d.dunaries.splice(i, 1); return x }))
    ;(cur.d.daggs ?? []).forEach((g, i) => tries.push(() => { const x = clone(cur); x.d.daggs.splice(i, 1); return x }))
    ;(cur.d.dtcs ?? []).forEach((g, i) => tries.push(() => { const x = clone(cur); x.d.dtcs.splice(i, 1); return x }))
    ;(cur.d.dsubs ?? []).forEach((D, i) => ((cur.d.dfacts ?? []).some(g => g.players.includes(D.id)) || [...(cur.d.vsubs ?? []), ...(cur.d.ssubs ?? [])].some(V => V.super === D.id)) || tries.push(() => { const x = clone(cur); x.d.dsubs.splice(i, 1); return x }))
    cur.d.facts.forEach((f0, i) => cur.d.facts.some(g => g.players.includes(f0.id)) || (cur.d.osubs ?? []).some(P => P.super === f0.id) || cur.d.osup?.fact === f0.id || (cur.d.derived ?? []).some(g => g.src.includes(f0.id)) || (cur.d.dsubs ?? []).some(D => D.src === f0.id) || (cur.d.dunaries ?? []).some(u => u.src === f0.id) || (cur.d.rviews ?? []).some(R => R.src === f0.id) || (cur.d.daggs ?? []).some(g => g.src.includes(f0.id)) || (cur.d.dtcs ?? []).some(g => g.src.includes(f0.id)) || tries.push(() => { const x = clone(cur); const f = x.d.facts.splice(i, 1)[0]; delete x.pop.factPopulations[f.id]; x.d.ext = (x.d.ext ?? []).filter(c => ![...c.seqs.flat(), ...(c.near ?? [])].some(s => s.fid === f.id)); return x }))
    ;(cur.d.ext ?? []).forEach((_, i) => tries.push(() => { const x = clone(cur); x.d.ext.splice(i, 1); return x }))
    cur.d.entities.forEach((e, i) => {
      if (cur.d.entities.some(o => o.supers.includes(e.id) || o.composite?.partEntity === e.id) || [...cur.d.facts, ...(cur.d.derived ?? []), ...(cur.d.dfacts ?? []), ...(cur.d.daggs ?? []), ...(cur.d.dtcs ?? [])].some(f => f.players.includes(e.id)) || (cur.d.dunaries ?? []).some(u => u.E === e.id) || (cur.d.dsubs ?? []).some(D => D.super === e.id)) return
      tries.push(() => { const x = clone(cur); x.d.entities.splice(i, 1); delete x.pop.populations[e.id]; delete x.pop.objs[e.id]; for (const k of Object.keys(x.pop.factPopulations)) if (k.startsWith(`${e.id}_`)) delete x.pop.factPopulations[k]; return x })
    })
    for (const [fid, ts] of Object.entries(cur.pop.factPopulations)) ts.forEach((_, i) => {
      if (/_ref$|_p[01]$/.test(fid)) return
      tries.push(() => { const x = clone(cur); x.pop.factPopulations[fid].splice(i, 1); return x })
    })
    for (const e of cur.d.entities.filter(o => !o.supers.length)) for (const rk of Object.keys(cur.pop.objs[e.id] ?? {})) tries.push(() => {
      // An object out of its hierarchy, with the tuples using any of its cells.
      const x = clone(cur)
      const cells = []
      for (const o of x.d.entities.filter(o => rootOf(x.d, o.id) === e.id)) {
        const c = x.pop.objs[o.id]?.[rk]
        if (c === undefined) continue
        cells.push(key(c)); delete x.pop.objs[o.id][rk]
      }
      for (const [fid, ts] of Object.entries(x.pop.factPopulations)) x.pop.factPopulations[fid] = ts.filter(t => !t.some(y => cells.includes(key(y)) || (Array.isArray(y) && cells.includes(key(y[0])))))
      return x
    })
    for (const t of tries) {
      const x = t()
      if (fails(x.d, x.pop)) { cur = x; changed = true; break }
    }
  }
  return cur
}

// ── Main ────────────────────────────────────────────────────────────────────

fs.mkdirSync(OUT, { recursive: true })
const counts = {}, firsts = new Map()
const t0 = Date.now()
let gaps = 0
for (let run = 0; run < RUNS; run++) {
  const seed = SEED + run
  const r = rng(seed)
  const d = genSchema(r)
  if (DERIVED) genTableless(d, rng(seed * 9091 + 19), rng(seed * 9137 + 29))
  const pop = genPopulation(d, r)
  // Surrogates (decision Q4): never, for composite identifiers, or always,
  // with an override for a type now and then. (Drawn after the schema and
  // its population, so that a seed gives the same schema as before.)
  d.sur = { mode: SURROGATES ?? r.pick(['never', 'never', 'composite', 'always']), overrides: {} }
  for (const e of d.entities) if (!e.supers.length && r.chance(0.15)) d.sur.overrides[e.id] = r.chance(0.5)
  d.derived = DERIVED ? genDerived(d, rng(seed * 6007 + 11)) : []
  Object.assign(d, DERIVED ? genDerivedTypes(d, pop, rng(seed * 7001 + 5)) : { dsubs: [], dfacts: [] })
  if (DERIVED) genSemi(d, pop, rng(seed * 8009 + 3))
  if (DERIVED) genDerivedConstraints(d, pop, rng(seed * 6007 + 5))
  d.dunaries = DERIVED ? genDerivedUnaries(d, rng(seed * 9013 + 7)) : []
  if (DERIVED) genViewMandatory(d, pop, rng(seed * 9029 + 1))
  d.rviews = DERIVED ? genRootViews(d, pop, rng(seed * 9041 + 3)) : []
  d.vsubs = DERIVED ? genViewSubs(d, pop, rng(seed * 9043 + 5)) : []
  d.ssubs = DERIVED ? genStoredSubs(d, pop, rng(seed * 9049 + 7)) : []
  d.osubs = genObjSubs(d, pop, rng(seed * 9053 + 3))
  d.osup = genObjSup(d, pop, rng(seed * 9059 + 5))
  d.daggs = DERIVED ? genAggregates(d, rng(seed * 9059 + 7)) : []
  d.dtcs = DERIVED ? genClosures(d, rng(seed * 9067 + 11)) : []
  if (DERIVED) genSemiRec(d, pop, rng(seed * 9071 + 13))
  d.noView = DERIVED ? genNoViews(d, rng(seed * 9103 + 17)) : []
  // --save: every generated schema S with its population, as seed<n>.ffbm.
  if (SAVE) fs.writeFileSync(path.join(OUT, `seed${seed}.ffbm`), JSON.stringify(toModel(d, pop), null, 1))
  const t1 = Date.now()
  const fails = check(toModel(d, pop), seed, d.sur)
  if (VERBOSE && Date.now() - t1 > 20000) console.log(`seed ${seed} took ${((Date.now() - t1) / 1000).toFixed(0)} s`)
  if (fails.some(f => f.prop === 'gen')) { gaps++; if (VERBOSE) console.log(`seed ${seed}: ${fails[0].text}`); continue }
  for (const f of fails) {
    counts[f.prop] = (counts[f.prop] ?? 0) + 1
    if (VERBOSE) console.log(`seed ${seed} ${f.prop} [surrogates ${d.sur.mode}${Object.keys(d.sur.overrides).length ? ' +' + JSON.stringify(d.sur.overrides) : ''}]: ${f.text}`)
    if (!firsts.has(f.prop)) firsts.set(f.prop, { seed, d, pop, text: f.text })
  }
}
console.log(`\n${RUNS} schemas (seeds ${SEED}–${SEED + RUNS - 1}), ${MUTATIONS} mutations each side, ${((Date.now() - t0) / 1000).toFixed(1)} s${gaps ? `; ${gaps} left out (generated population not legal)` : ''}`)
if (scopeStats.viewTypes || Object.keys(scopeStats.out).length) console.log(`P6/P7 (shrinking included): ${scopeStats.viewTypes} checks with view types (${scopeStats.viewSubs ?? 0} with view types of view types, ${scopeStats.storedSubs ?? 0} with stored subtypes of view types), ${scopeStats.semi} with semi-derived fact types, ${scopeStats.semiTypes} with semi-derived subtypes, ${scopeStats.overDerived} with a mandatory role or two uniqueness constraints on a derived fact type, ${scopeStats.aggs} with aggregates (${scopeStats.aggViews} as computed columns), ${scopeStats.tcs} with closures (${scopeStats.tcViews} as recursive views; ${scopeStats.tcNegs ?? 0} with a negation in a step, ${scopeStats.tcNegViews ?? 0} as views; ${scopeStats.tcComp ?? 0} over composite identifiers, ${scopeStats.tcCompViews ?? 0} as views, ${scopeStats.tcCompNoTable ?? 0} of those over a type without a table, ${scopeStats.tcCompNoTableViews ?? 0} as views; ${scopeStats.tcTuple ?? 0} over pairs, ${scopeStats.tcTupleViews ?? 0} as views; ${scopeStats.tcStar ?? 0} TC* over a type without a table, ${scopeStats.tcStarViews ?? 0} as views, and ${scopeStats.tcStarDeep ?? 0} in a negation or an aggregate, ${scopeStats.tcStarDeepViews ?? 0} as views), ${scopeStats.recs} with self-reading semi-derived rules (${scopeStats.recViews} as recursive views), ${scopeStats.ownNested ?? 0} with objectified fact types with an identifier of their own, ${scopeStats.objSubs ?? 0} with subtypes of objectified fact types (${scopeStats.objSubsRest ?? 0} of ones with an identifier of their own or that are subtypes), ${scopeStats.objAsSub ?? 0} with objectified fact types as subtypes, ${scopeStats.narrow ?? 0} with derived fact types about a subtype read at its supertype's role (${scopeStats.narrowOwn ?? 0} of one with an identifier of its own, ${scopeStats.narrowOwnCons ?? 0} of those with constraints or without a view); out of scope: ${Object.entries(scopeStats.out).map(([k, n]) => `${n} (${k})`).join(', ') || 'none'}`)
if (p8Stats.pairs) console.log(`P8: ${p8Stats.pairs} pairs, ${p8Stats.skipped} left out (breaking a constraint that is not carried), ${p8Stats.compared} carried constraints compared, ${p8Stats.broken} of them broken in S${p8Stats.noViews ? `; ${p8Stats.noViews} schemas with derived elements without a view: ${p8Stats.unfolded} constraints carried unfolded, ${p8Stats.uncarried} not` : ''}`)
if (pgStats.tsql) console.log(`P5: ${pgStats.tsql} SQL Server closure views run (rewritten for PostgreSQL)`)
if (pgStats.rec) console.log(`P5: ${pgStats.rec} SQL Server views of rules that read their own rows run (rewritten for PostgreSQL)`)
if (!firsts.size) console.log('No failures.')
for (const [prop, f] of firsts) {
  const small = prop === 'crash' || !SHRINK ? { d: f.d, pop: f.pop } : shrink(f.d, f.pop, f.seed, prop)
  const after = check(toModel(small.d, small.pop), f.seed, small.d.sur).find(x => x.prop === prop)
  const file = path.join(OUT, `${prop}-seed${f.seed}.ffbm`)
  // With T and the mapping that Generate tables gave (the store holds them after check).
  let content
  try { content = store().serialize() } catch { content = JSON.stringify(toModel(small.d, small.pop), null, 1) }
  fs.writeFileSync(file, content)
  console.log(`\n${prop}: ${counts[prop]} failing case${counts[prop] === 1 ? '' : 's'}; first at seed ${f.seed}, shrunk to ${small.d.entities.length} entity types and ${small.d.facts.length} fact types → ${file}`)
  console.log(`  ${(after ?? f).text}`)
}
await server.close()
process.exit(firsts.size ? 1 : 0)
