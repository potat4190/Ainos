// Nepali in Devanagari → Roman (English letters), the way Nepali hymn words are
// commonly written for singers who don't read Devanagari: "येशू मेरो प्रभु" →
// "Yeshu mero prabhu". Pure, shared by the server (slides) and the browser
// (hymnbook). It is a reading aid, not a scholarly transliteration: long and
// short vowels are written alike (आ/अ → a, ई/इ → i, ऊ/उ → u), श and ष are both
// "sh", and a word's last inherent "a" is dropped as Nepali speakers drop it
// (नाम → nam), except after a conjunct (धन्य → dhanya), after छ (गर्छ →
// garchha) and in one-syllable words (म → ma). A case ending or the plural
// written onto a word (भजनको, घरमा, मानिसहरू) counts as a word of its own for
// that rule, so the stem's "a" goes too: bhajanko, gharma, manisharu (but
// मलाई → malai). Anything that isn't Devanagari passes through unchanged.

const CONSONANTS = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'ng',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'ny',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h', ळ: 'l',
};
// With a nukta (़): borrowed sounds.
const NUKTA = { क: 'q', ख: 'kh', ग: 'g', ज: 'z', ड: 'r', ढ: 'rh', फ: 'f', य: 'y' };
const VOWELS = { अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ऋ: 'ri', ॠ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ऍ: 'e', ऌ: 'li' };
const MATRAS = { 'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'ॄ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e', 'ॢ': 'li' };
const VIRAMA = '्';
const NUKTA_SIGN = '़';
const LABIALS = new Set(['प', 'फ', 'ब', 'भ', 'म']);
const VELARS = new Set(['क', 'ख', 'ग', 'घ']);
const PALATALS = new Set(['च', 'छ', 'ज', 'झ']);
const ZERO = 0x0966; // ०
// Endings written onto a noun or pronoun: case endings, postpositions, the plural.
const SUFFIXES = ['लाई', 'बाट', 'सँग', 'हरू', 'हरु', 'भन्दा', 'देखि', 'सम्म', 'तिर', 'को', 'का', 'की', 'ले', 'मा'];
const BREAK = ''; // a word boundary inside a written word (never in real text: private use)

const bareConsonant = (s) => !!CONSONANTS[s.at(-1)] || (s.at(-1) === NUKTA_SIGN && !!CONSONANTS[s.at(-2)]);

/** भजनको → भजन|को, मानिसहरूको → मानिस|हरूको: the stem ends where an ending follows a bare consonant. */
function splitEndings(word) {
  for (const s of SUFFIXES) {
    if (word.length <= s.length || !word.endsWith(s)) continue;
    const stem = word.slice(0, -s.length);
    const inner = splitEndings(stem);
    if (bareConsonant(stem)) return inner + BREAK + s;
    if (inner !== stem) return inner + s;
  }
  return word;
}

/** One line (or any text) of Nepali in Roman letters, first letter capitalised. */
export function romanize(text) {
  const src = String(text ?? '').normalize('NFD').replace(/[\u200c\u200d]/g, '').replace(/[ऀ-ॿ]+/g, splitEndings);
  let out = '';
  // The consonant just written still carries its inherent "a" (no matra or virama yet).
  let pending = false;
  // About the current word: aksharas so far, and whether its last consonant joined a conjunct or was छ.
  let syllables = 0;
  let conjunct = false;
  let lastChh = false;
  let afterVirama = false;

  const endWord = () => {
    if (pending && (syllables < 2 || conjunct || lastChh)) out += 'a';
    pending = false;
    syllables = 0;
    conjunct = false;
    lastChh = false;
    afterVirama = false;
  };
  const flushA = () => { if (pending) out += 'a'; pending = false; };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1];
    if (CONSONANTS[c]) {
      flushA();
      let roman = CONSONANTS[c];
      if (next === NUKTA_SIGN) { roman = NUKTA[c] || roman; i++; }
      const after = src[i + 1] === VIRAMA ? src[i + 2] : null;
      // Nasals before a stop of their own class sound as "n"; ज्ञ is said "gy".
      if (c === 'ञ' && after && PALATALS.has(after)) roman = 'n';
      else if (c === 'ङ' && after && VELARS.has(after)) roman = 'n';
      else if (c === 'ज' && after === 'ञ') { roman = 'g'; }
      else if (c === 'ञ' && out.endsWith('g') && afterVirama) roman = 'y';
      // व is "w" inside a cluster (स्वर्ग swarga, परमेश्वर parameshwar), "v" elsewhere.
      if (c === 'व' && afterVirama) roman = 'w';
      out += roman;
      conjunct = afterVirama;
      if (!afterVirama) syllables++;
      lastChh = c === 'छ';
      afterVirama = false;
      pending = true;
    } else if (MATRAS[c] !== undefined) {
      out += MATRAS[c];
      pending = false;
      conjunct = false;
      lastChh = false;
    } else if (c === VIRAMA) {
      pending = false;
      afterVirama = true;
    } else if (VOWELS[c]) {
      flushA();
      out += VOWELS[c];
      syllables++;
      conjunct = false;
      lastChh = false;
      afterVirama = false;
    } else if (c === 'ं' || c === 'ँ') {
      flushA();
      const following = src[i + 1];
      out += c === 'ं' && LABIALS.has(following) ? 'm' : 'n';
      conjunct = false;
      lastChh = false;
    } else if (c === 'ः') {
      flushA();
      out += 'h';
    } else if (c === BREAK) {
      endWord(); // the stem before an ending: its own word, with nothing written
    } else if (c === 'ऽ' || c === NUKTA_SIGN) {
      // avagraha and a stray nukta: nothing to say
    } else if (c === 'ॐ') {
      endWord();
      out += 'om';
    } else if (c >= '०' && c <= '९') {
      endWord();
      out += String(c.codePointAt(0) - ZERO);
    } else if (c === '।' || c === '॥') {
      endWord();
      out += '.';
    } else {
      endWord();
      out += c;
    }
  }
  endWord();
  // "..": a double danda after a single one.
  out = out.replace(/\.{2,}/g, '.').replace(/ +\./g, '.');
  return out.replace(/^(\P{L}*)(\p{Ll})/u, (_, pre, ch) => pre + ch.toUpperCase());
}

/** True when the text has any Devanagari letter. */
export const hasDevanagari = (text) => /[ऀ-ॿ]/.test(String(text ?? ''));

/** The scripts a Nepali song can be shown in; null/absent = as written. */
export const SCRIPTS = ['devanagari', 'roman', 'both'];

/**
 * Lines in a script: 'roman' gives the Roman lines; 'both' keeps the lines and
 * gives `roman` alongside (one per line); anything else, the lines as written.
 * Lines with no Devanagari are left as they are.
 */
export function inScript(lines, script) {
  const list = Array.isArray(lines) ? lines.map((l) => String(l ?? '')) : [];
  const roman = (l) => (hasDevanagari(l) ? romanize(l) : l);
  if (script === 'roman') return { lines: list.map(roman), roman: null };
  if (script === 'both' && list.some(hasDevanagari)) return { lines: list, roman: list.map(roman) };
  return { lines: list, roman: null };
}
