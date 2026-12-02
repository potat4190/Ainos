// /legal.html: the Copyright, attribution and takedown page for everyone,
// signed in or not (a rights holder needs no account to reach us). The same
// content as the app's #/legal (legal.js).
import { h } from './ui.js';
import { t } from './i18n.js';
import { legalContent } from './legal.js';

const root = document.getElementById('legal');
root.replaceChildren(
  h('header', { class: 'legal-brand' },
    h('a', { class: 'legal-home', href: '/' }, h('img', { src: '/img/icon.svg', alt: '', width: '32', height: '32' }), 'Ainos'),
    h('a', { class: 'btn btn-ghost btn-sm', href: '/' }, t('legalOpenApp'))),
  legalContent());
document.title = `${t('legalTitle')} · Ainos`;
