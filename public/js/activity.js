// A church's activity-log entries as sentences (church-admin.js shows them).
// No DOM here, so the tests can check that every action has its own sentence.
import { t, SONG_LANGUAGES } from './i18n.js';

const roleName = (r) => (['admin', 'leader', 'operator', 'member'].includes(r) ? t(`chRole_${r}`) : String(r ?? ''));
const languageName = (code) => SONG_LANGUAGES.find((l) => l.code === code)?.label ?? String(code ?? '');

/** One log entry as a sentence. Unknown actions (from a later version) show their name. */
export function activityText(entry) {
  const d = entry.details || {};
  const who = entry.is_me ? t('chLogYou') : entry.who || t('chLogSomeone');
  const key = `chLog_${entry.action.replace(/\./g, '_')}`;
  const vars = { who, about: entry.about || t('chLogSomeone'), role: roleName(d.role), name: d.name ?? d.title ?? '', action: entry.action };
  if (entry.action === 'member.role') Object.assign(vars, { before: roleName(d.before), after: roleName(d.after) });
  else if (entry.action === 'org.language') Object.assign(vars, { before: languageName(d.before), after: languageName(d.after) });
  else if (typeof d.before === 'string' || typeof d.after === 'string') Object.assign(vars, { before: d.before ?? '', after: d.after ?? '' });
  if (entry.action === 'setlist.update') vars.name = d.after?.name ?? d.before?.name ?? '';
  if (entry.action === 'song.update') vars.name = d.after?.title ?? d.before?.title ?? '';
  const text = t(key, vars);
  return text === key ? t('chLog_other', vars) : text;
}
