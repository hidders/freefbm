import { mkSchema, mkDiagram, SCHEMA_PROFILES, activeSchemaIdOf } from '../storeHelpers'
import { importPostgresDdl, samplePopulation } from '../../relational/ddlImport.js'
import { parseDdl } from '../../relational/ddlParse.js'
import { DIALECT_NAMES } from '../../relational/sqlNames.js'
import { exportPostgresDdl } from '../../relational/ddlExport.js'
import { exportSqlDdl } from '../../relational/sqlExport.js'
import { guessOrmSchema } from '../../relational/guessOrm.js'
import { deriveOrmSchema } from '../../rdf/deriveOrm.js'
import { deriveAnnotated, annotatedSourceOf, annotatedPopulation } from '../../rdf/deriveAnnotated.js'
import { generateOntology, importRdfInto } from '../../rdf/generateOntology.js'
import { alignmentViews, generatedRdfOf } from '../../rdf/alignments.js'
import { generateRelational, withViewChoices } from '../../relational/rmap.js'
import { runMapping, withRunApplied } from '../../mapping/runMapping.js'
import { carryLost } from './mappingSlice.js'
import { numberInvented } from '../../mapping/exchanges.js'
import { mkNamespace, PREFIX_RE, namespaceUsage, namespaceClashes, pinDefault, unusedNamespaceIds } from '../../utils/namespaces.js'

// Several schemas in one file (workbench plan, step 2). The schemas are listed
// in `schemas`; elements and diagrams point to theirs with `schemaId`. The
// active schema is the schema of the active diagram, so switching schema means
// switching to one of its diagrams.
// The datatype profile a relational schema's diagrams start with.
const RELATIONAL_DATATYPES = 'postgresql'

