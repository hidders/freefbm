// OWL 2 and SHACL export of an ORM2 schema (docs/logic/owl-export.tex).
//
// exportOwl(state, { schemaId, name, base }) writes one ORM2 schema as an
// OWL 2 ontology and a SHACL shapes graph, both in Turtle, and returns
// { ttl, shacl, report, base }: report lists what the export left out or
// adapted ({ level: 'note' | 'warn', text }), in the style of the import log.
//
// The ontology says what the terms mean (OWL's open world); the shapes say
// which graphs are valid (Jan, 2026-12-05: aim at tools that read OWL and
// SHACL together, close the schema with closed shapes rather than a finite
// vocabulary assumption). A graph is valid when it conforms to the shapes,
// read as it is (no inference; every instance states all its types).
//
// The ontology is split as in the note: O_s, the structure that identity and
// the subtype closure need (subclass links between FBM types, preferred
// identifiers as HasKey, the all-roles key of a reified fact type), and O_c,
// the constraints. Every O_s axiom carries the annotation ffbm:part "O_s"
// (an owl:Axiom with annotatedSource, annotatedProperty, annotatedTarget);
// every other logical axiom belongs to O_c. Each constraint is written
// twice: as its OWL axiom (meaning) and as a shape (validity).
//
// Vocabulary (Table "Vocabulary and structural axioms"):
//   entity type E                 class E
//   value type V                  datatype D_V = its sort's XML Schema type
//   subtype link A ⊑ B            SubClassOf(A B)                       O_s
//   unary f of E                  class U_f, SubClassOf(U_f E)          O_c
//   binary with an entity role    object or data property p_f from the
//                                 first entity role in role order, with
//                                 domain and range                      O_c
//   other fact types (n ≥ 3,      class R_f with a functional role
//   value–value binaries) and     property ρ_{f,i} per role, mandatory on
//   objectified fact types        R_f, with domain and range            O_c;
//                                 HasKey(R_f) over all roles            O_s
//                                 (O_c when an objectified fact type has
//                                 an identifier of its own, which is O_s)
//   preferred identifier          HasKey(E …) over the properties from E O_s;
//                                 those properties functional and
//                                 mandatory on E                        O_c
//   root types                    disjoint                              O_c
//
// Constraints of stage 1 (Table "Constraints that OWL 2 expresses exactly"):
// internal uniqueness (functional, inverse functional, or HasKey for a data
// property or a reified fact type), external uniqueness over binaries from
// one entity type (HasKey; an alternate reference scheme, Jan's choice 3),
// and mandatory roles. Other constraints are listed in the report as left
// for a later stage; mandatory roles of value types are shapes only (OWL
// cannot say them).
//
// Shapes (Table "The shapes graph" of the note): a node shape per class
// (targetClass), closed on the root classes (sh:closed; rdf:type, rdfs:label
// and rdfs:comment ignored)
// over the properties of the root's hierarchy; sh:class for subtype links
// and unaries; subjects of each property in its domain (targetSubjectsOf),
// values in its range (sh:class, sh:datatype); sh:minCount 1 for mandatory
// roles, sh:maxCount 1 for single-role uniqueness, exactly one value per
// role of a reified fact; keys (preferred identifiers, alternate keys,
// uniqueness over several roles of a reified fact, uniqueness of a data
// value) and the disjointness of the roots as SHACL-SPARQL; a mandatory
// role of a value type with targetObjectsOf the properties into it.
//
// Derived elements (stage 4, the note's section sec:derived): written like
// stored ones and materialised in a valid graph; shapes check each rule both
// ways (one way for a semi-derived rule), OWL states the rules it says
// exactly (class expressions, subproperties, property chains), and `derive`
// is a file of SPARQL CONSTRUCT queries that give the derived facts.
//
// Datatypes outside the OWL 2 datatype map (date, time, partial dates,
// durations) are rdfs:Literal in the ontology, which stays OWL 2 DL, and
// checked by sh:datatype in the shapes (Jan, 2026-12-05).

import { findRefMode, findCompositePI } from '../utils/refMode.js'
import { valueKindName, splitLangString } from '../utils/datatypeValues.js'
import { isDeonticUniqueness, isDeonticMandatory } from '../logic/modality.js'
import { writePopulationGraph, dataLocal, nodeIri } from './owlData.js'
import { referenceList } from './individuals.js'
import { templatesOf, defaultDataNs, templateSparql, HEADER_FIELDS, headerProblems, isAbsoluteIri } from './iriTemplates.js'
import { namespaceIdOf } from '../utils/namespaces.js'
import { alignmentsOf, expandTerm } from './vocabularies.js'
import { withDerivedPopulations } from '../logic/derivedPopulation.js'
import { canonicalizePopulationData } from '../utils/populationValidation.js'
import { formalise } from '../logic/constraintFormulas.js'
import { formulaToString } from '../logic/renderFormula.js'
import { formulaToText } from '../logic/formulaText.js'
import { referenceParts } from '../logic/derivationRule.js'
import { languageForm } from '../logic/languageForms.js'
import { formulaShapes, constructQuery, Unsupported } from './formulaSparql.js'

export const FFBM_NS = 'https://freefbm.org/ns/owl#'
// the two directions of a derivation rule, in shape messages
const TAG_TEXT = { missing: 'a derived fact is missing', extra: 'a fact that is not derived' }
// Prefixes the export writes itself, which a namespace's prefix gives way to.
const RESERVED_PREFIXES = new Set(['owl', 'rdf', 'rdfs', 'xsd', 'skos', 'ffbm', 'sh', 'shape', 'data', 'dash', 'xml'])
// The local name of a prefixed name (:Person, b:Person).
const lname = (t) => t.slice(t.indexOf(':') + 1)

