// Slide backgrounds: plain colours and photographs, with how much the photograph is
// darkened behind the words. No DOM here: the stage, the pickers and the legal page use
// it in the browser, and the server checks a setlist's background against it.
//
// Every photograph is in the public domain (CC0 1.0) on Wikimedia Commons, credited on the
// copyright page anyway. Each is cropped to 1920×1080 in /img/backgrounds/<id>.jpg, with a
// 384×216 thumbnail beside it (<id>-thumb.jpg) for pickers and slide thumbnails.
// A background's name is a UI string: nameKey, in public/js/strings/present.js.

const commons = (file) => `https://commons.wikimedia.org/wiki/File:${file}`;
const key = (id) => `prBg_${id}`;

/**
 * Plain colours (black first: the default, and what blank slides always are). chroma: a
 * green screen, for streaming software to key out (the words over the camera picture).
 */
export const COLORS = Object.freeze(['black', 'midnight', 'royal', 'wine', 'forest', 'slate', 'chroma']
  .map((id) => Object.freeze({ id, type: 'color', nameKey: key(id) })));

/** Photographs: CC0 1.0 from Wikimedia Commons; author null where Commons names nobody. */
export const PHOTOS = Object.freeze([
  ['cross-clouds', 'Aaron Burden', 'A_silhouette_of_a_cross_at_sunrise_by_Aaron_Burden_(Unsplash).jpg'],
  ['cross-valley', 'Jacob Meyer', 'Cross_Through_The_Clouds_(Unsplash).jpg'],
  ['cross-dusk', 'Aaron Burden', 'Aaron_Burden_2017-04-05_(Unsplash).jpg'],
  ['steeple', 'Terry Van Hook', 'Beautiful_sky_at_LUMC.jpg'],
  ['stained-glass', 'Poliphilo', 'Stained_glass,_Long_Melford_01.jpg'],
  ['candle', 'ViajeroExtraviado', 'Candle-Vela.jpg'],
  ['annapurna', 'Ali Sabbagh', 'Snowy_Annapurna_Range_-_panorama.jpg'],
  ['mountains-dusk', 'Nitish Meena', 'Snowy_mountains_at_dusk_(Unsplash).jpg'],
  ['alpenglow', 'Christian Bruno', 'Red_cloud_over_snowy_mountains_(Unsplash).jpg'],
  ['golden-clouds', 'Chatennoir', 'Sunrise_clouds.jpg'],
  ['sunrise', 'Pixabay', 'Orange_clouds_at_dramatic_dawn.jpg'],
  ['twilight', null, 'Sky_Clouds_Atmosphere.jpg'], // Commons names no photographer
  ['light-rays', 'Smailtn', 'Sunrise_on_the_lake.jpg'],
  ['still-water', 'Extemporalist', 'Late_Winter_Sunrise_on_Lake_Okanagan.JPG'],
].map(([id, author, file]) => Object.freeze({
  id, type: 'photo', nameKey: key(id), author, license: 'CC0 1.0', source: commons(file),
  src: `/img/backgrounds/${id}.jpg`, thumb: `/img/backgrounds/${id}-thumb.jpg`,
})));

/** How much a photograph is darkened behind the words. */
export const DIMS = Object.freeze(['light', 'medium', 'strong']);

/** Where the words sit: the middle of the screen, or the lower third (e.g. over a camera picture in a live stream). */
export const POSITIONS = Object.freeze(['middle', 'lower']);

/** How large the words may grow (they always shrink to fit). */
export const SIZES = Object.freeze(['small', 'normal', 'large']);

export const DEFAULT_STYLE = Object.freeze({ bg: 'black', dim: 'medium' });

// pos and size are left out of a style at their defaults, so a style saved before they
// existed, and one that doesn't use them, is the same { bg, dim } it always was.
const DEFAULT_POS = 'middle';
const DEFAULT_SIZE = 'normal';
const STYLE_KEYS = new Set(['bg', 'dim', 'pos', 'size']);
const withLayout = (style, pos, size) => {
  if (pos !== DEFAULT_POS) style.pos = pos;
  if (size !== DEFAULT_SIZE) style.size = size;
  return style;
};

const BY_ID = new Map([...COLORS, ...PHOTOS].map((b) => [b.id, b]));

/** The background with this id, or null. */
export const background = (id) => (typeof id === 'string' && BY_ID.get(id)) || null;

/**
 * A slide style for the stage from anything (a saved setting, a message from another
 * window): known values only, anything else is the default's.
 */
export function cleanStyle(v) {
  const bg = background(v?.bg) ? v.bg : DEFAULT_STYLE.bg;
  const dim = DIMS.includes(v?.dim) ? v.dim : DEFAULT_STYLE.dim;
  const pos = POSITIONS.includes(v?.pos) ? v.pos : DEFAULT_POS;
  const size = SIZES.includes(v?.size) ? v.size : DEFAULT_SIZE;
  return withLayout({ bg, dim }, pos, size);
}

/** Strict, for the API: { bg, dim?, pos?, size? } with known values, or null. */
export function parseStyle(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (Object.keys(v).some((k) => !STYLE_KEYS.has(k))) return null;
  if (!background(v.bg)) return null;
  if (v.dim !== undefined && !DIMS.includes(v.dim)) return null;
  if (v.pos !== undefined && !POSITIONS.includes(v.pos)) return null;
  if (v.size !== undefined && !SIZES.includes(v.size)) return null;
  return withLayout({ bg: v.bg, dim: v.dim ?? DEFAULT_STYLE.dim }, v.pos ?? DEFAULT_POS, v.size ?? DEFAULT_SIZE);
}

/** Whether a style is the default (plain black, words in the middle), so nothing needs saving or showing. */
export const isDefaultStyle = (s) => s?.bg === DEFAULT_STYLE.bg && (s?.dim ?? DEFAULT_STYLE.dim) === DEFAULT_STYLE.dim
  && (s?.pos ?? DEFAULT_POS) === DEFAULT_POS && (s?.size ?? DEFAULT_SIZE) === DEFAULT_SIZE;
