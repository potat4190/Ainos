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
//   node scripts/import-hymnal.js --publish <hymnalId> --permission "<note>" --credit "<line>" [--status <status>] [--yes]
//   node scripts/import-hymnal.js --unpublish <hymnalId> [--yes]
//
// --check        read and check the file, write nothing
// --org          make it one church's own hymnal (default: every church may use it)
// --keep-status  hymns already imported keep their copyright_status (what admins cleared)
// --remove       delete a hymnal and the songs it made (e.g. when permission ends)
// --publish      make a hymnal already imported public (what admin mode's "Make public" does):
//                record --permission (who gave it, when, terms) and --credit (shown with every
//                hymn); its hymns awaiting permission take --status (default committee_attributed;
//                or public_domain, licensed). With a file instead, the same three options replace
//                the file's own before it is imported.
// --unpublish    hide a hymnal again (its permission note is cleared), e.g. on a takedown request
// --yes          needed to write to Postgres
//
// With DATABASE_URL set it writes to that Postgres database (the owner's call
// for production); otherwise to the local SQLite database in AINOS_DATA or data/.
import fs from 'node:fs';
import { checkHymnal, importHymnal, removeHymnal, publishHymnal, unpublishHymnal, PUBLISH_STATUSES, HymnalFileError } from '../server/hymnal-import.js';
import { str } from '../server/validate.js';
import { openStore } from './open-store.js';

function args(argv) {
  const out = { file: null, org: null, check: false, remove: null, publish: null, unpublish: null, permission: null, credit: null, status: null, yes: false, keepStatus: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a === '--yes') out.yes = true;
    else if (a === '--keep-status') out.keepStatus = true;
    else if (a === '--org') out.org = argv[++i] ?? null;
    else if (a === '--remove') out.remove = argv[++i] ?? null;
    else if (a === '--publish') out.publish = argv[++i] ?? null;
    else if (a === '--unpublish') out.unpublish = argv[++i] ?? null;
    else if (a === '--permission') out.permission = argv[++i] ?? null;
    else if (a === '--credit') out.credit = argv[++i] ?? null;
    else if (a === '--status') out.status = argv[++i] ?? null;
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else out.file = a;
  }
  return out;
}

async function main() {
  const opt = args(process.argv.slice(2));
  if (!opt.file && !opt.remove && !opt.publish && !opt.unpublish) {
    console.error('Usage: node scripts/import-hymnal.js <hymnal.json> [--org <churchId>] [--check] [--keep-status] [--permission <note> --credit <line> [--status <status>]] [--yes]\n       node scripts/import-hymnal.js --remove <hymnalId> [--yes]\n       node scripts/import-hymnal.js --publish <hymnalId> --permission <note> --credit <line> [--status <status>] [--yes]\n       node scripts/import-hymnal.js --unpublish <hymnalId> [--yes]');
    process.exit(2);
  }
  const publishing = opt.publish || opt.permission != null || opt.credit != null || opt.status != null;
  const pub = publishing ? publishOptions(opt) : null;
  if (opt.publish) {
    const store = await openStore({ write: true, yes: opt.yes });
    try {
      const r = await publishHymnal(store, opt.publish, pub);
      if (!r) throw new Error(`No global hymnal with id ${opt.publish}`);
      console.log(`"${r.name}" (${r.id}) is public: ${r.published} hymns moved from pending_permission to ${pub.status}.`);
    } finally { await store.close(); }
    return;
  }
  if (opt.unpublish) {
    const store = await openStore({ write: true, yes: opt.yes });
    try {
      const r = await unpublishHymnal(store, opt.unpublish);
      if (!r) throw new Error(`No global hymnal with id ${opt.unpublish}`);
      console.log(`"${r.name}" (${r.id}) is hidden again: its permission note is cleared.`);
    } finally { await store.close(); }
    return;
  }
  if (opt.remove) {
    const store = await openStore({ write: true, yes: opt.yes });
    try {
      const r = await removeHymnal(store, opt.remove);
      console.log(`Removed hymnal "${r.name}" (${r.id}) and ${r.songs} of its songs.`);
    } finally { await store.close(); }
    return;
  }
  // A church's own hymnal is that church's alone: publishing is for the catalog's.
  if (pub && opt.org) throw new Error('--permission, --credit and --status are for the catalog\'s hymnals, not a church\'s own (--org)');
  const data = JSON.parse(fs.readFileSync(opt.file, 'utf8'));
  if (pub) {
    // Published at import: the given note and credit, and every hymn the file holds back for permission takes the status.
    data.permission = pub.permission;
    data.credit = pub.credit;
    if (data.copyright_status === 'pending_permission') data.copyright_status = pub.status;
    for (const h of Array.isArray(data.hymns) ? data.hymns : []) if (h?.copyright_status === 'pending_permission') h.copyright_status = pub.status;
  }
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
    const r = await importHymnal(store, data, { orgId: opt.org, keepStatus: opt.keepStatus, publish: !!pub });
    console.log(`Imported: ${r.added} added, ${r.updated} updated, ${r.removed} removed; ${r.pending} pending permission${opt.keepStatus ? ' (statuses kept)' : ''}.`);
    if (r.keptRestricted) console.log(`${r.keptRestricted} restricted hymns stay restricted (only admin mode lifts that).`);
    if (r.heldHidden) console.log('The hymnal is hidden (never made public, or hidden again) and stays hidden: the file\'s permission note was not used. To make it public, add --permission and --credit, or use admin mode.');
    else if (r.wasPublic && !r.isPublic) console.log('Note: the hymnal was public and is now hidden (the file has no permission note). --keep-status keeps a note given in admin mode.');
    else if (r.isPublic && r.pending && !pub) console.log(`Note: the hymnal is public but ${r.pending} of its hymns are pending permission (admins only). --publish ${r.id} --permission … --credit … clears them.`);
    // Hymns that kept pending_permission (--keep-status) are published too.
    if (pub && !opt.org && r.pending) {
      const p = await publishHymnal(store, r.id, pub);
      console.log(`Public: ${p.published} more hymns moved from pending_permission to ${pub.status}.`);
    }
  } finally { await store.close(); }
}

/** --permission, --credit and --status, checked as the admin-mode route checks them. */
function publishOptions(opt) {
  const permission = str(opt.permission ?? '', { name: '--permission (who gave permission, when, and on what terms)', min: 10, max: 1000, multiline: true });
  const credit = str(opt.credit ?? '', { name: '--credit (the line shown with every hymn)', min: 1, max: 300 });
  const status = opt.status ?? PUBLISH_STATUSES[0];
  if (!PUBLISH_STATUSES.includes(status)) throw new Error(`--status must be one of ${PUBLISH_STATUSES.join(', ')}`);
  return { permission, credit, status };
}

main().catch((err) => {
  console.error(err instanceof HymnalFileError ? err.message : `Import failed: ${err.message}`);
  process.exit(1);
});
