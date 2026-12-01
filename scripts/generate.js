// Builds the Ainos catalog: synthesizes every track, encodes two quality
// tiers, measures loudness (BS.1770), derives audio features, draws artwork,
// and seeds the database with editorial playlists, a demo account and
// simulated listeners (so collaborative filtering has data to learn from).
//
//   node scripts/generate.js            full catalog (~33 tracks, ~1 min each)
//   node scripts/generate.js --quick    short tracks, for tests

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, tx } from '../server/db.js';
import { hashPasswordSync as hashPassword } from '../server/auth.js';
import { integratedLoudness, samplePeakDb } from '../server/loudness.js';
import { mulberry32, seededId, hashSeed, clamp, searchText, sectionText, fold } from '../server/util.js';
import { renderTrack, renderMelody, melodyTimeline, master, downsample2, encodeWav16 } from './synth.js';
import { HYMNS, HYMN_ARTIST, HYMN_ALBUM } from './hymns.js';
import { YOUTUBE_VIDEOS, YOUTUBE_ADDED, thumbnailUrl } from './youtube-videos.js';
import { displayName } from './catalog-names.js';
import { albumCover, artistImage, hexFromHsl } from './art.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const CATALOG = [
  { name: 'Lumen Drift', genre: 'Ambient', style: 'ambient', language: 'en', bpm: [60, 72], modes: ['major', 'minor'], hue: 200,
    bio: 'Contemplative Christian ambient worship built from long prayer pads and glassy sanctuary bells. Made for Scripture meditation, quiet devotion and rest in God’s presence.',
    albums: [{ title: 'Slow Light', year: 2024, tracks: ['First Glow', 'Glass Horizon', 'Tidal Memory', 'Afterlight'] }] },
  { name: 'Neon Harbor', genre: 'Synthwave', style: 'synthwave', language: 'en', bpm: [96, 110], modes: ['minor'], hue: 300,
    bio: 'Faith-inspired synth praise duo. Warm analog pads, gated drums and uplifting arpeggios celebrating light overcoming darkness.',
    albums: [
      { title: 'Night Transit', year: 2023, tracks: ['Midnight Arcade', 'Chrome Avenue', 'Lost Signal', 'Sunset Protocol'] },
      { title: 'Overdrive', year: 2026, type: 'single', tracks: ['Overdrive'] },
    ] },
  { name: 'Copper Fox', genre: 'Lo-fi', style: 'lofi', language: 'en', bpm: [74, 88], modes: ['major', 'minor'], hue: 28,
    bio: 'Christian devotional lo-fi. Warm keys, gentle rhythms and peaceful melodies for Bible study, prayer and fellowship.',
    albums: [
      { title: 'Rainy Window Tapes', year: 2025, tracks: ['Steam & Paper', 'Corner Café', 'Sunday Static', 'Late Bus Home'] },
      { title: 'Paper Moon', year: 2026, type: 'single', tracks: ['Paper Moon'] },
    ] },
  { name: 'Velvet Static', genre: 'House', style: 'house', language: 'en', bpm: [120, 124], modes: ['minor', 'major'], hue: 330,
    bio: 'Contemporary Christian praise with joyful four-on-the-floor rhythms and radiant chord progressions for youth worship.',
    albums: [
      { title: 'Floor Theory', year: 2024, tracks: ['Pulse Garden', 'Mirrorball Heart', 'Deep Current', 'Open Air'] },
      { title: 'Sunrise Set', year: 2026, type: 'single', tracks: ['Sunrise Set'] },
    ] },
  { name: 'Juniper Lane', genre: 'Acoustic', style: 'acoustic', language: 'en', bpm: [84, 100], modes: ['major'], hue: 95,
    bio: 'Intimate acoustic hymns and finger-picked Christian folk melodies crafted for morning devotionals and small-group worship.',
    albums: [{ title: 'Wooden Rooms', year: 2022, tracks: ['Porch Song', 'Willow & Wire', 'Little Lantern', 'Field Notes'] }] },
  { name: 'Kite Theory', genre: 'Chiptune', style: 'chiptune', language: 'en', bpm: [132, 150], modes: ['major', 'minor'], hue: 170,
    bio: 'Christian praise melodies arranged with bright retro synth voices and joyful harmonic progressions.',
    albums: [{ title: 'Pixel Weather', year: 2025, tracks: ['Cloud Runner', 'Save Point', 'Boss Rush', 'Credits Roll'] }] },
  { name: 'Ossa', genre: 'Dub', style: 'dub', language: 'ne', bpm: [70, 80], modes: ['minor'], hue: 150,
    bio: 'Nepali Christian worship and meditative Psalms (नेपाली ख्रीष्टियन भजन) with deep warm bass and spacious sanctuary echoes.',
    albums: [{ title: 'Low Tide', year: 2023, tracks: ['Salt Lines', 'Undertow', 'Harbor Lights'] }] },
  { name: 'Polar Bloom', genre: 'Drum & Bass', style: 'dnb', language: 'en', bpm: [170, 176], modes: ['minor'], hue: 215,
    bio: 'Christian youth praise blending energetic rhythms with soaring atmospheric worship pads.',
    albums: [{ title: 'Ice Engine', year: 2026, tracks: ['Frostbite', 'Aurora Rush', 'Glacier Run'] }] },
];

