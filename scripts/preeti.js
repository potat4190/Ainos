// Text typed in a legacy Nepali font (Preeti, and fonts that share its
// layout, such as Shangrila Textual) to Unicode Devanagari. Those fonts draw
// Devanagari glyphs in place of ASCII letters, so a hymnal kept in Word or a
// PDF made from it holds "k|e'" where it shows प्रभु. Used by
// scripts/hymnal-from-text.js to read such a hymnal into the import format;
// pure, no I/O, so test/preeti.test.js runs it directly.
//
// The fonts are typed in visual order: the short i (ि) before the consonant it
// follows, the reph (र् on top) after the syllable it belongs to, and a few
// letters built from a half letter plus another glyph (भ + m = झ, न् + ा = न).
// Converting is: join those multi-glyph letters, map each glyph, then put the
// short i and the reph in Unicode's logical order.

// One glyph → its Devanagari. Keys are what the font's text holds.
const MAP = new Map(Object.entries({
  a: 'ब', b: 'द', c: 'अ', d: 'म', e: 'भ', f: 'ा', g: 'न', h: 'ज', i: 'ष्', j: 'व', k: 'प', l: 'ि', n: 'ल',
  o: 'य', p: 'उ', q: 'त्र', r: 'च', s: 'क', t: 'त', u: 'ग', v: 'ख', w: 'ध', x: 'ह', y: 'थ', z: 'श',
  A: 'ब्', B: 'द्य', C: 'ऋ', D: 'म्', E: 'भ्', F: 'ँ', G: 'न्', H: 'ज्', I: 'क्ष्', J: 'व्', K: 'प्', L: 'ी',
  M: 'ः', N: 'ल्', O: 'इ', P: 'ए', Q: 'त्त', R: 'च्', S: 'क्', T: 'त्', U: 'ग्', V: 'ख्', W: 'ध्', X: 'ह्',
  Y: 'थ्', Z: 'श्',
  '`': 'ञ', '~': 'ञ्', 1: 'ज्ञ', 2: 'द्द', 3: 'घ', 4: 'द्ध', 5: 'छ', 6: 'ट', 7: 'ठ', 8: 'ड', 9: 'ढ', 0: 'ण्',
  '!': '१', '@': '२', '#': '३', $: '४', '%': '५', '^': '६', '&': '७', '*': '८', '(': '९', ')': '०',
  '-': '(', _: ')', '=': '.', '+': 'ं', '[': 'ृ', ']': 'े', '\\': '्', ';': 'स', "'": 'ु', '"': 'ू',
  '.': '।', '/': 'र', '<': '?', '>': 'श्र', '?': 'रु', '|': '्र', '}': 'ै', ':': 'स्', '{': '\u0001',
  // Above ASCII (the font's own extra glyphs, read from their use in context).
  '…': '‘', 'Ú': '’', 'æ': '“', 'Æ': '”', 'Û': '!', 'Ù': ';',
  'ˆ': 'फ्', '‰': 'झ्', '´': 'झ', '£': 'घ्', '¿': 'रू', 'Å': 'हृ', 'å': 'द्व', '¥': 'र्‍', 'ª': 'ङ',
  '§': 'ट्ट', 'Ý': 'ट्ट', '¶': 'ट्ठ', '•': 'ड्ड', 'Ì': 'न्न', 'Ë': 'ङ्ग', '«': '्र', 'Ø': '्य', 'Þ': '़', '“': 'ँ', 'Ã': 'ह',
}));

// Letters made of a glyph plus the hook 'm' (झ = भ + m), with any vowel signs,
// halant or reph typed between them; private-use stand-ins until the map runs.
const HOOKED_AS = { e: 'झ', E: 'झ्', k: 'फ', K: 'फ्', Q: 'क्त', q: 'क्र', j: 'क', S: 'क', p: 'ऊ' };
const HOOKED = Object.fromEntries(Object.keys(HOOKED_AS).map((k, i) => [k, String.fromCharCode(0xE001 + i)]));
const HOOKED_TO = Object.fromEntries(Object.entries(HOOKED_AS).map(([k, v]) => [HOOKED[k], v]));
const HOOK = new RegExp(`([${Object.keys(HOOKED_AS).join('')}])([\\]}'"[|F+\\\\{]*)m`, 'g');

const REPH = '\u0001';
const CONSONANT = '[क-हक़-य़]';
const SIGNS = '[़ा-ौॢॣँ-ः]'; // nukta, vowel signs, candrabindu, anusvara, visarga
// A consonant with any half letters before it: क, स्थ, न्त्र (and र्‍य's ZWJ).
const CLUSTER = `(?:${CONSONANT}़?्‍?)*${CONSONANT}़?`;

/** One run of legacy-font text → Unicode Devanagari (anything the font doesn't remap, such as spaces and commas, is kept). */
export function preetiToUnicode(text) {
  let s = String(text ?? '');
  // Glyphs some documents repeat (bold faked by overprinting): one is enough.
  s = s.replace(/([+F\\{])\1+/g, '$1');
  // Anusvara and candrabindu typed before a reph belong after it (तपाईं).
  s = s.replace(/([+F]+)\{/g, '{$1').replace(/([+F\\{])\1+/g, '$1');
  // Whole letters typed as two glyphs.
  s = s.replace(/O\{/g, 'ई').replace(/cf\]/g, 'ओ').replace(/cf\}/g, 'औ').replace(/cf/g, 'आ').replace(/P\]/g, 'ऐ');
  s = s.replace(HOOK, (_, base, signs) => HOOKED[base] + signs);
  let out = '';
  for (const ch of s) out += HOOKED_TO[ch] ?? MAP.get(ch) ?? ch;
  // A half letter and the stem ा make the full letter (न् + ा = न), as typed in the font.
  out = out.replace(/्ा/g, '');
  // The short i is typed before its consonant (and that consonant's half letters).
  out = out.replace(new RegExp(`ि(${CLUSTER})`, 'g'), '$1ि');
  // The reph is typed after its syllable: र् goes before the syllable's consonants.
  out = out.replace(new RegExp(`(${CLUSTER})(${SIGNS}*)${REPH}`, 'g'), 'र्$1$2');
  out = out.replace(new RegExp(REPH, 'g'), 'र्');
  // Vowel signs typed in two parts.
  out = out.replace(/ाे/g, 'ो').replace(/ाै/g, 'ौ').replace(/आे/g, 'ओ').replace(/आै/g, 'औ').replace(/एे/g, 'ऐ');
  out = out.replace(/्{2,}/g, '्');
  // ः between numbers is a colon, as in a Bible reference (६:९).
  out = out.replace(/([०-९])\s*ः\s*(?=[०-९])/g, '$1:');
  return out.normalize('NFC');
}

/** A number written in the font's digits (!@# = १२३) → its value, or NaN. */
export function preetiNumber(text) {
  const digits = '!@#$%^&*()';
  const s = String(text ?? '');
  if (!s || [...s].some((c) => !digits.includes(c))) return NaN;
  return Number([...s].map((c) => (digits.indexOf(c) + 1) % 10).join(''));
}
