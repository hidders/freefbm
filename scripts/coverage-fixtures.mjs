// Variants of the sample for scripts/population-coverage-check.mjs: each adds
// constraints of a kind or shape the sample lacks, or takes away what the
// editor normally adds (the queries of external constraints, as in older or
// imported files). apply(file) changes a copy of sample.ffbm (version 2
// format) and returns it.

const constraint = (id, constraintType, sequences, extra = {}) => ({
  id, kind: 'constraint', constraintType, x: 0, y: 0, sequences, queries: sequences.map(() => null),
  frequency: null, exhaustive: true, exclusive: false, subtypeIds: [], ...extra,
})
const role = (factId, roleIndex) => ({ kind: 'role', factId, roleIndex })
const factType = (id, players, reading, extra = {}) => ({
  id, kind: 'fact', x: 0, y: 0, arity: players.length,
  roles: players.map((objectTypeId, i) => ({ id: `${id}_r${i}`, objectTypeId, roleName: '', mandatory: false })),
  readingParts: ['', reading, ''], alternativeReadings: [], uniqueness: [{ id: `${id}_uc`, roles: [0] }],
  preferredUniqueness: [], internalFrequency: [], implicitLinks: [], ...extra,
})
// A query graph: fact atoms with the sequence positions they give, joined
// through object type atoms (links: [factAtom, roleIndex, typeAtom]).
const graph = (types, facts, links) => ({
  atoms: [
    ...types.map(([id, originalId, isOutput = false]) => ({ id, kind: 'objectType', originalId, isOutput })),
    ...facts.map(([id, originalId, seeded]) => ({ id, kind: 'fact', originalId, isOutput: false,
      seededRoles: seeded.map(([roleIndex, seqPosition]) => ({ roleIndex, seqPosition })) })),
  ],
  links: links.map(([atomId, roleIndex, variableId]) => ({ atomId, roleIndex, variableId })),
})

const OFFERING = 'n1792654764379_4'
const LINK_QUERIES = () => [graph([], [['a', 'f_coordinates', [[1, 0]]]], []), graph([], [['a', `${OFFERING}_il_0`, [[1, 0]]]], [])]
const sch = (file) => file.schema