// How close styles are to each other (used to simulate realistic listeners).
const ADJACENT = {
  ambient: ['lofi', 'acoustic', 'dub'],
  synthwave: ['chiptune', 'house', 'dnb'],
  lofi: ['ambient', 'dub', 'acoustic'],
  house: ['synthwave', 'dnb'],
  acoustic: ['lofi', 'ambient'],
  chiptune: ['synthwave'],
  dub: ['lofi', 'ambient'],
  dnb: ['house', 'synthwave'],
};

const STYLE_FEATURES = {
  ambient: { energy: 0.15, dance: 0.2, acoustic: 0.55, valence: 0.4 },
  synthwave: { energy: 0.7, dance: 0.65, acoustic: 0.05, valence: 0.5 },
  lofi: { energy: 0.35, dance: 0.62, acoustic: 0.4, valence: 0.5 },
  house: { energy: 0.85, dance: 0.9, acoustic: 0.03, valence: 0.68 },
  acoustic: { energy: 0.35, dance: 0.45, acoustic: 0.92, valence: 0.68 },
  chiptune: { energy: 0.82, dance: 0.6, acoustic: 0.01, valence: 0.78 },
  dub: { energy: 0.45, dance: 0.66, acoustic: 0.15, valence: 0.35 },
  dnb: { energy: 0.95, dance: 0.55, acoustic: 0.02, valence: 0.42 },
};

const log = (...a) => console.log(...a);

/**
 * Everything a track's audio and features are drawn from, in the order the
 * generator has always drawn it from the track's own seed. Pure, so the
 * catalog snapshot test can check full-length values without rendering audio.
 * `seedKey` is "<artist>/<title>" as written in CATALOG.
 */
export function trackParams(artist, title, { quick = false } = {}) {
  const seed = hashSeed(`${artist.name}/${title}`);
  const tr = mulberry32(seed);
  const bpm = Math.round(artist.bpm[0] + tr() * (artist.bpm[1] - artist.bpm[0]));
  const mode = artist.modes[Math.floor(tr() * artist.modes.length)];
  const key = Math.floor(tr() * 12);
  const duration = quick ? 6 : 55 + tr() * 20;
  // Masters land at deliberately different loudness levels (like real
  // releases), so loudness normalization in the player is audible.
  const target = -8.5 - tr() * 10; // -8.5 .. -18.5 LUFS
  const jitter = [0, 1, 2, 3].map(() => (tr() - 0.5) * 0.16); // energy, valence, danceability, acousticness
  return { seedKey: `${artist.name}/${title}`, seed, bpm, mode, key, duration, target, jitter };
}

export const SAMPLE_RATE = 22050;

/** Render a track from its trackParams() and master it to its loudness target. */
export function renderMastered(artist, { seed, bpm, mode, key, duration, target }, sr = SAMPLE_RATE) {
  const { samples } = renderTrack({ style: artist.style, bpm, key, mode, duration, seed }, sr);
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < samples.length; i++) samples[i] /= peak || 1;
  const raw = integratedLoudness(samples, sr);
  master(samples, Math.pow(10, (target - raw) / 20));
  return { samples, loud: integratedLoudness(samples, sr), peakDb: samplePeakDb(samples) };
}

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

