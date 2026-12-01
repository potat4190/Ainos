// Delete what a church owns. Used when a church is deleted (church-routes.js)
// and when the shared demo church is put back to its seed (demo.js). Every
// DELETE names its rows itself: songs.org_id has no foreign key, and the demo
// church's own row stays. Call inside a transaction, with the org row locked.

/** Everything a church made or holds, but not its members, its audit log, its hymnals or the church itself. */
export async function wipeOrgContent(t, org) {
  await t.run('DELETE FROM setlist_items WHERE setlist_id IN (SELECT id FROM setlists WHERE org_id = ?)', [org]);
  await t.run('DELETE FROM setlists WHERE org_id = ?', [org]);
  await t.run('DELETE FROM lyric_timings WHERE org_id = ? OR source_id IN (SELECT ss.id FROM song_sources ss JOIN songs s ON s.id = ss.song_id WHERE s.org_id = ?)', [org, org]);
  for (const table of ['song_sections', 'song_arrangements']) {
    await t.run(`DELETE FROM ${table} WHERE org_id = ? OR song_id IN (SELECT id FROM songs WHERE org_id = ?)`, [org, org]);
  }
  for (const table of ['song_sources', 'song_aliases', 'song_themes', 'song_scripture', 'hymnal_entries']) {
    await t.run(`DELETE FROM ${table} WHERE song_id IN (SELECT id FROM songs WHERE org_id = ?)`, [org]);
  }
  await t.run("DELETE FROM search_index WHERE kind = 'song' AND ref_id IN (SELECT id FROM songs WHERE org_id = ?)", [org]);
  await t.run('DELETE FROM songs WHERE org_id = ?', [org]);
  await t.run('DELETE FROM org_invites WHERE org_id = ?', [org]);
}

/** The whole church: its content, its own hymnals, its members and the church. Its audit log stays (audit.js). */
export async function deleteOrg(t, org) {
  await t.run('UPDATE orgs SET hymnal_id = NULL WHERE id = ?', [org]);
  await wipeOrgContent(t, org);
  await t.run('DELETE FROM hymnal_entries WHERE hymnal_id IN (SELECT id FROM hymnals WHERE org_id = ?)', [org]);
  await t.run('DELETE FROM hymnals WHERE org_id = ?', [org]);
  await t.run('DELETE FROM org_members WHERE org_id = ?', [org]);
  await t.run('DELETE FROM orgs WHERE id = ?', [org]);
}
