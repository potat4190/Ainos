// The database a maintenance script writes to: Postgres when DATABASE_URL is
// set (the owner's call for production), else the local SQLite database in
// AINOS_DATA or data/. Says which one, so a wrong one is noticed; a Postgres
// database is written to only with --yes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where a connection string points, without its password: "role@host/database". */
export function databaseName(url) {
  const u = new URL(url);
  return `${decodeURIComponent(u.username) || '(no role)'}@${u.host}${u.pathname}`;
}

/** @param {object} options write: the script will change the database; yes: --yes was given */
export async function openStore({ write = false, yes = false } = {}) {
  if (process.env.DATABASE_URL) {
    const name = databaseName(process.env.DATABASE_URL);
    if (write && !yes) throw new Error(`DATABASE_URL points at the Postgres database ${name}. If that is the one to change, run this again with --yes`);
    const { postgresStore } = await import('../server/store.js');
    console.log(`Using the Postgres database ${name}.`);
    return postgresStore(process.env.DATABASE_URL, { max: 1 });
  }
  const file = path.join(process.env.AINOS_DATA || path.join(ROOT, 'data'), 'ainos.db');
  if (!fs.existsSync(file)) throw new Error(`No database at ${file}: run npm start once first, or set AINOS_DATA`);
  const { sqliteStore } = await import('../server/store.js');
  console.log(`Using the SQLite database at ${file}.`);
  return sqliteStore(file);
}