const SPARQL_PREFIXES = new Map([
  ['rdf', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'], ['rdfs', 'http://www.w3.org/2000/01/rdf-schema#'],
  ['xsd', 'http://www.w3.org/2001/XMLSchema#'], ['owl', 'http://www.w3.org/2002/07/owl#'],
])

// Sorts of FBM (value kinds of datatypeValues.js) as OWL 2 datatypes.
const DATATYPE = {
  string: 'xsd:string', text: 'xsd:string', integer: 'xsd:integer', decimal: 'xsd:decimal',
  float: 'xsd:double', boolean: 'xsd:boolean', yesNo: 'xsd:boolean', datetime: 'xsd:dateTime',
  language: 'xsd:language', binary: 'xsd:hexBinary', hexBinary: 'xsd:hexBinary', base64Binary: 'xsd:base64Binary',
  langString: 'rdf:langString',
}
const DATATYPE_OWL = new Set(Object.values(DATATYPE))
// Sorts whose XML Schema datatype is not in the OWL 2 datatype map.
const OUTSIDE_OWL = {
  date: 'xsd:date', time: 'xsd:time', gYear: 'xsd:gYear', gYearMonth: 'xsd:gYearMonth', gMonth: 'xsd:gMonth',
  gMonthDay: 'xsd:gMonthDay', gDay: 'xsd:gDay', duration: 'xsd:duration',
  dayTimeDuration: 'xsd:dayTimeDuration', yearMonthDuration: 'xsd:yearMonthDuration',
}

// ── names ───────────────────────────────────────────────────────────────────

const words = (t) => String(t ?? '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const upper1 = (w) => w ? w[0].toUpperCase() + w.slice(1) : ''
const lower1 = (w) => w ? w[0].toLowerCase() + w.slice(1) : ''
export const pascalName = (t) => words(t).map(upper1).join('')
export const camelName = (t) => lower1(pascalName(t))

// A text with its language (text@tag) as a Turtle literal "text"@tag; a
// value that is not one stays a plain string (the shapes then refuse it).
export function langLiteral(v) {
  const l = splitLangString(v)
  return l ? `${turtleString(l.text)}@${l.lang}` : turtleString(String(v))
}

// A Turtle string literal.
export function turtleString(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + '"'
}
const langTag = (l) => /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(l ?? '') ? `@${l}` : ''

// The IRI of a namespace without one of its own: below the base, apart from
// the shapes' and the data's namespaces.
export function namespaceIriBelow(base, prefix) {
  const p = ['data', 'shapes'].includes(prefix) ? `${prefix}-ns` : prefix
  return `${base.replace(/[#/]$/, '')}/${p}#`
}

// The default base IRI for a schema name.
export function defaultOwlBase(name) {
  const slug = String(name ?? 'model').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'model'
  return `http://example.org/freefbm/${slug}#`
}

// ── the export ──────────────────────────────────────────────────────────────

export function exportOwl(state, { schemaId = null, name = null, base = null, closedGraph = false, data = null, sentence = null, namesOnly = false } = {}) {
  const report = []
  const note = (text) => report.push({ level: 'note', text })
  const warn = (text) => report.push({ level: 'warn', text })
  // remarks of one kind about many elements, reported as one line each
  const lists = new Map()
  const listed = (key, item) => { if (!lists.has(key)) lists.set(key, []); if (!lists.get(key).includes(item)) lists.get(key).push(item) }

  const schemas = state.schemas ?? []
  const schema = schemas.find(s => s.id === schemaId) ?? schemas.find(s => s.profile !== 'relational') ?? null
  const sid = schema?.id ?? null
  const inSchema = (x) => !sid || schemas.length <= 1 || x.schemaId === sid || x.schemaId == null
  const allOts = (state.objectTypes ?? []).filter(inSchema)
  const allFacts = (state.facts ?? []).filter(inSchema)
  const allSubtypes = (state.subtypes ?? []).filter(inSchema)
  const constraints = (state.constraints ?? []).filter(inSchema)
  const modelName = name || schema?.name || 'Model'
  // An ontology-bound schema (stage 6a of owl-profile.tex, sec:ontomode)
  // says its own names, property directions and inverse properties on its
  // elements (el.owl), and where each constraint goes (schema.owl.placement:
  // { entry key: 'owl' | 'shacl' }; both when absent). A plain schema's
  // settings are kept but not used.
  const bound = !!schema?.owl?.bound
  const ownOwl = (el) => (bound && el?.owl) || {}
  const placement = bound ? schema.owl.placement ?? {} : {}
  const placeOf = (k) => placement[k] ?? placement[String(k).split(':')[0]] ?? 'both'
  // Namespaces (utils/namespaces.js, docs/logic/namespaces.tex): the schema's
  // default namespace is the base (its IRI when it has one); an element of
  // another namespace gets that namespace's IRI, or one below the base, and
  // its prefix.
  const nsById = new Map((state.namespaces ?? []).map(n => [n.id, n]))
  const defaultNsId = schema?.namespaceId ?? null
  base = base || nsById.get(defaultNsId)?.iri || defaultOwlBase(modelName)
  const baseStem = base.replace(/[#/]$/, '')
  // the data namespace (feature 3): the schema's own, else <base>/data#
  const dataNs = (bound && schema.owl.dataNs) || defaultDataNs(base)
  const nsPrefix = new Map()      // namespace id → Turtle prefix ('' for the base)
  const prefixIri = new Map()     // prefix → namespace IRI, other than the base
  const usedNamespaces = new Set([defaultNsId].filter(Boolean))
  const pfxOfNs = (nsId) => {
    if (!nsId || nsId === defaultNsId || !nsById.has(nsId)) return ''
    if (nsPrefix.has(nsId)) return nsPrefix.get(nsId)
    const ns = nsById.get(nsId)
    const nsIri = ns.iri || namespaceIriBelow(base, ns.prefix)
    let p = ''
    if (nsIri !== base) {
      p = [...prefixIri].find(([, i]) => i === nsIri)?.[0] ?? ''
      if (!p) {
        p = ns.prefix
        while (RESERVED_PREFIXES.has(p) || prefixIri.has(p)) p = `${p}_`
        prefixIri.set(p, nsIri)
      }
    }
    nsPrefix.set(nsId, p)
    usedNamespaces.add(nsId)
    return p
  }
  const pfxOf = (el) => pfxOfNs(namespaceIdOf(state, el))
  // An element of a namespace marked as an existing vocabulary (foaf:,
  // schema:) is that vocabulary's term, in an ontology-bound schema (stage 6b
  // of owl-profile.tex): it is declared by its type only, and what the schema
  // says of it that would change the term's meaning (labels, domains and
  // ranges, axioms with it on the left) is written in FreeFBM's own
  // annotations instead (ffbm:label, ffbm:domain, ffbm:unasserted), while the
  // shapes check it as for any other element.
  const isReused = (el) => {
    if (!bound) return false
    const nsId = namespaceIdOf(state, el)
    return !!nsId && nsId !== defaultNsId && !!nsById.get(nsId)?.vocabulary
  }
  // a prefixed name written in full, or null
  const expandIri = (t) => {
    if (t.startsWith(':')) return base + t.slice(1)
    const m = /^([A-Za-z][\w-]*):(.*)$/.exec(t)
    return m && prefixIri.has(m[1]) ? prefixIri.get(m[1]) + m[2] : null
  }

  const baseLang = state.baseLanguage ?? schema?.language ?? 'en'
  const viewLang = state.viewLanguage ?? baseLang
  // An element's name in the base language (IRIs are minted from it, so that
  // they do not depend on the view language), and its labels per language.
  const baseName = (el, key = 'name') => (viewLang === baseLang ? el[key] : el.lexicon?.[baseLang]?.[key] ?? el[key]) ?? ''
  const labelsOf = (el, key = 'name') => {
    const out = new Map()
    if (el[key]) out.set(viewLang, el[key])
    for (const [l, lex] of Object.entries(el.lexicon ?? {})) if (lex?.[key] && !out.has(l)) out.set(l, lex[key])
    return [...out].map(([l, t]) => turtleString(t) + langTag(l))
  }

  // ── what is exported ──────────────────────────────────────────────────────
  // Every type and fact type, derived ones too (stage 4, the note's section
  // sec:derived): a derived element is written like a stored one, its
  // population is materialised in a valid graph, and shapes check that what
  // the graph holds is exactly (fully derived) or at least (semi-derived)
  // what its rule derives.
  const ots = allOts
  const otById = new Map(ots.map(o => [o.id, o]))
  const objectified = new Map(allFacts.filter(f => f.objectified).map(f => [f.id, f]))
  const isClassId = (id) => otById.get(id)?.kind === 'entity' || objectified.has(id)
  const isValueId = (id) => otById.get(id)?.kind === 'value'
  const nameOfPlayer = (id) => otById.has(id) ? baseName(otById.get(id)) : objectified.has(id) ? baseName(objectified.get(id), 'objectifiedName') || 'Fact' : '?'
  const facts = []
  for (const f of allFacts) {
    if (f.roles.some(r => !isClassId(r.objectTypeId) && !isValueId(r.objectTypeId))) { warn(`${factLabel(f)} is left out: a role has no player.`); continue }
    facts.push(f)
  }
  function nameOfAny(id) { return allOts.find(o => o.id === id)?.name ?? allFacts.find(x => x.id === id)?.objectifiedName ?? '?' }
  const derivedEls = [...ots, ...facts].filter(x => x.derivation === 'derived' || x.derivation === 'semiDerived')

  function factLabel(f) {
    if (f.objectifiedName) return f.objectifiedName
    const rd = readingsOf(f)[0]
    return rd ? readingText(f, rd, nameOfAny) : f.id
  }

  // ── IRIs ──────────────────────────────────────────────────────────────────
  // local names are minted per namespace (pfx: its prefix, '' the base)
  const usedLocals = new Map()
  const mint = (want, fallback, pfx = '', own = null) => {
    let l = own || want || fallback
    if (own && usedLocals.get(pfx)?.has(own)) warn(`The name ${own} is taken in its namespace; ${own}2 or later is used.`)
    if (/^[0-9]/.test(l)) l = `_${l}`
    if (!usedLocals.has(pfx)) usedLocals.set(pfx, new Set())
    const used = usedLocals.get(pfx)
    let out = l, n = 2
    while (used.has(out)) out = `${l}${n++}`
    used.add(out)
    return pfx ? `${pfx}:${out}` : out
  }
  const iri = (local) => (local.includes(':') ? local : `:${local}`)

  // classes and datatypes first, so they get the plain names
  const iriOf = new Map()   // element id → IRI
  // an element's own local name (el.owl.local), when one is set: minted
  // first, so it is not taken by another element's name
  const ownLocal = new Map()   // element id → its own local name, as written
  const ownName = (el, key = 'local') => {
    const v = ownOwl(el)[key]
    return typeof v === 'string' && /^[A-Za-z_][\w.-]*$/.test(v.trim()) && !/\.$/.test(v.trim()) ? v.trim() : null
  }
  const asProperty = (f) => f.roles?.length === 2 && !objectified.has(f.id) && f.roles.some(r => isClassId(r.objectTypeId))
  // a unary written as a boolean property (feature 5, el.owl.encoding
  // 'property'): stored unaries of entity types only, since a derived one's
  // CONSTRUCT would give only the true values
  const wantsFlag = (f) => f.roles?.length === 1 && !objectified.has(f.id) && ownOwl(f).encoding === 'property'
  const isFlag = (f) => wantsFlag(f) && isClassId(f.roles[0].objectTypeId) && !f.derivation
  for (const f of facts) if (wantsFlag(f) && !isFlag(f)) warn(`${factLabel(f)}: only a stored unary of an entity type is written as a boolean property; it is a class.`)
  for (const el of new Set([...ots, ...objectified.values(), ...facts])) {
    const l = ownName(el, otById.has(el.id) || !(asProperty(el) || isFlag(el)) ? 'local' : 'property')
    if (!l) continue
    const pfx = pfxOf(el)
    if (usedLocals.get(pfx)?.has(l)) { warn(`Two elements are named ${l}; the later one gets a name of its own.`); continue }
    if (!usedLocals.has(pfx)) usedLocals.set(pfx, new Set())
    usedLocals.get(pfx).add(l)
    ownLocal.set(el.id, pfx ? `${pfx}:${l}` : l)
  }
  // the names of a reified fact type's role properties (feature 5,
  // el.owl.roles = [name | null per role]), reserved as own names are
  const NAME_RE = /^[A-Za-z_][\w.-]*$/
  const roleNames = (f) => {
    const rs = ownOwl(f).roles
    return (f.roles ?? []).map((_, i) => {
      const v = Array.isArray(rs) ? rs[i] : null
      return typeof v === 'string' && NAME_RE.test(v.trim()) && !/\.$/.test(v.trim()) ? v.trim() : null
    })
  }
  const ownRoleLocal = new Map()   // `${factId}:${i}` → its own local name
  for (const f of facts) {
    if (f.roles.length === 1 && !objectified.has(f.id) || asProperty(f)) continue
    roleNames(f).forEach((l, i) => {
      if (!l) return
      const pfx = pfxOf(f)
      if (usedLocals.get(pfx)?.has(l)) { warn(`Two elements are named ${l}; the later one gets a name of its own.`); return }
      if (!usedLocals.has(pfx)) usedLocals.set(pfx, new Set())
      usedLocals.get(pfx).add(l)
      ownRoleLocal.set(`${f.id}:${i}`, pfx ? `${pfx}:${l}` : l)
    })
  }
  const own = (el) => ownLocal.get(el.id) ?? null
  for (const o of ots) iriOf.set(o.id, iri(own(o) ?? mint(pascalName(baseName(o)), o.kind === 'value' ? 'Value' : 'Entity', pfxOf(o))))
  for (const f of objectified.values()) iriOf.set(f.id, iri(own(f) ?? mint(pascalName(baseName(f, 'objectifiedName')), 'Fact', pfxOf(f))))

  // how each fact type is written
  const info = new Map()   // fact id → { mode, subj, obj, data, p, cls, rho[] }
  for (const f of facts) {
    const n = f.roles.length
    const players = f.roles.map(r => r.objectTypeId)
    if (n === 1 && !objectified.has(f.id)) {
      if (!isClassId(players[0])) { listed('valueUnary', factLabel(f)); continue }
      const rd = readingsOf(f)[0]
      if (isFlag(f)) {
        // E p true for the instances that play it, E p false for the others
        const p = iri(own(f) ?? mint(camelName(rd ? `${rd.parts[1] ?? ''} ${rd.parts[0] ?? ''}`.trim() || 'flag' : 'flag'), 'flag', pfxOf(f)))
        info.set(f.id, { mode: 'flag', p, label: (rd ? rd.parts.join(' ') : factLabel(f)).replace(/\s+/g, ' ').trim(), f })
        continue
      }
      const cls = iri(own(f) ?? mint(pascalName(`${nameOfPlayer(players[0])} ${rd ? rd.parts.join(' ') : ''}`), 'Unary', pfxOf(f)))
      info.set(f.id, { mode: 'unary', cls, f })
    } else if (n === 2 && !objectified.has(f.id) && players.some(isClassId)) {
      // the subject: the first entity role, or the one the schema chooses
      // when both roles are entity roles
      const chosen = ownOwl(f).subject
      const subj = (chosen === 0 || chosen === 1) && players.every(isClassId) ? chosen : isClassId(players[0]) ? 0 : 1, obj = 1 - subj
      const rd = readingsOf(f).find(r => r.roleOrder[0] === subj)
      const objName = nameOfPlayer(players[obj])
      const want = rd ? camelName(`${rd.parts[1]} ${objName} ${rd.parts[2]}`) : camelName(`has ${objName}`)
      const label = (rd ? `${rd.parts[1]} ${nameOfPlayer(players[obj])} ${rd.parts[2]}` : `has ${nameOfPlayer(players[obj])}`).replace(/\s+/g, ' ').trim()
      const data = !isClassId(players[obj])
      const fiP = { mode: 'property', subj, obj, data, p: iri(own(f) ?? mint(want, 'relates', pfxOf(f))), label, f }
      // the inverse property, when the schema names one (object properties only)
      const inv = !data && ownName(f, 'inverse')
      if (inv) {
        const rdInv = readingsOf(f).find(r => r.roleOrder[0] === obj)
        fiP.inverse = iri(mint(inv, inv, pfxOf(f), inv))
        fiP.inverseLabel = (rdInv ? `${rdInv.parts[1]} ${nameOfPlayer(players[subj])} ${rdInv.parts[2]}` : inv).replace(/\s+/g, ' ').trim()
      }
      info.set(f.id, fiP)
    } else {
      let clsName
      if (objectified.has(f.id)) clsName = iriOf.get(f.id)
      else {
        const rd = readingsOf(f)[0]
        clsName = iri(own(f) ?? mint(pascalName(rd ? readingText(f, rd, nameOfPlayer) : players.map(nameOfPlayer).join(' ')), 'Fact', pfxOf(f)))
      }
      const stem = lower1(lname(clsName))
      const labels = f.roles.map(r => r.roleName || nameOfPlayer(r.objectTypeId))
      // its role properties' own names (feature 5, el.owl.roles), else
      // minted from the class's name and the role's name or player
      const ownRoles = roleNames(f)
      const rho = f.roles.map((r, i) => {
        if (ownRoles[i]) return iri(ownRoleLocal.get(`${f.id}:${i}`) ?? mint(ownRoles[i], ownRoles[i], pfxOf(f), ownRoles[i]))
        const dup = !r.roleName && labels.filter(l => l === labels[i]).length > 1
        return iri(mint(`${stem}${pascalName(labels[i])}${dup ? i + 1 : ''}`, `${stem}Role${i + 1}`, pfxOf(f)))
      })
      info.set(f.id, { mode: 'reified', cls: clsName, rho, f, objectified: objectified.has(f.id) })
    }
  }

  // the IRIs of reused terms, and of the schema's own
  const reusedIris = new Set(), ownIris = new Set()
  for (const el of [...ots, ...objectified.values(), ...facts]) {
    const fi = info.get(el.id)
    const iris = [iriOf.get(el.id), fi?.p, fi?.cls, fi?.inverse, ...(fi?.rho ?? [])].filter(Boolean)
    for (const i of iris) (isReused(el) ? reusedIris : ownIris).add(i)
  }
  for (const i of reusedIris) ownIris.delete(i)
  if (bound) for (const n of nsById.values()) if (n.vocabulary && usedNamespaces.has(n.id) && !n.iri) warn(`The namespace ${n.prefix} is marked as an existing vocabulary but has no IRI: its terms are written below the base.`)

  // names only (the Inspector's defaults, owlSettings.js)
  // how a cell gives its identifying facts: { typeId, parts: [{ factId,
  // entityRole, roles }] } per entity type and objectified fact type
  const identification = []
  for (const e of [...ots.filter(o => o.kind === 'entity'), ...objectified.values()]) {
    if (!info.has(e.id) && objectified.has(e.id)) continue
    const rm = findRefMode(e, allFacts, allOts)
    const cp = !rm && findCompositePI(e, allFacts, allOts, constraints)
    if (rm) identification.push({ typeId: e.id, parts: [{ factId: rm.factId, entityRole: 1 - rm.vtRoleIndex, roles: [rm.vtRoleIndex] }] })
    else if (cp?.factIds) identification.push({ typeId: e.id, parts: cp.factIds.map((fid, k) => ({ factId: fid, entityRole: cp.entityRoleIndices[k], roles: [cp.identifyingRoleIndices[k]] })) })
    else if (cp?.factId) identification.push({ typeId: e.id, parts: [{ factId: cp.factId, entityRole: cp.entityRoleIndex, roles: cp.identifyingRoleIndices }] })
  }
  // IRI templates of the types that name data nodes (feature 3; an
  // ontology-bound schema's el.owl.iriTemplate)
  const { templates, problems: templateProblems } = bound
    ? templatesOf({ identification, allFacts, otById, objectified, allSubtypes, info }, [...ots, ...allFacts])
    : { templates: new Map(), problems: [] }
  if (namesOnly) return { base, dataNs, templates, iriOf, info, prefixIri, report, reusedIris, identification, otById, objectified, allSubtypes, allFacts }

  // ── Turtle ────────────────────────────────────────────────────────────────
  const sections = { classes: [], datatypes: [], properties: [], structure: [], constraints: [], individuals: [], alignments: [], unasserted: [] }
  const reusedDecls = []   // the reused terms declared
  const block = (sink, subject, pairs, comment) => {
    let ps = pairs.filter(p => p && p[1] != null && p[1] !== '')
    if (reusedIris.has(subject) && sink !== sections_meta) {
      // a reused term: its type, and the schema's own words about it in
      // FreeFBM's annotations; nothing in RDFS, OWL or SKOS
      const MOVED = { 'rdfs:label': 'ffbm:label', 'rdfs:comment': 'ffbm:comment', 'skos:note': 'ffbm:note', 'rdfs:domain': 'ffbm:domain', 'rdfs:range': 'ffbm:range' }
      ps = ps.flatMap(([p, o]) => p === 'a' || !/^(rdfs|owl|skos|rdf):/.test(p) ? [[p, o]] : MOVED[p] ? [[MOVED[p], o]] : [])
      ps.push(['ffbm:reused', 'true'])
      reusedDecls.push(subject)
      comment = `${comment ? `${comment}; ` : ''}a term of an existing vocabulary: declared by its type only (OWL 2 DL wants a declaration while the vocabulary is not imported)`
    }
    if (comment) sink.push(`# ${comment}`)
    sink.push(`${subject}${ps.map(([p, o], i) => `${i ? ' ;\n    ' : ' '}${p} ${Array.isArray(o) ? o.join(', ') : o}`).join('')} .`)
    sink.push('')
  }
  let blankNo = 0
  const blank = () => `_:k${++blankNo}`
  // an RDF list with labelled nodes, so that an axiom annotation can name it
  const labelledList = (items, sink) => {
    const nodes = items.map(blank)
    items.forEach((it, i) => sink.push(`${nodes[i]} rdf:first ${it} ; rdf:rest ${nodes[i + 1] ?? 'rdf:nil'} .`))
    return nodes[0] ?? 'rdf:nil'
  }
  const list = (items) => `( ${items.join(' ')} )`

  // An axiom with a reused term on its left (and none of the schema's own
  // terms there) would change what the vocabulary means for everyone who uses
  // it: its Turtle is kept as the text of an ffbm:unasserted annotation (on
  // the term, else on the ontology), which FreeFBM's import reads as the
  // axiom and other tools as a comment, and the shapes check it.
  const TERM_RE = /(?:[A-Za-z][\w-]*)?:[A-Za-z_][\w-]*(?:\.[\w-]+)*/g
  const aboutReused = (text) => {
    if (!reusedIris.size) return false
    const els = (String(text).match(TERM_RE) ?? []).filter(t => reusedIris.has(t) || ownIris.has(t))
    return els.length > 0 && els.every(t => reusedIris.has(t))
  }
  let unassertedCount = 0
  const unasserted = (s, p, o, comment, pre = [], ann = []) => {
    unassertedCount++
    const text = [...pre, `${s} ${p === 'rdf:type' ? 'a' : p} ${o} .`,
      ...(ann.length ? [`[] a owl:Axiom ; owl:annotatedSource ${s} ; owl:annotatedProperty ${p} ; owl:annotatedTarget ${o}${annText(ann)} .`] : [])].join('\n')
    const on = /^[A-Za-z]*:[A-Za-z_]/.test(s) ? s : `<${baseStem}>`
    sections.unasserted.push(...(comment ? [`# ${comment}`] : []), `${on} ffbm:unasserted ${turtleString(text)} .`, '')
  }
  // O_s axioms, with their annotation
  const osAxiom = (s, p, o, comment, pre = [], ann = []) => {
    if (aboutReused(s)) return unasserted(s, p, o, comment, pre, [['ffbm:part', '"O_s"'], ...ann])
    const sink = sections.structure
    if (comment) sink.push(`# ${comment}`)
    sink.push(...pre, `${s} ${p} ${o} .`)
    sink.push(`[] a owl:Axiom ; owl:annotatedSource ${s} ; owl:annotatedProperty ${p} ; owl:annotatedTarget ${o} ; ffbm:part "O_s"${annText(ann)} .`, '')
  }
  // O_c axioms, once each
  const ocSeen = new Set()
  let ocCount = 0
  // The constraints (entry keys) whose axioms are being written (curKeys),
  // the keys some OWL axiom says (owlKeys), and those whose axioms are left
  // out because the schema puts them in the shapes only (shaclKeys).
  let curKeys = null
  const owlKeys = new Set(), shaclKeys = new Set()
  const leftOut = () => {
    if (!curKeys?.length) return false
    if (curKeys.every(k => placeOf(k) === 'shacl')) { for (const k of curKeys) shaclKeys.add(k); return true }
    for (const k of curKeys) owlKeys.add(k)
    return false
  }
  const ocAxiom = (text, comment) => {
    if (aboutReused(text.startsWith('[]') ? text : text.split(/\s/)[0])) { unassertedCount++; return }
    if (leftOut()) return
    if (ocSeen.has(text)) return
    ocSeen.add(text); ocCount++
    if (comment) sections.constraints.push(`# ${comment}`)
    sections.constraints.push(text, '')
  }
  // an O_c axiom (s p o) of a constraint, with the constraint's annotations;
  // labelled(pre) writes o with a labelled blank node the annotation can name
  const ocAx = (s, p, oInline, comment, ann = [], labelled = null) => {
    if (aboutReused(s)) { const pre = []; return unasserted(s, p, labelled ? labelled(pre) : oInline, comment, pre, ann) }
    if (leftOut()) return
    const shown = p === 'rdf:type' ? 'a' : p
    const text = `${s} ${shown} ${oInline} .`
    if (!ann.length) return ocAxiom(text, comment)
    const reify = (o) => `[] a owl:Axiom ; owl:annotatedSource ${s} ; owl:annotatedProperty ${p} ; owl:annotatedTarget ${o}${annText(ann)} .`
    if (ocSeen.has(text)) {
      // written before without these annotations: annotate it (a blank node
      // target is written again, labelled, as the same axiom once more)
      if (!labelled) sections.constraints.push(reify(oInline), '')
      else { const pre = [], o = labelled(pre); sections.constraints.push(...pre, `${s} ${shown} ${o} .`, reify(o), '') }
      return
    }
    ocSeen.add(text); ocCount++
    const pre = []
    const o = labelled ? labelled(pre) : oInline
    if (comment) sections.constraints.push(`# ${comment}`)
    sections.constraints.push(...pre, `${s} ${shown} ${o} .`, reify(o), '')
  }

  // property expressions: { p, inv, data }
  const expr = (e) => e.inv ? `[ owl:inverseOf ${e.p} ]` : e.p
  const some = (e, filler) => `[ a owl:Restriction ; owl:onProperty ${expr(e)} ; owl:someValuesFrom ${filler ?? (e.data ? 'rdfs:Literal' : 'owl:Thing')} ]`
  const someLabelled = (e, filler) => (pre) => {
    const r = blank()
    pre.push(`${r} a owl:Restriction ; owl:onProperty ${expr(e)} ; owl:someValuesFrom ${filler ?? (e.data ? 'rdfs:Literal' : 'owl:Thing')} .`)
    return r
  }
  const keyAxiomText = (cls, exprs, listOf) => `${cls} owl:hasKey ${listOf(exprs.map(expr))}`
  // the property expression from role `from` of a binary written as a property
  const along = (fi, from) => fi.subj === from ? { p: fi.p, inv: false, data: fi.data } : { p: fi.p, inv: true, data: false }

  // Properties that OWL 2 DL wants simple (cardinalities, functionality,
  // irreflexivity, asymmetry, disjointness, ObjectHasSelf): a transitive ring
  // constraint on one of them, or on a subproperty of one, stays in the shapes.
  const needsSimple = new Set()
  const nonSimple = new Set()   // transitive properties and the properties of property chains
  const superProps = new Map()   // property → the properties it is a subproperty of (or equivalent to)
  const subProp = (a, b) => { if (!superProps.has(a)) superProps.set(a, new Set()); superProps.get(a).add(b) }

  // a class expression: an IRI, or { body } (a blank node with these triples)
  const inlineOf = (x) => typeof x === 'string' ? x : x.list ? list(x.list) : `[ ${x.body} ]`
  // an O_c axiom (s p o) whose subject and object may be class expressions,
  // with the constraint's annotations (the blank nodes are then labelled)
  const ocExpr = (s, p, o, comment, ann = []) => {
    if (aboutReused(inlineOf(s))) {
      const pre = []
      const name = (x) => { if (typeof x === 'string') return x; if (x.list) return labelledList(x.list, pre); const b = blank(); pre.push(`${b} ${x.body} .`); return b }
      const sn = name(s), on = name(o)
      return unasserted(sn, p, on, comment, pre, ann)
    }
    if (leftOut()) return
    const text = `${inlineOf(s)} ${p} ${inlineOf(o)} .`
    if (!ann.length || ocSeen.has(text)) return ocAxiom(text, comment)
    ocSeen.add(text); ocCount++
    const pre = []
    const name = (x) => { if (typeof x === 'string') return x; if (x.list) return labelledList(x.list, pre); const b = blank(); pre.push(`${b} ${x.body} .`); return b }
    const sn = name(s), on = name(o)
    if (comment) sections.constraints.push(`# ${comment}`)
    sections.constraints.push(...pre, `${sn} ${p} ${on} .`,
      `[] a owl:Axiom ; owl:annotatedSource ${sn} ; owl:annotatedProperty ${p} ; owl:annotatedTarget ${on}${annText(ann)} .`, '')
  }
  // an axiom written with a main blank node (AllDisjointClasses, …): its annotations go on that node
  const ocNode = (body, comment, ann = []) => ocAxiom(`[] ${body}${annText(ann)} .`, comment)
  const someBody = (e, filler) => `a owl:Restriction ; owl:onProperty ${expr(e)} ; owl:someValuesFrom ${filler ?? (e.data ? 'rdfs:Literal' : 'owl:Thing')}`

  // ── value ranges as data ranges ───────────────────────────────────────────
  // A range is exact in OWL and in SHACL Core for numbers (bounds and values
  // compared as numbers) and for lists of strings; others (dates, strings
  // with bounds, truth values) stay SHACL-SPARQL from their formula.
  const NUM_DT = { 'xsd:integer': /^[+-]?\d+$/, 'xsd:decimal': /^[+-]?(\d+(\.\d*)?|\.\d+)$/,
    'xsd:double': /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/ }
  const open = (v) => v === '' || v == null
  // [{ one: v } | { lo, loOpen, hi, hiOpen }] or null
  const rangeParts = (range, dt) => {
    if (!range?.length || !dt) return null
    const num = NUM_DT[dt]
    if (!num && dt !== 'xsd:string' && dt !== 'rdf:langString') return null
    const ok = (v) => num.test(String(v).trim())
    const out = []
    for (const r of range) {
      if (r.type === 'single') {
        if (num && !ok(r.value)) return null
        out.push({ one: num ? String(r.value).trim() : String(r.value) })
        continue
      }
      if (!num) return null
      const lo = r.type === 'upper' || open(r.lower) ? null : String(r.lower).trim()
      const hi = r.type === 'lower' || open(r.upper) ? null : String(r.upper).trim()
      if ((lo != null && !ok(lo)) || (hi != null && !ok(hi)) || (lo == null && hi == null)) return null
      out.push({ lo, loOpen: !!r.lowerOpen, hi, hiOpen: !!r.upperOpen })
    }
    return out
  }
  const typedLit = (v, dt) => dt === 'xsd:string' ? turtleString(v) : dt === 'rdf:langString' ? langLiteral(v) : `${turtleString(v)}^^${dt}`
  const listed_ = (dt) => dt === 'xsd:string' || dt === 'rdf:langString'
  // OWL: a data range over dt
  const owlRange = (parts, dt) => {
    const ones = parts.filter(x => x.one != null).map(x => typedLit(x.one, dt))
    const items = []
    if (ones.length) items.push(`[ a rdfs:Datatype ; owl:oneOf ( ${ones.join(' ')} ) ]`)
    for (const x of parts.filter(y => y.one == null)) {
      const facets = []
      if (x.lo != null) facets.push(`[ ${x.loOpen ? 'xsd:minExclusive' : 'xsd:minInclusive'} ${typedLit(x.lo, dt)} ]`)
      if (x.hi != null) facets.push(`[ ${x.hiOpen ? 'xsd:maxExclusive' : 'xsd:maxInclusive'} ${typedLit(x.hi, dt)} ]`)
      items.push(`[ a rdfs:Datatype ; owl:onDatatype ${dt} ; owl:withRestrictions ( ${facets.join(' ')} ) ]`)
    }
    return items.length === 1 ? items[0] : `[ a rdfs:Datatype ; owl:unionOf ( ${items.join(' ')} ) ]`
  }
  // SHACL Core: node constraints on a value
  const shRange = (parts, dt) => {
    const items = []
    const strings = parts.filter(x => x.one != null && listed_(dt))
    if (strings.length) items.push(`sh:in ( ${strings.map(x => typedLit(x.one, dt)).join(' ')} )`)
    for (const x of parts) {
      if (x.one != null && listed_(dt)) continue
      if (x.one != null) { items.push(`sh:minInclusive ${typedLit(x.one, dt)} ; sh:maxInclusive ${typedLit(x.one, dt)}`); continue }
      const c = []
      if (x.lo != null) c.push(`${x.loOpen ? 'sh:minExclusive' : 'sh:minInclusive'} ${typedLit(x.lo, dt)}`)
      if (x.hi != null) c.push(`${x.hiOpen ? 'sh:maxExclusive' : 'sh:maxInclusive'} ${typedLit(x.hi, dt)}`)
      items.push(c.join(' ; '))
    }
    return items.length === 1 ? [items[0]] : [`sh:or ( ${items.map(i => `[ ${i} ]`).join(' ')} )`]
  }

  // ── the shapes graph ──────────────────────────────────────────────────────
  const sh = shapesBuilder(base, prefixIri)
  sh.offWhen((ks) => ks.every(k => placeOf(k) === 'owl' && owlKeys.has(k)))
  // the range of a role as a shape: { class } or { datatype } or { nodeKind }
  const rangeOf = (playerId) => isClassId(playerId) ? { class: iriOf.get(playerId) }
    : shDatatype.has(playerId) ? { datatype: shDatatype.get(playerId) } : { nodeKind: 'sh:Literal' }

  // ── classes ─────────────────────────────────────────────────────────────
  // ── metadata: definitions, notes, custom properties, groups ────────────────
  // A custom property definition is an annotation property; an element's
  // stored values are annotations of its IRI, or of the axioms of a
  // constraint (a missing value means the definition's default, which the
  // annotation property states as ffbm:default). A group is an IRI with its
  // name, definition, note and properties; its members say ffbm:inGroup. A
  // group's colours are presentation and left out.
  const sections_meta = []
  const propDefs = state.propertyDefinitions ?? []
  const propIri = new Map()
  for (const d of propDefs) propIri.set(d.id, iri(mint(camelName(d.name || ''), 'property')))
  const groups = (state.groups ?? []).filter(g => (g.members ?? []).length)
  const groupIri = new Map(groups.map(g => [g.id, iri(mint(`group${pascalName(g.name || '')}`, 'group'))]))
  const groupsOf = new Map()   // member id → [group IRI]
  for (const g of groups) for (const m of g.members) { if (!groupsOf.has(m)) groupsOf.set(m, []); groupsOf.get(m).push(groupIri.get(g.id)) }
  const usedGroups = new Set()
  const propLiteral = (d, v) => {
    const t = String(v).trim()
    if (d?.type === 'number' && Number.isFinite(Number(t))) return /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(t) ? `${turtleString(t)}^^xsd:decimal` : `${turtleString(t)}^^xsd:double`
    if (d?.type === 'boolean' && (v === 'true' || v === 'false')) return `${turtleString(v)}^^xsd:boolean`
    return turtleString(String(v))   // text, dates (xsd:date is outside the OWL 2 datatype map), choices
  }
  const propPairs = (el) => Object.entries(el?.properties ?? {}).filter(([k, v]) => propIri.has(k) && v !== '' && v != null)
    .map(([k, v]) => [propIri.get(k), propLiteral(propDefs.find(d => d.id === k), v)])
  const groupPairs = (id) => {
    const gs = groupsOf.get(id) ?? []
    gs.forEach(g => usedGroups.add(g))
    return gs.length ? [['ffbm:inGroup', gs]] : []
  }
  // the annotations of an element: definition, note, custom properties, groups
  const docPairs = (el, id = el?.id, withId = true) => [
    ['ffbm:id', withId && id ? turtleString(id) : null],
    ['rdfs:comment', el?.definition ? turtleString(el.definition) : null], ['skos:note', el?.note ? turtleString(el.note) : null],
    ...propPairs(el), ...(id ? groupPairs(id) : []), ...derivationPairs(el),
  ]
  // a derived element: ffbm:derived "full" or "semi", and its rule's
  // formulas as text (ffbm:derivation)
  function derivationPairs(el) {
    if (el?.derivation !== 'derived' && el?.derivation !== 'semiDerived') return []
    const texts = derivationEntries(el.id).map(e => {
      try { return turtleString(formulaToString(e.formula, formalOf().ctx)) } catch { return null }
    }).filter(Boolean)
    return [['ffbm:derived', el.derivation === 'derived' ? '"full"' : '"semi"'], ['ffbm:derivation', texts.length ? texts : null]]
  }
  // the roles of a fact type that has no property per role (a unary, a binary
  // written as one property): each role with metadata as an anonymous
  // individual, ffbm:role [ ffbm:roleNumber i ; ffbm:player P ; … ]
  const rolePairs = (f) => f.roles.map((r, i) => {
    const pairs = [['rdfs:label', r.roleName ? turtleString(r.roleName) : null], ...docPairs(r, r.id, false)]
      .filter(p => p && p[1] != null && p[1] !== '' && !(Array.isArray(p[1]) && !p[1].length))
    if (!pairs.filter(p => p[0] !== 'rdfs:label').length) return null
    const player = iriOf.get(r.objectTypeId)
    const items = [`ffbm:roleNumber ${i + 1}`, player && `ffbm:player ${player}`, ...pairs.map(([p, o]) => `${p} ${Array.isArray(o) ? o.join(', ') : o}`)].filter(Boolean)
    return ['ffbm:role', `[ ${items.join(' ; ')} ]`]
  }).filter(Boolean)
  // the annotations of a constraint's axioms: its name too
  // (ffbm:id on subtype links, and on a constraint's axioms when they carry
  // its metadata, so an import can give it back; the shapes' ffbm:checks
  // name the constraints)
  // an element whose IRI is the schema's own choice (ontology-bound schemas)
  const ownPairs = (el) => [...(ownLocal.has(el.id) ? [['ffbm:ownName', 'true']] : []),
    // its IRI template (feature 3), as written
    ...(ownOwl(el).iriTemplate ? [['ffbm:iriTemplate', turtleString(String(ownOwl(el).iriTemplate).trim())]] : []),
    // its instances are named individuals (feature 8)
    ...(individualsOf(el)?.values ? [['ffbm:namedIndividuals', 'true']] : [])]
  // Named individuals (feature 8 of owl-profile.tex, sec:ontomode): an
  // entity type of an ontology-bound schema with el.owl.individuals, a type
  // without supertypes identified by a reference mode whose values are a
  // list (an alethic value range on the reference role, else on its value
  // type): reference data. Each listed value is a named individual of the
  // ontology (its node, named as the data graph names it, with its reference
  // value and that value as its label), the class is the enumeration of them
  // (owl:oneOf, an O_c axiom of the value range) and they are pairwise
  // different (owl:AllDifferent); the shapes say the same with sh:in. In
  // FBM terms the enumeration is the value range: the individuals are terms
  // of the ontology, and a population need not use them all.
  // { values, key, vtId, factId, vtRoleIndex } or { why } or null
  const individualsMemo = new Map()
  function individualsOf(el) {
    if (!bound || el?.kind !== 'entity') return null
    if (!individualsMemo.has(el.id)) individualsMemo.set(el.id, referenceList({ ...el, owl: ownOwl(el) }, { allFacts, allOts, allSubtypes }))
    return individualsMemo.get(el.id)
  }
  const conAnn = (el, id = el?.id, name = el?.name, withId = false) => {
    const pairs = [['rdfs:label', name ? turtleString(name) : null], ...docPairs(el, id, false)]
      .filter(p => p && p[1] != null && p[1] !== '' && !(Array.isArray(p[1]) && !p[1].length))
    return (withId || pairs.length) && id ? [['ffbm:id', turtleString(id)], ...pairs] : pairs
  }
  const annText = (ann) => ann.map(([p, o]) => ` ; ${p} ${Array.isArray(o) ? o.join(', ') : o}`).join('')
  // name and description of a constraint, for its shapes
  const shMeta = (el, name = el?.name) => (name || el?.definition) ? { name: name || null, description: el?.definition || null } : null
  for (const o of ots) {
    if (o.kind !== 'entity') continue
    block(sections.classes, iriOf.get(o.id), [['a', 'owl:Class'], ['rdfs:label', labelsOf(o)], ...docPairs(o), ['ffbm:independent', o.isIndependent ? 'true' : null], ...ownPairs(o)])
    sh.vocabClass(iriOf.get(o.id))
  }
  for (const f of objectified.values()) {
    if (!info.has(f.id)) continue
    block(sections.classes, iriOf.get(f.id), [['a', 'owl:Class'], ['rdfs:label', labelsOf(f, 'objectifiedName')],
      ['ffbm:reading', readingLiterals(f)], ...docPairs(f), ['ffbm:independent', f.isIndependent ? 'true' : null], ...ownPairs(f)], `objectified fact type, reified (one node per fact)`)
    sh.vocabClass(iriOf.get(f.id))
    if (f.objectifiedKind === 'value') listed('objectifiedValue', f.objectifiedName)
  }
  for (const fi of info.values()) {
    if (fi.mode === 'unary' || (fi.mode === 'reified' && !fi.objectified)) sh.vocabClass(fi.cls)
    if (fi.mode === 'unary') {
      block(sections.classes, fi.cls, [['a', 'owl:Class'], ['rdfs:label', turtleString(readingText(fi.f, readingsOf(fi.f)[0], nameOfPlayer))],
        ['ffbm:reading', readingLiterals(fi.f)], ...docPairs(fi.f), ...rolePairs(fi.f), ...ownPairs(fi.f)], 'unary fact type')
    } else if (fi.mode === 'reified' && !fi.objectified) {
      block(sections.classes, fi.cls, [['a', 'owl:Class'], ['ffbm:reading', readingLiterals(fi.f)], ...docPairs(fi.f), ...ownPairs(fi.f)],
        `fact type of ${fi.f.roles.length} roles${fi.f.roles.length === 2 ? ' between value types' : ''}, reified (one node per fact)`)
    }
  }

  // ── datatypes ─────────────────────────────────────────────────────────────
  // FreeFBM's own datatype, so an import gives it back: ffbm:datatype
  // "<profile>/<datatype>" and its parameters as JSON (ffbm:datatypeParams)
  const datatypePairs = (o) => {
    const a = o.datatypeAssignment
    if (!a?.datatypeId) return []
    const params = Object.keys(a.params ?? {}).length ? turtleString(JSON.stringify(a.params)) : null
    return [['ffbm:datatype', turtleString(`${a.profileId ?? ''}/${a.datatypeId}`)], ['ffbm:datatypeParams', params]]
  }
  const shDatatype = new Map()   // value type id → the XML Schema datatype the shapes check
  const isPlainVt = (o) => o?.kind === 'value' && ownOwl(o).datatype === 'plain'
  const plainRange = new Map()   // plain value type id → the data range written for it
  // the range of a property into a player: a plain value type's data range
  const owlRangeOf = (id) => plainRange.get(id) ?? iriOf.get(id)
  const valueTypePair = (id) => ['ffbm:rangeType', plainRange.has(id) ? iriOf.get(id) : null]
  for (const o of ots) {
    if (o.kind !== 'value') continue
    const kind = valueKindName(o.datatypeAssignment)
    let dt = DATATYPE[kind]
    if (dt) shDatatype.set(o.id, dt)
    else if (OUTSIDE_OWL[kind]) { dt = 'rdfs:Literal'; shDatatype.set(o.id, OUTSIDE_OWL[kind]); listed('outsideOwl', `${o.name} (${OUTSIDE_OWL[kind]})`) }
    else {
      dt = 'rdfs:Literal'
      listed(kind ? 'otherDatatype' : 'noDatatype', kind ? `${o.name} (${o.datatypeAssignment?.datatypeId})` : o.name)
    }
    // a value range (alethic) restricts the datatype itself: V's values are exactly those in range
    const vr = !o.valueRangeDeontic && dt !== 'rdfs:Literal' ? rangeParts(o.valueRange, dt) : null
    // a plain value type (feature 5, el.owl.datatype 'plain'): no datatype
    // of its own; the properties into it have the XML Schema type, restricted
    // to its value range, as their range, and name it with ffbm:rangeType
    if (isPlainVt(o)) {
      plainRange.set(o.id, vr ? owlRange(vr, dt) : dt)
      block(sections.datatypes, iriOf.get(o.id), [['rdfs:label', labelsOf(o)], ['ffbm:plainDatatype', dt], ...datatypePairs(o), ...docPairs(o), ...ownPairs(o)],
        `value type ${o.name}, written as ${dt}${vr ? ' restricted to its value range' : ''} (no datatype of its own)`)
      continue
    }
    block(sections.datatypes, iriOf.get(o.id), [['a', 'rdfs:Datatype'], ['rdfs:label', labelsOf(o)], ['owl:equivalentClass', vr ? owlRange(vr, dt) : dt], ...datatypePairs(o), ...docPairs(o), ...ownPairs(o)],
      OUTSIDE_OWL[kind] ? `${OUTSIDE_OWL[kind]} is not in the OWL 2 datatype map: rdfs:Literal here, checked as ${OUTSIDE_OWL[kind]} by the shapes`
        : vr ? `value range of ${o.name}: the datatype is restricted to it` : null)
  }

  // ── properties ────────────────────────────────────────────────────────────
  for (const fi of info.values()) {
    const f = fi.f
    if (fi.mode === 'property') {
      const players = f.roles.map(r => r.objectTypeId)
      block(sections.properties, fi.p, [['a', fi.data ? 'owl:DatatypeProperty' : 'owl:ObjectProperty'],
        ['rdfs:label', turtleString(fi.label)],
        ['ffbm:reading', readingLiterals(f)], ['ffbm:subjectRole', fi.subj ? String(fi.subj + 1) : null], ...docPairs(f),
        ['rdfs:domain', iriOf.get(players[fi.subj])], ['rdfs:range', owlRangeOf(players[fi.obj])], valueTypePair(players[fi.obj]), ...rolePairs(f), ...ownPairs(f),
        ['ffbm:inverse', fi.inverse ?? null]])
      // its inverse property, when the schema names one: a definition, not a
      // constraint (an import reads it from ffbm:inverse)
      if (fi.inverse) {
        block(sections.properties, fi.inverse, [['a', 'owl:ObjectProperty'], ['rdfs:label', turtleString(fi.inverseLabel)],
          ['owl:inverseOf', fi.p], ['rdfs:domain', iriOf.get(players[fi.obj])], ['rdfs:range', iriOf.get(players[fi.subj])]], `the inverse of ${lname(fi.p)}`)
        sh.vocabProp(fi.inverse)
      }
      sh.subjects(fi.p, iriOf.get(players[fi.subj]), players[fi.subj])
      sh.vocabProp(fi.p)
      sh.prop(iriOf.get(players[fi.subj]), { p: fi.p }, rangeOf(players[fi.obj]), `the values of ${lname(fi.p)}`)
      if (fi.data) sh.into(players[fi.obj], fi.p)
    } else if (fi.mode === 'reified') {
      f.roles.forEach((r, i) => {
        const data = !isClassId(r.objectTypeId)
        block(sections.properties, fi.rho[i], [['a', data ? 'owl:DatatypeProperty' : 'owl:ObjectProperty'],
          ['a', 'owl:FunctionalProperty'],
          ['rdfs:label', turtleString(`role ${i + 1} (${r.roleName || nameOfPlayer(r.objectTypeId)}) of ${lname(fi.cls)}`)],
          ['ffbm:roleNumber', String(i + 1)],
          ['rdfs:domain', fi.cls], ['rdfs:range', owlRangeOf(r.objectTypeId)], valueTypePair(r.objectTypeId), ...docPairs(r, r.id, false),
          ['ffbm:ownName', ownRoleLocal.has(`${f.id}:${i}`) ? 'true' : null]])
        ocAxiom(`${fi.cls} rdfs:subClassOf ${some({ p: fi.rho[i], data })} .`, `every ${lname(fi.cls)} node has role ${i + 1}`)
        sh.subjects(fi.rho[i], fi.cls, f.id)
        sh.vocabProp(fi.rho[i])
        sh.prop(fi.cls, { p: fi.rho[i] }, { ...rangeOf(r.objectTypeId), minCount: 1, maxCount: 1 }, `role ${i + 1}: exactly one value`)
        if (data) sh.into(r.objectTypeId, fi.rho[i])
      })
    } else if (fi.mode === 'flag') {
      const player = f.roles[0].objectTypeId, cls = iriOf.get(player)
      block(sections.properties, fi.p, [['a', 'owl:DatatypeProperty'], ['a', 'owl:FunctionalProperty'], ['rdfs:label', turtleString(fi.label)],
        ['ffbm:reading', readingLiterals(f)], ['ffbm:encoding', turtleString('boolean')], ...docPairs(f),
        ['rdfs:domain', cls], ['rdfs:range', 'xsd:boolean'], ...rolePairs(f), ...ownPairs(f)],
        `unary fact type, written as a boolean property: true for the instances that play it, false for the others`)
      // every instance says true or false, so graphs and populations correspond one to one
      ocAxiom(`${cls} rdfs:subClassOf ${some({ p: fi.p, data: true }, 'xsd:boolean')} .`, `every ${lname(cls)} says whether it ${fi.label}`)
      sh.subjects(fi.p, cls, player)
      sh.vocabProp(fi.p)
      sh.prop(cls, { p: fi.p }, { datatype: 'xsd:boolean', minCount: 1, maxCount: 1 }, `${lname(fi.p)}: true or false`)
    } else if (fi.mode === 'unary') {
      ocAxiom(`${fi.cls} rdfs:subClassOf ${iriOf.get(f.roles[0].objectTypeId)} .`, `the player of ${lname(fi.cls)}`)
      sh.nodeClass(fi.cls, iriOf.get(f.roles[0].objectTypeId), 'an instance of the unary is an instance of its player')
    }
  }

  // ── alignments (stage 6b): an element of an ontology-bound schema aligned
  // with terms of other ontologies, el.owl.align = [{ rel, iri }]; written as
  // the OWL axiom, marked ffbm:alignment, and not checked by the shapes
  // (until that ontology is imported and the alignment is a mapping rule)
  const externalDecls = new Map()   // full IRI → its declared type
  let alignCount = 0
  if (bound) {
    const aligned = [
      ...ots.filter(o => o.kind === 'entity').map(o => ({ el: o, s: iriOf.get(o.id), kind: 'class' })),
      ...[...objectified.values()].filter(f => info.has(f.id)).map(f => ({ el: f, s: iriOf.get(f.id), kind: 'class' })),
      ...[...info.values()].filter(fi => fi.mode === 'unary' || (fi.mode === 'reified' && !fi.objectified)).map(fi => ({ el: fi.f, s: fi.cls, kind: 'class' })),
      ...[...info.values()].filter(fi => fi.mode === 'property' || fi.mode === 'flag').map(fi => ({ el: fi.f, s: fi.p, kind: fi.data || fi.mode === 'flag' ? 'data' : 'object' })),
    ]
    for (const o of ots) if (o.kind === 'value' && alignmentsOf(o).length) warn(`${o.name}: value types are not aligned (only classes and properties are).`)
    const PRED = {
      class: { equivalent: 'owl:equivalentClass', sub: 'rdfs:subClassOf' },
      object: { equivalent: 'owl:equivalentProperty', sub: 'rdfs:subPropertyOf', inverse: 'owl:inverseOf' },
      data: { equivalent: 'owl:equivalentProperty', sub: 'rdfs:subPropertyOf' },
    }
    const DECL = { class: 'owl:Class', object: 'owl:ObjectProperty', data: 'owl:DatatypeProperty' }
    const SIGN = { equivalent: '≡', sub: '⊑', inverse: 'inverse of' }
    for (const { el, s: subj, kind } of aligned) {
      for (const a of alignmentsOf(el)) {
        const full = expandTerm(a.iri, state.namespaces ?? [])
        const label = el.name ?? el.objectifiedName ?? factLabel(el)
        if (!full) { warn(`${label}: the alignment target ${a.iri} is no IRI (write a full IRI or prefix:name with a known prefix).`); continue }
        const pred = PRED[kind][a.rel]
        if (!pred) { warn(`${label}: a data property has no inverse; the alignment with ${a.iri} is left out.`); continue }
        const o = `<${full}>`
        sections.alignments.push(`# ${lname(subj)} ${SIGN[a.rel]} ${a.iri}`, `${subj} ${pred} ${o} .`,
          `[] a owl:Axiom ; owl:annotatedSource ${subj} ; owl:annotatedProperty ${pred} ; owl:annotatedTarget ${o} ; ffbm:alignment ${turtleString(a.iri)} .`, '')
        if (!externalDecls.has(full) && !reusedIris.has(o)) externalDecls.set(full, DECL[kind])
        alignCount++
      }
    }
    // the terms aligned with, declared by their type (OWL 2 DL wants it while
    // their ontology is not imported)
    if (externalDecls.size) sections.alignments.push('# the terms aligned with, declared by their type only',
      ...[...externalDecls].map(([i, t]) => `<${i}> a ${t} .`), '')
  }

  // ── O_s: subtype links ────────────────────────────────────────────────────
  const supersOf = new Map()
  for (const st of allSubtypes) {
    if (isValueId(st.subId) || isValueId(st.superId)) { listed('valueSubtype', `${nameOfPlayer(st.subId)} ⊑ ${nameOfPlayer(st.superId)}`); continue }
    if (!isClassId(st.subId)) continue
    const sup = st.superId
    if (!isClassId(sup) || (supersOf.get(st.subId) ?? []).includes(sup)) continue
    supersOf.set(st.subId, [...(supersOf.get(st.subId) ?? []), sup])
    osAxiom(iriOf.get(st.subId), 'rdfs:subClassOf', iriOf.get(sup), `subtype link ${nameOfPlayer(st.subId)} ⊑ ${nameOfAny(st.superId)}`, [],
      // an objectified fact type's link that does not pass the identifier on (its key in O_s does not show it)
      [...conAnn(st, st.id, st.name, true), ...(objectified.has(st.subId) && st.inheritsPreferredIdentifier === false ? [['ffbm:ownIdentifier', 'true']] : [])])
    sh.nodeClass(iriOf.get(st.subId), iriOf.get(sup), `subtype link: an instance states its supertype ${nameOfPlayer(sup)}`)
    if (st.inheritsPreferredIdentifier === false) listed('ownId', nameOfPlayer(st.subId))
  }

  // ── preferred identifiers (O_s) ───────────────────────────────────────────
  const keyed = new Set()      // HasKey texts already written (O_s), so O_c does not repeat them
  const keyText = (cls, exprs) => `${cls}|${exprs.map(expr).join(' ')}`
  const writeOsKey = (cls, exprs, comment, ann = [], meta = null, checks = null) => {
    keyed.add(keyText(cls, exprs))
    sh.key(cls, exprs, comment, meta, checks)
    const pre = []
    const head = labelledList(exprs.map(expr), pre)
    osAxiom(cls, 'owl:hasKey', head, comment, pre, ann)
  }
  const writeOcKey = (cls, exprs, comment, ann = [], meta = null, checks = null) => {
    if (keyed.has(keyText(cls, exprs))) { sh.key(cls, exprs, comment, meta, checks); return }
    ocAx(cls, 'owl:hasKey', list(exprs.map(expr)), comment, ann, (pre) => labelledList(exprs.map(expr), pre))
    sh.key(cls, exprs, comment, meta, checks)
  }
  // functional and mandatory on E, which a preferred identifier implies
  const implied = (cls, e, what, checks = []) => {
    needsSimple.add(e.p)
    ocAx(e.p, 'rdf:type', e.inv ? 'owl:InverseFunctionalProperty' : 'owl:FunctionalProperty', `${what}: one value per instance`)
    ocAx(cls, 'rdfs:subClassOf', some(e), `${what}: every instance has a value`)
    sh.prop(cls, e, { minCount: 1, maxCount: 1, checks }, `${what}: exactly one value`)
  }
  // the entry keys (formalise, the Constraints tab) of an internal uniqueness
  // constraint, a preferred identifier's "exactly one" and a mandatory role
  const ucKey = (factId, u) => `${factId}:uc:${u.roles.join(',')}`
  const piKeys = (pe, rm, cp) => {
    if (!pe) return [[], []]
    if (pe.constraintType) return [[pe.id], [`${pe.id}:exactlyOne`]]
    const fid = rm ? rm.factId : cp.factId
    return [[ucKey(fid, pe)], [`${fid}:pi:${pe.roles.join(',')}`]]
  }
  // the element that holds a preferred identifier's metadata: its uniqueness constraint
  const piElement = (rm, cp) => {
    if (rm) return (allFacts.find(f => f.id === rm.factId)?.uniqueness ?? []).find(u => u.roles.length === 1 && u.roles[0] === rm.vtRoleIndex) ?? null
    if (cp?.constraintId) return constraints.find(c => c.id === cp.constraintId) ?? null
    if (cp?.factId && cp.identifyingRoleIndices) {
      const key = [...cp.identifyingRoleIndices].sort().join(',')
      return (allFacts.find(f => f.id === cp.factId)?.uniqueness ?? []).find(u => [...u.roles].sort().join(',') === key) ?? null
    }
    return constraints.find(c => c.constraintType === 'uniqueness' && c.isPreferredIdentifier && cp?.factIds && (c.sequences?.[0] ?? []).every(m => cp.factIds.includes(m.factId))) ?? null
  }

  // the property expressions from E of an identifier over roles of binaries
  // ({ factId, from }: the role E plays), or null when one is not a property
  const exprsOf = (parts) => {
    const out = []
    for (const { factId, from } of parts) {
      const fi = info.get(factId)
      if (fi?.mode !== 'property') return null
      out.push(along(fi, from))
    }
    return out
  }
  const identified = new Set()
  const entityKinds = [...ots.filter(o => o.kind === 'entity'), ...objectified.values()]
  for (const e of entityKinds) {
    if (!info.has(e.id) && objectified.has(e.id)) continue
    const cls = iriOf.get(e.id)
    const rm = findRefMode(e, allFacts, allOts)
    const cp = !rm && findCompositePI(e, allFacts, allOts, constraints)
    let parts = null
    if (rm) parts = [{ factId: rm.factId, from: 1 - rm.vtRoleIndex }]
    else if (cp?.factIds) parts = cp.factIds.map((fid, k) => ({ factId: fid, from: cp.entityRoleIndices[k] }))
    else if (cp && cp.factId && (allFacts.find(f => f.id === cp.factId)?.roles.length === 2)) parts = [{ factId: cp.factId, from: cp.entityRoleIndex }]
    if (parts) {
      const exprs = exprsOf(parts)
      if (!exprs) { listed('reifiedId', nameOfPlayer(e.id)); identified.add(e.id); continue }
      const pe = piElement(rm, cp)
      const [keyChecks, oneChecks] = piKeys(pe, rm, cp)
      writeOsKey(cls, exprs, `preferred identifier of ${nameOfPlayer(e.id)}`, pe ? conAnn(pe, pe.id, pe.name, !!pe.constraintType) : [], pe ? shMeta(pe) : null, keyChecks)
      exprs.forEach(x => implied(cls, x, `identifier of ${nameOfPlayer(e.id)}`, oneChecks))
      identified.add(e.id)
    } else if (cp) {
      listed('reifiedId', nameOfPlayer(e.id))
      identified.add(e.id)
    }
  }
  // reified fact types: one node per tuple
  for (const fi of info.values()) {
    if (fi.mode !== 'reified') continue
    const exprs = fi.rho.map((p, i) => ({ p, data: !isClassId(fi.f.roles[i].objectTypeId) }))
    if (fi.objectified && identified.has(fi.f.id)) writeOcKey(fi.cls, exprs, `${lname(fi.cls)}: one node per fact (it has an identifier of its own)`)
    else { writeOsKey(fi.cls, exprs, `${lname(fi.cls)}: one node per fact`); identified.add(fi.f.id) }
  }
  // entity types that inherit an identifier need nothing; the others have none
  const ownPI = (id) => identified.has(id) || (() => { const t = allOts.find(o => o.id === id); return !!t && !!(findRefMode(t, allFacts, allOts) || findCompositePI(t, allFacts, allOts, constraints)) })()
  const inherits = (id, seen = new Set()) => (allSubtypes.some(st => st.subId === id && st.inheritsPreferredIdentifier !== false
    && (ownPI(st.superId) || (!seen.has(st.superId) && inherits(st.superId, new Set([...seen, id]))))))
  for (const o of ots) if (o.kind === 'entity' && !identified.has(o.id) && !inherits(o.id)) listed('noId', o.name)

  // ── roots (O_c) ───────────────────────────────────────────────────────────
  const roots = [
    ...ots.filter(o => o.kind === 'entity' && !supersOf.has(o.id)).map(o => iriOf.get(o.id)),
    ...[...info.values()].filter(fi => fi.mode === 'reified' && !supersOf.has(fi.f.id)).map(fi => fi.cls),
  ]
  if (roots.length > 1) {
    // reused classes are left out of the axiom (the shapes keep them)
    const owlRoots = roots.filter(r => !reusedIris.has(r))
    if (owlRoots.length > 1) ocAxiom(`[] a owl:AllDisjointClasses ; owl:members ${list(owlRoots)} .`, 'the root types are disjoint')
    else if (owlRoots.length < roots.length) unassertedCount++
    sh.rootsDisjoint(roots)
  }
  // closed shapes on the roots, over the properties of each root's hierarchy
  const classIri = (id) => iriOf.get(id) ?? info.get(id)?.cls
  const rootsOf = (id, seen = new Set()) => {
    if (seen.has(id)) return []
    seen.add(id)
    const sups = supersOf.get(id) ?? []
    return sups.length ? [...new Set(sups.flatMap(x => rootsOf(x, seen)))] : [classIri(id)]
  }
  sh.close(roots, rootsOf)

  // ── internal uniqueness ───────────────────────────────────────────────────
  for (const fi of info.values()) {
    const f = fi.f
    for (const u of f.uniqueness ?? []) {
      const roles = [...u.roles].sort((a, b) => a - b)
      if (isDeonticUniqueness(f, u.roles)) continue   // a warning, written from its formula below
      const what = `uniqueness on ${factLabel(f)}`
      const ann = conAnn(u), meta = shMeta(u), checks = [ucKey(f.id, u)]
      curKeys = checks
      if (fi.mode === 'unary' || fi.mode === 'flag') continue
      if (fi.mode === 'property') {
        if (roles.length === 2) continue   // spanning: set semantics
        const r = roles[0]
        const players = f.roles.map(x => x.objectTypeId)
        if (r === fi.subj) {
          needsSimple.add(fi.p)
          ocAx(fi.p, 'rdf:type', 'owl:FunctionalProperty', `${what}: each ${nameOfPlayer(players[fi.subj])} has at most one`, ann)
          sh.prop(iriOf.get(players[fi.subj]), { p: fi.p }, { maxCount: 1, checks }, what, meta)
        } else if (!fi.data) {
          needsSimple.add(fi.p)
          ocAx(fi.p, 'rdf:type', 'owl:InverseFunctionalProperty', `${what}: each ${nameOfPlayer(players[fi.obj])} for at most one`, ann)
          sh.prop(iriOf.get(players[fi.obj]), { p: fi.p, inv: true }, { maxCount: 1, checks }, what, meta)
        }
        else writeOcKey(iriOf.get(players[fi.subj]), [{ p: fi.p, data: true }], `${what}: each ${nameOfPlayer(players[fi.obj])} for at most one (no inverse functional data properties)`, ann, meta, checks)
      } else {
        if (roles.length === f.roles.length) {
          // spanning: the all-roles key, in O_s or O_c already
          continue
        }
        writeOcKey(fi.cls, roles.map(i => ({ p: fi.rho[i], data: !isClassId(f.roles[i].objectTypeId) })), what, ann, meta, checks)
      }
    }
  }

  curKeys = null
  const skipKeys = new Set()   // entry keys noted otherwise, which no shape is written for
  // ── mandatory roles ───────────────────────────────────────────────────────
  for (const fi of info.values()) {
    const f = fi.f
    f.roles.forEach((r, i) => {
      if (!r.mandatory) return
      if (isDeonticMandatory(r)) return   // a warning, written from its formula below
      const what = `mandatory role of ${nameOfPlayer(r.objectTypeId)} in ${factLabel(f)}`
      const checks = [`${f.id}:mand:${i}`]
      curKeys = checks
      if (!isClassId(r.objectTypeId)) {
        listed('valueMandatory', `${nameOfPlayer(r.objectTypeId)} in ${factLabel(f)}`)
        sh.valueMandatory(r.objectTypeId, iriOf.get(r.objectTypeId), fi.mode === 'property' ? fi.p : fi.rho[i], what, checks)
        return
      }
      const cls = iriOf.get(r.objectTypeId)
      const ann = r.mandatoryId ? conAnn({}, r.mandatoryId, r.mandatoryName) : r.mandatoryName ? conAnn({}, null, r.mandatoryName) : []
      const meta = r.mandatoryName ? { name: r.mandatoryName, description: null } : null
      if (fi.mode === 'unary') { ocAx(cls, 'rdfs:subClassOf', fi.cls, what, ann); sh.nodeClass(cls, fi.cls, what, checks) }
      else if (fi.mode === 'flag') {
        ocAx(cls, 'rdfs:subClassOf', `[ a owl:Restriction ; owl:onProperty ${fi.p} ; owl:hasValue true ]`, what, ann)
        sh.core({ name: `Mandatory${pascalName(lname(fi.p))}`, checks, meta, why: what, message: what, targets: [`sh:targetClass ${cls}`], body: [`sh:property [ sh:path ${fi.p} ; sh:hasValue true ]`] })
      }
      else if (fi.mode === 'property') { ocAx(cls, 'rdfs:subClassOf', some(along(fi, i)), what, ann, someLabelled(along(fi, i))); sh.prop(cls, along(fi, i), { minCount: 1, checks }, what, meta) }
      else { ocAx(cls, 'rdfs:subClassOf', some({ p: fi.rho[i], inv: true }, fi.cls), what, ann, someLabelled({ p: fi.rho[i], inv: true }, fi.cls)); sh.prop(cls, { p: fi.rho[i], inv: true }, { minCount: 1, checks }, what, meta) }
    })
  }

  curKeys = null

  // ── external constraints ──────────────────────────────────────────────────
  for (const c of constraints) {
    curKeys = [c.id]
    if (c.constraintType !== 'uniqueness') continue
    if (c.isPreferredIdentifier) continue   // written with the identifiers
    if (c.deontic) continue                 // a warning, written from its formula below
    // over the far roles of binaries from one entity type: HasKey (O_c)
    const seq = (c.sequences ?? [])[0] ?? []
    const parts = []
    let owner = null, ok = seq.length > 0 && !c.untranslatedJoin
    const used = new Set()
    for (const m of seq) {
      const fi = m.kind === 'role' && info.get(m.factId)
      if (!fi || fi.mode !== 'property' || used.has(m.factId)) { ok = false; break }
      used.add(m.factId)
      const from = 1 - m.roleIndex
      const player = fi.f.roles[from].objectTypeId
      if (owner == null) owner = player
      if (owner !== player || !isClassId(player)) { ok = false; break }
      parts.push(along(fi, from))
    }
    if (c.targetObjectTypeId && owner && c.targetObjectTypeId !== owner) ok = false
    if (!ok) continue   // written from its formula below
    writeOcKey(iriOf.get(owner), parts, `external uniqueness over the roles of ${nameOfPlayer(owner)}: an alternate reference scheme`, conAnn(c), shMeta(c), [c.id])
  }

  curKeys = null

  // ── constraints that OWL and SHACL Core say exactly ───────────────────────
  exactConstraints()
  derivationAxioms()
  curKeys = null

  // ── every other constraint: SHACL-SPARQL from its formula ─────────────────
  formulaConstraints()

  // ── the derivation rules as CONSTRUCT queries ─────────────────────────────
  const constructed = []   // the derived elements the file has a query for
  for (const p of templateProblems) warn(`The IRI template of ${otById.has(p.id) ? nameOfAny(p.id) : factLabel(allFacts.find(f => f.id === p.id))} is not used: ${p.text}`)
  const derive = deriveQueries()

  // ── grouped remarks ───────────────────────────────────────────────────────
  const TEMPLATES = [
    ['valueSubtype', 'warn', (l) => `Subtype links between value types are left out (OWL has no such subdatatypes): ${l}.`],
    ['ownId', 'note', (l) => `Subtypes with an identifier of their own (an open point of the design note; their own identifier is written as for any entity type): ${l}.`],
    ['reifiedId', 'warn', (l) => `Preferred identifiers that go through a reified fact type, which HasKey cannot express (residual constraints, not exported yet): ${l}.`],
    ['noId', 'warn', (l) => `No preferred identifier, so no HasKey (fragment condition F1 of the design note): ${l}.`],
    ['outsideOwl', 'note', (l) => `Datatypes outside the OWL 2 datatype map, rdfs:Literal in the ontology and checked by sh:datatype in the shapes: ${l}.`],
    ['noDatatype', 'note', (l) => `Value types without a datatype, written as rdfs:Literal: ${l}.`],
    ['otherDatatype', 'note', (l) => `Datatypes without an OWL counterpart, written as rdfs:Literal: ${l}.`],
    ['valueMandatory', 'note', (l) => `Mandatory roles of value types are in the shapes only (values are not subjects in OWL): ${l}.`],
    ['valueUnary', 'warn', (l) => `Unaries played by value types are left out: ${l}.`],
    ['objectifiedValue', 'note', (l) => `Objectified as value types, written as classes of reified facts like the others: ${l}.`],
    ['deontic', 'note', (l) => `Deontic constraints are SHACL warnings (sh:severity sh:Warning), not part of validity: ${l}.`],
    ['transitiveShapes', 'note', (l) => `Transitive ring constraints on properties that OWL 2 DL wants simple (a cardinality, functionality, disjointness or another ring property on them) are in the shapes only: ${l}.`],
    ['derivationShapes', 'note', (l) => `Derived elements are written like stored ones, so a valid graph holds their facts; shapes check them against their rules (and the CONSTRUCT queries of the .derive.rq file give them): ${l}.`],
    ['chainShapes', 'note', (l) => `Derivation rules that are property chains on properties that OWL 2 DL wants simple are in the shapes only: ${l}.`],
    ['noConstruct', 'note', (l) => `Derivation rules without a CONSTRUCT query in the .derive.rq file: ${l}.`],
    ['notChecked', 'warn', (l) => `Not checked by the shapes: ${l}.`],
  ]
  if (reusedDecls.length) note(`Terms of existing vocabularies, declared by their type only (labels, comments, domains and ranges as ffbm: annotations): ${reusedDecls.join(', ')}.${unassertedCount ? ` ${unassertedCount} axiom${unassertedCount === 1 ? '' : 's'} about them that would change what the vocabulary says ${unassertedCount === 1 ? 'is' : 'are'} not asserted (ffbm:Unasserted, or left to the shapes); the shapes check ${unassertedCount === 1 ? 'it' : 'them'}.` : ''}`)
  if (alignCount) note(`${alignCount} alignment${alignCount === 1 ? '' : 's'} with other ontologies written as OWL axioms (ffbm:alignment); not checked until that ontology is imported.`)
  for (const [key, level, text] of TEMPLATES) {
    const items = lists.get(key)
    if (!items?.length) continue
    const shown = items.length > 12 ? `${items.slice(0, 12).join(', ')} and ${items.length - 12} more` : items.join(', ')
    report.push({ level, text: text(shown) })
  }

  // ── metadata declarations: custom properties and groups ───────────────────
  const TYPE_RANGE = { number: 'xsd:decimal', boolean: 'xsd:boolean' }
  for (const d of propDefs) {
    block(sections_meta, propIri.get(d.id), [['a', 'owl:AnnotationProperty'], ['rdfs:label', turtleString(d.name || 'Property')], ['ffbm:id', turtleString(d.id)],
      ['rdfs:comment', d.description ? turtleString(d.description) : null], ['ffbm:category', d.category ? turtleString(d.category) : null],
      ['ffbm:valueType', turtleString(d.type ?? 'string')],
      ['ffbm:choice', d.type === 'enum' && (d.options ?? []).length ? d.options.map(o => turtleString(o)) : null],
      ['ffbm:default', d.default != null && d.default !== '' ? propLiteral(d, d.default) : null],
      ['rdfs:range', TYPE_RANGE[d.type] ?? null]], 'custom property')
  }
  for (const g of groups) {
    const gi = groupIri.get(g.id)
    if (!usedGroups.has(gi)) continue
    block(sections_meta, gi, [['rdfs:label', turtleString(g.name || 'Group')], ...docPairs(g, g.id)], 'group (its members say ffbm:inGroup; its colours are left out)')
  }
  // the namespaces, when the schema uses more than its default one or the
  // default has an IRI or a description: each a node of its own with its
  // prefix, IRI, label, colour and description, so an import gives them back
  // (an element's namespace is the one whose IRI its own IRI starts with)
  const nsRecords = [...usedNamespaces].map(id => nsById.get(id)).filter(Boolean)
  if (nsRecords.length > 1 || nsRecords.some(n => n.iri || n.description)) {
    sections_meta.push('ffbm:namespacePrefix a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString('The prefix of a namespace of the model, which owns the names of the elements whose IRIs start with its ffbm:namespaceIri.')} .`,
      'ffbm:namespaceIri a owl:AnnotationProperty .',
      'ffbm:colour a owl:AnnotationProperty .',
      'ffbm:defaultNamespace a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString("true on the model's default namespace, the base of this ontology.")} .`, '')
    for (const n of nsRecords) {
      const nsIri = n.id === defaultNsId ? base : prefixIri.get(nsPrefix.get(n.id))
      block(sections_meta, iri(mint(`namespace${pascalName(n.prefix)}`, 'namespace')), [
        ['rdfs:label', turtleString(n.label || n.prefix)], ['ffbm:id', turtleString(n.id)],
        ['ffbm:namespacePrefix', turtleString(n.prefix)], ['ffbm:namespaceIri', turtleString(nsIri)],
        ['ffbm:colour', n.colour ? turtleString(n.colour) : null], ['rdfs:comment', n.description ? turtleString(n.description) : null],
        ['ffbm:defaultNamespace', n.id === defaultNsId ? 'true' : null],
        ['ffbm:vocabulary', bound && n.vocabulary ? 'true' : null],
      ], bound && n.vocabulary ? 'namespace of an existing vocabulary, whose terms the schema reuses' : 'namespace')
    }
    note(`${nsRecords.length} namespace${nsRecords.length > 1 ? 's' : ''}: ${nsRecords.map(n => `${n.prefix} (${n.id === defaultNsId ? base : prefixIri.get(nsPrefix.get(n.id))})`).join(', ')}.`)
  }
  if (propDefs.length) note(`${propDefs.length} custom propert${propDefs.length > 1 ? 'ies are annotation properties' : 'y is an annotation property'}; values on elements are annotations, on constraints annotations of their axioms.`)
  if (usedGroups.size) note(`${usedGroups.size} group${usedGroups.size > 1 ? 's are' : ' is'} written with ffbm:inGroup on ${usedGroups.size > 1 ? 'their' : 'its'} members; colours are left out.`)

  // ── the document ──────────────────────────────────────────────────────────
  const date = new Date().toISOString().slice(0, 10)
  // where each constraint goes (ontology-bound schemas): the choices as
  // given, so an import gives them back, and what could not be done
  const placementLines = []
  if (bound) {
    const as = (v) => Object.entries(placement).filter(([, x]) => x === v).map(([k]) => k).sort()
    const lineOf = (p, ks) => ks.length ? `    ${p} ${ks.map(turtleString).join(', ')} ;` : null
    placementLines.push(...[lineOf('ffbm:owlOnly', as('owl')), lineOf('ffbm:shaclOnly', as('shacl'))].filter(Boolean))
    const nameOfKey = (k) => { const e = entryOf(k); return e ? `${e.kind}${e.subject ? ` (${e.subject})` : ''}` : k }
    const noOwl = as('owl').filter(k => entryOf(k) && ![...owlKeys].some(x => x === k || x.startsWith(`${k}:`)))
    if (noOwl.length) warn(`OWL only was chosen, but no OWL axiom says these constraints, so their shapes still check them: ${noOwl.map(nameOfKey).join('; ')}.`)
    const offKeys = as('owl').filter(k => !noOwl.includes(k) && entryOf(k))
    if (offKeys.length) note(`In OWL only (their shapes are deactivated): ${offKeys.map(nameOfKey).join('; ')}.`)
    const shOnly = as('shacl').filter(k => [...shaclKeys].some(x => x === k || x.startsWith(`${k}:`)))
    if (shOnly.length) note(`In the shapes only (their OWL axioms are left out): ${shOnly.map(nameOfKey).join('; ')}.`)
  }
  // the ontology header (feature 7) and the data namespace (feature 3) of
  // an ontology-bound schema
  const headerLines = []
  let dcterms = false
  if (bound) {
    const h = schema.owl.header ?? {}
    for (const t of headerProblems(h)) warn(t)
    const val = (kind, v) => {
      const t = String(v ?? '').trim()
      if (!t) return null
      if (kind === 'iri' || kind === 'iris') return isAbsoluteIri(t) ? `<${t}>` : null
      if (kind === 'iriOrText') return isAbsoluteIri(t) && !/\s/.test(t) ? `<${t}>` : turtleString(t)
      return turtleString(t)
    }
    for (const [k, , p, kind] of HEADER_FIELDS) {
      const vs = (Array.isArray(h[k]) ? h[k] : [h[k]]).map(v => val(kind, v)).filter(Boolean)
      if (!vs.length) continue
      if (p.startsWith('dcterms:')) dcterms = true
      headerLines.push(`    ${p} ${vs.join(', ')} ;`)
    }
    if (schema.owl.dataNs) headerLines.push(`    ffbm:dataNamespace <${schema.owl.dataNs}> ;`)
  }
  const header = [
    `# ${modelName}: an OWL 2 ontology written by FreeFBM, ${date}.`,
    '#',
    '# The split follows docs/logic/owl-export.tex: axioms annotated ffbm:part "O_s" are',
    '# the structure (subclass links between FBM types, the HasKey axioms that identify',
    '# instances); every other logical axiom is a constraint (O_c). The axioms say what the',
    '# terms mean; which graphs are valid is said by the SHACL shapes written beside this',
    '# file (.shacl.ttl): a graph is valid when it conforms to them.',
    '',
    `@prefix : <${base}> .`,
    '@prefix owl: <http://www.w3.org/2002/07/owl#> .',
    '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
    '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
    '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
    '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .',
    `@prefix ffbm: <${FFBM_NS}> .`,
    ...(dcterms && !prefixIri.has('dcterms') ? ['@prefix dcterms: <http://purl.org/dc/terms/> .'] : []),
    ...[...prefixIri].map(([p, i]) => `@prefix ${p}: <${i}> .`),
    '',
    `<${baseStem}> a owl:Ontology ;`,
    `    rdfs:label ${turtleString(modelName)} ;`,
    `    ffbm:language ${turtleString(baseLang)} ;`,
    ...(bound ? ['    ffbm:ontologyBound true ;', ...placementLines, ...headerLines] : []),
    `    rdfs:comment ${turtleString('Exported from FreeFBM. Valid graphs are those that conform to the SHACL shapes exported with it.')} .`,
    '',
    'ffbm:part a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('"O_s" on an axiom of the structure: subclass links and identifying keys. Unannotated logical axioms are constraints (O_c).')} .`,
    'ffbm:reading a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('A reading of the fact type the element stands for: its text with {i} for the player of role i (numbered from 0), as NORMA writes readings; {i:case} gives the case the slot takes.')} .`,
    'skos:note a owl:AnnotationProperty .',
    'ffbm:inGroup a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('The groups an element or constraint is in.')} .`,
    'ffbm:role a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('A role of a fact type that has no property of its own per role, with its metadata.')} .`,
    'ffbm:roleNumber a owl:AnnotationProperty .',
    'ffbm:player a owl:AnnotationProperty .',
    'ffbm:category a owl:AnnotationProperty .',
    'ffbm:valueType a owl:AnnotationProperty .',
    'ffbm:choice a owl:AnnotationProperty .',
    'ffbm:derived a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('"full" on a fully derived type or fact type (a valid graph holds exactly what its rule derives), "semi" on a semi-derived one (at least that).')} .`,
    'ffbm:derivation a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('The derivation rule of a derived element, as a formula of FBM logic.')} .`,
    'ffbm:language a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('The language of the model, whose labels and readings are its own; the others are translations.')} .`,
    'ffbm:id a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('The FreeFBM id of the element, constraint or subtype link, which the shapes name in ffbm:checks.')} .`,
    'ffbm:subjectRole a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('The role (numbered from 1) whose player is the subject of a property, when it is not role 1.')} .`,
    'ffbm:datatype a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('The FreeFBM datatype of a value type, as profile/datatype.')} .`,
    'ffbm:datatypeParams a owl:AnnotationProperty .',
    'ffbm:ownIdentifier a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString("On a subtype link of an objectified fact type: the subtype keeps an identifier of its own (its facts), not its supertype's.")} .`,
    'ffbm:independent a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('An independent object type: its instances need play no role besides their identification.')} .`,
    ...(bound ? [
      'ffbm:ontologyBound a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString('true when the schema was designed as an ontology: its names, property directions and constraint placement are its own (ffbm:ownName, ffbm:inverse, ffbm:owlOnly, ffbm:shaclOnly).')} .`,
      'ffbm:iriTemplate a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString('The IRI template that names the data nodes of a class: {i} the i-th value of its identifier (from 1), {Name} the value of value type Name; below ffbm:dataNamespace unless an absolute IRI.')} .`,
      'ffbm:dataNamespace a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString('The namespace the data graph names its nodes in, when not <ontology>/data#.')} .`,
      'ffbm:namedIndividuals a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString('true on a class whose instances are the named individuals the ontology lists (reference data): the enumeration of the value range of its reference values.')} .`,
      'ffbm:ownName a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString("true on an element whose IRI the schema chose, not one minted from the element's name.")} .`,
      ...([...info.values()].some(fi => fi.mode === 'flag') ? ['ffbm:encoding a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('"boolean" on a data property that writes a unary fact type: true for the instances that play it, false for the others.')} .`] : []),
      ...(plainRange.size ? ['ffbm:plainDatatype a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('On a value type written without a datatype of its own: the XML Schema type its values have.')} .`,
        'ffbm:rangeType a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('On a property whose range is a plain XML Schema type: the value type of the schema it stands for.')} .`] : []),
      'ffbm:inverse a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString('The inverse property the schema names for a property (declared with owl:inverseOf).')} .`,
      'ffbm:owlOnly a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString('The constraints (by their FreeFBM keys) said by OWL axioms only: the shapes that check them are deactivated.')} .`,
      'ffbm:shaclOnly a owl:AnnotationProperty ;',
      `    rdfs:comment ${turtleString('The constraints (by their FreeFBM keys) said by SHACL shapes only: their OWL axioms are left out.')} .`,
      ...(alignCount ? ['ffbm:alignment a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('On an axiom that aligns an element of the schema with a term of another ontology, the term as the schema writes it. Not checked by the shapes.')} .`] : []),
      ...(reusedDecls.length || (state.namespaces ?? []).some(n => n.vocabulary && usedNamespaces.has(n.id)) ? [
        'ffbm:vocabulary a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('true on a namespace of an existing vocabulary, whose terms the schema reuses as they are.')} .`,
        'ffbm:reused a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString("true on a term of an existing vocabulary that the schema reuses: the schema's labels, comments, domain and range of it are ffbm:label, ffbm:comment, ffbm:domain and ffbm:range, so as not to change what the vocabulary says.")} .`,
        ...['label', 'comment', 'note', 'domain', 'range'].map(x => `ffbm:${x} a owl:AnnotationProperty .`),
        'ffbm:unasserted a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('An axiom about terms of an existing vocabulary that the schema says but does not assert, as Turtle (with the prefixes of this file): asserted, it would change what the vocabulary means. The shapes check it.')} .`,
      ] : []),
    ] : []),
    'ffbm:default a owl:AnnotationProperty ;',
    `    rdfs:comment ${turtleString('The value of a custom property on an element that has none of its own.')} .`,
    '',
  ]
  const part = (title, lines) => lines.length ? [`# ── ${title} ${'─'.repeat(Math.max(3, 70 - title.length))}`, '', ...lines] : []
  const ttl = [
    ...header,
    ...part('Classes: entity types, objectified and reified fact types, unaries', sections.classes),
    ...part('Datatypes: value types', sections.datatypes),
    ...part('Properties: binary fact types and the roles of reified ones', sections.properties),
    ...part('Structure (O_s): subtype links and identifiers', sections.structure),
    ...part('Constraints (O_c)', sections.constraints),
    ...part('Named individuals: reference data', sections.individuals),
    ...part('Alignments with other ontologies (not checked)', sections.alignments),
    ...part('Axioms about terms of existing vocabularies (not asserted)', sections.unasserted),
    ...part('Metadata: custom properties and groups', sections_meta),
  ].join('\n').replace(/\n{3,}/g, '\n\n')

  const shacl = sh.write({ modelName, date, ontology: `<${baseStem}>`, closedGraph, formulaOf: formulaTextOf })
  if (closedGraph) report.push({ level: 'note', text: 'Closed graph: the shapes also refuse every triple outside the schema\'s vocabulary (any other property, a type that is not one of its classes) except labels and comments (rdfs:label, rdfs:comment), so the ontology is consistent with the whole graph.' })
  report.unshift({ level: 'note', text: `${ots.filter(o => o.kind === 'entity').length + objectified.size} entity types and objectified fact types, ${ots.filter(o => o.kind === 'value').length} value types and ${info.size} fact types written; ${ocCount} constraint axioms and ${sh.count() + (closedGraph ? 1 : 0)} shapes. Base IRI ${base}` })
  // the population as a data graph (option data: true for the state's own
  // population, or a population { populations, factPopulations, … })
  let dataGraph = null
  if (data) {
    // the state's own population with its derived elements materialised
    // (a valid graph holds their facts), or the population given
    let pop = data
    if (data === true) {
      pop = canonicalizePopulationData(state)
      if (derivedEls.some(x => x.derivation === 'derived')) {
        const report = { errors: new Map() }
        try { pop = withDerivedPopulations({ ...state, ...pop }, report) } catch (e) { warn(`The derived populations could not be computed (${e.message}); the data graph holds the stored ones only.`) }
        const byReason = new Map()
        for (const [id, msg] of report.errors) byReason.set(msg, [...(byReason.get(msg) ?? []), nameOfAny(id)])
        for (const [msg, names] of byReason) {
          warn(names.length === 1
            ? `The population of ${names[0]} could not be derived (${msg}); the data graph holds its stored one.`
            : `The populations of ${names.length} derived elements could not be derived (${msg}); the data graph holds their stored ones: ${names.join(', ')}.`)
        }
      }
    }
    dataGraph = writePopulationGraph({ base, dataNs, templates, iriOf, info, isClassId, shDatatype, otById, objectified, allSubtypes, allFacts, allOts, identification, prefixIri }, pop)
    for (const t of dataGraph.notes) note(t)
  }
  // how the graph names things, for reading a data graph back (readPopulationGraph)
  const graphContext = { base, dataNs, templates, iriOf, info, isClassId, shDatatype, otById, objectified, allSubtypes, allFacts, allOts, identification, prefixIri, expandIri }
  return { ttl, shacl, report, base, derive, constructed, data: dataGraph?.ttl ?? null, dataUsed: dataGraph?.used ?? null, graphContext }

  // ── the formalised constraints, shape names and messages ──────────────────
  // A constraint's formula as text an import reads back (ffbm:formula):
  // elements named by their IRIs, a link fact type by its fact type's with
  // !il_<i> (formulaText.js)
  function formulaTextOf(key) {
    if (/:(uc|mand|pi):|:exactlyOne$|^disj:|^part:|:il(:|$)|:possible:/.test(key)) return null
    const e = entryOf(key)
    if (!e?.formula) return null
    const home = (fid) => info.get(fid)?.p ?? info.get(fid)?.cls ?? null
    const names = {
      type: (id) => iriOf.get(id) ?? null,
      fact: (fid) => { const m = /^(.*)_il_(\d+)$/.exec(fid); return m ? (home(m[1]) ? `${home(m[1])}!il_${m[2]}` : null) : home(fid) },
    }
    try { return formulaToText(e.formula, names) } catch { return null }
  }
  function formalOf() {
    if (formalOf.done) return formalOf.value
    formalOf.done = true
    const cleared = { ...state, selectedId: null, multiSelectedIds: [], selectedMandatoryDot: null, selectedUniqueness: null,
      selectedInternalFrequency: null, selectedValueRange: null, selectedCardinalityRange: null }
    try { formalOf.value = formalise(cleared, { wholeSchema: true }) } catch (e) {
      warn(`The constraints could not be formalised (${e.message}); only the shapes above are written.`)
      formalOf.value = null
    }
    return formalOf.value
  }
  function shapeName(kind) {
    shapeName.used ??= new Map()
    const stem = pascalName(String(kind).replace(/\(.*?\)/g, ' ')) || 'Constraint'
    const k = (shapeName.used.get(stem) ?? 0) + 1
    shapeName.used.set(stem, k)
    return `${stem}${k}`
  }
  // a constraint's sentence, when the caller can verbalise
  function said_(e) {
    if (!sentence || !e?.formula) return null
    try { return sentence(e.formula, formalOf().ctx) || null } catch { return null }
  }
  // the entries of a derived element's rule (one, or two for a rule with
  // computed roles), with a formula
  function derivationEntries(id) {
    return [`${id}:derivation`, `${id}:derivation:1`, `${id}:derivation:2`].map(entryOf).filter(e => e?.formula)
  }
  function entryOf(key) {
    const f = formalOf()
    if (!f) return null
    entryOf.map ??= new Map([...f.entries, ...(f.implicit?.participation ?? [])].map(e => [e.key, e]))
    return entryOf.map.get(key) ?? null
  }

  // ── constraints that OWL and SHACL Core say exactly ───────────────────────
  // Table tab:constraints of the note: or-constraints, set comparisons and
  // exclusion between single roles of one player (or subtype links of one
  // supertype) and between the role pairs of binaries written as properties,
  // frequencies of one role, value ranges of numbers and lists of strings,
  // and ring constraints that OWL has as property characteristics. Each gets
  // its OWL axioms in O_c (alethic ones only) and, where SHACL Core says it
  // exactly, a Core shape that checks it (ffbm:checks), in place of the
  // SPARQL one; the others keep their SPARQL shape.
  function exactConstraints() {
    const transitive = []   // { p, ann, what }: written at the end, if p stays simple-free
    const coreShape = (key, kind, g, el = null) => {
      const e = entryOf(key)
      if (!e?.formula) return
      sh.core({ name: shapeName(e.kind ?? kind), checks: [key], meta: el ? shMeta(el) : null, why: `${e.kind}${e.subject ? `: ${e.subject}` : ''}`,
        message: said_(e) ?? `${e.kind}${e.subject ? `: ${e.subject}` : ''}`, ...g })
    }
    const chk = (key) => ` ; ffbm:checks ${turtleString(key)}`

    // a role (sequence member) as something its player does, or null
    const roleOf = (m) => {
      if (m?.kind !== 'role') return null
      const fi = info.get(m.factId)
      const r = fi?.f.roles[m.roleIndex]
      if (!r || !isClassId(r.objectTypeId)) return null
      const player = r.objectTypeId
      if (fi.mode === 'flag') return null   // a flag's Core forms would test only that it has a value
      if (fi.mode === 'unary') return { player, cx: fi.cls, cls: fi.cls, target: `sh:targetClass ${fi.cls}` }
      const e = fi.mode === 'property' ? along(fi, m.roleIndex) : { p: fi.rho[m.roleIndex], inv: true, data: false }
      const filler = fi.mode === 'reified' ? fi.cls : undefined
      const path = e.inv ? `[ sh:inversePath ${e.p} ]` : e.p
      return { player, e, cx: { body: someBody(e, filler) }, path, target: e.inv ? `sh:targetObjectsOf ${e.p}` : `sh:targetSubjectsOf ${e.p}` }
    }
    // a subtype link as a member: being an instance of the subtype
    const subtypeOf = (m) => {
      if (m?.kind !== 'subtype') return null
      const st = allSubtypes.find(x => x.id === m.subtypeId)
      if (!st || !(supersOf.get(st.subId) ?? []).includes(st.superId)) return null
      const cls = classIri(st.subId)
      return cls ? { player: st.superId, cx: cls, cls, target: `sh:targetClass ${cls}` } : null
    }
    const memberOf = (m) => roleOf(m) ?? subtypeOf(m)
    // SHACL Core: the focus plays the member, or does not
    const has = (x, key) => x.path ? `sh:property [ sh:path ${x.path} ; sh:minCount 1${chk(key)} ]` : `sh:class ${x.cls}`
    const hasNot = (x, key) => x.path ? `sh:property [ sh:path ${x.path} ; sh:maxCount 0${chk(key)} ]` : `sh:not [ sh:class ${x.cls} ]`

    // A sequence's query is the plain one: one fact atom of the members' fact
    // type (and atoms of its players), or the subtype link alone.
    const plain = (c, i) => {
      const seq = c.sequences?.[i] ?? []
      const q = c.queries?.[i]
      if (!q) return true
      if (q.body) return false
      const atoms = q.atoms ?? []
      const roles = seq.filter(m => m.kind === 'role'), links = seq.filter(m => m.kind === 'subtype')
      if (atoms.some(a => !['fact', 'objectType', 'subtype'].includes(a.kind))) return false
      const facts = atoms.filter(a => a.kind === 'fact'), subs = atoms.filter(a => a.kind === 'subtype')
      if (roles.length) {
        if (links.length || subs.length || facts.length !== 1 || roles.some(m => m.factId !== facts[0].originalId)) return false
        const f = allFacts.find(x => x.id === facts[0].originalId)
        const players = new Set((f?.roles ?? []).map(r => r.objectTypeId))
        return atoms.every(a => a.kind !== 'objectType' || players.has(a.originalId))
      }
      if (links.length !== 1 || facts.length || subs.length !== 1 || subs[0].originalId !== links[0].subtypeId) return false
      const st = allSubtypes.find(x => x.id === links[0].subtypeId)
      return atoms.every(a => a.kind !== 'objectType' || a.originalId === st?.subId || a.originalId === st?.superId)
    }

    // ── external constraints ────────────────────────────────────────────────
    for (const c of constraints) {
      const kind = c.constraintType
      curKeys = [c.id]
      if (!['inclusiveOr', 'exclusiveOr', 'exclusion', 'equality', 'subset', 'ring'].includes(kind)) continue
      if (c.untranslatedJoin) continue
      const seqs = c.sequences ?? []
      if (!seqs.length || seqs.some((_, i) => !plain(c, i))) continue
      const ann = conAnn(c)
      const owl = !c.deontic
      const what = `${kind}${c.name ? ` ${c.name}` : ''}`

      if (kind === 'ring') { ring(c, seqs[0], ann); continue }
      if (!entryOf(c.id)?.formula) continue   // no formula yet (a sequence without a query)

      // single members of one player
      if (seqs.every(sq => sq.length === 1)) {
        const xs = seqs.map(sq => memberOf(sq[0]))
        if (xs.some(x => !x)) continue
        const A = xs[0].player
        if (xs.some(x => x.player !== A)) continue
        if ((kind === 'inclusiveOr' || kind === 'exclusiveOr') && c.targetObjectTypeId && c.targetObjectTypeId !== A) continue
        const Acls = classIri(A)
        if (!Acls) continue
        if (kind === 'inclusiveOr' || kind === 'exclusiveOr') {
          if (owl) {
            ocExpr(Acls, 'rdfs:subClassOf', xs.length === 1 ? xs[0].cx : { body: `a owl:Class ; owl:unionOf ( ${xs.map(x => inlineOf(x.cx)).join(' ')} )` },
              `${kind === 'inclusiveOr' ? 'inclusive-or' : 'exclusive-or'} on ${nameOfPlayer(A)}: every instance is in one of these`, ann)
            if (kind === 'exclusiveOr') disjoint(xs.map(x => x.cx), `exclusive-or on ${nameOfPlayer(A)}: no instance is in two of these`, ann)
          }
          if (!c.deontic) coreShape(c.id, kind, { targets: [`sh:targetClass ${Acls}`],
            body: [`${kind === 'inclusiveOr' ? 'sh:or' : 'sh:xone'} ( ${xs.map(x => `[ ${has(x, c.id)} ]`).join(' ')} )`] }, c)
        } else if (kind === 'exclusion') {
          if (owl) disjoint(xs.map(x => x.cx), `exclusion: no ${nameOfPlayer(A)} plays two of these`, ann)
          if (!c.deontic) xs.slice(0, -1).forEach((x, i) => coreShape(c.id, kind, { targets: [x.target],
            body: xs.slice(i + 1).map(y => hasNot(y, c.id)) }, c))
        } else if (kind === 'equality') {
          if (owl) for (let i = 1; i < xs.length; i++) ocExpr(xs[i - 1].cx, 'owl:equivalentClass', xs[i].cx, `equality: the players of these roles are the same`, ann)
          if (!c.deontic) xs.forEach((x, i) => coreShape(c.id, kind, { targets: [x.target], body: xs.filter((_, j) => j !== i).map(y => has(y, c.id)) }, c))
        } else if (kind === 'subset' && xs.length === 2) {
          if (owl) ocExpr(xs[0].cx, 'rdfs:subClassOf', xs[1].cx, 'subset: a player of the first role plays the second', ann)
          if (!c.deontic) coreShape(c.id, kind, { targets: [xs[0].target], body: [has(xs[1], c.id)] }, c)
        }
        continue
      }

      // role pairs of binaries written as properties, with the same players
      if (seqs.every(sq => sq.length === 2)) {
        const es = seqs.map(sq => {
          if (sq.some(m => m.kind !== 'role') || sq[0].factId !== sq[1].factId || sq[0].roleIndex === sq[1].roleIndex) return null
          const fi = info.get(sq[0].factId)
          if (fi?.mode !== 'property') return null
          const e = along(fi, sq[0].roleIndex)
          if (e.inv && fi.data) return null
          return { e, from: fi.f.roles[sq[0].roleIndex].objectTypeId, to: fi.f.roles[sq[1].roleIndex].objectTypeId, data: fi.data }
        })
        if (es.some(x => !x) || es.some(x => x.from !== es[0].from || x.to !== es[0].to || x.data !== es[0].data)) continue
        const data = es[0].data
        if (data && es.some(x => x.e.inv)) continue
        const P = (x) => expr(x.e)
        if (owl) {
          if (kind === 'subset' && es.length === 2) { ocExpr(P(es[0]), 'rdfs:subPropertyOf', P(es[1]), 'subset: every pair of the first is one of the second', ann); subProp(es[0].e.p, es[1].e.p) }
          else if (kind === 'equality') es.slice(1).forEach((x, i) => { ocExpr(P(es[i]), 'owl:equivalentProperty', P(x), 'equality: the same pairs', ann); subProp(es[i].e.p, x.e.p); subProp(x.e.p, es[i].e.p) })
          else if (kind === 'exclusion') {
            for (const x of es) needsSimple.add(x.e.p)
            if (es.length === 2) ocExpr(P(es[0]), 'owl:propertyDisjointWith', P(es[1]), 'exclusion: no pair in both', ann)
            else ocNode(`a owl:AllDisjointProperties ; owl:members ( ${es.map(P).join(' ')} )`, 'exclusion: no pair in two of these', ann)
          }
        }
        if (!c.deontic && (kind === 'equality' || kind === 'exclusion')) {
          // sh:equals / sh:disjoint compare the values of a path with those of a property
          for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
            let a = es[i].e, b = es[j].e
            if (a.inv && b.inv) { a = { ...a, inv: false }; b = { ...b, inv: false } }
            if (b.inv) [a, b] = [b, a]
            const path = a.inv ? `[ sh:inversePath ${a.p} ]` : a.p
            coreShape(c.id, kind, { targets: [a.inv ? `sh:targetObjectsOf ${a.p}` : `sh:targetSubjectsOf ${a.p}`, `sh:targetSubjectsOf ${b.p}`],
              body: [`sh:property [ sh:path ${path} ; ${kind === 'equality' ? 'sh:equals' : 'sh:disjoint'} ${b.p}${chk(c.id)} ]`] }, c)
          }
        }
      }
    }

    // ── ring constraints as property characteristics (OWL only) ─────────────
    function ring(c, seq, ann) {
      if (c.deontic || seq.length !== 2 || seq.some(m => m.kind !== 'role') || seq[0].factId !== seq[1].factId || seq[0].roleIndex === seq[1].roleIndex) return
      const fi = info.get(seq[0].factId)
      if (fi?.mode !== 'property' || fi.data) return
      const e = along(fi, seq[0].roleIndex)
      for (const rt of c.ringTypes ?? []) {
        if (!entryOf(`${c.id}:${rt}`)?.formula) continue
        const what = `ring constraint (${rt}) on ${factLabel(fi.f)}`
        curKeys = [`${c.id}:${rt}`]
        if (rt === 'irreflexive') { needsSimple.add(fi.p); ocAx(fi.p, 'rdf:type', 'owl:IrreflexiveProperty', what, ann) }
        else if (rt === 'asymmetric') { needsSimple.add(fi.p); ocAx(fi.p, 'rdf:type', 'owl:AsymmetricProperty', what, ann) }
        else if (rt === 'symmetric') ocAx(fi.p, 'rdf:type', 'owl:SymmetricProperty', what, ann)
        else if (rt === 'transitive') transitive.push({ p: fi.p, ann, what, keys: curKeys })
        else if (rt === 'reflexive') {
          needsSimple.add(fi.p)
          ocExpr({ body: someBody(e) }, 'rdfs:subClassOf', { body: `a owl:Restriction ; owl:onProperty ${fi.p} ; owl:hasSelf true` }, `${what}: whoever plays the first role is related to itself`, ann)
        }
      }
    }

    // pairwise disjoint class expressions
    function disjoint(cxs, comment, ann) {
      if (cxs.length === 2) ocExpr(cxs[0], 'owl:disjointWith', cxs[1], comment, ann)
      else if (cxs.length > 2) ocNode(`a owl:AllDisjointClasses ; owl:members ( ${cxs.map(inlineOf).join(' ')} )`, comment, ann)
    }

    // ── frequencies of one role ─────────────────────────────────────────────
    for (const fi of info.values()) {
      if (fi.mode === 'unary' || fi.mode === 'flag') continue
      for (const fr of fi.f.internalFrequency ?? []) {
        if ((fr.roles ?? []).length !== 1 || (fr.range ?? []).length !== 1) continue
        const i = fr.roles[0]
        const x = roleOf({ kind: 'role', factId: fi.f.id, roleIndex: i })
        if (!x) continue
        const r = fr.range[0]
        const int = (v) => /^\d+$/.test(String(v ?? '').trim()) ? Number(String(v).trim()) : null
        let lo = 1, hi = null
        if (r.type === 'single') lo = hi = int(r.value)
        else {
          if (r.type !== 'upper' && !open(r.lower)) lo = int(r.lower)
          if (r.type !== 'lower' && !open(r.upper)) hi = int(r.upper)
          if (r.lowerOpen && lo != null) lo++
          if (r.upperOpen && hi != null) hi--
        }
        if (lo == null || (r.type === 'single' && hi == null) || (hi != null && hi < Math.max(lo, 1))) continue
        lo = Math.max(lo, 1)
        if (lo === 1 && hi == null) continue
        const key = `${fi.f.id}:freq:${fr.id}`
        curKeys = [key]
        if (!entryOf(key)?.formula) continue
        const A = classIri(x.player)
        const what = `frequency ${lo}${hi == null ? '+' : hi === lo ? '' : `..${hi}`} on ${factLabel(fi.f)}`
        const ann = conAnn(fr)
        if (!fr.deontic) {
          needsSimple.add(x.e.p)
          const card = (k, n) => ({ body: `a owl:Restriction ; owl:onProperty ${expr(x.e)} ; ${k} "${n}"^^xsd:nonNegativeInteger` })
          if (lo > 1) ocExpr(x.cx, 'rdfs:subClassOf', card('owl:minCardinality', lo), `${what}: a player plays it at least ${lo} times`, ann)
          if (hi != null) ocExpr(A, 'rdfs:subClassOf', card('owl:maxCardinality', hi), `${what}: at most ${hi} times`, ann)
          const counts = `sh:path ${x.path}${lo > 1 ? ` ; sh:minCount ${lo}` : ''}${hi != null ? ` ; sh:maxCount ${hi}` : ''}`
          coreShape(key, 'Frequency', { targets: [`sh:targetClass ${A}`],
            body: [lo > 1 ? `sh:or ( [ sh:property [ sh:path ${x.path} ; sh:maxCount 0 ] ] [ sh:property [ ${counts} ] ] )` : `sh:property [ ${counts}${chk(key)} ]`] }, fr)
        }
      }
    }

    // ── value ranges ────────────────────────────────────────────────────────
    const valueProps = new Map()   // value type id → the properties into it
    for (const fi of info.values()) {
      if (fi.mode === 'property' && fi.data) { const v = fi.f.roles[fi.obj].objectTypeId; valueProps.set(v, [...(valueProps.get(v) ?? []), fi.p]) }
      if (fi.mode === 'reified') fi.f.roles.forEach((r, i) => { if (isValueId(r.objectTypeId)) valueProps.set(r.objectTypeId, [...(valueProps.get(r.objectTypeId) ?? []), fi.rho[i]]) })
    }
    for (const o of ots) {
      if (o.kind !== 'value' || o.valueRangeDeontic || !o.valueRange?.length) continue
      const parts = rangeParts(o.valueRange, shDatatype.get(o.id))
      const props = valueProps.get(o.id) ?? []
      if (!parts || !props.length) continue
      coreShape(`${o.id}:vr`, 'Value range', { targets: [`sh:targetObjectsOf ${props.join(', ')}`], body: shRange(parts, shDatatype.get(o.id)) }, o)
    }
    for (const fi of info.values()) {
      fi.f.roles.forEach((r, i) => {
        if (r.valueRangeDeontic || !r.valueRange?.length || !isValueId(r.objectTypeId)) return
        const dt = shDatatype.get(r.objectTypeId)
        const parts = rangeParts(r.valueRange, dt)
        if (!parts || !entryOf(`${fi.f.id}:vr:${i}`)?.formula) return
        curKeys = [`${fi.f.id}:vr:${i}`]
        let subject, p
        if (fi.mode === 'property' && fi.data && i === fi.obj) { subject = classIri(fi.f.roles[fi.subj].objectTypeId); p = fi.p }
        else if (fi.mode === 'reified') { subject = fi.cls; p = fi.rho[i] }
        else return
        if (DATATYPE_OWL.has(dt)) ocExpr(subject, 'rdfs:subClassOf', { body: `a owl:Restriction ; owl:onProperty ${p} ; owl:allValuesFrom ${owlRange(parts, dt)}` },
          `value range of role ${i + 1} of ${factLabel(fi.f)}`, conAnn({}, null, r.valueRangeName))
        coreShape(`${fi.f.id}:vr:${i}`, 'Value range', { targets: [`sh:targetObjectsOf ${p}`], body: shRange(parts, dt) })
      })
    }

    // ── texts with their language (feature 6) ────────────────────────────────
    // Formula constraints of SHACL's two language components, about one data
    // property's values: at most one per language (sh:uniqueLang)
    //   ∀x ∀v ∀w (F(x, v) ∧ F(x, w) ∧ lang(v) ≈ lang(w) → v ≈ w)
    // and in one of a list of languages (sh:languageIn)
    //   ∀x ∀v (F(x, v) → langMatches(lang(v), 'en') ∨ …)
    for (const c of constraints) {
      if (c.constraintType !== 'formula') continue
      const e = entryOf(c.id)
      if (!e?.formula || e.formula.t === 'obligatory') continue
      const r = languageShape(e.formula)
      if (!r) continue
      coreShape(c.id, 'Formula constraint', { targets: [`sh:targetSubjectsOf ${r.p}`], body: [`sh:property [ sh:path ${r.p} ; ${r.body} ]`] }, c)
    }

    // ── named individuals: reference data (feature 8) ────────────────────────
    for (const o of ots) {
      const ind = individualsOf(o)
      if (!ind) continue
      if (!ind.values) { warn(`${o.name}: its instances are not written as named individuals: ${ind.why}.`); continue }
      const cls = classIri(o.id)
      const fi = info.get(ind.factId)
      const dt = shDatatype.get(ind.vtId) ?? 'xsd:string'
      const iris = ind.values.map(v => `<${nodeIri(templates.get(o.id) ?? null, dataNs, cls, [v])}>`)
      if (new Set(iris).size < iris.length) { warn(`${o.name}: two of its named individuals get the same IRI from its template, so they are not written.`); continue }
      const lit = (v) => dt === 'xsd:string' || dt === 'rdfs:Literal' ? turtleString(v) : dt === 'rdf:langString' ? langLiteral(v) : `${turtleString(v)}^^${dt}`
      ind.values.forEach((v, i) => {
        sections.individuals.push(`${iris[i]} a owl:NamedIndividual , ${cls} ;`,
          ...(fi?.mode === 'property' ? [`    ${fi.p} ${lit(v)} ;`] : []),
          `    rdfs:label ${turtleString(v)} .`)
      })
      sections.individuals.push(`[] a owl:AllDifferent ; owl:distinctMembers ( ${iris.join(' ')} ) .`, '')
      const used = new Set((state.populations?.[o.id] ?? []).map(String))
      const unused = ind.values.filter(v => !used.has(v))
      note(`${o.name}: ${ind.values.length} named individual${ind.values.length === 1 ? '' : 's'} (reference data)${unused.length ? `; not in the population: ${unused.join(', ')}` : ''}.`)
      curKeys = [ind.key]
      ocExpr(cls, 'owl:equivalentClass', { body: `a owl:Class ; owl:oneOf ( ${iris.join(' ')} )` },
        `${o.name} is the enumeration of its named individuals`, [['ffbm:namedIndividuals', 'true']])
      coreShape(ind.key, 'Value range', { targets: [`sh:targetClass ${cls}`], body: [`sh:in ( ${iris.join(' ')} )`] }, o)
    }

    // ── transitive rings: only on properties that may stay non-simple ───────
    for (const t of transitive) {
      if (reaches(t.p)) { listed('transitiveShapes', t.what); continue }
      curKeys = t.keys
      if (placeOf(t.keys[0]) === 'shacl') { shaclKeys.add(t.keys[0]); continue }
      nonSimple.add(t.p)
      ocAx(t.p, 'rdf:type', 'owl:TransitiveProperty', t.what, t.ann)
    }
  }
  // whether p, or a property it is a subproperty of, must be simple
  function reaches(p, seen = new Set()) {
    if (needsSimple.has(p)) return true
    seen.add(p)
    return [...(superProps.get(p) ?? [])].some(q => !seen.has(q) && reaches(q, seen))
  }

  // ── derivation rules that OWL says exactly ────────────────────────────────
  // (the note's section sec:derived) A derived subtype whose rule is a
  // conjunction of its supertypes, other types, unaries and roles played
  // (∃y F(x, y)) is a class expression: EquivalentClasses (fully derived) or
  // SubClassOf from the expression (semi-derived). A derived binary written
  // as a property whose rule is one binary (a copy, either way round) or a
  // join of two (∃y (P(a, y) ∧ Q(y, b))) gets SubObjectPropertyOf from that
  // property or property chain: a chain says one direction only, which is
  // all a semi-derived rule says; the shapes check the other. A chain makes
  // its property composite, so it is left out when that property must be
  // simple, and so are chains over composite properties (OWL 2 DL's
  // regularity).
  function derivationAxioms() {
    const composite = new Set()
    for (const x of derivedEls) {
      const e = derivationEntries(x.id)
      if (e.length !== 1 || e[0].formula.t !== 'forall') continue
      curKeys = [e[0].key]
      const f = e[0].formula
      const full = x.derivation === 'derived'
      let head, cond
      if (f.body.t === 'iff' && full) [head, cond] = [f.body.left, f.body.right]
      else if (f.body.t === 'implies' && !full) [cond, head] = [f.body.left, f.body.right]
      else continue
      const ann = [["rdfs:label", turtleString(`${full ? "derivation" : "semi-derivation"} rule of ${otById.has(x.id) ? baseName(x) : factLabel(x)}`)]]
      const what = `${full ? 'derivation' : 'semi-derivation'} rule of ${otById.has(x.id) ? baseName(x) : factLabel(x)}`
      if (otById.has(x.id) && head.t === 'type' && head.typeId === x.id && f.vars.length === 1) {
        const exprs = classExpressions(f.vars[0], cond)
        if (!exprs) continue
        const cls = iriOf.get(x.id)
        const items = [...new Set([...(f.vars[0].typeIds ?? [f.vars[0].typeId]).map(t => iriOf.get(t)), ...exprs])]
        const ex = items.length === 1 ? items[0] : { body: `a owl:Class ; owl:intersectionOf ( ${items.join(' ')} )` }
        if (full) ocExpr(cls, 'owl:equivalentClass', ex, what, ann)
        else ocExpr(ex, 'rdfs:subClassOf', cls, what, ann)
        continue
      }
      const fi = info.get(x.id)
      if (fi?.mode !== 'property' || head.t !== 'fact' || head.factId !== x.id) continue
      const a = head.args[fi.subj], b = head.args[fi.obj]
      const path = propertyPath(cond, a, b, f.vars, fi.data)
      if (!path || path.some(p => p.p === fi.p || composite.has(p.p))) continue
      if (path.length === 1) {
        if (path[0].inv && fi.data) continue
        if (nonSimple.has(path[0].p) && reaches(fi.p)) continue
        ocExpr(path[0].inv ? { body: `owl:inverseOf ${path[0].p}` } : path[0].p, 'rdfs:subPropertyOf', fi.p, what, ann)
        subProp(path[0].p, fi.p)
      } else {
        if (reaches(fi.p)) { listed('chainShapes', what); continue }
        composite.add(fi.p); nonSimple.add(fi.p)
        ocExpr(fi.p, 'owl:propertyChainAxiom', { list: path.map(expr) }, what, ann)
      }
    }
  }
  // the class expressions of a rule's condition about x: types, unaries and
  // roles x plays (∃y F(x, y) with y used nowhere else), or null
  function classExpressions(x, cond) {
    const parts = [], bound = []
    const take = (g) => {
      if (g.t === 'and') return g.args.every(take)
      if (g.t === 'exists') { bound.push(...g.vars); return take(g.body) }
      if (g.t === 'true') return true
      if (g.t === 'type' || g.t === 'fact') { parts.push(g); return true }
      return false
    }
    if (!take(cond)) return null
    const uses = (v) => parts.filter(p => p.t === 'type' ? p.arg === v : p.args.includes(v)).length
    if (bound.some(v => uses(v) !== 1)) return null
    const out = []
    for (const p of parts) {
      if (p.t === 'type') { if (p.arg !== x || !iriOf.has(p.typeId) || !isClassId(p.typeId)) return null; out.push(iriOf.get(p.typeId)); continue }
      const fi = info.get(p.factId)
      if (!fi || p.args.filter(v => v === x).length !== 1) return null
      const i = p.args.indexOf(x)
      if (p.args.some((v, j) => j !== i && !bound.includes(v))) return null
      if (fi.mode === 'unary') { out.push(fi.cls); continue }
      if (fi.mode === 'flag') { out.push(`[ a owl:Restriction ; owl:onProperty ${fi.p} ; owl:hasValue true ]`); continue }
      if (fi.mode === 'property') {
        const y = p.args[1 - i]
        const player = fi.f.roles[1 - i].objectTypeId
        const filler = y.typeId !== player && isClassId(y.typeId) ? iriOf.get(y.typeId) : undefined
        if (y.typeId !== player && !filler) return null
        out.push(some(along(fi, i), filler))
        continue
      }
      // a reified fact: x is the value of its role i on some node of the class
      out.push(some({ p: fi.rho[i], inv: true, data: false }, fi.cls))
    }
    return out
  }
  // a condition that is one binary from a to b, or a join of two through ∃y,
  // as property expressions along the path, or null
  function propertyPath(cond, a, b, vars, data) {
    const step = (atom, from, to) => {
      const fi = info.get(atom?.factId)
      if (atom?.t !== 'fact' || fi?.mode !== 'property' || atom.args.length !== 2) return null
      const i = atom.args.indexOf(from)
      if (i < 0 || atom.args[1 - i] !== to || from === to) return null
      return along(fi, i)
    }
    if (cond.t === 'fact') { const s = step(cond, a, b); return s && s.data === data ? [s] : null }
    if (data || cond.t !== 'exists' || cond.vars.length !== 1 || cond.body.t !== 'and' || cond.body.args.length !== 2) return null
    const y = cond.vars[0]
    const [g, h] = cond.body.args
    for (const [p, q] of [[g, h], [h, g]]) {
      const s1 = step(p, a, y), s2 = step(q, y, b)
      if (s1 && s2 && !s1.data && !s2.data) return [s1, s2]
    }
    return null
  }

  // ── constraints written from their formulas ───────────────────────────────
  // Every constraint of the schema that the shapes above do not check yet
  // (formalise's entries and the implicit participation of types that are
  // not independent) gets a SHACL-SPARQL shape from its formula. Subtype
  // links, the roots' disjointness and the link fact types of reified fact
  // types are structure, checked above without a constraint key; derivation
  // rules are stage 4.
  // the export's vocabulary, for writing formulas as SPARQL (formulaSparql.js)
  function sparqlCtx() {
    if (sparqlCtx.value) return sparqlCtx.value
    const XSD = 'http://www.w3.org/2001/XMLSchema#'
    const fullIri = (t) => t.startsWith('xsd:') ? `<${XSD}${t.slice(4)}>` : t.startsWith('rdf:') ? `<http://www.w3.org/1999/02/22-rdf-syntax-ns#${t.slice(4)}>`
      : expandIri(t) ? `<${expandIri(t)}>` : t
    const valueProps = new Map()
    for (const fi of info.values()) {
      if (fi.mode === 'property' && fi.data) { const v = fi.f.roles[fi.obj].objectTypeId; valueProps.set(v, [...(valueProps.get(v) ?? []), fi.p]) }
      if (fi.mode === 'reified') fi.f.roles.forEach((r, i) => { if (isValueId(r.objectTypeId)) valueProps.set(r.objectTypeId, [...(valueProps.get(r.objectTypeId) ?? []), fi.rho[i]]) })
    }
    const supers = new Map()
    for (const st of allSubtypes) supers.set(st.subId, [...(supers.get(st.subId) ?? []), st.superId])
    const below = (a, b, seen = new Set()) => {
      if (a == null) return false
      if (a === b) return true
      if (seen.has(a)) return false
      seen.add(a)
      return (supers.get(a) ?? []).some(x => below(x, b, seen))
    }
    const ctx = {
      full: fullIri,
      classOf: (id) => (otById.get(id)?.kind === 'entity' || (objectified.has(id) && info.has(id))) ? iriOf.get(id) : null,
      valueProps: (id) => isValueId(id) ? (valueProps.get(id) ?? []) : null,
      datatype: (id) => shDatatype.get(id) ?? null,
      fact: (id) => { const fi = info.get(id); return fi ? { ...fi, players: fi.f.roles.map(r => r.objectTypeId) } : null },
      below,
    }
    sparqlCtx.value = ctx
    return ctx
  }
  // ── the CONSTRUCT queries of the derivation rules (.derive.rq) ───────────
  // One CONSTRUCT per derived element, from its rule's formula: the
  // direction ∀x̄ (φ → D(x̄)) gives the template D(x̄) and the condition φ; a
  // computed role's value is BIND from its term (y ≈ t), and a type derived
  // through its reference values gets the IRI the data graph names it by.
  // The queries are in the order their rules read each other; a rule that
  // reads itself (positive self-reference) is run again until it adds
  // nothing.
  function deriveQueries() {
    const ctx = sparqlCtx()
    const out = []
    const failed = []
    const elements = derivedEls.filter(x => derivationEntries(x.id).length)
    const reads = new Map()
    const collect = (f, acc) => {
      if (!f || typeof f !== 'object') return acc
      if (f.t === 'fact') acc.add(String(f.factId).replace(/_il_\d+$/, ''))
      if (f.t === 'type') acc.add(f.typeId)
      for (const v of Object.values(f)) if (v && typeof v === 'object') Array.isArray(v) ? v.forEach(x => collect(x, acc)) : collect(v, acc)
      return acc
    }
    // what a rule reads: the atoms of its condition (its formulas without the head)
    const specs = new Map()
    for (const x of elements) {
      try { specs.set(x.id, constructSpec(x)) } catch (err) { if (!(err instanceof Unsupported)) throw err; specs.set(x.id, err) }
      const sp = specs.get(x.id)
      reads.set(x.id, collect(sp instanceof Error ? derivationEntries(x.id).map(e => e.formula) : [sp.cond, sp.binds.map(b => b.term)], new Set()))
    }
    // dependency order: what a rule reads first
    const order = [], seen = new Set()
    const visit = (x, stack = new Set()) => {
      if (seen.has(x.id) || stack.has(x.id)) return
      stack.add(x.id)
      for (const y of elements) if (y.id !== x.id && reads.get(x.id).has(y.id)) visit(y, stack)
      seen.add(x.id); order.push(x)
    }
    elements.forEach(x => visit(x))
    for (const x of order) {
      const name = otById.has(x.id) ? baseName(x) : factLabel(x)
      try {
        const spec = specs.get(x.id)
        if (spec instanceof Error) throw spec
        const q = constructQuery(spec, ctx)
        const self = reads.get(x.id).has(x.id)
        constructed.push(x.id)
        out.push(`# ${x.derivation === 'derived' ? 'Fully derived' : 'Semi-derived'}: ${name}${self ? ' (reads itself: run it again until it adds nothing)' : ''}`, q, '')
      } catch (err) {
        if (!(err instanceof Unsupported)) throw err
        failed.push(`${name} (${err.message})`)
      }
    }
    for (const f of failed) listed('noConstruct', f)
    if (!out.length) return null
    return [
      `# ${modelName}: the derivation rules as SPARQL CONSTRUCT queries, written by FreeFBM.`,
      '#',
      '# A valid graph holds the facts of derived elements. Run these queries in order on a',
      '# graph that leaves them out, each on the graph and the results of the ones before it,',
      '# and add what they construct; the shapes then check the whole graph. Facts of reified',
      '# fact types are constructed as blank nodes.',
      '',
      ...[...SPARQL_PREFIXES].map(([p, i]) => `PREFIX ${p}: <${i}>`),
      `PREFIX : <${base}>`,
      ...[...prefixIri].map(([p, i]) => `PREFIX ${p}: <${i}>`),
      `PREFIX data: <${dataNs}>`,
      '',
      ...out,
    ].join('\n')

    // the CONSTRUCT of one element, from its rule's entries
    function constructSpec(x) {
      const es = derivationEntries(x.id)
      const f = es[0].formula
      if (f.t !== 'forall') throw new Unsupported('a rule that is not ∀x̄ (… ↔ …)')
      let cond, head
      if (f.body.t === 'iff') [head, cond] = [f.body.left, f.body.right]
      else if (f.body.t === 'implies') [cond, head] = [f.body.left, f.body.right]
      else [cond, head] = [null, f.body]
      const vars = [...f.vars]
      const binds = [], mint = []
      let atoms = []
      const take = (g) => {
        if (g.t === 'and') { g.args.forEach(take); return }
        if (g.t === 'fact' || g.t === 'type') { atoms.push(g); return }
        if (g.t === 'vcmp' && g.op === '≈' && g.left?.typeId && !g.left.t) { binds.push({ v: g.left, term: g.right }); return }
        if (g.t === 'true') return
        throw new Unsupported(`a rule whose head is ${g.t}`)
      }
      if (head.t === 'exists') {
        take(head.body)
        const ys = head.vars
        // a type derived through its reference values: ∃e ident(e, ā)
        if (otById.has(x.id) && ys.length === 1 && isClassId(ys[0].typeId) && !binds.length) {
          const e = ys[0]
          const ref = referenceParts(x.id, state) ?? []
          if (ref.some(p => !isValueId(p.typeId))) throw new Unsupported('a composite reference scheme with an entity part')
          const parts = ref.map(p => atoms.find(a => a.t === 'fact' && a.factId === p.factId)?.args[p.roleIndex])
          if (!parts.length || parts.some(v => !v)) throw new Unsupported('a reference scheme the export cannot name nodes by')
          const tpl = templates.get(x.id)
          mint.push({ v: e, ns: dataNs, local: dataLocal(iriOf.get(x.id)), parts, ...(tpl && { iri: (vars) => templateSparql(tpl.pieces, vars, dataNs) }) })
          atoms.push({ t: 'type', typeId: x.id, arg: e })
        } else {
          // computed roles: their terms from this formula, else from the rule's other direction
          for (const y of ys) {
            if (binds.some(b => b.v === y)) continue
            const other = es.slice(1).map(e => e.formula).find(Boolean)
            const found = []
            const look = (g) => { if (!g || typeof g !== 'object') return; if (g.t === 'vcmp' && g.op === '≈' && g.left === y) found.push(g.right); else for (const v of Object.values(g)) if (v && typeof v === 'object') Array.isArray(v) ? v.forEach(look) : look(v) }
            look(other)
            if (!found.length) throw new Unsupported('a computed role whose term the formula does not give')
            binds.push({ v: y, term: found[0] })
          }
        }
      } else take(head)
      return { vars, cond, head: atoms, binds, mint }
    }
  }

  // sh:uniqueLang or sh:languageIn on a data property, for a formula of one
  // of their two forms (src/logic/languageForms.js), or null
  function languageShape(formula) {
    const r = languageForm(formula)
    const fi = r && info.get(r.factId)
    if (fi?.mode !== 'property' || !fi.data || r.x !== fi.subj) return null
    return { p: fi.p, body: r.kind === 'uniqueLang' ? 'sh:uniqueLang true' : `sh:languageIn ( ${r.tags.map(turtleString).join(' ')} )` }
  }

  function formulaConstraints() {
    const ctx = sparqlCtx()
    const formal = formalOf()
    if (!formal) return
    const inSchema = new Set([...allOts, ...allFacts, ...constraints, ...allSubtypes].map(x => x.id))
    const subtypeIds = new Set(allSubtypes.map(st => st.id))
    const checked = sh.checkedKeys()
    for (const e of [...formal.entries, ...(formal.implicit?.participation ?? [])]) {
      const owner = e.elementId ?? String(e.key).split(':')[0]
      if (!inSchema.has(owner) || subtypeIds.has(owner)) continue
      if (checked.has(e.key) || skipKeys.has(e.key)) continue
      if (/^disj:|:il(:|$)|:possible:/.test(e.key)) continue
      const derivation = /:derivation(:\d+)?$/.test(e.key)
      const what = `${e.kind}${e.subject ? `: ${e.subject}` : ''}`
      if (!e.formula) { if (!/^Spans every role/.test(e.note ?? '')) listed('notChecked', `${what} (${(e.note ?? 'no formula').replace(/\.$/, '')})`); continue }
      const con0 = constraints.find(c => c.id === owner)
      // a derivation rule ∀x̄ (D ↔ φ) as its two directions, each a shape of
      // its own: every derived fact is in the graph (φ → D), and every one
      // in the graph is derived (D → φ)
      const parts = derivation ? derivationParts(e.formula) : [{ formula: e.formula, tag: null }]
      let written
      try { written = parts.map(p => ({ ...p, queries: formulaShapes(p.formula, ctx) })) } catch (err) {
        if (!(err instanceof Unsupported)) throw err
        listed('notChecked', `${what} (${err.message})`)
        // kept for an import: a deactivated shape with its formula
        sh.unchecked({ key: e.key, name: shapeName(`${e.kind.replace(/,.*$/, '')} not checked`), why: `${what}: not checked (${err.message})`, meta: con0 ? shMeta(con0) : null })
        continue
      }
      const deontic = e.formula.t === 'obligatory'
      if (deontic) listed('deontic', what)
      if (derivation) listed('derivationShapes', e.subject || what)
      const con = constraints.find(c => c.id === owner)
      // the message: the constraint's sentence, when the caller can verbalise
      const said = said_(e)
      for (const { queries, tag } of written) {
        const stem = shapeName(tag ? `${e.kind.replace(/,.*$/, '')} ${tag}` : e.kind)
        const focus = [...new Set(queries.map(q => q.focus))]
        const message = (said ?? `${what}${deontic ? ' (deontic)' : ''}`) + (tag ? ` (${TAG_TEXT[tag]})` : '')
        // one shape per focus, so that each query runs on its own targets
        for (const fo of focus) {
          sh.formulaShape({ name: `${stem}${focus.length > 1 ? `_${focus.indexOf(fo) + 1}` : ''}`, focus: fo, queries: queries.filter(q => q.focus === fo),
            checks: [e.key], deontic, meta: con ? shMeta(con) : null, why: tag ? `${what} (${TAG_TEXT[tag]})` : what, message })
        }
      }
    }
  }
  // the directions of a derivation rule's formula: ∀x̄ (L ↔ R) as
  // ∀x̄ (R → L) (missing) and ∀x̄ (L → R) (extra); a rule with computed roles
  // or a semi-derived one is already one implication
  function derivationParts(formula) {
    if (formula.t === 'forall' && formula.body?.t === 'iff') {
      const { left, right } = formula.body
      return [
        { formula: { ...formula, body: { t: 'implies', left: right, right: left } }, tag: 'missing' },
        { formula: { ...formula, body: { t: 'implies', left, right } }, tag: 'extra' },
      ]
    }
    return [{ formula, tag: null }]
  }

  // ── readings ──────────────────────────────────────────────────────────────
  function readingsOf(f) {
    const n = f.roles.length
    const id = Array.from({ length: n }, (_, i) => i)
    const pick = (el) => viewLang === baseLang ? el : { ...el, ...(el.lexicon?.[baseLang]?.readings ? { readingParts: null, alternativeReadings: el.lexicon[baseLang].readings } : {}) }
    const g = pick(f)
    return [
      ...(g.readingParts ? [{ roleOrder: id, parts: g.readingParts }] : []),
      ...(g.alternativeReadings ?? []).filter(r => r?.parts && r?.roleOrder),
    ].filter(r => r.parts.length === n + 1)
  }
  function readingText(f, rd, nameOf) {
    let s = rd.parts[0] ?? ''
    rd.roleOrder.forEach((ri, k) => { s += ` ${nameOf(f.roles[ri]?.objectTypeId)} ${rd.parts[k + 1] ?? ''}` })
    return s.replace(/\s+/g, ' ').trim()
  }
  // a reading as NORMA writes one: the text with {i} for role i's player
  function readingTemplate(rd) {
    const bits = [rd.parts[0]]
    rd.roleOrder.forEach((ri, k) => bits.push(`{${ri}${rd.cases?.[k] ? `:${rd.cases[k]}` : ''}}`, rd.parts[k + 1]))
    return bits.map(b => String(b ?? '').trim()).filter(Boolean).join(' ')
  }
  function readingLiterals(f) {
    const out = []
    const n = f.roles.length
    const id = Array.from({ length: n }, (_, i) => i)
    const live = [
      ...(f.readingParts ? [{ roleOrder: id, parts: f.readingParts }] : []),
      ...(f.alternativeReadings ?? []).filter(r => r?.parts && r?.roleOrder),
    ]
    for (const rd of live) if (rd.parts.length === n + 1) out.push(turtleString(readingTemplate(rd)) + langTag(viewLang))
    for (const [l, lex] of Object.entries(f.lexicon ?? {})) {
      if (l === viewLang) continue
      for (const rd of lex?.readings ?? []) if (rd?.parts?.length === n + 1 && rd.roleOrder) out.push(turtleString(readingTemplate(rd)) + langTag(l))
    }
    return out.length ? out : null
  }
}

// ── SHACL shapes ────────────────────────────────────────────────────────────
//
// The shapes read a data graph as it is: SHACL's sh:class and sh:targetClass
// follow rdfs:subClassOf in the data graph, which a valid graph does not
// need, since every instance states all its types (the subtype-link shapes
// ask for them). Shapes have a namespace of their own beside the ontology's,
// `<base>/shapes#`. SPARQL queries write IRIs in full, so the shapes need no
// sh:prefixes.

function shapesBuilder(base, prefixIri = new Map()) {
  const ontNs = base
  const shapeNs = `${base.replace(/[#/]$/, '')}/shapes#`
  const full = (t) => {
    if (t.startsWith(':')) return `<${ontNs}${t.slice(1)}>`
    const m = /^([A-Za-z][\w-]*):(.*)$/.exec(t)
    return m && prefixIri.has(m[1]) ? `<${prefixIri.get(m[1])}${m[2]}>` : t
  }
  const local = dataLocal
  const nodes = new Map()          // class IRI → { cls, classes, props: Map, sparql }
  const subjects = new Map()       // property → { domain }
  const allow = new Map()          // subject class id → Set of properties
  const into = new Map()           // value type id → properties whose objects are its values
  const valueMand = []             // { vt, vtIri, q, what }
  const keys = new Map()            // key text → its SPARQL constraint
  const classChecks = []           // { cls, sup, why, checks }: sh:class shapes of their own
  const generated = []             // { name, focus, queries, checks, message, deontic, meta }: shapes written from formulas
  const cores = []                 // { name, targets, body, checks, message, meta, why }: constraints in SHACL Core
  const unchecked = []             // { key, name, why, meta }: constraints no shape checks
  let disjointRoots = null
  let closed = []                  // [{ root, props }]
  const vocab = { classes: new Set(), props: new Set() }   // the ontology's classes and properties

  const node = (cls) => {
    if (!nodes.has(cls)) nodes.set(cls, { cls, classes: [], props: new Map(), sparql: [] })
    return nodes.get(cls)
  }
  const pathOf = (e) => e.inv ? `[ sh:inversePath ${e.p} ]` : e.p
  // whether shapes that check these constraints are deactivated (constraints
  // an ontology-bound schema puts in OWL only, and that OWL says)
  let off = () => false

  return {
    offWhen(fn) { off = fn },
    subjects(p, domain, domainId) {
      subjects.set(p, { domain })
      if (!allow.has(domainId)) allow.set(domainId, new Set())
      allow.get(domainId).add(p)
      node(domain)
    },
    prop(cls, e, fields, why, meta = null) {
      const n = node(cls)
      const deactivated = !!fields.checks?.length && off(fields.checks)
      const k = deactivated ? `${pathOf(e)} off ${fields.checks.join(' ')}` : pathOf(e)
      const cur = n.props.get(k) ?? { path: pathOf(e), why: [], meta: [], ...(deactivated && { deactivated: true }) }
      if (meta) cur.meta.push(meta)
      for (const [f, v] of Object.entries(fields)) {
        if (f === 'minCount') cur.minCount = Math.max(cur.minCount ?? 0, v)
        else if (f === 'maxCount') cur.maxCount = Math.min(cur.maxCount ?? Infinity, v)
        else if (f === 'checks') cur.checks = [...new Set([...(cur.checks ?? []), ...v])]
        else cur[f] = v
      }
      if (why && !cur.why.includes(why)) cur.why.push(why)
      n.props.set(k, cur)
    },
    // checks: the keys of the constraints this sh:class checks (a mandatory
    // unary role); such a check gets a node shape of its own, so that a
    // validation result names it
    nodeClass(cls, sup, why, checks = null) {
      if (checks?.length) { classChecks.push({ cls, sup, why, checks }); node(cls); return }
      const n = node(cls)
      if (!n.classes.some(c => c.cls === sup)) n.classes.push({ cls: sup, why })
    },
    into(vt, q) {
      if (!into.has(vt)) into.set(vt, [])
      if (!into.get(vt).includes(q)) into.get(vt).push(q)
    },
    valueMandatory(vt, vtIri, q, what, checks = null) { valueMand.push({ vt, vtIri, q, what, checks }) },
    // no two distinct instances of cls share a value of every property of the key
    key(cls, exprs, why, meta = null, checks = null) {
      const text = `${cls}|${exprs.map(pathOf).join(' ')}`
      if (keys.has(text)) {
        const q = keys.get(text)
        if (checks?.length) q.checks = [...new Set([...(q.checks ?? []), ...checks])]
        return
      }
      const lines = [`?other a ${full(cls)} .`, 'FILTER (?other != $this)']
      exprs.forEach((e, i) => {
        if (e.inv) lines.push(`?v${i} ${full(e.p)} $this . ?v${i} ${full(e.p)} ?other .`)
        else if (e.data) lines.push(`$this ${full(e.p)} ?v${i} . ?other ${full(e.p)} ?w${i} . FILTER (?v${i} = ?w${i})`)
        else lines.push(`$this ${full(e.p)} ?v${i} . ?other ${full(e.p)} ?v${i} .`)
      })
      const names = exprs.map(e => lname(e.p) + (e.inv ? ' (inverse)' : '')).join(', ')
      const q = {
        why, meta, checks: checks?.length ? [...checks] : null,
        message: `Another ${lname(cls)} has the same ${names}.`,
        select: `SELECT $this ?other WHERE {\n      ${lines.join('\n      ')}\n    }`,
      }
      keys.set(text, q)
      node(cls).sparql.push(q)
    },
    vocabClass(c) { if (c) vocab.classes.add(c) },
    vocabProp(p) { if (p) vocab.props.add(p) },
    rootsDisjoint(roots) { disjointRoots = roots },
    close(roots, rootsOf) {
      const props = new Map(roots.map(r => [r, new Set()]))
      for (const [id, ps] of allow) for (const r of rootsOf(id)) if (props.has(r)) for (const p of ps) props.get(r).add(p)
      closed = roots.map(r => ({ root: r, props: [...props.get(r)] }))
      for (const r of roots) node(r)
    },
    // a constraint written from its formula (formulaSparql.js): a node shape
    // of its own, on the class of its first variable or on shape:Graph, with
    // one SPARQL constraint per conjunct; a deontic one is a warning
    formulaShape(g) { generated.push(g) },
    // a constraint that SHACL Core says exactly: a node shape of its own with
    // its targets and constraint components (body), naming the constraint
    core(g) { cores.push(g) },
    // a constraint no shape checks: a deactivated shape that keeps its formula
    unchecked(g) { unchecked.push(g) },
    // the keys of the constraints the shapes check so far
    checkedKeys() {
      const out = new Set()
      const addAll = (ks) => { for (const k of ks ?? []) out.add(k) }
      for (const n of nodes.values()) { for (const p of n.props.values()) addAll(p.checks); for (const q of n.sparql) addAll(q.checks) }
      for (const c of classChecks) addAll(c.checks)
      for (const m of valueMand) addAll(m.checks)
      for (const g of generated) addAll(g.checks)
      for (const g of cores) addAll(g.checks)
      return out
    },
    count() { return nodes.size + subjects.size + valueMand.length + classChecks.length + generated.length + cores.length + (disjointRoots ? 1 : 0) },

    write({ modelName, date, ontology, closedGraph = false, formulaOf = () => null }) {
      const out = []
      const shape = (t) => `shape:${local(t)}`
      const fieldLines = (p) => [
        p.class && `sh:class ${p.class}`, p.datatype && `sh:datatype ${p.datatype}`, p.nodeKind && `sh:nodeKind ${p.nodeKind}`,
        p.minCount && `sh:minCount ${p.minCount}`, Number.isFinite(p.maxCount) && `sh:maxCount ${p.maxCount}`,
        p.deactivated && 'sh:deactivated true',
      ].filter(Boolean)
      const offLine = (ks) => ks?.length && off(ks) ? 'sh:deactivated true' : null
      const Q = '"""'
      // the entry keys (Constraints tab) of the constraints a shape checks
      const checksLine = (ks) => ks?.length ? `ffbm:checks ${ks.map(turtleString).join(', ')}` : null
      // the formulas of the constraints a shape checks, for an import
      const qMeta = (m) => m ? [m.name && `rdfs:label ${turtleString(m.name)}`, m.description && `rdfs:comment ${turtleString(m.description)}`].filter(Boolean).map(x => `    ${x} ;\n`).join('') : ''
      const sparql = (q) => `sh:sparql [\n    a sh:SPARQLConstraint ;\n${offLine(q.checks) ? '    sh:deactivated true ;\n' : ''}${qMeta(q.meta)}${q.checks?.length ? `    ${checksLine(q.checks)} ;\n` : ''}    sh:message ${turtleString(q.message)} ;\n    sh:select ${Q}\n    ${q.select.replace(/\\/g, '\\\\')}\n    ${Q}\n  ]`
      // sh:name and sh:description of a property shape, from the constraints it checks
      const propMeta = (p) => {
        const ms = p.meta ?? []
        const names = [...new Set(ms.map(m => m.name).filter(Boolean))], descs = [...new Set(ms.map(m => m.description).filter(Boolean))]
        return [names.length && `sh:name ${turtleString(names.join('; '))}`, descs.length && `sh:description ${turtleString(descs.join('\n'))}`].filter(Boolean)
      }
      const closedOf = new Map(closed.map(c => [c.root, c.props]))

      out.push('# ── Node shapes: one per class ─────────────────────────────────────────', '')
      for (const n of nodes.values()) {
        const parts = ['a sh:NodeShape', `sh:targetClass ${n.cls}`]
        const comments = []
        for (const c of n.classes) { parts.push(`sh:class ${c.cls}`); if (c.why) comments.push(c.why) }
        const props = [...n.props.values()]
        const cl = closedOf.get(n.cls)
        if (cl) {
          parts.push('sh:closed true', 'sh:ignoredProperties ( rdf:type rdfs:label rdfs:comment )')
          comments.push("closed: an instance has only the properties of its root type's hierarchy, and labels and comments")
          for (const p of cl) if (!n.props.has(p)) props.push({ path: p, why: [], bare: true })
        }
        for (const p of props) {
          const f = [...fieldLines(p), ...propMeta(p), checksLine(p.checks)].filter(Boolean)
          const why = p.why.length ? p.why.join('; ') : p.bare ? 'allowed by the closed shape' : ''
          if (why) parts.push(`# ${why}\n  sh:property [ sh:path ${p.path}${f.length ? ' ; ' + f.join(' ; ') : ''} ]`)
          else parts.push(`sh:property [ sh:path ${p.path}${f.length ? ' ; ' + f.join(' ; ') : ''} ]`)
        }
        for (const q of n.sparql) parts.push(`${q.why ? `# ${q.why}\n  ` : ''}${sparql(q)}`)
        for (const c of comments) out.push(`# ${c}`)
        out.push(`${shape(n.cls)} ${joinParts(parts)} .`, '')
      }

      if (classChecks.length) out.push('# ── Mandatory roles of unaries: an instance is an instance of the unary ──', '')
      classChecks.forEach((c, i) => {
        out.push(`# ${c.why}`)
        out.push(`shape:${local(c.cls)}Is${local(c.sup)}${i + 1} a sh:NodeShape ; sh:targetClass ${c.cls} ; sh:class ${c.sup} ;${offLine(c.checks) ? ' sh:deactivated true ;' : ''}\n  ${checksLine(c.checks)} .`, '')
      })

      if (subjects.size) out.push('# ── The subjects of each property are in its domain ─────────────────────', '')
      for (const [p, { domain }] of subjects) out.push(`shape:${local(p)}Subjects a sh:NodeShape ; sh:targetSubjectsOf ${p} ; sh:class ${domain} .`)
      if (subjects.size) out.push('')

      if (valueMand.length) out.push('# ── Mandatory roles of value types: a value at any role of the type plays this one ──', '')
      valueMand.forEach((m, i) => {
        const qs = into.get(m.vt) ?? [m.q]
        out.push(`# ${m.what}`)
        out.push(`shape:${local(m.vtIri)}Mandatory${i + 1} a sh:NodeShape ;\n  sh:targetObjectsOf ${qs.join(', ')} ;\n  sh:property [ sh:path [ sh:inversePath ${m.q} ] ; sh:minCount 1${m.checks?.length ? ` ; ${checksLine(m.checks)}` : ''} ] .`, '')
      })

      if (disjointRoots) {
        const inList = disjointRoots.map(full).join(', ')
        out.push('# ── The root types are disjoint ──────────────────────────────────────────', '')
        out.push(`shape:DisjointRoots ${joinParts(['a sh:NodeShape', `sh:targetClass ${disjointRoots.join(', ')}`, sparql({
          message: 'A node is an instance of two root types.',
          select: `SELECT $this ?r WHERE {\n      $this a ?r, ?s .\n      FILTER (?r != ?s && ?r IN (${inList}) && ?s IN (${inList}))\n    }`,
        })])} .`, '')
      }

      if (cores.length) out.push('# ── Constraints in SHACL Core ────────────────────────────────────────────', '')
      for (const g of cores) {
        const parts = ['a sh:NodeShape', ...g.targets, ...g.body, `sh:message ${turtleString(g.message)}`, ...qMeta(g.meta).split(' ;\n').map(x => x.trim()).filter(Boolean), offLine(g.checks), checksLine(g.checks)].filter(Boolean)
        out.push(`# ${g.why}`, `shape:${g.name} ${joinParts(parts)} .`, '')
      }

      if (generated.length) out.push('# ── Constraints written from their formulas (SHACL-SPARQL) ─────────────', '',
        '# Each query returns the violations of one constraint, or of one conjunct of its formula.',
        '# A shape on shape:Graph is checked once, on the data graph as a whole.', '')
      for (const g of generated) {
        const parts = ['a sh:NodeShape', g.focus ? `sh:targetClass ${g.focus}` : 'sh:targetNode shape:Graph']
        if (g.deontic) parts.push('sh:severity sh:Warning')
        if (offLine(g.checks)) parts.push('sh:deactivated true')
        for (const q of g.queries) parts.push(sparql({ meta: g.meta, checks: g.checks, message: g.message, select: q.select }))
        out.push(`# ${g.why}`, `shape:${g.name} ${joinParts(parts)} .`, '')
      }

      const kept = unchecked.map(g => ({ ...g, formula: formulaOf(g.key) })).filter(g => g.formula)
      if (kept.length) out.push('# ── Constraints the shapes do not check ──────────────────────────────────', '',
        '# Deactivated (sh:deactivated): each keeps its constraint\'s formula (ffbm:formula), so', '# that an import gives the constraint back.', '')
      for (const g of kept) {
        const parts = ['a sh:NodeShape', 'sh:targetNode shape:Graph', 'sh:deactivated true', ...qMeta(g.meta).split(' ;\n').map(x => x.trim()).filter(Boolean),
          `ffbm:notChecked ${turtleString(g.key)}`, `ffbm:formula ${turtleString(g.formula)}`]
        out.push(`# ${g.why}`, `shape:${g.name} ${joinParts(parts)} .`, '')
      }

      // The closed-graph option: one SPARQL shape on a fixed focus node
      // (sh:targetNode needs no triple about it in the data graph) that
      // reports every triple outside the ontology's vocabulary. A graph that
      // conforms is then G|_S itself (owl-export.tex, def:closedgraph).
      if (closedGraph) {
        const RDF_TYPE = '<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>'
        // labels and comments are allowed anywhere: annotations, which the
        // OWL 2 Direct Semantics ignores
        const ANNOTATIONS = ['<http://www.w3.org/2000/01/rdf-schema#label>', '<http://www.w3.org/2000/01/rdf-schema#comment>']
        const props = [RDF_TYPE, ...ANNOTATIONS, ...[...vocab.props].map(full)]
        const classes = [...vocab.classes].map(full)
        out.push('# ── Closed graph: no triple outside the schema\'s vocabulary ─────────────', '')
        out.push('# The focus node shape:Graph stands for the data graph as a whole; it need not occur in it.')
        out.push(`shape:ClosedGraph ${joinParts(['a sh:NodeShape', 'sh:targetNode shape:Graph', sparql({
          message: 'A triple outside the schema\'s vocabulary: {?s} {?p} {?o}.',
          select: `SELECT $this ?s ?p ?o ?value WHERE {\n      ?s ?p ?o .\n      BIND (?s AS ?value)\n      FILTER (!(?p IN (${props.join(', ')}))\n        || (?p = ${RDF_TYPE} && !(?o IN (${classes.length ? classes.join(', ') : '<urn:none>'}))))\n    }`,
        })])} .`, '')
      }

      const head = [
        `# ${modelName}: SHACL shapes written by FreeFBM, ${date}.`,
        '#',
        '# A data graph is valid for the schema when it conforms to these shapes (SHACL Core',
        '# and SHACL-SPARQL), read as it is: every instance states all its types, and no OWL',
        '# or RDFS inference is to be applied first (it would add the very types that the',
        '# domain shapes check). With pySHACL, for example:',
        '#   pyshacl -s model.shacl.ttl -i none data.ttl',
        '# The ontology (owl:imports below) says what the terms mean; validation does not',
        '# need it.',
        ...(closedGraph ? [
          '#',
          '# Closed graph: shape:ClosedGraph also refuses every triple outside the schema\'s',
          '# vocabulary (another property, or a type that is not one of its classes); labels and',
          '# comments (rdfs:label, rdfs:comment) are allowed anywhere. A graph that conforms holds',
          '# nothing else, and the ontology is consistent with all of it.',
        ] : []),
        '',
        `@prefix : <${ontNs}> .`,
        `@prefix shape: <${shapeNs}> .`,
        '@prefix sh: <http://www.w3.org/ns/shacl#> .',
        '@prefix owl: <http://www.w3.org/2002/07/owl#> .',
        '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
        '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
        '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .',
        `@prefix ffbm: <${FFBM_NS}> .`,
        ...[...prefixIri].map(([p, i]) => `@prefix ${p}: <${i}> .`),
        '',
        `<${shapeNs.replace(/#$/, '')}> a owl:Ontology ;`,
        `    rdfs:label ${turtleString(`${modelName} (shapes)`)} ;`,
        `    owl:imports ${ontology} .`,
        '',
        'ffbm:formula a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('The formula of FBM logic of the constraint a shape checks, as text a program reads back: elements named by their IRIs (src/logic/formulaText.js).')} .`,
        'ffbm:notChecked a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('On a deactivated shape: a constraint the shapes do not check, by its key.')} .`,
        'ffbm:checks a owl:AnnotationProperty ;',
        `    rdfs:comment ${turtleString('The constraints a shape checks, by their keys in FreeFBM (the Constraints tab), so that a validation result names its constraint.')} .`,
        '',
      ]
      return [...head, ...out].join('\n').replace(/\n{3,}/g, '\n\n')
    },
  }
}

function joinParts(parts) {
  return parts.map((p, i) => (i ? ' ;\n  ' : '') + p).join('')
}
