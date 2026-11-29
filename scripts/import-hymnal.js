#!/usr/bin/env node
// Load a numbered hymnal into the database (spec 5.8; file format in
// server/hymnal-import.js). Only for a hymnal whose publisher has given
// permission: the file's "permission" note records it, and the hymnal is
// shown to churches and listeners only while that note is set.
//
//   node scripts/import-hymnal.js <hymnal.json> [--org <churchId>] [--check]
//   node scripts/import-hymnal.js --remove <hymnalId>
//
// --check   read and check the file, write nothing
// --org     make it one church's own hymnal (default: every church may use it)
// --remove  delete a hymnal and the songs it made (e.g. when permission ends)
//
// With DATABASE_URL set it writes to that Postgres database (the owner's call
// for production); otherwise to the local SQLite database in AINOS_DATA or data/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkHymnal, importHymnal, removeHymnal, HymnalFileError } from '../server/hymnal-import.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function args(argv) {
  const out = { file: null, org: null, check: false, remove: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a === '--org') out.org = argv[++i] ?? null;
    else if (a === '--remove') out.remove = argv[++i] ?? null;
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else out.file = a;
  }
  return out;
}

async function openStore() {
  if (process.env.DATABASE_URL) {
    const { postgresStore } = await import('../server/store.js');
    console.log(`Writing to the Postgres database at ${new URL(process.env.DATABASE_URL).host}.`);
    return postgresStore(process.env.DATABASE_URL, { max: 1 });
  }
  const file = path.join(process.env.AINOS_DATA || path.join(ROOT, 'data'), 'ainos.db');
  if (!fs.existsSync(file)) throw new Error(`No database at ${file}: run npm start once first, or set AINOS_DATA`);
  const { sqliteStore } = await import('../server/store.js');
  console.log(`Writing to the SQLite database at ${file}.`);
  return sqliteStore(file);
}

async function main() {
  const opt = args(process.argv.slice(2));
  if (!opt.file && !opt.remove) {
    console.error('Usage: node scripts/import-hymnal.js <hymnal.json> [--org <churchId>] [--check]\n       node scripts/import-hymnal.js --remove <hymnalId>');
    process.exit(2);
  }
  if (opt.remove) {
    const store = await openStore();
    try {
      const r = await removeHymnal(store, opt.remove);
      console.log(`Removed hymnal "${r.name}" (${r.id}) and ${r.songs} of its songs.`);
    } finally { await store.close(); }
    return;
  }
  const data = JSON.parse(fs.readFileSync(opt.file, 'utf8'));
  const { hymnal, hymns, problems } = checkHymnal(data, { orgId: opt.org });
  if (problems.length) throw new HymnalFileError(problems);
  console.log(`"${hymnal.name}" (${hymnal.language}), id ${hymnal.id}: ${hymns.length} hymns, numbers ${hymns[0].number}–${hymns.at(-1).number}.`);
  console.log(`Shown with every hymn: ${hymnal.credit}${hymnal.license ? ` · ${hymnal.license}${hymnal.licenseUrl ? ` (${hymnal.licenseUrl})` : ''}` : ''}`);
  if (opt.check) { console.log('Checked; nothing written (--check).'); return; }
  const store = await openStore();
  try {
    const r = await importHymnal(store, data, { orgId: opt.org });
    console.log(`Imported: ${r.added} added, ${r.updated} updated, ${r.removed} removed.`);
  } finally { await store.close(); }
}

main().catch((err) => {
  console.error(err instanceof HymnalFileError ? err.message : `Import failed: ${err.message}`);
  process.exit(1);
});