export async function generateCatalog({ dataDir = path.join(ROOT, 'data'), quick = false, simulatedUsers = quick ? 40 : 300, quiet = false } = {}) {
  const say = quiet ? () => {} : log;
  const t0 = Date.now();
  fs.mkdirSync(dataDir, { recursive: true });
  for (const sub of ['media', 'art', 'events']) rmrf(path.join(dataDir, sub));
  for (const f of ['ainos.db', 'ainos.db-wal', 'ainos.db-shm']) rmrf(path.join(dataDir, f));
  for (const sub of ['media/high', 'media/low', 'art', 'events']) fs.mkdirSync(path.join(dataDir, sub), { recursive: true });

  const secretFile = path.join(dataDir, 'secret.key');
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'));

  const db = openDb(path.join(dataDir, 'ainos.db'));
  const rnd = mulberry32(20261020);
  const now = Date.now();
  const SR = SAMPLE_RATE;

  const insArtist = db.prepare('INSERT INTO artists (id, name, genre, language, bio, image, color) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insAlbum = db.prepare('INSERT INTO albums (id, artist_id, title, year, type, cover, color, released_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const insTrack = db.prepare(`INSERT INTO tracks (id, album_id, artist_id, title, track_no, duration_ms, genre, language, loudness_lufs, peak_db,
    tempo, key, mode, energy, valence, danceability, acousticness, instrumentalness) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insFile = db.prepare('INSERT INTO track_files (track_id, quality, file, mime, bytes, sample_rate, bitrate_kbps, header_bytes) VALUES (?,?,?,?,?,?,?,?)');
  const insDoc = db.prepare('INSERT INTO search_index (kind, ref_id, title, subtitle, folded) VALUES (?, ?, ?, ?, ?)');
  const addSearchDoc = (kind, id, title, subtitle) => insDoc.run(kind, id, title, subtitle, searchText(title, subtitle));

  const tracks = [];
  let totalBytes = 0;
  // The names in CATALOG are seed keys: ids, audio, features and art patterns
  // come from them and never change. What people see comes from the owner's
  // picks in catalog-names.js, falling back to the CATALOG name.
  for (const artist of CATALOG) {
    const artistId = seededId(rnd);
    const artistName = displayName('artist', artist.name, artist.name);
    const artistImg = `art/artist-${artistId}.svg`;
    fs.writeFileSync(path.join(dataDir, artistImg), artistImage({ name: artistName, hue: artist.hue, seed: hashSeed(artist.name) }));
    insArtist.run(artistId, artistName, artist.genre, artist.language || 'en', artist.bio, artistImg, hexFromHsl(artist.hue, 55, 32));
    addSearchDoc('artist', artistId, artistName, artist.genre);

    for (const [ai, album] of artist.albums.entries()) {
      const albumId = seededId(rnd);
      const hue = artist.hue + ai * 35;
      const albumTitle = displayName('album', `${artist.name}/${album.title}`, album.title);
      const cover = `art/album-${albumId}.svg`;
      fs.writeFileSync(path.join(dataDir, cover), albumCover({ title: albumTitle, artist: artistName, style: artist.style, hue, seed: hashSeed(album.title) }));
      const releasedAt = album.year === 2026 ? now - Math.floor(rnd() * 20) * 86400000 : Date.UTC(album.year, Math.floor(rnd() * 12), 1 + Math.floor(rnd() * 27));
      insAlbum.run(albumId, artistId, albumTitle, album.year, album.type || 'album', cover, hexFromHsl(hue, 55, 32), releasedAt);
      addSearchDoc('album', albumId, albumTitle, `${artistName} ${album.year}`);

      for (const [ti, title] of album.tracks.entries()) {
        const trackId = seededId(rnd);
        const trackTitle = displayName('track', `${artist.name}/${title}`, title);
        const params = trackParams(artist, title, { quick });
        const { bpm, mode, key, jitter } = params;
        const tStart = Date.now();
        const { samples, loud, peakDb } = renderMastered(artist, params, SR);

        const hiFile = `media/high/${trackId}.wav`;
        const loFile = `media/low/${trackId}.wav`;
        const hi = encodeWav16(samples, SR);
        const lo = encodeWav16(downsample2(samples), SR / 2);
        fs.writeFileSync(path.join(dataDir, hiFile), hi);
        fs.writeFileSync(path.join(dataDir, loFile), lo);
        totalBytes += hi.length + lo.length;
        const durationMs = Math.round((samples.length / SR) * 1000);

        const f = STYLE_FEATURES[artist.style];
        const features = {
          energy: clamp(f.energy + jitter[0] + (loud + 14) * 0.01, 0, 1),
          valence: clamp(f.valence + (mode === 'major' ? 0.12 : -0.12) + jitter[1], 0, 1),
          danceability: clamp(f.dance + jitter[2], 0, 1),
          acousticness: clamp(f.acoustic + jitter[3] * 0.5, 0, 1),
        };
        insTrack.run(trackId, albumId, artistId, trackTitle, ti + 1, durationMs, artist.genre, artist.language || 'en', loud, peakDb, bpm, key, mode === 'major' ? 1 : 0,
          features.energy, features.valence, features.danceability, features.acousticness, 0.95);
        insFile.run(trackId, 'high', hiFile, 'audio/wav', hi.length, SR, Math.round((SR * 16) / 1000), 44);
        insFile.run(trackId, 'low', loFile, 'audio/wav', lo.length, SR / 2, Math.round(((SR / 2) * 16) / 1000), 44);
        addSearchDoc('track', trackId, trackTitle, `${artistName} ${albumTitle}`);
        tracks.push({ id: trackId, artistId, albumId, style: artist.style, language: artist.language || 'en', title: trackTitle, ...features, tempo: bpm, mode, loud, firstOnAlbum: ti === 0 });
        say(`  ♪ ${artistName} – ${trackTitle}  (${artist.style}, ${bpm} BPM, ${(durationMs / 1000).toFixed(0)}s, ${loud.toFixed(1)} LUFS)  ${Date.now() - tStart} ms`);
      }
    }
  }

  // ---- editorial ("algotorial") playlists built from audio features ----
  const insPlaylist = db.prepare('INSERT INTO playlists (id, owner_id, name, description, color, is_public, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)');
  const insPT = db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?)');
  const editorial = [
    { name: 'Deep Focus', desc: 'Low-energy instrumentals that stay out of your way.', color: '#2d5a7b', pick: (t) => t.energy < 0.5, sort: (a, b) => a.energy - b.energy },
    { name: 'Energy Boost', desc: 'The highest-energy tracks in the catalog.', color: '#b23a48', pick: (t) => t.energy > 0.62, sort: (a, b) => b.energy - a.energy },
    { name: 'Dance Floor', desc: 'Sorted by danceability. No sitting down.', color: '#7b2d8b', pick: (t) => t.danceability > 0.6, sort: (a, b) => b.danceability - a.danceability },
    { name: 'Feel Good', desc: 'High-valence, major-key, sunny-side-up.', color: '#c27c0e', pick: (t) => t.valence > 0.6, sort: (a, b) => b.valence - a.valence },
    { name: 'Night Drive', desc: 'Minor keys and steady tempos for empty roads.', color: '#1f3b73', pick: (t) => t.mode === 'minor' && t.energy > 0.35, sort: (a, b) => a.tempo - b.tempo },
    { name: 'Acoustic Mornings', desc: 'The most acoustic sounds we have.', color: '#4f7a28', pick: (t) => t.acousticness > 0.4, sort: (a, b) => b.acousticness - a.acousticness },
  ];
  tx(db, () => {
    for (const p of editorial) {
      const id = seededId(rnd);
      insPlaylist.run(id, null, p.name, p.desc, p.color, now, now);
      tracks.filter(p.pick).sort(p.sort).slice(0, 12).forEach((t, i) => insPT.run(id, t.id, i, now));
      addSearchDoc('playlist', id, p.name, p.desc);
    }
  });

  // ---- users: demo account + simulated listeners ----
  const insUser = db.prepare('INSERT INTO users (username, display_name, password_hash, language, is_simulated, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const insStream = db.prepare('INSERT INTO streams (user_id, track_id, ms_played, context_uri, ended_at) VALUES (?, ?, ?, ?, ?)');
  const insLike = db.prepare('INSERT OR IGNORE INTO liked_tracks (user_id, track_id, added_at) VALUES (?, ?, ?)');
  const insFollow = db.prepare('INSERT OR IGNORE INTO followed_artists (user_id, artist_id, added_at) VALUES (?, ?, ?)');

  const popularity = new Map(tracks.map((t) => [t.id, Math.exp((rnd() - 0.5) * 1.8) * (t.firstOnAlbum ? 1.6 : 1)]));
  const styles = Object.keys(ADJACENT);
  // A simulated listener's app language is the language of their favourite style.
  const styleLanguage = Object.fromEntries(CATALOG.map((a) => [a.style, a.language || 'en']));
  let streamCount = 0;

  tx(db, () => {
    for (let u = 0; u < simulatedUsers; u++) {
      const fav = [styles[Math.floor(rnd() * styles.length)]];
      if (rnd() < 0.45) fav.push(ADJACENT[fav[0]][Math.floor(rnd() * ADJACENT[fav[0]].length)]);
      const taste = Object.fromEntries(styles.map((s) => [s, 0.03]));
      for (const s of fav) {
        taste[s] = 1;
        for (const a of ADJACENT[s]) taste[a] = Math.max(taste[a], 0.3);
      }
      rnd(); // was the free/premium coin flip; still drawn so the seeded catalog stays identical
      const { lastInsertRowid: uid } = insUser.run(`listener${u}`, `Listener ${u}`, null, styleLanguage[fav[0]], 1, now);
      const weights = tracks.map((t) => taste[t.style] * popularity.get(t.id));
      const total = weights.reduce((s, w) => s + w, 0);
      const n = 15 + Math.floor(rnd() * 75);
      const counts = new Map();
      for (let k = 0; k < n; k++) {
        let r = rnd() * total, i = 0;
        while (r > weights[i]) r -= weights[i++];
        const t = tracks[Math.min(i, tracks.length - 1)];
        counts.set(t.id, (counts.get(t.id) || 0) + 1);
        insStream.run(uid, t.id, 30000 + Math.floor(rnd() * 40000), null, now - Math.floor(rnd() * 45 * 86400000));
        streamCount++;
      }
      for (const [tid, c] of counts) if (c >= 3 && rnd() < 0.35) insLike.run(uid, tid, now);
    }

    // Demo account: a lo-fi / ambient / acoustic listener with some history.
    const { lastInsertRowid: demo } = insUser.run('demo', 'Demo Listener', hashPassword('ainos-demo'), 'en', 0, now);
    const demoTaste = tracks.filter((t) => ['lofi', 'ambient'].includes(t.style) || (t.style === 'acoustic' && rnd() < 0.5));
    for (let k = 0; k < 28; k++) {
      const t = demoTaste[Math.floor(rnd() * demoTaste.length)];
      insStream.run(demo, t.id, 35000 + Math.floor(rnd() * 30000), null, now - Math.floor(rnd() * 20 * 86400000) - 3600000);
    }
    demoTaste.slice(0, 5).forEach((t) => insLike.run(demo, t.id, now - 86400000));
    const followArtists = [...new Set(demoTaste.map((t) => t.artistId))].slice(0, 2);
    followArtists.forEach((a) => insFollow.run(demo, a, now));
    const pid = seededId(rnd);
    db.prepare('INSERT INTO playlists (id, owner_id, name, description, color, is_public, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
      .run(pid, demo, 'Study Session', 'My go-to focus tracks', '#3d5a80', now, now);
    demoTaste.slice(0, 6).forEach((t, i) => insPT.run(pid, t.id, i, now));
  });

  // ---- public-domain hymns (scripts/hymns.js) ----
  // Appended after everything the shared rnd draws, with ids from their own
  // seeds, so no existing id, editorial playlist or listener changes. They stay
  // out of the simulated listening and the feature-based editorial playlists;
  // a "Hymns" playlist holds them instead.
  const hymnCount = addHymns(db, { dataDir, quick, SR, insArtist, insAlbum, insTrack, insFile, insPlaylist, insPT, addSearchDoc, say });
  totalBytes += hymnCount.bytes;
  // Curated YouTube videos (scripts/youtube-videos.js): ids from their video ids, after everything else.
  addYouTube(db, { addSearchDoc, now });

  db.close();
  const ms = Date.now() - t0;
  say(`\n✓ ${tracks.length} tracks + ${hymnCount.tracks} hymns, ${editorial.length + 1} editorial playlists, ${simulatedUsers} simulated listeners, ${streamCount} streams`);
  say(`✓ ${(totalBytes / 1e6).toFixed(1)} MB of audio in ${path.join(dataDir, 'media')}  (${(ms / 1000).toFixed(1)} s)`);
  say('✓ Demo login: demo / ainos-demo');
  return { tracks: tracks.length + hymnCount.tracks };
}

// Hymns are mastered gently, a little below the -14 LUFS the player normalizes to.
const HYMN_TARGET_LUFS = -16;
// Every hymn row's id comes from a seed of its own, never from the shared rnd.
const hymnId = (key) => seededId(mulberry32(hashSeed(key)));
export const HYMN_IDS = {
  artist: hymnId('hymn-artist'),
  album: hymnId('hymn-album:1'),
  playlist: hymnId('playlist:hymns'),
  track: (slug) => hymnId(`hymn:${slug}`),
  song: (slug) => hymnId(`song:${slug}`),
  source: (slug) => hymnId(`source:${slug}`),
  section: (slug, label) => hymnId(`section:${slug}:en:${label}`),
  arrangement: (slug, name) => hymnId(`arrangement:${slug}:${name}`),
  timings: (slug) => hymnId(`timings:${slug}:en`),
};
// Curated YouTube songs: ids from the video id, never from the shared rnd.
export const YOUTUBE_IDS = {
  song: (videoId) => hymnId(`youtube-song:${videoId}`),
  source: (videoId) => hymnId(`youtube-source:${videoId}`),
};

/**
 * When each sung line of the recording starts: [{ label, line, ms }] for the
 * recorded passes (audioVerses), each pass a verse then the refrain's lines.
 * From the same melody timeline the audio is rendered from.
 */
export function hymnTimings(hymn) {
  const [beatsPerBar] = hymn.timeSignature;
  const { events } = melodyTimeline(hymn.melody, { bpm: hymn.bpm, passes: hymn.audioVerses, beatsPerBar, pickupBeats: hymn.pickupBeats });
  const at = new Map(events.map((e) => [`${e.pass}/${e.index}`, e.t]));
  const verses = hymn.sections.filter((s) => s.label.startsWith('V'));
  const chorus = hymn.cycle.includes('C') ? hymn.sections.find((s) => s.label === 'C') : null;
  const out = [];
  for (let pass = 0; pass < hymn.audioVerses; pass++) {
    const lines = [...verses[pass].lines.map((_, line) => ({ label: verses[pass].label, line })), ...(chorus ? chorus.lines.map((_, line) => ({ label: 'C', line })) : [])];
    if (lines.length !== hymn.lineStarts.length) throw new Error(`${hymn.slug}: ${lines.length} sung lines but ${hymn.lineStarts.length} lineStarts`);
    lines.forEach((l, i) => out.push({ ...l, ms: Math.round(at.get(`${pass}/${hymn.lineStarts[i]}`) * 1000) }));
  }
  return out;
}

/** Songs, sources, cache rows and search entries for the curated YouTube videos. */
function addYouTube(db, { addSearchDoc, now }) {
  const insSong = db.prepare('INSERT INTO songs (id, title, artist, language, ccli_number, public_domain, org_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 0, NULL, NULL, ?, ?)');
  const insSource = db.prepare("INSERT INTO song_sources (id, song_id, source, track_id, youtube_video_id, kind, available, last_checked_at) VALUES (?, ?, 'youtube', NULL, ?, ?, 1, NULL)");
  const insCache = db.prepare('INSERT INTO youtube_video_cache (video_id, channel_id, title, channel_title, thumbnail_url, duration_ms, embeddable, default_language, fetched_at) VALUES (?, NULL, ?, ?, ?, NULL, 1, ?, ?)');
  tx(db, () => {
    for (const v of YOUTUBE_VIDEOS) {
      const songId = YOUTUBE_IDS.song(v.videoId);
      insSong.run(songId, v.songTitle, v.artist, v.language, YOUTUBE_ADDED, YOUTUBE_ADDED);
      insSource.run(YOUTUBE_IDS.source(v.videoId), songId, v.videoId, v.kind);
      // fetched_at: YouTube's terms want cached data refreshed within 30 days; every deploy rewrites it.
      insCache.run(v.videoId, v.title, v.channelTitle, thumbnailUrl(v.videoId), v.language, now);
      addSearchDoc('song', songId, v.songTitle, `${v.artist} ${v.channelTitle}`);
    }
  });
}

/** Section order for `passes` verses of a hymn (every verse when passes is omitted), with the refrain after each. */
export function hymnOrder(hymn, passes) {
  const verses = hymn.sections.filter((s) => s.label.startsWith('V')).map((s) => s.label).slice(0, passes);
  return verses.flatMap((v) => (hymn.cycle.includes('C') ? [v, 'C'] : [v]));
}

/** Write the hymn album, its songs and lyrics, and the Hymns playlist. Returns counts. */
function addHymns(db, { dataDir, quick, SR, insArtist, insAlbum, insTrack, insFile, insPlaylist, insPT, addSearchDoc, say }) {
  const A = HYMN_ARTIST;
  const created = HYMN_ALBUM.released; // fixed, so a deploy's catalog sync never rewrites these rows
  const insSong = db.prepare('INSERT INTO songs (id, title, artist, language, ccli_number, public_domain, org_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 1, NULL, NULL, ?, ?)');
  const insAlias = db.prepare('INSERT INTO song_aliases (song_id, alias, folded) VALUES (?, ?, ?)');
  const insTheme = db.prepare('INSERT INTO song_themes (song_id, theme) VALUES (?, ?)');
  const insScripture = db.prepare('INSERT INTO song_scripture (song_id, section_label, usfm_ref, position) VALUES (?, NULL, ?, ?)');
  const insSource = db.prepare("INSERT INTO song_sources (id, song_id, source, track_id, youtube_video_id, kind, available, last_checked_at) VALUES (?, ?, 'ainos', ?, NULL, NULL, 1, NULL)");
  const insSection = db.prepare('INSERT INTO song_sections (id, song_id, language, label, lines, folded, org_id) VALUES (?, ?, ?, ?, ?, ?, NULL)');
  const insArrangement = db.prepare('INSERT INTO song_arrangements (id, song_id, org_id, name, section_order) VALUES (?, ?, NULL, ?, ?)');
  const insTimings = db.prepare("INSERT INTO lyric_timings (id, source_id, language, arrangement_id, offset_ms, timings, created_by, org_id, updated_at) VALUES (?, ?, 'en', ?, 0, ?, NULL, NULL, ?)");
  let bytes = 0;

  return tx(db, () => {
    const artistImg = `art/artist-${HYMN_IDS.artist}.svg`;
    fs.writeFileSync(path.join(dataDir, artistImg), artistImage({ name: A.name, hue: A.hue, seed: hashSeed('hymn-artist') }));
    insArtist.run(HYMN_IDS.artist, A.name, A.genre, A.language, A.bio, artistImg, hexFromHsl(A.hue, 55, 32));
    addSearchDoc('artist', HYMN_IDS.artist, A.name, A.genre);
    const cover = `art/album-${HYMN_IDS.album}.svg`;
    fs.writeFileSync(path.join(dataDir, cover), albumCover({ title: HYMN_ALBUM.title, artist: A.name, style: 'hymn', hue: A.hue, seed: hashSeed('hymn-album:1') }));
    insAlbum.run(HYMN_IDS.album, HYMN_IDS.artist, HYMN_ALBUM.title, HYMN_ALBUM.year, 'album', cover, hexFromHsl(A.hue, 55, 32), HYMN_ALBUM.released);
    addSearchDoc('album', HYMN_IDS.album, HYMN_ALBUM.title, `${A.name} ${HYMN_ALBUM.year}`);

    const trackIds = [];
    for (const [i, h] of HYMNS.entries()) {
      const trackId = HYMN_IDS.track(h.slug);
      const [beatsPerBar] = h.timeSignature;
      const { samples } = renderMelody({ melody: h.melody, bpm: h.bpm, passes: h.audioVerses, beatsPerBar, pickupBeats: h.pickupBeats,
        seed: hashSeed(`hymn:${h.slug}`), maxSeconds: quick ? 6 : undefined }, SR);
      let peak = 0;
      for (const v of samples) peak = Math.max(peak, Math.abs(v));
      for (let k = 0; k < samples.length; k++) samples[k] /= peak || 1;
      master(samples, Math.pow(10, (HYMN_TARGET_LUFS - integratedLoudness(samples, SR)) / 20));
      // Rounded: the last bits of these doubles differ between platforms (Windows
      // vs Linux), though the audio is byte-identical, and a deploy's catalog
      // sync refreshes hymn measurements whenever they differ.
      const round6 = (v) => Math.round(v * 1e6) / 1e6;
      const loud = round6(integratedLoudness(samples, SR));
      const peakDb = round6(samplePeakDb(samples));
      const hi = encodeWav16(samples, SR);
      const lo = encodeWav16(downsample2(samples), SR / 2);
      fs.writeFileSync(path.join(dataDir, `media/high/${trackId}.wav`), hi);
      fs.writeFileSync(path.join(dataDir, `media/low/${trackId}.wav`), lo);
      bytes += hi.length + lo.length;
      const durationMs = Math.round((samples.length / SR) * 1000);
      // A single unaccompanied voice: quiet, unhurried, acoustic-sounding.
      const major = h.mode === 'major';
      insTrack.run(trackId, HYMN_IDS.album, HYMN_IDS.artist, h.title, i + 1, durationMs, A.genre, A.language, loud, peakDb, h.bpm, h.tonic % 12, major ? 1 : 0,
        clamp(0.12 + (h.bpm - 60) / 400, 0, 1), major ? 0.62 : 0.38, 0.15, 0.85, 0.95);
      insFile.run(trackId, 'high', `media/high/${trackId}.wav`, 'audio/wav', hi.length, SR, Math.round((SR * 16) / 1000), 44);
      insFile.run(trackId, 'low', `media/low/${trackId}.wav`, 'audio/wav', lo.length, SR / 2, Math.round(((SR / 2) * 16) / 1000), 44);
      addSearchDoc('track', trackId, h.title, `${A.name} ${HYMN_ALBUM.title}`);
      trackIds.push(trackId);

      // The song: what is sung, every printed stanza, and how the recording orders them.
      const songId = HYMN_IDS.song(h.slug);
      insSong.run(songId, h.title, A.name, A.language, created, created);
      const firstLine = h.sections[0].lines[0].replace(/[,;:.!]+$/, '');
      if (fold(firstLine) !== fold(h.title)) insAlias.run(songId, firstLine, fold(firstLine));
      for (const theme of h.themes) insTheme.run(songId, theme);
      h.scripture.forEach((ref, i) => insScripture.run(songId, ref, i));
      insSource.run(HYMN_IDS.source(h.slug), songId, trackId);
      for (const s of h.sections) insSection.run(HYMN_IDS.section(h.slug, s.label), songId, 'en', s.label, s.lines.join('\n'), sectionText(s.lines));
      insArrangement.run(HYMN_IDS.arrangement(h.slug, 'all'), songId, 'All verses', JSON.stringify(hymnOrder(h)));
      insArrangement.run(HYMN_IDS.arrangement(h.slug, 'recording'), songId, 'Recording', JSON.stringify(hymnOrder(h, h.audioVerses)));
      insTimings.run(HYMN_IDS.timings(h.slug), HYMN_IDS.source(h.slug), HYMN_IDS.arrangement(h.slug, 'recording'), JSON.stringify(hymnTimings(h)), created);
      addSearchDoc('song', songId, h.title, `${A.name} ${firstLine}`);
      say(`  ♪ ${A.name} – ${h.title}  (${h.bpm} BPM, ${(durationMs / 1000).toFixed(0)}s, ${loud.toFixed(1)} LUFS)`);
    }

    insPlaylist.run(HYMN_IDS.playlist, null, 'Hymns', 'Public-domain hymns, played as written, with their words to sing along.', '#7a5a2e', created, created);
    trackIds.forEach((id, pos) => insPT.run(HYMN_IDS.playlist, id, pos, created));
    addSearchDoc('playlist', HYMN_IDS.playlist, 'Hymns', 'Public-domain hymns, played as written, with their words to sing along.');
    return { tracks: trackIds.length, bytes };
  });
}

// The folder `npm run setup` regenerates: AINOS_DATA when set, as for the server
// (server/index.js) and scripts/import-hymnal.js, else the project's data/.
export const cliDataDir = (env = process.env) => path.resolve(env.AINOS_DATA || path.join(ROOT, 'data'));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const quick = process.argv.includes('--quick');
  const dataDir = cliDataDir();
  console.log(`Generating Ainos catalog${quick ? ' (quick)' : ''} in ${dataDir} (its database, media, art and events are replaced)...\n`);
  generateCatalog({ dataDir, quick }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
