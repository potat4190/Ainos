#!/usr/bin/env node
// Give a hymnal's hymns their YouTube videos from a list of "hymn number, link"
// lines (spec 5.8; list format in server/hymn-links.js). The hymn pages' Listen
// button then plays them, in YouTube's own player.
//
//   node scripts/link-hymns.js <hymnalId> <links.txt> [--check] [--move] [--yes]
//
// --check  read the list and look the videos up, write nothing
// --move   take over a video that another song has
// --yes    needed to write to Postgres
//
// Needs YOUTUBE_API_KEY (1 unit of YouTube's 10,000 a day per 50 videos).
// With DATABASE_URL set it writes to that Postgres database (the owner's call
// for production); otherwise to the local SQLite database in AINOS_DATA or data/.
import fs from 'node:fs';
import { createYouTube } from '../server/youtube.js';
import { parseHymnLinks, linkHymns } from '../server/hymn-links.js';
import { openStore } from './open-store.js';

const USAGE = 'Usage: node scripts/link-hymns.js <hymnalId> <links.txt> [--check] [--move] [--yes]';

async function main() {
  const flags = process.argv.slice(2).filter((a) => a.startsWith('--'));
  const [hymnalId, file] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const unknown = flags.find((f) => !['--check', '--move', '--yes'].includes(f));
  if (unknown) throw new Error(`Unknown option ${unknown}`);
  if (!hymnalId || !file) {
    console.error(USAGE);
    process.exit(2);
  }
  const { links, problems } = parseHymnLinks(fs.readFileSync(file, 'utf8'));
  if (problems.length) throw new Error(`the list needs fixing first:\n  ${problems.join('\n  ')}`);
  if (!links.length) throw new Error('the list has no links');
  const check = flags.includes('--check');
  const store = await openStore({ write: !check, yes: flags.includes('--yes') });
  try {
    const { hymnal, results } = await linkHymns({ store, youtube: createYouTube({ log: () => {} }) }, hymnalId, links, { check, move: flags.includes('--move') });
    for (const r of results) console.log(`${String(r.number).padStart(4)}  ${r.status.padEnd(8)}  ${r.title ?? r.videoId}${r.note ? `: ${r.note}` : ''}`);
    const count = (s) => results.filter((r) => r.status === s).length;
    const done = check ? `${count('ok')} can be linked (nothing written: --check)` : `${count('added')} added, ${count('moved')} moved, ${count('restored')} restored, ${count('exists')} already there`;
    console.log(`"${hymnal.name}": ${done}, ${count('skipped')} skipped.`);
  } finally { await store.close(); }
}

main().catch((err) => {
  console.error(`Linking failed: ${err.message}`);
  process.exit(1);
});
