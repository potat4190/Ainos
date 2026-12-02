// YouTube's official IFrame Player API (https://www.youtube.com/iframe_api),
// loaded once on first use. The player is the standard www.youtube.com embed,
// always visible (spec 3.4): nothing here hides it, shrinks it or takes its
// audio. When YouTube can't play a video here, the caller offers a link to
// the watch page instead; nothing works around YouTube's own checks.

let apiPromise = null;

/** Resolves with window.YT once the IFrame Player API is ready. */
export function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!apiPromise) {
    apiPromise = new Promise((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { previous?.(); resolve(window.YT); };
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.addEventListener('error', () => { apiPromise = null; script.remove(); reject(new Error('The YouTube player API could not be loaded')); });
      document.head.append(script);
    });
  }
  return apiPromise;
}

/** The official watch page for a video. */
export const watchUrl = (id) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;

/** Human-readable reasons for the IFrame API's onError codes (for the console). */
export const ERROR_CODES = {
  2: 'invalid parameter',
  5: 'HTML5 player error',
  100: 'video not found or private',
  101: 'embedding not allowed by the owner',
  150: 'embedding not allowed by the owner',
  153: 'missing referrer / client identity',
};

/**
 * Errors about the video itself rather than this page or the network: gone or
 * private (100), or its owner doesn't let it play on this site (101, 150).
 * Another video of the same song may well play.
 */
export const REFUSED_CODES = new Set([100, 101, 150]);

// Videos YouTube refused here, remembered in this browser for a while (owners
// change their settings), so they are listed last and skipped when another
// video of the song is picked. { videoId: when }, newest REFUSED_MAX kept.
const REFUSED_KEY = 'ainos.yt.refused';
const REFUSED_MS = 30 * 24 * 3600 * 1000;
const REFUSED_MAX = 200;

function refusedNow(now = Date.now()) {
  let all;
  try { all = JSON.parse(globalThis.localStorage?.getItem(REFUSED_KEY) || '{}'); } catch { return new Map(); }
  if (!all || typeof all !== 'object') return new Map();
  return new Map(Object.entries(all).filter(([, at]) => Number.isFinite(at) && at <= now && now - at < REFUSED_MS));
}

function saveRefused(map) {
  const kept = [...map].sort((a, b) => b[1] - a[1]).slice(0, REFUSED_MAX);
  try { globalThis.localStorage?.setItem(REFUSED_KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* storage full or blocked */ }
}

/** Whether YouTube refused this video in this browser lately. */
export const isRefused = (videoId, now) => refusedNow(now).has(videoId);

/** Remember that YouTube refused this video here. */
export function noteRefused(videoId, now = Date.now()) {
  const map = refusedNow(now);
  map.set(videoId, now);
  saveRefused(map);
}

/** It played after all (its owner changed their mind): forget it. */
export function forgetRefused(videoId) {
  const map = refusedNow();
  if (map.delete(videoId)) saveRefused(map);
}

/** A song's sources in the server's order, with the videos refused here moved to the end. */
export function playableFirst(sources, now) {
  const refused = refusedNow(now);
  const bad = (s) => s.source === 'youtube' && refused.has(s.youtube?.videoId);
  return [...sources.filter((s) => !bad(s)), ...sources.filter(bad)];
}

/** The video to try when one wouldn't play: the song's first other video not refused here and not tried yet, or null. */
export function nextVideo(sources, tried, now) {
  const refused = refusedNow(now);
  return sources.find((s) => s.source === 'youtube' && s.youtube?.videoId && !tried.has(s.youtube.videoId) && !refused.has(s.youtube.videoId)) || null;
}

// YT.PlayerState values, so callers need not wait for the API to know them.
export const STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

/**
 * Mount a player in `host` (an element the API replaces with its iframe).
 * onProblem(reason, code) is called once: on an onError event (code is its
 * number; null otherwise), or when the video
 * hasn't reached PLAYING within `timeoutMs` while it is meant to play (a
 * paused player is waiting, not failing). onReady() is called once the player
 * can take commands; onState(state) reports every YT.PlayerState change.
 * Returns a controller right away; commands made before onReady are applied then.
 */
export function mountYouTube(host, { videoId, title, timeoutMs = 8000, volume = 1, muted = false, onProblem, onReady, onState } = {}) {
  let player = null;
  let ready = false;
  let wanted = 'play';
  let done = false;
  let reported = false;
  let started = false; // reached PLAYING at least once
  let pendingSeek = null;
  let level = { volume, muted };
  const report = (reason, code = null) => { if (!reported && !done) { reported = true; onProblem?.(reason, code); } };
  // The "not playing" clock runs only while the video is meant to play and hasn't yet.
  let timer = null;
  const disarm = () => { clearTimeout(timer); timer = null; };
  const arm = () => {
    if (started || reported || done || timer) return;
    timer = setTimeout(() => { timer = null; report(`not playing after ${Math.round(timeoutMs / 1000)} s`); }, timeoutMs);
  };
  arm();
  const applyLevel = () => {
    player.setVolume(Math.round(Math.max(0, Math.min(1, level.volume)) * 100));
    if (level.muted) player.mute(); else player.unMute();
  };

  loadYouTubeApi().then((YT) => {
    if (done) return;
    player = new YT.Player(host, {
      host: 'https://www.youtube.com',
      videoId,
      width: '100%',
      height: '100%',
      playerVars: { autoplay: 1, playsinline: 1, rel: 0, origin: location.origin },
      events: {
        onReady: (e) => {
          if (done) return;
          ready = true;
          const frame = e.target.getIframe();
          if (title) frame.title = title;
          frame.classList.add('yt-frame');
          applyLevel();
          if (pendingSeek !== null) { e.target.seekTo(pendingSeek / 1000, true); pendingSeek = null; }
          if (wanted === 'play') e.target.playVideo(); else e.target.pauseVideo();
          onReady?.();
        },
        onStateChange: (e) => {
          if (done) return;
          if (e.data === STATE.PLAYING) { started = true; disarm(); }
          onState?.(e.data);
        },
        onError: (e) => {
          disarm();
          report(`error ${e.data}${ERROR_CODES[e.data] ? ` (${ERROR_CODES[e.data]})` : ''}`, e.data);
        },
      },
    });
  }).catch((err) => { disarm(); report(err.message); });

  const call = (fn) => { if (ready && !done) { try { fn(player); } catch { /* player gone */ } } };
  return {
    play() { wanted = 'play'; arm(); call((p) => p.playVideo()); },
    pause() { wanted = 'pause'; disarm(); call((p) => p.pauseVideo()); },
    seekTo(ms) { if (ready) call((p) => p.seekTo(Math.max(0, ms) / 1000, true)); else pendingSeek = ms; },
    setLevel(next) { level = { ...level, ...next }; call(applyLevel); },
    currentMs() { let ms = 0; call((p) => { ms = (p.getCurrentTime() || 0) * 1000; }); return ms; },
    durationMs() { let ms = 0; call((p) => { ms = (p.getDuration() || 0) * 1000; }); return ms; },
    get ready() { return ready; },
    destroy() { done = true; disarm(); try { player?.destroy(); } catch { /* already gone */ } },
  };
}
