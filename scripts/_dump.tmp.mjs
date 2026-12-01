import fs from 'fs'
const m = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); const S = m.schema
const nm = new Map(S.objectTypes.map(o => [o.id, o.name]))
for (const o of S.objectTypes) if (o.schemaId === 'sch_S' || o.tableRules) console.log('OT', o.id, o.name, o.derivation ?? '', o.refMode ?? '', o.asView === false ? 'NOVIEW' : '', o.tableRules ? JSON.stringify(o.tableRules).slice(0, +process.argv[3] || 1500) : '')
for (const f of S.factTypes) if (f.schemaId === 'sch_S') console.log('F', f.id, f.roles.map(r => nm.get(r.objectTypeId)).join(','), f.derivation ?? '', f.derivationRule ? JSON.stringify(f.derivationRule).slice(0, 1500) : '')
for (const s of S.subtypes ?? []) console.log('SUB', nm.get(s.subTypeId), '<', nm.get(s.superTypeId))