export const createSchemaSlice = (set, get) => ({

  // Adds a schema with one empty diagram and makes it active. Returns its id.
  addSchema(name = 'Schema', profile = 'orm2') {
    const used = new Set(get().schemas.map(s => s.name))
    let unique = name
    for (let i = 2; used.has(unique); i++) unique = `${name} ${i}`
    const schema = mkSchema(unique, SCHEMA_PROFILES.includes(profile) ? profile : 'orm2')
    const d = mkDiagram('Main', schema.id)
    if (schema.profile === 'relational') d.profileId = RELATIONAL_DATATYPES
    set(s => ({ schemas: [...s.schemas, schema], diagrams: [...s.diagrams, d], isDirty: true }))
    get().setActiveDiagram(d.id)
    return schema.id
  },

  // ── Namespaces on diagrams (NamespaceLayer.jsx) ───────────────────────────
  // `diagram.namespaceColours = { style: 'tab'|'fill'|'off', markDefault }`.
  setNamespaceColours(diagramId, patch) {
    set(s => ({
      diagrams: s.diagrams.map(d => d.id === diagramId
        ? { ...d, namespaceColours: { style: d.namespaceColours?.style ?? 'tab', markDefault: !!d.namespaceColours?.markDefault, ...patch } }
        : d),
      isDirty: true,
    }))
  },
  // The namespace whose shapes the legend's hovered row rings (session only).
  setNamespaceHover(nsId) {
    if (get().namespaceHover !== (nsId ?? null)) set({ namespaceHover: nsId ?? null })
  },
  openNamespacesDialog(namespaceId) {
    set({ namespacesDialog: { namespaceId: namespaceId ?? null } })
  },

  // ── Namespaces (utils/namespaces.js; the Namespaces… dialog) ──────────────
  // Each is one undo step. Returns the new namespace's id.
  addNamespace(fields = {}) {
    const ns = mkNamespace(fields, get().namespaces ?? [])
    set(s => ({ namespaces: [...(s.namespaces ?? []), ns], isDirty: true }))
    return ns.id
  },

  // Changes a namespace's prefix, label, colour, IRI or description. Returns
  // an error message (and changes nothing) for a prefix that is not one or is
  // taken.
  updateNamespace(id, patch) {
    const nss = get().namespaces ?? []
    if (!nss.some(n => n.id === id)) return 'No such namespace'
    if ('prefix' in patch) {
      const p = (patch.prefix ?? '').trim()
      if (!PREFIX_RE.test(p)) return 'A prefix starts with a letter and holds only letters, digits, _ and -'
      if (nss.some(n => n.id !== id && n.prefix === p)) return `The prefix “${p}” is taken`
      patch = { ...patch, prefix: p }
    }
    const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => ['prefix', 'label', 'colour', 'iri', 'description', 'vocabulary'].includes(k)))
    set(s => ({
      namespaces: s.namespaces.map(n => {
        if (n.id !== id) return n
        const out = { ...n, ...clean }
        for (const k of ['iri', 'description']) if (k in clean && !String(clean[k] ?? '').trim()) delete out[k]
        if ('vocabulary' in clean) { if (clean.vocabulary) out.vocabulary = true; else delete out.vocabulary }
        if ('label' in clean && !String(clean.label ?? '').trim()) out.label = out.prefix
        return out
      }),
      isDirty: true,
    }))
    return null
  },

  // Deletes a namespace nothing uses. Returns false otherwise.
  deleteNamespace(id) {
    if (namespaceUsage(get(), id).used) return false
    set(s => ({ namespaces: (s.namespaces ?? []).filter(n => n.id !== id), isDirty: true }))
    return true
  },

  // Puts the elements `ids` (object and fact types) in namespace `nsId`.
  // Returns the names that would then clash (and changes nothing), else [].
  setElementNamespace(ids, nsId) {
    const st = get()
    if (!(st.namespaces ?? []).some(n => n.id === nsId)) return []
    const clashes = namespaceClashes(st, { ids, nsId })
    if (clashes.length) return clashes
    const want = new Set(ids)
    const put = (el) => (want.has(el.id) ? { ...el, namespaceId: nsId } : el)
    set(s => ({ objectTypes: s.objectTypes.map(put), facts: s.facts.map(put), isDirty: true }))
    return []
  },

  // Makes `nsId` the default namespace of a schema, where its new elements
  // go. Its elements stay in the namespaces they are in.
  setSchemaNamespace(schemaId, nsId) {
    const st = get()
    const sc = st.schemas.find(x => x.id === schemaId)
    if (!sc || sc.namespaceId === nsId || !(st.namespaces ?? []).some(n => n.id === nsId)) return
    const known = new Set((st.namespaces ?? []).map(n => n.id))
    set(s => ({
      objectTypes: pinDefault(s.objectTypes, schemaId, sc.namespaceId, known),
      facts: pinDefault(s.facts, schemaId, sc.namespaceId, known),
      schemas: s.schemas.map(x => (x.id === schemaId ? { ...x, namespaceId: nsId } : x)),
      isDirty: true,
    }))
  },

  // Moves every element of namespace `fromId` into `intoId` (and makes it the
  // default where `fromId` was), then deletes `fromId`. Returns the names that
  // would then clash (and changes nothing), else [].
  mergeNamespace(fromId, intoId) {
    const st = get()
    if (fromId === intoId || !(st.namespaces ?? []).some(n => n.id === intoId)) return []
    const clashes = namespaceClashes(st, { fromId, nsId: intoId })
    if (clashes.length) return clashes
    const known = new Set((st.namespaces ?? []).map(n => n.id))
    const defaultOf = new Map(st.schemas.map(x => [x.id, x.namespaceId]))
    const move = (el) => {
      const own = el.namespaceId && known.has(el.namespaceId) ? el.namespaceId : defaultOf.get(el.schemaId)
      return own === fromId ? { ...el, namespaceId: intoId } : el
    }
    set(s => ({
      objectTypes: s.objectTypes.map(move), facts: s.facts.map(move),
      schemas: s.schemas.map(x => (x.namespaceId === fromId ? { ...x, namespaceId: intoId } : x)),
      namespaces: s.namespaces.filter(n => n.id !== fromId),
      isDirty: true,
    }))
    return []
  },

  renameSchema(id, name) {
    const trimmed = (name ?? '').trim()
    if (!trimmed) return
    set(s => ({ schemas: s.schemas.map(x => x.id === id ? { ...x, name: trimmed } : x), isDirty: true }))
  },

  // A relational schema's logical view: its ORM2 form in every panel and
  // diagram instead of tables (Advanced mode only; relational/face.js). A view
  // setting for this session: not saved, not undone.
  setSchemaLogicalView(id, on) {
    set(s => {
      const { [id]: _, ...rest } = s.logicalViews ?? {}
      return { logicalViews: on ? { ...rest, [id]: true } : rest }
    })
  },

  // A relational schema's SQL settings (relational/enforcement.js): the target
  // DBMS the DDL export writes for by default, whether assertions become
  // triggers or audit queries, and per-constraint overrides ({ rmId: 'trigger'
  // | 'audit' }; null removes one). Preferences: the schema stays DBMS-neutral.
  setSchemaSql(id, patch) {
    set(s => ({
      schemas: s.schemas.map(x => {
        if (x.id !== id) return x
        const cur = x.sql ?? {}
        const next = { ...cur, ...patch }
        if (patch.overrides) {
          const o = { ...(cur.overrides ?? {}) }
          for (const [k, v] of Object.entries(patch.overrides)) if (v) o[k] = v; else delete o[k]
          next.overrides = o
        }
        return { ...x, sql: next }
      }),
      isDirty: true,
    }))
  },

  // An ORM2 schema's ontology settings (stage 6a of owl-profile.tex,
  // sec:ontomode; src/export/owlSettings.js): bound, whether the schema is
  // designed as an ontology (the Inspector then shows each element's names
  // and each constraint's placement, which the OWL export and Generate
  // ontology follow), and placement, { entry key: 'owl' | 'shacl' } (null
  // removes one: both). Saved in the file, undoable.
  setSchemaOwl(id, patch) {
    set(s => ({
      schemas: s.schemas.map(x => {
        if (x.id !== id) return x
        const cur = x.owl ?? {}
        const next = { ...cur, ...patch }
        if (patch.placement) {
          const o = { ...(cur.placement ?? {}) }
          for (const [k, v] of Object.entries(patch.placement)) if (v === 'owl' || v === 'shacl') o[k] = v; else delete o[k]
          next.placement = o
        }
        if (!next.bound) delete next.bound
        // the data namespace and the ontology header (features 3 and 7):
        // empty fields are left out
        if (!next.dataNs) delete next.dataNs
        if (next.header) {
          const h = {}
          for (const [k, v] of Object.entries(next.header)) {
            const t = Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : String(v ?? '').trim()
            if (t.length) h[k] = t
          }
          if (Object.keys(h).length) next.header = h; else delete next.header
        }
        if (next.placement && !Object.keys(next.placement).length) delete next.placement
        return Object.keys(next).length ? { ...x, owl: next } : (({ owl: _, ...rest }) => rest)(x)
      }),
      isDirty: true,
    }))
  },

  setSchemaProfile(id, profile) {
    if (!SCHEMA_PROFILES.includes(profile)) return
    // A schema made relational gets PostgreSQL datatypes on its diagrams that
    // have no datatype profile yet.
    set(s => ({
      schemas: s.schemas.map(x => x.id === id ? { ...x, profile } : x),
      diagrams: profile !== 'relational' ? s.diagrams : s.diagrams.map(d =>
        d.schemaId === id && !d.profileId ? { ...d, profileId: RELATIONAL_DATATYPES } : d),
      isDirty: true,
    }))
  },

  // Removes a schema with its diagrams, and the mappings to or from it with
  // theirs. Without withContents only an empty schema goes; with it, its
  // elements, their sample population and group memberships go too. One undo
  // step. Returns false (and changes nothing) for the last schema.
  deleteSchema(id, { withContents = false } = {}) {
    const s = get()
    if (s.schemas.length <= 1 || !s.schemas.some(x => x.id === id)) return false
    const owned = x => x.schemaId === id
    if (!withContents && (s.objectTypes.some(owned) || s.facts.some(owned) || s.subtypes.some(owned) || s.constraints.some(owned))) return false
    const goneMappings = new Set([...(s.mappings ?? []), ...(s.views ?? [])].filter(m => m.sourceSchemaId === id || m.targetSchemaId === id).map(m => m.id))
    const dropped = d => owned(d) || goneMappings.has(d.mappingId)
    // Everything a group or a population may name.
    const gone = new Set()
    for (const o of s.objectTypes.filter(owned)) gone.add(o.id)
    for (const f of s.facts.filter(owned)) {
      gone.add(f.id)
      for (const r of f.roles ?? []) gone.add(r.id)
      for (const u of f.uniqueness ?? []) if (u?.id) gone.add(u.id)
      for (const r of f.roles ?? []) if (r.mandatoryId) gone.add(r.mandatoryId)
    }
    for (const x of [...s.subtypes.filter(owned), ...s.constraints.filter(owned)]) gone.add(x.id)
    for (const d of s.diagrams.filter(dropped)) for (const n of d.notes ?? []) gone.add(n.id)
    const keep = (obj) => Object.fromEntries(Object.entries(obj ?? {}).filter(([k]) => !gone.has(k)))
    set(st => ({ historyBatch: (st.historyBatch ?? 0) + 1 }))
    try {
      // Leave the schema first if it is active, so the active diagram never dangles.
      if (dropped(s.diagrams.find(d => d.id === s.activeDiagramId) ?? {})) {
        const target = s.diagrams.find(d => !dropped(d) && !d.mappingId)
        if (target) get().setActiveDiagram(target.id)
      }
      set(st => ({
        schemas: st.schemas.filter(x => x.id !== id), diagrams: st.diagrams.filter(d => !dropped(d)),
        // the namespaces only this schema used go with it
        namespaces: (st.namespaces ?? []).filter(n => !unusedNamespaceIds({
          ...st, schemas: st.schemas.filter(x => x.id !== id),
          objectTypes: st.objectTypes.filter(x => !owned(x)), facts: st.facts.filter(x => !owned(x)),
        }).includes(n.id) || !namespaceUsage(st, n.id).used),
        mappings: (st.mappings ?? []).filter(m => !goneMappings.has(m.id)),
        views: (st.views ?? []).filter(v => v.sourceSchemaId !== id && v.targetSchemaId !== id),
        ...(gone.size ? {
          objectTypes: st.objectTypes.filter(x => !owned(x)), facts: st.facts.filter(x => !owned(x)),
          subtypes: st.subtypes.filter(x => !owned(x)), constraints: st.constraints.filter(x => !owned(x)),
          groups: (st.groups ?? []).map(g => ({ ...g, members: (g.members ?? []).filter(m => !gone.has(m)) })),
          populations: keep(st.populations), factPopulations: keep(st.factPopulations),
          subtypeMappings: keep(st.subtypeMappings), nestedEntityMappings: keep(st.nestedEntityMappings),
          selectedId: gone.has(st.selectedId) ? null : st.selectedId,
        } : {}),
        mappingAccounting: Object.fromEntries(Object.entries(st.mappingAccounting ?? {}).filter(([k]) => !goneMappings.has(k))),
        mappingEquivalence: Object.fromEntries(Object.entries(st.mappingEquivalence ?? {}).filter(([k]) => !goneMappings.has(k))),
        mappingRuns: Object.fromEntries(Object.entries(st.mappingRuns ?? {}).filter(([k]) => !goneMappings.has(k))),
        mappingRuleEditor: goneMappings.has(st.mappingRuleEditor?.mappingId) ? null : st.mappingRuleEditor,
        isDirty: true,
      }))
    } finally {
      set(st => ({ historyBatch: Math.max(0, (st.historyBatch ?? 1) - 1) }))
    }
    return true
  },

  // Reads PostgreSQL DDL into a new relational schema of this file, with one
  // diagram of its tables (and one per SQL schema when the script has several
  // namespaces), as a single undo step. The import log lists what
  // was left out. Returns { schemaId, stats }.
  importPostgresDdl(sql, name = 'Relational') {
    const used = new Set(get().schemas.map(s => s.name))
    let unique = name
    for (let i = 2; used.has(unique); i++) unique = `${name} ${i}`
    const schema = mkSchema(unique, 'relational')
    const built = importPostgresDdl(sql, { schemaId: schema.id, diagramName: 'Tables' })
    set(s => ({ historyBatch: (s.historyBatch ?? 0) + 1 }))
    try {
      set(s => ({
        schemas: [...s.schemas, schema],
        objectTypes: [...s.objectTypes, ...built.objectTypes],
        facts: [...s.facts, ...built.facts],
        constraints: [...s.constraints, ...built.constraints],
        diagrams: [...s.diagrams, ...built.diagrams],
        // The rows of INSERT statements, as sample population.
        populations: { ...s.populations, ...built.sample.populations },
        factPopulations: { ...s.factPopulations, ...built.sample.factPopulations },
        isDirty: true,
      }))
      get().setActiveDiagram(built.diagram.id)
      // The queries FreeFBM builds when a constraint is drawn.
      for (const c of built.constraints) get()._refreshInferredQueries(c.id)
    } finally {
      set(s => ({ historyBatch: Math.max(0, (s.historyBatch ?? 1) - 1) }))
    }
    const st = built.stats
    get().setImportLog({ kind: 'ddl', source: `${name} (${DIALECT_NAMES[built.dialect] ?? 'PostgreSQL'} DDL)`, entries: [
      { level: 'note', text: `Read ${st.tables} tables with ${st.columns} columns into schema ${unique}: ${st.valueTypes} value types, ${st.keys} keys, ${st.foreignKeys} foreign keys${st.comparisons ? `, ${st.comparisons} value comparison${st.comparisons === 1 ? '' : 's'}` : ''}${st.checks ? `, ${st.checks} CHECK constraint${st.checks === 1 ? '' : 's'} as formula constraints` : ''}` },
      ...built.log,
      ...built.sample.log,
    ] })
    {
      const svg = typeof document !== 'undefined' ? document.querySelector('.canvas-bg')?.closest('svg') : null
      const r = svg?.getBoundingClientRect()
      get().fitToContent?.(r?.width || 1200, r?.height || 700)
    }
    return { schemaId: schema.id, stats: st }
  },

  // The rows of a SQL script's INSERT statements and COPY blocks as the
  // population of a relational schema (replacing the population it had), as
  // one undo step. Returns { rows }.
  loadSampleRows(schemaId, sql, name = 'SQL script') {
    const st = get()
    const inSchema = (x) => x.schemaId === schemaId
    const built = { objectTypes: st.objectTypes.filter(inSchema), facts: st.facts.filter(inSchema), constraints: st.constraints.filter(inSchema) }
    const parsed = parseDdl(sql)
    const sample = samplePopulation(parsed, built)
    const ids = new Set([...built.objectTypes, ...built.facts].map(x => x.id))
    const keep = (pops) => Object.fromEntries(Object.entries(pops ?? {}).filter(([k]) => !ids.has(k)))
    set(s => ({
      populations: { ...keep(s.populations), ...sample.populations },
      factPopulations: { ...keep(s.factPopulations), ...sample.factPopulations },
      isDirty: true,
    }))
    const schema = st.schemas.find(x => x.id === schemaId)
    get().setImportLog({ kind: 'ddl', source: `${name} (sample rows)`, entries: [
      ...(sample.rows ? [] : [{ level: 'warn', text: `No rows of ${schema?.name ?? 'the schema'}'s tables in ${name} (INSERT … VALUES or COPY … FROM stdin)` }]),
      ...sample.log,
    ] })
    return { rows: sample.rows }
  },

  // Guesses an ORM2 schema from a relational one (workbench step 9): a new
  // ORM2 schema with one diagram, and the mapping from the relational schema
  // to it, as one undo step. surrogates: { tableId: 'keep' | 'drop' } overrides
  // the default per table. With diagrams, each diagram of the relational
  // schema gets a twin in the new one (carrySchemaDiagrams), laid out by
  // layout. Returns { schemaId, mappingId, stats }.
  guessOrmFromRelational(relSchemaId, { surrogates = {}, diagrams = true, layout = null } = {}) {
    const st = get()
    const rel = st.schemas.find(x => x.id === relSchemaId)
    if (!rel) return null
    const used = new Set(st.schemas.map(x => x.name))
    let unique = `${rel.name} (ORM2)`
    for (let i = 2; used.has(unique); i++) unique = `${rel.name} (ORM2) ${i}`
    const schema = mkSchema(unique, 'orm2')
    const built = guessOrmSchema(st, relSchemaId, { schemaId: schema.id, surrogates, mappingName: `${rel.name} to ${unique}` })
    let carried = []
    set(s => ({ historyBatch: (s.historyBatch ?? 0) + 1 }))
    try {
      set(s => ({
        schemas: [...s.schemas, schema],
        objectTypes: [...s.objectTypes, ...built.objectTypes],
        facts: [...s.facts, ...built.facts],
        subtypes: [...s.subtypes, ...built.subtypes],
        constraints: [...s.constraints, ...built.constraints],
        diagrams: [...s.diagrams, built.diagram],
        mappings: [...(s.mappings ?? []), built.mapping],
        ...(built.namespaces?.length && { namespaces: [...(s.namespaces ?? []), ...built.namespaces] }),
        ...(built.groups?.length && { groups: [...(s.groups ?? []), ...built.groups] }),
        ...(built.propertyDefinitions?.length && { propertyDefinitions: [...(s.propertyDefinitions ?? []), ...built.propertyDefinitions] }),
        isDirty: true,
      }))
      get().setActiveDiagram(built.diagram.id)
      for (const c of built.constraints) get()._refreshInferredQueries(c.id)
      if (diagrams) carried = get().carrySchemaDiagrams(built.mapping.id, relSchemaId, built.diagram.id, { layout })
    } finally {
      set(s => ({ historyBatch: Math.max(0, (s.historyBatch ?? 1) - 1) }))
    }
    const n = built.stats
    get().setImportLog({ kind: 'guess', source: `${rel.name} (guessed ORM2 schema)`, entries: [
      { level: 'note', text: `Schema ${unique}: ${n.entityTypes} entity types, ${n.valueTypes} value types, ${n.factTypes} fact types${n.subtypes ? `, ${n.subtypes} subtypes` : ''}; ${n.junctions} junction tables became fact types${n.flags ? `; ${n.flags} boolean columns became unary fact types` : ''}${n.dropped ? `; ${n.dropped} surrogate keys dropped` : ''}` },
      { level: 'note', text: `Mapping ${built.mapping.name}: ${n.rules} rules (Mappings tab: Run →, Round trip)` },
      ...(carried.length ? [{ level: 'note', text: `Diagrams of ${rel.name} carried over: ${carried.length} (${carried.map(id => get().diagrams.find(d => d.id === id)?.name).join(', ')})` }] : []),
      ...built.log,
    ] })
    const svg = typeof document !== 'undefined' ? document.querySelector('.canvas-bg')?.closest('svg') : null
    const r = svg?.getBoundingClientRect()
    get().fitToContent?.(r?.width || 1200, r?.height || 700)
    get().setBottomPanelTab?.('mappings')
    get().setBottomPanelCollapsed?.(false)
    return { schemaId: schema.id, mappingId: built.mapping.id, stats: n }
  },

  // Derives an ORM2 schema from an RDF one (stage 3 of
  // docs/logic/owl-profile.tex, rdf/deriveOrm.js): a new ORM2 schema with one
  // diagram and the mapping from the RDF schema to it, as one undo step.
  // ident: { classId: 'iri' | keyConstraintId } overrides the defaults. With
  // assertions, each axiom and shape the ORM2 schema doesn't keep (constraint
  // accounting) is carried as its translation; the sample population is
  // carried by running the mapping. layout(state, diagramId) lays the new
  // diagram out. Returns { schemaId, mappingId, stats }.
  // With annotated (the default when the RDF schema came from FreeFBM's own
  // files), the ORM2 schema is the one their ffbm: annotations describe
  // (rdf/deriveAnnotated.js), and the choices of the analysis don't apply.
  // Generate ontology (stage 5 of docs/logic/owl-profile.tex): the ORM2
  // schema as the RDF schema its OWL export reads as, with a mapping to it,
  // as one undo step. Returns { schemaId, mappingId }.
  generateOntologyFromOrm(ormSchemaId, { name = null } = {}) {
    const st = get()
    const orm = st.schemas.find(x => x.id === ormSchemaId)
    if (!orm || (orm.profile ?? 'orm2') !== 'orm2') return null
    const used = new Set(st.schemas.map(x => x.name))
    const base = name ?? `${orm.name} (RDF)`
    let unique = base
    for (let i = 2; used.has(unique); i++) unique = `${base} ${i}`
    const schema = mkSchema(unique, 'rdf')
    const g = generateOntology(st, ormSchemaId, { schemaId: schema.id, name: unique })
    if (!g) return null
    set(s => ({ historyBatch: (s.historyBatch ?? 0) + 1 }))
    try {
      set(s => ({
        schemas: [...s.schemas, { ...schema, ...g.schemaRecord }],
        namespaces: [...(s.namespaces ?? []), ...g.namespaces],
        objectTypes: [...s.objectTypes, ...g.objectTypes],
        facts: [...s.facts, ...g.facts],
        subtypes: [...s.subtypes, ...g.subtypes],
        constraints: [...s.constraints, ...g.constraints],
        populations: { ...s.populations, ...g.populations },
        factPopulations: { ...s.factPopulations, ...g.factPopulations },
        diagrams: [...s.diagrams, g.diagram],
        mappings: [...(s.mappings ?? []), g.mapping],
        isDirty: true,
      }))
      get().setActiveDiagram?.(g.diagram.id)
    } finally {
      set(s => ({ historyBatch: Math.max(0, (s.historyBatch ?? 1) - 1) }))
    }
    get().setImportLog?.({ kind: 'generate', source: orm.name, entries: g.log })
    return { schemaId: schema.id, mappingId: g.mapping.id }
  },

  // File › Import schema › OWL ontology into this file…: an ontology (with
  // shapes and data) as a new RDF schema beside the open file's schemas, one
  // undo step (stage 6c: the ontologies a schema is aligned with, for Check
  // alignments). files: { ontology, shapes, data }. Returns its id.
  importRdfIntoModel(files, { name = null, file = null } = {}) {
    const st = get()
    const schema = mkSchema('Ontology', 'rdf')
    const r = importRdfInto(st, files, { schemaId: schema.id, name })
    const used = new Set(st.schemas.map(x => x.name))
    let unique = r.name
    for (let i = 2; used.has(unique); i++) unique = `${r.name} ${i}`
    const at = new Date().toISOString()
    const namespaces = r.namespaces.map(n => ({ ...n, source: { ...(n.source ?? { kind: 'owl' }), ...(file && { file }), at } }))
    set(s => ({ historyBatch: (s.historyBatch ?? 0) + 1 }))
    try {
      set(s => ({
        schemas: [...s.schemas, { ...schema, ...r.schemaRecord, name: unique }],
        namespaces: [...(s.namespaces ?? []), ...namespaces],
        objectTypes: [...s.objectTypes, ...r.objectTypes],
        facts: [...s.facts, ...r.facts],
        subtypes: [...s.subtypes, ...r.subtypes],
        constraints: [...s.constraints, ...r.constraints],
        populations: { ...s.populations, ...r.populations },
        factPopulations: { ...s.factPopulations, ...r.factPopulations },
        diagrams: [...s.diagrams, r.diagram],
        isDirty: true,
      }))
      get().setActiveDiagram?.(r.diagram.id)
    } finally {
      set(s => ({ historyBatch: Math.max(0, (s.historyBatch ?? 1) - 1) }))
    }
    const log = [...r.log, { level: 'note', text: `Schema ${unique} is a new RDF schema of this file, beside its other schemas.` }]
    const aligned = st.schemas.filter(x => (x.profile ?? 'orm2') === 'orm2' && hasAlignments(st, x.id))
    for (const o of aligned) log.push({ level: 'note', text: `${o.name} has alignments with other ontologies: Schema › Check alignments checks those with ${unique}.`, action: { label: 'Check alignments', run: 'checkAlignments', schemaId: o.id } })
    get().setImportLog?.({ kind: 'rdf-into', source: file ?? unique, entries: log })
    return schema.id
  },

  // Schema › Check alignments (stage 6c, alignments.js): the alignments of
  // an ontology-bound ORM2 schema as views from its generated RDF schema
  // (Generate ontology makes one first when there is none) into the RDF
  // schemas of the file that hold the terms aligned with, and back for the
  // equivalences. They replace the views an earlier check made, as one undo
  // step, and the Mappings tab shows them; the caller runs their contract
  // checks (runContract). Returns { viewIds, log } or null.
  checkAlignments(ormSchemaId) {
    let st = get()
    const orm = st.schemas.find(x => x.id === ormSchemaId)
    if (!orm || (orm.profile ?? 'orm2') !== 'orm2') return null
    const log = []
    set(s => ({ historyBatch: (s.historyBatch ?? 0) + 1 }))
    let views
    try {
      let rdfId = generatedRdfOf(st, ormSchemaId)
      if (!rdfId) {
        rdfId = get().generateOntologyFromOrm(ormSchemaId)?.schemaId ?? null
        st = get()
        if (rdfId) log.push({ level: 'note', text: `Generated ${st.schemas.find(x => x.id === rdfId)?.name}: the alignments are checked over the ontology Generate ontology writes.` })
      }
      const rdfName = st.schemas.find(x => x.id === rdfId)?.name
      if (rdfId) log.push({ level: 'note', text: `The alignments are read from ${orm.name} and checked over ${rdfName}, its generated ontology (generate it again after changing ${orm.name}).` })
      const r = alignmentViews(st, ormSchemaId, rdfId)
      views = r.views
      for (const t of r.notes) log.push({ level: 'warn', text: t })
      if (!r.alignments.length) log.push({ level: 'warn', text: `${orm.name} has no alignments (Inspector › Ontology › Alignments).` })
      for (const a of r.unknown) log.push({ level: 'warn', text: `${a.el.name ?? /[^#/]*$/.exec(a.iri ?? '')?.[0] ?? a.el.id} ${a.rel === 'equivalent' ? '≡' : a.rel === 'inverse' ? 'inverse of' : '⊑'} ${a.term}: no RDF schema of this file has this term, so this alignment is not checked (File › Import schema › OWL ontology into this file… brings the ontology in).` })
      for (const v of views) for (const t of v.alignment.issues) log.push({ level: 'warn', text: `${v.name}: ${t}` })
      for (const v of views) log.push({ level: 'note', text: `View ${v.name}: ${v.rules.length} rule${v.rules.length === 1 ? '' : 's'}. Its contract check says which axioms and shapes of ${st.schemas.find(x => x.id === v.targetSchemaId)?.name} the constraints of ${st.schemas.find(x => x.id === v.sourceSchemaId)?.name} guarantee.` })
      set(s => ({
        views: [...(s.views ?? []).filter(v => v.alignment?.ormSchemaId !== ormSchemaId), ...views],
        viewContracts: Object.fromEntries(Object.entries(s.viewContracts ?? {}).filter(([id]) => !(s.views ?? []).some(v => v.id === id && v.alignment?.ormSchemaId === ormSchemaId))),
        isDirty: true,
      }))
    } finally {
      set(s => ({ historyBatch: Math.max(0, (s.historyBatch ?? 1) - 1) }))
    }
    get().setBottomPanelTab?.('mappings')
    get().setBottomPanelCollapsed?.(false)
    get().setImportLog?.({ kind: 'alignments', source: orm.name, entries: log })
    return { viewIds: views.map(v => v.id), log }
  },

  deriveOrmFromRdf(rdfSchemaId, { ident = {}, merge = {}, asConstraints = {}, unaries = {}, reify = {}, assertions = true, diagrams = true, layout = null, annotated = true, name = null } = {}) {
    const st = get()
    const rdf = st.schemas.find(x => x.id === rdfSchemaId)
    if (!rdf) return null
    const used = new Set(st.schemas.map(x => x.name))
    let unique = name ?? `${rdf.name} (ORM2)`
    for (let i = 2; used.has(unique); i++) unique = `${name ?? `${rdf.name} (ORM2)`} ${i}`
    const schema = mkSchema(unique, 'orm2')
    const fromAnnotations = annotated && annotatedSourceOf(st, rdfSchemaId)
    const built = (fromAnnotations && deriveAnnotated(st, rdfSchemaId, { schemaId: schema.id, name: unique, mappingName: `${rdf.name} to ${unique}` }))
      || deriveOrmSchema(st, rdfSchemaId, { schemaId: schema.id, ident, merge, asConstraints, unaries, reify, mappingName: `${rdf.name} to ${unique}` })
    if (built.namespaceId) schema.namespaceId = built.namespaceId
    if (built.schemaOwl) schema.owl = built.schemaOwl
    let added = [], carried = null, twins = [], laid = []
    set(s => ({ historyBatch: (s.historyBatch ?? 0) + 1 }))
    try {
      set(s => ({
        schemas: [...s.schemas, schema],
        objectTypes: [...s.objectTypes, ...built.objectTypes],
        facts: [...s.facts, ...built.facts],
        subtypes: [...s.subtypes, ...built.subtypes],
        constraints: [...s.constraints, ...built.constraints],
        diagrams: [...s.diagrams, built.diagram],
        mappings: [...(s.mappings ?? []), built.mapping],
        ...(built.namespaces?.length && { namespaces: [...(s.namespaces ?? []), ...built.namespaces] }),
        ...(built.groups?.length && { groups: [...(s.groups ?? []), ...built.groups] }),
        ...(built.propertyDefinitions?.length && { propertyDefinitions: [...(s.propertyDefinitions ?? []), ...built.propertyDefinitions] }),
        isDirty: true,
      }))
      get().setActiveDiagram(built.diagram.id)
      for (const c of built.constraints) get()._refreshInferredQueries(c.id)
      if (assertions) {
        try { added = carryLost(get, get().mappings.find(m => m.id === built.mapping.id), rdfSchemaId, null, { to: unique }) }
        catch (err) { added = [`Axioms and shapes the ORM2 schema doesn't keep were not carried: ${err?.message ?? err}`] }
      }
      // the sample population
      const now = get()
      const rdfIds = new Set([...now.objectTypes, ...now.facts].filter(x => x.schemaId === rdfSchemaId).map(x => x.id))
      // from FreeFBM's own files: the data graph read as the OWL import reads it
      const own = built.stats?.annotated ? (() => { try { return annotatedPopulation(now, rdfSchemaId, schema.id, unique) } catch { return null } })() : null
      if (own) {
        set(s => ({
          populations: { ...s.populations, ...own.populations },
          factPopulations: { ...s.factPopulations, ...own.factPopulations },
          subtypeMappings: { ...s.subtypeMappings, ...own.subtypeMappings },
          nestedEntityMappings: { ...s.nestedEntityMappings, ...own.nestedEntityMappings },
        }))
        const n = built.objectTypes.filter(o => o.kind === 'entity').reduce((k, o) => k + (own.populations?.[o.id]?.length ?? 0), 0)
        carried = { n, problems: [], read: true }
      } else if ([...rdfIds].some(id => now.populations?.[id]?.length || now.factPopulations?.[id]?.length)) {
        try {
          const run = runMapping(now, built.mapping, 'forward')
          set(s => ({ ...withRunApplied(s, run) }))
          const n = built.objectTypes.filter(o => o.kind === 'entity').reduce((k, o) => k + (run.populations?.[o.id]?.length ?? 0), 0)
          carried = { n, problems: run.log.filter(l => l.level !== 'note') }
        } catch (err) {
          carried = { n: 0, problems: [{ level: 'warn', text: `The population was not carried over: ${err?.message ?? err}` }] }
        }
      }
      laid = layoutDerived(get, built.diagram.id, layout)
      if (diagrams) twins = get().carrySchemaDiagrams(built.mapping.id, rdfSchemaId, built.diagram.id, { layout })
    } finally {
      set(s => ({ historyBatch: Math.max(0, (s.historyBatch ?? 1) - 1) }))
    }
    const n = built.stats
    get().setImportLog({ kind: 'derive', source: `${rdf.name} (derived ORM2 schema)`, entries: [
      { level: 'note', text: `Schema ${unique}: ${n.entityTypes} entity types, ${n.valueTypes} value types, ${n.factTypes} fact types${n.subtypes ? `, ${n.subtypes} subtype links` : ''}${n.keys ? `; ${n.keys} classes identified by a key` : ''}` },
      { level: 'note', text: `Mapping ${built.mapping.name}: ${n.rules} rules (Mappings tab: Run, Round trip, Account for constraints)` },
      ...added.map(text => ({ level: /^Added/.test(text) ? 'note' : 'warn', text })),
      ...(carried ? [{ level: 'note', text: carried.read ? `Read the sample population from the data graph: ${carried.n} instances` : `Carried the population over by running the mapping: ${carried.n} instances` }, ...carried.problems.slice(0, 20).map(l => ({ level: 'warn', text: l.text }))] : []),
      ...(twins.length ? [{ level: 'note', text: `Diagrams of ${rdf.name} carried over: ${twins.length}` }] : []),
      ...laid,
      ...built.log,
    ] })
    const svg = typeof document !== 'undefined' ? document.querySelector('.canvas-bg')?.closest('svg') : null
    const r = svg?.getBoundingClientRect()
    get().fitToContent?.(r?.width || 1200, r?.height || 700)
    return { schemaId: schema.id, mappingId: built.mapping.id, stats: n }
  },

  // Generates a relational schema from an ORM2 one (workbench step 13,
  // relational/rmap.js): a new relational schema with one diagram of its
  // tables, and the mapping from the ORM2 schema to it, as one undo step. The
  // ORM2 schema's population, if any, is carried over by running the mapping.
  // surrogates: 'never' | 'composite' | 'always'; overrides: { typeId: bool }.
  // With diagrams, each diagram of the ORM2 schema gets a twin in the new one
  // (carrySchemaDiagrams), laid out by layout. With assertions, each ORM2
  // constraint the tables don't keep (constraint accounting) is added to the
  // new schema as its translation (a CHECK, a graphical constraint over
  // columns, or an assertion), so the two schemas say the same; what
  // PostgreSQL can't enforce of that is reported when the DDL is exported.
  // Returns { schemaId, mappingId, sql }.
  generateRelationalFromOrm(ormSchemaId, { surrogates = 'never', overrides = {}, diagrams = true, layout = null, assertions = true, views = null } = {}) {
    // (The dialog's choices of views are kept on the elements, part of this
    // undo step, so the Inspector and the next Generate see them.)
    const st = withViewChoices(get(), views)
    const orm = st.schemas.find(x => x.id === ormSchemaId)
    if (!orm) return null
    const used = new Set(st.schemas.map(x => x.name))
    let unique = `${orm.name} (SQL)`
    for (let i = 2; used.has(unique); i++) unique = `${orm.name} (SQL) ${i}`
    const schema = mkSchema(unique, 'relational')
    const g = generateRelational(st, ormSchemaId, { schemaId: schema.id, surrogates, overrides, mappingName: `${orm.name} to ${unique}`, schemaName: orm.name })
    const built = g.built
    if (built.diagram) built.diagram.profileId = built.diagram.profileId ?? RELATIONAL_DATATYPES
    let carried = null, twins = [], added = []
    set(s => ({ historyBatch: (s.historyBatch ?? 0) + 1 }))
    try {
      set(s0 => { const s = withViewChoices(s0, views); return {
        schemas: [...s.schemas, schema],
        objectTypes: [...s.objectTypes, ...built.objectTypes],
        facts: [...s.facts, ...built.facts],
        constraints: [...s.constraints, ...built.constraints],
        diagrams: [...s.diagrams, built.diagram],
        mappings: [...(s.mappings ?? []), g.mapping],
        isDirty: true,
      } })
      get().setActiveDiagram(built.diagram.id)
      for (const c of built.constraints) get()._refreshInferredQueries(c.id)
      if (assertions) {
        // Derived elements written without a view: constraints over them
        // carried with their rules unfolded; what can't be is kept for the
        // export report.
        const unfold = new Set([...(g.plan.notViews ?? [])].filter(id => [...st.objectTypes, ...st.facts].find(x => x.id === id)?.derivation === 'derived'))
        const semi = new Set([...(g.plan.notViews ?? [])].filter(id => [...st.objectTypes, ...st.facts].find(x => x.id === id)?.derivation === 'semiDerived'))
        const uncarried = []
        try { added = carryLost(get, get().mappings.find(m => m.id === g.mapping.id), ormSchemaId, null, { to: unique, unfold, uncarried, semi }) }
        catch (err) { added = [`Constraints the tables don't keep were not added: ${err?.message ?? err}`] }
        if (uncarried.length) set(s => ({ schemas: s.schemas.map(x => (x.id === schema.id ? { ...x, uncarried } : x)) }))
      }
      if (diagrams) twins = get().carrySchemaDiagrams(g.mapping.id, ormSchemaId, built.diagram.id, { layout })
      // The sample population, carried over.
      const now = get()
      const ormIds = new Set([...now.objectTypes, ...now.facts].filter(x => x.schemaId === ormSchemaId).map(x => x.id))
      const hasPop = [...ormIds].some(id => now.populations?.[id]?.length || now.factPopulations?.[id]?.length)
      if (hasPop) {
        try {
          const run = runMapping(now, g.mapping, 'forward')
          // (Surrogates the run invents, ⟨…⟩, numbered 1, 2, … as a database would.)
          set(s => { const s2 = { ...s, ...withRunApplied(s, run) }; return { ...s2, ...numberInvented(s2, schema.id) } })
          const rows = built.objectTypes.filter(o => o.kind === 'entity').reduce((n, o) => n + (run.populations?.[o.id]?.length ?? 0), 0)
          carried = { rows, problems: run.log.filter(l => l.level !== 'note') }
        } catch (err) {
          carried = { rows: 0, problems: [{ level: 'warn', text: `The population was not carried over: ${err?.message ?? err}` }] }
        }
      }
    } finally {
      set(s => ({ historyBatch: Math.max(0, (s.historyBatch ?? 1) - 1) }))
    }
    const n = built.stats ?? {}
    get().setImportLog({ kind: 'generate', source: `${orm.name}`, entries: [
      { level: 'note', text: `Schema ${unique}: ${n.tables ?? '?'} tables with ${n.columns ?? '?'} columns, ${n.keys ?? 0} keys, ${n.foreignKeys ?? 0} foreign keys (File › Export schema › SQL DDL… writes them)` },
      { level: 'note', text: `Mapping ${g.mapping.name}: ${g.mapping.rules.length} rules. Accounting in the Mappings tab lists the constraints the tables don't keep` },
      ...added.map(text => ({ level: /^Added/.test(text) ? 'note' : 'warn', text })),
      ...(twins.length ? [{ level: 'note', text: `Diagrams of ${orm.name} carried over: ${twins.length} (${twins.map(id => get().diagrams.find(d => d.id === id)?.name).join(', ')})` }] : []),
      ...(carried ? [{ level: 'note', text: `Carried the population over by running the mapping: ${carried.rows} rows` }, ...carried.problems.slice(0, 20).map(l => ({ level: 'warn', text: l.text }))] : []),
      ...g.log.filter(l => !/^\d+ tables:/.test(l.text)),
    ] })
    const svg = typeof document !== 'undefined' ? document.querySelector('.canvas-bg')?.closest('svg') : null
    const r = svg?.getBoundingClientRect()
    get().fitToContent?.(r?.width || 1200, r?.height || 700)
    return { schemaId: schema.id, mappingId: g.mapping.id, sql: g.sql }
  },

  // The active relational schema as PostgreSQL DDL: { sql, warnings }.
  exportPostgresDdl(schemaId = activeSchemaIdOf(get()), options = {}) {
    return exportPostgresDdl(get(), schemaId, options)
  },

  // The DDL for the schema's SQL target (relational/sqlExport.js).
  exportSqlDdl(schemaId = activeSchemaIdOf(get()), options = {}) {
    return exportSqlDdl(get(), schemaId, options)
  },

  // Activates the schema by switching to its first diagram.
  setActiveSchema(id) {
    const s = get()
    const cur = s.diagrams.find(d => d.id === s.activeDiagramId)
    if (activeSchemaIdOf(s) === id && !cur?.mappingId) return
    const target = s.diagrams.find(d => d.schemaId === id && !d.mappingId)
    if (target) get().setActiveDiagram(target.id)
  },
})

