import crypto from 'node:crypto';
import { HttpError, parseCookies } from './http.js';
import { inList } from './store.js';

// Passwords are hashed with scrypt, a memory-hard adaptive function, at
// OWASP's recommended cost (N=2^15, r=8, p=3: 32 MiB and ~0.1 s a hash), with
// a random 16-byte salt each. The cost is stored in each hash
// ("scrypt$N=32768,r=8,p=3$salt$hash"), so it can rise later: verifyPassword
// reads it, and needsRehash() tells login to hash again at the current cost.
// Hashes from before ("scrypt$16384$salt$hash") were made with r=8, p=1.
const SCRYPT = Object.freeze({ N: 32768, r: 8, p: 3, keylen: 32 });
// What a stored hash may ask for: enough for today's cost and a raise, not a
// denial of service from one bad row.
const LIMITS = { maxN: 1 << 20, maxR: 32, maxP: 16, maxMemory: 256 * 1024 * 1024 };
const maxmemFor = ({ N, r }) => 128 * N * r * 2;
export const SESSION_COOKIE = 'ainos_session';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

// scrypt is CPU-heavy; the async version keeps the event loop free while hashing.
const scrypt = (password, salt, keylen, opts) =>
  new Promise((resolve, reject) => crypto.scrypt(password, salt, keylen, { ...opts, maxmem: maxmemFor(opts) }, (err, key) => (err ? reject(err) : resolve(key))));
const encode = (salt, hash) => `scrypt$N=${SCRYPT.N},r=${SCRYPT.r},p=${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;

/** A stored hash's parts, or null if it isn't one this code made. */
function parseHash(stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 4 || parts[0] !== 'scrypt') return null;
  let cost;
  if (/^\d+$/.test(parts[1])) cost = { N: Number(parts[1]), r: 8, p: 1 };
  else {
    const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1]);
    if (!m) return null;
    cost = { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) };
  }
  const powerOfTwo = cost.N > 1 && (cost.N & (cost.N - 1)) === 0;
  if (!powerOfTwo || cost.N > LIMITS.maxN || cost.r < 1 || cost.r > LIMITS.maxR || cost.p < 1 || cost.p > LIMITS.maxP) return null;
  if (128 * cost.N * cost.r > LIMITS.maxMemory) return null;
  const salt = Buffer.from(parts[2], 'base64');
  const hash = Buffer.from(parts[3], 'base64');
  if (salt.length < 16 || hash.length < 32) return null;
  return { ...cost, salt, hash };
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return encode(salt, await scrypt(password, salt, SCRYPT.keylen, SCRYPT));
}

/** Synchronous variant for the catalog generator. */
export function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16);
  return encode(salt, crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: maxmemFor(SCRYPT) }));
}

export async function verifyPassword(password, stored) {
  const h = parseHash(stored);
  if (!h || typeof password !== 'string') return false;
  const actual = await scrypt(password, h.salt, h.hash.length, { N: h.N, r: h.r, p: h.p });
  return crypto.timingSafeEqual(h.hash, actual);
}

/** Whether a stored hash was made at a lower cost than today's (login then stores a new one). */
export function needsRehash(stored) {
  const h = parseHash(stored);
  return !h || h.N !== SCRYPT.N || h.r !== SCRYPT.r || h.p !== SCRYPT.p;
}

// Checked against when a username is unknown, so a login takes as long either way.
let dummyHash = null;
/** Spend a password check's time without a real hash (unknown usernames). */
export async function verifyNothing(password) {
  dummyHash ??= await hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword(typeof password === 'string' ? password : '', dummyHash);
  return false;
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function validateCredentials(username, password) {
  if (typeof username !== 'string' || !/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    throw new HttpError(400, 'Username must be 3-32 characters: letters, numbers, _ . -', 'bad_username');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new HttpError(400, 'Password must be at least 8 characters', 'bad_password');
  }
}

export async function createSession(store, userId, { ttlMs = SESSION_TTL_MS } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await store.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [sha256(token), userId, now, now + ttlMs]);
  return token;
}

/** Admin mode (server/admin.js) for this one session: when the password was entered again, or null to end it. */
export async function setSessionAdminVerified(store, token, at) {
  await store.run('UPDATE sessions SET admin_verified_at = ? WHERE token_hash = ?', [at, sha256(token)]);
}

/** The church demo's "Viewing as" role for this one session (null = its real role). */
export async function setSessionDemoRole(store, token, role) {
  await store.run('UPDATE sessions SET demo_role = ? WHERE token_hash = ?', [role, sha256(token)]);
}

export async function destroySession(store, token) {
  if (token) await store.run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
}

/** Which of these session tokens are still good. */
export async function liveSessions(store, tokens) {
  const byHash = new Map(tokens.map((token) => [sha256(token), token]));
  const hashes = [...byHash.keys()];
  const live = new Set();
  for (let i = 0; i < hashes.length; i += 500) {
    const some = hashes.slice(i, i + 500);
    for (const r of await store.all(`SELECT token_hash FROM sessions WHERE expires_at > ? AND token_hash IN (${inList(some)})`, [Date.now(), ...some])) live.add(byHash.get(r.token_hash));
  }
  return live;
}

/** Delete expired sessions (otherwise they are only removed when their token is used again). */
export function purgeExpiredSessions(store) {
  return store.run('DELETE FROM sessions WHERE expires_at < ?', [Date.now()]);
}

export function sessionCookie(token, { secure = false, maxAgeMs = SESSION_TTL_MS } = {}) {
  const parts = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.round(maxAgeMs / 1000)}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export const clearCookie = ({ secure = false } = {}) => `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;

