// Built-in datatype profiles.
// Each profile is a named family of datatypes for a specific target platform.

export const PROFILES = [
  {
    id: 'abstract',
    name: 'Abstract',
    datatypes: [
      { id: 'text',     name: 'text',     params: [] },
      { id: 'integer',  name: 'integer',  params: [] },
      { id: 'decimal',  name: 'decimal',  params: [] },
      { id: 'boolean',  name: 'boolean',  params: [] },
      { id: 'date',     name: 'date',     params: [] },
      { id: 'datetime', name: 'datetime', params: [] },
      { id: 'duration', name: 'duration', params: [] },
    ],
  },
  {
    id: 'sql2016',
    name: 'SQL:2016',
    datatypes: [
      // Character
      { id: 'CHAR',             name: 'CHAR',             params: [{ name: 'length',    type: 'integer', optional: true,  default: 1 }] },
      { id: 'VARCHAR',          name: 'VARCHAR',          params: [{ name: 'length',    type: 'integer', optional: true }] },
      { id: 'CLOB',             name: 'CLOB',             params: [] },
      { id: 'NCHAR',            name: 'NCHAR',            params: [{ name: 'length',    type: 'integer', optional: true,  default: 1 }] },
      { id: 'NVARCHAR',         name: 'NVARCHAR',         params: [{ name: 'length',    type: 'integer', optional: true }] },
      { id: 'NCLOB',            name: 'NCLOB',            params: [] },
      // Binary
      { id: 'BINARY',           name: 'BINARY',           params: [{ name: 'length',    type: 'integer', optional: true,  default: 1 }] },
      { id: 'VARBINARY',        name: 'VARBINARY',        params: [{ name: 'length',    type: 'integer', optional: true }] },
      { id: 'BLOB',             name: 'BLOB',             params: [] },
      // Numeric (exact)
      { id: 'NUMERIC',          name: 'NUMERIC',          params: [
          { name: 'precision', type: 'integer', optional: true },
          { name: 'scale',     type: 'integer', optional: true },
        ] },
      { id: 'DECIMAL',          name: 'DECIMAL',          params: [
          { name: 'precision', type: 'integer', optional: true },
          { name: 'scale',     type: 'integer', optional: true },
        ] },
      { id: 'INTEGER',          name: 'INTEGER',          params: [] },
      { id: 'SMALLINT',         name: 'SMALLINT',         params: [] },
      { id: 'BIGINT',           name: 'BIGINT',           params: [] },
      // Numeric (approximate)
      { id: 'FLOAT',            name: 'FLOAT',            params: [{ name: 'precision', type: 'integer', optional: true }] },
      { id: 'REAL',             name: 'REAL',             params: [] },
      { id: 'DOUBLE PRECISION', name: 'DOUBLE PRECISION', params: [] },
      { id: 'DECFLOAT',         name: 'DECFLOAT',         params: [{ name: 'precision', type: 'integer', optional: true,  default: 34 }] },
      // Boolean
      { id: 'BOOLEAN',          name: 'BOOLEAN',          params: [] },
      // Datetime
      { id: 'DATE',             name: 'DATE',             params: [] },
      { id: 'TIME',             name: 'TIME',             params: [{ name: 'precision', type: 'integer', optional: true }, { name: 'withTimeZone', type: 'boolean', optional: true }] },
      { id: 'TIMESTAMP',        name: 'TIMESTAMP',        params: [{ name: 'precision', type: 'integer', optional: true }, { name: 'withTimeZone', type: 'boolean', optional: true }] },
      { id: 'INTERVAL',         name: 'INTERVAL',         params: [{ name: 'startField', type: 'string', optional: true }, { name: 'endField',   type: 'string', optional: true }] },
      // SQL:2016 additions
      { id: 'JSON',             name: 'JSON',             params: [] },
      { id: 'XML',              name: 'XML',              params: [] },
    ],
  },
  {
    id: 'xmlschema',
    name: 'XML Schema',
    datatypes: [
      // String
      { id: 'xs:string',           name: 'xs:string',           params: [] },
      { id: 'xs:normalizedString', name: 'xs:normalizedString', params: [] },
      { id: 'xs:token',            name: 'xs:token',            params: [] },
      { id: 'xs:language',         name: 'xs:language',         params: [] },
      { id: 'xs:anyURI',           name: 'xs:anyURI',           params: [] },
      { id: 'rdf:langString',      name: 'rdf:langString',      params: [] },
      { id: 'xs:Name',             name: 'xs:Name',             params: [] },
      { id: 'xs:NCName',           name: 'xs:NCName',           params: [] },
      { id: 'xs:ID',               name: 'xs:ID',               params: [] },
      { id: 'xs:IDREF',            name: 'xs:IDREF',            params: [] },
      { id: 'xs:NMTOKEN',          name: 'xs:NMTOKEN',          params: [] },
      { id: 'xs:ENTITY',           name: 'xs:ENTITY',           params: [] },
      { id: 'xs:NOTATION',         name: 'xs:NOTATION',         params: [] },
      { id: 'xs:QName',            name: 'xs:QName',            params: [] },
      // Numeric
      { id: 'xs:decimal',          name: 'xs:decimal',          params: [
          { name: 'totalDigits',    type: 'integer', optional: true },
          { name: 'fractionDigits', type: 'integer', optional: true },
        ] },
      { id: 'xs:integer',          name: 'xs:integer',          params: [] },
      { id: 'xs:long',             name: 'xs:long',             params: [] },
      { id: 'xs:int',              name: 'xs:int',              params: [] },
      { id: 'xs:short',            name: 'xs:short',            params: [] },
      { id: 'xs:byte',             name: 'xs:byte',             params: [] },
      { id: 'xs:nonNegativeInteger', name: 'xs:nonNegativeInteger', params: [] },
      { id: 'xs:positiveInteger',  name: 'xs:positiveInteger',  params: [] },
      { id: 'xs:float',            name: 'xs:float',            params: [] },
      { id: 'xs:double',           name: 'xs:double',           params: [] },
      // Boolean
      { id: 'xs:boolean',          name: 'xs:boolean',          params: [] },
      // Date / time
      { id: 'xs:dateTime',         name: 'xs:dateTime',         params: [] },
      { id: 'xs:dateTimeStamp',    name: 'xs:dateTimeStamp',    params: [] },
      { id: 'xs:date',             name: 'xs:date',             params: [] },
      { id: 'xs:time',             name: 'xs:time',             params: [] },
      { id: 'xs:duration',         name: 'xs:duration',         params: [] },
      { id: 'xs:dayTimeDuration',  name: 'xs:dayTimeDuration',  params: [] },
      { id: 'xs:yearMonthDuration', name: 'xs:yearMonthDuration', params: [] },
      { id: 'xs:gYear',            name: 'xs:gYear',            params: [] },
      { id: 'xs:gYearMonth',       name: 'xs:gYearMonth',       params: [] },
      { id: 'xs:gMonth',           name: 'xs:gMonth',           params: [] },
      { id: 'xs:gMonthDay',        name: 'xs:gMonthDay',        params: [] },
      { id: 'xs:gDay',             name: 'xs:gDay',             params: [] },
      // Binary
      { id: 'xs:base64Binary',     name: 'xs:base64Binary',     params: [] },
      { id: 'xs:hexBinary',        name: 'xs:hexBinary',        params: [] },
    ],
  },
  {
    id: 'json',
    name: 'JSON',
    datatypes: [
      { id: 'string',  name: 'string',  params: [] },
      { id: 'number',  name: 'number',  params: [] },
      { id: 'integer', name: 'integer', params: [] },
      { id: 'boolean', name: 'boolean', params: [] },
      { id: 'null',    name: 'null',    params: [] },
    ],
  },
  {
    id: 'typescript',
    name: 'TypeScript',
    datatypes: [
      { id: 'string',      name: 'string',      params: [] },
      { id: 'number',      name: 'number',      params: [] },
      { id: 'bigint',      name: 'bigint',      params: [] },
      { id: 'boolean',     name: 'boolean',     params: [] },
      { id: 'null',        name: 'null',        params: [] },
      { id: 'Date',        name: 'Date',        params: [] },
      { id: 'Uint8Array',  name: 'Uint8Array',  params: [] },
    ],
  },
  {
    // The SQL types of relational schemas (workbench step 4): one type system
    // for every SQL DBMS. Ids are the names PostgreSQL prints (format_type),
    // in lower case (the id stays 'postgresql' for older files); types only
    // PostgreSQL has are marked ext. A column read from another DBMS's script
    // has the nearest of these types and keeps its own type text per dialect
    // in the assignment's sqlTypes ({ oracle: 'VARCHAR2(40)', sqlserver:
    // 'NVARCHAR(40)' }), which that DBMS's export writes back.
    id: 'postgresql',
    name: 'SQL types',
    datatypes: [
      // Numeric
      { id: 'smallint',         name: 'smallint',         params: [] },
      { id: 'integer',          name: 'integer',          params: [] },
      { id: 'bigint',           name: 'bigint',           params: [] },
      { id: 'numeric',          name: 'numeric',          params: [
          { name: 'precision', type: 'integer', optional: true },
          { name: 'scale',     type: 'integer', optional: true },
        ] },
      { id: 'real',             name: 'real',             params: [] },
      { id: 'double precision', name: 'double precision', params: [] },
      { id: 'smallserial',      name: 'smallserial',      params: [], ext: 'postgresql' },
      { id: 'serial',           name: 'serial',           params: [], ext: 'postgresql' },
      { id: 'bigserial',        name: 'bigserial',        params: [], ext: 'postgresql' },
      { id: 'money',            name: 'money',            params: [], ext: 'postgresql' },
      // Character
      { id: 'text',             name: 'text',             params: [] },
      { id: 'character varying', name: 'varchar',         params: [{ name: 'length', type: 'integer', optional: true }] },
      { id: 'character',        name: 'char',             params: [{ name: 'length', type: 'integer', optional: true, default: 1 }] },
      // Binary
      { id: 'bytea',            name: 'bytea',            params: [], ext: 'postgresql' },
      // Boolean
      { id: 'boolean',          name: 'boolean',          params: [] },
      // Date/time
      { id: 'date',             name: 'date',             params: [] },
      { id: 'time',             name: 'time',             params: [{ name: 'precision', type: 'integer', optional: true }, { name: 'withTimeZone', type: 'boolean', optional: true }] },
      { id: 'timestamp',        name: 'timestamp',        params: [{ name: 'precision', type: 'integer', optional: true }, { name: 'withTimeZone', type: 'boolean', optional: true }] },
      { id: 'interval',         name: 'interval',         params: [{ name: 'fields', type: 'string', optional: true }, { name: 'precision', type: 'integer', optional: true }] },
      // Other
      { id: 'uuid',             name: 'uuid',             params: [] },
      { id: 'json',             name: 'json',             params: [] },
      { id: 'jsonb',            name: 'jsonb',            params: [], ext: 'postgresql' },
      { id: 'xml',              name: 'xml',              params: [] },
      { id: 'inet',             name: 'inet',             params: [], ext: 'postgresql' },
      { id: 'cidr',             name: 'cidr',             params: [], ext: 'postgresql' },
      { id: 'macaddr',          name: 'macaddr',          params: [], ext: 'postgresql' },
      { id: 'macaddr8',         name: 'macaddr8',         params: [], ext: 'postgresql' },
      { id: 'bit',              name: 'bit',              params: [{ name: 'length', type: 'integer', optional: true }], ext: 'postgresql' },
      { id: 'bit varying',      name: 'varbit',           params: [{ name: 'length', type: 'integer', optional: true }], ext: 'postgresql' },
      // Text search
      { id: 'tsvector',         name: 'tsvector',         params: [], ext: 'postgresql' },
      { id: 'tsquery',          name: 'tsquery',          params: [], ext: 'postgresql' },
      // Geometric
      { id: 'point',            name: 'point',            params: [], ext: 'postgresql' },
      { id: 'line',             name: 'line',             params: [], ext: 'postgresql' },
      { id: 'lseg',             name: 'lseg',             params: [], ext: 'postgresql' },
      { id: 'box',              name: 'box',              params: [], ext: 'postgresql' },
      { id: 'path',             name: 'path',             params: [], ext: 'postgresql' },
      { id: 'polygon',          name: 'polygon',          params: [], ext: 'postgresql' },
      { id: 'circle',           name: 'circle',           params: [], ext: 'postgresql' },
      // Ranges
      { id: 'int4range',        name: 'int4range',        params: [], ext: 'postgresql' },
      { id: 'int8range',        name: 'int8range',        params: [], ext: 'postgresql' },
      { id: 'numrange',         name: 'numrange',         params: [], ext: 'postgresql' },
      { id: 'tsrange',          name: 'tsrange',          params: [], ext: 'postgresql' },
      { id: 'tstzrange',        name: 'tstzrange',        params: [], ext: 'postgresql' },
      { id: 'daterange',        name: 'daterange',        params: [], ext: 'postgresql' },
      // A type PostgreSQL gets from an extension or a CREATE TYPE (pgvector's
      // vector(20), PostGIS's geometry, a composite type), kept as written.
      { id: 'user-defined',     name: 'user-defined',     params: [{ name: 'sql', type: 'string' }] },
    ],
  },
  {
    // NORMA's portable data types, so that NORMA schemas can be imported.
    // Ids are NORMA's PortableDataType names; names follow NORMA's own labels.
    id: 'norma',
    name: 'NORMA',
    datatypes: [
      // Text
      { id: 'TextFixedLength',                     name: 'Text: Fixed Length',                     params: [{ name: 'length',    type: 'integer', optional: true }] },
      { id: 'TextVariableLength',                  name: 'Text: Variable Length',                  params: [{ name: 'length',    type: 'integer', optional: true }] },
      { id: 'TextLargeLength',                     name: 'Text: Large Length',                     params: [] },
      // Numeric
      { id: 'NumericSignedInteger',                name: 'Numeric: Signed Integer',                params: [] },
      { id: 'NumericSignedSmallInteger',           name: 'Numeric: Signed Small Integer',          params: [] },
      { id: 'NumericSignedLargeInteger',           name: 'Numeric: Signed Large Integer',          params: [] },
      { id: 'NumericUnsignedInteger',              name: 'Numeric: Unsigned Integer',              params: [] },
      { id: 'NumericUnsignedTinyInteger',          name: 'Numeric: Unsigned Tiny Integer',         params: [] },
      { id: 'NumericUnsignedSmallInteger',         name: 'Numeric: Unsigned Small Integer',        params: [] },
      { id: 'NumericUnsignedLargeInteger',         name: 'Numeric: Unsigned Large Integer',        params: [] },
      { id: 'NumericAutoCounter',                  name: 'Numeric: Auto Counter',                  params: [] },
      { id: 'NumericFloatingPoint',                name: 'Numeric: Floating Point',                params: [{ name: 'precision', type: 'integer', optional: true }] },
      { id: 'NumericSinglePrecisionFloatingPoint', name: 'Numeric: Single Precision Floating Point', params: [] },
      { id: 'NumericDoublePrecisionFloatingPoint', name: 'Numeric: Double Precision Floating Point', params: [] },
      { id: 'NumericDecimal',                      name: 'Numeric: Decimal',                       params: [
          { name: 'precision', type: 'integer', optional: true },
          { name: 'scale',     type: 'integer', optional: true },
        ] },
      { id: 'NumericMoney',                        name: 'Numeric: Money',                         params: [
          { name: 'precision', type: 'integer', optional: true },
          { name: 'scale',     type: 'integer', optional: true },
        ] },
      { id: 'NumericUUID',                         name: 'Numeric: UUID',                          params: [] },
      // Raw data
      { id: 'RawDataFixedLength',                  name: 'Raw Data: Fixed Length',                 params: [{ name: 'length',    type: 'integer', optional: true }] },
      { id: 'RawDataVariableLength',               name: 'Raw Data: Variable Length',              params: [{ name: 'length',    type: 'integer', optional: true }] },
      { id: 'RawDataLargeLength',                  name: 'Raw Data: Large Length',                 params: [] },
      { id: 'RawDataPicture',                      name: 'Raw Data: Picture',                      params: [] },
      { id: 'RawDataOleObject',                    name: 'Raw Data: OLE Object',                   params: [] },
      // Temporal
      { id: 'TemporalAutoTimestamp',               name: 'Temporal: Auto Timestamp',               params: [] },
      { id: 'TemporalTime',                        name: 'Temporal: Time',                         params: [] },
      { id: 'TemporalDate',                        name: 'Temporal: Date',                         params: [] },
      { id: 'TemporalDateAndTime',                 name: 'Temporal: Date & Time',                  params: [] },
      // Logical
      { id: 'LogicalTrueOrFalse',                  name: 'Logical: True or False',                 params: [] },
      { id: 'LogicalYesOrNo',                      name: 'Logical: Yes or No',                     params: [] },
      { id: 'LogicalTrue',                         name: 'Logical: True',                          params: [] },
      // Other
      { id: 'OtherRowId',                          name: 'Other: Row ID',                          params: [] },
      { id: 'OtherObjectId',                       name: 'Other: Object ID',                       params: [] },
    ],
  },
]

export const PROFILE_MAP = Object.fromEntries(PROFILES.map(p => [p.id, p]))

/** Returns the Datatype object for the given profile and datatype id, or null. */
export function getDatatypeById(profileId, datatypeId) {
  return PROFILE_MAP[profileId]?.datatypes.find(d => d.id === datatypeId) ?? null
}

/** Returns a display string for a datatype assignment, e.g. "VARCHAR(255)" or "NUMERIC(10, 2)". */
export function formatDatatype(profileId, datatypeId, params) {
  const dt = getDatatypeById(profileId, datatypeId)
  if (!dt) return datatypeId
  if (!dt.params.length) return dt.name
  const paramValues = dt.params
    .map(p => params?.[p.name] ?? '')
    .filter(v => v !== '' && v !== null && v !== undefined)
  return paramValues.length ? `${dt.name}(${paramValues.join(', ')})` : dt.name
}
