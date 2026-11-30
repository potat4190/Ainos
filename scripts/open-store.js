// The database a maintenance script writes to: Postgres when DATABASE_URL is
// set (the owner's call for production), else the local SQLite database in
// AINOS_DATA or data/. Says which one, so a wrong one is noticed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function openStore() {
  if (process.env.DATABASE_URL) {
    const { postgresStore } = await import('../server/store.js');
    console.log(`Using the Postgres database at ${new URL(process.env.DATABASE_URL).host}.`);
    return postgresStore(process.env.DATABASE_URL, { max: 1 });
  }
  const file = path.join(process.env.AINOS_DATA || path.join(ROOT, 'data'), 'ainos.db');
  if (!fs.existsSync(file)) throw new Error(`No database at ${file}: run npm start once first, or set AINOS_DATA`);
  const { sqliteStore } = await import('../server/store.js');
  console.log(`Using the SQLite database at ${file}.`);
  return sqliteStore(file);
}
