#!/usr/bin/env node
// Load a numbered hymnal into the database (spec 5.8; file format in
// server/hymnal-import.js). Only for a hymnal whose publisher has given
// permission: the file's "permission" note records it, and the hymnal is
// shown to churches and listeners only while that note is set. A file whose
// every hymn is pending_permission may come without one: catalog admins can
// then read it in admin mode, and nobody else can.
//
//   node scripts/import-hymnal.js <hymnal.json> [--org <churchId>] [--check] [--keep-status] [--yes]
//   node scripts/import-hymnal.js --remove <hymnalId> [--yes]
//
// --check        read and check the file, write nothing
// --org          make it one church's own hymnal (default: every church may use it)
// --keep-status  hymns already imported keep their copyright_status (what admins cleared)
// --remove       delete a hymnal and the songs it made (e.g. when permission ends)
// --yes          needed to write to Postgres
//
// With DATABASE_URL set it writes to that Postgres database (the owner's call
// for production); otherwise to the local SQLite database in AINOS_DATA or data/.
import fs from 'node:fs';
import { checkHymnal, importHymnal, removeHymnal, HymnalFileError } from '../server/hymnal-import.js';
import { openStore } from './open-store.js';

function args(argv) {
  const out = { file: null, org: null, check: false, remove: null, yes: false, keepStatus: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a === '--yes') out.yes = true;
    else if (a === '--keep-status') out.keepStatus = true;
    else if (a === '--org') out.org = argv[++i] ?? null;
    else if (a === '--remove') out.remove = argv[++i] ?? null;
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else out.file = a;
  }
  return out;
}

async function main() {
  const opt = args(process.argv.slice(2));
  if (!opt.file && !opt.remove) {
    console.error('Usage: node scripts/import-hymnal.js <hymnal.json> [--org <churchId>] [--check] [--keep-status] [--yes]\n       node scripts/import-hymnal.js --remove <hymnalId> [--yes]');
    process.exit(2);
  }
  if (opt.remove) {
    const store = await openStore({ write: true, yes: opt.yes });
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
  if (!hymnal.permission) console.log('No permission note: the hymnal stays hidden from listeners; catalog admins see it in admin mode.');
  // Each hymn's own credits (server/attribution.js): how many of each status, and which are held back.
  const statuses = Object.entries(Object.groupBy(hymns, (h) => h.credits.copyright_status)).map(([s, list]) => `${list.length} ${s}`);
  console.log(`Credits: ${statuses.join(', ')}; ${hymns.filter((h) => h.credits.lyricist || h.credits.translator).length} name a writer or translator.`);
  const held = hymns.filter((h) => h.credits.copyright_status === 'restricted').map((h) => h.number);
  if (held.length) console.log(`Restricted (hidden while EXCLUDE_RESTRICTED_LYRICS is on): ${held.join(', ')}`);
  const pending = hymns.filter((h) => h.credits.copyright_status === 'pending_permission').length;
  if (pending) console.log(`Pending permission (catalog admins in admin mode only): ${pending === hymns.length ? 'all' : pending}`);
  if (opt.check){ console.log('Checked; nothing written (--check).'); return; }
  const store = await openStore({ write: true, yes: opt.yes });
  try {
    const r = await importHymnal(store, data, { orgId: opt.org, keepStatus: opt.keepStatus });
    console.log(`Imported: ${r.added} added, ${r.updated} updated, ${r.removed} removed; ${r.pending} pending permission${opt.keepStatus ? ' (statuses kept)' : ''}.`);
  } finally { await store.close(); }
}

main().catch((err) => {
  console.error(err instanceof HymnalFileError ? err.message : `Import failed: ${err.message}`);
  process.exit(1);
});
