// Verbalisation engine: turns a formula of the ORM2 logic (src/logic/formula.js)
// into a sentence, using the rules of a language definition.
//
// Pipeline (see the design doc "Verbalisation DSL: review and plan"):
//   1. normalise   the wildcard rewrite (normalise.js)
//   2. names       variables get the names the Formalisation tab shows
//                  (renderFormula), so formula and sentence agree
//   3. rules       first-match rules per phrase kind, which build phrases
//   4. linearise   spacing, capitals and the full stop
//
// A language is { id, label, rules: { sentence, clause, vp }, ...helpers }.
// A rule is { name, match, guard?, template }:
//   match     a pattern (match.js); in 'vp' rules ?subj is pre-bound to the
//             subject variable, whose slot the verb phrase leaves out
//   guard     optional (bindings, h, node) => boolean, structural tests only
//   template  (bindings, h, node) => phrase, or null to let later rules try
// A phrase is a (nested) array of tokens { text, cls }, cls one of
// 'kw' (fixed words), 'type' (object types and variables), 'reading',
// 'const' (values) and 'punct'.
//
// Rules are tried in order, so idioms come before the generic rule for the
// same node type; each language ends every phrase kind with generic rules
// that accept any node, so every formula gets a sentence.

import { renderFormula } from '../logic/renderFormula.js'
import { normalise } from './normalise.js'
import { negativeForm } from './negative.js'
import { match, isVar } from './match.js'
import { readingsFor, typeLexicon, hasText } from './lexicon.js'
import { hyphenBind, isHyphenBound } from './hyphenBinding.js'

export const tok = (text, cls = 'kw') => ({ text, cls })

// Concatenates phrases; null if any part is null (a sub-phrase failed).
export function seq(...parts) {
  return parts.some(p => p === null) ? null : parts
}

// Verbalises a formula. Returns { tokens, text, trace }: tokens carry a
// space flag (whether a space precedes them) for rendering, trace lists the
// rules that built the sentence, outermost first. With options.stats (a Map),
// every rule tried counts there, under 'kind: name', how often its pattern
// matched ({ matched }), its guard then failed ({ rejected }) and its
// template failed ({ failed }); see analysis.js. With options.negative the
// sentence says what the formula rules out (negative.js), when it can; the
// result's formula is then the rewritten one.
export function verbalise(input, ctx, language, options = {}) {
  const formula = (options.negative && negativeForm(input)) || input
  const names = new Map()
  renderFormula(formula, ctx, names)
  const trace = []
  const phrase = makePhraser(ctx, language, names, trace, options.stats)
  const out = phrase('sentence', normalise(formula), {})
  if (!out) throw new Error('no rule applies')
  const lin = linearise(out, language)
  return { ...lin, tokens: withTypeIds(lin.tokens, phrase.seen), trace, formula }
}

// Gives each name token (cls 'type') the id of the type it names, so panels
// can mark names by namespace (NamespaceName.jsx): the longest name the
// lexicon gave for a type that the token starts with (case forms and plurals
// built by a language from the name still start with it, mostly). A token
// naming several types (Course&Term) gets none.
function withTypeIds(tokens, seen) {
  if (!seen?.size) return tokens
  const names = [...seen.keys()].sort((a, b) => b.length - a.length)
  return tokens.map(t => {
    if (t.cls !== 'type' || t.text.includes('&')) return t
    const text = t.text.replace(/[₀-₉]+$/u, '')
    const low = text.toLowerCase()
    const n = names.find(n => low.startsWith(n.toLowerCase()))
    return n ? { ...t, typeId: seen.get(n) } : t
  })
}

// The helpers rules get (h.reading, h.typeLabel, …), for phrases built
// outside the rules: the population sentences (population.js).
export function phraseKit(ctx, language, env = {}) {
  return makePhraser(ctx, language, new Map(), [], null).helpers(env)
}

