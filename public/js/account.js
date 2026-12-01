// The account rows of Settings (spec 5.5): display name, password, log out
// everywhere, delete account. Each row is { title, desc, control }; the shared
// demo accounts get none of them (the server refuses them too).
import { h, toast, formDialog, safely } from './ui.js';
import { api } from './api.js';
import { t } from './i18n.js';

const button = (label, onClick, cls = 'btn-ghost') => h('button', { type: 'button', class: `btn ${cls} btn-sm`, onclick: safely(onClick) }, label);

export function nameAndPassword(app) {
  return [
    { title: t('acNameTitle'), desc: t('acNameDesc'), control: button(t('acNameEdit'), () => changeName(app)) },
    { title: t('acPasswordTitle'), desc: t('acPasswordDesc'), control: button(t('acPasswordEdit'), () => changePassword(app)) },
  ];
}

export function sessionsAndDeletion(app) {
  return [
    { title: t('acEverywhereTitle'), desc: t('acEverywhereDesc'), control: button(t('acEverywhereBtn'), () => logOutEverywhere(app)) },
    { title: t('acDeleteTitle'), desc: t('acDeleteDesc'), control: button(t('acDeleteBtn'), () => deleteAccount(app), 'btn-danger') },
  ];
}

async function changeName(app) {
  const saved = await formDialog({
    title: t('acNameTitle'),
    fields: [{ name: 'display_name', label: t('acNameTitle'), value: app.me.display_name, max: 40, required: true, autocomplete: 'nickname' }],
    onSubmit: (v) => api.patch('/api/me', v),
  });
  if (!saved) return;
  await app.loadMe();
  app.refresh();
  toast(t('acNameSaved'));
}

async function changePassword() {
  const saved = await formDialog({
    title: t('acPasswordEdit'),
    intro: t('acPasswordDesc'),
    fields: [
      { name: 'password', type: 'password', label: t('acPasswordCurrent'), max: 200, required: true, autocomplete: 'current-password' },
      { name: 'new_password', type: 'password', label: t('acPasswordNew'), help: t('acPasswordHelp'), min: 8, max: 200, required: true, autocomplete: 'new-password' },
      { name: 'again', type: 'password', label: t('acPasswordAgain'), min: 8, max: 200, required: true, autocomplete: 'new-password' },
    ],
    onSubmit: (v) => {
      if (v.new_password !== v.again) throw new Error(t('acPasswordMismatch'));
      return api.post('/api/me/password', { password: v.password, new_password: v.new_password });
    },
  });
  if (saved) toast(t('acPasswordSaved'));
}

async function logOutEverywhere(app) {
  const done = await formDialog({
    title: t('acEverywhereTitle'),
    intro: t('acEverywhereAsk'),
    submitLabel: t('acEverywhereBtn'),
    onSubmit: async () => {
      await app.player?.flush(); // send what was played while the session still counts
      return api.post('/api/sessions/revoke-all');
    },
  });
  if (done) startOver();
}

async function deleteAccount() {
  const done = await formDialog({
    title: t('acDeleteTitle'),
    intro: t('acDeleteAsk'),
    danger: true,
    submitLabel: t('acDeleteConfirm'),
    fields: [{ name: 'password', type: 'password', label: t('acDeletePassword'), max: 200, required: true, autocomplete: 'current-password' }],
    onSubmit: (v) => api.del('/api/me', v).catch((err) => {
      throw err.code === 'last_admin' ? new Error(err.message) : err; // the server's words name the church
    }),
  });
  if (!done) return;
  await forgetThisDevice();
  startOver();
}

/** What this browser kept for the account: the queue and settings, and downloaded or cached audio. */
async function forgetThisDevice() {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('ainos.')) localStorage.removeItem(k);
  } catch { /* storage blocked */ }
  try {
    for (const name of ['ainos-offline', 'ainos-lru']) await caches.delete(name);
  } catch { /* no cache storage */ }
}

function startOver() {
  location.hash = '#/';
  location.reload();
}
