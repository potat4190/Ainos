// UI strings for a song's credits (the attribution footer under its words) and
// the Copyright, attribution and takedown page. English only: the interface is
// not translated. {book} stands for the hymnal's name, shown as a title.
export default {
  en: {
    // The attribution footer (public/js/hymn-attribution.js, public/js/attribution.js)
    attrCat_bhajan: 'Hymn',
    attrCat_korus: 'Chorus',
    attrNumber: '{label} #{n}',
    attrNumberOnly: '#{n}',
    attrScripture: 'Scripture: {ref}',
    attrWords: 'Words: {name}',
    attrTranslation: 'Translated by {name}',
    attrHolder: '© {name}',
    attrPublicDomain: 'Public domain',
    attrCommittee: 'Credited to the {source} publishing committee',
    attrCommitteeNoSource: 'Credited to the hymnal’s publishing committee',
    attrLicensed: 'Used by permission',
    attrRestricted: 'Rights not yet cleared: hidden from listeners until they are',
    attrPending: 'Awaiting permission from the rights holders: shown to admins only',
    attrNivNotice: 'Scripture quotations taken from The Holy Bible, New International Version® NIV®. Copyright © 1973, 1978, 1984, 2011 by Biblica, Inc.™ Used by permission. All rights reserved worldwide.',
    attrReport: 'Copyright and takedown',

    // The page (public/js/legal.js): #/legal in the app, /legal.html for everyone
    legalNav: 'Copyright and takedown',
    legalTitle: 'Copyright, attribution and takedown',
    legalIntro: 'How Ainos credits the words it shows, and how to reach us about them.',
    legalFreeTitle: 'Free, and not for profit',
    legalFree: 'Ainos is completely free and ad-free. There are no paid plans, no ads and nothing for sale, and nobody makes money from it. It is a non-commercial ministry, made for worship and personal devotion.',
    legalCreditsTitle: 'Sources and credits',
    legalCreditHymnal: 'The Nepali hymns in the Hymnbook are from {book}. We are grateful to its publishing committee, and to the Nepali lyricists and translators whose words churches sing. Each hymn shows its number and its source, and its writer, translator and rights holder when they are known.',
    legalCreditPending: 'Words whose rights haven’t been cleared yet, such as translations of recent worship songs, stay hidden until they are.',
    legalCreditPublicDomain: 'The English hymns that play in Ainos, such as Amazing Grace and Abide with Me, are in the public domain: their words and melodies come from hymnals printed before 1929, and the recordings are Ainos’s own.',
    legalCreditScripture: 'Bible passages come from YouVersion, each with its version’s copyright line, or from the World English Bible, which is in the public domain. Excerpts from the New International Version carry Biblica’s notice:',
    legalCreditYouTube: 'YouTube videos play in YouTube’s own player, with the title and channel YouTube gives them, and stay with their owners.',
    legalCreditChurch: 'Words a church adds for its own songs are seen only by that church, under its own license (such as CCLI).',
    legalTakedownTitle: 'Corrections and takedown requests',
    legalTakedownWho: 'If you wrote, translated or publish words shown in Ainos, or you speak for the {book} committee, you can ask us to correct a credit or to take the words down.',
    legalTakedownHow: 'Email us and tell us:',
    legalTakedownSong: 'the song’s title, and its hymn number if it has one',
    legalTakedownWhat: 'what should be corrected, or that it should be removed',
    legalTakedownRole: 'how you are connected to it: writer, translator, publisher or committee',
    legalTakedownPromise: 'Removal requests are acted on right away, before anything else. Credit corrections are made as soon as we can check them.',
    legalEmail: 'Email {email}',
    legalEmailSubject: 'Ainos: copyright or attribution request',
    legalOpenApp: 'Open Ainos',
  },
};