// Lays out a derived schema's diagram as the OWL import lays out its own:
// past 250 types and fact types it starts empty, past 60 external
// constraints it shows them off the diagram. Returns log entries.
function layoutDerived(get, diagramId, layout) {
  const out = []
  const d = get().diagrams.find(x => x.id === diagramId)
  if (!d || !layout) return out
  const n = d.occurrences?.length ?? 0, c = d.constraintOccurrences?.length ?? 0
  if (n > 250) {
    get().applyDiagramLayout(diagramId, { diagram: { ...d, occurrences: [], constraintOccurrences: [], subtypeOccurrences: [], subtypeEndpointOccs: {} } })
    out.push({ level: 'note', text: `The schema has ${n} types and fact types, too many for one diagram: the diagram starts empty. Grow (right of the diagram tabs) offers starting points and adds neighbours.` })
    return out
  }
  if (c > 60) {
    get().applyDiagramLayout(diagramId, { diagram: { ...d, constraintOccurrences: [] } })
    out.push({ level: 'note', text: `The schema has ${c} external constraints, too many to place on the diagram: the Browser's ready filter lists them, with Add all ready to put them on the diagram.`, action: { label: 'Show ready elements', run: 'browserReady' } })
  }
  try {
    const res = layout(get(), diagramId)
    if (res) get().applyDiagramLayout(diagramId, res)
  } catch (err) { out.push({ level: 'warn', text: `The diagram could not be laid out (${err?.message ?? err}); use Auto layout.` }) }
  return out
}

// Whether an ORM2 schema has elements aligned with other ontologies
export function hasAlignments(state, schemaId) {
  return [...(state.objectTypes ?? []), ...(state.facts ?? [])].some(x => x.schemaId === schemaId && x.owl?.align?.length)
}
