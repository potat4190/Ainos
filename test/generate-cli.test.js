// `npm run setup` (scripts/generate.js on the command line) regenerates the folder
// in AINOS_DATA when it is set, like the server and scripts/import-hymnal.js, and
// the project's data/ only otherwise. It once ignored AINOS_DATA and wiped data/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cliDataDir } from '../scripts/generate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectDb = path.join(ROOT, 'data', 'ainos.db');

test('the setup folder is AINOS_DATA when set, else the project data/', () => {
  assert.equal(cliDataDir({}), path.join(ROOT, 'data'));
  assert.equal(cliDataDir({ AINOS_DATA: '' }), path.join(ROOT, 'data'));
  const dir = path.join(os.tmpdir(), 'ainos-somewhere');
  assert.equal(cliDataDir({ AINOS_DATA: dir }), path.resolve(dir));
  assert.equal(cliDataDir({ AINOS_DATA: 'rel/dir' }), path.resolve('rel/dir'));
});

// Runs the real command. Skipped where the project already has a database (a
// developer's machine), so a regression here can never wipe local data; CI has none.
test('npm run setup with AINOS_DATA writes there and leaves data/ alone', { skip: fs.existsSync(projectDb) && 'data/ainos.db exists; runs where it does not (CI)' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainos-setup-'));
  try {
    const env = { ...process.env, AINOS_DATA: dir };
    delete env.DATABASE_URL;
    const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'scripts', 'generate.js'), '--quick'], { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000 });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.includes(`in ${path.resolve(dir)} `), `names the folder it replaces: ${run.stdout.split('\n')[0]}`);
    for (const f of ['ainos.db', 'secret.key', 'media', 'art', 'events']) assert.ok(fs.existsSync(path.join(dir, f)), `${f} in AINOS_DATA`);
    assert.equal(fs.existsSync(projectDb), false, 'nothing written to the project data/');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
