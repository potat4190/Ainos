# Ainos — Christian Worship & Praise Music Streaming

A Christian faith-based music streaming app dedicated to Christian worship, praise, and devotional songs. Named after the Greek word *αἶνος* (*ainos*, meaning praise to God), it is built with full streaming architecture under the hood: chunked streaming with signed URLs, next-track prefetching, loudness normalization, a client-side cache, an event pipeline with the 30-second stream rule, language-aware collaborative-filtering recommendations (Discover Weekly, Daily Mixes, Praise Radio), and Connect-style control of one device from another.

## Key Features

- **Christian Worship & Devotional Focus**: Every artist, album, and track in the catalog is curated around Christian worship, sanctuary devotion, and praise.
- **English and Nepali songs**: Pick your song language (**English** or **नेपाली Nepali**) from the top bar or Settings. It changes Home recommendations, Discover Weekly, Daily Worship Mixes, Popular Worship Songs, Praise Radio and which lyrics show first; songs with both get a lyrics switch. The interface itself stays in English.
- **Search that knows songs**: by title or artist, a line of the words, a passage ("psalm 23", "भजनसंग्रह २३"), a theme ("grace") or a hymn number. A song Ainos doesn't have is looked up on YouTube and kept (needs `YOUTUBE_API_KEY`).
- **YouTube songs in your library**: the heart and the … menu beside a YouTube song put it in Liked Songs or a playlist, among Ainos's own tracks. It plays there in the visible YouTube player; it can't be downloaded. When YouTube won't play a video on this site, another video of the same song plays in its place, and the one refused is listed last for a while.
- **Hymnbook**: numbered hymnals whose owner gave permission, in Devanagari, Roman letters or both (none ship with Ainos; see *Adding a hymnal*).
- **Churches**: a church keeps its own songs, words and arrangements, builds setlists of songs, hymns, Scripture and announcements, presents them (on this screen, or a second window with a presenter view) following the music or by hand, and times lyrics by tapping. Slides can have a background: a plain colour or one of 14 public-domain photographs (crosses, a steeple, stained glass, a candle, the Annapurna range, skies and still water), darkened as much as needed, with the words in the middle or on the lower third (over a green screen for a live stream's software to key out) and a text size, saved with the setlist and changeable live from the presenter view; **B** blacks the screen out and back. During a presentation, *Add song* (**S**) picks any of the church's songs or a hymn by its number and shows it next. Words that aren't in any song yet go straight onto the screen: *Present lyrics* on the setlist page, or *Add lyrics* (**L**) during a presentation puts them right after the current song or at the end, and those who edit the setlist can keep them as one of the church's songs. A countdown ("Service begins in 4:59", **C** or the presenter's *Countdown*) shows over the background before the service, and **?** lists every key. The order of service can be copied as text (for the band's chat) or printed: titles, writers and arrangements, never the words. Members join by invite link as admins, leaders, operators or members, and admins can read who changed what.
- **Unified All-Access Worship Plan**: No Free vs. Premium tier restrictions — every worshipper gets the single All-Access plan with **High (353 kbps lossless-grade PCM)** streaming quality, **unlimited skips**, **offline sanctuary downloads**, and **multi-device Connect** unlocked out of the box.

**How the streaming architecture works, with evidence:** [`docs/HOW-SPOTIFY-WORKS.md`](docs/HOW-SPOTIFY-WORKS.md). You can also read it inside the app under *Under the hood → Read the full evidence report*.

## Run it

Requires **Node.js 24** (it uses the built-in `node:sqlite`; `package.json` pins `engines` to `24.x` so Vercel builds on 24 too, and the version is raised on purpose, not by Vercel’s default). Running the app locally needs no `npm install`: the two packages in `dependencies` (`pg`, `@vercel/functions`) are only used by the hosted deployment. `npm install` also brings the one dev dependency, [PGlite](https://pglite.dev) (Postgres compiled to WebAssembly), which `npm test` uses to check `server/schema.pg.sql` and the deploy-time catalog sync against real Postgres; without it those tests are skipped.

```bash
npm start          # first run generates the catalog (~15 s), then serves http://127.0.0.1:4321
```

Click **Try the demo**, or sign up for a new account.

### Try the demo

The button signs you in to one shared account, `demo`, through `POST /api/auth/demo` (the password never reaches the browser). Each demo sign-in first resets that account to a fixed snapshot (`server/demo.js`): two playlists, six liked songs, three followed artists and about three weeks of listening, so Home, Made For You and Your Stats have something to show. Demo sign-ins are rate-limited per visitor and overall.

Because the account is shared, visitors can see each other's changes until the next reset, and a new visitor's reset changes what an earlier visitor sees mid-session. Nothing a visitor does reaches other accounts: demo playlists always stay private, so they never appear in search. The app shows a banner in the demo explaining this, with a link to sign up. (The account can still be reached with `demo` / `ainos-demo`, which does not reset it; the tests use that.)

| Command | What it does |
|---|---|
| `npm start` | Start the server (`PORT`, `HOST` env vars; default `127.0.0.1:4321`; `AINOS_DATA` for another data folder; `TRUST_PROXY=1` behind an HTTPS proxy or tunnel) |
| `npm run dev` | Same, restarting on file changes |
| `npm run setup` | Regenerate the catalog from scratch (wipes `data/`'s database, media, art and events; with `AINOS_DATA` set, that folder's instead) |
| `npm test` | Automated test suite: streaming, auth, events, playlists, search, multi-language recommendations, Connect, loudness meter, security, and the Postgres schema and catalog sync (after `npm install`) |

To use Connect from your phone, start with `HOST=0.0.0.0 npm start` (PowerShell: `$env:HOST="0.0.0.0"; npm start`), open the printed network address, and log in with the same account.

## Deploy (Vercel + Supabase)

Locally everything lives in SQLite under `data/`. In production the same code runs on Vercel with its data in Supabase Postgres:

- **Database:** `server/store.js` gives the app one async query interface. Without `DATABASE_URL` it uses SQLite; with it, Postgres. The Postgres schema is in `server/schema.pg.sql` (row-level security is on with no policies, so Supabase's public Data API can read nothing; the app connects as its own role). The connection uses TLS and checks the server's certificate.
- **API:** `api/index.js` is a Vercel Function that serves every `/api/*` route.
- **Audio and art:** the catalog generator is deterministic, so `scripts/vercel-build.js` regenerates the same WAV and SVG files on every build and Vercel serves them as static files. `middleware.js` checks the HMAC signature on every `/media/` request, as the local server does.
- **Schema and migrations:** `server/schema.pg.sql` creates missing tables and migrates existing ones, so every statement in it must be safe to re-run. The app's database role (`ainos_app`) can only read and write rows, so the file is applied by the tables' owner: paste it into the Supabase SQL editor, or set `DATABASE_MIGRATION_URL` and the build applies it. **Every deploy** then checks, as the app's role, that every table and column in the file exists, and stops with a list of what is missing if not. On the first deploy it seeds the empty database from the generated catalog (`scripts/seed-postgres.js`). Later builds sync the catalog instead: every track already in the database must still be generated (its audio file is named by its id, so the build stops otherwise); new catalog rows, such as appended hymns, are added, and display fields (names, descriptions, lyrics) refreshed. Measured loudness and audio features stay as first seeded (hymns excepted: their audio is rendered from `scripts/hymns.js`, so their measurements follow it), the lyrics, arrangements and themes of its own songs follow the generator (rows it no longer writes are removed; aliases are kept), editorial playlists gain tracks it adds to them, and user data, church rows and user playlists are never changed. Removing an existing track is a manual data migration. A preview build of a branch older than the preview database's catalog skips the sync with a warning; a production build refuses.

Environment variables on Vercel:

| Variable | Value |
|---|---|
| `DATABASE_URL` | Supabase **Transaction pooler** connection string (port 6543) |
| `DATABASE_CA_CERT` | The CA certificate that signs your database's TLS certificate, as PEM text. Supabase uses its own CA: download it from *Project Settings → Database → SSL configuration* and paste the file's contents. Not needed for a database whose certificate is signed by a public CA. |
| `AINOS_SECRET` | A long random string; signs media URLs |
| `DATABASE_MIGRATION_URL` | Optional, build only: a connection as the tables' owner. When set, the build applies `schema.pg.sql` before checking it. |
| `AINOS_SECRET_PREVIOUS` | Only while rotating `AINOS_SECRET`: the old value, still accepted for media URLs (see *Rotating secrets*). |
| `YOUVERSION_APP_KEY` | Optional. YouVersion Platform App Key for Scripture text in the listener's Bible version. Without it, Scripture falls back to public-domain text (English: World English Bible; other languages: the reference alone). |
| `ADMIN_USER_IDS` | Optional. Comma-separated user ids of catalog admins, who get *Catalog tools* on song and hymn pages and in Settings: add or take out a YouTube video, add a song by its video, edit a song's Scripture. In *Admin mode* (Settings or the Hymnbook; their password again, for an hour on that device) they also read hymns awaiting permission and change a hymn's rights status. Admin mode needs a password of 15 characters or more. Find yours at `/api/me` (`id`) while signed in; Preview and Production have different ids. Demo accounts are never admins. |
| `YOUTUBE_API_KEY` | Used from Phase 3, optional. YouTube Data API v3 key, restricted in Google Cloud to that API only. Without it, search shows only the local index. |
| `CRON_SECRET` | Used from Phase 3. A long random string; Vercel sends it to cron routes, which refuse requests without it. |
| `YOUTUBE_DAILY_SEARCH_CAP` | Used from Phase 3, optional. Live YouTube searches allowed per day (default 80; YouTube's default quota is 100). |
| `UPLOAD_BUCKET` | Used from Phase 7 (not started). Private Supabase Storage bucket for verified uploads. |
| `EXCLUDE_RESTRICTED_LYRICS` | Optional; on unless set to `0` or `false`. Hides songs whose `copyright_status` is `restricted` (rights not cleared yet) from search, song pages, the hymnbook and slides. |

Keys stay on the server: none is read from `public/`, put in HTML, logged or returned by the API.

### Adding a hymnal (the hymnbook)

The app ships with no hymnal. Once a hymnal's publisher has given permission, load it from a JSON file (format at the top of `server/hymnal-import.js`; `test/fixtures/hymnal-sample.json` is a made-up example):

```
node scripts/import-hymnal.js nepali-hymnal.json --check   # read and check only
node scripts/import-hymnal.js nepali-hymnal.json           # write to data/ainos.db (or AINOS_DATA)
node scripts/import-hymnal.js nepali-hymnal.json --org <churchId>   # one church's own hymnal
node scripts/import-hymnal.js --remove <hymnalId>          # take it down, with its songs
node scripts/import-hymnal.js --publish <hymnalId> --permission "<who, when, terms>" --credit "<line>"   # make it public
node scripts/import-hymnal.js --unpublish <hymnalId>       # hide it again (its permission note is cleared)
node scripts/link-hymns.js <hymnalId> links.txt --check    # "12, https://youtu.be/…" lines: look the videos up, write nothing
node scripts/link-hymns.js <hymnalId> links.txt            # give the hymns their Listen button (needs YOUTUBE_API_KEY)
```

With `DATABASE_URL` set these scripts use that Postgres database: they name it first, and write to it only with `--yes`.

The file's `permission` note (who granted it, when, any terms) is required; the hymnal is shown only while it is set. So is its `credit`, the attribution shown on the hymnbook and on every hymn's title slide (e.g. the publisher and "text unchanged"); `license` (e.g. `CC BY-NC-ND 4.0`) and an `https://` `license_url` are optional and show beside it. Each hymn may carry its credits, shown in the footer under its words: `hymn_number` (as printed), `category` (`bhajan`, `korus` or `scripture`), `lyricist`, `translator`, `copyright_status` (`public_domain`, `committee_attributed`, `licensed`, `restricted` or `pending_permission`), `copyright_holder` and `scripture_reference`; `hymnal_source` and `category` may also be set once for the whole file. Left out, the source is *Nepali Christiya Bhajan*, the category `bhajan`, the number the hymn's own, the lyricist its `author`, and the status `committee_attributed`. A `restricted` hymn is imported but stays hidden while `EXCLUDE_RESTRICTED_LYRICS` is on. A `pending_permission` hymn is seen only by a catalog admin in admin mode, in the Hymnbook (never in search, song pages, churches or slides), marked *Pending Permission (Admin Only)*; there an admin sets its status once permission is given. A file whose every hymn is `pending_permission` (a file-level `copyright_status` sets the default) may leave out `permission`: the hymnal then stays hidden from listeners until an admin makes it public. **Making a hymnbook public** (once its rights holders agree): in the app, a catalog admin in admin mode opens the book in the Hymnbook and chooses *Make public…*, entering the permission note (who gave it, when, terms; kept as the record, never shown), the credit line shown with every hymn, and the status its held hymns take (default `committee_attributed`), and confirms; *Hide from listeners…* clears the note again (e.g. on a takedown request). Both are audited (`hymnal.publish`, `hymnal.unpublish`). From the command line, `--publish` / `--unpublish` do the same, and `--permission`, `--credit` and `--status` given with a file publish it as it is imported. `--keep-status` re-imports the words but keeps each hymn's status as admins set it, and, for a file without a note, the note and credit an admin gave. Rights holders reach the owner from the Copyright and takedown page (`/legal.html`, and *Copyright and takedown* in the app's menu).

*Nepali Christiya Bhajan* is typed in a Preeti-layout font; `scripts/hymnal-from-text.js` turns its PDF's text (`pdftotext -raw -enc UTF-8 book.pdf book.txt`) into four hymnal files (bhajans, choruses, children's choruses, and the Scripture at the front), every hymn `pending_permission` and no permission note. Write them to `private/` (git-ignored, like `docs/*.pdf`): the book's words never go in the repository.

With `DATABASE_URL` set the script writes to that Postgres database instead. Importing the same file again updates the hymnal in place (hymn numbers keep their song ids). A hymn's recording for "Listen to this hymn" is a YouTube source on its song: a catalog admin adds one with *Add a YouTube video* on the hymn's page (`POST /api/admin/youtube/import` with `{ "url": "<YouTube link>", "song_id": "<the hymn's song id>" }`).

### Rotating secrets

Rotate a secret when it may have leaked, and otherwise about once a year. Change it in the Vercel project settings and redeploy; secrets never go in the repo.

- **`AINOS_SECRET`** (signs media URLs, which live for up to an hour). Set `AINOS_SECRET_PREVIOUS` to the current value and `AINOS_SECRET` to a new long random string, then redeploy. The app and `middleware.js` accept both for now, so audio already queued in open tabs keeps playing. After at least an hour, delete `AINOS_SECRET_PREVIOUS` and redeploy. If the old secret leaked, skip the overlap: anyone holding it could keep signing URLs while it is accepted, so set only the new `AINOS_SECRET` (open tabs may need a reload to play).
- **`CRON_SECRET`** (Vercel sends it to cron routes, from Phase 3). Vercel reads the new value from project settings, so set it and redeploy; nothing else holds the old one.
- **API keys** (`YOUVERSION_APP_KEY` from Phase 2, `YOUTUBE_API_KEY` from Phase 3). Create a new key in the provider's console (for YouTube, restricted to the YouTube Data API), set it and redeploy, then delete the old key in the console. Without a key the app falls back (public-domain Scripture text, local-only search) rather than failing.

`node scripts/smoke.js https://<your-deployment>` runs an end-to-end check (login, every API route, signed audio, a temporary playlist) against any running copy. It signs in with *Try the demo*, so it resets the demo account.

Running `npm start` with `DATABASE_URL` set uses that database instead of SQLite (it prints which host), while audio and art still come from `data/`.

**Connect on serverless:** devices are tracked in each server instance's memory, so on Vercel two devices only see each other when their requests reach the same instance. It works fully when running locally.

## What to try

1. **Switch song language** with the selector in the top bar (**English** or **नेपाली (Nepali)**). The Home screen recommends worship songs in that language.
2. **Play anything** and open the *Now playing* panel (right). It shows the quality (up to High 353 kbps), the track's measured loudness and the gain applied, the start latency, and a countdown to when the play counts as a stream.
3. **Let a track run into its last 30 seconds.** The next track preloads on a second audio deck. Under the hood shows the prefetched start latency (a few ms) next to the cold start (tens of ms).
   With **Settings → Crossfade** on (2–12 s), the next song starts early on that second deck and the two fade across on an equal-power curve; pausing, seeking or skipping cuts the fade.
4. **Open a second tab** (or a phone) and click the devices icon. The second tab shows what the first is playing and can control it. Pick "This browser" to move playback over at the same position.
5. **Download an album**, stop the server, and keep playing it in the already-open page. The service worker serves it from cache.
6. **Under the hood** shows live internals: deck states, latency, stutters, the cache, the event pipeline, recommender stats with a *Retrain now* button, and a streaming architecture mapping table that links to the evidence.

## How it's built

```
server/
  index.js       entry point (generates the catalog on first run)
  app.js         HTTP API + static/media serving, security headers, routing
  store.js       async query interface over SQLite (local) or Postgres (DATABASE_URL)
  schema.pg.sql  Postgres schema for Supabase
  http.js        tiny router, JSON helpers, HTTP Range file serving
  db.js          SQLite schema (node:sqlite) + in-place migrations
  auth.js        scrypt passwords, sessions, rate limiting, HMAC-signed media URLs
  catalog.js     read models (tracks, YouTube songs, albums, artists, playlists, language filtering, prefix search)
  events.js      event ingestion → database + hourly NDJSON buckets (local only); 30-second rule
  recommend.js   implicit ALS + co-listening + audio features + language filtering; Discover Weekly, Daily Mix, Radio
  connect.js     multi-device hub over Server-Sent Events (state, commands, transfer)
  loudness.js    ITU-R BS.1770-4 integrated loudness + normalization gain
scripts/
  generate.js    builds the Christian worship catalog across 6 languages, synthesizes audio, measures loudness, seeds users
  synth.js       procedural music synthesizer (8 styles), hymn melody renderer, WAV encoder
  hymns.js       public-domain hymns: sourced melodies (note data) and lyrics
  art.js         generated SVG cover art
  seed-postgres.js  applies the Postgres schema, then seeds an empty database or syncs the generated catalog into it
  vercel-build.js   Vercel build: generate catalog, seed/sync Postgres, assemble dist/
  smoke.js       end-to-end check against a running deployment
api/index.js     Vercel Function for /api/*
middleware.js    Vercel middleware: signature check for /media/
public/
  index.html, css/app.css
  js/i18n.js     UI strings (English) and the song language (en, ne)
  js/player.js   playback engine: two decks, prefetch, normalization, queue, events
  js/connect.js  device identity + push channel
  js/views.js    pages; js/app.js shell, router, panels; js/ui.js DOM helpers
  sw.js          service worker: app shell, LRU audio cache, offline downloads
docs/HOW-SPOTIFY-WORKS.md   the evidence report
test/            node:test suites
```

**About the music.** The catalog has 33 original worship & devotional tracks across 8 artists, plus 8 public-domain hymns (Amazing Grace, Be Thou My Vision, It Is Well with My Soul and others) whose original tunes are synthesized from note data in `scripts/hymns.js`, each with its sources and lyrics. The original tracks are in English and Nepali, synthesized from code at setup time. That keeps the app free of copyrighted audio and external dependencies. Masters are mixed at deliberately different loudness levels (−9 to −19 LUFS), so normalization has something to fix. To use your own audio, add rows to `tracks`/`track_files` pointing at 16-bit PCM WAV files at `data/media/high/<track id>.wav` and `data/media/low/<track id>.wav`.

**Scale caveats.** In-process recommendations and SSE fan-out are right for one machine. At global scale each piece becomes a service: a CDN for media, Pub/Sub plus Dataflow for events, Voyager/Annoy indexes for nearest-neighbour search, and a stateful connect-state service. The evidence report covers where Ainos deliberately differs.
