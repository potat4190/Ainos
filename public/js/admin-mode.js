// Admin mode (server/admin.js): a catalog admin enters their password again to
// read hymns awaiting permission in the Hymnbook and change their rights
// status, for an hour on this device. The server decides on every request
// (app.me.admin_mode_until only says what it said last); nothing here unlocks
// anything, and the words never reach a page outside admin mode.
import { h, toast, formDialog, safely } from './ui.js';
import { api } from './api.js';
import { t } from './i18n.js';

/** Whether this session was in admin mode when /api/me last said. */
export const inAdminMode = (app) => !!app.me?.is_admin && Number(app.me.admin_mode_until) > Date.now();

/** Ask for the password and turn admin mode on. Resolves true once it is. */
export async function turnOnAdminMode(app) {
  const r = await formDialog({
    title: t('amTurnOn'), intro: t('amIntro'), submitLabel: t('amConfirm'),
    fields: [{ name: 'password', label: t('amPassword'), type: 'password', required: true, max: 200, autocomplete: 'current-password' }],
    onSubmit: (v) => api.post('/api/admin/verify', { password: v.password }),
  });
  if (!r) return false;
  app.me.admin_mode_until = r.admin_mode_until;
  toast(t('amOn'));
  return true;
}

/** End admin mode on this device. */
export async function turnOffAdminMode(app) {
  await api.del('/api/admin/verify');
  app.me.admin_mode_until = null;
  toast(t('amOff'));
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** The button that turns admin mode on or off, then shows the page again. */
export function adminModeButton(app, { onChange = () => app.route() } = {}) {
  const on = inAdminMode(app);
  return h('button', {
    type: 'button', class: `btn btn-sm ${on ? 'btn-ghost' : 'btn-primary'}`,
    onclick: safely(async () => { if (on) { await turnOffAdminMode(app); onChange(); } else if (await turnOnAdminMode(app)) onChange(); }),
  }, on ? t('amTurnOff') : t('amTurnOn'));
}

/** The admin's row in Settings; nothing for everyone else. */
export function adminModeRows(app) {
  if (!app.me?.is_admin || app.me.is_demo) return [];
  const desc = inAdminMode(app) ? t('amOnUntil', { time: timeOf(app.me.admin_mode_until) }) : t('amDesc');
  return [{ title: t('amTitle'), desc, control: adminModeButton(app) }];
}
