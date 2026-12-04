// SQL DBMSs for the checks that run FreeFBM's SQL (compose-sql-check.mjs,
// sql-views-check.mjs): SQL Server 2022, Oracle 23 Free and MySQL 8.4 in
// Docker containers named mssql, oracle and mysql (passwords in
// MSSQL_SA_PASSWORD, ORACLE_PASSWORD, MYSQL_ROOT_PASSWORD), SQLite through
// python3's sqlite3 module. Each has three databases (or users) src, dst and
// exp; run(db, sql, { login }) runs a script in one (login: as that user, for
// Oracle; with src attached, for SQLite), rows(db, query) returns a query's
// first column, table/text/join write SQL for comparing rows.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export const DOCKER_HELP = `--mssql: docker run -d --name mssql -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD=… mcr.microsoft.com/mssql/server:2022-latest
--oracle: docker run -d --name oracle -e ORACLE_PASSWORD=… gvenzl/oracle-free:23-slim
--mysql: docker run -d --name mysql -e MYSQL_ROOT_PASSWORD=… mysql:8.4
--sqlite: python3 with its sqlite3 module (SQLite 3.35 or later)
(the passwords in MSSQL_SA_PASSWORD, ORACLE_PASSWORD and MYSQL_ROOT_PASSWORD here too)`

// SQL Server and Oracle in Docker containers: three databases (SQL Server)
// or users (Oracle) for the source, the composed script's target and the
// rows FreeFBM expects.
export const DBMS = {
  mssql: {
    dialect: 'sqlserver', target: 'sqlserver', src: 'cs_src.dbo', dst: '',
    run(db, sql, opts0 = []) {
      const opts = Array.isArray(opts0) ? opts0 : []
      const res = spawnSync('docker', ['exec', '-i', 'mssql', '/opt/mssql-tools18/bin/sqlcmd', '-S', 'localhost', '-U', 'sa', '-P', process.env.MSSQL_SA_PASSWORD ?? '', '-C', '-I', '-b', '-d', db, '-i', '/dev/stdin', ...opts],
        { input: `SET NOCOUNT ON;\n${sql}`, encoding: 'utf8', maxBuffer: 1 << 28 })
      const msgs = (res.stdout + res.stderr).split('\n').filter(l => /^Msg \d+/.test(l) || /^\s*\S/.test(l) && res.status !== 0)
      return { ok: res.status === 0, out: res.stdout, err: msgs.slice(0, 4).join(' | ') }
    },
    reset() {
      const r = this.run('master', ['cs_src', 'cs_dst', 'cs_exp'].map(d => `IF DB_ID(N'${d}') IS NOT NULL BEGIN ALTER DATABASE ${d} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${d}; END;\nCREATE DATABASE ${d};`).join('\n'))
      if (!r.ok) throw new Error(`SQL Server: ${r.err}`)
    },
    db: { src: 'cs_src', dst: 'cs_dst', exp: 'cs_exp' },
    table: (sch, name) => `cs_${sch}.dbo.${name}`,
    text: (x) => `CAST(${x} AS NVARCHAR(MAX))`,
    join: (xs) => (xs.length > 1 ? `CONCAT_WS('|', ${xs.map(x => `COALESCE(${x}, '<null>')`).join(', ')})` : xs.length ? `COALESCE(${xs[0]}, '<null>')` : "''"),
    rows(sch, query) {
      const r = this.run(this.db[sch], query, ['-h', '-1', '-y', '8000'])
      return r.ok ? { ok: true, rows: r.out.split('\n').map(l => l.trimEnd()).filter(l => l !== '') } : r
    },
  },
  oracle: {
    dialect: 'oracle', target: 'oracle', src: 'src', dst: '',
    // (The composed script runs as dst itself: a private temporary table
    // belongs to the user who makes it.)
    run(user, sql, { login = false } = {}) {
      const head = `SET DEFINE OFF\nSET SQLBLANKLINES ON\nSET HEADING OFF\nSET PAGESIZE 0\nSET FEEDBACK OFF\nSET LINESIZE 32767\nSET TRIMOUT ON\nSET LONG 1000000\nSET SERVEROUTPUT ON\nWHENEVER SQLERROR EXIT FAILURE ROLLBACK\n${user && !login ? `ALTER SESSION SET CURRENT_SCHEMA = ${user};\n` : ''}`
      const who = login ? `${user}/"Cs_${user}_1"` : `system/${process.env.ORACLE_PASSWORD ?? ''}`
      const res = spawnSync('docker', ['exec', '-i', 'oracle', 'sqlplus', '-s', '-L', `${who}@//localhost/FREEPDB1`],
        { input: `${head}${sql}\nEXIT SUCCESS\n`, encoding: 'utf8', maxBuffer: 1 << 28 })
      const msgs = res.stdout.split('\n').filter(l => /^(ORA|SP2|PLS)-\d+/.test(l.trim()) || /^ERROR/.test(l))
      return { ok: res.status === 0, out: res.stdout, err: msgs.slice(0, 4).join(' | ') || res.stdout.trim().split('\n').slice(-3).join(' | ') }
    },
    reset() {
      const r = this.run(null, ['src', 'dst', 'exp'].map(u => `BEGIN EXECUTE IMMEDIATE 'DROP USER ${u} CASCADE'; EXCEPTION WHEN OTHERS THEN NULL; END;\n/\nCREATE USER ${u} IDENTIFIED BY "Cs_${u}_1" QUOTA UNLIMITED ON USERS;\nGRANT CREATE SESSION, CREATE TABLE, SELECT ANY TABLE TO ${u};`).join('\n'))
      if (!r.ok) throw new Error(`Oracle: ${r.err}`)
    },
    db: { src: 'src', dst: 'dst', exp: 'exp' },
    table: (sch, name) => `${sch}.${name}`,
    text: (x) => `TO_CHAR(${x})`,
    join: (xs) => xs.map(x => `NVL(${x}, '<null>')`).join(` || '|' || `),
    rows(sch, query) {
      const r = this.run(this.db[sch], `${query};`)
      return r.ok ? { ok: true, rows: r.out.split('\n').map(l => l.trimEnd()).filter(l => l !== '') } : r
    },
  },
}
DBMS.mysql = {
  dialect: 'mysql', target: 'mysql', src: 'cs_src', dst: '',
  run(db, sql, opts0 = []) {
    const opts = Array.isArray(opts0) ? opts0 : []
    const res = spawnSync('docker', ['exec', '-i', '-e', `MYSQL_PWD=${process.env.MYSQL_ROOT_PASSWORD ?? ''}`, 'mysql', 'mysql', '-uroot', '--default-character-set=utf8mb4', ...(db ? ['-D', db] : []), ...opts],
      { input: sql, encoding: 'utf8', maxBuffer: 1 << 28 })
    return { ok: res.status === 0, out: res.stdout, err: res.stderr.split('\n').filter(l => /^ERROR/.test(l)).slice(0, 3).join(' | ') || res.stderr.trim().slice(0, 300) }
  },
  reset() {
    const r = this.run(null, ['cs_src', 'cs_dst', 'cs_exp'].map(d => `DROP DATABASE IF EXISTS ${d}; CREATE DATABASE ${d} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin;`).join('\n'))
    if (!r.ok) throw new Error(`MySQL: ${r.err}`)
  },
  db: { src: 'cs_src', dst: 'cs_dst', exp: 'cs_exp' },
  table: (sch, name) => `cs_${sch}.${name}`,
  text: (x) => `CAST(${x} AS CHAR)`,
  join: (xs) => (xs.length > 1 ? `CONCAT_WS('|', ${xs.map(x => `COALESCE(${x}, '<null>')`).join(', ')})` : xs.length ? `COALESCE(${xs[0]}, '<null>')` : "''"),
  rows(sch, query) {
    const r = this.run(this.db[sch], `${query};`, ['--batch', '--skip-column-names', '--raw'])
    return r.ok ? { ok: true, rows: r.out.split('\n').filter(l => l !== '') } : r
  },
}
// SQLite: a database file each; the composed script runs on dst's with
// src's attached as src.
const SQLITE_RUN = `
import sqlite3, sys
db, attach = sys.argv[1], sys.argv[2:]
c = sqlite3.connect(db, isolation_level=None)
for a in attach:
    name, path = a.split('=', 1)
    c.execute('ATTACH DATABASE ? AS ' + name, (path,))
sql = sys.stdin.read()
try:
    if sql.lstrip().upper().startswith('SELECT'):
        for row in c.execute(sql): print(row[0])
    else:
        c.executescript(sql)
except Exception as e:
    print('ERROR', e, file=sys.stderr); sys.exit(1)
`
let sqliteDir = null
DBMS.sqlite = {
  dialect: 'sqlite', target: 'sqlite', src: 'src', dst: '',
  run(db, sql, { login = false } = {}) {
    const file = (d) => path.join(sqliteDir, `${d}.db`)
    const res = spawnSync('python3', ['-I', '-c', SQLITE_RUN, file(db), ...(login ? [`src=${file('src')}`] : [])], { input: sql, encoding: 'utf8', maxBuffer: 1 << 28 })
    return { ok: res.status === 0, out: res.stdout, err: res.stderr.trim().split('\n').slice(-2).join(' | ') }
  },
  reset() {
    sqliteDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'compose-sqlite-'))
    for (const d of ['src', 'dst', 'exp']) fs.rmSync(path.join(sqliteDir, `${d}.db`), { force: true })
  },
  db: { src: 'src', dst: 'dst', exp: 'exp' },
  table: (sch, name) => `main.${name}`,
  text: (x) => `CAST(${x} AS TEXT)`,
  join: (xs) => (xs.length ? xs.map(x => `COALESCE(${x}, '<null>')`).join(` || '|' || `) : "''"),
  rows(sch, query) {
    const r = this.run(this.db[sch], query)
    return r.ok ? { ok: true, rows: r.out.split('\n').filter(l => l !== '') } : r
  },
}
