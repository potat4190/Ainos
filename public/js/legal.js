// Copyright, attribution and takedown: Ainos is free and non-commercial; where
// the words it shows come from and who is credited; and how a writer,
// translator, publisher or the hymnal's committee asks for a correction or
// for words to come down. Shown in the app at #/legal, and to everyone,
// signed in or not, at /legal.html (legal-page.js), from the same content.
import { h } from './ui.js';
import { t } from './i18n.js';
import { PHOTOS } from './backgrounds.js';

/** Where corrections and takedown requests go. */
export const RIGHTS_CONTACT = 'rshrestha2@albany.edu';
/** The hymnal the Nepali hymns come from, named as a title. */
const BOOK = 'Nepali Christiya Bhajan';

/** A string with {book} in it, the book's name set as a title. */
function withBook(key) {
  const [before, after = ''] = t(key).split('{book}');
  return [before, h('cite', { lang: 'ne-Latn' }, BOOK), after];
}

const mailto = () => `mailto:${RIGHTS_CONTACT}?subject=${encodeURIComponent(t('legalEmailSubject'))}`;

/** The page's content: one <article>. */
export function legalContent() {
  return h('article', { class: 'legal' },
    h('h1', { class: 'page-title has-sub' }, t('legalTitle')),
    h('p', { class: 'muted legal-intro' }, t('legalIntro')),

    h('section', { 'aria-labelledby': 'legal-free' },
      h('h2', { id: 'legal-free' }, t('legalFreeTitle')),
      h('p', {}, t('legalFree'))),

    h('section', { 'aria-labelledby': 'legal-credits' },
      h('h2', { id: 'legal-credits' }, t('legalCreditsTitle')),
      h('ul', { class: 'legal-list' },
        h('li', {}, withBook('legalCreditHymnal')),
        h('li', {}, t('legalCreditPending')),
        h('li', {}, t('legalCreditPublicDomain')),
        h('li', {}, t('legalCreditScripture'), h('p', { class: 'legal-notice' }, t('attrNivNotice'))),
        h('li', {}, t('legalCreditYouTube')),
        h('li', {}, t('legalCreditChurch')),
        h('li', {}, t('legalCreditBackgrounds'),
          h('ul', { class: 'legal-sublist' }, PHOTOS.map((b) => h('li', {},
            h('a', { href: b.source, target: '_blank', rel: 'noopener noreferrer' }, t(b.nameKey)),
            ` · ${b.author ? t('legalPhotoBy', { author: b.author }) : t('legalPhotoAnon')} · ${b.license}`)))))),

    h('section', { 'aria-labelledby': 'legal-takedown', class: 'legal-takedown' },
      h('h2', { id: 'legal-takedown' }, t('legalTakedownTitle')),
      h('p', {}, withBook('legalTakedownWho')),
      h('p', {}, t('legalTakedownHow')),
      h('ul', { class: 'legal-list' },
        h('li', {}, t('legalTakedownSong')),
        h('li', {}, t('legalTakedownWhat')),
        h('li', {}, t('legalTakedownRole'))),
      h('p', {}, t('legalTakedownPromise')),
      h('p', { class: 'legal-contact' }, h('a', { class: 'btn btn-primary', href: mailto() }, t('legalEmail', { email: RIGHTS_CONTACT })))));
}

/** #/legal, inside the app. */
export async function legal(el) {
  el.append(legalContent());
}
