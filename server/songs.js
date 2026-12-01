// Songs: what is sung, separate from the recordings that play it (spec "Data
// model"). This module holds the fixed vocabularies the song tables use.

// Theme and season tags. A closed list, so search, browse pages and
// translations can rely on every value (song_themes.theme).
export const THEMES = [
  'advent', 'christmas', 'lent', 'easter', 'pentecost', 'grace', 'cross', 'praise', 'prayer', 'thanksgiving', 'communion', 'evening',
  'morning', 'trust', 'peace', 'comfort', 'heaven', 'holiness', 'trinity', 'majesty', 'guidance', 'repentance', 'salvation',
];

// Other words a listener may search a theme by (compared folded), Nepali ones included.
export const THEME_WORDS = {
  advent: ['आगमन'], christmas: ['xmas', 'nativity', 'carols', 'क्रिसमस', 'ख्रीष्टमस', 'बडादिन'], lent: ['ash wednesday'],
  easter: ['resurrection', 'इस्टर', 'पुनरुत्थान'], pentecost: ['holy spirit', 'पेन्टेकोस्ट', 'पवित्र आत्मा'], grace: ['अनुग्रह'],
  cross: ['the cross', 'good friday', 'calvary', 'क्रूस'], praise: ['worship', 'adoration', 'प्रशंसा', 'स्तुति'], prayer: ['प्रार्थना'],
  thanksgiving: ['thanks', 'gratitude', 'harvest', 'धन्यवाद'], communion: ['holy communion', 'lords supper', 'eucharist', 'प्रभु भोज'],
  evening: ['night', 'साँझ'], morning: ['बिहान'], trust: ['faith', 'भरोसा', 'विश्वास'], peace: ['शान्ति'], comfort: ['सान्त्वना'],
  heaven: ['eternal life', 'स्वर्ग'], holiness: ['holy', 'पवित्रता'], trinity: ['त्रिएक'], majesty: ['glory', 'महिमा'],
  guidance: ['leading', 'अगुवाइ'], repentance: ['confession', 'पश्चात्ताप'], salvation: ['redemption', 'मुक्ति', 'उद्धार'],
};

// Section labels (spec 4.1): verses V1–V9, pre-chorus, chorus (and a second
// chorus), bridge, tag, intro (no lines), ending.
export const SECTION_LABEL = /^(V[1-9]|PC|C2?|B|T|I|E)$/;

// How a song source plays.
export const SOURCES = ['ainos', 'youtube'];
export const SOURCE_KINDS = ['official', 'lyric', 'live', 'backing'];