function makePhraser(ctx, lang, names, trace, stats) {
  // Names come from the language's lexicon; subscripts (Course₁) from the
  // names the formula shows.
  // Every name the lexicon gives, with its type (see withTypeIds).
  const seen = new Map()
  const lex = (typeId) => {
    const e = typeLexicon(ctx, typeId, lang.id)
    for (const s of [e.name, e.plural, ...Object.values(e.forms ?? {})]) {
      if (typeof s === 'string' && s && !seen.has(s)) seen.set(s, typeId)
    }
    return e
  }
  const typeIdsOf = (v) => (v.typeIds?.length > 1 ? v.typeIds : [v.typeId])
  const baseName = (v) => typeIdsOf(v).map(t => lex(t).name).join('&')
  const subscript = (v) => (v.t === 'wild' ? '' : /[₀-₉]*$/u.exec(names.get(v) ?? '')[0])
  const pluralOf = (typeId) => lex(typeId).plural ?? lang.pluralise?.(lex(typeId).name) ?? lex(typeId).name

  function phrase(as, node, env) {
    const seed = env.subject !== undefined ? { '?subj': env.subject } : {}
    for (const rule of lang.rules[as] ?? []) {
      const b = match(rule.match, node, seed)
      if (!b) continue
      const key = `${as}: ${rule.name}`
      const count = (field) => {
        if (!stats) return
        const s = stats.get(key) ?? { matched: 0, rejected: 0, failed: 0 }
        s[field]++
        stats.set(key, s)
      }
      count('matched')
      const h = helpers(env)
      if (rule.guard && !rule.guard(b, h, node)) { count('rejected'); continue }
      const mark = trace.length
      trace.push(key)
      const out = rule.template(b, h, node)
      if (out) return out
      count('failed')
      trace.length = mark
    }
    return null
  }

  function helpers(env) {
    const h = {
      env, ctx, lang,
      with: (extra) => helpers({ ...env, ...extra }),
      sentence: (node) => phrase('sentence', node, { ...env, subject: undefined, verb: undefined }),
      clause: (node, extra) => phrase('clause', node, { ...env, verb: undefined, ...extra, subject: undefined }),
      // env.verb (a verb form such as plural or negated, see lang.verbForm)
      // carries over to verb phrases about the same subject only.
      vp: (node, subject, extra) => phrase('vp', node,
        { ...env, verb: subject === env.subject ? env.verb : undefined, ...extra, subject }),
      // The variable's name with its subscript (Course₁), the bare type name
      // (Course), and the plural (Courses₁), all in the language.
      name: (v) => baseName(v) + subscript(v),
      baseName,
      plural: (v) => (typeIdsOf(v).length > 1 ? baseName(v) : pluralOf(v.typeId)) + subscript(v),
      // The same for a type given by its id.
      typeLabel: (typeId) => lex(typeId).name,
      typePlural: (typeId) => pluralOf(typeId),
      // The subscript of a variable's name ('₂', or '').
      subscript,
      // The lexicon entry of a variable's type, or of a type given by its id,
      // in the language: { name, plural, gender, forms } (forms: case forms,
      // as in Polish; {} if none).
      entry: (vOrTypeId) => lex(typeof vOrTypeId === 'string' ? vOrTypeId : vOrTypeId.typeId),
      // The grammatical gender the lexicon gives the type (null if none).
      gender: (vOrTypeId) => lex(typeof vOrTypeId === 'string' ? vOrTypeId : vOrTypeId.typeId).gender,
      objectType: (v) => ctx.otById.get(v.typeId),
      // A reference to a variable already introduced, or a wildcard; c is
      // the grammatical case of its slot, for languages with cases.
      // A variable of env.intro (the variables an "If … then …" sentence
      // is about) is introduced at its first mention as a wildcard is
      // ("some Staff member") and referred back to after it ("that Staff
      // member"), as NORMA does; which mention comes first is only known
      // once the sentence is put together, so both go in a choice that
      // linearise resolves.
      ref: (v, c) => {
        if (v?.t === 'wild') return lang.wildNP(h, v, c)
        if (env.intro?.includes(v) && !env.same?.includes(v)) {
          const base = { ...env, intro: undefined, refStyle: undefined }
          const first = lang.wildNP(helpers({ ...base, none: false, negative: false, verb: undefined }), v, c)
          const later = lang.refNP(helpers(base), v, c)
          return { choice: v, first, later }
        }
        return lang.refNP(h, v, c)
      },
      reading: (atom, subject, overrides) => reading(h, atom, subject, overrides),
      term: (t) => lang.term(h, t),
      // For a closure over tuples, the words that join the parts of a tuple
      // in a reading of its step ("Course in Term"): see tupleJoins below.
      tupleJoins: (f) => tupleJoins(f),
    }
    return h
  }
  phrase.helpers = helpers
  phrase.seen = seen

  // The fact type (or implied link) of a fact atom.
  const factOf = (atom) => ctx.factById.get(atom.factId) ?? ctx.linkById?.get(atom.factId)

  // A closure over tuples, [TC_{v̄,w̄} φ](s̄, t̄), whose step φ has a fact atom
  // with a reading in the language that writes v̄'s parts next to each other
  // in order, joined by words ("Course₁ in Term₁"), and w̄'s with the same
  // words, can name its tuples that way instead of as "the combination of
  // …". Gives { joins, cases } (the k − 1 joining words; the grammatical case
  // the reading gives each part's slot, for languages with cases), or null.
  function tupleJoins(f) {
    const k = Math.floor((f?.vars?.length ?? 0) / 2)
    if (k < 2) return null
    const v = f.vars.slice(0, k), w = f.vars.slice(k)
    const atoms = []
    const collect = (n) => {
      if (n?.t === 'fact') atoms.push(n)
      else if (n?.t === 'and') n.args.forEach(collect)
      else if (n?.t === 'exists') collect(n.body)
    }
    collect(f.body)
    for (const atom of atoms) {
      const fact = factOf(atom)
      if (!fact) continue
      const n = atom.args.length
      for (const r of readingsFor(fact, lang.id, n, ctx.liveLanguage)) {
        const slot = (x) => {
          const ks = r.roleOrder.map((ri, kk) => (atom.args[ri] === x ? kk : -1)).filter(kk => kk >= 0)
          return ks.length === 1 ? ks[0] : -1
        }
        const block = (xs) => {
          const ks = xs.map(slot)
          if (ks.some(kk => kk < 0) || ks.some((kk, i) => i && kk !== ks[i - 1] + 1)) return null
          const joins = ks.slice(1).map(kk => r.parts[kk]?.trim() ?? '')
          if (joins.some(j => !j || j.includes('-')) || ks.some(kk => isHyphenBound(r.parts, n, kk))) return null
          return { ks, joins }
        }
        const a = block(v), b = block(w)
        if (!a || !b || a.joins.join('|') !== b.joins.join('|')) continue
        return { joins: a.joins, cases: a.ks.map(kk => r.cases?.[kk] || undefined) }
      }
    }
    return null
  }

  // Renders a fact atom with one of its readings in the language (see
  // lexicon.js). With a subject, only a reading that starts with the
  // subject's role (with nothing before it) is used, and the subject's slot
  // is left out: the verb phrase. Without one, a reading that starts with a
  // variable already introduced is preferred (as in "that Course has some
  // CourseTitle"), else the primary reading. The language shapes the
  // reading's parts for the environment (lang.shapeReading(h, reading,
  // elided, atom): verb forms, word order; null fails the reading, and it may return { parts, cases } to
  // change the cases too). overrides maps variables to the phrases that fill
  // their slots, or to functions from the slot's case to such a phrase.
  // A reading may give each slot a grammatical case (cases[k], Polish).
  // Words a reading binds to a role player (hyphen binding,
  // hyphenBinding.js) go with the phrase that fills its slot, after the
  // quantifier ("at most one first Name"); a reading that binds words to its
  // first role player does not count as starting with it.
  function reading(h, atom, subject, overrides = new Map()) {
    const fact = factOf(atom)
    if (!fact) return null
    const n = atom.args.length
    const all = readingsFor(fact, lang.id, n, ctx.liveLanguage)
    const empty0 = (r) => !r.parts[0]?.trim() && !isHyphenBound(r.parts, n, 0)
    let pick
    if (subject !== undefined) {
      const si = atom.args.indexOf(subject)
      if (si < 0) return null
      pick = all.find(r => r.roleOrder[0] === si && empty0(r))
    } else {
      pick = all.find(r => { const a = atom.args[r.roleOrder[0]]; return isVar(a) && !overrides.has(a) && empty0(r) }) ?? all[0]
    }
    if (!pick) return null
    const shaped = (lang.shapeReading ?? shapeReading)(h, pick, subject !== undefined, atom)
    if (!shaped) return null
    const { parts, bound } = hyphenBind(Array.isArray(shaped) ? shaped : shaped.parts, n)
    const cases = (Array.isArray(shaped) ? null : shaped.cases) ?? pick.cases ?? []
    const out = []
    let subjectSeen = false
    for (let k = 0; k <= n; k++) {
      const part = parts[k]?.trim()
      if (part) out.push(tok(part, 'reading'))
      if (k === n) break
      const arg = atom.args[pick.roleOrder[k]]
      const c = cases[k] || undefined
      const push = (p) => out.push(bound?.[k] ? bindInto(p, bound[k]) : p)
      if (subject !== undefined && arg === subject) {
        if (subjectSeen) push(lang.reflexive(h, arg, c))
        subjectSeen = true
      } else if (overrides.has(arg)) {
        const o = overrides.get(arg)
        const filled = typeof o === 'function' ? o(c) : o
        if (filled === null) return null
        push(filled)
      } else push(h.ref(arg, c))
    }
    return out
  }

  // The default shaping: with a plural subject the reading's plural form if
  // it has one, else the first word of the verb phrase inflected by
  // lang.verbForm for env.verb (null when it cannot be).
  function shapeReading(h, pick, elided) {
    if (h.env.verb === 'plural' && hasText(pick.pluralParts)) return pick.pluralParts
    if (!elided || !h.env.verb || !lang.verbForm || !pick.parts[1]?.trim()) return pick.parts
    const verb = lang.verbForm(h, pick.parts[1].trim())
    return verb === null ? null : [pick.parts[0], verb, ...pick.parts.slice(2)]
  }

  return phrase
}