export const VARIANTS = [
  {
    name: 'cardinality ranges',
    apply(file) {
      const ot = (id) => sch(file).objectTypes.find(o => o.id === id)
      const fact = (id) => sch(file).factTypes.find(f => f.id === id)
      ot('ot_Course').cardinalityRange = [{ type: 'range', lower: '3', upper: '5' }]
      ot('ot_Lecturer').cardinalityRange = [{ type: 'single', value: '2' }]
      fact(OFFERING).cardinalityRange = [{ type: 'upper', upper: '8' }]
      fact('f_coordinates').roles[0].cardinalityRange = [{ type: 'upper', upper: '2' }]
      fact('f_hasPhone').roles[0].cardinalityRange = [{ type: 'lower', lower: '3' }]
      return file
    },
  },
  {
    name: 'more external constraints',
    apply(file) {
      const s = sch(file)
      // Course has maximum Credits, compared with its Credits.
      s.factTypes.push(factType('f_maxCredits', ['ot_Course', 'ot_Credits'], 'has maximum'))
      file.factPopulations.f_maxCredits = [['DB1', '15'], ['DB2', '30'], ['LOG1', '15'], ['KR3', '30']]
      s.externalConstraints.push(
        constraint('c_vcCredits', 'valueComparison', [[role('f_hasCredits', 1), role('f_maxCredits', 1)]], {
          operator: '≤',
          queries: [graph([['v', 'ot_Course']], [['a', 'f_hasCredits', [[1, 0]]], ['b', 'f_maxCredits', [[1, 1]]]], [['a', 0, 'v'], ['b', 0, 'v']])],
        }),
        // At most two rooms with one number across buildings: a frequency
        // over roles of two fact types.
        constraint('c_freqRoom', 'frequency', [[role('f_roomInBuilding', 1), role('f_roomHasNr', 1)]], {
          frequency: [{ type: 'upper', upper: '1' }], targetObjectTypeId: 'ot_Room',
          queries: [graph([['v', 'ot_Room', true]], [['a', 'f_roomInBuilding', [[1, 0]]], ['b', 'f_roomHasNr', [[1, 1]]]], [['a', 0, 'v'], ['b', 0, 'v']])],
        }),
        // At most two courses of one staff member with the same credits.
        constraint('c_freqCoord', 'frequency', [[role('f_hasCredits', 1), role('f_coordinates', 0)]], {
          frequency: [{ type: 'upper', upper: '2' }], targetObjectTypeId: 'ot_Course',
          queries: [graph([['v', 'ot_Course', true]], [['a', 'f_hasCredits', [[1, 0]]], ['b', 'f_coordinates', [[0, 1]]]], [['a', 0, 'v'], ['b', 1, 'v']])],
        }),
        // Every staff member coordinates a course or is qualified for a course
        // that is a prerequisite: a join path in the second sequence.
        constraint('c_orJoin', 'inclusiveOr', [[role('f_coordinates', 0)], [role('f_qualified', 0)]], {
          targetObjectTypeId: 'ot_Staff',
          queries: [graph([], [['a', 'f_coordinates', [[0, 0]]]], []),
            graph([['v', 'ot_Course']], [['a', 'f_qualified', [[0, 0]]], ['b', 'f_prereq', []]], [['a', 1, 'v'], ['b', 0, 'v']])],
        }),
        constraint('c_xorJoin', 'exclusiveOr', [[role('f_coordinates', 0)], [role('f_qualified', 0)]], {
          targetObjectTypeId: 'ot_Staff',
          queries: [graph([], [['a', 'f_coordinates', [[0, 0]]]], []),
            graph([['v', 'ot_Course']], [['a', 'f_qualified', [[0, 0]]], ['b', 'f_prereq', []]], [['a', 1, 'v'], ['b', 0, 'v']])],
        }),
        // Every course is coordinated or offered: a role of an implied link.
        constraint('c_orLink', 'inclusiveOr', [[role('f_coordinates', 1)], [role(`${OFFERING}_il_0`, 1)]], { targetObjectTypeId: 'ot_Course', queries: LINK_QUERIES() }),
        constraint('c_xorLink', 'exclusiveOr', [[role('f_coordinates', 1)], [role(`${OFFERING}_il_0`, 1)]], { targetObjectTypeId: 'ot_Course', queries: LINK_QUERIES() }),
        // The same without queries: no formula yet, and not checked.
        constraint('c_orLinkBare', 'inclusiveOr', [[role('f_coordinates', 1)], [role(`${OFFERING}_il_0`, 1)]], { targetObjectTypeId: 'ot_Course' }),
      )
      return file
    },
  },
  {
    name: 'ring kinds and deontic constraints',
    apply(file) {
      const s = sch(file)
      const ring = s.externalConstraints.find(c => c.id === 'c_prereqRing')
      for (const rt of ['irreflexive', 'reflexive', 'purely-reflexive', 'asymmetric', 'symmetric', 'antisymmetric',
        'transitive', 'intransitive', 'strongly-intransitive', 'acyclic'])
        s.externalConstraints.push({ ...JSON.parse(JSON.stringify(ring)), id: `c_ring_${rt}`, ringTypes: [rt] })
      // Deontic versions of a few constraints, and frequencies that break.
      const fact = (id) => s.factTypes.find(f => f.id === id)
      fact('f_enrols').internalFrequency[0].range = [{ type: 'range', lower: '2', upper: '2' }]
      fact('f_enrols').internalFrequency[0].deontic = true
      fact('f_hasPhone').roles[0].mandatory = true
      fact('f_hasPhone').roles[0].mandatoryDeontic = true
      fact('f_hasCredits').roles[0].cardinalityRange = [{ type: 'upper', upper: '3' }]
      fact('f_hasCredits').roles[0].cardinalityRangeDeontic = true
      s.objectTypes.find(o => o.id === 'ot_Professor').cardinalityRange = [{ type: 'single', value: '1' }]
      s.objectTypes.find(o => o.id === 'ot_Professor').cardinalityRangeDeontic = true
      fact('f_hasTitle').deonticUniqueness = [[1]]
      s.externalConstraints.find(c => c.id === 'c_notBoth').deontic = true
      s.externalConstraints.find(c => c.id === 'c_emailOrPhone').deontic = true
      s.objectTypes.find(o => o.id === 'ot_Grade').valueRangeDeontic = true
      return file
    },
  },
  {
    // Constraints that OWL axioms and SHACL Core shapes say exactly (the OWL
    // export's Table tab:constraints): set comparisons between single roles
    // of one player and between the role pairs of two binaries with the same
    // players (in either order), exclusion of subtypes, a frequency of one
    // role with a lower bound, and role value ranges with open bounds.
    name: 'exact constraints',
    apply(file) {
      const s = sch(file)
      const fact = (id) => s.factTypes.find(f => f.id === id)
      s.externalConstraints.push(
        constraint('c_pairSubset', 'subset', [[role('f_coordinates', 0), role('f_coordinates', 1)], [role('f_qualified', 0), role('f_qualified', 1)]]),
        constraint('c_pairEq', 'equality', [[role('f_coordinates', 0), role('f_coordinates', 1)], [role('f_qualified', 0), role('f_qualified', 1)]]),
        constraint('c_pairExclRev', 'exclusion', [[role('f_coordinates', 1), role('f_coordinates', 0)], [role('f_qualified', 1), role('f_qualified', 0)]]),
        constraint('c_pairExclInv', 'exclusion', [[role('f_prereq', 0), role('f_prereq', 1)], [role('f_prereq', 1), role('f_prereq', 0)]]),
        constraint('c_roleSubset', 'subset', [[role('f_coordinates', 0)], [role('f_qualified', 0)]]),
        constraint('c_roleExcl', 'exclusion', [[role('f_hasOffice', 0)], [role('f_coordinates', 0)], [role('f_qualified', 0)]]),
        constraint('c_roleEqFar', 'equality', [[role('f_coordinates', 1)], [role('f_qualified', 1)]]),
        constraint('c_subExcl', 'exclusion', [[{ kind: 'subtype', subtypeId: 'st_Professor' }], [{ kind: 'subtype', subtypeId: 'st_Lecturer' }]]),
      )
      fact('f_qualified').internalFrequency = [{ id: 'if_qual', roles: [0], range: [{ type: 'range', lower: '2', upper: '3' }] }]
      fact('f_prereq').internalFrequency = [{ id: 'if_pre', roles: [1], range: [{ type: 'lower', lower: '2' }] }]
      fact('f_hasCredits').roles[1].valueRange = [{ type: 'range', lower: '15', lowerOpen: true, upper: '30' }, { type: 'single', value: '15' }]
      return file
    },
  },
  {
    // Derived and semi-derived types and fact types (OWL export stage 4):
    // a subtype defined by playing a role (an OWL class expression), one by
    // a count (semi-derived), by a value comparison and by a negation, a
    // join of two binaries (a property chain), a copy of one (a
    // subproperty), a transitive closure of one property, a semi-derived
    // copy, a computed role, an aggregate (not checked), and a constraint
    // over derived types.
    name: 'derived elements',
    apply(file) {
      const s = sch(file)
      const entity = (id, name, extra) => ({ id, kind: 'entity', name, x: 0, y: 0, ...extra })
      const sub = (id, subId, superId) => ({ id, kind: 'subtype', subId, superId, inheritsPreferredIdentifier: true })
      const S = 'subject'
      s.objectTypes.push(
        entity('ot_TA', 'TeachingAssistant', { derivation: 'derived',
          derivationRule: { t: 'exists', v: { id: 'c', typeId: 'ot_Course' }, body: { t: 'fact', factId: 'f_assists', args: [S, 'c'] } } }),
        entity('ot_Busy', 'BusyStudent', { derivation: 'semiDerived',
          derivationRule: { t: 'count', op: '≥', n: 2, v: { id: 'c', typeId: 'ot_Course' }, body: { t: 'fact', factId: 'f_enrols', args: [S, 'c'] } } }),
        entity('ot_Heavy', 'HeavyCourse', { derivation: 'derived',
          derivationRule: { t: 'exists', v: { id: 'k', typeId: 'ot_Credits' }, body: { t: 'and', args: [
            { t: 'fact', factId: 'f_hasCredits', args: [S, 'k'] }, { t: 'vcmp', op: '≥', left: { t: 'var', id: 'k' }, right: { t: 'const', text: '30' } }] } } }),
        entity('ot_Free', 'FreeStudent', { derivation: 'derived',
          derivationRule: { t: 'not', arg: { t: 'exists', v: { id: 'c', typeId: 'ot_Course' }, body: { t: 'fact', factId: 'f_enrols', args: [S, 'c'] } } } }),
      )
      // computed values go to value types of their own (Credits has a value range)
      const credits = s.objectTypes.find(o => o.id === 'ot_Credits')
      s.objectTypes.push({ id: 'ot_Load', kind: 'value', name: 'Load', x: 0, y: 0, datatypeAssignment: credits.datatypeAssignment },
        { id: 'ot_Count', kind: 'value', name: 'Count', x: 0, y: 0, datatypeAssignment: credits.datatypeAssignment })
      s.subtypes.push(sub('st_TA', 'ot_TA', 'ot_Student'), sub('st_Busy', 'ot_Busy', 'ot_Student'),
        sub('st_Heavy', 'ot_Heavy', 'ot_Course'), sub('st_Free', 'ot_Free', 'ot_Student'))
      const rule = (body, extra = {}) => ({ extraVars: [], terms: {}, body, ...extra })
      s.factTypes.push(
        factType('f_studiesWith', ['ot_Student', 'ot_Staff'], 'studies with', { uniqueness: [], derivation: 'derived',
          derivationRule: rule({ t: 'exists', v: { id: 'c', typeId: 'ot_Course' }, body: { t: 'and', args: [
            { t: 'fact', factId: 'f_assists', args: ['role:f_studiesWith_r0', 'c'] },
            { t: 'fact', factId: 'f_coordinates', args: ['role:f_studiesWith_r1', 'c'] }] } }) }),
        factType('f_mayTeach', ['ot_Staff', 'ot_Course'], 'may teach', { uniqueness: [], derivation: 'derived',
          derivationRule: rule({ t: 'fact', factId: 'f_qualified', args: ['role:f_mayTeach_r0', 'role:f_mayTeach_r1'] }) }),
        factType('f_requires', ['ot_Course', 'ot_Course'], 'comes before', { uniqueness: [], derivation: 'derived',
          derivationRule: rule({ t: 'tc', star: false, vars: [{ id: 'a', typeId: 'ot_Course' }, { id: 'b', typeId: 'ot_Course' }],
            body: { t: 'fact', factId: 'f_prereq', args: ['a', 'b'] }, args: ['role:f_requires_r0', 'role:f_requires_r1'] }) }),
        factType('f_knowsOf', ['ot_Student', 'ot_Course'], 'knows of', { uniqueness: [{ id: 'f_knowsOf_uc', roles: [0, 1] }], derivation: 'semiDerived',
          derivationRule: rule({ t: 'fact', factId: 'f_assists', args: ['role:f_knowsOf_r0', 'role:f_knowsOf_r1'] }) }),
        factType('f_doubleCredits', ['ot_Course', 'ot_Load'], 'counts double as', { derivation: 'derived',
          derivationRule: { extraVars: [{ id: 'k', typeId: 'ot_Credits' }], body: { t: 'fact', factId: 'f_hasCredits', args: ['role:f_doubleCredits_r0', 'k'] },
            terms: { f_doubleCredits_r1: { t: 'op', op: 'mul', args: [{ t: 'var', id: 'k' }, { t: 'const', text: '2' }] } } } }),
        factType('f_enrolled', ['ot_Course', 'ot_Count'], 'has as number of enrolments', { derivation: 'derived',
          derivationRule: { extraVars: [], body: { t: 'true' }, terms: {
            f_enrolled_r1: { t: 'agg', fn: 'count', distinct: false, vars: [{ id: 's', typeId: 'ot_Student' }],
              cond: { t: 'fact', factId: 'f_enrols', args: ['s', 'role:f_enrolled_r0'] } } } } }),
      )
      s.externalConstraints.push(constraint('c_freeBusy', 'exclusion', [[{ kind: 'subtype', subtypeId: 'st_Free' }], [{ kind: 'subtype', subtypeId: 'st_Busy' }]]))
      // the stored part of the semi-derived elements holds what their rules derive, and more
      file.populations.ot_Busy = ['P1', 'P2', 'P3']
      file.factPopulations.f_knowsOf = [['P3', 'DB1'], ['P1', 'KR3']]
      return file
    },
  },
  {
    name: 'namespaces',
    // Two namespaces (docs/logic/namespaces.tex): the default one with an IRI
    // of its own, the other below it, holding staff types, two fact types and
    // a value type named as one of the default namespace's.
    apply(file) {
      const s = sch(file)
      s.namespaces = [
        { id: 'ns_univ', prefix: 'univ', label: 'University', colour: '#0072B2', iri: 'http://example.org/university#', description: 'Terms of the university.', source: { kind: 'created' } },
        { id: 'ns_hr', prefix: 'hr', label: 'Human resources', colour: '#009E73', source: { kind: 'created' } },
      ]
      s.schemas[0].namespaceId = 'ns_univ'
      for (const o of s.objectTypes) if (['ot_Staff', 'ot_Professor', 'ot_Lecturer'].includes(o.id)) o.namespaceId = 'ns_hr'
      for (const f of s.factTypes) if (['f_hasOffice', 'f_hasName'].includes(f.id)) f.namespaceId = 'ns_hr'
      const credits = s.objectTypes.find(o => o.id === 'ot_Credits')
      s.objectTypes.push({ id: 'ot_hrCredits', kind: 'value', name: 'Credits', x: 0, y: 0, namespaceId: 'ns_hr', datatypeAssignment: credits.datatypeAssignment, schemaId: credits.schemaId })
      return file
    },
  },
  {
    name: 'named individuals',
    // An ontology-bound schema (owl-profile.tex, sec:ontomode): Building is
    // reference data, its codes a list of values whose buildings are named
    // individuals of the ontology (feature 8), and Person's and Building's
    // nodes are named by IRI templates (feature 3).
    apply(file) {
      const s = sch(file)
      s.schemas[0].owl = { bound: true, dataNs: 'http://example.org/university/id/' }
      const ot = (id) => s.objectTypes.find(o => o.id === id)
      ot('ot_BuildingCode').valueRange = [{ type: 'single', value: 'MAL' }, { type: 'single', value: 'CLO' }]
      ot('ot_Building').owl = { individuals: true, iriTemplate: 'building/{1}' }
      ot('ot_Person').owl = { iriTemplate: 'person/{PersonNr}' }
      return file
    },
  },
  {
    name: 'encoding choices',
    // Feature 5 of owl-profile.tex's sec:ontomode, in an ontology-bound
    // schema: a unary written as a boolean property (Student is part-time,
    // with a constraint over it), an objectified fact type whose role
    // properties have names of their own, and value types written as plain
    // XML Schema types (Grade with a range, Season with a list of values).
    apply(file) {
      const s = sch(file)
      const sid = s.factTypes[0].schemaId
      s.schemas[0].owl = { bound: true }
      s.factTypes.push(factType('f_partTime', ['ot_Student'], 'is part-time', { schemaId: sid, readingParts: ['', 'is part-time'], owl: { encoding: 'property', property: 'partTime' } }))
      s.factTypes.find(f => f.id === 'f_enrols').owl = { roles: ['enrolledStudent', 'enrolledCourse'] }
      const ot = (id) => s.objectTypes.find(o => o.id === id)
      ot('ot_Grade').owl = { datatype: 'plain' }
      ot('n1792595515478_2').owl = { datatype: 'plain' }
      // a part-time student assists in no course (an exclusion with the unary's role)
      const assists = s.factTypes.find(f => f.roles.length === 2 && f.roles[0].objectTypeId === 'ot_Student' && /assist/.test((f.readingParts ?? []).join(' ')))
      if (assists) s.externalConstraints.push(constraint('c_partTimeNoAssist', 'exclusion', [[role('f_partTime', 0)], [role(assists.id, 0)]], { schemaId: sid, name: 'part-time students do not assist' }))
      const assisting = new Set((file.factPopulations[assists?.id] ?? []).map(t => t[0]))
      file.factPopulations.f_partTime = (file.populations.ot_Student ?? []).filter(x => !assisting.has(x)).slice(0, 1).map(x => [x])
      return file
    },
  },
  {
    name: 'language-tagged text',
    // Feature 6 of owl-profile.tex's sec:ontomode: a value type of
    // rdf:langString (texts with their language), a course's labels with at
    // most one per language (SHACL's sh:uniqueLang) in English, Dutch or
    // French (sh:languageIn), and a rule that reads a label's language.
    apply(file) {
      const s = sch(file)
      const sid = s.factTypes[0].schemaId
      s.objectTypes.push({ id: 'ot_Label', kind: 'value', name: 'Label', x: 0, y: 0, schemaId: sid,
        datatypeAssignment: { profileId: 'xmlschema', datatypeId: 'rdf:langString', params: {} } })
      s.objectTypes.push({ id: 'ot_Lang', kind: 'value', name: 'LanguageCode', x: 0, y: 0, schemaId: sid,
        datatypeAssignment: { profileId: 'xmlschema', datatypeId: 'xs:language', params: {} } })
      s.factTypes.push(factType('f_courseLabel', ['ot_Course', 'ot_Label'], 'is labelled', { schemaId: sid, uniqueness: [{ id: 'f_courseLabel_uc', roles: [0, 1] }] }))
      s.factTypes.push(factType('f_labelledIn', ['ot_Course', 'ot_Lang'], 'is labelled in', { schemaId: sid, uniqueness: [{ id: 'f_labelledIn_uc', roles: [0, 1] }],
        derivation: 'derived', derivationRule: { extraVars: [{ id: 'l', typeId: 'ot_Label' }], body: { t: 'fact', factId: 'f_courseLabel', args: ['role:f_labelledIn_r0', 'l'] },
          terms: { f_labelledIn_r1: { t: 'op', op: 'lang', args: [{ t: 'var', id: 'l' }] } } } }))
      const lang = (id) => ({ t: 'op', op: 'lang', args: [{ t: 'var', id }] })
      const fact = (factId, args) => ({ t: 'fact', factId, args })
      s.externalConstraints.push({ id: 'c_uniqueLang', kind: 'constraint', constraintType: 'formula', x: 0, y: 0, name: 'one label per language',
        schemaId: sid, roleSequences: [], subtypeIds: [],
        rule: { t: 'forall', v: { id: 'c', typeId: 'ot_Course' }, body: { t: 'forall', v: { id: 'l1', typeId: 'ot_Label' }, body: { t: 'forall', v: { id: 'l2', typeId: 'ot_Label' },
          body: { t: 'implies', left: { t: 'and', args: [fact('f_courseLabel', ['c', 'l1']), fact('f_courseLabel', ['c', 'l2']), { t: 'vcmp', op: '≈', left: lang('l1'), right: lang('l2') }] },
            right: { t: 'vcmp', op: '≈', left: { t: 'var', id: 'l1' }, right: { t: 'var', id: 'l2' } } } } } } })
      s.externalConstraints.push({ id: 'c_languageIn', kind: 'constraint', constraintType: 'formula', x: 0, y: 0, name: 'labels in English, Dutch or French',
        schemaId: sid, roleSequences: [], subtypeIds: [],
        rule: { t: 'forall', v: { id: 'c', typeId: 'ot_Course' }, body: { t: 'forall', v: { id: 'l', typeId: 'ot_Label' },
          body: { t: 'implies', left: fact('f_courseLabel', ['c', 'l']),
            right: { t: 'or', args: ['en', 'nl', 'fr'].map(x => ({ t: 'dpred', op: 'langMatches', args: [lang('l'), { t: 'const', text: x }] })) } } } } })
      const labels = [['DB1', 'Databases@en'], ['DB1', 'Databanken@nl'], ['DB1', 'Bases de données@fr'], ['DB2', 'Advanced Databases@en-GB'],
        ['LOG1', 'Logic@en'], ['LOG1', 'Logica@nl']]
      file.factPopulations.f_courseLabel = labels
      file.populations.ot_Label = labels.map(([, l]) => l)
      return file
    },
  },
  {
    name: 'no queries',
    // Older and imported files: external constraints over roles of several
    // fact types without the query the editor makes.
    apply(file) {
      const s = sch(file)
      VARIANTS[1].apply(file)
      for (const c of s.externalConstraints) c.queries = (c.sequences ?? []).map(() => null)
      return file
    },
  },
]
