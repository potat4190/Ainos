// A song's credits as lines of text, for the attribution footer
// (hymn-attribution.js). No DOM here, so tests run it in Node.
//
// Input: the server's `attribution` (server/attribution.js), defaults already
// filled in. Each line shows only what is known: nothing is ever printed as
// "null" or "undefined", and a song with nothing to credit gives no lines.
import { t } from './i18n.js';
import { hasDevanagari } from './translit.js';

// The printed book's own word for its parts, in the hymn's language: a Nepali
// hymnal numbers भजन and कोरस separately. Other languages use the English
// words (attrCat_*); the interface itself stays English.
const BOOK_WORDS = { ne: { bhajan: 'भजन', korus: 'कोरस' } };

/** The language a name or reference is written in, for its lang attribute (null = the page's). */
const langOf = (text) => (hasDevanagari(text) ? 'ne' : null);

/** A piece of a line: { before, text, after, lang }. Only `text` takes `lang`; the words around it are the interface's. */
const part = (text, lang = langOf(text)) => ({ before: '', text, after: '', lang });
const MARK = String.fromCharCode(0);
/** A string with one name in it, e.g. "Words: {name}": the name keeps its own language. */
function named(key, field, value) {
  const [before, after = ''] = t(key, { [field]: MARK }).split(MARK);
  return { before, text: value, after, lang: langOf(value) };
}
/** The text of a part as one string (what a screen shows). */
export const partText = (p) => `${p.before}${p.text}${p.after}`;

/** An excerpt of the New International Version: Biblica asks for its notice wherever one is shown. */
export const isNivExcerpt = (a) => /\bbiblica\b/i.test(a?.copyright_holder ?? '') || /\bNIV\b/.test(a?.scripture_reference ?? '');

/** "भजन #1", "Chorus #12", or "#3" for a Scripture reading. */
function numberPart(a, language) {
  if (!a.hymn_number) return null;
  const own = a.category === 'scripture' ? null : BOOK_WORDS[language]?.[a.category];
  if (own) return part(t('attrNumber', { label: own, n: a.hymn_number }), language);
  const word = a.category && a.category !== 'scripture' && t(`attrCat_${a.category}`) !== `attrCat_${a.category}` ? t(`attrCat_${a.category}`) : null;
  return part(word ? t('attrNumber', { label: word, n: a.hymn_number }) : t('attrNumberOnly', { n: a.hymn_number }), langOf(a.hymn_number));
}

/** The line about who holds the words, or null. */
function rightsLine(a) {
  if (isNivExcerpt(a)) return { key: 'notice', parts: [part(t('attrNivNotice'), null)] };
  const status = a.copyright_status;
  if (status === 'public_domain') return { key: 'rights', parts: [part(t('attrPublicDomain'), null)] };
  if (a.copyright_holder) {
    return { key: 'rights', parts: [named('attrHolder', 'name', a.copyright_holder), status === 'licensed' ? part(t('attrLicensed'), null) : null].filter(Boolean) };
  }
  if (status === 'licensed') return { key: 'rights', parts: [part(t('attrLicensed'), null)] };
  if (status === 'committee_attributed') {
    return { key: 'rights', parts: [a.hymnal_source ? named('attrCommittee', 'source', a.hymnal_source) : part(t('attrCommitteeNoSource'), null)] };
  }
  return null;
}

/**
 * The footer's lines, in order: where it comes from, its Scripture, who wrote
 * and translated it, who holds it, and a note when it is held back.
 * → [{ key, parts: [{ before, text, after, lang }] }]; the parts of one line
 * are shown with " • " between them.
 * language: the song's, for the book's own word ("भजन").
 */
export function attributionLines(a, { language = null } = {}) {
  if (!a) return [];
  const lines = [];
  const scripture = a.category === 'scripture';
  const source = [a.hymnal_source ? part(a.hymnal_source) : null, numberPart(a, language), scripture && a.scripture_reference ? part(a.scripture_reference) : null].filter(Boolean);
  if (source.length) lines.push({ key: 'source', parts: source });
  if (a.scripture_reference && !scripture) lines.push({ key: 'scripture', parts: [named('attrScripture', 'ref', a.scripture_reference)] });
  const people = [a.lyricist ? named('attrWords', 'name', a.lyricist) : null, a.translator ? named('attrTranslation', 'name', a.translator) : null].filter(Boolean);
  if (people.length) lines.push({ key: 'people', parts: people });
  const rights = rightsLine(a);
  if (rights) lines.push(rights);
  if (a.copyright_status === 'restricted') lines.push({ key: 'held', parts: [part(t('attrRestricted'), null)] });
  // Only an admin in admin mode is ever sent one of these (server/hymnal-routes.js).
  if (a.copyright_status === 'pending_permission') lines.push({ key: 'held', parts: [part(t('attrPending'), null)] });
  return lines;
}