export async function userFromRequest(store, req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  if (typeof token !== 'string' || token.length > 100) return null;
  const row = await store.get(`SELECT u.id, u.username, u.display_name, u.language, s.expires_at, s.demo_role, s.admin_verified_at
              FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, [sha256(token)]);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await destroySession(store, token);
    return null;
  }
  // demoRole only ever matters for the church demo in the demo church (orgs.js requireRole).
  // adminVerifiedAt only for a catalog admin, in admin mode (admin.js adminModeUntil).
  return {
    id: row.id, username: row.username, display_name: row.display_name, language: row.language || 'en', token,
    demoRole: row.demo_role ?? null, adminVerifiedAt: row.admin_verified_at == null ? null : Number(row.admin_verified_at),
  };
}

/**
 * Fixed-window rate limiter (per key), e.g. login attempts per IP. Counts live
 * in the database, so serverless instances share one limit instead of each
 * allowing `limit` on its own. Resolves to false once the key is over it.
 */
export function rateLimiter(store, { name, limit, windowMs }) {
  checkLimit('rateLimiter', limit, windowMs, 3600 * 1000); // its rows are purged after an hour
  if (typeof name !== 'string' || !name || name.includes('/')) throw new Error('rateLimiter: name required, without "/"');
  return async (key) => (await hit(store, `${name}:${key}`, windowMs)).hits <= limit;
}

// A typo or a missing setting must fail loudly, not silently allow everything.
function checkLimit(fn, limit, windowMs, maxWindowMs) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`${fn}: limit must be a positive integer, got ${limit}`);
  if (!Number.isInteger(windowMs) || windowMs < 1000 || windowMs % 1000) throw new Error(`${fn}: window must be a whole number of seconds, at least 1, got ${windowMs} ms`);
  if (windowMs > maxWindowMs) throw new Error(`${fn}: windows longer than ${maxWindowMs / 1000} s would be purged early`);
}

/** Count one hit on a key's current window (starting a new window if the last one is over). */
async function hit(store, key, windowMs, now = Date.now()) {
  const row = await store.get(`INSERT INTO rate_limits (key, window_start, hits) VALUES (?, ?, 1)
    ON CONFLICT (key) DO UPDATE SET
      hits = CASE WHEN rate_limits.window_start >= ? THEN rate_limits.hits + 1 ELSE 1 END,
      window_start = CASE WHEN rate_limits.window_start >= ? THEN rate_limits.window_start ELSE excluded.window_start END
    RETURNING hits, window_start`, [key, now, now - windowMs, now - windowMs]);
  return { hits: row.hits, windowStart: Number(row.window_start) };
}

// The longest window rateLimit() allows, and how long its rows are kept (an hour more).
const MAX_WINDOW_SEC = 86_400;
const KEEP_MS = (MAX_WINDOW_SEC + 3600) * 1000;

/**
 * Rate limit for routes: counts a hit on `key` and throws 429 with a
 * Retry-After header once it is over `limit` in the current window. Keys name
 * who and what, e.g. `user:${user.id}:scripture` or `ip:${ip}:invite`; the
 * window length is part of the stored key, so one key can carry a per-minute
 * and a per-day limit.
 */
export async function rateLimit(store, key, { limit, windowSec, message = 'Too many requests, try again later', now = Date.now() }) {
  if (!Number.isInteger(windowSec)) throw new Error(`rateLimit: windowSec must be a positive integer, got ${windowSec}`);
  checkLimit('rateLimit', limit, windowSec * 1000, MAX_WINDOW_SEC * 1000);
  if (typeof key !== 'string' || !key) throw new Error('rateLimit: key required');
  const windowMs = windowSec * 1000;
  const { hits, windowStart } = await hit(store, `${key}/${windowSec}s`, windowMs, now);
  if (hits > limit) {
    const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
    throw new HttpError(429, message, 'rate_limited', { 'Retry-After': String(retryAfter) });
  }
}

/**
 * Whether rateLimit(store, key, { limit, windowSec }) would let one more hit
 * through, without counting it. For callers that must check several limits
 * before spending any of them.
 */
export async function rateLimitAllows(store, key, { limit, windowSec, now = Date.now() }) {
  if (!Number.isInteger(windowSec)) throw new Error(`rateLimitAllows: windowSec must be a positive integer, got ${windowSec}`);
  checkLimit('rateLimitAllows', limit, windowSec * 1000, MAX_WINDOW_SEC * 1000);
  const row = await store.get('SELECT hits, window_start FROM rate_limits WHERE key = ?', [`${key}/${windowSec}s`]);
  return !row || Number(row.window_start) < now - windowSec * 1000 || Number(row.hits) < limit;
}

/**
 * Delete rate-limit windows that ended long ago. rateLimit() keys end in
 * "/<seconds>s" and may run up to a day; the older per-minute limiters'
 * keys have no "/", so theirs go after an hour, as before.
 */
export async function purgeRateLimits(store, now = Date.now()) {
  await store.run("DELETE FROM rate_limits WHERE window_start < ? AND key NOT LIKE '%/%s'", [now - 3600 * 1000]);
  await store.run('DELETE FROM rate_limits WHERE window_start < ?', [now - KEEP_MS]);
}

/** HMAC-signed, expiring media URLs (like a CDN's signed URLs). */
export function signMediaPath(secret, pathname, ttlSec = 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = crypto.createHmac('sha256', secret).update(`${pathname}:${exp}`).digest('base64url');
  return `${pathname}?exp=${exp}&sig=${sig}`;
}

/**
 * secrets: the current secret, or [current, previous] while a rotation is in
 * progress, so URLs signed just before the switch keep working until they
 * expire (see "Rotating secrets" in README.md). New URLs are always signed
 * with the current one.
 */
export function verifyMediaSignature(secrets, pathname, exp, sig) {
  if (!exp || !sig || !/^\d+$/.test(exp)) return false;
  if (Number(exp) < Date.now() / 1000) return false;
  let given;
  try { given = Buffer.from(sig, 'base64url'); } catch { return false; }
  return [secrets].flat().filter(Boolean).some((secret) => {
    const expected = crypto.createHmac('sha256', secret).update(`${pathname}:${exp}`).digest();
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}
