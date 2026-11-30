// Church settings and the activity log (spec 5.6), shown to admins under the
// dashboard. The server checks the role again on every request.
import { h, icon, clear, toast, formDialog, safely } from './ui.js';
import { api } from './api.js';
import { t, UI_LOCALE, SONG_LANGUAGES, errorText } from './i18n.js';
import { forgetSyncTargets } from './tapsync.js';
import { enc, orgUrl, rememberChurch } from './church-ui.js';
import { activityText } from './activity.js';

const button = (label, onClick, cls = 'btn-ghost') => h('button', { type: 'button', class: `btn ${cls} btn-sm`, onclick: safely(onClick) }, label);
const row = (label, desc, control) => h('div', { class: 'ch-set' },
  h('div', {}, h('div', { class: 'setting-title' }, label), h('div', { class: 'muted small' }, desc)), control);

/** Name, main language, another church, delete: null for members who may do none of them. */
export function settingsCard(org, app) {
  const can = (p) => org.permissions.includes(p);
  const demo = !!app.me?.is_demo;
  const rows = [];
  if (can('org.edit')) {
    rows.push(row(t('chNameTitle'), org.name, button(t('chRename'), () => rename(org, app))));
    const langSel = h('select', { class: 'ch-switch', 'aria-label': t('chMainLanguage') },
      SONG_LANGUAGES.map((l) => h('option', { value: l.code, selected: l.code === org.default_language }, l.label)));
    langSel.addEventListener('change', safely(async () => {
      await api.patch(orgUrl(org.id), { default_language: langSel.value });
      org.default_language = langSel.value;
      toast(t('chMainLanguageSaved'));
    }, { onError: () => { langSel.value = org.default_language; } }));
    rows.push(row(t('chMainLanguage'), t('chMainLanguageDesc'), langSel));
  }
  if (!demo) rows.push(row(t('chAnother'), t('chAnotherDesc'), button(t('chCreate'), () => createChurch(app))));
  if (can('org.delete')) rows.push(row(t('chDeleteChurch'), t('chDeleteChurchDesc'), button(t('chDeleteChurch'), () => removeChurch(org, app), 'btn-danger')));
  if (!rows.length) return null;
  return h('section', { class: 'ch-card' }, h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chSettings')))), rows);
}

async function rename(org, app) {
  const saved = await formDialog({
    title: t('chRename'),
    fields: [{ name: 'name', label: t('chChurchName'), value: org.name, max: 80, required: true }],
    onSubmit: (v) => api.patch(orgUrl(org.id), v),
  });
  if (!saved) return;
  toast(t('chRenamed'));
  await app.refresh();
}

async function createChurch(app) {
  const made = await formDialog({
    title: t('chCreate'),
    submitLabel: t('chCreate'),
    fields: [
      { name: 'name', label: t('chChurchName'), placeholder: t('chChurchNamePh'), max: 80, required: true },
      { name: 'language', label: t('chMainLanguage'), type: 'select', options: SONG_LANGUAGES.map((l) => [l.code, l.label]) },
    ],
    onSubmit: (v) => api.post('/api/orgs', v),
  });
  if (!made) return;
  forgetSyncTargets();
  rememberChurch(made.id);
  location.hash = '#/church';
  await app.refresh();
}

async function removeChurch(org, app) {
  const done = await formDialog({
    title: t('chDeleteChurch'),
    intro: t('chDeleteChurchAsk', { name: org.name }),
    danger: true,
    submitLabel: t('chDeleteChurchConfirm'),
    fields: [{ name: 'name', label: t('chDeleteChurchType', { name: org.name }), max: 80, required: true }],
    onSubmit: (v) => api.del(orgUrl(org.id), v),
  });
  if (!done) return;
  forgetSyncTargets();
  toast(t('chDeleted', { name: org.name }));
  location.hash = '#/church';
  await app.refresh();
}

// ---------------------------------------------------------------- activity

const fmtWhen = (ms) => {
  try { return new Intl.DateTimeFormat(UI_LOCALE, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms)); } catch { return ''; }
};

/** The church's activity log, newest first, a page at a time; admins only (null for others). */
export function activityCard(org) {
  if (!org.permissions.includes('org.audit')) return null;
  const list = h('ul', { class: 'ch-log' });
  const more = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', hidden: true }, t('chLogMore'));
  let next = null;
  async function load() {
    const page = await api.get(orgUrl(org.id, `/audit${next ? `?before=${enc(next)}` : ''}`));
    next = page.next;
    list.append(...page.entries.map((x) => h('li', {}, h('span', {}, activityText(x)), h('time', { class: 'dim small', datetime: new Date(x.at).toISOString() }, fmtWhen(x.at)))));
    if (!list.children.length) list.append(h('li', { class: 'dim' }, t('chLogEmpty')));
    more.hidden = !next;
  }
  more.addEventListener('click', safely(load));
  const details = h('details', { class: 'ch-log-box' }, h('summary', {}, icon('clock'), t('chLogShow')), list, more);
  let loaded = false;
  details.addEventListener('toggle', () => {
    if (!details.open || loaded) return;
    loaded = true;
    load().catch((err) => { loaded = false; clear(list).append(h('li', { role: 'alert' }, errorText(err))); });
  });
  return h('section', { class: 'ch-card' },
    h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chLog')), h('p', { class: 'muted small' }, t('chLogSub')))), details);
}