// Puts the words a reading binds to a slot (b, from hyphenBind) around the
// head of the phrase filling it: its first type token, else the whole phrase.
function bindInto(phrase, b) {
  if (phrase?.choice) return { ...phrase, first: bindInto(phrase.first, b), later: bindInto(phrase.later, b) }
  let done = false
  const around = (t) => [
    ...(b.pre ? [tok(b.pre, 'reading')] : []),
    b.preGlue ? { ...t, glue: true } : t,
    ...(b.post ? [{ ...tok(b.post, 'reading'), ...(b.postGlue ? { glue: true } : {}) }] : []),
  ]
  const walk = (p) => {
    if (done || !p) return p
    if (Array.isArray(p)) return p.map(walk)
    if (p.cls !== 'type') return p
    done = true
    return around(p)
  }
  const out = walk(phrase)
  if (done) return out
  return [...(b.pre ? [tok(b.pre, 'reading')] : []), phrase, ...(b.post ? [tok(b.post, 'reading')] : [])]
}

const NO_SPACE_BEFORE = new Set([',', ';', ':', '.', ')'])

// Flattens a phrase into tokens, lets the language contract neighbouring
// words (lang.contract: French "que il" → "qu'il"; a token with glue gets no
// space before it), sets the spacing, capitalises the first word and adds the
// full stop. A choice ({ choice: v, first, later }, see h.ref) becomes its
// first phrase at the first choice for v and its later phrase after it.
export function linearise(phrase, lang) {
  const flat = []
  const seen = new Set()
  const walk = (p) => {
    if (!p) return
    if (Array.isArray(p)) p.forEach(walk)
    else if (p.choice) {
      const later = seen.has(p.choice)
      seen.add(p.choice)
      walk(later ? p.later : p.first)
    } else if (p.text) flat.push({ ...p })
  }
  walk(phrase)
  if (lang?.contract) {
    const contracted = lang.contract(flat).filter(t => t.text)
    flat.length = 0
    flat.push(...contracted)
  }
  flat.push(tok('.', 'punct'))
  flat.forEach((t, i) => {
    t.space = i > 0 && !t.glue && !(t.cls === 'punct' && NO_SPACE_BEFORE.has(t.text)) && flat[i - 1].text !== '('
  })
  if (flat.length) flat[0] = { ...flat[0], text: flat[0].text[0].toUpperCase() + flat[0].text.slice(1) }
  const text = flat.map(t => (t.space ? ' ' : '') + t.text).join('')
  return { tokens: flat, text }
}
