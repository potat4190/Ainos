// <HymnAttribution />: a song's credits, shown under its words on the song
// page, the lyrics panel, the hymnbook and a church's song page. Small and
// quiet so it doesn't compete with the words, in the theme's own colours.
// The lines come from attribution.js; the data from the server's
// `attribution` (server/attribution.js).
import { h } from './ui.js';
import { t } from './i18n.js';
import { attributionLines } from './attribution.js';

/**
 * A hymnal's credit: its text, then its license, linked when it has a link
 * (a Creative Commons license asks for both wherever the words are shown).
 * credit: { text, license, url } from the server, or null.
 */
export function creditLine(credit, cls = 'hb-credit') {
  if (!credit?.text) return null;
  const license = !credit.license ? null : credit.url
    ? h('a', { href: credit.url, target: '_blank', rel: 'license noopener noreferrer', 'aria-label': t('hbLicenseLink', { license: credit.license }) }, credit.license)
    : credit.license;
  return h('p', { class: `${cls} dim small` }, h('span', { class: 'sr-only' }, `${t('hbCredit')}: `), credit.text, license ? [' · ', license] : null);
}

/** One piece of a line: the words around a name stay the page's language, the name its own. */
const piece = (p) => [p.before || null, p.lang ? h('span', { lang: p.lang }, p.text) : p.text, p.after || null];
/** " • " between pieces, read as a pause rather than "bullet". */
const sep = () => h('span', { class: 'attr-sep' }, h('span', { 'aria-hidden': 'true' }, ' • '), h('span', { class: 'sr-only' }, ', '));

/**
 * The credits block, or null when the song has nothing to credit.
 * a: the server's `attribution`; language: the song's (for "भजन #1").
 * compact: the narrower lyrics panel. legalHref: where "Copyright and
 * takedown" leads (the app's #/legal, or /legal.html outside it).
 */
export function hymnAttribution(a, { language = null, compact = false, legalHref = '#/legal' } = {}) {
  if (!a) return null;
  const lines = attributionLines(a, { language });
  const credit = creditLine(a.credit, 'attr-credit');
  if (!lines.length && !credit) return null;
  // lang: the interface's, also inside a block of Nepali words (the names in it carry their own).
  return h('div', { class: `attribution${compact ? ' attribution-compact' : ''}`, lang: 'en' },
    lines.map((l) => h('p', { class: `attr-line attr-${l.key}` }, l.parts.flatMap((p, i) => [i ? sep() : null, ...piece(p)]))),
    credit,
    h('p', { class: 'attr-line attr-legal' }, h('a', { href: legalHref }, t('attrReport'))));
}
